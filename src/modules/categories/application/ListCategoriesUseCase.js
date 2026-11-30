import { isDatabaseConnected } from '../../../shared/database/database.js';
import { ProductModel, VideoModel } from '../../../shared/database/models.js';
import { store } from '../../../shared/database/store.js';
import { getWorkerBindings } from '../../../shared/database/runtime.js';
import { registerCatalogCacheInvalidator } from '../../../shared/cache/catalog-cache-version.js';
import { CategoryRepository } from '../infrastructure/CategoryRepository.js';

const CATEGORY_CACHE_TTL_MS = 10_000;
const CATEGORY_CACHE_MAX_ENTRIES = 5;
const categoryResponseCache = new Map();
const cloneResponse = (value) => JSON.parse(JSON.stringify(value));

const invalidateCategoryResponseCache = () => categoryResponseCache.clear();
registerCatalogCacheInvalidator(invalidateCategoryResponseCache);

export class ListCategoriesUseCase {
  constructor({ productRepository, videoRepository, categoryRepository } = {}) {
    this.productRepository = productRepository;
    this.videoRepository = videoRepository;
    this.categoryRepository = categoryRepository || new CategoryRepository();
  }

  async execute({ type } = {}) {
    const normalizedType = typeof type === 'string' ? type.trim().toLowerCase() : '';
    const key = normalizedType || 'all';
    // This cache is isolate-local and only enabled when a Worker binding is
    // present. Mutations invalidate it via bumpCatalogCacheVersion().
    const workerCacheEnabled = Boolean(getWorkerBindings());
    if (workerCacheEnabled) {
      const cached = categoryResponseCache.get(key);
      if (cached && cached.expiresAt > Date.now()) return cloneResponse(cached.value);
      if (cached) categoryResponseCache.delete(key);
    }

    const response = await this._executeUncached(normalizedType);
    if (workerCacheEnabled) {
      if (categoryResponseCache.size >= CATEGORY_CACHE_MAX_ENTRIES) {
        const now = Date.now();
        for (const [cacheKey, entry] of categoryResponseCache) {
          if (entry.expiresAt <= now) categoryResponseCache.delete(cacheKey);
          if (categoryResponseCache.size < CATEGORY_CACHE_MAX_ENTRIES) break;
        }
        if (categoryResponseCache.size >= CATEGORY_CACHE_MAX_ENTRIES) {
          categoryResponseCache.delete(categoryResponseCache.keys().next().value);
        }
      }
      categoryResponseCache.set(key, {
        value: cloneResponse(response),
        expiresAt: Date.now() + CATEGORY_CACHE_TTL_MS,
      });
    }
    return response;
  }

  async _executeUncached(normalizedType) {

    if (normalizedType === 'products' || normalizedType === 'product') {
      return { products: await this._getProductCategories() };
    }
    if (normalizedType === 'videos' || normalizedType === 'video') {
      return { videos: await this._getVideoCategories() };
    }
    if (normalizedType === 'services' || normalizedType === 'service') {
      return {
        services: await this.categoryRepository.list({ type: 'services', status: 'active' }),
      };
    }
    if (normalizedType === 'concerns' || normalizedType === 'concern') {
      return {
        concerns: await this.categoryRepository.list({ type: 'concerns', status: 'active' }),
      };
    }

    const [productCategories, videoCategories, serviceCategories, clinicalConcerns] = await Promise.all([
      this._getProductCategories(),
      this._getVideoCategories(),
      this.categoryRepository.list({ type: 'services', status: 'active' }),
      this.categoryRepository.list({ type: 'concerns', status: 'active' }),
    ]);

    return {
      products: productCategories,
      videos: videoCategories,
      services: serviceCategories,
      concerns: clinicalConcerns,
    };
  }

  async _getProductCategories() {
    let products = [];
    if (isDatabaseConnected()) {
      products = await ProductModel.find({ status: 'active' })
        .select('root_cause root_causes')
        .lean();
    } else {
      products = Array.isArray(store.products)
        ? store.products.filter((product) => product.status === 'active')
        : [];
    }

    const counts = new Map();
    for (const product of products) {
      const causes = Array.isArray(product.root_causes || product.rootCauses)
        ? product.root_causes || product.rootCauses
        : [product.root_cause || product.rootCause];
      for (const value of causes) {
        const name = String(value || '').trim();
        if (!name) continue;
        const key = name.toLocaleLowerCase();
        const current = counts.get(key) || { name, count: 0 };
        current.count += 1;
        counts.set(key, current);
      }
    }

    return [
      {
        id: 'all', name: 'All', slug: 'all', type: 'product', icon: 'layout-grid',
        description: '', item_count: products.length,
      },
      ...[...counts.entries()]
        .sort(([, a], [, b]) => a.name.localeCompare(b.name))
        .map(([key, item]) => ({
          id: item.name,
          name: item.name,
          slug: key.replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, ''),
          type: 'product',
          icon: 'layout-grid',
          description: '',
          item_count: item.count,
        })),
    ];
  }

  async _getPublishedVideos() {
    try {
      if (isDatabaseConnected()) {
        return await VideoModel.find({ status: 'published' }).select('category tag author_name').lean();
      }
      return Array.isArray(store.videos) ? store.videos.filter((video) => video.status === 'published') : [];
    } catch (_) {
      return [];
    }
  }

  _getVideoCounts(publishedVideos = []) {
    const counts = { total: 0 };
    counts.total = publishedVideos.length;
    for (const video of publishedVideos) {
      const category = String(video.category || '').trim();
      if (!category) continue;
      const key = category.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
      if (key) counts[key] = (counts[key] || 0) + 1;
    }

    return counts;
  }

  async _getVideoCategories() {
    const [storedCategoriesResult, publishedVideos] = await Promise.all([
      this.categoryRepository.list({ type: 'video', status: 'active' }).catch(() => []),
      this._getPublishedVideos(),
    ]);
    const storedCategories = [...storedCategoriesResult];
    const videoCounts = this._getVideoCounts(publishedVideos);

    const knownSlugs = new Set(storedCategories.map((c) => (c.slug || '').toLowerCase()));
    const knownNames = new Set(storedCategories.map((c) => (c.name || '').toLowerCase()));

    for (const v of publishedVideos) {
      const cat = (v.category || '').trim();
      if (cat && cat.toLowerCase() !== 'all' && !knownNames.has(cat.toLowerCase())) {
        const slug = cat.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
        if (slug && !knownSlugs.has(slug)) {
          knownSlugs.add(slug);
          knownNames.add(cat.toLowerCase());
          storedCategories.push({
            id: slug.replace(/-/g, '_'),
            name: cat,
            slug,
            type: 'video',
            icon: 'film',
            status: 'active',
          });
        }
      }
    }

    const videoCategories = [
      {
        id: 'all',
        name: 'All Stories',
        slug: 'all',
        type: 'video',
        icon: 'film',
        item_count: videoCounts.total || publishedVideos.length || 0,
      },
    ];

    for (const cat of storedCategories) {
      const slugKey = (cat.slug || '').replace(/-/g, '_');
      const count =
        videoCounts[slugKey] ??
        publishedVideos.filter((v) => {
          const catStr = `${v.category || ''} ${v.tag || ''}`.toLowerCase();
          return catStr.includes(cat.name.toLowerCase()) || catStr.includes(cat.slug.toLowerCase());
        }).length;

      const formattedId =
        slugKey === 'hair_fall' || slugKey === 'doctor_advice'
          ? slugKey
          : cat.id?.startsWith('cat_')
            ? slugKey
            : cat.id || slugKey;

      videoCategories.push({
        id: formattedId,
        raw_id: cat._id || cat.id,
        name: cat.name,
        slug: cat.slug,
        type: 'video',
        icon: cat.icon || 'film',
        badge: cat.badge || null,
        description: cat.description || '',
        item_count: count,
      });
    }

    return videoCategories;
  }
}

