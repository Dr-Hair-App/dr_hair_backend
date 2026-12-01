import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createAuthRouter } from '../src/modules/auth/presentation/auth.routes.js';

describe('OTP request cooldown middleware', () => {
  const app = express();
  app.use(express.json());
  const ok = (_req, res) => res.status(200).json({ status: 'success' });
  const controller = Object.fromEntries([
    'login', 'sendSignupOtp', 'register', 'socialLogin', 'verifySocialSignup',
    'forgotPassword', 'resetPassword', 'sendLoginOtp', 'verifyLoginOtp',
    'getSession', 'refreshToken', 'logout',
  ].map((name) => [name, ok]));
  app.use('/auth', createAuthRouter({ authController: controller }));

  let server;
  let baseUrl;

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  it('limits signup and reset requests by normalized email while allowing other emails from the same test IP', async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const address = server.address();
    baseUrl = `http://127.0.0.1:${address.port}`;

    const request = (path, email, phone = '9000000001') => fetch(`${baseUrl}/auth/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone, email }),
    });

    assert.equal((await request('send-signup-otp', 'cooldown-a@example.test')).status, 200);
    assert.equal((await request('send-signup-otp', 'cooldown-b@example.test', '9000000002')).status, 200);
    assert.equal((await request('send-signup-otp', 'COOLDOWN-A@example.test', '9000000003')).status, 429);

    assert.equal((await request('forgot-password', 'reset-a@example.test')).status, 200);
    assert.equal((await request('forgot-password', 'RESET-A@example.test')).status, 429);
  });
});
