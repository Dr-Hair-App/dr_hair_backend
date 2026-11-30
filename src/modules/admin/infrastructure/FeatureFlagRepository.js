import { FeatureFlagModel } from '../../../shared/database/models.js';
import { isDatabaseConnected } from '../../../shared/database/database.js';
import { store } from '../../../shared/database/store.js';

const EVALUATE_CACHE_TTL_MS = 30_000;
const EVALUATE_CACHE_MAX_ENTRIES = 500;
const evaluateCache = new Map();

export const normalizeAllowedCities = (input) => {
  const raw = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(',')
      : [];
  const seen = new Set();
  const result = [];
  for (const item of raw) {
    const trimmed = String(item || '').trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
};

export const evaluateFlagLocation = (flag, { city = '', state = '' } = {}) => {
  const allowedCities = normalizeAllowedCities(
    flag?.allowed_cities ?? flag?.metadata?.allowed_cities,
  );
  const serviceLocation = String(
    flag?.service_location ?? flag?.metadata?.service_location ?? '',
  ).trim();
  const allowTravelOptIn = Boolean(
    flag?.allow_travel_opt_in ?? flag?.metadata?.allow_travel_opt_in ?? false,
  );
  if (allowedCities.length === 0) {
    return {
      location_matched: true,
      allowed_cities: [],
      service_location: serviceLocation,
      allow_travel_opt_in: allowTravelOptIn,
    };
  }
  const userCity = String(city || '').trim().toLowerCase();
  const userState = String(state || '').trim().toLowerCase();
  const locationMatched = allowedCities.some((entry) => {
    const target = entry.toLowerCase();
    if (userCity && (userCity === target || userCity.includes(target) || target.includes(userCity))) {
      return true;
    }
    if (userState && userState === target) {
      return true;
    }
    return false;
  });
  return {
    location_matched: locationMatched,
    allowed_cities: allowedCities,
    service_location: serviceLocation || allowedCities[0] || '',
    allow_travel_opt_in: allowTravelOptIn,
  };
};

const evaluateFlagRecord = (flag, key, { platform = 'all', city = '', state = '' } = {}, now = Date.now()) => {
  if (!flag) {
    return { key, enabled: false, reason: 'NOT_FOUND', location_matched: true, allowed_cities: [], service_location: '', allow_travel_opt_in: false };
  }
  if (!flag.enabled) {
    return { key, enabled: false, reason: 'DISABLED', ...evaluateFlagLocation(flag, { city, state }) };
  }
  if (flag.platform !== 'all' && platform !== 'all' && flag.platform !== platform) {
    return { key, enabled: false, reason: 'PLATFORM_MISMATCH', ...evaluateFlagLocation(flag, { city, state }) };
  }
  if (flag.effectiveDate && new Date(flag.effectiveDate).getTime() > now) {
    return { key, enabled: false, reason: 'EFFECTIVE_DATE_FUTURE', ...evaluateFlagLocation(flag, { city, state }) };
  }
  const locationInfo = evaluateFlagLocation(flag, { city, state });
  if (locationInfo.allowed_cities.length > 0 && !locationInfo.location_matched) {
    return locationInfo.allow_travel_opt_in
      ? { key, enabled: true, rolloutPercentage: flag.rolloutPercentage, reason: 'LOCATION_OPT_IN_REQUIRED', ...locationInfo }
      : { key, enabled: false, rolloutPercentage: flag.rolloutPercentage, reason: 'LOCATION_RESTRICTED', ...locationInfo };
  }
  return { key, enabled: true, rolloutPercentage: flag.rolloutPercentage, ...locationInfo };
};

const invalidateEvaluateCache = (key) => {
  const prefix = `${String(key || '').trim()}:`;
  for (const cacheKey of evaluateCache.keys()) {
    if (cacheKey.startsWith(prefix)) {
      evaluateCache.delete(cacheKey);
    }
  }
};

export class FeatureFlagRepository {
  async list({ platform, enabled } = {}) {
    if (isDatabaseConnected()) {
      const query = {};
      if (typeof enabled === 'boolean') query.enabled = enabled;
      if (platform && platform !== 'all') {
        if (platform === 'admin') query.platform = 'admin';
        else query.$or = [{ platform }, { platform: 'all' }];
      }
      return FeatureFlagModel.find(query).sort({ group: 1, key: 1 }).lean();
    }

    store.featureFlags = store.featureFlags || [];
    let items = [...store.featureFlags];
    if (typeof enabled === 'boolean') {
      items = items.filter((f) => f.enabled === enabled);
    }
    if (platform && platform !== 'all') {
      items = items.filter((f) => platform === 'admin' ? f.platform === 'admin' : f.platform === platform || f.platform === 'all');
    }
    items.sort((a, b) => a.group.localeCompare(b.group) || a.key.localeCompare(b.key));
    return items;
  }

  async evaluateMany(flags = [], { platform = 'all', city = '', state = '' } = {}) {
    const now = Date.now();
    return Object.fromEntries((Array.isArray(flags) ? flags : []).map((flag) => {
      const key = String(flag?.key || '').trim();
      const normCity = String(city || '').trim().toLowerCase();
      const normState = String(state || '').trim().toLowerCase();
      const cacheKey = `${key}:${platform}:${normCity}:${normState}`;
      const cached = evaluateCache.get(cacheKey);
      if (cached && cached.expiresAt > now) return [key, { ...cached.value }];

      const result = evaluateFlagRecord(flag, key, { platform, city, state }, now);
      let ttlMs = EVALUATE_CACHE_TTL_MS;
      if (flag?.effectiveDate && new Date(flag.effectiveDate).getTime() > now) {
        ttlMs = Math.min(ttlMs, Math.max(1, new Date(flag.effectiveDate).getTime() - now));
      }
      if (evaluateCache.size >= EVALUATE_CACHE_MAX_ENTRIES) {
        for (const [entryKey, entry] of evaluateCache) {
          if (entry.expiresAt <= now) evaluateCache.delete(entryKey);
          if (evaluateCache.size < EVALUATE_CACHE_MAX_ENTRIES) break;
        }
        if (evaluateCache.size >= EVALUATE_CACHE_MAX_ENTRIES) evaluateCache.delete(evaluateCache.keys().next().value);
      }
      evaluateCache.set(cacheKey, { value: result, expiresAt: now + ttlMs });
      return [key, { ...result }];
    }));
  }

  async findByKey(key) {
    if (!key) return null;
    const cleanKey = String(key).trim();
    if (isDatabaseConnected()) {
      return FeatureFlagModel.findOne({ key: cleanKey }).lean();
    }
    store.featureFlags = store.featureFlags || [];
    return store.featureFlags.find((f) => f.key === cleanKey) || null;
  }

  async setFlag(key, updates = {}) {
    const cleanKey = String(key).trim();
    invalidateEvaluateCache(cleanKey);
    const now = new Date();
    const sanitizedUpdates = { ...updates };
    if (updates.allowed_cities !== undefined) {
      sanitizedUpdates.allowed_cities = normalizeAllowedCities(updates.allowed_cities);
    }
    if (updates.service_location !== undefined) {
      sanitizedUpdates.service_location = String(updates.service_location || '').trim();
    }
    if (updates.allow_travel_opt_in !== undefined) {
      sanitizedUpdates.allow_travel_opt_in = Boolean(updates.allow_travel_opt_in);
    }

    if (isDatabaseConnected()) {
      return FeatureFlagModel.findOneAndUpdate(
        { key: cleanKey },
        {
          $set: {
            ...sanitizedUpdates,
            updated_at: now,
          },
          $setOnInsert: {
            created_at: now,
            title: sanitizedUpdates.title || cleanKey,
            group: sanitizedUpdates.group || 'General',
          },
        },
        { new: true, upsert: true },
      ).lean();
    }

    store.featureFlags = store.featureFlags || [];
    const index = store.featureFlags.findIndex((f) => f.key === cleanKey);
    if (index >= 0) {
      const existing = store.featureFlags[index];
      const updated = {
        ...existing,
        ...sanitizedUpdates,
        updated_at: now.toISOString(),
      };
      store.featureFlags[index] = updated;
      return updated;
    }

    const created = {
      key: cleanKey,
      title: sanitizedUpdates.title || cleanKey,
      description: sanitizedUpdates.description || '',
      group: sanitizedUpdates.group || 'General',
      enabled: typeof sanitizedUpdates.enabled === 'boolean' ? sanitizedUpdates.enabled : true,
      platform: sanitizedUpdates.platform || 'all',
      rolloutPercentage: Number(sanitizedUpdates.rolloutPercentage) || 100,
      effectiveDate: sanitizedUpdates.effectiveDate ? new Date(sanitizedUpdates.effectiveDate).toISOString() : null,
      allowed_cities: sanitizedUpdates.allowed_cities || [],
      service_location: sanitizedUpdates.service_location || '',
      allow_travel_opt_in: Boolean(sanitizedUpdates.allow_travel_opt_in),
      metadata: sanitizedUpdates.metadata || {},
      updatedBy: String(sanitizedUpdates.updatedBy || 'Super Admin'),
      created_at: now.toISOString(),
      updated_at: now.toISOString(),
    };
    store.featureFlags.push(created);
    return created;
  }

  async getFlag(key) {
    return this.findByKey(key);
  }

  async evaluate(key, { platform = 'all', city = '', state = '' } = {}) {
    const cleanKey = String(key || '').trim();
    const normCity = String(city || '').trim().toLowerCase();
    const normState = String(state || '').trim().toLowerCase();
    const cacheKey = `${cleanKey}:${platform}:${normCity}:${normState}`;
    const now = Date.now();
    const cached = evaluateCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return { ...cached.value };
    }

    const flag = await this.findByKey(key);
    let ttlMs = EVALUATE_CACHE_TTL_MS;
    if (flag?.effectiveDate && new Date(flag.effectiveDate).getTime() > now) {
      ttlMs = Math.min(EVALUATE_CACHE_TTL_MS, Math.max(1, new Date(flag.effectiveDate).getTime() - now));
    }
    const result = evaluateFlagRecord(flag, key, { platform, city, state }, now);

    if (evaluateCache.size >= EVALUATE_CACHE_MAX_ENTRIES) {
      for (const [entryKey, entry] of evaluateCache) {
        if (entry.expiresAt <= now) evaluateCache.delete(entryKey);
        if (evaluateCache.size < EVALUATE_CACHE_MAX_ENTRIES) break;
      }
      if (evaluateCache.size >= EVALUATE_CACHE_MAX_ENTRIES) {
        evaluateCache.delete(evaluateCache.keys().next().value);
      }
    }
    evaluateCache.set(cacheKey, { value: result, expiresAt: now + ttlMs });
    return { ...result };
  }
}

