import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { AuthController } from '../src/modules/auth/presentation/auth.controller.js';
import { createAuthRouter } from '../src/modules/auth/presentation/auth.routes.js';

describe('email password reset API contract', () => {
  let server;
  let baseUrl;
  const calls = [];
  const controller = new AuthController({
    forgotPasswordUseCase: {
      async execute(input) {
        calls.push({ action: 'forgot', ...input });
        return { message: 'If an account exists with this email address, a reset code has been sent.' };
      },
    },
    resetPasswordUseCase: {
      async execute(input) {
        calls.push({ action: 'reset', ...input });
        return { message: 'Password reset successfully.' };
      },
    },
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  it('accepts the app camelCase reset payload and maps it to the use case', async () => {
    const app = express();
    app.use(express.json());
    app.use('/auth', createAuthRouter({ authController: controller }));
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;

    const response = await fetch(`${baseUrl}/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'route-contract@example.test', otp: '123456', newPassword: 'test-password-123' }),
    });
    const payload = await response.json();

    assert.equal(response.status, 200);
    assert.equal(payload.status, 'success');
    assert.deepEqual(calls[0], {
      action: 'reset',
      login: 'route-contract@example.test',
      otp: '123456',
      newPassword: 'test-password-123',
    });
  });

  it('accepts email recovery requests and rejects phone-only recovery requests', async () => {
    const emailResponse = await fetch(`${baseUrl}/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'forgot-contract@example.test' }),
    });
    const emailPayload = await emailResponse.json();
    const phoneResponse = await fetch(`${baseUrl}/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '9876543210' }),
    });

    assert.equal(emailResponse.status, 200);
    assert.equal(emailPayload.message, 'If an account exists with this email address, a reset code has been sent.');
    assert.deepEqual(calls[1], { action: 'forgot', login: 'forgot-contract@example.test' });
    assert.equal(phoneResponse.status, 400);
  });
});
