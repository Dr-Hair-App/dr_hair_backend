import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { sendPushNotification } from '../src/modules/notifications/infrastructure/FirebaseAdminMessaging.js';

test('FCM HTTP v1 signs a service assertion and sends mobile and web notification data', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const credentials = { projectId: 'test-project', clientEmail: 'push-test@example.invalid',
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url, options });
    if (url.includes('oauth2.googleapis.com')) {
      const jwt = options.body.get('assertion');
      const [header, claims, signature] = jwt.split('.');
      assert.equal(JSON.parse(Buffer.from(claims, 'base64url')).aud, 'https://oauth2.googleapis.com/token');
      assert.equal(verify('RSA-SHA256', Buffer.from(header + '.' + claims), publicKey, Buffer.from(signature, 'base64url')), true);
      return { ok: true, async json() { return { access_token: 'test-access', expires_in: 3600 }; } };
    }
    const message = JSON.parse(options.body).message;
    assert.equal(message.token, 'test-device-token');
    assert.equal(message.data.entity_id, '123');
    assert.equal(message.notification.title, 'Refund processed');
    return { ok: true, async json() { return { name: 'projects/test-project/messages/test' }; } };
  };
  await sendPushNotification({ token: 'test-device-token', title: 'Refund processed', body: 'Refund confirmed',
    data: { entity_id: 123 } }, { credentials, fetchImpl });
  assert.equal(requests.length, 2);
});
