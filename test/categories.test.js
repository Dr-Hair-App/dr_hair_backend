import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/app.js';
import { store } from '../src/shared/database/store.js';
import { ListCategoriesUseCase } from '../src/modules/categories/application/ListCategoriesUseCase.js';
import { setWorkerBindings, clearDatabaseBinding } from '../src/shared/database/runtime.js';
import { bumpCatalogCacheVersion } from '../src/shared/cache/catalog-cache-version.js';

describe('Categories Endpoints', () => {
  it('loads only the requested category data for a typed request', async () => {
    const calls = [];
    const useCase = new ListCategoriesUseCase({
      categoryRepository: {
        async list({ type }) {
          calls.push(type);
          return [];
        },
      },
    });

    const result = await useCase.execute({ type: 'services' });

    assert.deepEqual(result, { services: [] });
    assert.deepEqual(calls, ['services']);
  });

  it('reads published videos once when building video categories', async () => {
    const useCase = new ListCategoriesUseCase({
      categoryRepository: {
        async list() {
          return [{ id: 'cat_video_hair_fall', name: 'Hair Fall', slug: 'hair-fall', type: 'video' }];
        },
      },
    });
    let videoReads = 0;
    useCase._getPublishedVideos = async () => {
      videoReads += 1;
      return [{ category: 'Hair Fall', tag: 'Hair Fall' }];
    };

    const result = await useCase.execute({ type: 'video' });

    assert.equal(videoReads, 1);
    assert.equal(result.videos[0].item_count, 1);
    assert.equal(result.videos[1].item_count, 1);
  });

  it('caches Worker category responses briefly and invalidates them when catalog data changes', async () => {
    setWorkerBindings({ DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) } });
    const useCase = new ListCategoriesUseCase({ categoryRepository: { async list() { return []; } } });
    let reads = 0;
    useCase._executeUncached = async () => ({ value: ++reads });
    try {
      assert.deepEqual(await useCase.execute({ type: 'services' }), { value: 1 });
      assert.deepEqual(await useCase.execute({ type: 'services' }), { value: 1 });
      await bumpCatalogCacheVersion({ async put() {} });
      assert.deepEqual(await useCase.execute({ type: 'services' }), { value: 2 });
    } finally {
      clearDatabaseBinding();
    }
  });

  it('returns all platform categories from /api/v1/categories', async () => {
    const { app } = createApp();
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const port = server.address().port;

    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/categories`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.status, 'success');
      assert(body.data.products && Array.isArray(body.data.products));
      assert(body.data.videos && Array.isArray(body.data.videos));
      assert(body.data.services && Array.isArray(body.data.services));
      assert(body.data.concerns && Array.isArray(body.data.concerns));

      // Validate product category structure
      const allProductCat = body.data.products.find((c) => c.id === 'all');
      assert(allProductCat);
      assert.equal(allProductCat.slug, 'all');
      assert.equal(typeof allProductCat.item_count, 'number');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('filters by type=products on /api/v1/categories?type=products', async () => {
    const { app } = createApp();
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const port = server.address().port;

    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/categories?type=products`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.status, 'success');
      assert(body.data.products);
      assert.equal(body.data.videos, undefined);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('returns product categories directly on /api/v1/products/categories', async () => {
    const { app } = createApp();
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const port = server.address().port;

    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/products/categories`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.status, 'success');
      assert(Array.isArray(body.data));
      assert(body.data.some((category) => category.id === 'all'));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('derives patient product filters from active product concern tags', async () => {
    const previousProducts = store.products;
    store.products = [
      { id: 'prod-1', status: 'active', root_causes: ['Scalp balance', 'Hair density'] },
      { id: 'prod-2', status: 'active', root_causes: ['Scalp balance'] },
      { id: 'prod-3', status: 'draft', root_causes: ['Inactive concern'] },
    ];
    const { app } = createApp();
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const port = server.address().port;

    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/products/categories`);
      const body = await res.json();
      assert.equal(res.status, 200);
      assert(body.data.some((category) => category.id === 'Scalp balance' && category.item_count === 2));
      assert(body.data.some((category) => category.id === 'Hair density' && category.item_count === 1));
      assert.equal(body.data.some((category) => category.id === 'Inactive concern'), false);
    } finally {
      store.products = previousProducts;
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('returns video categories on /api/v1/videos/categories', async () => {
    const { app } = createApp();
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const port = server.address().port;

    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/videos/categories`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.status, 'success');
      assert(Array.isArray(body.data));
      assert(body.data.length > 0);
      assert(body.data.some((c) => c.id === 'hair_fall'));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

