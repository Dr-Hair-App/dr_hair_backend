import { Router } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { getDatabaseBinding, getWorkerBindings } from '../../shared/database/runtime.js';
import { BadRequestError, ConflictError, ForbiddenError, ServiceUnavailableError } from '../../shared/errors/index.js';
import { sendSuccess } from '../../shared/utils/response.js';

export function createReleaseIngestRouter() {
  const router = Router();
  router.post('/', async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store');
      const bindings = getWorkerBindings();
      const secret = bindings?.ANDROID_RELEASE_INGEST_TOKEN;
      if (typeof secret !== 'string' || secret.length < 32) throw new ServiceUnavailableError('Release ingestion is unavailable.');
      const supplied = req.get('x-release-ingest-token') || '';
      const digest = (value) => createHash('sha256').update(value).digest();
      if (!timingSafeEqual(digest(secret), digest(supplied))) throw new ForbiddenError('Release ingestion is not authorized.');
      const { packageId, versionName, versionCode, minSdk, sizeBytes, sha256, signerSha256, minSupportedBuild, releaseNotes } = req.body || {};
      const signer = String(bindings?.ANDROID_DIRECT_SIGNER_SHA256 || '').replaceAll(':', '').toLowerCase();
      if (packageId !== 'com.drhair' || typeof versionName !== 'string' || !/^\d+\.\d+\.\d+$/.test(versionName) ||
          !Number.isSafeInteger(versionCode) || versionCode < 1 || versionCode > 2100000000 ||
          !Number.isSafeInteger(minSdk) || minSdk < 1 || !Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > 500000000 ||
          !Number.isSafeInteger(minSupportedBuild) || minSupportedBuild < 0 || minSupportedBuild > versionCode ||
          typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256) ||
          typeof signerSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(signerSha256) || signer !== signerSha256 ||
          typeof releaseNotes !== 'string' || releaseNotes.length > 4000) {
        throw new BadRequestError('Invalid verified release metadata.');
      }
      const db = getDatabaseBinding();
      const bucket = bindings?.R2_APP_RELEASES_BUCKET;
      if (!db || !bucket) throw new ServiceUnavailableError('Release storage is unavailable.');
      const objectKey = `direct/${sha256}.apk`;
      const object = await bucket.head(objectKey);
      if (!object || object.size !== sizeBytes || object.customMetadata?.sha256 !== sha256) {
        throw new ConflictError('Verified APK object is missing or does not match its metadata.');
      }
      const id = `android-${versionCode}-${sha256.slice(0, 16)}`;
      const result = await db.prepare(`INSERT INTO app_releases
        (id, channel, package_id, version_name, version_code, min_supported_build, min_sdk, size_bytes, sha256, signer_sha256, object_key, release_notes, status)
        VALUES (?, 'direct', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified') ON CONFLICT DO NOTHING`)
        .bind(id, packageId, versionName, versionCode, minSupportedBuild, minSdk, sizeBytes, sha256, signerSha256, objectKey, releaseNotes).run();
      if (!result.meta.changes) {
        const existing = await db.prepare('SELECT * FROM app_releases WHERE channel = ? AND version_code = ?').bind('direct', versionCode).first();
        if (!existing || existing.id !== id || existing.sha256 !== sha256 || existing.package_id !== packageId ||
            existing.version_name !== versionName || existing.min_sdk !== minSdk || existing.size_bytes !== sizeBytes ||
            existing.signer_sha256 !== signerSha256 || existing.min_supported_build !== minSupportedBuild ||
            existing.release_notes !== releaseNotes || existing.object_key !== objectKey) {
          throw new ConflictError('This version code already belongs to another release.');
        }
        return sendSuccess(res, { data: { id, status: existing.status, created: false } });
      }
      return sendSuccess(res, { data: { id, status: 'verified', created: true } });
    } catch (error) { return next(error); }
  });
  return router;
}
