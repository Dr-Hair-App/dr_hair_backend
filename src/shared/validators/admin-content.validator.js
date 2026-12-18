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

const HEX_COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/;

const BANNER_HEX_COLOR_FIELDS = [
  'backgroundColor',
  'backgroundColorEnd',
  'titleColor',
  'titleAccentColor',
  'subtitleColor',
  'badgeColor',
  'badgeTextColor',
  'ctaColor',
  'ctaTextColor',
];

const BANNER_ENUM_FIELDS = {
  backgroundType: ['solid', 'linear', 'radial'],
  contentAlignment: ['left', 'center', 'right'],
  ctaPosition: ['below_text', 'bottom_left', 'bottom_center', 'bottom_right', 'custom'],
  bannerPlacement: ['Home hero', 'Home card'],
  animationPreset: ['none', 'fade', 'slide_up', 'scale', 'fade_slide'],
};

const BANNER_NUMERIC_RANGES = {
  gradientAngle: { min: 0, max: 360 },
  gradientStopStart: { min: 0, max: 100 },
  gradientStopEnd: { min: 0, max: 100 },
  gradientCenterX: { min: 0, max: 100 },
  gradientCenterY: { min: 0, max: 100 },
  heightPercent: { min: 18, max: 52 },
  animationDurationMs: { min: 0, max: 1200 },
  animationDelayMs: { min: 0, max: 1500 },
};

const STANDARD_TEXT_LAYERS = new Set(['badge', 'title', 'subtitle', 'cta']);
const BANNER_INTEGER_FIELDS = new Set(['animationDurationMs', 'animationDelayMs']);
const LAYER_FIT_VALUES = ['cover', 'contain'];

const isBlank = (value) => value === undefined || value === null || value === '';
const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const metadataSchema = z.record(z.string(), z.unknown()).superRefine((metadata, context) => {
  const platforms = metadata.platforms;
  if (platforms !== undefined && platforms !== null) {
    const supportedPlatforms = ['web', 'android', 'ios'];
    if (!Array.isArray(platforms) || platforms.length === 0 || platforms.some((platform) => !supportedPlatforms.includes(platform))) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['platforms'], message: 'Choose one or more supported platforms: web, android, or ios.' });
    } else if (new Set(platforms).size !== platforms.length) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['platforms'], message: 'Each platform can only be selected once.' });
    }
  }

  for (const field of ['startsAt', 'endsAt']) {
    const value = metadata[field];
    // The Admin form sends empty strings or null when no schedule is selected.
    if (!isBlank(value) && (typeof value !== 'string' || !Number.isFinite(Date.parse(value)))) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: `${field} must be a valid date and time.` });
    }
  }

  const startsAt = typeof metadata.startsAt === 'string' ? Date.parse(metadata.startsAt) : NaN;
  const endsAt = typeof metadata.endsAt === 'string' ? Date.parse(metadata.endsAt) : NaN;
  const inclusiveDateOnlyEnd = typeof metadata.endsAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(metadata.endsAt);
  if (Number.isFinite(startsAt) && Number.isFinite(endsAt) && (inclusiveDateOnlyEnd ? endsAt < startsAt : endsAt <= startsAt)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['endsAt'], message: 'endsAt must be later than startsAt.' });
  }

  for (const field of BANNER_HEX_COLOR_FIELDS) {
    const value = metadata[field];
    if (isBlank(value)) continue;
    if (typeof value !== 'string' || !HEX_COLOR_PATTERN.test(value)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: [field],
        message: `${field} must be a valid 6-digit hex color (e.g. #19375e).`,
      });
    }
  }

  for (const [field, allowedValues] of Object.entries(BANNER_ENUM_FIELDS)) {
    const value = metadata[field];
    if (isBlank(value)) continue;
    if (typeof value !== 'string' || !allowedValues.includes(value)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: [field],
        message: `${field} must be one of: ${allowedValues.join(', ')}.`,
      });
    }
  }

  for (const [field, { min, max }] of Object.entries(BANNER_NUMERIC_RANGES)) {
    const value = metadata[field];
    if (isBlank(value)) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (BANNER_INTEGER_FIELDS.has(field) && !Number.isInteger(value))) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: [field],
        message: `${field} must be a finite number between ${min} and ${max}.`,
      });
    }
  }

  const layers = metadata.layers;
  if (!isBlank(layers)) {
    if (!isPlainObject(layers)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['layers'], message: 'layers must be an object keyed by layer id.' });
    } else {
      for (const [layerId, layerValue] of Object.entries(layers)) {
        if (isBlank(layerValue)) continue;
        if (!isPlainObject(layerValue)) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['layers', layerId],
            message: `layers.${layerId} must be an object.`,
          });
          continue;
        }

        const isImageLayer = layerId === 'image';
        const isStandardTextLayer = STANDARD_TEXT_LAYERS.has(layerId);
        if (/^extra[1-3]$/.test(layerId) && layerValue.kind != null) {
          const issue = (key, message) => context.addIssue({
            code: z.ZodIssueCode.custom, path: ['layers', layerId, key], message,
          });
          if (!['text', 'image'].includes(layerValue.kind)) issue('kind', 'Layer kind must be text or image.');
          if (layerValue.kind === 'text' && (typeof layerValue.text !== 'string' || !layerValue.text.trim() || layerValue.text.length > 200)) {
            issue('text', 'Layer text must contain 1–200 characters.');
          }
          if (layerValue.kind === 'image' && (typeof layerValue.src !== 'string' || !/^https:\/\//i.test(layerValue.src))) {
            issue('src', 'Layer image must use an HTTPS URL.');
          }
          if (layerValue.color != null && (typeof layerValue.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(layerValue.color))) {
            issue('color', 'Layer color must be a six-digit hex color.');
          }
        }
        const posMin = isStandardTextLayer ? 0 : -100;
        const sizeMax = isImageLayer ? 200 : isStandardTextLayer ? 100 : 200;

        for (const axis of ['x', 'y']) {
          const coordinate = layerValue[axis];
          if (isBlank(coordinate)) continue;
          if (typeof coordinate !== 'number' || !Number.isFinite(coordinate) || coordinate < posMin || coordinate > 100) {
            context.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['layers', layerId, axis],
              message: `layers.${layerId}.${axis} must be a finite number between ${posMin} and 100.`,
            });
          }
        }

        for (const dimension of ['width', 'height']) {
          const size = layerValue[dimension];
          if (isBlank(size)) continue;
          if (typeof size !== 'number' || !Number.isFinite(size) || size < 0 || size > sizeMax) {
            context.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['layers', layerId, dimension],
              message: `layers.${layerId}.${dimension} must be a finite number between 0 and ${sizeMax}.`,
            });
          }
        }

        const zIndex = layerValue.z;
        if (!isBlank(zIndex) && (typeof zIndex !== 'number' || !Number.isFinite(zIndex) || zIndex < 0 || zIndex > 100)) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['layers', layerId, 'z'],
            message: `layers.${layerId}.z must be a finite number between 0 and 100.`,
          });
        }

        const visible = layerValue.visible;
        if (!isBlank(visible) && typeof visible !== 'boolean') {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['layers', layerId, 'visible'],
            message: `layers.${layerId}.visible must be a boolean.`,
          });
        }

        const fit = layerValue.fit;
        if (!isBlank(fit) && (typeof fit !== 'string' || !LAYER_FIT_VALUES.includes(fit))) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['layers', layerId, 'fit'],
            message: `layers.${layerId}.fit must be cover or contain.`,
          });
        }
      }
    }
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
