import test from 'node:test';
import assert from 'node:assert/strict';
import { R2MediaMigration, rewriteMediaReference } from '../src/modules/media/infrastructure/R2MediaMigration.js';
import { verifyPrivateMediaSignature } from '../src/modules/media/infrastructure/R2MediaStorage.js';

const sourceKey = 'testing/drhair/images/user-42/assessment/photo.webp';
const destinationKey = 'users/42/testing/assessments/photo.webp';

function makeObject(key, entry) {
  return {
    key,
    size: entry.bytes.length,
    etag: entry.etag,
    customMetadata: { ...entry.customMetadata },
    httpMetadata: { ...entry.httpMetadata },
  };
}

function makeBucket(initial = []) {
  const objects = new Map(initial.map(([key, bytes, customMetadata = {}, httpMetadata = {}]) => [key, {
    bytes: Buffer.from(bytes),
    customMetadata: { ...customMetadata },
    httpMetadata: { ...httpMetadata },
    etag: Buffer.from(bytes).toString('hex').slice(0, 24),
  }]));
  return {
    objects,
    async list({ cursor, limit }) {
      const all = [...objects.entries()].sort(([left], [right]) => left.localeCompare(right));
      const start = cursor ? Number(cursor) : 0;
      const page = all.slice(start, start + limit).map(([key, entry]) => makeObject(key, entry));
      const next = start + page.length;
      return { objects: page, truncated: next < all.length, cursor: next < all.length ? String(next) : undefined };
    },
    async get(key) {
      const entry = objects.get(key);
      if (!entry) return null;
      const bytes = Buffer.from(entry.bytes);
      return {
        ...makeObject(key, entry),
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
        body: new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } }),
      };
    },
    async head(key) {
      const entry = objects.get(key);
      return entry ? makeObject(key, entry) : null;
    },
    async put(key, value, options = {}) {
      const bytes = Buffer.from(await new Response(value).arrayBuffer());
      objects.set(key, {
        bytes,
        customMetadata: { ...(options.customMetadata || {}) },
        httpMetadata: { ...(options.httpMetadata || {}) },
        etag: Buffer.from(bytes).toString('hex').slice(0, 24),
      });
    },
    async delete(key) { objects.delete(key); },
  };
}

const legacyMetadata = { ownerId: '42', purpose: 'assessment', visibility: 'private', assetId: 'photo' };

test('inventory pages are read-only, report both managed and unknown keys, and preserve the cursor', async () => {
  const bucket = makeBucket([
    [sourceKey, 'patient-image', legacyMetadata, { contentType: 'image/webp' }],
    ['testing/legacy/unrecognized.bin', 'unknown', {}, {}],
  ]);
  const migration = new R2MediaMigration({ bucket, environment: 'testing' });
  const first = await migration.inventoryPage({ limit: 1 });
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0].destinationKey, destinationKey);
  assert.equal(first.nextCursor, '1');
  assert.equal(bucket.objects.has(destinationKey), false);
  const second = await migration.inventoryPage({ limit: 1, cursor: first.nextCursor });
  assert.equal(second.items[0].status, 'unclassified');
});

test('reference rewrite refreshes private signatures when an API URL contains a legacy key', () => {
  const oldUrl = `https://api.example.test/api/v1/media/assets/${sourceKey.split('/').map(encodeURIComponent).join('/')}?exp=1&sig=expired`;
  const rewritten = rewriteMediaReference(oldUrl, sourceKey, destinationKey, 'private');
  const url = new URL(rewritten.value);
  const key = url.pathname.split('/api/v1/media/assets/')[1].split('/').map(decodeURIComponent).join('/');
  assert.equal(key, destinationKey);
  assert.equal(verifyPrivateMediaSignature(key, url.searchParams.get('exp'), false, url.searchParams.get('sig')), true);
  assert.equal(Number(url.searchParams.get('exp')) <= Math.floor(Date.now() / 1000) + 3600, true);
});

test('migration verifies copied bytes and references before removing the legacy source', async () => {
  const bucket = makeBucket([[sourceKey, 'patient-image', legacyMetadata, { contentType: 'image/webp', cacheControl: 'private, no-store' }]]);
  const rewritten = [];
  const migration = new R2MediaMigration({
    bucket,
    environment: 'testing',
    referenceRewriter: async (from, to, visibility) => { rewritten.push({ from, to, visibility }); },
  });

  const result = await migration.migratePage({ limit: 1 });
  assert.equal(result.items[0].status, 'migrated', JSON.stringify(result.items[0]));
  assert.deepEqual(rewritten, [{ from: sourceKey, to: destinationKey, visibility: 'private' }]);
  assert.equal(bucket.objects.has(sourceKey), false);
  assert.deepEqual(bucket.objects.get(destinationKey).bytes, Buffer.from('patient-image'));
  assert.equal(bucket.objects.get(destinationKey).customMetadata.visibility, 'private');
  assert.equal(bucket.objects.get(destinationKey).httpMetadata.contentType, 'image/webp');
});

test('migration repairs destination visibility metadata before deleting the verified source', async () => {
  const bytes = Buffer.from('same-content');
  const bucket = makeBucket([
    [sourceKey, bytes, legacyMetadata, { contentType: 'image/webp' }],
    [destinationKey, bytes, { visibility: 'public', ownerId: 'other-user' }, { contentType: 'image/webp' }],
  ]);
  const migration = new R2MediaMigration({
    bucket,
    database: {},
    environment: 'testing',
    referenceRewriter: async () => {},
  });

  const result = await migration.migratePage({ limit: 5 });

  assert.equal(result.items[0].status, 'migrated');
  assert.equal(bucket.objects.has(sourceKey), false);
  assert.equal(bucket.objects.get(destinationKey).customMetadata.visibility, 'private');
  assert.equal(bucket.objects.get(destinationKey).customMetadata.ownerId, '42');
  assert.equal(bucket.objects.get(destinationKey).customMetadata.environment, 'testing');
});

test('reference update failure retains the verified source for a safe retry', async () => {
  const bucket = makeBucket([[sourceKey, 'patient-image', legacyMetadata, { contentType: 'image/webp' }]]);
  let fail = true;
  const migration = new R2MediaMigration({
    bucket,
    environment: 'testing',
    referenceRewriter: async () => { if (fail) throw new Error('D1 is temporarily unavailable'); },
  });

  const failed = await migration.migratePage({ limit: 1 });
  assert.equal(failed.items[0].status, 'failed', JSON.stringify(failed.items[0]));
  assert.equal(bucket.objects.has(sourceKey), true);
  assert.equal(bucket.objects.has(destinationKey), true);

  fail = false;
  const retried = await migration.migratePage({ limit: 1 });
  assert.equal(retried.items[0].status, 'migrated');
  assert.equal(bucket.objects.has(sourceKey), false);
});

test('a conflicting destination, wrong environment, or unknown key never deletes the source', async () => {
  const bucket = makeBucket([
    [sourceKey, 'patient-image', legacyMetadata, {}],
    [destinationKey, 'different-existing-content', {}, {}],
    ['production/drhair/images/user-42/assessment/production.webp', 'other-environment', legacyMetadata, {}],
    ['testing/legacy/unrecognized.bin', 'unknown', {}, {}],
  ]);
  const migration = new R2MediaMigration({ bucket, environment: 'testing' });
  const result = await migration.migratePage({ limit: 10 });
  assert.equal(result.items.find((item) => item.sourceKey === sourceKey)?.status, 'failed');
  assert.equal(result.items.find((item) => item.sourceKey === 'production/drhair/images/user-42/assessment/production.webp')?.status, 'skipped_environment');
  assert.equal(result.items.find((item) => item.sourceKey === 'testing/legacy/unrecognized.bin')?.status, 'unclassified');
  assert.equal(bucket.objects.has(sourceKey), true);
  assert.equal(bucket.objects.has('testing/legacy/unrecognized.bin'), true);
});
