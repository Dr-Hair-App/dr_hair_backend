import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import express from 'express';
import { Miniflare } from 'miniflare';
import { clearDatabaseBinding, runWithDatabaseBinding, setWorkerBindings } from '../../src/shared/database/runtime.js';
import { createAdminReleaseRouter } from '../../src/modules/app-releases/admin-release.routes.js';

async function applyMigration(db, path) {
  const sql = await readFile(new URL(path, import.meta.url), 'utf8');
  const triggerStart = sql.indexOf('CREATE TRIGGER');
  const regular = triggerStart >= 0 ? sql.slice(0, triggerStart) : sql;
  for (const statement of regular.split(';').filter((value) => value.trim())) await db.prepare(statement).run();
  if (triggerStart >= 0) await db.prepare(sql.slice(triggerStart)).run();
}

test('superadmin multipart APK upload streams to R2 and registers a checksum-verified release', async () => {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'release-upload-test', compatibilityDate: '2026-11-16',
    manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }' } } },
    env: { DB: { type: 'd1', id: 'release-upload-db' }, RELEASES: { type: 'r2', name: 'release-upload-bucket' } },
  } }] });
  let server;
  try {
    const db = await runtime.getD1Database('DB');
    const bucket = await runtime.getR2Bucket('RELEASES');
    setWorkerBindings({ DB: db, R2_APP_RELEASES_BUCKET: bucket, ANDROID_DIRECT_SIGNER_SHA256: 'b'.repeat(64) });
    await applyMigration(db, '../../migrations/0017_app_releases.sql');
    await applyMigration(db, '../../migrations/0018_app_release_uploads.sql');

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => runWithDatabaseBinding(db, () => { req.user = { email: 'release-admin@example.test' }; next(); }));
    app.use('/releases', createAdminReleaseRouter());
    app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ message: error.message }));
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}/releases`;
    const chunkBytes = 8 * 1024 * 1024;
    const file = new Uint8Array(chunkBytes + 19).fill(65);
    const sha256 = createHash('sha256').update(file).digest('hex');
    const start = await fetch(`${base}/uploads`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ packageId: 'com.drhair', versionName: '1.0.2', versionCode: 17,
        minSupportedBuild: 0, minSdk: 24, sizeBytes: file.length, sha256, signerSha256: 'b'.repeat(64),
        signatureVerified: true, releaseNotes: 'Direct download release' }) });
    assert.equal(start.status, 200);
    const { data } = await start.json();
    assert.equal(data.chunkBytes, chunkBytes);
    assert.equal(data.partCount, 2);

    for (let part = 0; part < 2; part += 1) {
      const chunk = file.slice(part * chunkBytes, Math.min(file.length, (part + 1) * chunkBytes));
      const response = await fetch(`${base}/uploads/${data.id}/parts/${part + 1}`, {
        method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: chunk,
      });
      assert.equal(response.status, 200);
    }
    const complete = await fetch(`${base}/uploads/${data.id}/complete`, { method: 'POST' });
    assert.equal(complete.status, 200);
    const release = await complete.json();
    assert.equal(release.data.status, 'verified');
    assert.equal(release.data.versionCode, 17);
    const stored = await bucket.get(`direct/${sha256}.apk`);
    assert.equal(stored.size, file.length);
    assert.equal(stored.customMetadata.sha256, sha256);
    assert.equal(await (await stored.arrayBuffer()).byteLength, file.length);
    const row = await db.prepare('SELECT status, action_actor FROM app_releases WHERE id = ?').bind(release.data.id).first();
    assert.equal(row.status, 'verified');
    assert.equal(row.action_actor, 'release-admin@example.test');
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    clearDatabaseBinding();
    await runtime.dispose();
  }
});

test('APK upload rejects a signer fingerprint outside the configured release key', async () => {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'release-upload-signer-test', compatibilityDate: '2026-11-16',
    manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }' } } },
    env: { DB: { type: 'd1', id: 'release-upload-signer-db' }, RELEASES: { type: 'r2', name: 'release-upload-signer-bucket' } },
  } }] });
  let server;
  try {
    const db = await runtime.getD1Database('DB');
    const bucket = await runtime.getR2Bucket('RELEASES');
    setWorkerBindings({ DB: db, R2_APP_RELEASES_BUCKET: bucket, ANDROID_DIRECT_SIGNER_SHA256: 'b'.repeat(64) });
    await applyMigration(db, '../../migrations/0017_app_releases.sql');
    await applyMigration(db, '../../migrations/0018_app_release_uploads.sql');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => runWithDatabaseBinding(db, () => { req.user = { id: 'release-admin' }; next(); }));
    app.use('/releases', createAdminReleaseRouter());
    app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ message: error.message }));
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const response = await fetch(`http://127.0.0.1:${server.address().port}/releases/uploads`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ packageId: 'com.drhair', versionName: '1.0.2', versionCode: 17, minSdk: 24,
        sizeBytes: 100, sha256: 'a'.repeat(64), signerSha256: 'c'.repeat(64), minSupportedBuild: 0, signatureVerified: true }),
    });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).message, 'APK signer does not match the approved direct release certificate.');
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    clearDatabaseBinding();
    await runtime.dispose();
  }
});
