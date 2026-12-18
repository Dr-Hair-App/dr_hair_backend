import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../../../shared/errors/index.js';
import { sendSuccess } from '../../../shared/utils/response.js';
import { LEGAL_POLICIES } from '../infrastructure/legalPoliciesData.js';
import { hasPermission } from '../../../shared/utils/admin-permissions.js';
import { bumpCatalogCacheVersion } from '../../../shared/cache/catalog-cache-version.js';
import { randomUUID } from 'node:crypto';
import { validateSduiLayers } from '../domain/sdui-layer-validation.js';

export class ContentController {
  constructor({ contentRepository, auditEventRepository = null, homeLayoutRepository = null }) {
    this.contentRepository = contentRepository;
    this.auditEventRepository = auditEventRepository;
    this.homeLayoutRepository = homeLayoutRepository;
  }

  syncPublishedBanners = async (actor = 'admin') => {
    if (!this.homeLayoutRepository) return null;
    const { items = [] } = await this.contentRepository.listAdmin({ type: 'banner', status: 'published', page: 1, limit: 100 });
    const toLayoutItem = (item) => ({
      id: item.id, type: 'banner', title: item.title, subtitle: item.subtitle || '', content: item.content || '',
      imageUrl: item.imageUrl || '', actionUrl: item.actionUrl || '', placement: item.placement || 'home',
      status: item.status, sortOrder: Number(item.sortOrder) || 0, metadata: item.metadata || {}, provenance: item.provenance || {},
    });
    const bannerSections = [
      { id: 'home-banners', type: 'banner', order: 0, items: items.filter((item) => item.metadata?.bannerPlacement !== 'Home card').map(toLayoutItem) },
      { id: 'home-cards', type: 'banner', order: 1, items: items.filter((item) => item.metadata?.bannerPlacement === 'Home card').map(toLayoutItem) },
    ];
    const revisions = {};
    for (const surface of ['marketing_home', 'mobile_home']) {
      const active = await this.homeLayoutRepository.getActive(surface, 'web', 'en-IN');
      const current = active
        ? await this.homeLayoutRepository.getRevision(surface, active.revision)
        : null;
      const sections = [
        ...(current?.sections || []).filter((section) => section.type !== 'banner'),
        ...bannerSections,
      ];
      revisions[surface] = await this.homeLayoutRepository.publish(surface, {
        sections,
        expectedActiveRevision: Number(active?.revision || 0),
        actor,
        idempotencyKey: `content-sync-${surface}-${randomUUID()}`,
      });
    }
    return revisions;
  };

  getPublishedHomeLayout = async (req, res, next) => {
    try {
      const platform = normalizePlatform(req.query?.platform);
      const surface = normalizeSurface(req.query?.surface);
      const locale = normalizeLocale(req.query?.locale);
      const active = await this.homeLayoutRepository.getActive(surface, platform, locale)
        || (locale !== 'en-IN' ? await this.homeLayoutRepository.getActive(surface, platform, 'en-IN') : null);
      const snapshot = active ? await this.homeLayoutRepository.getRevision(surface, active.revision) : null;
      const now = Date.now();
      const futureScheduleBoundary = (snapshot?.sections || []).flatMap((section) => section.items || []).flatMap((item) => {
        const metadata = item.metadata && typeof item.metadata === 'object' ? item.metadata : {};
        const endValue = metadata.endsAt || item.endsAt || '';
        const parsedEnd = Date.parse(endValue);
        const end = /^\d{4}-\d{2}-\d{2}$/.test(endValue) && Number.isFinite(parsedEnd) ? new Date(parsedEnd + 86400000).toISOString() : endValue;
        return [metadata.startsAt || item.startsAt, end];
      }).map((value) => Date.parse(value || '')).filter((time) => Number.isFinite(time) && time > now);
      const sections = await Promise.all((snapshot?.sections || []).filter((section) => SECTION_TYPES.has(section.type) && section.enabled !== false)
        .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.id).localeCompare(String(b.id)))
        .map(async (section) => ({ ...section,
        items: (await Promise.all((section.items || []).map(async (item) => {
          const metadata = item.metadata && typeof item.metadata === 'object' ? item.metadata : {};
          if (item.enabled === false) return null;
          const platforms = Array.isArray(metadata.platforms) ? metadata.platforms : Array.isArray(item.platforms) ? item.platforms : null;
          if (platforms && !platforms.includes(platform) && !platforms.includes('all')) return null;
          const start = Date.parse(metadata.startsAt || item.startsAt || '');
          const endValue = metadata.endsAt || item.endsAt || '';
          const parsedEnd = Date.parse(endValue);
          const end = /^\d{4}-\d{2}-\d{2}$/.test(endValue) && Number.isFinite(parsedEnd) ? parsedEnd + 86400000 : parsedEnd;
          if ((Number.isFinite(start) && now < start) || (Number.isFinite(end) && now >= end)) return null;
          if (typeof this.contentRepository.findById === 'function') {
            const current = await this.contentRepository.findById(item.id);
            if (current && (current.status !== 'published' || (section.type === 'story' && current.provenance?.consent_verified !== true))) return null;
          }
          return item;
        }))).filter(Boolean).sort((a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0) || String(a.id).localeCompare(String(b.id))),
      })));
      const validUntil = futureScheduleBoundary.length ? new Date(Math.min(...futureScheduleBoundary)).toISOString() : null;
      const contentHash = sections.flatMap((section) => section.items.map((item) => `${section.id}:${item.id}`)).join('|');
      const etag = `W/\"home-${surface}-${active?.revision || 0}-${platform}-${locale}-${hashString(contentHash)}\"`;
      res.set('ETag', etag);
      if (/(?:^|,)\s*(?:no-cache|no-store)\b/i.test(req.get('cache-control') || '')) {
        res.set('Cache-Control', 'no-store');
        res.set('CDN-Cache-Control', 'no-store');
        res.set('Cloudflare-CDN-Cache-Control', 'no-store');
        if (req.get('if-none-match') === etag) return res.status(304).end();
        const schemaVersion = sections.some((section) => section.type === 'dialog' || section.type === 'bottom_sheet') ? 2 : 1;
        return sendSuccess(res, { data: { schema_version: schemaVersion, revision: Number(active?.revision || 0), platform, surface, locale, valid_until: validUntil, sections } });
      }
      const ttl = validUntil ? Math.max(0, Math.min(15, Math.floor((Date.parse(validUntil) - now) / 1000))) : 15;
      res.set('Cache-Control', `public, max-age=${ttl}, s-maxage=${ttl}, stale-while-revalidate=0`);
      if (req.get('if-none-match') === etag) return res.status(304).end();
      const schemaVersion = sections.some((section) => section.type === 'dialog' || section.type === 'bottom_sheet') ? 2 : 1;
      return sendSuccess(res, { data: { schema_version: schemaVersion, revision: Number(active?.revision || 0), platform, surface, locale, valid_until: validUntil, sections } });
    } catch (error) { next(error); }
  };

  getHomeLayoutDraft = async (req, res, next) => {
    try {
      const surface = normalizeSurface(req.params.surface);
      const [draft, active] = await Promise.all([this.homeLayoutRepository.getDraft(surface), this.homeLayoutRepository.getActive(surface, 'web', 'en-IN')]);
      const snapshot = !draft && active ? await this.homeLayoutRepository.getRevision(surface, active.revision) : null;
      return sendSuccess(res, { data: { surface, draftRevision: Number(draft?.draftRevision || 0), sections: draft?.sections ?? snapshot?.sections ?? [], activeRevision: Number(active?.revision || 0) } });
    }
    catch (error) { next(error); }
  };

  saveHomeLayoutDraft = async (req, res, next) => {
    try { const surface = normalizeSurface(req.params.surface); const { expectedDraftRevision = 0, sections } = req.body || {}; validateSections(sections); const result = await this.homeLayoutRepository.saveDraft(surface, sections, expectedDraftRevision, req.user?.email || req.user?.login || 'admin'); return sendSuccess(res, { data: result }); }
    catch (error) { next(mapHomeLayoutError(error)); }
  };

  previewHomeLayout = async (req, res, next) => {
    try { normalizeSurface(req.params.surface); validateSections(req.body?.sections); return sendSuccess(res, { data: { schema_version: 1, revision: 0, sections: req.body.sections } }); }
    catch (error) { next(error); }
  };

  publishHomeLayout = async (req, res, next) => {
    try {
      const surface = normalizeSurface(req.params.surface); const draft = await this.homeLayoutRepository.getDraft(surface);
      if (!draft) throw new BadRequestError('Save a draft before publishing.');
      if (req.body?.expectedDraftRevision !== undefined && Number(req.body.expectedDraftRevision) !== Number(draft.draftRevision)) {
        const conflict = new Error('The draft changed after review. Reload and review it again.');
        conflict.statusCode = 409;
        throw conflict;
      }
      validateSections(draft.sections);
      const idempotencyKey = req.get('Idempotency-Key') || req.body?.idempotencyKey;
      if (typeof idempotencyKey !== 'string' || idempotencyKey.trim().length < 8 || idempotencyKey.length > 128) throw new BadRequestError('A valid Idempotency-Key is required to publish.');
      const actor = req.user?.email || req.user?.login || 'admin';
      const snapshot = await this.homeLayoutRepository.publish(surface, { sections: draft.sections, expectedActiveRevision: req.body?.expectedActiveRevision ?? 0, actor, idempotencyKey });
      const mirroredRevisions = await mirrorHomeBannerSections(this.homeLayoutRepository, surface, snapshot, actor, idempotencyKey);
      await this.auditEventRepository?.record?.({ actor: snapshot.createdBy, action: 'home_layout.published', target: `home-layout:${surface}`, metadata: { revision: snapshot.revision, mirroredRevisions } }).catch(() => null);
      await bumpCatalogCacheVersion();
      return sendSuccess(res, { message: 'Home layout published.', data: { ...snapshot, mirroredRevisions } });
    } catch (error) { next(mapHomeLayoutError(error)); }
  };

  listHomeLayoutRevisions = async (req, res, next) => {
    try { const surface = normalizeSurface(req.params.surface); return sendSuccess(res, { data: { items: await this.homeLayoutRepository.listRevisions(surface) } }); }
    catch (error) { next(error); }
  };

  rollbackHomeLayout = async (req, res, next) => {
    try {
      const surface = normalizeSurface(req.params.surface); const revision = Number(req.body?.revision);
      const snapshot = await this.homeLayoutRepository.getRevision(surface, revision);
      if (!snapshot) throw new NotFoundError('Home layout revision not found.');
      const active = await this.homeLayoutRepository.getActive(surface, 'web', 'en-IN');
      const idempotencyKey = req.get('Idempotency-Key');
      if (typeof idempotencyKey !== 'string' || idempotencyKey.trim().length < 8 || idempotencyKey.length > 128) throw new BadRequestError('A valid Idempotency-Key is required to roll back.');
      const actor = req.user?.email || 'admin';
      const rolledBack = await this.homeLayoutRepository.publish(surface, { sections: snapshot.sections, expectedActiveRevision: Number(active?.revision || 0), actor, idempotencyKey, rollbackFrom: revision });
      const mirroredRevisions = await mirrorHomeBannerSections(this.homeLayoutRepository, surface, rolledBack, actor, idempotencyKey);
      return sendSuccess(res, { message: `Rolled back from revision ${revision}.`, data: { ...rolledBack, mirroredRevisions } });
    } catch (error) { next(mapHomeLayoutError(error)); }
  };

  listPublishedContent = async (req, res, next) => {
    try {
      const { type, types, placement, limit, platform } = req.query || {};
      const normalizedPlatform = platform ? String(platform).trim().toLowerCase() : undefined;
      if (normalizedPlatform && !['web', 'android', 'ios'].includes(normalizedPlatform)) {
        throw new BadRequestError('Platform must be web, android, or ios.');
      }
      const normalizedTypes = String(types || '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean);
      const items = await this.contentRepository.listPublished({
        type,
        types: normalizedTypes,
        placement,
        limit,
        platform: normalizedPlatform,
      });
      return sendSuccess(res, { data: items });
    } catch (error) {
      next(error);
    }
  };

  listFaqs = async (req, res, next) => {
    try {
      const { placement, limit } = req.query || {};
      const items = await this.contentRepository.listPublished({ type: 'faq', placement, limit });
      return sendSuccess(res, { data: items });
    } catch (error) {
      next(error);
    }
  };

  listStories = async (req, res, next) => {
    try {
      const { limit } = req.query || {};
      const items = await this.contentRepository.listPublished({ type: 'story', limit });
      return sendSuccess(res, { data: items });
    } catch (error) {
      next(error);
    }
  };

  listTips = async (req, res, next) => {
    try {
      const { placement, limit } = req.query || {};
      const items = await this.contentRepository.listPublished({ type: 'tip', placement, limit });
      return sendSuccess(res, { data: items });
    } catch (error) {
      next(error);
    }
  };

  listPolicies = async (req, res, next) => {
    try {
      const summaryList = LEGAL_POLICIES.map((p) => ({
        slug: p.slug,
        type: p.type,
        title: p.title,
        last_updated: p.last_updated,
        effective_date: p.effective_date,
        summary: p.summary,
      }));
      return sendSuccess(res, { data: { items: summaryList } });
    } catch (error) {
      next(error);
    }
  };

  getPolicyBySlug = async (req, res, next) => {
    try {
      const { slug } = req.params;
      const policy = LEGAL_POLICIES.find(
        (p) => p.slug.toLowerCase() === (slug || '').toLowerCase() || p.type.toLowerCase() === (slug || '').toLowerCase(),
      );
      if (!policy) {
        throw new NotFoundError(`Policy with slug '${slug}' was not found.`);
      }
      return sendSuccess(res, { data: policy });
    } catch (error) {
      next(error);
    }
  };

  listAdmin = async (req, res, next) => {
    try {
      const { type, status, placement, page, limit } = req.query || {};
      const result = await this.contentRepository.listAdmin({ type, status, placement, page, limit });
      return sendSuccess(res, { data: result });
    } catch (error) {
      next(error);
    }
  };

  createContent = async (req, res, next) => {
    try {
      const {
        type,
        title,
        subtitle,
        content,
        imageUrl,
        actionUrl,
        placement = 'home',
        status = 'draft',
        patient_consent_confirmed = false,
        sortOrder = 0,
        metadata = {},
      } = req.body || {};

      if (status === 'published' && !hasPermission(req.user, 'content.publish')) {
        throw new ForbiddenError("Permission 'content.publish' is required to publish content.");
      }
      if (patient_consent_confirmed === true && !hasPermission(req.user, 'content.publish')) {
        throw new ForbiddenError("Permission 'content.publish' is required to confirm publication consent.");
      }
      if (status === 'published' && type === 'story' && patient_consent_confirmed !== true) {
        throw new BadRequestError('An authorized admin must confirm documented patient consent before publishing this story.');
      }

      const actor = String(req.user?.email || req.user?.login || 'Super Admin');
      const item = await this.contentRepository.create({
        type,
        title: title.trim(),
        subtitle,
        content,
        imageUrl,
        actionUrl,
        placement,
        status,
        provenance: {
          consent_verified: type === 'story' && patient_consent_confirmed === true,
          approved_by: status === 'published' ? actor : '',
          approved_at: status === 'published' ? new Date() : null,
        },
        sortOrder,
        metadata,
      });

      if (item.type === 'banner' && item.status === 'published') await this.syncPublishedBanners(actor);

      if (this.auditEventRepository?.record) {
        await this.auditEventRepository.record({
          actor,
          action: 'content.created',
          target: `content:${item.id}`,
          metadata: {
            id: item.id,
            type: item.type,
            title: item.title,
            status: item.status,
            patient_consent_confirmed: patient_consent_confirmed === true,
          },
        }).catch(() => null);
      }

      await bumpCatalogCacheVersion();
      return sendSuccess(res, { message: 'Content item created.', data: item, statusCode: 201 });
    } catch (error) {
      next(error);
    }
  };

  updateStatus = async (req, res, next) => {
    try {
      const { id } = req.params;
      const { status, note, patient_consent_confirmed = false } = req.body || {};
      if (!status || typeof status !== 'string') throw new BadRequestError('Status is required.');

      const current = await this.contentRepository.findById(id);
      if (!current) throw new NotFoundError('Content item not found.');
      if (status.trim() === 'published' && current.type === 'story' && current.provenance?.consent_verified !== true && patient_consent_confirmed !== true) {
        throw new BadRequestError('An authorized admin must confirm documented patient consent before publishing this story.');
      }
      const actor = String(req.user?.email || req.user?.login || 'Super Admin');
      const updated = await this.contentRepository.updateStatus(id, status.trim(), {
        approved_by: actor,
        note: typeof note === 'string' ? note.trim() : '',
        consent_verified: patient_consent_confirmed === true,
      });
      if (!updated) throw new NotFoundError('Content item not found.');
      if (current.type === 'banner' && (current.status === 'published' || updated.status === 'published')) await this.syncPublishedBanners(actor);

      if (this.auditEventRepository?.record) {
        await this.auditEventRepository.record({
          actor,
          action: 'content.status_updated',
          target: `content:${id}`,
          metadata: {
            id,
            status: updated.status,
            note,
            patient_consent_confirmed: patient_consent_confirmed === true,
          },
        }).catch(() => null);
      }

      await bumpCatalogCacheVersion();
      return sendSuccess(res, { message: 'Content status updated.', data: updated });
    } catch (error) {
      next(error);
    }
  };

  updateContent = async (req, res, next) => {
    try {
      const { id } = req.params;
      const current = await this.contentRepository.findById(id);
      if (!current) throw new NotFoundError('Content item not found.');
      if (current.status === 'published' && !hasPermission(req.user, 'content.publish')) {
        throw new ForbiddenError("Permission 'content.publish' is required to edit published content.");
      }
      const updates = req.body || {};
      const updated = await this.contentRepository.update(id, updates);
      if (!updated) throw new NotFoundError('Content item not found.');

      const actor = String(req.user?.email || req.user?.login || 'Super Admin');
      if (current.type === 'banner' && updated.status === 'published') await this.syncPublishedBanners(actor);
      if (this.auditEventRepository?.record) {
        await this.auditEventRepository.record({
          actor,
          action: 'content.updated',
          target: `content:${id}`,
          metadata: { id },
        }).catch(() => null);
      }

      await bumpCatalogCacheVersion();
      return sendSuccess(res, { message: 'Content item updated.', data: updated });
    } catch (error) {
      next(error);
    }
  };

  deleteContent = async (req, res, next) => {
    try {
      const { id } = req.params;
      const current = await this.contentRepository.findById(id);
      if (!current) throw new NotFoundError('Content item not found.');
      if (current.status === 'published' && !hasPermission(req.user, 'content.publish')) {
        throw new ForbiddenError("Permission 'content.publish' is required to delete published content.");
      }
      const deleted = await this.contentRepository.delete(id);
      if (!deleted) throw new NotFoundError('Content item not found.');

      const actor = String(req.user?.email || req.user?.login || 'Super Admin');
      if (current.type === 'banner' && current.status === 'published') await this.syncPublishedBanners(actor);
      if (this.auditEventRepository?.record) {
        await this.auditEventRepository.record({
          actor,
          action: 'content.deleted',
          target: `content:${id}`,
          metadata: { id },
        }).catch(() => null);
      }

      return sendSuccess(res, { message: 'Content item deleted.' });
    } catch (error) {
      next(error);
    }
  };
}

async function mirrorHomeBannerSections(repository, sourceSurface, sourceSnapshot, actor, idempotencyKey) {
  const targetSurface = sourceSurface === 'mobile_home' ? 'marketing_home'
    : sourceSurface === 'marketing_home' ? 'mobile_home' : null;
  if (!targetSurface) return {};
  const active = await repository.getActive(targetSurface, 'web', 'en-IN');
  const current = active ? await repository.getRevision(targetSurface, active.revision) : null;
  const sharedBanners = (sourceSnapshot.sections || []).filter((section) => section.type === 'banner');
  const sections = [
    ...(current?.sections || []).filter((section) => section.type !== 'banner'),
    ...sharedBanners,
  ];
  const mirrored = await repository.publish(targetSurface, {
    sections,
    expectedActiveRevision: Number(active?.revision || 0),
    actor,
    idempotencyKey: `home-mirror-${hashString(`${idempotencyKey}:${targetSurface}`)}`,
  });
  return { [targetSurface]: mirrored.revision };
}

const PLATFORMS = new Set(['web', 'android', 'ios']);
const SURFACES = new Set(['marketing_home', 'mobile_home', 'portal_home']);
const SECTION_TYPES = new Set(['banner', 'dialog', 'bottom_sheet', 'featured_products', 'faq', 'tip', 'video', 'review', 'story', 'clinic', 'treatment', 'custom']);
const OVERLAY_DESTINATIONS = new Set([
  '/hair-test',
  '/products',
  '/videos',
  '/reviews',
  '/clinic-appointment',
  '/wallet',
  '/referrals',
  '/orders',
  '/notifications',
]);
const OVERLAY_AUDIENCES = new Set([
  'all',
  'assessment_pending',
  'assessment_completed',
  'no_orders',
]);
const normalizePlatform = (value) => { const platform = String(value || '').trim().toLowerCase(); if (!PLATFORMS.has(platform)) throw new BadRequestError('Platform must be web, android, or ios.'); return platform; };
const normalizeSurface = (value) => { const surface = String(value || '').trim().toLowerCase(); if (!SURFACES.has(surface)) throw new BadRequestError('Surface must be marketing_home, mobile_home, or portal_home.'); return surface; };
const normalizeLocale = (value) => { const locale = String(value || 'en-IN').trim(); if (!/^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(locale)) throw new BadRequestError('Locale must be a valid BCP-47 language tag.'); return locale; };
function validateSections(sections) {
  if (!Array.isArray(sections)) throw new BadRequestError('sections must be an array.');
  const ids = new Set();
  for (const [index, section] of sections.entries()) {
    if (!section || typeof section !== 'object' || typeof section.id !== 'string' || !section.id.trim()) throw new BadRequestError(`sections[${index}].id is required.`);
    if (ids.has(section.id)) throw new BadRequestError(`sections[${index}].id must be unique.`);
    ids.add(section.id);
    if (typeof section.type !== 'string' || !section.type.trim() || section.type.length > 64) throw new BadRequestError(`sections[${index}].type is required.`);
    if (!Array.isArray(section.items)) throw new BadRequestError(`sections[${index}].items must be an array.`);
    if (section.items.some((item) => !item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id.trim())) throw new BadRequestError(`sections[${index}].items must have stable string IDs.`);
    for (const [itemIndex, item] of section.items.entries()) {
      for (const field of ['actionUrl', 'imageUrl']) {
        if (item[field] == null || item[field] === '') continue;
        const value = String(item[field]);
        const local = value.startsWith('/') && !value.startsWith('//');
        let https = false;
        try { const url = new URL(value); https = url.protocol === 'https:' && !url.username && !url.password; } catch { /* invalid URL */ }
        if (!local && !https) throw new BadRequestError(`sections[${index}].items[${itemIndex}].${field} must be a safe HTTPS or same-site URL.`);
      }
      const metadata = item.metadata && typeof item.metadata === 'object' && !Array.isArray(item.metadata) ? item.metadata : {};
      validateSduiLayers(metadata, `sections[${index}].items[${itemIndex}].metadata`);
      if (metadata.appearance !== undefined) {
        const appearance = metadata.appearance;
        if (!appearance || typeof appearance !== 'object' || Array.isArray(appearance)) throw new BadRequestError('Banner appearance must be an object.');
        const bounds = { fillOpacity: [0, 100], cornerRadius: [0, 48], strokeWidth: [0, 12], shadowBlur: [0, 48], shadowY: [-24, 24], shadowOpacity: [0, 100] };
        for (const [field, [min, max]] of Object.entries(bounds)) {
          if (appearance[field] !== undefined && (typeof appearance[field] !== 'number' || !Number.isFinite(appearance[field]) || appearance[field] < min || appearance[field] > max)) {
            throw new BadRequestError(`Banner appearance ${field} must be between ${min} and ${max}.`);
          }
        }
        for (const field of ['strokeColor', 'shadowColor']) {
          if (appearance[field] !== undefined && !/^#[0-9a-f]{6}$/i.test(String(appearance[field]))) throw new BadRequestError(`Banner appearance ${field} must be a six-digit hex color.`);
        }
      }
      if (section.type === 'dialog' || section.type === 'bottom_sheet') {
        if (typeof item.title !== 'string' || !item.title.trim() || item.title.length > 160) throw new BadRequestError(`sections[${index}].items[${itemIndex}].title must contain 1 to 160 characters.`);
        if (item.subtitle != null && (typeof item.subtitle !== 'string' || item.subtitle.length > 500)) throw new BadRequestError(`sections[${index}].items[${itemIndex}].subtitle must be at most 500 characters.`);
        if (item.content != null && (typeof item.content !== 'string' || item.content.length > 12000)) throw new BadRequestError(`sections[${index}].items[${itemIndex}].content must be at most 12000 characters.`);
        const overlayRoute = typeof item.actionUrl === 'string' ? item.actionUrl.trim() : '';
        if (overlayRoute && !OVERLAY_DESTINATIONS.has(overlayRoute) && !/^\/products\/[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,127}$/.test(overlayRoute)) {
          throw new BadRequestError(`sections[${index}].items[${itemIndex}].actionUrl must be a supported in-app destination.`);
        }
        const triggerType = metadata.triggerType ?? 'home_entry';
        if (!['home_entry', 'app_event'].includes(triggerType)) throw new BadRequestError(`sections[${index}].items[${itemIndex}].metadata.triggerType must be home_entry or app_event.`);
        if (triggerType === 'app_event' && (typeof metadata.triggerValue !== 'string' || !/^[a-z][a-z0-9_.-]{1,63}$/.test(metadata.triggerValue))) {
          throw new BadRequestError(`sections[${index}].items[${itemIndex}].metadata.triggerValue must be a valid event key.`);
        }
        if (metadata.frequencyCap !== undefined && !['session', 'daily'].includes(metadata.frequencyCap)) {
          throw new BadRequestError(`sections[${index}].items[${itemIndex}].metadata.frequencyCap must be session or daily.`);
        }
        if (metadata.platforms !== undefined && (!Array.isArray(metadata.platforms) || metadata.platforms.length === 0 || metadata.platforms.some((value) => !['web', 'android', 'ios'].includes(value)) || new Set(metadata.platforms).size !== metadata.platforms.length)) {
          throw new BadRequestError(`sections[${index}].items[${itemIndex}].metadata.platforms must contain unique web, android, or ios values.`);
        }
        if (metadata.targetAudience !== undefined && !OVERLAY_AUDIENCES.has(metadata.targetAudience)) {
          throw new BadRequestError(`sections[${index}].items[${itemIndex}].metadata.targetAudience is invalid.`);
        }
        for (const field of ['startsAt', 'endsAt']) {
          if (metadata[field] != null && metadata[field] !== '' && (typeof metadata[field] !== 'string' || !Number.isFinite(Date.parse(metadata[field])))) {
            throw new BadRequestError(`sections[${index}].items[${itemIndex}].metadata.${field} must be a valid date or timestamp.`);
          }
        }
        const endInstant = Date.parse(metadata.endsAt) + (/^\d{4}-\d{2}-\d{2}$/.test(metadata.endsAt || '') ? 86400000 : 0);
        if (metadata.startsAt && metadata.endsAt && endInstant <= Date.parse(metadata.startsAt)) {
          throw new BadRequestError(`sections[${index}].items[${itemIndex}].metadata.endsAt must be later than startsAt.`);
        }
        for (const field of ['backgroundColor', 'backgroundColorEnd', 'textColor', 'subtitleColor', 'messageColor', 'ctaColor', 'ctaTextColor']) {
          if (metadata[field] !== undefined && (typeof metadata[field] !== 'string' || !/^#[0-9a-f]{6}$/i.test(metadata[field]))) {
            throw new BadRequestError(`sections[${index}].items[${itemIndex}].metadata.${field} must be a six-digit hex color.`);
          }
        }
        if (metadata.dismissible !== undefined && typeof metadata.dismissible !== 'boolean') throw new BadRequestError(`sections[${index}].items[${itemIndex}].metadata.dismissible must be a boolean.`);
      }
      const animation = metadata.animation;
      if (animation !== undefined) {
        if (!animation || typeof animation !== 'object' || Array.isArray(animation)) throw new BadRequestError(`sections[${index}].items[${itemIndex}].metadata.animation must be an object.`);
        if (animation.preset !== undefined && !['none', 'fade', 'slide_up', 'scale', 'fade_slide'].includes(animation.preset)) {
          throw new BadRequestError(`sections[${index}].items[${itemIndex}].metadata.animation.preset is unsupported.`);
        }
        if (animation.durationMs !== undefined && (!Number.isInteger(animation.durationMs) || animation.durationMs < 0 || animation.durationMs > 1200)) {
          throw new BadRequestError(`sections[${index}].items[${itemIndex}].metadata.animation.durationMs must be an integer between 0 and 1200.`);
        }
        if (animation.delayMs !== undefined && (!Number.isInteger(animation.delayMs) || animation.delayMs < 0 || animation.delayMs > 1500)) {
          throw new BadRequestError(`sections[${index}].items[${itemIndex}].metadata.animation.delayMs must be an integer between 0 and 1500.`);
        }
      }
    }
  }
}
function mapHomeLayoutError(error) { return error?.statusCode === 409 ? new ConflictError(error.message, null, error.code) : error; }
function hashString(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  return (hash >>> 0).toString(36);
}

