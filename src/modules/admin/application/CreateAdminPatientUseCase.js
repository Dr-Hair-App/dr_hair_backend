import { BadRequestError, ConflictError, UnauthorizedError } from '../../../shared/errors/index.js';
import { normalizeLogin } from '../../../shared/utils/normalize-login.js';
import {
  PATIENT_CREATE_GRANT_PURPOSE,
  patientGrantIdentity,
} from './VerifyPatientPhoneOtpUseCase.js';
import { normalizeIndianPhone } from './SendPatientPhoneOtpUseCase.js';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class CreateAdminPatientUseCase {
  constructor({ userRepository, otpService }) {
    this.userRepository = userRepository;
    this.otpService = otpService;
  }

  async execute({ name, phone, email, age, gender, city, verificationToken, adminId }) {
    const cleanName = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '';
    const cleanPhone = normalizeIndianPhone(phone);
    const cleanEmail = typeof email === 'string' ? normalizeLogin(email) : '';
    const cleanCity = typeof city === 'string' ? city.trim() : '';
    const cleanGender = typeof gender === 'string' ? gender.trim().toLowerCase() : '';
    const actorId = String(adminId || '').trim();

    if (cleanName.length < 2 || cleanName.length > 120) {
      throw new BadRequestError('Patient name must be between 2 and 120 characters.');
    }
    if (!cleanPhone) throw new BadRequestError('Enter a valid 10-digit Indian mobile number.');
    if (cleanEmail && (cleanEmail.length > 254 || !EMAIL_PATTERN.test(cleanEmail))) {
      throw new BadRequestError('Enter a valid email address.');
    }
    if (age == null || !Number.isInteger(Number(age)) || Number(age) < 1 || Number(age) > 120) {
      throw new BadRequestError('Age must be a whole number between 1 and 120.');
    }
    if (!['female', 'male', 'other'].includes(cleanGender)) {
      throw new BadRequestError('Select a gender.');
    }
    if (cleanCity !== 'Jaipur') throw new BadRequestError('Jaipur is the only available city at this time.');
    if (!actorId || typeof verificationToken !== 'string') {
      throw new UnauthorizedError('Verify the patient phone number before creating the account.');
    }

    if (await this.userRepository.findByPhone(cleanPhone)) {
      throw new ConflictError('This phone number is already linked to a patient account.');
    }
    if (cleanEmail && await this.userRepository.findByEmail(cleanEmail)) {
      throw new ConflictError('This email address is already linked to a patient account.');
    }

    const grant = await this.otpService.consumeGrant({
      identity: patientGrantIdentity(actorId, cleanPhone),
      purpose: PATIENT_CREATE_GRANT_PURPOSE,
      grant: verificationToken,
    });
    if (grant.status !== 'valid' && grant.status !== 'success') {
      throw new UnauthorizedError('Phone verification expired or has already been used. Verify the number again.');
    }

    try {
      const user = await this.userRepository.create({
        name: cleanName,
        email: cleanEmail || undefined,
        phone: cleanPhone,
        age: Number(age),
        gender: cleanGender,
        city: cleanCity,
        platform: 'admin',
        authProviders: ['phone'],
      });
      return { user };
    } catch (error) {
      if (error?.code === 11000 || /unique constraint/i.test(String(error?.message || ''))) {
        throw new ConflictError('A patient account with this phone or email already exists.');
      }
      throw error;
    }
  }
}
