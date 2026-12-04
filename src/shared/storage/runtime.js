let storageBindings = null;
let imageOptimizationBinding = null;

export const setStorageBindings = (bindings) => {
  const hasSingle = typeof bindings?.R2_MEDIA_BUCKET?.put === 'function';
  if (!hasSingle) {
    throw new TypeError('Cloudflare R2_MEDIA_BUCKET is required.');
  }
  storageBindings = bindings;
  imageOptimizationBinding = bindings?.IMAGES && typeof bindings.IMAGES.input === 'function'
    ? bindings.IMAGES
    : null;
};

export const getImageOptimizationBinding = () => imageOptimizationBinding;

export const getMediaBucket = () => storageBindings?.R2_MEDIA_BUCKET || null;
export const getAdminMediaBucket = () => storageBindings?.R2_MEDIA_BUCKET || null;

export const getMediaEnvironment = () => {
  const configured = String(storageBindings?.DRHAIR_DEPLOYMENT_ENV || process.env.DRHAIR_DEPLOYMENT_ENV || '').trim().toLowerCase();
  if (configured === 'production' || configured === 'testing') return configured;
  return String(storageBindings?.NODE_ENV || process.env.NODE_ENV || 'production').trim().toLowerCase() === 'production'
    ? 'production'
    : 'testing';
};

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

// Every media purpose uses the same bucket; ownership and purpose live in D1.
export const getBucketsForKey = () => (storageBindings?.R2_MEDIA_BUCKET ? [storageBindings.R2_MEDIA_BUCKET] : []);

export const getUploadBucket = () => storageBindings?.R2_MEDIA_BUCKET || null;
export const clearStorageBindings = () => { storageBindings = null; imageOptimizationBinding = null; };
