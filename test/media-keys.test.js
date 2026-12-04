import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyLegacyMediaKey,
  publicMediaKey,
  userMediaKey,
} from '../src/shared/storage/media-keys.js';
import { clearStorageBindings, getMediaEnvironment, setStorageBindings } from '../src/shared/storage/runtime.js';

test('user media keys keep user, environment, and category beneath the users root', () => {
  assert.equal(userMediaKey({
    userId: '42',
    environment: 'testing',
    category: 'assessments',
    assetId: 'a1b2',
    extension: 'webp',
  }), 'users/42/testing/assessments/a1b2.webp');
});

test('public media keys keep environment and category beneath the public root', () => {
  assert.equal(publicMediaKey({
    environment: 'production',
    category: 'products',
    assetId: 'a1b2',
    extension: 'webp',
  }), 'public/production/products/a1b2.webp');
});

test('key builders reject path traversal and unsupported categories', () => {
  assert.throws(() => userMediaKey({
    userId: '../42', environment: 'testing', category: 'assessments', assetId: 'id', extension: 'webp',
  }), /user ID/i);
  assert.throws(() => userMediaKey({
    userId: '42', environment: 'production', category: '../public', assetId: 'id', extension: 'webp',
  }), /category/i);
  assert.throws(() => publicMediaKey({
    environment: 'testing', category: 'products', assetId: '../id', extension: 'webp',
  }), /asset ID/i);
  assert.throws(() => publicMediaKey({
    environment: 'testing', category: 'products', assetId: 'id', extension: '../webp',
  }), /extension/i);
});

test('legacy patient keys map into the private root for their existing environment', () => {
  assert.deepEqual(classifyLegacyMediaKey(
    'testing/drhair/images/user-42/assessment/a1b2.webp',
    { ownerId: '42', purpose: 'assessment', visibility: 'private' },
  ), {
    root: 'users',
    userId: '42',
    environment: 'testing',
    category: 'assessments',
    destinationKey: 'users/42/testing/assessments/a1b2.webp',
  });
});

test('legacy Admin product keys map into the public root for their environment', () => {
  assert.deepEqual(classifyLegacyMediaKey(
    'production/drhair/images/admin/product/a1b2.webp',
    { purpose: 'product', visibility: 'public' },
  ), {
    root: 'public',
    userId: null,
    environment: 'production',
    category: 'products',
    destinationKey: 'public/production/products/a1b2.webp',
  });
});

test('legacy report derivatives retain their original leaf name and private category', () => {
  const result = classifyLegacyMediaKey(
    'testing/drhair/private-reports/user-9/report-1.pdf.lossless.gz',
    { ownerId: '9', purpose: 'clinical-report', visibility: 'private' },
  );
  assert.equal(result?.destinationKey, 'users/9/testing/reports/report-1.pdf.lossless.gz');
  assert.equal(result?.root, 'users');
});

test('legacy profile keys retain their name below the owning user prefix', () => {
  const result = classifyLegacyMediaKey(
    'production/drhair/images/profiles/user-42.jpg',
    { ownerId: '42', purpose: 'profile', visibility: 'public' },
  );
  assert.equal(result?.destinationKey, 'users/42/production/profiles/user-42.jpg');
});

test('runtime environment resolves only to the production or testing namespace', (t) => {
  setStorageBindings({ R2_MEDIA_BUCKET: { put() {} }, DRHAIR_DEPLOYMENT_ENV: 'testing' });
  t.after(clearStorageBindings);
  assert.equal(getMediaEnvironment(), 'testing');

  setStorageBindings({ R2_MEDIA_BUCKET: { put() {} }, DRHAIR_DEPLOYMENT_ENV: 'production' });
  assert.equal(getMediaEnvironment(), 'production');
});

test('unscoped or unrecognized legacy keys remain unclassified', () => {
  assert.equal(classifyLegacyMediaKey(
    'drhair/images/user-42/profile/a1b2.webp',
    { ownerId: '42', purpose: 'profile', visibility: 'private' },
  ), null);
  assert.equal(classifyLegacyMediaKey(
    'production/backups/db.sql',
    { visibility: 'private' },
  ), null);
});
