import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createContainer } from '../src/container.js';

describe('Auth & Support V2 Clean Architecture Tests', () => {
  const sentOtps = new Map();
  const sentOtpEmails = new Map();
  const mockSmsService = {
    async sendOtp(destination, code) {
      sentOtps.set(destination, code);
      return true;
    },
  };

  const mockEmailService = {
    async sendOtp(message) {
      sentOtpEmails.set(`${message.purpose}:${message.email}`, message);
      return true;
    },
  };

  const container = createContainer({
    smsService: mockSmsService,
    emailService: mockEmailService,
  });

  const {
    sendSignupOtpUseCase,
    registerWithPasswordUseCase,
    loginWithPasswordUseCase,
    forgotPasswordUseCase,
    resetPasswordUseCase,
  } = container.useCases;

  const testPhone = '919876543299';
  const testEmail = 'patient.release.test@drhair.in';
  const testPassword = 'StrongPassword123!';
  let registeredSessionId;

  it('should send signup OTP for an unregistered mobile number', async () => {
    const res = await sendSignupOtpUseCase.execute({
      phone: testPhone,
      email: testEmail,
      name: 'Sunil Test Patient',
    });
    assert.ok(res.message);
    assert.equal(res.requires_verification, true);
    const emailMessage = sentOtpEmails.get(`signup_email_verification:${testEmail}`);
    assert.ok(emailMessage);
    assert.equal(emailMessage.name, 'Sunil Test Patient');
    assert.equal(emailMessage.expirySeconds, 300);
  });

  it('should register a new patient account with verified OTP and password', async () => {
    const clean = testPhone.slice(-10);
    const otp = sentOtps.get(clean) || sentOtps.get(testPhone) || '123456';
    const regResult = await registerWithPasswordUseCase.execute({
      name: 'Sunil Test Patient',
      email: testEmail,
      password: testPassword,
      phone: testPhone,
      otp,
      emailOtp: sentOtpEmails.get(`signup_email_verification:${testEmail}`).otp,
    });

    assert.ok(regResult.token);
    assert.ok(regResult.user);
    assert.equal(regResult.user.email, testEmail);
    assert.ok(regResult.user.patient_code);
    registeredSessionId = regResult.sessionId;
  });

  it('does not disclose an already-registered email during signup OTP requests', async () => {
    const smsCount = sentOtps.size;
    const emailCount = sentOtpEmails.size;
    const result = await sendSignupOtpUseCase.execute({
      phone: '919876543298',
      email: testEmail,
      name: 'Another Test User',
    });

    assert.equal(result.message, 'If these details can be used to create an account, verification codes have been sent.');
    assert.equal(result.requires_verification, true);
    assert.equal(sentOtps.size, smsCount);
    assert.equal(sentOtpEmails.size, emailCount);
  });

  it('should authenticate patient via email and password', async () => {
    const loginResult = await loginWithPasswordUseCase.execute({
      email: testEmail,
      password: testPassword,
    });

    assert.ok(loginResult.token);
    assert.ok(loginResult.user);
    assert.equal(loginResult.user.email, testEmail);
  });

  it('should reject invalid password during login', async () => {
    await assert.rejects(
      async () => {
        await loginWithPasswordUseCase.execute({
          email: testEmail,
          password: 'IncorrectPassword!',
        });
      },
      (err) => {
        assert.equal(err.name, 'UnauthorizedError');
        return true;
      }
    );
  });

  it('should issue password reset OTP and reset password', async () => {
    const forgotRes = await forgotPasswordUseCase.execute({
      login: testEmail,
    });
    assert.ok(forgotRes.message);
    const unknownAddressResponse = await forgotPasswordUseCase.execute({
      login: 'unknown-account@example.test',
    });
    assert.equal(unknownAddressResponse.message, forgotRes.message);

    const resetEmail = sentOtpEmails.get(`password_reset:${testEmail}`);
    assert.ok(resetEmail);
    assert.equal(resetEmail.name, 'Sunil Test Patient');
    assert.equal(resetEmail.expirySeconds, 300);
    const resetOtp = resetEmail.otp;
    const newPassword = 'NewSecretPassword456!';
    const response = {
      statusCode: null,
      payload: null,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.payload = payload; return this; },
    };
    await container.controllers.authController.resetPassword({
      body: { email: testEmail, otp: resetOtp, newPassword },
    }, response, (error) => { throw error; });

    assert.equal(response.statusCode, 200);
    assert.equal(response.payload.status, 'success');
    assert.equal(await container.repositories.sessionRepository.findActive(registeredSessionId), null);

    await assert.rejects(
      () => resetPasswordUseCase.execute({ login: testEmail, otp: resetOtp, newPassword }),
      (error) => error.name === 'BadRequestError',
    );

    // Verify login with new password
    const reLogin = await loginWithPasswordUseCase.execute({
      email: testEmail,
      password: newPassword,
    });
    assert.ok(reLogin.token);
    await assert.rejects(
      () => loginWithPasswordUseCase.execute({ email: testEmail, password: testPassword }),
      (error) => error.name === 'UnauthorizedError',
    );
  });

  it('should reject phone numbers for password reset and keep reset delivery off SMS', async () => {
    const smsCountBefore = sentOtps.size;
    await assert.rejects(
      () => forgotPasswordUseCase.execute({ login: testPhone }),
      (error) => error.name === 'BadRequestError',
    );
    assert.equal(sentOtps.size, smsCountBefore);
  });

  it('should create and list support inquiries', async () => {
    const repo = container.repositories.supportInquiryRepository;
    const inquiry = await repo.create({
      name: 'Clinical Inquirer',
      contact: 'test@example.com',
      topic: 'Clinical Assessment',
      message: 'Experiencing thinning on crown area.',
    });

    assert.ok(inquiry.id);
    assert.equal(inquiry.topic, 'Clinical Assessment');
    assert.equal(inquiry.status, 'pending');

    const list = await repo.listAdmin({ page: 1, limit: 10 });
    assert.ok(list.items.length >= 1);

    const updated = await repo.updateStatus(inquiry.id, 'contacted');
    assert.equal(updated.status, 'contacted');
  });
});
