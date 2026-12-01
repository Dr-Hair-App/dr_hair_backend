import { BadRequestError, ConflictError, ServiceUnavailableError } from '../../../shared/errors/index.js';
import { config } from '../../../config/env.js';
import { isValidLogin, normalizeLogin } from '../../../shared/utils/normalize-login.js';

const PURPOSE = 'admin_patient_phone_verification';

const normalizeIndianPhone = (value) => {
  const digits = normalizeLogin(value);
  const phone = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits;
  return /^[6-9]\d{9}$/.test(phone) ? phone : '';
};

export class SendPatientPhoneOtpUseCase {
  constructor({ userRepository, otpService, smsService }) {
    this.userRepository = userRepository;
    this.otpService = otpService;
    this.smsService = smsService;
  }

  async execute({ phone }) {
    const cleanPhone = normalizeIndianPhone(phone);
    if (!cleanPhone || !isValidLogin(cleanPhone)) {
      throw new BadRequestError('Enter a valid 10-digit Indian mobile number.');
    }
    if (await this.userRepository.findByPhone(cleanPhone)) {
      throw new ConflictError('This phone number is already linked to a patient account.');
    }

    const localTestCode = config.otp.localTestCode;
    if (localTestCode) {
      const localEnvironment = process.env.DRHAIR_DEPLOYMENT_ENV === 'testing'
        && process.env.NODE_ENV !== 'production'
        && config.env !== 'production';
      if (!localEnvironment) {
        throw new ServiceUnavailableError('Local OTP test mode is disabled outside the testing environment.');
      }
      await this.otpService.issue({
        identity: cleanPhone,
        purpose: PURPOSE,
        localTestCode,
      });
      return { message: 'Local phone verification is ready. Enter the configured local test code.' };
    }

    const otp = await this.otpService.issue({ identity: cleanPhone, purpose: PURPOSE });
    try {
      await this.smsService.sendOtp(cleanPhone, otp);
    } catch (error) {
      await this.otpService.otpRepository.delete(cleanPhone, PURPOSE).catch(() => false);
      throw error;
    }
    return { message: 'A verification code has been sent to the mobile number.' };
  }
}

export { normalizeIndianPhone, PURPOSE as PATIENT_PHONE_OTP_PURPOSE };
