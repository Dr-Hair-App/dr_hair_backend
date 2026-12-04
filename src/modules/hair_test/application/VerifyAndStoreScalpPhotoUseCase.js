import { BadRequestError } from '../../../shared/errors/index.js';

/** Verifies a client-prepared image before storing it in private R2. */
export class VerifyAndStoreScalpPhotoUseCase {
  constructor({ detectScalpImageUseCase, imageStorage }) {
    this.detectScalpImageUseCase = detectScalpImageUseCase;
    this.imageStorage = imageStorage;
  }

  async execute({ userId, imageBuffer, mimeType, originalBuffer = imageBuffer, originalMimeType = mimeType, label = 'Scalp' }) {
    if (!userId) throw new BadRequestError('A signed-in patient is required to store an assessment photo.');
    if (!Buffer.isBuffer(imageBuffer) || !imageBuffer.length ||
        !Buffer.isBuffer(originalBuffer) || !originalBuffer.length) {
      throw new BadRequestError('A valid WebP image is required for verification and storage.');
    }

    const verification = await this.detectScalpImageUseCase.execute({
      imageBuffer,
      mimeType,
      label,
    });
    if (verification.status !== 'hairDetected') return verification;

    const stored = await this.imageStorage.uploadImage(
      originalBuffer,
      `user-${userId}/assessment`,
      undefined,
      { deliveryType: 'authenticated', contentType: originalMimeType },
    );
    return {
      ...verification,
      asset_id: stored.publicId,
      asset_url: `/api/v1/media/assets/${encodeURIComponent(stored.publicId)}`,
      stored_format: stored.format || 'webp',
      stored_bytes: stored.storedBytes || stored.bytes || null,
    };
  }
}
