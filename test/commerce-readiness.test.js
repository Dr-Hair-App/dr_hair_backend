import test from 'node:test';
import assert from 'node:assert/strict';
import { getCommerceReadiness } from '../src/modules/commerce/application/CommerceReadiness.js';

test('readiness reports simulated and missing configuration without exposing secrets', () => {
  const result = getCommerceReadiness({
    paymentGatewayService: { environment: 'TEST', secretKey: 'private', assertConfigured() { throw new Error('private'); } },
    shiprocketService: { getConfiguration: () => ({ environment: 'mock', password: 'private' }) },
  });
  assert.equal(result.live_ready, false);
  assert.ok(result.checks.some(check => check.state === 'blocked'));
  assert.doesNotMatch(JSON.stringify(result), /private/);
});

test('configured live services report configuration readiness only', () => {
  const result = getCommerceReadiness({
    paymentGatewayService: { environment: 'PRODUCTION', webhookUrl: 'https://example.test/hook', assertConfigured() {} },
    shiprocketService: { getConfiguration: () => ({ configured: true, environment: 'production', webhookConfigured: true }) },
  });
  assert.equal(result.live_ready, true);
  assert.match(result.verification, /unverified/);
});
