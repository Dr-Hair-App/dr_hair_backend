import { Readable } from 'node:stream';
import { getBucketsForKey, getMediaBucket } from '../../../shared/storage/runtime.js';
import { createPrivateDownloadUrl, detectImageMime, hasSafeImageDimensions, R2MediaStorage } from './R2MediaStorage.js';
import { MediaAssetRepository } from './MediaAssetRepository.js';

const mimeByFormat = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', heic: 'image/heic', heif: 'image/heif' };
const formatFor = (type) => Object.entries(mimeByFormat).find(([, mime]) => mime === type)?.[0] || 'bin';

export class R2ImageStorage {
  constructor({ mediaAssetRepository = new MediaAssetRepository() } = {}) {
    this.mediaAssetRepository = mediaAssetRepository;
  }

  async hasOwnedProfileImage(publicId, userId) {
    const indexed = await this.mediaAssetRepository.findOwnedById(publicId, userId);
    if (indexed) return indexed.bucketKind === 'user' && indexed.purpose === 'profile';
    const key = String(publicId || '').replace(/^(production|testing)\//, '');
    const user = String(userId);
    const ownedPrefixes = [
      `users/${user}/production/profiles/`,
      `users/${user}/testing/profiles/`,
      `drhair/images/profiles/user-${Number(userId)}.`,
      `drhair/images/user-${Number(userId)}/profile/`,
    ];
    if (!ownedPrefixes.some((prefix) => key.startsWith(prefix))) return false;
    let asset = null;
    for (const bucket of getBucketsForKey(key)) {
      asset = await bucket.head(key);
      if (asset) break;
    }
    return Boolean(asset
      && asset.customMetadata?.ownerId === String(userId)
      && asset.customMetadata?.purpose === 'profile'
      && (key.startsWith('users/')
        ? asset.customMetadata?.visibility === 'private'
        : ['private', 'public'].includes(asset.customMetadata?.visibility)));
  }

  async uploadImage(buffer, subfolder, publicId, { deliveryType = 'public', contentType = 'image/jpeg' } = {}) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error('An image buffer is required for R2 upload.');
    let folder = String(subfolder || 'images').replace(/[^a-zA-Z0-9/_-]/g, '').replace(/^\/+|\/+$/g, '');
    const isAssessmentImage = /(?:^|\/)assessment(?:\/|$)/.test(folder);
    const normalizedContentType = contentType === 'image/jpg' ? 'image/jpeg' : contentType;
    if (!Object.values(mimeByFormat).includes(normalizedContentType)) throw new Error('Unsupported R2 image content type.');
    if (detectImageMime(buffer.subarray(0, 32)) !== normalizedContentType) {
      throw new Error('The image file contents do not match the selected file type.');
    }
    const maxPixels = isAssessmentImage ? 100_000_000 : 40_000_000;
    if (!hasSafeImageDimensions(normalizedContentType, buffer.subarray(0, Math.min(buffer.length, 2 * 1024 * 1024)), { maxPixels })) {
      throw new Error(`The image dimensions could not be verified or exceed the ${maxPixels / 1_000_000} megapixel upload limit.`);
    }
    const ownerId = folder.match(/user-(\d+)/)?.[1] || String(publicId || '').match(/user-(\d+)/)?.[1];
    if (!ownerId) throw new Error('A patient ID is required for a user media upload.');
    if (folder === 'profiles') folder = `user-${ownerId}/profile`;
    else if (!folder.startsWith('user-')) folder = `user-${ownerId}/${folder}`;
    const purpose = folder.includes('/assessment') ? 'assessment' : folder.includes('/progress') ? 'progress' : folder.includes('/profile') ? 'profile' : 'general';
    const storage = new R2MediaStorage({ mediaAssetRepository: this.mediaAssetRepository });
    const uploaded = await new Promise((resolve, reject) => storage._handleFile({
      headers: { 'x-media-purpose': purpose },
      user: { id: ownerId, role: 'user' },
      params: {},
      route: { path: isAssessmentImage ? '/submit_form' : '' },
    }, {
      fieldname: isAssessmentImage ? 'photo_front' : 'file',
      originalname: publicId || `upload.${formatFor(normalizedContentType)}`,
      mimetype: normalizedContentType,
      stream: Readable.from([buffer]),
    }, (error, file) => error ? reject(error) : resolve(file)));
    const visibility = deliveryType === 'private' || deliveryType === 'authenticated' ? 'private' : uploaded.deliveryType;
    return {
      ...uploaded,
      publicId: uploaded.assetId,
      storageUrl: uploaded.assetId,
      deliveryType: visibility,
      format: uploaded.deliveryFormat || uploaded.format,
      secureUrl: visibility === 'private' ? createPrivateDownloadUrl(uploaded.assetId, uploaded.deliveryFormat || uploaded.format) : uploaded.secureUrl,
    };
  }

  async deleteImage(publicId, { ownerUserId = null, isAdmin = false } = {}) {
    if (typeof publicId !== 'string' || !publicId.trim()) throw new Error('An R2 object key is required for deletion.');
    const indexed = await this.mediaAssetRepository.findById(publicId);
    if (indexed) {
      if (indexed.bucketKind === 'user' && (!ownerUserId || indexed.ownerUserId !== String(ownerUserId))) {
        throw new Error('Only the media owner can delete this asset.');
      }
      if (indexed.bucketKind === 'admin' && !isAdmin) throw new Error('Admin permission is required to delete this media.');
      const bucket = indexed.bucketKind === 'admin' ? getBucketsForKey(indexed.sourceKey)[0] : getMediaBucket();
      if (!bucket) throw new Error(indexed.bucketKind === 'admin' ? 'R2_MEDIA_BUCKET is not configured.' : 'R2_MEDIA_BUCKET is not configured.');
      await bucket.delete(indexed.sourceKey);
      if (indexed.derivativeKey) await bucket.delete(indexed.derivativeKey);
      await this.mediaAssetRepository.markDeleted(indexed.assetId);
      return { result: 'ok' };
    }
    const buckets = getBucketsForKey(publicId);
    if (!buckets.length) throw new Error('R2_MEDIA_BUCKET is not configured.');
    for (const bucket of buckets) {
      const object = typeof bucket.head === 'function' ? await bucket.head(publicId) : null;
      if (!object) continue;
      const key = String(publicId).replace(/^(production|testing)\//, '');
      const user = String(ownerUserId ?? '');
      const isNewPrivateProfile = [
        `users/${user}/production/profiles/`,
        `users/${user}/testing/profiles/`,
      ].some((prefix) => String(publicId).startsWith(prefix));
      const isLegacyProfile = [
        `drhair/images/user-${Number(ownerUserId)}/profile/`,
        `drhair/images/profiles/user-${Number(ownerUserId)}.`,
      ].some((prefix) => key.startsWith(prefix));
      if (!ownerUserId || (!isNewPrivateProfile && !isLegacyProfile)
        || object.customMetadata?.ownerId !== user
        || object.customMetadata?.purpose !== 'profile'
        || (isNewPrivateProfile && object.customMetadata?.visibility !== 'private')) {
        throw new Error('Only the verified profile media owner can delete this image.');
      }
      await bucket.delete(publicId);
      return { result: 'ok' };
    }
    return { result: 'ok' };
  }

  createPrivateDownloadUrl(publicId, format, options = {}) { return createPrivateDownloadUrl(publicId, format, options); }

  async getAuthenticatedImage(publicId, { ownerUserId = null } = {}) {
    const indexed = await this.mediaAssetRepository.findById(publicId);
    if (indexed) {
      if (indexed.bucketKind !== 'user' || indexed.visibility !== 'private' || !['assessment', 'progress'].includes(indexed.purpose)
        || !ownerUserId || indexed.ownerUserId !== String(ownerUserId)) {
        throw Object.assign(new Error('Private R2 image was not found.'), { status: 404 });
      }
      const bucket = getMediaBucket();
      const object = await bucket?.get(indexed.sourceKey);
      if (!object) throw Object.assign(new Error('Private R2 image was not found.'), { status: 404 });
      const format = formatFor(indexed.sourceMime);
      return {
        public_id: indexed.assetId,
        asset_id: indexed.assetId,
        type: 'authenticated',
        bytes: indexed.sourceBytes,
        format,
        secure_url: createPrivateDownloadUrl(indexed.assetId, format),
        resource_type: 'image',
      };
    }
    let object = null;
    for (const bucket of getBucketsForKey(publicId)) {
      object = await bucket.get(publicId);
      if (object) break;
    }
    if (!object || object.customMetadata?.visibility !== 'private' || !['assessment', 'progress'].includes(object.customMetadata?.purpose)) {
      throw Object.assign(new Error('Private R2 image was not found.'), { status: 404 });
    }
    const format = object.httpMetadata?.contentType ? formatFor(object.httpMetadata.contentType) : String(publicId).split('.').pop().toLowerCase();
    return { public_id: publicId, asset_id: publicId, type: 'authenticated', bytes: object.size, format, secure_url: createPrivateDownloadUrl(publicId, format), resource_type: 'image' };
  }

  async downloadAuthenticatedImage(publicId, format, { maxBytes = 2 * 1024 * 1024, ownerUserId = null } = {}) {
    const indexed = await this.mediaAssetRepository.findById(publicId);
    if (indexed) {
      if (indexed.bucketKind !== 'user' || indexed.visibility !== 'private' || !ownerUserId || indexed.ownerUserId !== String(ownerUserId)) {
        throw new Error('Private image was not found.');
      }
      const sourceFormat = formatFor(indexed.sourceMime);
      if (format && String(format).toLowerCase() !== sourceFormat) throw new Error('Private image format is not supported for AI analysis.');
      if (indexed.sourceBytes <= 0 || indexed.sourceBytes > maxBytes) throw new Error('Private image is empty or exceeds the AI analysis size limit.');
      const object = await getMediaBucket()?.get(indexed.sourceKey);
      if (!object) throw new Error('Private image was not found.');
      const data = Buffer.from(await object.arrayBuffer());
      if (data.length > maxBytes || object.httpMetadata?.contentType !== indexed.sourceMime) throw new Error('Private image exceeds the AI analysis size limit.');
      return { data: data.toString('base64'), mimeType: indexed.sourceMime };
    }
    let object = null;
    for (const bucket of getBucketsForKey(publicId)) {
      object = await bucket.get(publicId);
      if (object) break;
    }
    if (!object || object.customMetadata?.visibility !== 'private') throw new Error('Private image was not found.');
    if (object.size <= 0 || object.size > maxBytes) throw new Error('Private image is empty or exceeds the AI analysis size limit.');
    const mimeType = mimeByFormat[String(format).toLowerCase()];
    if (!mimeType || object.httpMetadata?.contentType !== mimeType) throw new Error('Private image format is not supported for AI analysis.');
    const data = Buffer.from(await object.arrayBuffer());
    if (data.length > maxBytes) throw new Error('Private image exceeds the AI analysis size limit.');
    return { data: data.toString('base64'), mimeType };
  }
}
