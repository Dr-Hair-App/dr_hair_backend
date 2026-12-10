import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import express from 'express';
import { Miniflare } from 'miniflare';
import { runWithDatabaseBinding } from '../src/shared/database/runtime.js';
import { setStorageBindings, clearStorageBindings } from '../src/shared/storage/runtime.js';
import { uploadProgressPhotos, parseProgressCheckInMultipart, cleanupPatientUploadOnError } from '../src/shared/middlewares/patient-media-upload.middleware.js';
import { PatientClinicalController } from '../src/modules/patient/presentation/patient-clinical.controller.js';
import { ProgressCheckInRepository } from '../src/modules/patient/infrastructure/ProgressCheckInRepository.js';
import { R2ImageStorage } from '../src/modules/media/infrastructure/R2ImageStorage.js';

test('a multipart progress check-in is saved through actual upload middleware', async (t) => {
  const runtime = new Miniflare({ workers: [{ config: { name: 'isolated-progress-http', compatibilityDate: '2026-11-16', manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }' } } }, env: { MEDIA: { type: 'r2', name: 'isolated-progress-media' }, DB: { type: 'd1', id: 'isolated-progress-http-db' } } } }] });
  let server;
  try {
    const db = await runtime.getD1Database('DB');
    const bucket = await runtime.getR2Bucket('MEDIA');
    for (const migration of (await readdir(new URL('../migrations/', import.meta.url))).filter((name) => name.endsWith('.sql')).sort()) {
      const sql = await readFile(new URL(`../migrations/${migration}`, import.meta.url), 'utf8');
      for (const statement of sql.replace(/^\s*--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean)) await db.prepare(statement).run();
    }
    setStorageBindings({ DRHAIR_DEPLOYMENT_ENV: 'testing', R2_MEDIA_BUCKET: bucket });
    const controller = new PatientClinicalController({ progressCheckInRepository: new ProgressCheckInRepository(), imageStorage: new R2ImageStorage() });
    const app = express();
    app.use((req, _res, next) => runWithDatabaseBinding(db, () => { req.user = { id: 42, role: 'user' }; next(); }));
    app.post('/progress', uploadProgressPhotos, parseProgressCheckInMultipart, controller.createProgressCheckIn, cleanupPatientUploadOnError);
    app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ message: error.message }));
    server = await new Promise((resolve) => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    await t.test('rejects an unsupported MIME type without storing media', async () => {
      const invalid = new FormData();
      invalid.set('payload', JSON.stringify({ id: 'invalid-checkin', date: '2026-12-10T00:00:00Z' }));
      invalid.set('photo_front', new Blob(['not an image'], { type: 'text/plain' }), 'front.txt');
      const rejected = await fetch(`http://127.0.0.1:${server.address().port}/progress`, { method: 'POST', body: invalid });
      assert.equal(rejected.status, 400);
      assert.equal((await bucket.list()).objects.length, 0);
      assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM media_assets').first()).count, 0);
    });
    const image = Buffer.alloc(30); image.write('RIFF', 0); image.write('WEBP', 8); image.write('VP8X', 12);
    const form = new FormData();
    form.set('payload', JSON.stringify({ id: 'test-checkin', date: '2026-12-10T00:00:00Z' }));
    form.set('photo_front', new Blob([image], { type: 'image/webp' }), 'front.webp');
    const response = await fetch(`http://127.0.0.1:${server.address().port}/progress`, { method: 'POST', body: form });
    const result = await response.json();
    if (!response.ok) {
      await t.test('a failed upload leaves neither an R2 object nor an active media record', async () => {
        assert.equal((await bucket.list()).objects.length, 0);
        assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM media_assets WHERE deleted_at IS NULL').first()).count, 0);
      });
    }
    assert.equal(response.status, 201, JSON.stringify(result));
    assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM patient_progress_checkins').first()).count, 1);
  } finally {
    if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    clearStorageBindings();
    await runtime.dispose();
  }
});
