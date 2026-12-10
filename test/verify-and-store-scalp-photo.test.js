import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { VerifyAndStoreScalpPhotoUseCase } from '../src/modules/hair_test/application/VerifyAndStoreScalpPhotoUseCase.js';
import { R2ImageStorage } from '../src/modules/media/infrastructure/R2ImageStorage.js';
import { setStorageBindings, clearStorageBindings } from '../src/shared/storage/runtime.js';
import { SubmitHairTestUseCase } from '../src/modules/hair_test/application/SubmitHairTestUseCase.js';

describe('VerifyAndStoreScalpPhotoUseCase', () => {
  it('returns an owner-scoped asset ID from the real storage adapter', async () => {
    const objects = new Map();
    setStorageBindings({ DRHAIR_DEPLOYMENT_ENV: 'testing', R2_MEDIA_BUCKET: {
      async put(key, data) { objects.set(key, data); },
      async get(key) { return objects.has(key) ? { size: objects.get(key).length } : null; },
      async delete(key) { objects.delete(key); },
    } });
    try {
      const image = Buffer.alloc(30);
      image.write('RIFF', 0); image.write('WEBP', 8); image.write('VP8X', 12);
      const storage = new R2ImageStorage();
      const useCase = new VerifyAndStoreScalpPhotoUseCase({
        detectScalpImageUseCase: { execute: async () => ({ status: 'hairDetected' }) }, imageStorage: storage,
      });
      const result = await useCase.execute({ userId: 42, imageBuffer: image, mimeType: 'image/webp' });
      assert.match(result.asset_id, /^[a-f\d-]{36}$/i);
      assert.equal(result.asset_url, `/api/v1/media/assets/${result.asset_id}`);
      assert.equal((await storage.getAuthenticatedImage(result.asset_id, { ownerUserId: 42 })).public_id, result.asset_id);
      await assert.rejects(storage.getAuthenticatedImage(result.asset_id, { ownerUserId: 43 }), /not found/i);
      let persisted = false;
      const submit = new SubmitHairTestUseCase({
        hairTestRepository: { async create() { persisted = true; } }, imageStorage: storage,
      });
      await assert.rejects(submit.execute({ userId: 43, formData: { full_name: 'Synthetic patient', photo_front_url: result.asset_url } }), /private image/i);
      assert.equal(persisted, false);
    } finally { clearStorageBindings(); }
  });
  it('does not store a photo unless AI confirms a clear scalp photo', async () => {
    let uploads = 0;
    const useCase = new VerifyAndStoreScalpPhotoUseCase({
      detectScalpImageUseCase: { execute: async () => ({ status: 'lowClarity', is_hair: false }) },
      imageStorage: { uploadImage: async () => { uploads += 1; } },
    });
    const result = await useCase.execute({
      userId: '12',
      imageBuffer: Buffer.from('verification'),
      mimeType: 'image/jpeg',
      originalBuffer: Buffer.from('original'),
      originalMimeType: 'image/jpeg',
      label: 'Front Hairline',
    });
    assert.equal(result.status, 'lowClarity');
    assert.equal(result.asset_id, undefined);
    assert.equal(uploads, 0);
  });

  it('stores one verified original as a private assessment asset', async () => {
    const calls = [];
    const useCase = new VerifyAndStoreScalpPhotoUseCase({
      detectScalpImageUseCase: { execute: async (input) => ({ status: 'hairDetected', is_hair: true, confidence: 0.97, input }) },
      imageStorage: { uploadImage: async (...args) => { calls.push(args); return { publicId: 'asset-123', format: 'webp', bytes: 42 }; } },
    });
    const originalBuffer = Buffer.from('original');
    const result = await useCase.execute({
      userId: '12',
      imageBuffer: Buffer.from('verification'),
      mimeType: 'image/jpeg',
      originalBuffer,
      originalMimeType: 'image/webp',
      label: 'Crown / Top',
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], originalBuffer);
    assert.equal(calls[0][1], 'user-12/assessment');
    assert.deepEqual(calls[0][3], { deliveryType: 'authenticated', contentType: 'image/webp' });
    assert.equal(result.status, 'hairDetected');
    assert.equal(result.asset_id, 'asset-123');
    assert.equal(result.asset_url, '/api/v1/media/assets/asset-123');
  });

  it('stores the verified frontend WebP without requiring a duplicate original part', async () => {
    const calls = [];
    const useCase = new VerifyAndStoreScalpPhotoUseCase({
      detectScalpImageUseCase: { execute: async (input) => ({ status: 'hairDetected', input }) },
      imageStorage: { uploadImage: async (...args) => { calls.push(args); return { publicId: 'asset-webp', format: 'webp' }; } },
    });
    const webp = Buffer.from('verified-webp');
    const result = await useCase.execute({ userId: '12', imageBuffer: webp, mimeType: 'image/webp', label: 'Front' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], webp);
    assert.equal(calls[0][3].contentType, 'image/webp');
    assert.equal(result.asset_id, 'asset-webp');
  });

  it('does not store when verification is unavailable', async () => {
    let uploads = 0;
    const useCase = new VerifyAndStoreScalpPhotoUseCase({
      detectScalpImageUseCase: { execute: async () => ({ status: 'verificationUnavailable' }) },
      imageStorage: { uploadImage: async () => { uploads += 1; } },
    });
    const result = await useCase.execute({
      userId: '12', imageBuffer: Buffer.from('preview'), mimeType: 'image/jpeg',
      originalBuffer: Buffer.from('original'), originalMimeType: 'image/webp',
    });
    assert.equal(result.status, 'verificationUnavailable');
    assert.equal(uploads, 0);
  });
});
