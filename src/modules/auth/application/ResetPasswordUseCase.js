import { BadRequestError } from '../../../shared/errors/index.js';
import { hashPassword } from '../../../shared/utils/password-hasher.js';
import { normalizeLogin } from '../../../shared/utils/normalize-login.js';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class ResetPasswordUseCase {
  constructor({
    userRepository,
    otpService,
    sessionRepository,
  }) {
    this.userRepository = userRepository;
    this.otpService = otpService;
    this.sessionRepository = sessionRepository;
  }

  async execute({ login, otp, newPassword }) {
    if (!login || !otp || !newPassword) {
      throw new BadRequestError('Email address, 6-digit code, and new password are required.');
    }
    if (typeof newPassword !== 'string' || newPassword.length < 6) {
      throw new BadRequestError('New password must be at least 6 characters long.');
    }

    const cleanLogin = normalizeLogin(login);
    if (!EMAIL_PATTERN.test(cleanLogin) || cleanLogin.length > 254) {
      throw new BadRequestError('Enter the email address used to request the reset code.');
    }
    const otpResult = await this.otpService.verify({
      identity: cleanLogin,
      purpose: 'password_reset',
      code: String(otp).trim(),
    });
    if (otpResult.status !== 'valid' && otpResult.status !== 'success') {
      throw new BadRequestError('Reset code is invalid or expired. Please request a new one.');
    }

    const user = await this.userRepository.findByEmail(cleanLogin);
    if (!user) {
      throw new BadRequestError('Reset code is invalid or expired. Please request a new one.');
    }

    const passwordHash = await hashPassword(newPassword);
    // Revoke refresh sessions before updating the password. If session
    // revocation fails, the password is left unchanged and can be reset again
    // after the normal OTP resend cooldown.
    if (this.sessionRepository) {
      await this.sessionRepository.revokeAllForUser(user.id, 'PASSWORD_RESET');
    }
    await this.userRepository.setPassword(user.id, passwordHash);

    return {
      success: true,
      message: 'Password reset successfully. You can now sign in with your new password.',
    };
  }

}
