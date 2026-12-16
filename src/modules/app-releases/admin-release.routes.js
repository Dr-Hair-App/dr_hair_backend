import { Router } from 'express';
import express from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { getDatabaseBinding, getWorkerBindings } from '../../shared/database/runtime.js';
import { BadRequestError, ConflictError, ServiceUnavailableError } from '../../shared/errors/index.js';
import { sendSuccess } from '../../shared/utils/response.js';

const APK_PART_BYTES = 8 * 1024 * 1024;
const MAX_APK_BYTES = 500 * 1024 * 1024;
const VERSION_NAME = /^\d+\.\d+\.\d+$/;
const RELEASE_ID = /^upload_[A-Za-z0-9_-]{20,64}$/;

function normalizeSha256(value) {
  return String(value || '').replaceAll(':', '').toLowerCase();
}

function uploadRecord(db, id) {
  return db.prepare('SELECT * FROM app_release_uploads WHERE id = ?').bind(id).first();
}

async function hashObject(object) {
  if (!object?.body) throw new ConflictError('Uploaded APK could not be read.');
  const digest = createHash('sha256');
  const reader = object.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      digest.update(value);
    }
  } finally {
    reader.releaseLock();
  }
  return digest.digest('hex');
}

function database() {
  const db = getDatabaseBinding();
  if (!db) throw new ServiceUnavailableError('Release management is temporarily unavailable.');
  return db;
}

export function createAdminReleaseRouter() {
  const router = Router();
  router.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
  router.get('/', async (_req, res, next) => {
    try {
      const result = await database().prepare(`SELECT id, channel, package_id, version_name, version_code,
        min_supported_build, min_sdk, size_bytes, sha256, signer_sha256, status, release_notes, published_at, created_at
        FROM app_releases ORDER BY created_at DESC, id DESC LIMIT 100`).all();
      return sendSuccess(res, { data: { items: result.results } });
    } catch (error) { return next(error); }
  });
  router.post('/uploads', async (req, res, next) => {
    let multipart;
    try {
      const body = req.body || {};
      const packageId = body.packageId;
      const versionName = typeof body.versionName === 'string' ? body.versionName.trim() : '';
      const versionCode = Number(body.versionCode);
      const minSupportedBuild = Number(body.minSupportedBuild ?? 0);
      const minSdk = Number(body.minSdk);
      const sizeBytes = Number(body.sizeBytes);
      const sha256 = normalizeSha256(body.sha256);
      const signerSha256 = normalizeSha256(body.signerSha256);
      const signatureVerified = body.signatureVerified === true;
      const releaseNotes = typeof body.releaseNotes === 'string' ? body.releaseNotes.trim() : '';
      const approvedSigner = normalizeSha256(getWorkerBindings()?.ANDROID_DIRECT_SIGNER_SHA256);
      if (packageId !== 'com.drhair' || !VERSION_NAME.test(versionName) ||
          !Number.isSafeInteger(versionCode) || versionCode < 1 || versionCode > 2100000000 ||
          !Number.isSafeInteger(minSupportedBuild) || minSupportedBuild < 0 || minSupportedBuild > versionCode ||
          !Number.isSafeInteger(minSdk) || minSdk < 1 ||
          !Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > MAX_APK_BYTES ||
          !/^[a-f0-9]{64}$/.test(sha256) || !/^[a-f0-9]{64}$/.test(signerSha256) || !signatureVerified ||
          releaseNotes.length > 4000) {
        throw new BadRequestError('Provide valid Android package, version, size, checksum, signer and release notes.');
      }
      if (!/^[a-f0-9]{64}$/.test(approvedSigner)) throw new ServiceUnavailableError('Approved Android signing certificate is not configured.');
      if (signerSha256 !== approvedSigner) throw new ConflictError('APK signer does not match the approved direct release certificate.');

      const db = database();
      const existing = await db.prepare("SELECT id FROM app_releases WHERE channel = 'direct' AND version_code = ?")
        .bind(versionCode).first();
      if (existing) throw new ConflictError('This Android build number already exists.');
      const bucket = getWorkerBindings()?.R2_APP_RELEASES_BUCKET;
      if (!bucket) throw new ServiceUnavailableError('App release storage is unavailable.');

      const id = `upload_${randomUUID().replaceAll('-', '')}`;
      const objectKey = `direct/${sha256}.apk`;
      multipart = await bucket.createMultipartUpload(objectKey, {
        httpMetadata: { contentType: 'application/vnd.android.package-archive' },
        customMetadata: { sha256 },
      });
      const actor = String(req.user?.email || req.user?.id || 'super-admin');
      await db.prepare(`INSERT INTO app_release_uploads
        (id, multipart_upload_id, object_key, package_id, version_name, version_code,
         min_supported_build, min_sdk, size_bytes, sha256, signer_sha256, release_notes, actor)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(id, multipart.uploadId, objectKey, packageId, versionName, versionCode,
          minSupportedBuild, minSdk, sizeBytes, sha256, signerSha256, releaseNotes, actor).run();
      return sendSuccess(res, { data: { id, chunkBytes: APK_PART_BYTES, partCount: Math.ceil(sizeBytes / APK_PART_BYTES) } }, 'APK upload started');
    } catch (error) {
      if (multipart) await multipart.abort().catch(() => {});
      return next(error);
    }
  });
  router.put('/uploads/:id/parts/:partNumber', express.raw({ type: 'application/octet-stream', limit: '10mb' }), async (req, res, next) => {
    try {
      const { id } = req.params;
      const partNumber = Number(req.params.partNumber);
      if (!RELEASE_ID.test(id) || !Number.isSafeInteger(partNumber) || partNumber < 1) throw new BadRequestError('Invalid APK upload part.');
      const db = database();
      const upload = await uploadRecord(db, id);
      if (!upload || upload.status !== 'uploading') throw new ConflictError('APK upload is no longer active.');
      const partCount = Math.ceil(upload.size_bytes / APK_PART_BYTES);
      if (partNumber > partCount || !Buffer.isBuffer(req.body)) throw new BadRequestError('Invalid APK upload part.');
      const expectedSize = partNumber === partCount ? upload.size_bytes - APK_PART_BYTES * (partCount - 1) : APK_PART_BYTES;
      if (req.body.length !== expectedSize) throw new BadRequestError('APK upload part has an invalid size.');
      const bucket = getWorkerBindings()?.R2_APP_RELEASES_BUCKET;
      if (!bucket) throw new ServiceUnavailableError('App release storage is unavailable.');
      const multipart = bucket.resumeMultipartUpload(upload.object_key, upload.multipart_upload_id);
      const uploaded = await multipart.uploadPart(partNumber, req.body);
      await db.prepare(`INSERT INTO app_release_upload_parts (upload_id, part_number, etag, byte_size)
        VALUES (?, ?, ?, ?) ON CONFLICT(upload_id, part_number) DO UPDATE SET etag = excluded.etag, byte_size = excluded.byte_size`)
        .bind(id, partNumber, uploaded.etag, req.body.length).run();
      return sendSuccess(res, { data: { id, partNumber, uploadedBytes: req.body.length } }, 'APK part uploaded');
    } catch (error) { return next(error); }
  });
  router.post('/uploads/:id/complete', async (req, res, next) => {
    try {
      const { id } = req.params;
      if (!RELEASE_ID.test(id)) throw new BadRequestError('Invalid APK upload.');
      const db = database();
      const upload = await uploadRecord(db, id);
      if (!upload || upload.status !== 'uploading') throw new ConflictError('APK upload is no longer active.');
      const result = await db.prepare(`SELECT part_number, etag, byte_size FROM app_release_upload_parts
        WHERE upload_id = ? ORDER BY part_number ASC`).bind(id).all();
      const count = Math.ceil(upload.size_bytes / APK_PART_BYTES);
      const parts = result.results || [];
      if (parts.length !== count || parts.some((part, index) => Number(part.part_number) !== index + 1)) {
        throw new ConflictError('Some APK upload parts are missing.');
      }
      const validSizes = parts.every((part, index) => Number(part.byte_size) ===
        (index === count - 1 ? upload.size_bytes - APK_PART_BYTES * (count - 1) : APK_PART_BYTES));
      if (!validSizes) throw new ConflictError('APK upload parts do not match the expected size.');
      const bucket = getWorkerBindings()?.R2_APP_RELEASES_BUCKET;
      if (!bucket) throw new ServiceUnavailableError('App release storage is unavailable.');
      const multipart = bucket.resumeMultipartUpload(upload.object_key, upload.multipart_upload_id);
      const object = await multipart.complete(parts.map((part) => ({ partNumber: part.part_number, etag: part.etag })));
      if (!object || object.size !== upload.size_bytes || object.customMetadata?.sha256 !== upload.sha256) {
        await bucket.delete(upload.object_key);
        await db.prepare("UPDATE app_release_uploads SET status = 'failed' WHERE id = ?").bind(id).run();
        throw new ConflictError('Uploaded APK size or checksum metadata did not match.');
      }
      const actualSha256 = await hashObject(await bucket.get(upload.object_key));
      if (actualSha256 !== upload.sha256) {
        await bucket.delete(upload.object_key);
        await db.prepare("UPDATE app_release_uploads SET status = 'failed' WHERE id = ?").bind(id).run();
        throw new ConflictError('Uploaded APK checksum did not match its contents.');
      }
      const releaseId = `android-${upload.version_code}-${upload.sha256.slice(0, 16)}`;
      const inserted = await db.prepare(`INSERT INTO app_releases
        (id, channel, package_id, version_name, version_code, min_supported_build, min_sdk,
         size_bytes, sha256, signer_sha256, object_key, release_notes, status, action_actor, action_reason)
        VALUES (?, 'direct', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified', ?, 'Super administrator verified APK signer and uploaded APK to R2')
        ON CONFLICT DO NOTHING`)
        .bind(releaseId, upload.package_id, upload.version_name, upload.version_code, upload.min_supported_build,
          upload.min_sdk, upload.size_bytes, upload.sha256, upload.signer_sha256, upload.object_key,
          upload.release_notes, upload.actor).run();
      if (!inserted.meta.changes) {
        const existing = await db.prepare('SELECT * FROM app_releases WHERE id = ?').bind(releaseId).first();
        if (!existing || existing.sha256 !== upload.sha256 || existing.signer_sha256 !== upload.signer_sha256 ||
            existing.version_code !== upload.version_code || existing.object_key !== upload.object_key) {
          throw new ConflictError('This Android build number already belongs to another APK.');
        }
      }
      await db.prepare("UPDATE app_release_uploads SET status = 'completed' WHERE id = ?").bind(id).run();
      return sendSuccess(res, { data: { id: releaseId, versionName: upload.version_name, versionCode: upload.version_code, status: 'verified' } }, 'APK verified and uploaded to R2');
    } catch (error) { return next(error); }
  });
  router.post('/uploads/:id/abort', async (req, res, next) => {
    try {
      const { id } = req.params;
      if (!RELEASE_ID.test(id)) throw new BadRequestError('Invalid APK upload.');
      const db = database();
      const upload = await uploadRecord(db, id);
      if (!upload || upload.status !== 'uploading') throw new ConflictError('APK upload is no longer active.');
      const bucket = getWorkerBindings()?.R2_APP_RELEASES_BUCKET;
      if (!bucket) throw new ServiceUnavailableError('App release storage is unavailable.');
      await bucket.resumeMultipartUpload(upload.object_key, upload.multipart_upload_id).abort();
      await db.prepare("UPDATE app_release_uploads SET status = 'aborted' WHERE id = ?").bind(id).run();
      return sendSuccess(res, { data: { id, status: 'aborted' } }, 'APK upload aborted');
    } catch (error) { return next(error); }
  });
  router.post('/:id/publish', async (req, res, next) => {
    try {
      const id = req.params.id;
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new BadRequestError('Invalid release ID.');
      const db = database();
      const release = await db.prepare("SELECT * FROM app_releases WHERE id = ? AND channel = 'direct' AND status = 'verified'").bind(id).first();
      if (!release) throw new ConflictError('Only a verified direct release can be published.');
      const bindings = getWorkerBindings();
      const signer = String(bindings?.ANDROID_DIRECT_SIGNER_SHA256 || '').replaceAll(':', '').toLowerCase();
      if (!/^[a-f0-9]{64}$/.test(signer) || release.signer_sha256.toLowerCase() !== signer || release.package_id !== 'com.drhair') {
        throw new ConflictError('Release package or signing certificate is not approved.');
      }
      const bucket = bindings?.R2_APP_RELEASES_BUCKET;
      if (!bucket) throw new ServiceUnavailableError('App release storage is unavailable.');
      const object = await bucket.head(release.object_key);
      if (!object || object.size !== release.size_bytes ||
          (object.customMetadata?.sha256 && object.customMetadata.sha256 !== release.sha256)) {
        throw new ConflictError('Verified APK is missing or its metadata changed.');
      }
      if (!object.customMetadata?.sha256) {
        const actualSha256 = await hashObject(await bucket.get(release.object_key));
        if (actualSha256 !== release.sha256) throw new ConflictError('Verified APK contents no longer match their checksum.');
      }
      const actor = String(req.user?.email || req.user?.id || 'super-admin');
      const eligible = `EXISTS (SELECT 1 FROM app_releases candidate WHERE candidate.id = ? AND candidate.status = 'verified'
        AND candidate.channel = 'direct' AND candidate.sha256 = ? AND candidate.object_key = ?
        AND NOT EXISTS (SELECT 1 FROM app_releases newer WHERE newer.channel = 'direct'
          AND newer.published_at IS NOT NULL AND newer.version_code >= candidate.version_code))`;
      const args = [id, release.sha256, release.object_key];
      const result = await db.batch([
        db.prepare(`UPDATE app_releases SET status = 'suspended', action_actor = ?, action_reason = 'Superseded by new release'
          WHERE channel = 'direct' AND status = 'published' AND ${eligible}`).bind(actor, ...args),
        db.prepare(`UPDATE app_releases SET status = 'published', published_at = CURRENT_TIMESTAMP,
          action_actor = ?, action_reason = 'Published verified release' WHERE id = ? AND ${eligible}`)
          .bind(actor, id, ...args),
      ]);
      if (!result[1]?.meta?.changes) throw new ConflictError('Release changed or a newer build was already published.');
      return sendSuccess(res, { data: { id, status: 'published' } });
    } catch (error) { return next(error); }
  });
  router.post('/:id/suspend', async (req, res, next) => {
    try {
      const id = req.params.id;
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(id) || reason.length < 8 || reason.length > 300) {
        throw new BadRequestError('Provide a valid release and a reason of 8 to 300 characters.');
      }
      const actor = String(req.user?.email || req.user?.id || 'super-admin');
      const result = await database().prepare(`UPDATE app_releases SET status = 'suspended', action_actor = ?, action_reason = ?
        WHERE id = ? AND status = 'published'`).bind(actor, reason, id).run();
      if (!result.meta.changes) throw new ConflictError('Release is no longer published. Refresh and try again.');
      return sendSuccess(res, { data: { id, status: 'suspended' } });
    } catch (error) { return next(error); }
  });
  return router;
}
