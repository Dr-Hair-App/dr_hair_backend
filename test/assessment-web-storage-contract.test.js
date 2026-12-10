import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import { readFile, readdir } from 'node:fs/promises';
import { setStorageBindings, clearStorageBindings } from '../src/shared/storage/runtime.js';
import { R2ImageStorage } from '../src/modules/media/infrastructure/R2ImageStorage.js';
import { VerifyAndStoreScalpPhotoUseCase } from '../src/modules/hair_test/application/VerifyAndStoreScalpPhotoUseCase.js';
import { SubmitHairTestUseCase } from '../src/modules/hair_test/application/SubmitHairTestUseCase.js';
import { HairTestRepository } from '../src/modules/hair_test/infrastructure/HairTestRepository.js';
import { ProcessQueuedAiAssessmentUseCase } from '../src/modules/hair_test/application/ProcessQueuedAiAssessmentUseCase.js';
import { runWithExecutionContext } from '../src/shared/runtime/execution-context.js';
import { runWithDatabaseBinding } from '../src/shared/database/runtime.js';

test('five verified asset URLs can be submitted and retried by their owner', async () => {
  const runtime = new Miniflare({ workers: [{ config: { name: 'isolated-assessment-test', compatibilityDate: '2026-11-16', manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }' } } }, env: { MEDIA: { type: 'r2', name: 'isolated-assessment-media' }, DB: { type: 'd1', id: 'isolated-assessment-db' } } } }] });
  try {
    const bucket = await runtime.getR2Bucket('MEDIA');
    const db = await runtime.getD1Database('DB');
    const migrations = (await readdir(new URL('../migrations/', import.meta.url))).filter((name) => name.endsWith('.sql')).sort();
    for (const migration of migrations) {
      const sql = await readFile(new URL(`../migrations/${migration}`, import.meta.url), 'utf8');
      const statements = sql.replace(/^\s*--.*$/gm, '').split(';').map((item) => item.trim()).filter(Boolean);
      for (const statement of statements) await db.prepare(statement).run();
    }
    setStorageBindings({ DRHAIR_DEPLOYMENT_ENV: 'testing', R2_MEDIA_BUCKET: bucket });
    await runWithDatabaseBinding(db, async () => {
    const storage = new R2ImageStorage();
    const verify = new VerifyAndStoreScalpPhotoUseCase({
      detectScalpImageUseCase: { execute: async () => ({ status: 'hairDetected' }) }, imageStorage: storage,
    });
    const image = Buffer.alloc(30);
    image.write('RIFF', 0); image.write('WEBP', 8); image.write('VP8X', 12);
    const angles = ['front', 'top', 'left', 'right', 'back'];
    const formData = { full_name: 'Synthetic patient', submission_key: 'c'.repeat(64), background_ai: 'true', photo_selection_order: JSON.stringify(angles.map((angle) => `photo_${angle}`)) };
    for (const angle of angles) {
      const result = await verify.execute({ userId: 98765439, imageBuffer: image, mimeType: 'image/webp', label: angle });
      formData[`photo_${angle}_url`] = result.asset_url;
    }
    const repository = new HairTestRepository();
    let completeAi;
    const processor = new ProcessQueuedAiAssessmentUseCase({ hairTestRepository: repository, geminiAiService: { generateHairTestAssessment: () => new Promise((resolve) => { completeAi = resolve; }) }, logger: {} });
    const submit = new SubmitHairTestUseCase({ hairTestRepository: repository, imageStorage: storage, processQueuedAiAssessmentUseCase: processor });
    const jobs = [];
    const first = await runWithExecutionContext({ waitUntil: (job) => jobs.push(job) }, () => submit.execute({ userId: 98765439, formData }));
    const retry = await submit.execute({ userId: 98765439, formData });
    assert.equal(first.reference_no, retry.reference_no);
    assert.equal(first.test.scalp_photos.length, 5);
    assert.deepEqual(first.test.scalp_photos.map((photo) => photo.angle), angles);
    assert.equal((await bucket.list()).objects.length, 5);
    assert.equal(first.ai_assessment_status, 'queued');
    assert.equal(jobs.length, 1);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(typeof completeAi, 'function');
    completeAi({ ai_status: 'ready', summary: 'Synthetic result' });
    await Promise.all(jobs);
    assert.equal((await repository.findBySubmissionKey(98765439, formData.submission_key)).ai_assessment_status, 'ready');
    assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM hair_tests').first()).count, 1);
    assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM media_assets WHERE deleted_at IS NULL').first()).count, 5);
    });
  } finally { clearStorageBindings(); await runtime.dispose(); }
});
