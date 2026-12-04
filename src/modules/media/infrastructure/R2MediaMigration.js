import { createHash } from 'node:crypto';
import { getDatabaseBinding } from '../../../shared/database/runtime.js';
import { getMediaBucket, getMediaEnvironment } from '../../../shared/storage/runtime.js';
import { classifyLegacyMediaKey } from '../../../shared/storage/media-keys.js';
import { createPrivateDownloadUrl } from './R2MediaStorage.js';

const API_MEDIA_PATH = '/api/v1/media/assets/';
const PURPOSE_BY_CATEGORY = {
  profiles: 'profile',
  assessments: 'assessment',
  progress: 'progress',
  general: 'general',
  reports: 'clinical-report',
  products: 'product',
  content: 'content',
};

const resultRows = (value) => Array.isArray(value?.results) ? value.results : [];

function safeIdentifier(value) {
  return typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(value);
}

function decodedMediaKey(pathname) {
  const marker = pathname.indexOf(API_MEDIA_PATH);
  if (marker < 0) return null;
  try {
    return pathname.slice(marker + API_MEDIA_PATH.length)
      .split('/')
      .map((part) => decodeURIComponent(part))
      .join('/');
  } catch {
    return null;
  }
}

/** Rewrites a stored object key or its API URL; unrelated strings are untouched. */
export function rewriteMediaReference(value, sourceKey, destinationKey, visibility) {
  if (value === sourceKey) return { value: destinationKey, changed: true };
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return { value, changed: false };
  let url;
  try { url = new URL(value); } catch { return { value, changed: false }; }
  if (decodedMediaKey(url.pathname) !== sourceKey) return { value, changed: false };

  if (visibility === 'private') {
    const attachment = url.searchParams.get('attachment') === '1';
    const extension = destinationKey.split('/').at(-1)?.split('.').at(-1) || 'webp';
    return {
      value: createPrivateDownloadUrl(destinationKey, extension, { expiresInSeconds: 3600, attachment }),
      changed: true,
    };
  }

  url.pathname = `${API_MEDIA_PATH}${destinationKey.split('/').map(encodeURIComponent).join('/')}`;
  url.searchParams.delete('exp');
  url.searchParams.delete('sig');
  url.searchParams.delete('attachment');
  return { value: url.toString(), changed: true };
}

function rewriteJsonValue(value, sourceKey, destinationKey, visibility) {
  if (typeof value === 'string') return rewriteMediaReference(value, sourceKey, destinationKey, visibility);
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const rewritten = rewriteJsonValue(item, sourceKey, destinationKey, visibility);
      changed ||= rewritten.changed;
      return rewritten.value;
    });
    return { value: next, changed };
  }
  if (!value || typeof value !== 'object') return { value, changed: false };
  let changed = false;
  const next = {};
  for (const [key, item] of Object.entries(value)) {
    const rewritten = rewriteJsonValue(item, sourceKey, destinationKey, visibility);
    changed ||= rewritten.changed;
    next[key] = rewritten.value;
  }
  return { value: next, changed };
}

async function all(statement) {
  return resultRows(await statement.all());
}

async function rewriteD1References({ database, sourceKey, destinationKey, visibility }) {
  if (!database || typeof database.prepare !== 'function') throw new Error('D1 is required to migrate R2 media references.');

  await database.prepare(`
    UPDATE media_assets
    SET source_key = CASE WHEN source_key = ? THEN ? ELSE source_key END,
        derivative_key = CASE WHEN derivative_key = ? THEN ? ELSE derivative_key END,
        visibility = ?,
        updated_at = CURRENT_TIMESTAMP
    WHERE source_key = ? OR derivative_key = ?
  `).bind(sourceKey, destinationKey, sourceKey, destinationKey, visibility, sourceKey, sourceKey).run();

  const tables = await all(database.prepare(`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'media_assets'
    ORDER BY name
  `));
  for (const tableRow of tables) {
    const table = tableRow.name;
    if (!safeIdentifier(table)) continue;
    const columns = await all(database.prepare(`PRAGMA table_info("${table}")`));
    const names = new Set(columns.map((column) => column.name));
    if (!names.has('row_key') || !names.has('payload')) continue;
    const tableSql = `"${table}"`;
    const hasUpdatedAt = names.has('updated_at');
    let lastKey = '';
    while (true) {
      const rows = await all(database.prepare(`
        SELECT row_key, payload FROM ${tableSql}
        WHERE row_key > ? ORDER BY row_key LIMIT 100
      `).bind(lastKey));
      if (!rows.length) break;
      for (const row of rows) {
        const parsed = JSON.parse(row.payload);
        const rewritten = rewriteJsonValue(parsed, sourceKey, destinationKey, visibility);
        if (!rewritten.changed) continue;
        const sql = hasUpdatedAt
          ? `UPDATE ${tableSql} SET payload = ?, updated_at = CURRENT_TIMESTAMP WHERE row_key = ? AND payload = ?`
          : `UPDATE ${tableSql} SET payload = ? WHERE row_key = ? AND payload = ?`;
        const result = await database.prepare(sql).bind(JSON.stringify(rewritten.value), row.row_key, row.payload).run();
        const changes = Number(result?.meta?.changes ?? result?.changes);
        if (Number.isFinite(changes) && changes === 0) {
          throw new Error('A D1 media reference changed during migration; retry this page.');
        }
      }
      lastKey = String(rows.at(-1).row_key);
      if (rows.length < 100) break;
    }
  }

  const indexed = await all(database.prepare(`
    SELECT asset_id FROM media_assets WHERE source_key = ? OR derivative_key = ? LIMIT 1
  `).bind(sourceKey, sourceKey));
  if (indexed.length) throw new Error('D1 media asset references still point to the legacy R2 key.');

  for (const tableRow of tables) {
    const table = tableRow.name;
    if (!safeIdentifier(table)) continue;
    const columns = await all(database.prepare(`PRAGMA table_info("${table}")`));
    const names = new Set(columns.map((column) => column.name));
    if (!names.has('row_key') || !names.has('payload')) continue;
    let lastKey = '';
    while (true) {
      const rows = await all(database.prepare(`
        SELECT row_key, payload FROM "${table}"
        WHERE row_key > ? ORDER BY row_key LIMIT 100
      `).bind(lastKey));
      if (!rows.length) break;
      if (rows.some((row) => rewriteJsonValue(JSON.parse(row.payload), sourceKey, destinationKey, visibility).changed)) {
        throw new Error('D1 media references still point to the legacy R2 key.');
      }
      lastKey = String(rows.at(-1).row_key);
      if (rows.length < 100) break;
    }
  }
}

async function sha256Stream(stream) {
  if (!stream) throw new Error('R2 returned an object without a readable body.');
  const hash = createHash('sha256');
  const reader = stream.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      hash.update(value);
    }
    return hash.digest('hex');
  } finally {
    reader.releaseLock();
  }
}

async function putStream(bucket, key, source, options) {
  if (typeof FixedLengthStream === 'function') {
    const fixed = new FixedLengthStream(source.size);
    await Promise.all([
      bucket.put(key, fixed.readable, options),
      source.body.pipeTo(fixed.writable),
    ]);
    return;
  }
  const data = await source.arrayBuffer();
  await bucket.put(key, data, options);
}

function normalizedLimit(value, fallback, maximum) {
  const limit = Number(value ?? fallback);
  if (!Number.isInteger(limit) || limit < 1 || limit > maximum) {
    throw new TypeError(`R2 media migration page size must be between 1 and ${maximum}.`);
  }
  return limit;
}

function inventoryItem(object, environment) {
  const classified = classifyLegacyMediaKey(object.key, object.customMetadata || {});
  if (object.key.startsWith('users/') || object.key.startsWith('public/')) {
    return { sourceKey: object.key, destinationKey: null, size: Number(object.size || 0), status: 'already_migrated' };
  }
  if (!classified) return { sourceKey: object.key, destinationKey: null, size: Number(object.size || 0), status: 'unclassified' };
  if (classified.environment !== environment) {
    return { sourceKey: object.key, destinationKey: classified.destinationKey, size: Number(object.size || 0), status: 'skipped_environment' };
  }
  return { sourceKey: object.key, destinationKey: classified.destinationKey, size: Number(object.size || 0), status: 'ready' };
}

function normalizedMetadata(source, classified, checksum) {
  const visibility = classified.root === 'users' ? 'private' : 'public';
  const purpose = source.customMetadata?.purpose || PURPOSE_BY_CATEGORY[classified.category];
  return {
    visibility,
    customMetadata: {
      ...(source.customMetadata || {}),
      ...(classified.userId ? { ownerId: classified.userId } : {}),
      purpose,
      visibility,
      environment: classified.environment,
      sha256: checksum,
    },
    httpMetadata: {
      ...(source.httpMetadata || {}),
      cacheControl: visibility === 'private' ? 'private, no-store' : 'public, max-age=86400',
    },
  };
}

function hasNormalizedMetadata(object, normalized) {
  const customMetadata = object?.customMetadata || {};
  const httpMetadata = object?.httpMetadata || {};
  return Object.entries(normalized.customMetadata)
    .every(([key, value]) => customMetadata[key] === value)
    && Object.entries(normalized.httpMetadata)
      .every(([key, value]) => httpMetadata[key] === value);
}

function safeErrorMessage(error) {
  return String(error?.message || error?.name || 'migration_error')
    .replace(/[\r\n\u0000-\u001f]/g, ' ')
    .slice(0, 180);
}

export class R2MediaMigration {
  constructor({ bucket = getMediaBucket(), database = getDatabaseBinding(), environment = getMediaEnvironment(), referenceRewriter = null } = {}) {
    this.bucket = bucket;
    this.database = database;
    this.environment = environment;
    this.referenceRewriter = referenceRewriter || ((sourceKey, destinationKey, visibility) => rewriteD1References({
      database: this.database,
      sourceKey,
      destinationKey,
      visibility,
    }));
  }

  async _list({ cursor = null, limit, maximum }) {
    if (!this.bucket || typeof this.bucket.list !== 'function') throw new Error('R2_MEDIA_BUCKET listing is unavailable.');
    const options = { limit: normalizedLimit(limit, maximum === 50 ? 50 : 5, maximum), include: ['httpMetadata', 'customMetadata'] };
    if (typeof cursor === 'string' && cursor) options.cursor = cursor;
    const page = await this.bucket.list(options);
    return {
      items: (page.objects || []).map((object) => inventoryItem(object, this.environment)),
      nextCursor: page.truncated ? page.cursor || null : null,
      truncated: Boolean(page.truncated),
    };
  }

  async inventoryPage(options = {}) {
    const page = await this._list({ ...options, maximum: 50 });
    return {
      environment: this.environment,
      scanned: page.items.length,
      ready: page.items.filter((item) => item.status === 'ready').length,
      unclassified: page.items.filter((item) => item.status === 'unclassified').length,
      nextCursor: page.nextCursor,
      items: page.items,
    };
  }

  async _migrateObject(sourceKey, destinationKey) {
    const classified = classifyLegacyMediaKey(sourceKey, (await this.bucket.head(sourceKey))?.customMetadata || {});
    if (!classified || classified.destinationKey !== destinationKey) throw new Error('Legacy key classification changed during migration.');
    if (classified.environment !== this.environment) throw new Error('Legacy key belongs to a different Worker environment.');
    const source = await this.bucket.get(sourceKey);
    if (!source) return { status: 'skipped_missing', sourceKey, destinationKey };
    const checksum = await sha256Stream(source.body);
    const metadata = normalizedMetadata(source, classified, checksum);
    let existing = await this.bucket.get(destinationKey);
    if (existing) {
      const destinationChecksum = await sha256Stream(existing.body);
      if (Number(existing.size) !== Number(source.size) || destinationChecksum !== checksum) {
        throw new Error('Destination object already exists with different content.');
      }
    }
    if (!existing || !hasNormalizedMetadata(existing, metadata)) {
      const copySource = await this.bucket.get(sourceKey);
      if (!copySource) return { status: 'skipped_missing', sourceKey, destinationKey };
      await putStream(this.bucket, destinationKey, copySource, {
        httpMetadata: metadata.httpMetadata,
        customMetadata: metadata.customMetadata,
      });
    }

    const copied = await this.bucket.get(destinationKey);
    if (!copied) throw new Error('Copied object could not be read back from R2.');
    const copiedChecksum = await sha256Stream(copied.body);
    if (Number(copied.size) !== Number(source.size) || copiedChecksum !== checksum
      || !hasNormalizedMetadata(copied, metadata)) {
      throw new Error('Copied object failed its size, SHA-256, or metadata verification.');
    }

    await this.referenceRewriter(sourceKey, destinationKey, metadata.visibility);
    const verification = await this.bucket.get(destinationKey);
    if (!verification || Number(verification.size) !== Number(source.size)
      || await sha256Stream(verification.body) !== checksum) {
      throw new Error('Destination verification failed before source deletion.');
    }
    await this.bucket.delete(sourceKey);
    return { status: 'migrated', sourceKey, destinationKey, size: Number(source.size), sha256: checksum };
  }

  async migratePage(options = {}) {
    const page = await this._list({ ...options, maximum: 10 });
    const items = [];
    for (const item of page.items) {
      if (item.status !== 'ready') {
        items.push(item);
        continue;
      }
      try {
        items.push(await this._migrateObject(item.sourceKey, item.destinationKey));
      } catch (error) {
        items.push({
          status: 'failed',
          sourceKey: item.sourceKey,
          destinationKey: item.destinationKey,
          message: safeErrorMessage(error),
        });
      }
    }
    return {
      environment: this.environment,
      migrated: items.filter((item) => item.status === 'migrated').length,
      failed: items.filter((item) => item.status === 'failed').length,
      unclassified: items.filter((item) => item.status === 'unclassified').length,
      nextCursor: page.nextCursor,
      items,
    };
  }
}

export { rewriteD1References };
