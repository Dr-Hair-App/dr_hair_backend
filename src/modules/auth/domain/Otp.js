import { timingSafeEqual } from 'node:crypto';

/**
 * OTP Domain Entity
 */
export class Otp {
  constructor({ login, otpHash, expiresAt, attempts = 0, type = 'login', resendAfter = null, consumed = false, generationId = null }) {
    this.login = login;
    this.otpHash = otpHash;
    this.expiresAt = expiresAt instanceof Date ? expiresAt : new Date(expiresAt);
    this.type = type; // 'login', 'register', 'signup_verification', 'password_reset'
    this.attempts = Number(attempts) || 0;
    this.resendAfter = resendAfter ? (resendAfter instanceof Date ? resendAfter : new Date(resendAfter)) : null;
    this.consumed = consumed === true || consumed === 1;
    this.generationId = typeof generationId === 'string' ? generationId : null;
  }

  isExpired() {
    return new Date() > this.expiresAt;
  }

  isValid(codeHash) {
    if (
      this.isExpired()
      || this.consumed
      || typeof this.otpHash !== 'string'
      || typeof codeHash !== 'string'
    ) {
      return false;
    }

    const stored = Buffer.from(this.otpHash, 'hex');
    const candidate = Buffer.from(codeHash, 'hex');
    return stored.length === candidate.length
      && stored.length > 0
      && timingSafeEqual(stored, candidate);
  }
}

