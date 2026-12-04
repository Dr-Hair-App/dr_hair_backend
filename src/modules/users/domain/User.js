import { formatPatientCode } from '../../../shared/utils/patient-code.js';
import { createPrivateDownloadUrl } from '../../media/infrastructure/R2MediaStorage.js';
import { config } from '../../../config/env.js';

function signedProfileMediaUrl(profileUrl, userId) {
  if (typeof profileUrl !== 'string' || !profileUrl.trim()) return profileUrl;
  try {
    const parsed = new URL(profileUrl);
    if (parsed.origin !== new URL(config.baseUrl).origin) return profileUrl;
    const marker = '/api/v1/media/assets/';
    const markerIndex = parsed.pathname.indexOf(marker);
    if (markerIndex < 0) return profileUrl;
    const key = parsed.pathname.slice(markerIndex + marker.length)
      .split('/')
      .map((part) => decodeURIComponent(part))
      .join('/');
    const isAssetId = /^[a-f\d-]{36}$/i.test(key);
    const newUserProfile = key.match(/^users\/([a-zA-Z0-9_-]+)\/(production|testing)\/profiles\/[a-zA-Z0-9_.-]+$/i);
    const oldUserProfile = key.match(/^drhair\/images\/(?:user-([a-zA-Z0-9_-]+)\/profile\/[a-zA-Z0-9_.-]+|profiles\/user-([a-zA-Z0-9_-]+)\.[a-zA-Z0-9]+)$/i);
    const keyOwnerId = newUserProfile?.[1] || oldUserProfile?.[1] || oldUserProfile?.[2];
    const isUserProfileKey = keyOwnerId === String(userId);
    if (!isAssetId && !isUserProfileKey) return profileUrl;
    return createPrivateDownloadUrl(key, 'webp', { expiresInSeconds: 3600 });
  } catch {
    return profileUrl;
  }
}

/**
 * User Domain Entity
 */
export class User {
  constructor({
    id,
    patient_code,
    name,
    email,
    phone,
    passwordHash = null,
    authProviders = ['password'],
    googleId = null,
    appleId = null,
    age = null,
    gender = null,
    city = null,
    occupation = null,
    medical_conditions = [],
    platform = 'app',
    profile_url = null,
    role = 'user',
    status = 'active',
    is_blocked = false,
    blocked_at = null,
    blocked_reason = null,
    last_login_at = null,
    created_at = new Date(),
    updated_at = new Date(),
  }) {
    this.id = id;
    this.patient_code = patient_code || formatPatientCode(id);
    this.name = name;
    this.email = email;
    this.phone = phone;
    this.passwordHash = passwordHash;
    this.authProviders = Array.isArray(authProviders) ? authProviders : [authProviders || 'password'];
    this.googleId = googleId;
    this.appleId = appleId;
    this.age = age ? parseInt(age, 10) : null;
    this.gender = gender;
    this.city = city;
    this.occupation = occupation;
    this.medical_conditions = Array.isArray(medical_conditions)
      ? medical_conditions
      : (medical_conditions ? [medical_conditions] : []);
    this.platform = platform;
    this.profile_url = profile_url;
    this.role = role;
    this.status = status || (is_blocked ? 'blocked' : 'active');
    this.is_blocked = Boolean(is_blocked || status === 'blocked');
    this.blocked_at = blocked_at ? new Date(blocked_at) : null;
    this.blocked_reason = blocked_reason || null;
    this.last_login_at = last_login_at ? new Date(last_login_at) : null;
    this.created_at = created_at;
    this.updated_at = updated_at;
  }

  toPublicProfile() {
    return {
      id: this.id,
      patient_code: this.patient_code,
      name: this.name,
      email: this.email,
      phone: this.phone,
      age: this.age,
      gender: this.gender,
      city: this.city,
      occupation: this.occupation,
      medical_conditions: this.medical_conditions,
      platform: this.platform,
      profile_url: signedProfileMediaUrl(this.profile_url, this.id),
      role: this.role,
      status: this.status,
      is_blocked: this.is_blocked,
      blocked_at: this.blocked_at,
      blocked_reason: this.blocked_reason,
      last_login_at: this.last_login_at,
      created_at: this.created_at,
    };
  }

  toAuthSession() {
    return {
      id: this.id,
      patient_code: this.patient_code,
      email: this.email,
      phone: this.phone,
      name: this.name,
    };
  }
}

