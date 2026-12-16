import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import express from 'express';
import { Miniflare } from 'miniflare';
import { clearDatabaseBinding, runWithDatabaseBinding, setWorkerBindings } from '../../src/shared/database/runtime.js';
import { createAppReleaseRouter } from '../../src/modules/app-releases/app-release.routes.js';

test('published APK is delivered with range support and is unavailable after suspension', async () => {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'release-download-test', compatibilityDate: '2026-11-16',
    manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }' } } },
    env: { DB: { type: 'd1', id: 'release-download-db' }, RELEASES: { type: 'r2', name: 'release-download-bucket' } },
  } }] });
  let server;
  try {
    const db = await runtime.getD1Database('DB');
    const bucket = await runtime.getR2Bucket('RELEASES');
    setWorkerBindings({ DB: db, R2_APP_RELEASES_BUCKET: bucket });
    const sql = await readFile(new URL('../../migrations/0017_app_releases.sql', import.meta.url), 'utf8');
    const trigger = sql.indexOf('CREATE TRIGGER');
    for (const statement of sql.slice(0, trigger).split(';').filter((part) => part.trim())) await db.prepare(statement).run();
    await db.prepare(sql.slice(trigger)).run();
    await bucket.put('direct/test.apk', '0123456789');
    await db.prepare(`INSERT INTO app_releases (id,channel,package_id,version_name,version_code,min_supported_build,min_sdk,size_bytes,sha256,signer_sha256,object_key,status,published_at)
      VALUES ('release-3','direct','com.drhair','1.0.2',3,2,24,10,?,?, 'direct/test.apk','published','2026-01-01T00:00:00Z')`).bind('a'.repeat(64), 'b'.repeat(64)).run();
    const app = express();
    app.use((req, _res, next) => runWithDatabaseBinding(db, next));
    app.use('/app', createAppReleaseRouter());
    app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ message: error.message }));
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}/app`;
    const metadata = await (await fetch(`${base}/downloads/android`)).json();
    assert.equal(metadata.data.versionCode, 3);
    assert.equal(metadata.data.object_key, undefined);
    const update = await (await fetch(`${base}/updates?channel=direct&build=2&sdk=24`)).json();
    assert.equal(update.data.status, 'optional');
    const url = `${base}/downloads/android/release-3/apk`;
    const range = await fetch(url, { headers: { Range: 'bytes=2-5' } });
    assert.equal(range.status, 206);
    assert.equal(range.headers.get('content-range'), 'bytes 2-5/10');
    assert.equal(await range.text(), '2345');
    assert.equal((await fetch(url, { headers: { Range: 'bytes=20-' } })).status, 416);
    const head = await fetch(url, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), '10');
    await db.prepare("UPDATE app_releases SET status='suspended' WHERE id='release-3'").run();
    assert.equal((await fetch(url)).status, 404);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    clearDatabaseBinding();
    await runtime.dispose();
  }
});
