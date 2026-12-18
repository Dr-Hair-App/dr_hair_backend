// Configuration inspection only. No provider calls or financial side effects.
export function getCommerceReadiness({ paymentGatewayService: gateway, shiprocketService: carrier }) {
  const checks = [];
  const add = (id, label, state, detail) => checks.push({ id, label, state, detail });
  const live = gateway?.environment === 'PRODUCTION';
  add('cashfree_mode', 'Cashfree mode', live ? 'ready' : 'warning',
    live ? 'Production mode selected.' : 'Sandbox mode selected. Payments are simulated.');
  let paymentConfigured = false;
  try { gateway?.assertConfigured(); paymentConfigured = Boolean(gateway); } catch {}
  add('cashfree_credentials', 'Cashfree configuration', paymentConfigured ? 'ready' : 'blocked',
    paymentConfigured ? 'Required gateway configuration is present.' : 'Gateway credentials or callback configuration is incomplete.');
  let webhookConfigured = false;
  try {
    const url = new URL(gateway?.webhookUrl);
    webhookConfigured = url.protocol === 'https:' && !url.username && !url.password;
  } catch {}
  add('cashfree_webhook', 'Cashfree webhook URL', webhookConfigured ? 'ready' : 'blocked',
    webhookConfigured ? 'HTTPS callback URL is configured.' : 'Configure an HTTPS payment webhook URL.');
  const shipping = carrier?.getConfiguration?.();
  const shippingLive = Boolean(shipping?.configured && shipping.environment === 'production' && !shipping.testMode);
  add('shiprocket_mode', 'Shiprocket fulfillment', shippingLive ? 'ready' : 'warning',
    shippingLive ? 'Live carrier configuration is present.' : 'Carrier is simulated or unconfigured.');
  add('shiprocket_webhook', 'Carrier webhook secret', shipping?.webhookConfigured ? 'ready' : 'blocked',
    shipping?.webhookConfigured ? 'Webhook authentication is configured.' : 'Configure SHIPROCKET_WEBHOOK_SECRET.');
  return { live_ready: checks.every(check => check.state === 'ready'), checks,
    verification: 'Configuration only. Provider dashboard registration and end-to-end delivery remain unverified.' };
}
