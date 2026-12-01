import { createHash } from 'node:crypto';
import { IOtpRepository } from '../domain/IOtpRepository.js';
import { Otp } from '../domain/Otp.js';
import { store } from '../../../shared/database/store.js';
import { getDatabaseBinding } from '../../../shared/database/runtime.js';
import { OtpModel } from '../../../shared/database/models.js';
import { TooManyRequestsError } from '../../../shared/errors/index.js';

const normalizeIdentity = (value) => String(value || '').trim().toLowerCase();

export class OtpRepository extends IOtpRepository {
  _key(identity, purpose = 'login') {
    const digest = createHash('sha256')
      .update(`${purpose}:${normalizeIdentity(identity)}`)
      .digest('hex');
    return `otp_${digest}`;
  }

  async save(otpEntity) {
    const identity = normalizeIdentity(otpEntity.login);
    const purpose = String(otpEntity.type || 'login');
    const key = this._key(identity, purpose);
    const now = new Date();
    const next = {
      _id: key,
      login: key,
      identity,
      otpHash: otpEntity.otpHash,
      expiresAt: otpEntity.expiresAt.toISOString(),
      resendAfter: otpEntity.resendAfter?.toISOString() || new Date(now.getTime() + 60_000).toISOString(),
      attempts: 0,
      consumed: false,
      type: purpose,
      generationId: otpEntity.generationId,
    };

    const database = getDatabaseBinding();
    if (database) {
      // Expired OTPs contain no useful state. Remove a bounded batch on issue
      // so the indexed D1 table cannot grow forever under normal auth traffic.
      await database.prepare(`
        DELETE FROM "otps"
        WHERE row_key IN (
          SELECT row_key FROM "otps"
          WHERE json_extract(payload, '$.expiresAt') <= ?
          LIMIT 100
        )
      `).bind(now.toISOString()).run();
      const row = await database.prepare(`
        INSERT INTO "otps" (row_key, payload) VALUES (?, ?)
        ON CONFLICT(row_key) DO UPDATE SET payload = excluded.payload, updated_at = CURRENT_TIMESTAMP
        WHERE COALESCE(json_extract("otps".payload, '$.resendAfter'), '') <= ?
        RETURNING row_key
      `).bind(key, JSON.stringify(next), now.toISOString()).first();
      if (!row) {
        throw new TooManyRequestsError('Please wait before requesting another verification code.', {
          retryAfterSeconds: Math.max(1, Math.ceil((new Date(next.resendAfter) - now) / 1000)),
        }, 'OTP_RESEND_COOLDOWN');
      }
      return new Otp(next);
    }

    for (const [storedKey, record] of store.otps.entries()) {
      if (record.expiresAt && new Date(record.expiresAt).getTime() <= now.getTime()) {
        store.otps.delete(storedKey);
      }
    }
    const current = store.otps.get(key);
    if (current?.resendAfter && new Date(current.resendAfter).getTime() > now.getTime()) {
      throw new TooManyRequestsError('Please wait before requesting another verification code.', {
        retryAfterSeconds: Math.max(1, Math.ceil((new Date(current.resendAfter) - now) / 1000)),
      }, 'OTP_RESEND_COOLDOWN');
    }
    store.otps.set(key, next);
    return new Otp(next);
  }

  async findByLogin(identity, purpose = 'login') {
    const cleanIdentity = normalizeIdentity(identity);
    const key = this._key(cleanIdentity, purpose);
    if (getDatabaseBinding()) {
      const record = await OtpModel.findOne({ login: key }).select('+otpHash').lean();
      return record ? new Otp({ ...record, login: cleanIdentity }) : null;
    }
    const record = store.otps.get(key) || store.otps.get(cleanIdentity);
    if (!record || (record.type && record.type !== purpose)) return null;
    return new Otp({ ...record, login: cleanIdentity });
  }

  async delete(identity, purpose = 'login') {
    const cleanIdentity = normalizeIdentity(identity);
    const key = this._key(cleanIdentity, purpose);
    if (getDatabaseBinding()) {
      const result = await OtpModel.deleteOne({ login: key });
      return result.deletedCount > 0;
    }
    const removed = store.otps.delete(key);
    // Keep compatibility with legacy transient records created before purpose-scoped keys.
    return store.otps.delete(cleanIdentity) || removed;
  }

  async deleteIfGeneration(identity, purpose, generationId) {
    const cleanIdentity = normalizeIdentity(identity);
    if (!cleanIdentity || !purpose || !generationId) return false;
    const key = this._key(cleanIdentity, purpose);
    const database = getDatabaseBinding();

    if (database) {
      const result = await database.prepare(`
        DELETE FROM "otps"
        WHERE row_key = ?
          AND json_extract(payload, '$.generationId') = ?
      `).bind(key, generationId).run();
      return Number(result.meta?.changes || 0) === 1;
    }

    const current = store.otps.get(key);
    if (!current || current.generationId !== generationId) return false;
    return store.otps.delete(key);
  }

  async verifyAndConsume(identity, codeHash, maxAttempts = 5, purpose = 'login') {
    const cleanIdentity = normalizeIdentity(identity);
    const key = this._key(cleanIdentity, purpose);
    const now = new Date();
    const database = getDatabaseBinding();
    const record = database
      ? await OtpModel.findOne({ login: key }).select('+otpHash').lean()
      : store.otps.get(key) || store.otps.get(cleanIdentity);

    if (!record || (record.type && record.type !== purpose)) return { status: 'expired' };
    if (record.consumed) return { status: Number(record.attempts) >= maxAttempts ? 'locked' : 'expired' };
    if (new Date(record.expiresAt) <= now) return { status: 'expired' };

    const otp = new Otp({ ...record, login: cleanIdentity });
    if (otp.isValid(codeHash)) {
      if (database) {
        const result = await database.prepare(`
          UPDATE "otps"
          SET payload = json_set(payload, '$.consumed', json('true')),
              updated_at = CURRENT_TIMESTAMP
          WHERE row_key = ?
            AND json_extract(payload, '$.otpHash') = ?
            AND json_extract(payload, '$.expiresAt') > ?
            AND COALESCE(json_extract(payload, '$.consumed'), 0) = 0
        `).bind(key, record.otpHash, now.toISOString()).run();
        return Number(result.meta?.changes || 0) === 1 ? { status: 'valid' } : { status: 'expired' };
      }
      const current = store.otps.get(key);
      if (!current || current.otpHash !== record.otpHash || current.consumed) return { status: 'expired' };
      current.consumed = true;
      return { status: 'valid' };
    }

    if (database) {
      const updated = await database.prepare(`
        UPDATE "otps"
        SET payload = json_set(
              payload,
              '$.attempts', CAST(COALESCE(json_extract(payload, '$.attempts'), 0) AS INTEGER) + 1,
              '$.consumed', CASE
                WHEN CAST(COALESCE(json_extract(payload, '$.attempts'), 0) AS INTEGER) + 1 >= ? THEN json('true')
                ELSE json('false')
              END
            ),
            updated_at = CURRENT_TIMESTAMP
        WHERE row_key = ?
          AND json_extract(payload, '$.otpHash') = ?
          AND json_extract(payload, '$.expiresAt') > ?
          AND COALESCE(json_extract(payload, '$.consumed'), 0) = 0
          AND CAST(COALESCE(json_extract(payload, '$.attempts'), 0) AS INTEGER) < ?
        RETURNING json_extract(payload, '$.attempts') AS attempts
      `).bind(maxAttempts, key, record.otpHash, now.toISOString(), maxAttempts).first();
      if (!updated) return { status: 'locked' };
      const attempts = Number(updated.attempts);
      return attempts >= maxAttempts
        ? { status: 'locked' }
        : { status: 'invalid', attemptsRemaining: maxAttempts - attempts };
    }

    const current = store.otps.get(key) || store.otps.get(cleanIdentity);
    if (!current || current.otpHash !== record.otpHash || current.consumed) return { status: 'expired' };
    current.attempts = (Number(current.attempts) || 0) + 1;
    if (current.attempts >= maxAttempts) {
      current.consumed = true;
      return { status: 'locked' };
    }
    return { status: 'invalid', attemptsRemaining: maxAttempts - current.attempts };
  }
}
