import jwt from 'jsonwebtoken';
import { BadRequestError } from '../../../shared/errors/index.js';
import { config } from '../../../config/env.js';
import { isValidLogin, normalizeLogin } from '../../../shared/utils/normalize-login.js';
import { OtpService } from './OtpService.js';

const SIGNUP_GENERIC_MESSAGE = 'If these details can be used to create an account, verification codes have been sent.';

export class SendSignupOtpUseCase {
  constructor({
    otpRepository,
    otpService,
    userRepository,
    smsService,
    emailService,
    jwtSecret = config.jwt.secret,
  }) {
    this.otpRepository = otpRepository;
    this.otpService = otpService || new OtpService({ otpRepository, ...(jwtSecret ? { secret: jwtSecret } : {}) });
    this.userRepository = userRepository;
    this.smsService = smsService;
    this.emailService = emailService;
    this.jwtSecret = jwtSecret;
  }

  async execute({ phone, email, name, tempToken }) {
    const rawPhone = String(phone || '').trim();
    if (!rawPhone) {
      throw new BadRequestError('Mobile number is required for account verification.');
    }

    const cleanPhone = normalizeLogin(rawPhone);
    if (!isValidLogin(cleanPhone) || cleanPhone.includes('@')) {
      throw new BadRequestError('Enter a valid 10-digit mobile number.');
    }

    // Social providers keep their established phone verification flow. Google
    // email is already verified against the provider's signed identity token.
    let decoded = null;
    if (tempToken) {
      try {
        decoded = jwt.verify(tempToken, this.jwtSecret);
      } catch (_) {
        throw new BadRequestError('Invalid or expired registration session.');
      }
    } else {
      // Standard password signup: phone must not be registered
      const existing = await this.userRepository.findByPhone(cleanPhone);
      if (existing) {
        throw new ConflictError('This mobile number is already registered. Please sign in.');
      }
    }

    if (!tempToken) {
      const cleanEmail = normalizeLogin(email);
      if (!cleanEmail || cleanEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        throw new BadRequestError('Enter a valid email address for account verification.');
      }
      const [existingPhone, existingEmail] = await Promise.all([
        this.userRepository.findByPhone(cleanPhone),
        this.userRepository.findByEmail(cleanEmail),
      ]);
      if (existingPhone || existingEmail) {
        return { message: SIGNUP_GENERIC_MESSAGE, requires_verification: true };
      }

      const issuedResults = await Promise.allSettled([
        this.otpService.issueWithReceipt({ identity: cleanPhone, purpose: 'signup_verification' }),
        this.otpService.issueWithReceipt({
          identity: cleanEmail,
          purpose: 'signup_email_verification',
          expirySeconds: config.otp.emailExpirySeconds,
        }),
      ]);
      const phoneIssued = issuedResults[0].status === 'fulfilled' ? issuedResults[0].value : null;
      const emailIssued = issuedResults[1].status === 'fulfilled' ? issuedResults[1].value : null;
      const issuanceFailure = issuedResults.find((result) => result.status === 'rejected');
      if (issuanceFailure) {
        await Promise.allSettled([
          phoneIssued && this.otpService.revoke({
            identity: cleanPhone,
            purpose: 'signup_verification',
            generationId: phoneIssued.generationId,
          }),
          emailIssued && this.otpService.revoke({
            identity: cleanEmail,
            purpose: 'signup_email_verification',
            generationId: emailIssued.generationId,
          }),
        ].filter(Boolean));
        throw issuanceFailure.reason;
      }

      const deliveryResults = await Promise.allSettled([
        this.smsService.sendOtp(cleanPhone, phoneIssued.code),
        this.emailService.sendOtp({
          email: cleanEmail,
          name: typeof name === 'string' ? name.trim().slice(0, 100) : '',
          otp: emailIssued.code,
          purpose: 'signup_email_verification',
          expirySeconds: config.otp.emailExpirySeconds,
        }),
      ]);
      const deliveryFailure = deliveryResults.find((result) => result.status === 'rejected');
      if (deliveryFailure) {
        await Promise.allSettled([
          this.otpService.revoke({
            identity: cleanPhone,
            purpose: 'signup_verification',
            generationId: phoneIssued.generationId,
          }),
          this.otpService.revoke({
            identity: cleanEmail,
            purpose: 'signup_email_verification',
            generationId: emailIssued.generationId,
          }),
        ]);
        throw deliveryFailure.reason;
      }
      return {
        message: SIGNUP_GENERIC_MESSAGE,
        requires_verification: true,
      };
    }

    const issued = await this.otpService.issueWithReceipt({ identity: cleanPhone, purpose: 'signup_verification' });
    try {
      await this.smsService.sendOtp(cleanPhone, issued.code);
    } catch (error) {
      await this.otpService.revoke({
        identity: cleanPhone,
        purpose: 'signup_verification',
        generationId: issued.generationId,
      }).catch(() => false);
      throw error;
    }
    return {
      message: 'A verification code has been sent to your mobile number.',
      requires_verification: true,
    };
  }
}
