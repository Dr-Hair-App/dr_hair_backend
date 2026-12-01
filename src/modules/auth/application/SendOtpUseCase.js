import { BadRequestError } from '../../../shared/errors/index.js';
import { OtpService } from './OtpService.js';
import { isValidLogin, normalizeLogin } from '../../../shared/utils/normalize-login.js';

export class SendOtpUseCase {
  constructor({
    otpRepository,
    otpService,
    smsService,
  }) {
    this.otpRepository = otpRepository;
    this.otpService = otpService || new OtpService({ otpRepository });
    this.smsService = smsService;
  }

  async execute({ login }) {
    if (!login || typeof login !== 'string' || login.trim() === '') {
      throw new BadRequestError('Mobile number is required.');
    }

    const cleanLogin = normalizeLogin(login);
    if (!isValidLogin(cleanLogin)) {
      throw new BadRequestError('Enter a valid phone number for SMS OTP.');
    }
    if (cleanLogin.includes('@')) {
      throw new BadRequestError('SMS OTP is available only for phone numbers.');
    }

    const otpCode = await this.otpService.issue({ identity: cleanLogin, purpose: 'login' });
    try {
      await this.smsService.sendOtp(cleanLogin, otpCode);
    } catch (error) {
      await this.otpRepository.delete(cleanLogin);
      throw error;
    }

    return {
      message: 'If this destination can receive a code, a verification code has been sent.',
    };
  }

}
