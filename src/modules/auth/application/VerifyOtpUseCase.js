import { BadRequestError, UnauthorizedError, ForbiddenError } from '../../../shared/errors/index.js';
import { TokenService } from '../../../shared/utils/token.service.js';
import { isValidLogin, normalizeLogin } from '../../../shared/utils/normalize-login.js';
import { OtpService } from './OtpService.js';

export class VerifyOtpUseCase {
  constructor({ otpRepository, otpService, userRepository, sessionRepository }) {
    this.otpRepository = otpRepository;
    this.otpService = otpService || new OtpService({ otpRepository });
    this.userRepository = userRepository;
    this.sessionRepository = sessionRepository;
  }

  async execute({ login, otp, deviceMetadata = {} }) {
    if (!login || !otp) {
      throw new BadRequestError('Both login and 6-digit OTP code are required.');
    }

    const cleanLogin = normalizeLogin(login);
    if (!isValidLogin(cleanLogin)) {
      throw new BadRequestError('Enter a valid email address or phone number.');
    }
    const cleanOtp = String(otp).trim();
    if (!/^\d{6}$/.test(cleanOtp)) throw new BadRequestError('OTP must contain exactly 6 digits.');

    const verification = await this.otpService.verify({
      identity: cleanLogin,
      purpose: 'login',
      code: cleanOtp,
    });

    if (verification.status === 'locked') {
      throw new UnauthorizedError('Too many incorrect OTP attempts. Request a new code.');
    }
    if (verification.status !== 'valid') {
      if (verification.status === 'invalid') {
        throw new UnauthorizedError(`Invalid OTP code. ${verification.attemptsRemaining} attempt(s) remaining.`);
      }
      throw new UnauthorizedError('OTP expired or not requested. Please request a new OTP.');
    }

    // Check if user exists in database
    const user = await this.userRepository.findByLogin(cleanLogin);
    if (user && (user.is_blocked || user.status === 'blocked')) {
      throw new ForbiddenError(
        'Your account has been suspended by clinic administration. To regain access, please contact Dr. Hair Clinic Support at support@drhair.in or call +91-9876543210.',
        {
          unblock_method: 'contact_support',
          support_email: 'support@drhair.in',
          support_phone: '+91-9876543210',
          blocked_reason: user.blocked_reason || 'Administrative suspension',
        },
        'ACCOUNT_BLOCKED',
      );
    }

    if (user) {
      await this.userRepository.update(user.id, { last_login_at: new Date() }).catch(() => {});
    }

    // Generate JWT auth token
    const tokenPayload = user
      ? {
          id: user.id,
          login: cleanLogin,
          name: user.name,
          email: user.email,
          phone: user.phone,
          isRegistered: true,
          // Admin accounts use the password-based admin auth module only.
          role: 'user',
        }
      : {
          login: cleanLogin,
          isRegistered: false,
          role: 'user',
        };

    let session = null;
    if (this.sessionRepository) {
      session = await this.sessionRepository.create({
        // Keep a new patient's OTP session revocable during profile
        // completion. It is replaced with the real patient session after
        // registration.
        userId: user ? user.id : `pending:${cleanLogin}`,
        userType: 'patient',
        deviceMetadata,
      });
      tokenPayload.sessionId = session.sessionId;
    }

    const token = TokenService.generateAccessToken(tokenPayload);

    return {
      message: 'OTP verified successfully.',
      token,
      refreshToken: session?.refreshToken || null,
      sessionId: session?.sessionId || null,
      isRegistered: !!user,
      isAdmin: false,
      user: user || null,
    };
  }
}
