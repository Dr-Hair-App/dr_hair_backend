import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import express from 'express';
import { Miniflare } from 'miniflare';
import { applyD1Migration } from './helpers/d1-migrations.js';
import { runWithDatabaseBinding } from '../src/shared/database/runtime.js';
import { ContentController } from '../src/modules/content/presentation/content.controller.js';
import { HomeLayoutRepository } from '../src/modules/content/infrastructure/HomeLayoutRepository.js';

test('home layout HTTP handlers persist and publish an isolated D1 draft', async () => {
  const runtime = new Miniflare({ workers: [{ config: { name: 'sdui-audit', compatibilityDate: '2026-11-16', manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }' } } }, env: { DB: { type: 'd1', id: 'sdui-audit-db' } } } }] });
  let server;
  try {
    const db = await runtime.getD1Database('DB');
    await applyD1Migration(db, await readFile(new URL('../migrations/0014_home_layouts.sql', import.meta.url), 'utf8'));
    const controller = new ContentController({ contentRepository: {}, homeLayoutRepository: new HomeLayoutRepository() });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => runWithDatabaseBinding(db, () => { req.user = { email: 'audit@example.test' }; next(); }));
    app.get('/draft/:surface', controller.getHomeLayoutDraft);
    app.post('/preview/:surface', controller.previewHomeLayout);
    app.put('/draft/:surface', controller.saveHomeLayoutDraft);
    app.post('/publish/:surface', controller.publishHomeLayout);
    app.get('/public', controller.getPublishedHomeLayout);
    app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ message: error.message }));
    server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const write = (url, method, data) => fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'audit-publish-123' }, body: JSON.stringify(data) });
    const sections = [{ id: 'audit-dialog', type: 'dialog', order: 0, items: [{ id: 'audit-item', title: 'Audit dialog', metadata: { platforms: ['web', 'android'], triggerType: 'home_entry', targetAudience: 'assessment_completed' } }] }];
    assert.equal((await write('/preview/mobile_home', 'POST', { sections })).status, 200);
    assert.equal((await write('/draft/mobile_home', 'PUT', { expectedDraftRevision: 0, sections })).status, 200);
    assert.equal((await (await fetch(base + '/draft/mobile_home')).json()).data.draftRevision, 1);
    assert.equal((await write('/draft/mobile_home', 'PUT', { expectedDraftRevision: 0, sections })).status, 409);
    const published = await write('/publish/mobile_home', 'POST', { expectedDraftRevision: 1 });
    assert.equal(published.status, 200, await published.clone().text());
    const resolved = await (await fetch(base + '/public?platform=web&surface=mobile_home&locale=en-IN')).json();
    assert.equal(resolved.data.sections[0].items[0].metadata.targetAudience, 'assessment_completed');
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM home_layout_revisions WHERE json_extract(payload, '$.surface') = 'mobile_home'").first()).n, 1);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await runtime.dispose();
  }
});
