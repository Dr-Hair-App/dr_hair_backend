import { createHash, randomUUID } from 'node:crypto';
import { BadRequestError } from '../../../shared/errors/index.js';
import { getImageOptimizationBinding, getMediaBucket, getBucketsForKey, getMediaEnvironment } from '../../../shared/storage/runtime.js';
import { userMediaKey } from '../../../shared/storage/media-keys.js';
import { compressLosslessly, createPrivateDownloadUrl, optimizeImageForStorage } from '../../media/infrastructure/R2MediaStorage.js';
import { MediaAssetRepository } from '../../media/infrastructure/MediaAssetRepository.js';
import { clinicalReportFormat, validateReportSignature } from './R2ClinicalReportUploadStorage.js';

export async function uploadClinicalReport(file, userId, { compress = true } = {}) {
  const format = clinicalReportFormat(file?.mimetype);
  if (file?.assetId && file.sourceKey && file.format === format) {
    const indexed = await new MediaAssetRepository().findOwnedById(file.assetId, userId);
    if (!indexed || indexed.bucketKind !== 'user' || indexed.purpose !== 'clinical-report') throw new BadRequestError('The uploaded report does not belong to this patient.');
    return {
      id: file.id,
      public_id: file.assetId,
      asset_id: file.assetId,
      storage_key: indexed.sourceKey,
      bytes: file.bytes,
      stored_bytes: file.storedBytes ?? file.bytes,
      compressed: file.compressed === true,
      sha256: file.sha256,
      scanning_status: file.scanningStatus || 'not_scanned',
    };
  }
  if (!Buffer.isBuffer(file?.buffer) || !format || !validateReportSignature(file.mimetype, file.buffer)) {
    throw new BadRequestError('A supported, signature-verified report file is required.');
  }
  const bucket = getMediaBucket();
  if (!bucket) throw new Error('R2_MEDIA_BUCKET is not configured.');
  // Losslessly compress text, PDF, and Office documents when gzip yields a smaller payload.
  const isCompressible = typeof file.mimetype === 'string' && (
    file.mimetype === 'text/plain' ||
    file.mimetype === 'application/pdf' ||
    file.mimetype.startsWith('application/vnd.openxmlformats-officedocument.') ||
    file.mimetype === 'application/msword' ||
    file.mimetype === 'application/vnd.ms-excel'
  );
  const isImage = file.mimetype.startsWith('image/');
  const image = isImage
    ? await optimizeImageForStorage(file.buffer, file.mimetype, getImageOptimizationBinding())
    : null;
  const stored = image || await compressLosslessly(file.buffer, compress && isCompressible);
  const id = file.id || randomUUID();
  const storedFormat = image ? 'webp' : format;
  const storedMime = image ? 'image/webp' : file.mimetype;
  const key = userMediaKey({ userId: String(userId), environment: getMediaEnvironment(), category: 'reports', assetId: id, extension: storedFormat });
  const derivativeKey = !image && stored.compressed ? `${key}.lossless.gz` : null;
  const checksum = createHash('sha256').update(stored.buffer).digest('hex');
  await bucket.put(key, stored.buffer, {
    httpMetadata: { contentType: storedMime, cacheControl: 'private, no-store' },
    customMetadata: {
      purpose: 'clinical-report',
      ownerId: String(userId),
      visibility: 'private',
      assetId: id,
      compression: image ? 'lossless-webp' : 'none',
      originalBytes: String(stored.originalBytes),
      storedBytes: String(stored.buffer.length),
      ...(image ? { sourceMime: file.mimetype, processingStatus: image.processingStatus } : {}),
      scanningStatus: 'not_scanned',
    },
  });
  if (derivativeKey) await bucket.put(derivativeKey, stored.buffer, {
    httpMetadata: { contentType: file.mimetype, cacheControl: 'private, no-store' },
    customMetadata: { purpose: 'clinical-report', ownerId: String(userId), visibility: 'private', assetId: id, compression: 'gzip', scanningStatus: 'not_scanned' },
  });
  await new MediaAssetRepository().create({
    assetId: id, ownerUserId: String(userId), subjectUserId: String(userId), uploadedByRole: 'admin',
    bucketKind: 'user', sourceKey: key, derivativeKey, purpose: 'clinical-report', visibility: 'private',
    sourceMime: storedMime, sourceBytes: stored.buffer.length, sourceSha256: createHash('sha256').update(stored.buffer).digest('hex'),
    derivativeMime: derivativeKey ? file.mimetype : null, derivativeBytes: derivativeKey ? stored.buffer.length : null,
    derivativeSha256: derivativeKey ? createHash('sha256').update(stored.buffer).digest('hex') : null,
    processingStatus: image?.processingStatus || (derivativeKey ? 'reversible_gzip_derivative_ready' : 'source_preserved'),
  });
  return {
    id,
    public_id: id,
    asset_id: id,
    storage_key: key,
    bytes: stored.originalBytes,
    stored_bytes: stored.buffer.length,
    compressed: stored.compressed,
    scanning_status: 'not_scanned',
  };
}

export function createClinicalReportDownloadUrl(key, format, { attachment = true } = {}) {
  return createPrivateDownloadUrl(key, format, { expiresInSeconds: 60, attachment });
}

export async function deleteClinicalReport(assetId, { ownerUserId = null } = {}) {
  if (/^[a-f\d-]{36}$/i.test(String(assetId || ''))) {
    const { R2MediaStorage } = await import('../../media/infrastructure/R2MediaStorage.js');
    return new R2MediaStorage().deleteAsset(assetId, { ownerUserId });
  }
  const buckets = getBucketsForKey(assetId);
  if (!buckets.length) throw new Error('R2_MEDIA_BUCKET is not configured.');
  for (const bucket of buckets) {
    if (typeof bucket.head === 'function' && !(await bucket.head(assetId))) continue;
    await bucket.delete(assetId);
    return;
  }
  await buckets[0].delete(assetId);
}
