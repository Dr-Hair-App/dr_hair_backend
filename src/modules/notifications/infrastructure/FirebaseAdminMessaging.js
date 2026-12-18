import { config } from '../../../config/env.js';

let cachedAccess = null;
let tokenRequest = null;
const encode = (value) => Buffer.from(value).toString('base64url');

async function getAccessToken(credentials, fetchImpl) {
  if (cachedAccess?.email === credentials.clientEmail && cachedAccess.expiresAt > Date.now() + 60000) {
    return cachedAccess.token;
  }
  if (tokenRequest) return tokenRequest;
  tokenRequest = (async () => {
    const now = Math.floor(Date.now() / 1000);
    const header = encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = encode(JSON.stringify({ iss: credentials.clientEmail,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
    const keyBytes = Buffer.from(credentials.privateKey.replace(/-----[^-]+-----|\s/g, ''), 'base64');
    const key = await crypto.subtle.importKey('pkcs8', keyBytes, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
    const signed = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, Buffer.from(header + '.' + claims));
    const assertion = header + '.' + claims + '.' + encode(signed);
    const response = await fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    });
    const data = await response.json();
    if (!response.ok || !data.access_token) throw new Error('Push authentication failed.');
    cachedAccess = { email: credentials.clientEmail, token: data.access_token,
      expiresAt: Date.now() + Number(data.expires_in || 3600) * 1000 };
    return cachedAccess.token;
  })().finally(() => { tokenRequest = null; });
  return tokenRequest;
}

// HTTP v1 works in both Node and Workers. Credentials stay on the server.
export async function sendPushNotification({ token, title, body, imageUrl, image, data = {} },
  { credentials = config.firebase, fetchImpl = fetch } = {}) {
  if (!token || (!title && !body)) throw new Error('A push token and message are required.');
  const finalImage = imageUrl || image || data.image_url || data.imageUrl;
  const values = Object.fromEntries(Object.entries(data).map(([key, value]) => [key, String(value)]));
  const pushData = { ...values, title: String(title || ''), body: String(body || ''),
    ...(finalImage ? { image_url: String(finalImage), imageUrl: String(finalImage) } : {}) };
  if (!credentials.projectId || !credentials.clientEmail || !credentials.privateKey ||
      token.startsWith('mock-') || process.env.NODE_ENV === 'test') {
    if (process.env.NODE_ENV === 'production' && !token.startsWith('mock-')) {
      throw new Error('Push credentials are not configured.');
    }
    return { simulated: true, messageId: 'simulated-fcm', data: pushData };
  }
  const access = await getAccessToken(credentials, fetchImpl);
  const response = await fetchImpl(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(credentials.projectId)}/messages:send`, {
    method: 'POST', headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: {
      token, notification: { title, body, ...(finalImage ? { image: finalImage } : {}) }, data: pushData,
      android: { priority: 'high', notification: { icon: 'ic_launcher', channel_id: 'high_importance_channel',
        default_sound: true, default_vibrate_timings: true, ...(finalImage ? { image: finalImage } : {}) } },
      apns: { headers: { 'apns-priority': '10' }, payload: { aps: { alert: { title, body }, sound: 'default', badge: 1, 'mutable-content': 1 } },
        ...(finalImage ? { fcm_options: { image: finalImage } } : {}) },
    } }),
  });
  if (!response.ok) throw new Error('Push delivery failed (' + response.status + ').');
  return response.json();
}
