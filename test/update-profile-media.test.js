import test from 'node:test';
import assert from 'node:assert/strict';
import { UpdateProfileUseCase } from '../src/modules/users/application/UpdateProfileUseCase.js';
import { config } from '../src/config/env.js';
import { Readable } from 'node:stream';
import { R2MediaStorage, verifyPrivateMediaSignature } from '../src/modules/media/infrastructure/R2MediaStorage.js';
import { R2ImageStorage } from '../src/modules/media/infrastructure/R2ImageStorage.js';
import { setStorageBindings, clearStorageBindings } from '../src/shared/storage/runtime.js';
import { parseProfileUpdateMultipart } from '../src/shared/middlewares/patient-media-upload.middleware.js';
import { User } from '../src/modules/users/domain/User.js';

const profileAssetId = 'd58e456e-a8a6-43c5-90fb-c4feec98f6b0';
const profileUrl = (assetId) => `${config.baseUrl.replace(/\/$/, '')}/api/v1/media/assets/${assetId}`;

test('direct profile upload stores its asset ID and returns a signed patient URL', async () => {
  const objects = new Map();
  setStorageBindings({ DRHAIR_DEPLOYMENT_ENV: 'testing', R2_MEDIA_BUCKET: {
    async put(key, data) { objects.set(key, data); }, async delete(key) { objects.delete(key); },
  } });
  try {
    const file = { fieldname: 'profile', originalname: 'profile.webp', mimetype: 'image/webp', stream: Readable.from([Buffer.from('RIFFxxxxWEBPsynthetic')]) };
    const uploaded = await new Promise((resolve, reject) => new R2MediaStorage()._handleFile(
      { headers: { 'x-media-purpose': 'profile' }, user: { id: 42 } }, file,
      (error, info) => error ? reject(error) : resolve(info),
    ));
    const req = { headers: { 'content-type': 'multipart/form-data; boundary=synthetic' }, body: { payload: JSON.stringify({ name: 'Patient' }) }, file: { ...file, ...uploaded } };
    let error;
    parseProfileUpdateMultipart(req, {}, (cause) => { error = cause; });
    assert.equal(error, undefined);
    let persisted;
    const useCase = new UpdateProfileUseCase({
      userRepository: { async findById() { return { id: 42, phone: '9876543210' }; }, async update(_id, payload) { persisted = payload; return new User({ id: 42, ...payload }); } },
      imageStorage: new R2ImageStorage(),
    });
    const result = await useCase.execute({ userId: 42, name: req.body.name, profileUrl: req.body.profile_url, profileUrlIsTrustedUpload: true, verifiedLogin: '9876543210' });
    assert.equal(persisted.profile_url, profileUrl(uploaded.assetId));
    const signed = new URL(result.user.toPublicProfile().profile_url);
    assert.equal(verifyPrivateMediaSignature(uploaded.assetId, signed.searchParams.get('exp'), false, signed.searchParams.get('sig')), true);
  } finally { clearStorageBindings(); }
});

test('profile update accepts an uploaded image in the current owner-scoped profile folder', async () => {
  let update;
  const useCase = new UpdateProfileUseCase({
    userRepository: {
      async findById() { return { id: 42, name: 'Patient', email: 'patient@example.com', phone: '9876543210' }; },
      async update(_id, payload) { update = payload; return payload; },
    },
    imageStorage: {
      async hasOwnedProfileImage(assetId, userId) {
        return assetId === profileAssetId && userId === 42;
      },
    },
  });

  await useCase.execute({
    userId: 42,
    name: 'Patient',
    email: 'patient@example.com',
    contact: '9876543210',
    profileUrl: profileUrl(profileAssetId),
    verifiedLogin: '9876543210',
  });

  assert.equal(update.profile_url, profileUrl(profileAssetId));
});

test('profile update rejects profile URLs for missing or another user’s R2 assets', async () => {
  let updateCalled = false;
  const useCase = new UpdateProfileUseCase({
    userRepository: {
      async findById() { return { id: 42, name: 'Patient', email: 'patient@example.com', phone: '9876543210' }; },
      async update() { updateCalled = true; },
    },
    imageStorage: { async hasOwnedProfileImage() { return false; } },
  });

  await assert.rejects(useCase.execute({
    userId: 42,
    name: 'Patient',
    email: 'patient@example.com',
    contact: '9876543210',
    profileUrl: profileUrl('f38e456e-a8a6-43c5-90fb-c4feec98f6b0'),
    verifiedLogin: '9876543210',
  }), /does not belong to this account/);
  assert.equal(updateCalled, false);
});
