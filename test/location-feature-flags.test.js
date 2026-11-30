import test from 'node:test';
import assert from 'node:assert/strict';
import { FeatureFlagRepository } from '../src/modules/admin/infrastructure/FeatureFlagRepository.js';
import { AdminController } from '../src/modules/admin/presentation/admin.controller.js';

test('FeatureFlagRepository evaluates city allowlist and travel opt-in rules', async () => {
  const repo = new FeatureFlagRepository();
  await repo.setFlag('clinic_appointment', {
    enabled: true,
    platform: 'all',
    allowed_cities: ['Jaipur'],
    service_location: 'Jaipur Clinic',
    allow_travel_opt_in: true,
  });
  await repo.setFlag('shop', {
    enabled: true,
    platform: 'patient',
    allowed_cities: ['Jaipur', 'Delhi'],
    allow_travel_opt_in: false,
  });

  const jaipurApt = await repo.evaluate('clinic_appointment', { platform: 'patient', city: 'Jaipur' });
  assert.equal(jaipurApt.enabled, true);
  assert.equal(jaipurApt.location_matched, true);

  const delhiApt = await repo.evaluate('clinic_appointment', { platform: 'patient', city: 'Delhi' });
  assert.equal(delhiApt.enabled, true);
  assert.equal(delhiApt.location_matched, false);
  assert.equal(delhiApt.allow_travel_opt_in, true);
  assert.equal(delhiApt.service_location, 'Jaipur Clinic');

  const mumbaiShop = await repo.evaluate('shop', { platform: 'patient', city: 'Mumbai' });
  assert.equal(mumbaiShop.enabled, false);
  assert.equal(mumbaiShop.reason, 'LOCATION_RESTRICTED');
});

test('AdminController.getAppConfig returns location-aware feature_details from X-User-City header', async () => {
  const repo = new FeatureFlagRepository();
  await repo.setFlag('clinic_appointment', {
    enabled: true,
    platform: 'all',
    allowed_cities: ['Jaipur'],
    service_location: 'Jaipur Clinic',
    allow_travel_opt_in: true,
  });

  const controller = new AdminController({
    featureFlagRepository: repo,
  });

  let payload;
  const req = {
    query: { platform: 'android', version: '1.0.0', build: '1' },
    headers: { 'x-user-city': 'Delhi', 'x-user-state': 'Delhi' },
  };
  const res = {
    headers: new Map(),
    setHeader(k, v) { this.headers.set(k.toLowerCase(), v); },
    getHeader(k) { return this.headers.get(k.toLowerCase()); },
    status() { return this; },
    json(body) { payload = body; return this; },
  };

  await controller.getAppConfig(req, res, (err) => { if (err) throw err; });
  assert.equal(payload.data.features.clinic_appointment, true);
  assert.equal(payload.data.feature_details.clinic_appointment.location_matched, false);
  assert.equal(payload.data.feature_details.clinic_appointment.service_location, 'Jaipur Clinic');
  assert.equal(payload.data.feature_details.clinic_appointment.allow_travel_opt_in, true);
});
