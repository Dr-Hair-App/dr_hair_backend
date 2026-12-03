let storageBindings = null;
let imageOptimizationBinding = null;

export const setStorageBindings = (bindings) => {
  const hasLegacy = typeof bindings?.MEDIA_BUCKET?.put === 'function';
  const hasSingle = typeof bindings?.R2_MEDIA_BUCKET?.put === 'function';
  const hasAdmin = typeof bindings?.ADMIN_MEDIA_BUCKET?.put === 'function';
  const hasUser = typeof bindings?.USER_MEDIA_BUCKET?.put === 'function';
  if (!hasSingle && !hasLegacy && !(hasAdmin && hasUser)) {
    throw new TypeError('Cloudflare R2_MEDIA_BUCKET (or legacy media bucket bindings) is required.');
  }
  storageBindings = bindings;
  imageOptimizationBinding = bindings?.IMAGES && typeof bindings.IMAGES.input === 'function'
    ? bindings.IMAGES
    : null;
};

export const getImageOptimizationBinding = () => imageOptimizationBinding;

// MEDIA_BUCKET is the original all-purpose binding. Keep it as a fallback for
// old deployments and tests while new environments bind the two media classes
// explicitly.
export const getMediaBucket = () => storageBindings?.R2_MEDIA_BUCKET || storageBindings?.USER_MEDIA_BUCKET || storageBindings?.MEDIA_BUCKET || null;
export const getAdminMediaBucket = () => storageBindings?.R2_MEDIA_BUCKET || storageBindings?.ADMIN_MEDIA_BUCKET || storageBindings?.MEDIA_BUCKET || null;

export const getMediaEnvironmentPrefix = () => {
  const environment = String(storageBindings?.DRHAIR_DEPLOYMENT_ENV || process.env.DRHAIR_DEPLOYMENT_ENV || '').trim().toLowerCase();
  return ['production', 'testing'].includes(environment) ? `${environment}/` : '';
};

export const environmentScopedMediaKey = (key) => {
  const normalized = String(key || '').replace(/^\/+/, '').replace(/\\/g, '/');
  if (/^(production|testing)\//.test(normalized)) return normalized;
  const prefix = getMediaEnvironmentPrefix();
  return prefix && !normalized.startsWith(prefix) ? `${prefix}${normalized}` : normalized;
};

// Admin-managed catalog/content media uses a dedicated R2 bucket. During
// cutover, reads and cleanup also check MEDIA_BUCKET so older saved references
// keep working until they are replaced or migrated. Patient reports remain in
// the user bucket even when an Admin initiates the upload.
export const getBucketsForKey = (key) => {
  const normalizedKey = String(key || '').replace(/^\/+/, '').replace(/\\/g, '/');
  const mediaPath = normalizedKey.replace(/^(production|testing)\//, '');
  if (storageBindings?.R2_MEDIA_BUCKET) return [storageBindings.R2_MEDIA_BUCKET];
  if (mediaPath.startsWith('drhair/images/admin/')) {
    return [...new Set([getAdminMediaBucket(), storageBindings?.MEDIA_BUCKET].filter(Boolean))];
  }
  return [...new Set([getMediaBucket(), storageBindings?.MEDIA_BUCKET].filter(Boolean))];
};

export const getUploadBucket = ({ isAdmin = false } = {}) => {
  return storageBindings?.R2_MEDIA_BUCKET || (isAdmin ? getAdminMediaBucket() : getMediaBucket());
};
export const clearStorageBindings = () => { storageBindings = null; imageOptimizationBinding = null; };
