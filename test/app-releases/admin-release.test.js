import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import express from 'express';
import { Miniflare } from 'miniflare';
import { clearDatabaseBinding, runWithDatabaseBinding, setWorkerBindings } from '../../src/shared/database/runtime.js';
import { createAdminReleaseRouter } from '../../src/modules/app-releases/admin-release.routes.js';
import { createReleaseIngestRouter } from '../../src/modules/app-releases/ingest-release.routes.js';
import { publishedRelease } from '../../src/modules/app-releases/AppReleaseRepository.js';

test('suspending a published release atomically records the actor and removes it from public updates', async () => {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'release-admin-test', compatibilityDate: '2026-11-16',
    manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }' } } },
    env: { DB: { type: 'd1', id: 'release-admin-db' } },
  } }] });
  let server;
  try {
    const db = await runtime.getD1Database('DB');
    setWorkerBindings({ DB: db, ANDROID_RELEASE_INGEST_TOKEN: 's'.repeat(32), ANDROID_DIRECT_SIGNER_SHA256: 'b'.repeat(64), R2_APP_RELEASES_BUCKET: {
      async head() { return { size: 100, customMetadata: { sha256: 'a'.repeat(64) } }; },
    } });
    // D1 exec accepts one statement at a time. Use the migration parser already shipped with SQLite.
    const sql = await readFile(new URL('../../migrations/0017_app_releases.sql', import.meta.url), 'utf8');
    const triggerStart = sql.indexOf('CREATE TRIGGER');
    for (const statement of sql.slice(0, triggerStart).split(';').filter((value) => value.trim())) await db.prepare(statement).run();
    await db.prepare(sql.slice(triggerStart)).run();
    await db.prepare(`INSERT INTO app_releases (id,channel,package_id,version_name,version_code,min_supported_build,min_sdk,size_bytes,sha256,signer_sha256,object_key,status,published_at)
      VALUES ('release-3','direct','com.drhair','1.0.2',3,2,24,100,?,?, 'release-3.apk','published','2026-01-01T00:00:00Z')`).bind('a'.repeat(64), 'b'.repeat(64)).run();
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => runWithDatabaseBinding(db, () => { req.user = { id: 'admin-1' }; next(); }));
    app.use('/releases', createAdminReleaseRouter());
    app.use('/ingest', createReleaseIngestRouter());
    app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ message: error.message }));
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const url = `http://127.0.0.1:${server.address().port}/releases/release-3/suspend`;
    const suspend = () => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason: 'Bad release artifact' }) });
    assert.equal((await suspend()).status, 200);
    assert.equal((await suspend()).status, 409);
    assert.equal(await runWithDatabaseBinding(db, () => publishedRelease('direct')), null);
    const events = await db.prepare('SELECT * FROM app_release_audit').all();
    assert.equal(events.results.length, 1);
    assert.equal(events.results[0].actor, 'admin-1');
    assert.equal(events.results[0].reason, 'Bad release artifact');
    await db.prepare(`INSERT INTO app_releases (id,channel,package_id,version_name,version_code,min_supported_build,min_sdk,size_bytes,sha256,signer_sha256,object_key,status)
      VALUES ('release-4','direct','com.drhair','1.0.3',4,2,24,100,?,?, 'release-4.apk','verified')`).bind('a'.repeat(64), 'b'.repeat(64)).run();
    const publish = () => fetch(`http://127.0.0.1:${server.address().port}/releases/release-4/publish`, { method: 'POST' });
    assert.equal((await publish()).status, 200);
    assert.equal((await runWithDatabaseBinding(db, () => publishedRelease('direct'))).id, 'release-4');
    assert.equal((await publish()).status, 409);
    const metadata = { packageId: 'com.drhair', versionName: '1.0.4', versionCode: 5, minSdk: 24,
      sizeBytes: 100, sha256: 'a'.repeat(64), signerSha256: 'b'.repeat(64), minSupportedBuild: 2, releaseNotes: 'Fixes' };
    const ingest = (token, input = metadata) => fetch(`http://127.0.0.1:${server.address().port}/ingest`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-release-ingest-token': token }, body: JSON.stringify(input),
    });
    assert.equal((await ingest('wrong')).status, 403);
    assert.equal((await ingest('s'.repeat(32), { ...metadata, signerSha256: 'c'.repeat(64) })).status, 400);
    assert.equal((await ingest('s'.repeat(32))).status, 200);
    assert.equal((await (await ingest('s'.repeat(32))).json()).data.created, false);
    assert.equal((await ingest('s'.repeat(32), { ...metadata, minSupportedBuild: 4 })).status, 409);
    assert.equal((await ingest('s'.repeat(32), { ...metadata, releaseNotes: 'Different notes' })).status, 409);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    clearDatabaseBinding();
    await runtime.dispose();
  }
});
