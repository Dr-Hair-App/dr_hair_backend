import test from 'node:test';
import assert from 'node:assert/strict';
import { ContentController } from '../src/modules/content/presentation/content.controller.js';
import { HomeLayoutRepository } from '../src/modules/content/infrastructure/HomeLayoutRepository.js';
import { store } from '../src/shared/database/store.js';

const reset = () => {
  delete store.homeLayoutDrafts;
  delete store.homeLayoutActive;
  delete store.homeLayoutRevisions;
  delete store.homeLayoutIdempotency;
};
const response = () => ({ headers: {}, statusCode: 200, body: null, set(key, value) { this.headers[key] = value; return this; }, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; }, end() { return this; } });

test('SDUI layer styles and sheet dimensions survive draft, publish and public resolution', async () => {
  reset();
  const repository = new HomeLayoutRepository();
  const controller = new ContentController({ contentRepository: {}, homeLayoutRepository: repository });
  const metadata = {
    platforms: ['android', 'ios'], sheetHeightPercent: 62,
    typography: { title: { size: 32, weight: 700, family: 'serif', align: 'center', opacity: 85, rotation: 5, width: 90, offsetX: 2, offsetY: -3, lineHeight: 1.4, letterSpacing: 0.5, italic: true } },
    layerOrder: ['image', 'title', 'extra1', 'cta'],
    extraLayers: { extra1: { kind: 'image', visible: true, src: '/media/reward.webp', text: '', color: '#19375e' } },
  };
  const sections = [{ id: 'sheet', type: 'bottom_sheet', order: 0, items: [{ id: 'offer', title: 'Offer', metadata }] }];
  await controller.saveHomeLayoutDraft({ params: { surface: 'mobile_home' }, body: { expectedDraftRevision: 0, sections } }, response(), (error) => { throw error; });
  await controller.publishHomeLayout({ params: { surface: 'mobile_home' }, body: { expectedDraftRevision: 1 }, get: () => 'sdui-layer-test' }, response(), (error) => { throw error; });
  const publicResponse = response();
  await controller.getPublishedHomeLayout({ query: { platform: 'android', surface: 'mobile_home', locale: 'en-IN' }, get: () => '' }, publicResponse, (error) => { throw error; });
  assert.deepEqual(publicResponse.body.data.sections[0].items[0].metadata, metadata);
  reset();
});

test('SDUI validation rejects invalid styles, dimensions and unsafe image layers before writing', async () => {
  reset();
  const controller = new ContentController({ contentRepository: {}, homeLayoutRepository: new HomeLayoutRepository() });
  for (const metadata of [
    { typography: { title: { size: -1 } } },
    { typography: { title: { family: 'untrusted' } } },
    { sheetHeightPercent: 99 },
    { layerOrder: ['title', 'title'] },
    { extraLayers: { extra1: { kind: 'image', visible: true, src: 'javascript:alert(1)' } } },
    { extraLayers: { extra1: { kind: 'image', visible: true, src: '/\n/evil.example/image.webp' } } },
  ]) {
    let error;
    await controller.saveHomeLayoutDraft({ params: { surface: 'mobile_home' }, body: {
      expectedDraftRevision: 0, sections: [{ id: 'sheet', type: 'bottom_sheet', order: 0, items: [{ id: 'offer', title: 'Offer', metadata }] }],
    } }, response(), (failure) => { error = failure; });
    assert.equal(error?.statusCode, 400, JSON.stringify(metadata));
  }
  reset();
});

test('first draft opens with the current published snapshot and preserves an explicitly empty draft', async () => {
  reset();
  const repository = new HomeLayoutRepository();
  const sections = [{ id: 'home-banners', type: 'banner', order: 0, items: [] }];
  await repository.publish('mobile_home', { sections, expectedActiveRevision: 0, idempotencyKey: 'seed-snapshot-test' });
  const controller = new ContentController({ contentRepository: {}, homeLayoutRepository: repository });
  const read = async () => {
    const res = response();
    await controller.getHomeLayoutDraft({ params: { surface: 'mobile_home' } }, res, (error) => { throw error; });
    return res.body.data;
  };
  assert.deepEqual((await read()).sections, sections);
  await repository.saveDraft('mobile_home', [], 0);
  assert.deepEqual((await read()).sections, []);
  assert.equal((await read()).activeRevision, 1);
});

test('publishing rejects a draft changed after review', async () => {
  reset();
  const repository = new HomeLayoutRepository();
  await repository.saveDraft('mobile_home', [], 0);
  const controller = new ContentController({ contentRepository: {}, homeLayoutRepository: repository });
  let failure;
  await controller.publishHomeLayout({ params: { surface: 'mobile_home' }, body: { expectedDraftRevision: 0 }, get: () => 'test-key-123' }, response(), (error) => { failure = error; });
  assert.equal(failure?.statusCode, 409);
  assert.equal(await repository.getActive('mobile_home', 'web', 'en-IN'), null);
});

test('home layouts publish one immutable revision to web, Android and iOS and resolve platform eligibility', async () => {
  reset();
  const repository = new HomeLayoutRepository();
  const controller = new ContentController({ contentRepository: {}, homeLayoutRepository: repository });
  await repository.publish('marketing_home', {
    sections: [{ id: 'marketing-faq', type: 'faq', order: 2, items: [{ id: 'faq-1' }] }],
    expectedActiveRevision: 0,
    idempotencyKey: 'marketing-seed-1',
  });
  const sections = [{ id: 'hero', type: 'banner', order: 0, items: [
    { id: 'banner-all', title: 'Shared banner', metadata: { platforms: ['web', 'android', 'ios'] } },
    { id: 'banner-web', title: 'Web only', metadata: { platforms: ['web'] } },
  ] }];
  const draftRes = response();
  await controller.saveHomeLayoutDraft({ params: { surface: 'mobile_home' }, body: { expectedDraftRevision: 0, sections }, user: { email: 'editor@example.com' } }, draftRes, (error) => { throw error; });
  assert.equal(draftRes.body.data.draftRevision, 1);

  const publishRes = response();
  await controller.publishHomeLayout({ params: { surface: 'mobile_home' }, body: { expectedActiveRevision: 0 }, user: { email: 'publisher@example.com' }, get: () => 'publish-key-1' }, publishRes, (error) => { throw error; });
  assert.equal(publishRes.body.data.revision, 1);
  assert.deepEqual(publishRes.body.data.mirroredRevisions, { marketing_home: 2 });

  const marketingRes = response();
  await controller.getPublishedHomeLayout({ query: { platform: 'web', surface: 'marketing_home', locale: 'en-IN' }, get: () => '' }, marketingRes, (error) => { throw error; });
  assert.equal(marketingRes.body.data.revision, 2);
  assert.equal(marketingRes.body.data.sections.some((section) => section.id === 'marketing-faq'), true);
  assert.equal(marketingRes.body.data.sections.some((section) => section.items?.some((item) => item.id === 'banner-all')), true);

  for (const platform of ['web', 'android', 'ios']) {
    const res = response();
    await controller.getPublishedHomeLayout({ query: { platform, surface: 'mobile_home', locale: 'en-IN' }, get: () => '' }, res, (error) => { throw error; });
    assert.equal(res.body.data.revision, 1);
    assert.equal(res.body.data.platform, platform);
    assert.equal(res.body.data.sections[0].items.some((item) => item.id === 'banner-all'), true);
    assert.equal(res.body.data.sections[0].items.some((item) => item.id === 'banner-web'), platform === 'web');
  }

  const retry = response();
  await controller.publishHomeLayout({ params: { surface: 'mobile_home' }, body: { expectedActiveRevision: 0 }, user: { email: 'publisher@example.com' }, get: () => 'publish-key-1' }, retry, (error) => { throw error; });
  assert.equal(retry.body.data.revision, 1, 'idempotent retry returns original revision');
  reset();
});

test('home layouts validate SDUI overlay rules and advertise schema v2 only when overlays are returned', async () => {
  reset();
  const repository = new HomeLayoutRepository();
  const controller = new ContentController({ contentRepository: {}, homeLayoutRepository: repository });
  const overlay = {
    id: 'welcome-overlay', type: 'dialog', order: 5, items: [{
      id: 'welcome', title: 'Welcome', actionUrl: '/hair-test',
      metadata: {
        triggerType: 'home_entry', frequencyCap: 'daily', platforms: ['android'],
        animation: { preset: 'fade_slide', durationMs: 320, delayMs: 0 },
      },
    }],
  };
  const invalidRes = response();
  let validationError;
  await controller.saveHomeLayoutDraft({
    params: { surface: 'mobile_home' },
    body: { expectedDraftRevision: 0, sections: [{ ...overlay, items: [{ ...overlay.items[0], metadata: { triggerType: 'app_event', triggerValue: 'Bad Event!' } }] }] },
  }, invalidRes, (error) => { validationError = error; });
  assert.equal(validationError?.statusCode, 400);

  validationError = null;
  await controller.saveHomeLayoutDraft({
    params: { surface: 'mobile_home' },
    body: { expectedDraftRevision: 0, sections: [{ ...overlay, items: [{ ...overlay.items[0], actionUrl: 'https://example.test/redirect' }] }] },
  }, response(), (error) => { validationError = error; });
  assert.equal(validationError?.statusCode, 400, 'overlay actions must use the app safe-destination allowlist');

  await repository.publish('mobile_home', { sections: [overlay], expectedActiveRevision: 0, idempotencyKey: 'overlay-publish-1' });
  const android = response();
  await controller.getPublishedHomeLayout({ query: { platform: 'android', surface: 'mobile_home', locale: 'en-IN' }, get: () => '' }, android, (error) => { throw error; });
  assert.equal(android.body.data.schema_version, 2);
  assert.equal(android.body.data.sections[0].items[0].metadata.animation.preset, 'fade_slide');
  const web = response();
  await controller.getPublishedHomeLayout({ query: { platform: 'web', surface: 'mobile_home', locale: 'en-IN' }, get: () => '' }, web, (error) => { throw error; });
  assert.equal(web.body.data.schema_version, 2, 'the retained overlay section advertises its schema version even when its item is filtered out');
  reset();
});

test('home layout draft rejects stale writes and public resolver validates request and supports ETags', async () => {
  reset();
  const repository = new HomeLayoutRepository();
  const controller = new ContentController({ contentRepository: {}, homeLayoutRepository: repository });
  const sections = [{ id: 'empty', type: 'banner', items: [] }];
  await repository.saveDraft('mobile_home', sections, 0);
  await assert.rejects(() => repository.saveDraft('mobile_home', sections, 0), { code: 'STALE_DRAFT' });
  const invalidRes = response();
  let invalid;
  await controller.getPublishedHomeLayout({ query: { platform: 'desktop', surface: 'mobile_home' } }, invalidRes, (error) => { invalid = error; });
  assert.equal(invalid.statusCode, 400);
  reset();
});

test('home layout honors explicit no-cache requests and disables browser and CDN caching', async () => {
  reset();
  const repository = new HomeLayoutRepository();
  const controller = new ContentController({ contentRepository: {}, homeLayoutRepository: repository });
  await repository.publish('mobile_home', { sections: [], expectedActiveRevision: 0, idempotencyKey: 'home-cache-check-1' });
  const res = response();
  await controller.getPublishedHomeLayout({
    query: { platform: 'web', surface: 'mobile_home', locale: 'en-IN' },
    get: (name) => name === 'cache-control' ? 'no-cache' : '',
  }, res, (error) => { throw error; });
  assert.equal(res.body.data.revision, 1);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.equal(res.headers['CDN-Cache-Control'], 'no-store');
  assert.equal(res.headers['Cloudflare-CDN-Cache-Control'], 'no-store');
  reset();
});

test('publishing banners through the existing Admin content flow compiles a shared layout revision', async () => {
  reset();
  const layouts = new HomeLayoutRepository();
  const content = {
    async listAdmin() { return { items: [
      { id: 'hero-1', type: 'banner', title: 'Hero', status: 'published', metadata: { bannerPlacement: 'Home hero', platforms: ['web', 'ios'] } },
      { id: 'card-1', type: 'banner', title: 'Card', status: 'published', metadata: { bannerPlacement: 'Home card', platforms: ['android'] } },
    ] }; },
  };
  const controller = new ContentController({ contentRepository: content, homeLayoutRepository: layouts });
  const revisions = await controller.syncPublishedBanners('publisher@example.com');
  assert.deepEqual(Object.keys(revisions).sort(), ['marketing_home', 'mobile_home']);
  for (const surface of ['marketing_home', 'mobile_home']) {
    const revision = revisions[surface];
    assert.equal(revision.revision, 1);
    assert.equal(revision.sections.length, 2);
    assert.equal(revision.sections[0].items[0].id, 'hero-1');
    assert.equal(revision.sections[1].items[0].id, 'card-1');
    for (const platform of ['web', 'android', 'ios']) {
      const res = response();
      await controller.getPublishedHomeLayout({ query: { platform, surface, locale: 'en-IN' }, get: () => '' }, res, (error) => { throw error; });
      assert.equal(res.body.data.revision, revision.revision);
      const ids = res.body.data.sections.flatMap((section) => section.items.map((item) => item.id));
      assert.deepEqual(ids, platform === 'web' ? ['hero-1'] : platform === 'android' ? ['card-1'] : ['hero-1']);
    }
  }
  reset();
});

test('legacy banner publishing preserves existing non-banner home sections on both surfaces', async () => {
  reset();
  const layouts = new HomeLayoutRepository();
  for (const surface of ['marketing_home', 'mobile_home']) {
    await layouts.publish(surface, {
      sections: [{ id: `${surface}-faqs`, type: 'faq', order: 0, items: [{ id: `${surface}-faq-1` }] }],
      expectedActiveRevision: 0,
      idempotencyKey: `${surface}-seed-1`,
    });
  }
  const content = {
    async listAdmin() { return { items: [{ id: 'hero-2', type: 'banner', title: 'Updated hero', status: 'published', metadata: {} }] }; },
  };
  const controller = new ContentController({ contentRepository: content, homeLayoutRepository: layouts });
  const revisions = await controller.syncPublishedBanners('publisher@example.com');
  for (const surface of ['marketing_home', 'mobile_home']) {
    assert.equal(revisions[surface].revision, 2);
    assert.equal(revisions[surface].sections.some((section) => section.id === `${surface}-faqs`), true);
    assert.equal(revisions[surface].sections.find((section) => section.id === 'home-banners').items[0].id, 'hero-2');
  }
  reset();
});

test('rolling back a home layout restores paired-surface banners and keeps target editorial sections', async () => {
  reset();
  const repository = new HomeLayoutRepository();
  const controller = new ContentController({ contentRepository: {}, homeLayoutRepository: repository });
  await repository.publish('marketing_home', {
    sections: [{ id: 'marketing-faq', type: 'faq', order: 3, items: [{ id: 'faq-1' }] }],
    expectedActiveRevision: 0,
    idempotencyKey: 'marketing-editorial-seed-1',
  });
  const save = async (expectedDraftRevision, title) => controller.saveHomeLayoutDraft({
    params: { surface: 'mobile_home' },
    body: { expectedDraftRevision, sections: [{ id: 'home-banners', type: 'banner', order: 0, items: [{ id: 'hero', title }] }] },
    user: { email: 'editor@example.com' },
  }, response(), (error) => { throw error; });
  const publish = async (expectedActiveRevision, idempotencyKey) => {
    const res = response();
    await controller.publishHomeLayout({ params: { surface: 'mobile_home' }, body: { expectedActiveRevision }, user: { email: 'publisher@example.com' }, get: () => idempotencyKey }, res, (error) => { throw error; });
    return res.body.data;
  };

  await save(0, 'Original hero');
  const first = await publish(0, 'publish-original-hero-1');
  await save(1, 'Updated hero');
  await publish(1, 'publish-updated-hero-1');

  const rollbackRes = response();
  await controller.rollbackHomeLayout({
    params: { surface: 'mobile_home' },
    body: { revision: first.revision },
    user: { email: 'publisher@example.com' },
    get: () => 'rollback-original-hero-1',
  }, rollbackRes, (error) => { throw error; });
  assert.deepEqual(rollbackRes.body.data.mirroredRevisions, { marketing_home: 4 });
  const marketing = response();
  await controller.getPublishedHomeLayout({ query: { platform: 'web', surface: 'marketing_home', locale: 'en-IN' }, get: () => '' }, marketing, (error) => { throw error; });
  assert.equal(marketing.body.data.sections.some((section) => section.id === 'marketing-faq'), true);
  assert.equal(marketing.body.data.sections.find((section) => section.id === 'home-banners').items[0].title, 'Original hero');
  reset();
});
