import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EmailService } from '../src/modules/auth/infrastructure/EmailService.js';

describe('EmailService password reset delivery', () => {
  it('sends a greeted reset email from the configured no-reply sender', async () => {
    let request;
    const service = new EmailService({
      apiKey: () => 'test-provider-key',
      from: () => 'Dr. Hair <no-reply@example.test>',
      replyTo: () => 'support@example.test',
      fetchImpl: async (url, options) => {
        request = { url, options, payload: JSON.parse(options.body) };
        return { ok: true };
      },
    });

    await service.sendPasswordResetOtp({
      email: 'patient@example.test',
      name: 'Test Patient',
      otp: '654321',
      expiryMinutes: 10,
    });

    assert.equal(request.url, 'https://api.resend.com/emails');
    assert.equal(request.payload.from, 'Dr. Hair <no-reply@example.test>');
    assert.deepEqual(request.payload.to, ['patient@example.test']);
    assert.equal(request.payload.reply_to, 'support@example.test');
    assert.match(request.payload.text, /Hello Test,/);
    assert.match(request.payload.text, /654321/);
    assert.match(request.payload.html, /Test,/);
    assert.match(request.payload.html, /654321/);
    assert.match(request.payload.text, /expires in 10 minutes/);
  });

  it('fails closed when email delivery is not configured', async () => {
    let called = false;
    const service = new EmailService({
      apiKey: () => '',
      fetchImpl: async () => { called = true; return { ok: true }; },
    });

    await assert.rejects(
      () => service.sendPasswordResetOtp({
        email: 'patient@example.test',
        name: 'Test Patient',
        otp: '654321',
        expiryMinutes: 10,
      }),
      (error) => error.name === 'ServiceUnavailableError',
    );
    assert.equal(called, false);
  });
});
