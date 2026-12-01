import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { ForgotPasswordUseCase } from '../src/modules/auth/application/ForgotPasswordUseCase.js';
import { SendSignupOtpUseCase } from '../src/modules/auth/application/SendSignupOtpUseCase.js';
import { OtpService } from '../src/modules/auth/application/OtpService.js';
import { OtpRepository } from '../src/modules/auth/infrastructure/OtpRepository.js';
import { ServiceUnavailableError } from '../src/shared/errors/index.js';
import { store } from '../src/shared/database/store.js';

describe('email OTP delivery failure cleanup', () => {
  it('removes only the reset OTP created by a failed email send and keeps the response generic', async () => {
    const identity = `${randomUUID()}@example.test`;
    const otpRepository = new OtpRepository();
    const otpService = new OtpService({
      otpRepository,
      secret: 'unit-test-otp-hmac-secret-with-more-than-32-characters',
      expirySeconds: 300,
      cooldownSeconds: 60,
      maxAttempts: 5,
    });
    const useCase = new ForgotPasswordUseCase({
      userRepository: { async findByEmail() { return { id: 'synthetic-test-user', name: 'Test User' }; } },
      otpService,
      emailService: { async sendOtp() { throw new ServiceUnavailableError('Email unavailable.'); } },
    });

    const result = await useCase.execute({ login: identity });

    assert.equal(result.message, 'If an account exists with this email address, a reset code has been sent.');
    assert.equal(store.otps.has(otpRepository._key(identity, 'password_reset')), false);
  });

  it('cleans up both signup codes if either delivery provider fails', async () => {
    const email = `${randomUUID()}@example.test`;
    const phone = `6${String(randomInt(0, 1_000_000_000)).padStart(9, '0')}`;
    const otpRepository = new OtpRepository();
    const useCase = new SendSignupOtpUseCase({
      otpRepository,
      otpService: new OtpService({
        otpRepository,
        secret: 'unit-test-otp-hmac-secret-with-more-than-32-characters',
        expirySeconds: 300,
        cooldownSeconds: 60,
        maxAttempts: 5,
      }),
      userRepository: {
        async findByPhone() { return null; },
        async findByEmail() { return null; },
      },
      smsService: { async sendOtp() { throw new ServiceUnavailableError('SMS unavailable.'); } },
      emailService: { async sendOtp() { return true; } },
    });

    await assert.rejects(
      () => useCase.execute({ phone, email, name: 'Test User' }),
      (error) => error instanceof ServiceUnavailableError,
    );
    assert.equal(store.otps.has(otpRepository._key(phone, 'signup_verification')), false);
    assert.equal(store.otps.has(otpRepository._key(email, 'signup_email_verification')), false);
  });
});
