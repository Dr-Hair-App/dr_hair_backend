import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { setStorageBindings, clearStorageBindings } from '../src/shared/storage/runtime.js';
import { logger } from '../src/shared/utils/logger.js';
import { hasSafeImageDimensions, optimizeImageForInference, optimizeImageForStorage, R2MediaStorage, verifyPrivateMediaSignature } from '../src/modules/media/infrastructure/R2MediaStorage.js';
import { R2ImageStorage as ImageStorage } from '../src/modules/media/infrastructure/R2ImageStorage.js';
import { MediaAssetRepository } from '../src/modules/media/infrastructure/MediaAssetRepository.js';

const pngHeader = (width = 1, height = 1) => {
  const bytes = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
};

const heicHeader = (width = 1, height = 1) => {
  const bytes = Buffer.alloc(32);
  bytes.write('ftyp', 4);
  bytes.write('heic', 8);
  bytes.write('ispe', 16);
  bytes.writeUInt32BE(width, 24);
  bytes.writeUInt32BE(height, 28);
  return bytes;
};

const webpBytes = (payload = 'webp-image-bytes') => {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const bytes = Buffer.alloc(12 + body.length);
  bytes.write('RIFF', 0); bytes.write('WEBP', 8); body.copy(bytes, 12);
  return bytes;
};
const imagesBinding = (output = webpBytes()) => ({
  input() { return { output: async () => ({ response: () => new Response(output) }) }; },
});

test('waits for the Cloudflare Images output result before reading its response', async () => {
  const webp = webpBytes('decoded-lossless-pixels');
  const binding = {
    input() {
      return {
        output: async () => ({
          response: () => new Response(webp),
        }),
      };
    },
  };

  const result = await optimizeImageForStorage(
    Buffer.concat([pngHeader(), Buffer.from('source-pixels')]),
    'image/png',
    binding,
  );

  assert.deepEqual(result.buffer, webp);
  assert.equal(result.contentType, 'image/webp');
});

test('logs the safe Cloudflare conversion stage and error for a failed image', async () => {
  const entries = [];
  const originalLoggerError = logger.error;
  logger.error = (message, details) => entries.push({ message, details });

  try {
    await assert.rejects(
      optimizeImageForStorage(
        Buffer.concat([pngHeader(), Buffer.from('private-image-pixels')]),
        'image/png',
        {
          input() {
            return { output: async () => { throw new TypeError('binding output rejected'); } };
          },
        },
        { requestId: 'req_test-image-conversion' },
      ),
      /could not be converted to WebP/,
    );

    assert.deepEqual(entries, [{
      message: 'media.webp_conversion_failed',
      details: {
        request_id: 'req_test-image-conversion',
        source_mime: 'image/png',
        source_bytes: Buffer.concat([pngHeader(), Buffer.from('private-image-pixels')]).length,
        source_width: null,
        source_height: null,
        stage: 'output',
        error_name: 'TypeError',
        error_message: 'binding output rejected',
      },
    }]);
    assert.doesNotMatch(JSON.stringify(entries), /private-image-pixels/);
  } finally {
    logger.error = originalLoggerError;
  }
});

test('serializes WebP conversions for images in one multipart request', async () => {
  const webp = webpBytes('converted');
  let activeConversions = 0;
  let maxActiveConversions = 0;
  setStorageBindings({
    R2_MEDIA_BUCKET: { async put() {} },
    IMAGES: {
      input() {
        return {
          output: async () => {
            activeConversions++;
            maxActiveConversions = Math.max(maxActiveConversions, activeConversions);
            await new Promise((resolve) => setTimeout(resolve, 10));
            activeConversions--;
            return { response: () => new Response(webp) };
          },
        };
      },
    },
  });

  try {
    const storage = new R2MediaStorage();
    const req = {
      headers: { 'x-media-purpose': 'assessment' },
      user: { id: 42, role: 'patient' },
      route: { path: '/submit_form' },
    };
    const original = Buffer.concat([pngHeader(), Buffer.from('valid-test-image')]);
    await Promise.all(Array.from({ length: 5 }, (_, index) => new Promise((resolve, reject) => {
      storage._handleFile(req, {
        fieldname: `photo_${['front', 'top', 'left', 'right', 'back'][index]}`,
        mimetype: 'image/png',
        stream: Readable.from([original]),
      }, (error) => error ? reject(error) : resolve());
    })));

    assert.equal(maxActiveConversions, 1);
  } finally {
    clearStorageBindings();
  }
});

test('R2 stores clinical images privately and returns a bounded signed API URL', async () => {
  const objects = new Map();
  setStorageBindings({ DRHAIR_DEPLOYMENT_ENV: 'testing', IMAGES: imagesBinding(), R2_MEDIA_BUCKET: {
    async put(key, value, options) {
      const data = Buffer.from(value);
      objects.set(key, { data, options, size: data.length, arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) });
    },
    async get(key) {
      const value = objects.get(key);
      if (!value) return null;
      return { ...value, body: new ReadableStream({ start(controller) { controller.enqueue(value.data); controller.close(); } }), httpMetadata: value.options.httpMetadata, customMetadata: value.options.customMetadata };
    },
    async delete(key) { objects.delete(key); },
  } });

  try {
    const storage = new ImageStorage();
    const uploaded = await storage.uploadImage(Buffer.concat([pngHeader(), Buffer.from('test-image')]), 'user-42/assessment', undefined, { deliveryType: 'authenticated', contentType: 'image/png' });
    assert.match(uploaded.publicId, /^[a-f0-9-]{36}$/);
    assert.notEqual(uploaded.publicId, uploaded.key);
    assert.equal(objects.get(uploaded.key).options.customMetadata.visibility, 'private');
    assert.equal(objects.get(uploaded.key).options.customMetadata.purpose, 'assessment');
    assert.match(uploaded.secureUrl, /\/api\/v1\/media\/assets\/.*\?exp=/);

    const image = await storage.getAuthenticatedImage(uploaded.publicId, { ownerUserId: '42' });
    assert.equal(image.public_id, uploaded.publicId);
    assert.equal(image.type, 'authenticated');
    assert.equal(image.format, 'webp');
    const url = new URL(image.secure_url);
    const key = decodeURIComponent(url.pathname.split('/api/v1/media/assets/')[1]);
    assert.equal(verifyPrivateMediaSignature(key, url.searchParams.get('exp'), false, url.searchParams.get('sig')), true);
    assert.equal(verifyPrivateMediaSignature(key, Number(url.searchParams.get('exp')) + 4000, false, url.searchParams.get('sig')), false);
  } finally {
    clearStorageBindings();
  }
});

test('patient profile images use the private users root with production/testing scope', async (t) => {
  const objects = new Map();
  setStorageBindings({
    DRHAIR_DEPLOYMENT_ENV: 'testing',
    IMAGES: imagesBinding(),
    R2_MEDIA_BUCKET: {
      async put(key, value, options) {
        const data = Buffer.from(value);
        objects.set(key, { data, options, size: data.length });
      },
      async head(key) { return objects.get(key) || null; },
    },
  });
  t.after(clearStorageBindings);

  const uploaded = await new ImageStorage().uploadImage(
    Buffer.concat([pngHeader(), Buffer.from('profile-image')]),
    'user-42/profile',
    'user-42',
    { contentType: 'image/png' },
  );
  assert.match(uploaded.key, /^users\/42\/testing\/profiles\/[a-f0-9-]+\.webp$/);
  assert.equal(objects.get(uploaded.key).options.customMetadata.visibility, 'private');
  assert.equal(new URL(uploaded.secureUrl).searchParams.has('sig'), true);
});

test('assessment uploads accept phone originals up to the existing 100 megapixel ceiling', async () => {
  const objects = new Map();
  setStorageBindings({ IMAGES: imagesBinding(), R2_MEDIA_BUCKET: {
    async put(key, value, options) { objects.set(key, { value: Buffer.from(value), options }); },
    async delete(key) { objects.delete(key); },
  } });
  try {
    const storage = new ImageStorage();
    const uploaded = await storage.uploadImage(
      Buffer.concat([pngHeader(10_000, 5_000), Buffer.from('large-phone-photo')]),
      'user-42/assessment',
      undefined,
      { deliveryType: 'authenticated', contentType: 'image/png' },
    );
    assert.equal(uploaded.format, 'webp');
    assert.equal(objects.size, 1);
  } finally {
    clearStorageBindings();
  }
});

test('profile image references and orphan deletion verify owner metadata', async () => {
  const objects = new Map();
  const key = 'drhair/images/user-42/profile/avatar.webp';
  objects.set(key, {
    customMetadata: { ownerId: '42', purpose: 'profile', visibility: 'public' },
  });
  setStorageBindings({ IMAGES: imagesBinding(), R2_MEDIA_BUCKET: {
    async put() {},
    async head(objectKey) { return objects.get(objectKey) || null; },
    async delete(objectKey) { objects.delete(objectKey); },
  } });

  try {
    const images = new ImageStorage();
    assert.equal(await images.hasOwnedProfileImage(key, 42), true);
    assert.equal(await images.hasOwnedProfileImage(key, 41), false);

    const media = new R2MediaStorage();
    await assert.rejects(
      media.deleteOwnedOrphan({ publicId: key, resourceType: 'image', ownerId: 41, isAdmin: false }),
      /Only your unattached media/,
    );
    assert.equal(objects.has(key), true);
    await media.deleteOwnedOrphan({ publicId: key, resourceType: 'image', ownerId: 42, isAdmin: false });
    assert.equal(objects.has(key), false);
  } finally {
    clearStorageBindings();
  }
});

test('unindexed private profile objects require matching user ownership before deletion', async () => {
  const objects = new Map();
  const key = 'users/42/testing/profiles/avatar.webp';
  objects.set(key, { customMetadata: { ownerId: '42', purpose: 'profile', visibility: 'private' } });
  setStorageBindings({ DRHAIR_DEPLOYMENT_ENV: 'testing', R2_MEDIA_BUCKET: {
    async put() {},
    async head(objectKey) { return objects.get(objectKey) || null; },
    async delete(objectKey) { objects.delete(objectKey); },
  } });
  try {
    const images = new ImageStorage();
    assert.equal(await images.hasOwnedProfileImage(key, '42'), true);
    await assert.rejects(images.deleteImage(key, { ownerUserId: '41' }), /owner/i);
    assert.equal(objects.has(key), true);
    await images.deleteImage(key, { ownerUserId: '42' });
    assert.equal(objects.has(key), false);
  } finally {
    clearStorageBindings();
  }
});

test('indexed profile assets enforce owner scope and delete their source and derivative together', async () => {
  const assetId = 'd58e456e-a8a6-43c5-90fb-c4feec98f6b0';
  const sourceKey = 'drhair/images/user-42/profile/source.png';
  const derivativeKey = 'drhair/images/user-42/profile/source.lossless.webp';
  const objects = new Map([[sourceKey, true], [derivativeKey, true]]);
  const bucket = {
    async put() {},
    async head(key) { return objects.has(key) ? { customMetadata: { ownerId: '42', purpose: 'profile', visibility: 'public' } } : null; },
    async delete(key) { objects.delete(key); },
  };
  const repository = new MediaAssetRepository();
  await repository.create({
    assetId, ownerUserId: '42', subjectUserId: '42', uploadedByUserId: '42', uploadedByRole: 'patient',
    bucketKind: 'user', sourceKey, derivativeKey, purpose: 'profile', visibility: 'public',
    sourceMime: 'image/png', sourceBytes: 100, sourceSha256: 'a'.repeat(64),
    derivativeMime: 'image/webp', derivativeBytes: 50, derivativeSha256: 'b'.repeat(64),
    processingStatus: 'lossless_derivative_ready',
  });
  setStorageBindings({ R2_MEDIA_BUCKET: bucket });
  try {
    const images = new ImageStorage();
    assert.equal(await images.hasOwnedProfileImage(assetId, '42'), true);
    assert.equal(await images.hasOwnedProfileImage(assetId, '41'), false);
    await assert.rejects(images.deleteImage(assetId, { ownerUserId: '41' }), /media owner/);
    assert.equal(objects.size, 2);
    await images.deleteImage(assetId, { ownerUserId: '42' });
    assert.equal(objects.size, 0);
    assert.equal(await repository.findById(assetId), null);
  } finally {
    clearStorageBindings();
  }
});

test('R2 media upload converts validated image bytes and stores only WebP', async () => {
  let stored;
  setStorageBindings({ IMAGES: imagesBinding(), R2_MEDIA_BUCKET: {
    async put(key, value, options) {
      assert.equal(Buffer.isBuffer(value), true, 'R2 receives a known-length Buffer');
      stored = { key, value, options };
    },
  } });

  try {
    const storage = new R2MediaStorage();
    const original = Buffer.concat([pngHeader(), Buffer.from('media-content-'.repeat(300))]);
    const result = await new Promise((resolve, reject) => {
      storage._handleFile({
        headers: { 'x-media-purpose': 'product', 'x-media-compression': 'lossless' },
        user: { id: 7, role: 'admin' },
      }, {
        mimetype: 'image/png',
        stream: Readable.from([original]),
      }, (error, file) => error ? reject(error) : resolve(file));
    });

    assert.equal(stored.key, result.key);
    assert.match(stored.key, /^public\/testing\/products\/[a-f0-9-]+\.webp$/);
    assert.equal(stored.options.customMetadata.compression, undefined);
    assert.equal(result.compressed, true);
    assert.equal(result.originalBytes, original.length);
    assert.equal(result.bytes, original.length);
    assert.equal(stored.value.subarray(0, 4).toString(), 'RIFF');
    assert.equal(stored.value.subarray(8, 12).toString(), 'WEBP');
    assert.equal(stored.options.httpMetadata.contentType, 'image/webp');
    assert.equal(result.mimetype, 'image/webp');
    assert.equal(result.sha256.length, 64);
  } finally {
    clearStorageBindings();
  }
});

test('R2 media upload stores its sole primary object as lossless WebP', async () => {
  const stored = new Map();
  const webp = Buffer.alloc(16);
  webp.write('RIFF', 0);
  webp.write('WEBP', 8);
  setStorageBindings({
    R2_MEDIA_BUCKET: {
      async put(key, value, options) { stored.set(key, { key, value: Buffer.from(value), options }); },
    },
    IMAGES: {
      input(bytes) {
        assert.ok(Buffer.isBuffer(bytes));
        return { output: (options) => {
          assert.deepEqual(options, { format: 'image/webp', quality: 100 });
          return { response: async () => new Response(webp) };
        } };
      },
    },
  });

  try {
    const original = Buffer.concat([pngHeader(), Buffer.from('image-pixels-'.repeat(20))]);
    const result = await new Promise((resolve, reject) => {
      new R2MediaStorage()._handleFile({
        headers: { 'x-media-purpose': 'content' },
        user: { id: 7, role: 'admin' },
      }, { mimetype: 'image/png', stream: Readable.from([original]) },
      (error, file) => error ? reject(error) : resolve(file));
    });

    assert.equal(result.compressed, true);
    assert.equal(result.processingStatus, 'lossless_webp');
    assert.equal(result.originalBytes, original.length);
    assert.equal(result.bytes, original.length);
    assert.equal(result.storedBytes, webp.length);
    assert.equal(result.mimetype, 'image/webp');
    assert.equal(result.deliveryFormat, 'webp');
    assert.match(result.sourceKey, /\.webp$/);
    assert.equal(result.derivativeKey, null);
    assert.deepEqual(stored.get(result.sourceKey).value, webp);
    assert.equal(stored.get(result.sourceKey).options.customMetadata.originalBytes, String(original.length));
  } finally {
    clearStorageBindings();
  }
});

test('R2 media upload stores only the backend WebP object and indexes it as source', async () => {
  const objects = new Map();
  const bucket = {
    async put(key, value, options) {
      const bytes = Buffer.from(value);
      objects.set(key, { bytes, options });
    },
  };
  const webp = Buffer.alloc(16);
  webp.write('RIFF', 0);
  webp.write('WEBP', 8);
  setStorageBindings({
    R2_MEDIA_BUCKET: bucket,
    IMAGES: {
      input(bytes) {
        assert.ok(Buffer.isBuffer(bytes));
        return { output: (options) => {
          assert.deepEqual(options, { format: 'image/webp', quality: 100 });
          return { response: async () => new Response(webp) };
        } };
      },
    },
  });

  try {
    const original = Buffer.concat([pngHeader(), Buffer.from('original-clinical-image-'.repeat(30))]);
    const result = await new Promise((resolve, reject) => {
      new R2MediaStorage()._handleFile({
        headers: { 'x-media-purpose': 'content' },
        user: { id: 7, role: 'admin' },
      }, { mimetype: 'image/png', stream: Readable.from([original]) },
      (error, file) => error ? reject(error) : resolve(file));
    });

    assert.equal(result.bytes, original.length, 'bytes reports the immutable source size');
    assert.equal(result.originalBytes, original.length);
    assert.equal(result.compressed, true);
    assert.ok(result.assetId, 'uploads receive an opaque asset ID');
    assert.deepEqual(objects.get(result.sourceKey).bytes, webp);
    assert.equal(result.derivativeKey, null);
    assert.equal(result.sha256, (await import('node:crypto')).createHash('sha256').update(webp).digest('hex'));
    const asset = await new MediaAssetRepository().findByObjectKey(result.sourceKey);
    assert.equal(asset?.assetId, result.assetId, 'source and derivative metadata are indexed in D1');
    assert.equal(asset?.ownerUserId, null, 'admin catalog media is not assigned to a patient');
    assert.equal(asset?.bucketKind, 'admin');
    assert.equal(asset?.sourceSha256, result.sha256);
    assert.equal(asset?.derivativeKey, null);
  } finally {
    clearStorageBindings();
  }
});

test('R2 media upload converts validated HEIC and stores only WebP', async () => {
  const stored = new Map();
  const webp = Buffer.alloc(16);
  webp.write('RIFF', 0);
  webp.write('WEBP', 8);
  setStorageBindings({
    R2_MEDIA_BUCKET: {
      async put(key, value, options) { stored.set(key, { key, value: Buffer.from(value), options }); },
    },
    IMAGES: {
      input(bytes) {
        assert.ok(Buffer.isBuffer(bytes));
        return { output: () => ({ response: async () => new Response(webp) }) };
      },
    },
  });

  try {
    const original = Buffer.concat([heicHeader(), Buffer.from('image-pixels-'.repeat(20))]);
    const result = await new Promise((resolve, reject) => {
      new R2MediaStorage()._handleFile({
        headers: { 'x-media-purpose': 'content' },
        user: { id: 7, role: 'admin' },
      }, { mimetype: 'image/heic', stream: Readable.from([original]) },
      (error, file) => error ? reject(error) : resolve(file));
    });

    assert.equal(result.compressed, true);
    assert.equal(result.mimetype, 'image/webp');
    assert.equal(result.format, 'webp');
    assert.equal(result.deliveryFormat, 'webp');
    assert.equal(result.originalBytes, original.length);
    assert.deepEqual(stored.get(result.sourceKey).value, webp);
    assert.equal(result.derivativeKey, null);
  } finally {
    clearStorageBindings();
  }
});

test('R2 media rejects a mismatched MIME signature before making an object', async () => {
  let putCalled = false;
  setStorageBindings({ R2_MEDIA_BUCKET: {
    async put() { putCalled = true; },
  } });

  try {
    const storage = new R2MediaStorage();
    await assert.rejects(new Promise((resolve, reject) => {
      storage._handleFile({
        headers: { 'x-media-purpose': 'product' },
        user: { id: 7, role: 'admin' },
      }, {
        mimetype: 'image/png',
        stream: Readable.from([Buffer.from('not a png')]),
      }, (error, file) => error ? reject(error) : resolve(file));
    }), /contents do not match/);
    assert.equal(putCalled, false);
  } finally {
    clearStorageBindings();
  }
});

test('R2 media never stores a raw image when WebP conversion is unavailable or exceeds its limit', async () => {
  let putCalled = false;
  setStorageBindings({ R2_MEDIA_BUCKET: { async put() { putCalled = true; } } });
  try {
    const original = Buffer.concat([pngHeader(), Buffer.from('image-pixels')]);
    await assert.rejects(new Promise((resolve, reject) => {
      new R2MediaStorage()._handleFile({
        headers: { 'x-media-purpose': 'assessment' },
        user: { id: 7, role: 'patient' },
      }, { mimetype: 'image/png', stream: Readable.from([original]) },
      (error, file) => error ? reject(error) : resolve(file));
    }), /Image conversion is unavailable/);
    assert.equal(putCalled, false);

    const oversizedForCloudflare = Buffer.alloc(20 * 1024 * 1024 + 1);
    pngHeader().copy(oversizedForCloudflare);
    await assert.rejects(optimizeImageForStorage(oversizedForCloudflare, 'image/png', imagesBinding()), /above 20 MiB/);
    assert.equal(putCalled, false);
  } finally {
    clearStorageBindings();
  }
});

test('bounded image dimension parsing rejects truncated and decompression-bomb headers', () => {
  assert.equal(hasSafeImageDimensions('image/png', pngHeader(2048, 2048)), true);
  assert.equal(hasSafeImageDimensions('image/png', pngHeader(20_000, 20_000)), false);
  assert.equal(hasSafeImageDimensions('image/png', pngHeader(20_001, 1)), false);
  assert.equal(hasSafeImageDimensions('image/png', pngHeader().subarray(0, 20)), false);
});

test('shared backend image optimizer requires a valid WebP conversion before storage', async () => {
  const source = Buffer.from('original image bytes');
  const webp = Buffer.alloc(16);
  webp.write('RIFF', 0);
  webp.write('WEBP', 8);
  const calls = [];
  const binding = {
    input(bytes) {
      calls.push(Buffer.from(bytes));
      return {
        output(options) {
          assert.deepEqual(options, { format: 'image/webp', quality: 100 });
          return { response: async () => new Response(webp) };
        },
      };
    },
  };

  const result = await optimizeImageForStorage(source, 'image/jpeg', binding);
  assert.equal(result.compressed, true);
  assert.equal(result.contentType, 'image/webp');
  assert.equal(result.format, 'webp');
  assert.equal(result.originalBytes, source.length);
  assert.deepEqual(result.buffer, webp);
  assert.equal(calls.length, 1);

  await assert.rejects(optimizeImageForStorage(source, 'image/jpeg', null), /No image was stored/);

  const bigger = await optimizeImageForStorage(source, 'image/jpeg', {
    input() { return { output: () => ({ response: async () => new Response(webpBytes(Buffer.alloc(128, 1))) }) }; },
  });
  assert.equal(bigger.compressed, true);
  assert.equal(bigger.contentType, 'image/webp');
  await assert.rejects(optimizeImageForStorage(source, 'image/jpeg', {
    input() { return { output: () => ({ response: async () => new Response(source) }) }; },
  }), /could not be converted to WebP/);
});

test('unbounded inference optimization preserves the existing 2048px transformation path', async () => {
  const source = Buffer.alloc(3 * 1024 * 1024, 0x01);
  const webp = Buffer.alloc(16);
  webp.write('RIFF', 0);
  webp.write('WEBP', 8);
  let transformOptions;
  let outputOptions;
  const result = await optimizeImageForInference(source, 'image/jpeg', {
    input(bytes) {
      assert.equal(bytes.length, source.length);
      return {
        transform(options) { transformOptions = options; return this; },
        async output(options) {
          outputOptions = options;
          return { response: () => ({ ok: true, arrayBuffer: async () => webp }) };
        },
      };
    },
  });

  assert.deepEqual(transformOptions, { width: 2048, height: 2048, fit: 'scale-down' });
  assert.deepEqual(outputOptions, { format: 'image/webp', quality: 100 });
  assert.equal(result.resized, true);
  assert.deepEqual(result.buffer, webp);
});

test('shared backend image optimizer transcodes supported HEIC uploads to smaller WebP', async () => {
  const source = Buffer.from('heic source bytes');
  const webp = Buffer.alloc(12);
  webp.write('RIFF', 0);
  webp.write('WEBP', 8);
  const result = await optimizeImageForStorage(source, 'image/heic', {
    input(bytes) {
      assert.deepEqual(bytes, source);
      return {
        async output(options) {
          assert.deepEqual(options, { format: 'image/webp', quality: 100 });
          return { response: () => new Response(webp) };
        },
      };
    },
  });

  assert.equal(result.compressed, true);
  assert.equal(result.contentType, 'image/webp');
  assert.equal(result.processingStatus, 'lossless_webp');
  assert.deepEqual(result.buffer, webp);
});

test('R2 media accepts WebP through 25 MiB and enforces the file boundary', async () => {
  const { config } = await import('../src/config/env.js');
  const originalLimit = config.upload.maxFileSize;
  config.upload.maxFileSize = 25 * 1024 * 1024;

  const uploadSize = async (size) => {
    let savedBytes = 0;
    const bucket = {
      async put(_key, value) { savedBytes = value.length; },
    };
    setStorageBindings({ R2_MEDIA_BUCKET: bucket });
    const storage = new R2MediaStorage();
    async function* chunks() {
      let emitted = 0;
      while (emitted < size) {
        const length = Math.min(1024 * 1024, size - emitted);
        const chunk = Buffer.alloc(length, 0x61);
        if (emitted === 0) { chunk.write('RIFF', 0); chunk.write('WEBP', 8); }
        emitted += length;
        yield chunk;
      }
    }
    const result = await new Promise((resolve, reject) => {
      storage._handleFile({
        headers: { 'x-media-purpose': 'product' },
        user: { id: 7, role: 'admin' },
      }, {
        mimetype: 'image/webp',
        stream: Readable.from(chunks()),
      }, (error, file) => error ? reject(error) : resolve(file));
    });
    return { result, savedBytes };
  };

  try {
    for (const size of [
      1024,
      5 * 1024 * 1024,
      20 * 1024 * 1024,
      24 * 1024 * 1024,
    ]) {
      const { result, savedBytes } = await uploadSize(size);
      assert.equal(result.bytes, size);
      assert.equal(savedBytes, size);
    }
    const { result, savedBytes } = await uploadSize(25 * 1024 * 1024);
    assert.equal(result.bytes, 25 * 1024 * 1024);
    assert.equal(savedBytes, 25 * 1024 * 1024);

    await assert.rejects(uploadSize(25 * 1024 * 1024 + 1), /configured upload size limit/);
  } finally {
    config.upload.maxFileSize = originalLimit;
    clearStorageBindings();
  }
});
