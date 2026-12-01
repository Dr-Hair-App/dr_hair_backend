import { BadRequestError, UnauthorizedError } from '../../../shared/errors/index.js';
import { normalizeLogin } from '../../../shared/utils/normalize-login.js';
import { PATIENT_PHONE_OTP_PURPOSE, normalizeIndianPhone } from './SendPatientPhoneOtpUseCase.js';

const GRANT_PURPOSE = 'admin_patient_create_grant';

const grantIdentity = (adminId, phone) => `admin:${String(adminId).trim()}@phone:${phone}`.toLowerCase();

export class VerifyPatientPhoneOtpUseCase {
  constructor({ otpService }) {
    this.otpService = otpService;
  }

  async execute({ phone, otp, adminId }) {
    const cleanPhone = normalizeIndianPhone(phone);
    const cleanOtp = typeof otp === 'string' ? otp.trim() : String(otp ?? '').trim();
    const actorId = String(adminId || '').trim();
    if (!cleanPhone || !/^\d{6}$/.test(cleanOtp) || !actorId) {
      throw new BadRequestError('Valid phone, six-digit code, and admin session are required.');
    }

    const verification = await this.otpService.verify({
      identity: cleanPhone,
      purpose: PATIENT_PHONE_OTP_PURPOSE,
      code: cleanOtp,
    });
    if (verification.status !== 'valid' && verification.status !== 'success') {
      if (verification.status === 'expired') {
        throw new BadRequestError('Verification code expired or was already used. Request a new code.');
      }
      throw new UnauthorizedError('Verification code is invalid or locked.');
    }

    const verificationToken = await this.otpService.issueGrant({
      identity: normalizeLogin(grantIdentity(actorId, cleanPhone)),
      purpose: GRANT_PURPOSE,
      expirySeconds: 300,
    });
    return { phone: cleanPhone, verificationToken, expiresIn: 300 };
  }
}

export { GRANT_PURPOSE as PATIENT_CREATE_GRANT_PURPOSE, grantIdentity as patientGrantIdentity };
