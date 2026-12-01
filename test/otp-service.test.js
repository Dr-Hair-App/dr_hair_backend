import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { OtpRepository } from '../src/modules/auth/infrastructure/OtpRepository.js';
import { OtpService } from '../src/modules/auth/application/OtpService.js';
import { store } from '../src/shared/database/store.js';

const newService = ({ expirySeconds = 300, cooldownSeconds = 60 } = {}) => {
  const repository = new OtpRepository();
  const service = new OtpService({
    otpRepository: repository,
    secret: 'unit-test-otp-hmac-secret-with-more-than-32-characters',
    expirySeconds,
    cooldownSeconds,
    maxAttempts: 5,
  });
  return { repository, service };
};

describe('purpose-scoped OTP service', () => {
  it('stores only a purpose-bound HMAC, consumes successful codes once, and blocks cross-purpose reuse', async () => {
    const { repository, service } = newService();
    const identity = `${randomUUID()}@example.test`;
    const code = await service.issue({ identity, purpose: 'password_reset' });
    const key = repository._key(identity, 'password_reset');
    const stored = store.otps.get(key);

    assert.match(code, /^\d{6}$/);
    assert.notEqual(stored.otpHash, code);
    assert.equal(stored.type, 'password_reset');
    assert.ok(Date.parse(stored.expiresAt) - Date.now() <= 300_000);
    assert.ok(Date.parse(stored.expiresAt) - Date.now() > 299_000);
    assert.equal((await service.verify({ identity, purpose: 'signup_email_verification', code })).status, 'expired');
    assert.equal((await service.verify({ identity, purpose: 'password_reset', code })).status, 'valid');
    assert.equal((await service.verify({ identity, purpose: 'password_reset', code })).status, 'expired');
  });

  it('expires codes at their stored expiry time', async () => {
    const { repository, service } = newService();
    const identity = `${randomUUID()}@example.test`;
    const code = await service.issue({ identity, purpose: 'password_reset', expirySeconds: 300 });
    store.otps.get(repository._key(identity, 'password_reset')).expiresAt = new Date(Date.now() - 1).toISOString();

    assert.equal((await service.verify({ identity, purpose: 'password_reset', code })).status, 'expired');
  });

  it('locks a code after five invalid attempts and enforces resend cooldown atomically', async () => {
    const { service } = newService();
    const identity = `${randomUUID()}@example.test`;
    const code = await service.issue({ identity, purpose: 'signup_email_verification' });
    const invalidCode = code === '000000' ? '000001' : '000000';

    assert.equal((await service.verify({ identity, purpose: 'signup_email_verification', code: invalidCode })).attemptsRemaining, 4);
    assert.equal((await service.verify({ identity, purpose: 'signup_email_verification', code: invalidCode })).attemptsRemaining, 3);
    assert.equal((await service.verify({ identity, purpose: 'signup_email_verification', code: invalidCode })).attemptsRemaining, 2);
    assert.equal((await service.verify({ identity, purpose: 'signup_email_verification', code: invalidCode })).attemptsRemaining, 1);
    assert.equal((await service.verify({ identity, purpose: 'signup_email_verification', code: invalidCode })).status, 'locked');
    assert.equal((await service.verify({ identity, purpose: 'signup_email_verification', code })).status, 'locked');
    await assert.rejects(
      () => service.issue({ identity, purpose: 'signup_email_verification' }),
      (error) => error.name === 'TooManyRequestsError' && error.statusCode === 429,
    );
  });

  it('permits only one concurrent issuance for the same identity and purpose', async () => {
    const { service } = newService();
    const identity = `${randomUUID()}@example.test`;
    const attempts = await Promise.allSettled(Array.from({ length: 8 }, () =>
      service.issue({ identity, purpose: 'password_reset' }),
    ));

    assert.equal(attempts.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(attempts.filter((result) => result.status === 'rejected' && result.reason.statusCode === 429).length, 7);
  });

  it('only removes the OTP generation whose delivery failed, even after a newer code replaces it', async () => {
    const { repository, service } = newService();
    const identity = `${randomUUID()}@example.test`;
    const first = await service.issueWithReceipt({ identity, purpose: 'password_reset' });
    const key = repository._key(identity, 'password_reset');
    store.otps.get(key).resendAfter = new Date(Date.now() - 1).toISOString();
    const second = await service.issueWithReceipt({ identity, purpose: 'password_reset' });

    assert.notEqual(first.generationId, second.generationId);
    assert.equal(await service.revoke({
      identity,
      purpose: 'password_reset',
      generationId: first.generationId,
    }), false);
    assert.equal((await service.verify({ identity, purpose: 'password_reset', code: second.code })).status, 'valid');
  });
});
