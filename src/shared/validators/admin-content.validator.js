import { z } from 'zod';

const contentFields = {
  type: z.enum(['banner', 'faq', 'tip', 'story', 'home_placement']),
  title: z.string().trim().min(1).max(160),
  subtitle: z.string().trim().max(500).optional(),
  content: z.string().trim().max(12000).optional(),
  imageUrl: z.string().trim().max(2048).optional(),
  actionUrl: z.string().trim().max(2048).optional(),
  placement: z.enum(['home', 'reels', 'care', 'explore', 'all']).optional(),
  sortOrder: z.number().int().min(-100000).max(100000).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  status: z.enum(['draft', 'review', 'published', 'hidden', 'archived']).optional(),
  patient_consent_confirmed: z.boolean().optional(),
};

const metadataSchema = z.record(z.string(), z.unknown()).superRefine((metadata, context) => {
  const platforms = metadata.platforms;
  if (platforms !== undefined) {
    const supportedPlatforms = ['web', 'android', 'ios'];
    if (!Array.isArray(platforms) || platforms.length === 0 || platforms.some((platform) => !supportedPlatforms.includes(platform))) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['platforms'], message: 'Choose one or more supported platforms: web, android, or ios.' });
    } else if (new Set(platforms).size !== platforms.length) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['platforms'], message: 'Each platform can only be selected once.' });
    }
  }

  for (const field of ['startsAt', 'endsAt']) {
    const value = metadata[field];
    // The Admin form sends empty strings when no schedule is selected.
    if (value !== undefined && value !== '' && (typeof value !== 'string' || !Number.isFinite(Date.parse(value)))) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: `${field} must be a valid date and time.` });
    }
  }

  const startsAt = typeof metadata.startsAt === 'string' ? Date.parse(metadata.startsAt) : NaN;
  const endsAt = typeof metadata.endsAt === 'string' ? Date.parse(metadata.endsAt) : NaN;
  const inclusiveDateOnlyEnd = typeof metadata.endsAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(metadata.endsAt);
  if (Number.isFinite(startsAt) && Number.isFinite(endsAt) && (inclusiveDateOnlyEnd ? endsAt < startsAt : endsAt <= startsAt)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['endsAt'], message: 'endsAt must be later than startsAt.' });
  }
});

export const createAdminContentSchema = z.object({
  ...contentFields,
  metadata: metadataSchema.optional(),
}).strict().superRefine((value, context) => {
  if (value.type === 'banner' && !value.imageUrl) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['imageUrl'], message: 'A banner image URL is required.' });
  }
  if (value.status === 'published' && value.type === 'story' && value.patient_consent_confirmed !== true) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['patient_consent_confirmed'], message: 'Confirm patient consent before publishing a story.' });
  }
});

export const updateAdminContentSchema = z.object({
  title: contentFields.title.optional(),
  subtitle: contentFields.subtitle,
  content: contentFields.content,
  imageUrl: contentFields.imageUrl,
  actionUrl: contentFields.actionUrl,
  placement: contentFields.placement,
  sortOrder: contentFields.sortOrder,
  metadata: metadataSchema.optional(),
}).strict().refine((value) => Object.keys(value).length > 0, { message: 'Provide at least one content field to update.' });

export const updateAdminContentStatusSchema = z.object({
  status: z.enum(['draft', 'review', 'published', 'hidden', 'archived']),
  note: z.string().trim().max(500).optional(),
  patient_consent_confirmed: z.boolean().optional(),
}).strict();

export const adminContentIdSchema = z.object({
  id: z.string().trim().min(1).max(180).regex(/^[A-Za-z0-9_-]+$/),
});
