import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { cleanupPatientUploadedMedia, parseProgressCheckInMultipart } from '../src/shared/middlewares/patient-media-upload.middleware.js';
import { PatientClinicalController } from '../src/modules/patient/presentation/patient-clinical.controller.js';
import { R2MediaStorage } from '../src/modules/media/infrastructure/R2MediaStorage.js';
import { setStorageBindings, clearStorageBindings } from '../src/shared/storage/runtime.js';
import { MediaAssetRepository } from '../src/modules/media/infrastructure/MediaAssetRepository.js';

test('web multipart progress payload is accepted by the patient controller', async () => {
  const objects = new Map();
  setStorageBindings({ DRHAIR_DEPLOYMENT_ENV: 'testing', R2_MEDIA_BUCKET: {
    async put(key, body) { objects.set(key, body); }, async delete(key) { objects.delete(key); },
  } });
  const file = { fieldname: 'photo_front', originalname: 'front.webp', mimetype: 'image/webp', stream: Readable.from([Buffer.from('RIFFxxxxWEBPsynthetic')]) };
  const uploaded = await new Promise((resolve, reject) => new R2MediaStorage()._handleFile(
    { headers: { 'x-media-purpose': 'progress' }, user: { id: 42 } }, file,
    (error, info) => error ? reject(error) : resolve(info),
  )).finally(clearStorageBindings);
  assert.ok(objects.has(uploaded.key));
  const assetId = uploaded.assetId;
  const req = {
    headers: { 'content-type': 'multipart/form-data; boundary=synthetic' },
    user: { id: 42 },
    body: { payload: JSON.stringify({ id: 'test-checkin', date: '2026-12-10T00:00:00Z', scalp_region: 'Crown', shedding_level: 'Moderate', density_rating: 3, notes: '' }) },
    files: { photo_front: [{ ...file, ...uploaded }] },
  };
  let parseError;
  parseProgressCheckInMultipart(req, {}, (error) => { parseError = error; });
  assert.equal(parseError, undefined);
  let saved;
  const controller = new PatientClinicalController({
    progressCheckInRepository: { createOnce: async (input) => { saved = input; return { created: true, item: input }; } },
    patientActivityRepository: { record: async () => {} },
    imageStorage: { createPrivateDownloadUrl: () => '/private/signed' },
  });
  let response;
  const res = { status(code) { this.statusCode = code; return this; }, json(body) { response = body; return this; } };
  let error;
  await controller.createProgressCheckIn(req, res, (cause) => { error = cause; });
  assert.equal(error, undefined);
  assert.equal(res.statusCode, 201);
  assert.equal(saved.userId, 42);
  assert.equal(saved.photos[0].angle, 'front');
  assert.equal(saved.photos[0].public_id, assetId);
  assert.equal(response.data.item.photos[0].url, '/private/signed');
});

test('rejects multipart progress data with a non-object payload', () => {
  const req = { headers: { 'content-type': 'multipart/form-data; boundary=synthetic' }, body: { payload: '[]' }, files: {} };
  let error;
  parseProgressCheckInMultipart(req, {}, (cause) => { error = cause; });
  assert.match(error.message, /JSON object/);
});

test('failed progress upload cleanup removes both the object and its active media record', async () => {
  const objects = new Map();
  setStorageBindings({ DRHAIR_DEPLOYMENT_ENV: 'testing', R2_MEDIA_BUCKET: {
    async put(key, body) { objects.set(key, body); },
    async head(key) { return objects.has(key) ? {} : null; },
    async delete(key) { objects.delete(key); },
  } });
  try {
    const file = { fieldname: 'photo_front', originalname: 'front.webp', mimetype: 'image/webp', stream: Readable.from([Buffer.from('RIFFxxxxWEBPsynthetic')]) };
    const uploaded = await new Promise((resolve, reject) => new R2MediaStorage()._handleFile(
      { headers: { 'x-media-purpose': 'progress' }, user: { id: 42 } }, file,
      (error, info) => error ? reject(error) : resolve(info),
    ));
    const repository = new MediaAssetRepository();
    assert.ok(await repository.findById(uploaded.assetId));
    await cleanupPatientUploadedMedia({ files: { photo_front: [{ ...file, ...uploaded }] } });
    assert.equal(objects.has(uploaded.key), false);
    assert.equal(await repository.findById(uploaded.assetId), null);
  } finally {
    clearStorageBindings();
  }
});

test('deleting one progress photo scopes storage deletion to the authenticated patient', async () => {
  let deleted;
  const controller = new PatientClinicalController({
    progressCheckInRepository: {
      removePhoto: async (userId, checkInId, angle) => {
        assert.deepEqual([userId, checkInId, angle], [42, 'checkin-1', 'front']);
        return { public_id: 'asset-1', delivery_type: 'authenticated' };
      },
      restorePhoto: async () => assert.fail('successful deletion must not restore the photo'),
    },
    imageStorage: {
      deleteImage: async (publicId, options) => { deleted = { publicId, options }; },
    },
  });
  const response = { status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  let error;
  await controller.deleteProgressPhoto({ user: { id: 42 }, params: { checkInId: 'checkin-1', angle: 'front' } }, response, (cause) => { error = cause; });
  assert.equal(error, undefined);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(deleted, { publicId: 'asset-1', options: { deliveryType: 'authenticated', ownerUserId: 42 } });
});
