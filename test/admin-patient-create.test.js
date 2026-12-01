import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { createApp } from '../src/app.js';
import { TokenService } from '../src/shared/utils/token.service.js';

describe('Admin Add New Patient and phone verification API', () => {
  let sentCode = '';
  const smsService = {
    async sendOtp(_phone, code) {
      sentCode = code;
      return true;
    },
  };
  const { app, container } = createApp({ smsService });
  const adminToken = TokenService.generateToken({
    id: 'test-admin-patient-create',
    login: 'patient-create-admin@example.test',
    role: 'admin',
    permissions: ['patients.edit'],
  });
  const deniedToken = TokenService.generateToken({
    id: 'test-admin-no-patient-edit',
    login: 'read-only-admin@example.test',
    role: 'admin',
    permissions: ['patients.view'],
  });
  const phone = `6${randomInt(100000000, 1000000000)}`;
  const email = `${randomUUID()}@example.test`;
  let server;
  let baseUrl;

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  const post = async (path, body, token = adminToken) => {
    const response = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    return { response, body: await response.json() };
  };

  it('authenticates and creates a patient only after the protected send/verify steps', async () => {
    await Promise.all([
      container.repositories.adminAccountRepository.create({
        name: 'Test Patient Creator',
        email: 'patient-create-admin@example.test',
        passwordHash: 'test-only-hash',
        role: 'admin',
        roleTemplate: 'custom-admin',
        permissions: ['patients.edit'],
        active: true,
      }),
      container.repositories.adminAccountRepository.create({
        name: 'Test Read Only Admin',
        email: 'read-only-admin@example.test',
        passwordHash: 'test-only-hash',
        role: 'admin',
        roleTemplate: 'custom-admin',
        permissions: ['patients.view'],
        active: true,
      }),
    ]);
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;

    const noAuth = await post('/api/v1/admin/users/otp', { phone }, null);
    assert.equal(noAuth.response.status, 401);
    const denied = await post('/api/v1/admin/users/otp', { phone }, deniedToken);
    assert.equal(denied.response.status, 403);
    const invalidPhone = await post('/api/v1/admin/users/otp', { phone: '123' });
    assert.equal(invalidPhone.response.status, 400);

    const sent = await post('/api/v1/admin/users/otp', { phone });
    assert.equal(sent.response.status, 200);
    assert.match(sent.body.message, /verification code has been sent/i);
    assert.doesNotMatch(JSON.stringify(sent.body), /\b\d{6}\b/);

    const invalidCode = await post('/api/v1/admin/users/otp/verify', { phone, otp: '000000' });
    assert.equal(invalidCode.response.status, 401);

    const verified = await post('/api/v1/admin/users/otp/verify', { phone, otp: sentCode });
    assert.equal(verified.response.status, 200);
    const verificationToken = verified.body.data.verification_token;
    assert.equal(typeof verificationToken, 'string');
    assert.doesNotMatch(JSON.stringify(verified.body), new RegExp(sentCode));

    const unverified = await post('/api/v1/admin/users', { name: 'Test Patient', phone, email });
    assert.equal(unverified.response.status, 400);
    const patientPayload = {
      name: 'Test Patient',
      phone,
      email,
      age: 30,
      gender: 'other',
      city: 'Jaipur',
      verification_token: verificationToken,
    };

    for (const field of ['age', 'gender', 'city']) {
      const incomplete = { ...patientPayload };
      delete incomplete[field];
      const response = await post('/api/v1/admin/users', incomplete);
      assert.equal(response.response.status, 400, `${field} must be required`);
    }
    const unsupportedCity = await post('/api/v1/admin/users', { ...patientPayload, city: 'Chandigarh' });
    assert.equal(unsupportedCity.response.status, 400);

    const created = await post('/api/v1/admin/users', patientPayload);
    assert.equal(created.response.status, 201);
    assert.equal(created.body.data.phone, phone);
    assert.equal(created.body.data.email, email);
    assert.equal(created.body.data.role, 'user');
    assert.ok(created.body.data.patient_code);

    const duplicate = await post('/api/v1/admin/users', {
      name: 'Test Patient',
      phone,
      email,
      age: 30,
      gender: 'other',
      city: 'Jaipur',
      verification_token: verificationToken,
    });
    assert.equal(duplicate.response.status, 409);
    const persisted = await container.repositories.userRepository.findByPhone(phone);
    assert.equal(persisted.patient_code, created.body.data.patient_code);
  });
});
