const AUTH_USER_CACHE_TTL_MS = 5_000;
const AUTH_USER_CACHE_MAX_ENTRIES = 1_000;
const authUserCache = new Map();

const clone = (value) => value == null ? value : JSON.parse(JSON.stringify(value));

export const getCachedAuthenticatedUser = (userId, now = Date.now()) => {
  const key = String(userId ?? '');
  const entry = authUserCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    authUserCache.delete(key);
    return null;
  }
  return clone(entry.user);
};

export const cacheAuthenticatedUser = (user) => {
  if (!user?.id) return;
  const now = Date.now();
  if (authUserCache.size >= AUTH_USER_CACHE_MAX_ENTRIES) {
    for (const [key, entry] of authUserCache) {
      if (entry.expiresAt <= now) authUserCache.delete(key);
      if (authUserCache.size < AUTH_USER_CACHE_MAX_ENTRIES) break;
    }
    if (authUserCache.size >= AUTH_USER_CACHE_MAX_ENTRIES) {
      authUserCache.delete(authUserCache.keys().next().value);
    }
  }
  const safeProfile = typeof user.toPublicProfile === 'function' ? user.toPublicProfile() : user;
  authUserCache.set(String(user.id), {
    user: clone(safeProfile),
    expiresAt: now + AUTH_USER_CACHE_TTL_MS,
  });
};

export const invalidateAuthenticatedUserCache = (userId) => {
  authUserCache.delete(String(userId ?? ''));
};

export const clearAuthenticatedUserCache = () => authUserCache.clear();
