import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { VerifyAndStoreScalpPhotoUseCase } from '../src/modules/hair_test/application/VerifyAndStoreScalpPhotoUseCase.js';

describe('VerifyAndStoreScalpPhotoUseCase', () => {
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
