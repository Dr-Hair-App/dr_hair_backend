import { BadRequestError, ServiceUnavailableError, TooManyRequestsError } from '../../../shared/errors/index.js';
import { logger } from '../../../shared/utils/logger.js';
import { config } from '../../../config/env.js';
import { normalizeLogin } from '../../../shared/utils/normalize-login.js';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const GENERIC_MESSAGE = 'If an account exists with this email address, a reset code has been sent.';

export class ForgotPasswordUseCase {
  constructor({
    userRepository,
    otpService,
    emailService,
  }) {
    this.userRepository = userRepository;
    this.otpService = otpService;
    this.emailService = emailService;
  }

  async execute({ login }) {
    if (typeof login !== 'string' || !login.trim()) {
      throw new BadRequestError('Registered email address is required.');
    }

    const email = normalizeLogin(login);
    if (!EMAIL_PATTERN.test(email) || email.length > 254) {
      throw new BadRequestError('Enter a valid registered email address.');
    }

    const user = await this.userRepository.findByEmail(email);
    if (!user) return { message: GENERIC_MESSAGE };

    let issued;
    try {
      issued = await this.otpService.issueWithReceipt({
        identity: email,
        purpose: 'password_reset',
        expirySeconds: config.otp.emailExpirySeconds,
      });
      await this.emailService.sendOtp({
        email,
        name: user.name,
        otp: issued.code,
        purpose: 'password_reset',
        expirySeconds: config.otp.emailExpirySeconds,
      });
    } catch (error) {
      if (issued) {
        await this.otpService.revoke({
          identity: email,
          purpose: 'password_reset',
          generationId: issued.generationId,
        }).catch(() => false);
      }
      if (!(error instanceof TooManyRequestsError) && !(error instanceof ServiceUnavailableError)) throw error;
      // Keep responses identical for known and unknown addresses. A static log
      // event records operational failures without recipient or OTP data.
      logger.warn('auth.password_reset_email_not_sent');
    }

    return { message: GENERIC_MESSAGE };
  }
}
