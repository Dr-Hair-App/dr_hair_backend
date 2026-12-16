import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import { createAndroidApkResponse } from '../../src/modules/app-releases/worker-download.js';

test('native Worker APK response preserves exact length and byte ranges', async () => {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'native-release-download-test', compatibilityDate: '2026-11-16',
    manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }' } } },
    env: { RELEASES: { type: 'r2', name: 'native-release-download-bucket' } },
  } }] });
  try {
    const bucket = await runtime.getR2Bucket('RELEASES');
    const bytes = new TextEncoder().encode('0123456789');
    const objectKey = 'direct/release.apk';
    const uploaded = await bucket.put(objectKey, bytes);
    const release = { id: 'release-1', object_key: objectKey, size_bytes: bytes.byteLength };
    const dependencies = { bucket, getPublishedRelease: async () => release };
    const url = 'https://api.example.com/api/v1/app/downloads/android/release-1/apk';

    const full = await createAndroidApkResponse(new Request(url), dependencies);
    assert.equal(full.status, 200);
    assert.equal(full.headers.get('content-length'), String(bytes.byteLength));
    assert.equal(full.headers.get('cache-control'), 'no-store, no-transform');
    assert.deepEqual(new Uint8Array(await full.arrayBuffer()), bytes);

    const partial = await createAndroidApkResponse(new Request(url, { headers: { Range: 'bytes=2-5' } }), dependencies);
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get('content-length'), '4');
    assert.equal(partial.headers.get('content-range'), 'bytes 2-5/10');
    assert.equal(await partial.text(), '2345');

    const head = await createAndroidApkResponse(new Request(url, { method: 'HEAD' }), dependencies);
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), '10');
    assert.equal(await head.text(), '');

    const invalidRange = await createAndroidApkResponse(new Request(url, { headers: { Range: 'bytes=20-' } }), dependencies);
    assert.equal(invalidRange.status, 416);
    assert.equal(invalidRange.headers.get('content-range'), 'bytes */10');
    assert.ok(uploaded);
  } finally {
    await runtime.dispose();
  }
});
