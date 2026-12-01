import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { Otp } from '../domain/Otp.js';
import { BadRequestError } from '../../../shared/errors/index.js';
import { config } from '../../../config/env.js';
import { normalizeLogin } from '../../../shared/utils/normalize-login.js';

export class OtpService {
  constructor({
    otpRepository,
    secret = config.jwt.secret,
    expirySeconds = config.otp.expirySeconds,
    cooldownSeconds = config.otp.cooldownSeconds,
    maxAttempts = config.otp.maxAttempts,
  }) {
    this.otpRepository = otpRepository;
    this.secret = secret;
    this.expirySeconds = expirySeconds;
    this.cooldownSeconds = cooldownSeconds;
    this.maxAttempts = maxAttempts;
  }

  async issue({ identity, purpose, expirySeconds = this.expirySeconds, localTestCode }) {
    const issued = await this.issueWithReceipt({ identity, purpose, expirySeconds, localTestCode });
    return issued.code;
  }

  async issueWithReceipt({ identity, purpose, expirySeconds = this.expirySeconds, localTestCode }) {
    const cleanIdentity = normalizeLogin(identity);
    if (!cleanIdentity || typeof purpose !== 'string' || !purpose.trim()) {
      throw new BadRequestError('A valid identity and OTP purpose are required.');
    }

    let code;
    if (localTestCode !== undefined) {
      if (
        process.env.NODE_ENV === 'production'
        || process.env.DRHAIR_DEPLOYMENT_ENV === 'production'
        || config.env === 'production'
      ) {
        throw new BadRequestError('Local OTP test mode is unavailable in production.');
      }
      code = String(localTestCode).trim();
      if (!/^\d{6}$/.test(code)) throw new BadRequestError('Local OTP test code must contain six digits.');
    } else {
      code = String(randomInt(100000, 1000000));
    }

    const generationId = randomBytes(16).toString('hex');
    await this._save(cleanIdentity, purpose, code, expirySeconds, generationId);
    return { code, generationId };
  }

  async issueGrant({ identity, purpose, expirySeconds = 300 }) {
    const cleanIdentity = normalizeLogin(identity);
    if (!cleanIdentity || typeof purpose !== 'string' || !purpose.trim()) {
      throw new BadRequestError('A valid identity and verification purpose are required.');
    }
    const grant = randomBytes(32).toString('base64url');
    await this._save(cleanIdentity, purpose, grant, expirySeconds);
    return grant;
  }

  async revoke({ identity, purpose, generationId }) {
    const cleanIdentity = normalizeLogin(identity);
    if (!cleanIdentity || typeof purpose !== 'string' || !/^[a-f0-9]{32}$/.test(String(generationId || ''))) {
      return false;
    }
    return this.otpRepository.deleteIfGeneration(cleanIdentity, purpose, generationId);
  }

  async consumeGrant({ identity, purpose, grant }) {
    const cleanIdentity = normalizeLogin(identity);
    const cleanGrant = typeof grant === 'string' ? grant.trim() : '';
    if (!cleanIdentity || !purpose || !/^[A-Za-z0-9_-]{43}$/.test(cleanGrant)) {
      throw new BadRequestError('A valid phone verification token is required.');
    }
    return this.otpRepository.verifyAndConsume(
      cleanIdentity,
      this._hash(cleanIdentity, purpose, cleanGrant),
      this.maxAttempts,
      purpose,
    );
  }

  async _save(cleanIdentity, purpose, code, expirySeconds, generationId = randomBytes(16).toString('hex')) {
    const now = Date.now();
    await this.otpRepository.save(new Otp({
      login: cleanIdentity,
      otpHash: this._hash(cleanIdentity, purpose, code),
      expiresAt: new Date(now + expirySeconds * 1000),
      type: purpose,
      resendAfter: new Date(now + this.cooldownSeconds * 1000),
      consumed: false,
      generationId,
    }));
  }

  async verify({ identity, purpose, code }) {
    const cleanIdentity = normalizeLogin(identity);
    const cleanCode = typeof code === 'string' ? code.trim() : String(code ?? '').trim();
    if (!cleanIdentity || !purpose || !/^\d{6}$/.test(cleanCode)) {
      throw new BadRequestError('Enter a valid email address and 6-digit code.');
    }
    return this.otpRepository.verifyAndConsume(
      cleanIdentity,
      this._hash(cleanIdentity, purpose, cleanCode),
      this.maxAttempts,
      purpose,
    );
  }

  _hash(identity, purpose, code) {
    return createHmac('sha256', this.secret)
      .update(`${purpose}:${identity}:${code}`)
      .digest('hex');
  }
}
