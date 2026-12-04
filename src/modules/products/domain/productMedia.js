const PRODUCT_MEDIA_PREFIX = 'public/';
const LEGACY_PRODUCT_MEDIA_PREFIX = 'drhair/images/admin/product/';

function normalizeKey(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const candidate = value.trim();
  if (/^[a-f\d-]{36}$/i.test(candidate)) return candidate;
  if (/^public\/(production|testing)\/products\//.test(candidate)
    || candidate.startsWith(LEGACY_PRODUCT_MEDIA_PREFIX)) return candidate;

  try {
    const pathname = new URL(candidate).pathname;
    const marker = '/api/v1/media/assets/';
    const markerIndex = pathname.indexOf(marker);
    if (markerIndex < 0) return null;
    const key = pathname.slice(markerIndex + marker.length)
      .split('/')
      .map((part) => decodeURIComponent(part))
      .join('/');
    return /^public\/(production|testing)\/products\//.test(key)
      || key.startsWith(LEGACY_PRODUCT_MEDIA_PREFIX)
      || /^[a-f\d-]{36}$/i.test(key) ? key : null;
  } catch {
    return null;
  }
}

export function getProductR2MediaKeys(product) {
  const media = Array.isArray(product?.media) ? product.media : [];
  const images = Array.isArray(product?.images) ? product.images : [];
  const keys = new Set();

  for (const item of [...media, ...images]) {
    const candidates = [];
    const collect = (value) => {
      if (typeof value === 'string') candidates.push(value);
      else if (Array.isArray(value)) value.forEach(collect);
      else if (value && typeof value === 'object') Object.values(value).forEach(collect);
    };
    collect(item);
    for (const candidate of candidates) {
      const key = normalizeKey(candidate);
      if (key) keys.add(key);
    }
  }

  return [...keys];
}

export function isManagedProductR2Key(key) {
  return typeof key === 'string'
    && (/^public\/(production|testing)\/products\//.test(key)
      || key.replace(/^(production|testing)\//, '').startsWith(LEGACY_PRODUCT_MEDIA_PREFIX))
    && key.length <= 400
    && !key.includes('..');
}
