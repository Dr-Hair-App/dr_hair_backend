import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateUpdate } from '../../src/modules/app-releases/AppReleaseRepository.js';
import { parseRange } from '../../src/modules/app-releases/app-release.routes.js';

describe('direct Android release eligibility', () => {
  const release = {
    id: 'release-3', package_id: 'com.drhair', version_name: '1.0.2', version_code: 3,
    min_supported_build: 2, min_sdk: 24, size_bytes: 100, sha256: 'a'.repeat(64),
    signer_sha256: 'b'.repeat(64), release_notes: 'Fixes', published_at: '2026-12-16T00:00:00Z',
  };
  it('only offers newer compatible builds and marks minimum version correctly', () => {
    assert.equal(evaluateUpdate(null, 1, 24).status, 'none');
    assert.equal(evaluateUpdate(release, 3, 24).status, 'none');
    assert.equal(evaluateUpdate(release, 4, 24).status, 'none');
    assert.equal(evaluateUpdate(release, 4, 23).status, 'none');
    assert.equal(evaluateUpdate(release, 1, 23).status, 'unsupported');
    assert.equal(evaluateUpdate(release, 1, 24).status, 'required');
    const optional = evaluateUpdate(release, 2, 24);
    assert.equal(optional.status, 'optional');
    assert.equal(optional.release.sha256, release.sha256);
    assert.equal(optional.release.downloadPath, '/api/v1/app/downloads/android/release-3/apk');
    assert.equal(optional.release.object_key, undefined);
  });
});

describe('APK download range validation', () => {
  it('supports closed, open and suffix byte ranges', () => {
    assert.deepEqual(parseRange('bytes=10-19', 100), { offset: 10, length: 10 });
    assert.deepEqual(parseRange('bytes=90-', 100), { offset: 90, length: 10 });
    assert.deepEqual(parseRange('bytes=-5', 100), { offset: 95, length: 5 });
  });
  it('rejects unsatisfiable and multi-range requests', () => {
    for (const value of ['bytes=100-', 'bytes=5-1', 'bytes=-0', 'bytes=0-1,3-4', 'bytes=-']) {
      assert.equal(parseRange(value, 100), false);
    }
    assert.equal(parseRange(undefined, 100), null);
  });
});
