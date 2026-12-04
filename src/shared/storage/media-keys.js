const ENVIRONMENTS = new Set(['production', 'testing']);
const USER_CATEGORIES = new Set(['profiles', 'assessments', 'progress', 'general', 'reports']);
const PUBLIC_CATEGORIES = new Set(['products', 'content', 'general']);
const SAFE_SEGMENT = /^[a-zA-Z0-9_-]{1,128}$/;
const SAFE_FILE_STEM = /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/;
const SAFE_EXTENSION = /^[a-zA-Z0-9]+(?:\.[a-zA-Z0-9]+)*$/;

function requiredSegment(value, pattern, name) {
  const normalized = String(value ?? '').trim();
  if (!pattern.test(normalized) || normalized === '.' || normalized === '..') {
    throw new TypeError(`Media ${name} is invalid.`);
  }
  return normalized;
}

function requiredEnvironment(value) {
  const environment = String(value ?? '').trim().toLowerCase();
  if (!ENVIRONMENTS.has(environment)) throw new TypeError('Media environment must be production or testing.');
  return environment;
}

function requiredCategory(value, allowed) {
  const category = String(value ?? '').trim().toLowerCase();
  if (!allowed.has(category)) throw new TypeError('Media category is invalid.');
  return category;
}

function destination(root, userId, environment, category, assetId, extension) {
  const segments = [
    requiredSegment(assetId, SAFE_FILE_STEM, 'asset ID'),
    requiredSegment(extension, SAFE_EXTENSION, 'extension'),
  ];
  const leaf = `${segments[0]}.${segments[1]}`;
  return root === 'users'
    ? `users/${requiredSegment(userId, SAFE_SEGMENT, 'user ID')}/${requiredEnvironment(environment)}/${category}/${leaf}`
    : `public/${requiredEnvironment(environment)}/${category}/${leaf}`;
}

export function userMediaKey({ userId, environment, category, assetId, extension }) {
  const safeCategory = requiredCategory(category, USER_CATEGORIES);
  return destination('users', userId, environment, safeCategory, assetId, extension);
}

export function publicMediaKey({ environment, category, assetId, extension }) {
  const safeCategory = requiredCategory(category, PUBLIC_CATEGORIES);
  return destination('public', null, environment, safeCategory, assetId, extension);
}

function metadataValue(metadata, ...names) {
  for (const name of names) {
    const value = metadata?.[name];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

function normalizedLegacyPath(key) {
  const normalized = String(key ?? '').replace(/^\/+/, '').replace(/\\/g, '/');
  const match = normalized.match(/^(production|testing)\/(.+)$/);
  if (match) return { environment: match[1], path: match[2] };
  return { environment: null, path: normalized };
}

function categoryForUserPurpose(purpose) {
  return ({
    profile: 'profiles',
    assessment: 'assessments',
    progress: 'progress',
    general: 'general',
    'clinical-report': 'reports',
  })[purpose] || null;
}

function leafParts(path) {
  if (path.includes('/') || path.includes('\\')) return null;
  const dot = path.lastIndexOf('.');
  if (dot <= 0 || dot === path.length - 1) return null;
  const assetId = path.slice(0, dot);
  const extension = path.slice(dot + 1);
  if (!SAFE_FILE_STEM.test(assetId) || !SAFE_EXTENSION.test(extension)) return null;
  return { assetId, extension };
}

/** Classifies only managed legacy keys whose owner and environment are known. */
export function classifyLegacyMediaKey(key, metadata = {}) {
  const { environment: keyEnvironment, path } = normalizedLegacyPath(key);
  if (path.startsWith('users/') || path.startsWith('public/')) return null;
  const environment = keyEnvironment || String(metadataValue(metadata, 'environment', 'deploymentEnvironment') || '').toLowerCase();
  if (!ENVIRONMENTS.has(environment)) return null;
  const purpose = String(metadataValue(metadata, 'purpose') || '').toLowerCase();
  const ownerMetadata = metadataValue(metadata, 'ownerId', 'userId', 'owner_user_id', 'subjectUserId');

  const userImage = path.match(/^drhair\/images\/user-([^/]+)\/([^/]+)\/([^/]+)$/);
  const oldProfile = path.match(/^drhair\/images\/profiles\/user-([^/]+)\.([a-zA-Z0-9]+)$/);
  const userReport = path.match(/^drhair\/private-reports\/user-([^/]+)\/([^/]+)$/);
  let userId;
  let category;
  let leaf;
  if (userImage) {
    userId = userImage[1];
    category = categoryForUserPurpose(purpose || userImage[2]);
    leaf = userImage[3];
    if (userImage[2] !== purpose && purpose && categoryForUserPurpose(userImage[2]) !== category) return null;
  } else if (oldProfile) {
    userId = oldProfile[1];
    category = 'profiles';
    leaf = `user-${oldProfile[1]}.${oldProfile[2]}`;
    if (purpose && purpose !== 'profile') return null;
  } else if (userReport) {
    userId = userReport[1];
    category = 'reports';
    leaf = userReport[2];
    if (purpose && purpose !== 'clinical-report') return null;
  }

  if (userId) {
    if (ownerMetadata && ownerMetadata !== userId) return null;
    if (!SAFE_SEGMENT.test(userId) || !USER_CATEGORIES.has(category)) return null;
    const parts = leafParts(leaf);
    if (!parts) return null;
    return {
      root: 'users',
      userId,
      environment,
      category,
      destinationKey: userMediaKey({ userId, environment, category, ...parts }),
    };
  }

  const adminMedia = path.match(/^drhair\/images\/admin\/(product|content|general)\/([^/]+)$/);
  if (!adminMedia) return null;
  const categoryByPath = { product: 'products', content: 'content', general: 'general' };
  const categoryFromPath = categoryByPath[adminMedia[1]];
  if (purpose && ![adminMedia[1], categoryFromPath].includes(purpose)) return null;
  if (metadata?.visibility === 'private') return null;
  const parts = leafParts(adminMedia[2]);
  if (!parts) return null;
  return {
    root: 'public',
    userId: null,
    environment,
    category: categoryFromPath,
    destinationKey: publicMediaKey({ environment, category: categoryFromPath, ...parts }),
  };
}
