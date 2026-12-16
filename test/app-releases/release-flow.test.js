import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import express from 'express';
import { Miniflare } from 'miniflare';
import { clearDatabaseBinding, runWithDatabaseBinding, setWorkerBindings } from '../../src/shared/database/runtime.js';
import { createAppReleaseRouter } from '../../src/modules/app-releases/app-release.routes.js';
import { createReleaseIngestRouter } from '../../src/modules/app-releases/ingest-release.routes.js';
import { createAdminReleaseRouter } from '../../src/modules/app-releases/admin-release.routes.js';

test('staged release flows through ingestion, publication, download and suspension', async () => {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'release-flow-test', compatibilityDate: '2026-11-16',
    manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }' } } },
    env: { DB: { type: 'd1', id: 'release-flow-db' }, RELEASES: { type: 'r2', name: 'release-flow-bucket' } },
  } }] });
  let server;
  try {
    const db = await runtime.getD1Database('DB');
    const bucket = await runtime.getR2Bucket('RELEASES');
    const token = 'secret-'.repeat(6);
    const signer = 'b'.repeat(64);
    setWorkerBindings({ DB: db, R2_APP_RELEASES_BUCKET: bucket, ANDROID_RELEASE_INGEST_TOKEN: token, ANDROID_DIRECT_SIGNER_SHA256: signer });
    const sql = await readFile(new URL('../../migrations/0017_app_releases.sql', import.meta.url), 'utf8');
    const trigger = sql.indexOf('CREATE TRIGGER');
    for (const statement of sql.slice(0, trigger).split(';').filter((part) => part.trim())) await db.prepare(statement).run();
    await db.prepare(sql.slice(trigger)).run();
    const bytes = Buffer.from('isolated APK fixture');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    await bucket.put(`direct/${sha256}.apk`, bytes, { customMetadata: { sha256 } });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => runWithDatabaseBinding(db, () => { req.user = { id: 'admin-test' }; next(); }));
    app.use('/ingest', createReleaseIngestRouter());
    app.use('/admin', createAdminReleaseRouter());
    app.use('/app', createAppReleaseRouter());
    app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ message: error.message }));
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const headers = { 'Content-Type': 'application/json', 'X-Release-Ingest-Token': token };
    const metadata = { packageId: 'com.drhair', versionName: '1.0.2', versionCode: 3, minSdk: 24,
      sizeBytes: bytes.length, sha256, signerSha256: signer, minSupportedBuild: 2, releaseNotes: 'Update notes' };
    const staged = await fetch(`${base}/ingest`, { method: 'POST', headers, body: JSON.stringify(metadata) });
    assert.equal(staged.status, 200);
    const id = (await staged.json()).data.id;
    assert.equal((await (await fetch(`${base}/app/downloads/android`)).json()).data, null);
    assert.equal((await fetch(`${base}/admin/${id}/publish`, { method: 'POST' })).status, 200);
    const update = await (await fetch(`${base}/app/updates?channel=direct&build=2&sdk=24`)).json();
    assert.equal(update.data.status, 'optional');
    assert.equal(update.data.release.sha256, sha256);
    const download = await fetch(`${base}/app/downloads/android/${id}/apk`);
    assert.equal(download.status, 200);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes);
    assert.equal((await fetch(`${base}/admin/${id}/suspend`, { method: 'POST', headers,
      body: JSON.stringify({ reason: 'Test suspension' }) })).status, 200);
    assert.equal((await fetch(`${base}/app/downloads/android/${id}/apk`)).status, 404);
    assert.equal((await (await fetch(`${base}/app/updates?channel=direct&build=2&sdk=24`)).json()).data.status, 'none');
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    clearDatabaseBinding();
    await runtime.dispose();
  }
});
