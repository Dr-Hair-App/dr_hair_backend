import { z } from 'zod';
import { phoneSchema } from './auth.validator.js';

export const adminPatientOtpRequestSchema = z.object({ phone: phoneSchema }).strict();

export const adminPatientOtpVerifySchema = z.object({
  phone: phoneSchema,
  otp: z.string().trim().regex(/^\d{6}$/, 'Enter the six-digit verification code.'),
}).strict();

export const adminPatientCreateSchema = z.object({
  name: z.string().trim().min(2).max(120),
  phone: phoneSchema,
  email: z.union([z.string().trim().email().max(254), z.literal('')]).optional(),
  age: z.number().int().min(1).max(120),
  gender: z.enum(['female', 'male', 'other']),
  city: z.literal('Jaipur'),
  verification_token: z.string().trim().regex(/^[A-Za-z0-9_-]{43}$/, 'Verify this phone number before creating the patient.'),
}).strict();
