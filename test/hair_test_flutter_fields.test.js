import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BadRequestError, UnauthorizedError } from '../src/shared/errors/index.js';
import { SubmitHairTestUseCase } from '../src/modules/hair_test/application/SubmitHairTestUseCase.js';

const assetId = (digit) => `${digit}58e456e-a8a6-43c5-90fb-c4feec98f6b0`;

describe('Flutter hair assessment fields', () => {
  it('persists the current mobile questionnaire answers against the authenticated account', async () => {
    let saved;
    const useCase = new SubmitHairTestUseCase({
      hairTestRepository: { create: async (data) => { saved = data; return { ...data, reference_no: 'HT-2026-0001' }; } },
      imageStorage: {},
    });

    const result = await useCase.execute({
      userId: '42',
      formData: {
        full_name: 'Patient Name',
        age: '31',
        gender: 'Female',
        primary_concern: 'Temple thinning',
        stage: 'Stage 2',
        duration: '6 to 12 months',
        dandruff: 'Itchy scalp',
        gut_health: 'Sometimes bloated',
        stress_level: 'High',
        family_history: 'Yes',
      },
    });

    assert.equal(saved.userId, 42);
    assert.equal(saved.full_name, 'Patient Name');
    assert.equal(saved.age, 31);
    assert.equal(saved.gender, 'Female');
    assert.equal(saved.main_concern, 'Temple thinning');
    assert.equal(saved.hair_loss_stage, 'Stage 2');
    assert.equal(saved.duration, '6 to 12 months');
    assert.equal(saved.gut_health, 'Sometimes bloated');
    assert.equal(result.reference_no, 'HT-2026-0001');
  });

  it('persists original and optimized R2 file parts from the combined submit request', async () => {
    let saved;
    const keys = [assetId('1'), assetId('2')];
    const useCase = new SubmitHairTestUseCase({
      hairTestRepository: {
        create: async (data) => { saved = data; return { ...data, reference_no: 'HT-2026-0002' }; },
      },
      imageStorage: {
        async getAuthenticatedImage(publicId, options) {
          assert.equal(options.ownerUserId, '42');
          return {
            public_id: publicId,
            type: 'authenticated',
            secure_url: `https://api.drhair.local/api/v1/media/assets/${encodeURIComponent(publicId)}?sig=test`,
            format: publicId === keys[1] ? 'webp' : 'jpg',
            bytes: publicId === keys[1] ? 400 : 2_000_000,
          };
        },
        async deleteImage() {},
      },
    });

    await useCase.execute({
      userId: '42',
      formData: { full_name: 'Patient Name' },
      files: {
        photo_front: [{ publicId: keys[0], sha256: 'a'.repeat(64) }],
        photo_front_optimized: [{ publicId: keys[1], sha256: 'b'.repeat(64) }],
      },
    });

    assert.equal(saved.scalp_photos.length, 1);
    assert.equal(saved.scalp_photos[0].file_name, keys[0]);
    assert.equal(saved.scalp_photos[0].optimized_file_name, keys[1]);
    assert.equal(saved.scalp_photos[0].optimized_format, 'webp');
    assert.equal(saved.scalp_photos[0].optimized_bytes, 400);
    assert.equal(saved.scalp_photos[0].optimized_sha256, 'b'.repeat(64));
  });

  it('accepts the stable canonical URL returned after per-photo verification', async () => {
    let saved;
    const id = assetId('9');
    const useCase = new SubmitHairTestUseCase({
      hairTestRepository: { create: async (data) => { saved = data; return { ...data, reference_no: 'HT-URL-0001' }; } },
      imageStorage: {
        async getAuthenticatedImage(publicId, options) {
          assert.equal(publicId, id);
          assert.equal(options.ownerUserId, '42');
          return { public_id: publicId, type: 'authenticated', secure_url: 'https://api.test/signed', format: 'webp', bytes: 1200 };
        },
      },
    });
    await useCase.execute({
      userId: '42',
      formData: { full_name: 'Patient Name', photo_front_url: `/api/v1/media/assets/${id}` },
    });
    assert.equal(saved.scalp_photos.length, 1);
    assert.equal(saved.scalp_photos[0].file_name, id);
    assert.equal(saved.scalp_photos[0].format, 'webp');
  });

  it('persists all five named scalp angles from one assessment request', async () => {
    let saved;
    const angles = ['front', 'top', 'left', 'right', 'back'];
    const useCase = new SubmitHairTestUseCase({
      hairTestRepository: {
        create: async (data) => {
          saved = data;
          return { ...data, reference_no: 'HT-2026-0005' };
        },
      },
      imageStorage: {
        async getAuthenticatedImage(publicId) {
          return {
            public_id: publicId,
            type: 'authenticated',
            secure_url: `https://api.drhair.local/api/v1/media/assets/${encodeURIComponent(publicId)}?sig=test`,
            format: 'jpg',
            bytes: 800_000,
          };
        },
        async deleteImage() {},
      },
    });

    await useCase.execute({
      userId: '42',
      formData: { full_name: 'Synthetic Patient' },
      files: Object.fromEntries(angles.map((angle) => [
        `photo_${angle}`,
        [{ publicId: assetId(String(angles.indexOf(angle) + 1)) }],
      ])),
    });

    assert.deepEqual(saved.scalp_photos.map((photo) => photo.angle), angles);
    assert.equal(saved.scalp_photos.length, 5);
  });

  it('persists the patient selection order and rejects invalid ordering', async () => {
    let saved;
    const deleted = [];
    const useCase = new SubmitHairTestUseCase({
      hairTestRepository: { create: async (data) => { saved = data; return { ...data, reference_no: 'HT-ORDER' }; } },
      imageStorage: {
        async getAuthenticatedImage(publicId) {
          return { public_id: publicId, type: 'authenticated', secure_url: `https://example.test/${publicId}`, format: 'jpg', bytes: 100 };
        },
        async deleteImage(key) { deleted.push(key); },
      },
    });
    const files = Object.fromEntries(['front', 'top', 'back'].map((angle) => [
      `photo_${angle}`, [{ publicId: assetId(String(['front', 'top', 'back'].indexOf(angle) + 1)) }],
    ]));
    await useCase.execute({ userId: '42', formData: {
      full_name: 'Test Patient',
      photo_selection_order: JSON.stringify(['photo_back', 'photo_front', 'photo_top']),
    }, files });
    assert.deepEqual(saved.scalp_photos.map((photo) => photo.angle), ['back', 'front', 'top']);

    await assert.rejects(useCase.execute({ userId: '42', formData: {
      full_name: 'Test Patient', photo_selection_order: '["photo_front","photo_front"]',
    }, files }), BadRequestError);
    assert.equal(deleted.length, 3);
  });

  it('rejects a streamed R2 image owned by a different patient', async () => {
    const useCase = new SubmitHairTestUseCase({
      hairTestRepository: { create: async (data) => data },
      imageStorage: {
        async getAuthenticatedImage() { throw new Error('not found'); },
        async deleteImage() {},
      },
    });

    await assert.rejects(useCase.execute({
      userId: '42',
      formData: { full_name: 'Patient Name' },
      files: {
        photo_front: [{ publicId: assetId('4') }],
      },
    }), UnauthorizedError);
  });

  it('deletes streamed R2 images when questionnaire validation fails before persistence', async () => {
    const deleted = [];
    const useCase = new SubmitHairTestUseCase({
      hairTestRepository: { create: async (data) => data },
      imageStorage: {
        async deleteImage(key, options) { deleted.push({ key, options }); },
      },
    });
    await assert.rejects(useCase.execute({
      userId: '42',
      formData: {
        full_name: 'Patient Name',
        allergy_status: 'Yes, I have allergies',
        allergy_details: '',
      },
      files: { photo_front: [{ publicId: assetId('5') }] },
    }), BadRequestError);
    assert.deepEqual(deleted, [{
      key: assetId('5'),
      options: { deliveryType: 'authenticated', ownerUserId: '42' },
    }]);
  });
});
