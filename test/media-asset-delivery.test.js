import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { Writable } from 'node:stream';
import { setStorageBindings, clearStorageBindings } from '../src/shared/storage/runtime.js';
import { MediaAssetRepository } from '../src/modules/media/infrastructure/MediaAssetRepository.js';
import { R2MediaStorage } from '../src/modules/media/infrastructure/R2MediaStorage.js';

function fakeObject(bytes, mime, visibility) {
  return {
    size: bytes.length,
    httpEtag: '"asset-etag"',
    httpMetadata: { contentType: mime },
    customMetadata: { visibility },
    body: new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } }),
  };
}

test('media asset URLs serve the indexed derivative without exposing the R2 object key', async () => {
  const sourceKey = 'drhair/images/admin/product/source.png';
  const derivativeKey = 'drhair/images/admin/product/source.lossless.webp';
  const source = Buffer.from('source-bytes');
  const derivative = Buffer.from('webp-bytes');
  const assets = new Map([[sourceKey, fakeObject(source, 'image/png', 'public')], [derivativeKey, fakeObject(derivative, 'image/webp', 'public')]]);
  const bucket = { async get(key) { return assets.get(key) || null; }, async put() {} };
  setStorageBindings({ ADMIN_MEDIA_BUCKET: bucket, USER_MEDIA_BUCKET: bucket });
  try {
    await new MediaAssetRepository().create({
      assetId: 'asset-123', ownerUserId: null, uploadedByUserId: '7', uploadedByRole: 'admin',
      bucketKind: 'admin', sourceKey, derivativeKey, purpose: 'product', visibility: 'public',
      sourceMime: 'image/png', sourceBytes: source.length, sourceSha256: 'a'.repeat(64),
      derivativeMime: 'image/webp', derivativeBytes: derivative.length, derivativeSha256: 'b'.repeat(64),
      processingStatus: 'lossless_derivative_ready',
    });

    const responseBytes = [];
    const response = new Writable({ write(chunk, _encoding, callback) { responseBytes.push(Buffer.from(chunk)); callback(); } });
    response.headers = {};
    response.setHeader = (name, value) => { response.headers[name.toLowerCase()] = value; };
    const finished = once(response, 'finish');
    const storage = new R2MediaStorage();
    await storage.serveAsset({ params: { objectKey: 'asset-123' }, query: {}, headers: {} }, response, (error) => { if (error) throw error; });
    await finished;

    assert.deepEqual(Buffer.concat(responseBytes), derivative);
    assert.equal(response.headers['content-type'], 'image/webp');
    assert.equal(response.headers['cache-control'], 'public, max-age=86400');
  } finally {
    clearStorageBindings();
  }
});
