import dotenv from 'dotenv';
import { randomBytes } from 'node:crypto';

// Load environment variables from .env located at project root (if exists)
// Wrangler supplies deployed bindings through process.env; skip dotenv there.
if (!process.env.DRHAIR_DEPLOYMENT_ENV) dotenv.config();

const environment = (process.env.NODE_ENV || 'production').trim().toLowerCase();
const isLocalDevelopment = environment === 'development';
const isProduction = environment === 'production';

const configuredJwtSecret = process.env.JWT_SECRET?.trim() || '';
const configuredSuperAdminId = process.env.SUPER_ADMIN_ID?.trim().toLowerCase() || '';
const configuredSuperAdminPasswordHash = process.env.SUPER_ADMIN_PASSWORD_HASH?.trim() || '';
const configuredSuperAdminName = process.env.SUPER_ADMIN_NAME?.trim() || '';

// Production Configuration Validation:
// In production, reject startup if any critical production secret is absent.
if (isProduction) {
  const missing = [];
  if (!configuredJwtSecret) missing.push('JWT_SECRET');
  if (!configuredSuperAdminId) missing.push('SUPER_ADMIN_ID');
  if (!configuredSuperAdminPasswordHash) missing.push('SUPER_ADMIN_PASSWORD_HASH');
  if (!configuredSuperAdminName) missing.push('SUPER_ADMIN_NAME');
  if (missing.length > 0) {
    throw new Error(
      `[FATAL] Production startup blocked. Missing required production environment variables: ${missing.join(', ')}`
    );
  }
}

// Development/testing fallback values only (never used in production). OTP
// delivery has no code fallback: each configured delivery provider must send it.
const jwtSecret = configuredJwtSecret || (isLocalDevelopment || environment === 'test'
  ? 'dev-local-drhair-jwt-secret-key-32-chars-minimum-security'
  : '');
const superAdminId = configuredSuperAdminId || (isLocalDevelopment || environment === 'test'
  ? 'dr.hair@admin'
  : '');
const superAdminPasswordHash = configuredSuperAdminPasswordHash || (isLocalDevelopment || environment === 'test'
  ? ''
  : '');
const superAdminName = configuredSuperAdminName || (isLocalDevelopment || environment === 'test'
  ? 'Dr. Hair Super Admin'
  : '');

if (!jwtSecret || jwtSecret.length < 32) {
  throw new Error('JWT_SECRET must be set to a unique value of at least 32 characters.');
}

export const config = {
  env: environment,
  isDev: isLocalDevelopment || environment === 'test',
  port: parseInt(process.env.PORT, 10) || 5001,
  baseUrl: process.env.BASE_URL || `http://localhost:${process.env.PORT || 5001}`,
  
  jwt: {
    get secret() {
      return process.env.JWT_SECRET?.trim() || jwtSecret || 'dev-local-drhair-jwt-secret-key-32-chars-minimum-security';
    },
    expiresIn: process.env.JWT_EXPIRES_IN || '30d',
    accessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN || '1h',
  },

  admin: {
    get superAdminId() {
      return (process.env.SUPER_ADMIN_ID?.trim().toLowerCase() || superAdminId || 'dr.hair@admin');
    },
    get superAdminPasswordHash() {
      return process.env.SUPER_ADMIN_PASSWORD_HASH?.trim() || superAdminPasswordHash;
    },
    get superAdminName() {
      return (process.env.SUPER_ADMIN_NAME?.trim() || superAdminName || 'Dr. Jai Bansal');
    },
  },

  cors: {
    origins: (process.env.CORS_ORIGINS || '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
  },
  
  upload: {
    maxFileSize: Math.min(Math.max(parseInt(process.env.MAX_FILE_SIZE_MB, 10) || 25, 1), 25) * 1024 * 1024,
    maxFilesPerRequest: 10,
    maxFieldsPerRequest: 64,
    maxFieldSize: 16 * 1024,
    // Ten upload parts plus a bounded questionnaire and multipart overhead.
    maxPartsPerRequest: 80,
    // Stay below Cloudflare's 100 MB request-body ceiling with room for
    // multipart boundaries and fields. This applies to the full HTTP body.
    maxRequestSize: 90 * 1024 * 1024,
    allowedMimeTypes: [
      'image/jpeg', 'image/jpg', 'image/png', 'image/webp',
      'image/avif', 'image/heic', 'image/heif', 'image/gif',
    ],
  },

  firebase: {
    projectId: process.env.FIREBASE_PROJECT_ID?.trim() || '',
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL?.trim() || '',
    privateKey: process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n').trim() || '',
  },

  googleAuth: {
    clientId: process.env.GOOGLE_OAUTH_CLIENT_ID?.trim() || '',
  },
  
  otp: {
    get emailExpirySeconds() {
      const seconds = Number.parseInt(process.env.OTP_EXPIRY_SECONDS, 10);
      return Number.isFinite(seconds) && seconds >= 60 && seconds <= 900 ? seconds : 300;
    },
    get expirySeconds() {
      const seconds = Number.parseInt(process.env.OTP_EXPIRY_SECONDS, 10);
      if (Number.isFinite(seconds) && seconds >= 60 && seconds <= 900) return seconds;
      const minutes = Number.parseInt(process.env.OTP_EXPIRY_MINUTES, 10);
      if (Number.isFinite(minutes) && minutes >= 1 && minutes <= 15) return minutes * 60;
      return 300;
    },
    get expiryMinutes() {
      return Math.ceil(this.expirySeconds / 60);
    },
    get cooldownSeconds() {
      const seconds = Number.parseInt(process.env.OTP_RESEND_COOLDOWN, 10);
      return Number.isFinite(seconds) && seconds >= 30 && seconds <= 900 ? seconds : 60;
    },
    get localTestCode() {
      return process.env.OTP_LOCAL_TEST_CODE?.trim() || '';
    },
    maxAttempts: 5,
  },

  smsProvider: '2factor',

  twoFactor: {
    apiKey:
      process.env.TWOFACTOR_API_KEY?.trim() ||
      process.env.TWO_FACTOR_API_KEY?.trim() ||
      '',
    templateName: process.env.TWOFACTOR_TEMPLATE_NAME?.trim() || '',
  },

  email: {
    get apiKey() {
      return process.env.RESEND_API_KEY?.trim() || '';
    },
    get from() {
      return process.env.EMAIL_FROM?.trim() || 'noreply@drhairindia.com';
    },
    get replyTo() {
      return process.env.EMAIL_REPLY_TO?.trim() || 'support@drhair.in';
    },
  },

  gemini: {
    get apiKey() {
      return process.env.GEMINI_API_KEY?.trim() || '';
    },
    get model() {
      return process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite';
    },
    get fallbackModel() {
      return process.env.GEMINI_FALLBACK_MODEL?.trim() || 'gemini-2.5-flash';
    },
  },
};
