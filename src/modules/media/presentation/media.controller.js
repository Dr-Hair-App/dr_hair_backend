import { BadRequestError, ConflictError } from '../../../shared/errors/index.js';
import { sendSuccess } from '../../../shared/utils/response.js';
import { R2MediaStorage } from '../infrastructure/R2MediaStorage.js';
import { R2MediaMigration } from '../infrastructure/R2MediaMigration.js';

const mediaStorage = new R2MediaStorage();

export class MediaController {
  constructor({ mediaReferenceRepository, r2MediaMigration = new R2MediaMigration() }) {
    this.mediaReferenceRepository = mediaReferenceRepository;
    this.r2MediaMigration = r2MediaMigration;
  }

  remove = async (req, res, next) => {
    try {
      const { public_id: publicId, resource_type: resourceType } = req.body || {};
      if (typeof publicId !== 'string' || resourceType !== 'image') {
        throw new BadRequestError('public_id and resource_type (image) are required. Video uploads are not supported.');
      }
      if (await this.mediaReferenceRepository.isReferenced(publicId)) {
        throw new ConflictError('This media is linked to a clinical or content record. Remove it from that record first.');
      }
      await mediaStorage.deleteOwnedOrphan({
        publicId: publicId.trim(),
        resourceType,
        ownerId: req.user.id,
        isAdmin: ['admin', 'super_admin'].includes(req.user?.role),
      });
      return sendSuccess(res, { message: 'Unattached media deleted from R2.' });
    } catch (error) {
      next(error);
    }
  };

  serveAsset = (req, res, next) => mediaStorage.serveAsset(req, res, next);

  migrateLayout = async (req, res, next) => {
    try {
      if (req.body?.confirmation !== 'MOVE_R2_MEDIA_TO_TWO_ROOTS') {
        throw new BadRequestError('Explicit R2 layout migration confirmation is required.');
      }
      const mode = req.body?.mode || 'inventory';
      const options = {
        cursor: typeof req.body?.cursor === 'string' ? req.body.cursor : null,
        ...(typeof req.body?.limit !== 'undefined' ? { limit: req.body.limit } : {}),
      };
      let result;
      if (mode === 'inventory') result = await this.r2MediaMigration.inventoryPage(options);
      else if (mode === 'migrate') result = await this.r2MediaMigration.migratePage(options);
      else throw new BadRequestError('mode must be inventory or migrate.');
      return sendSuccess(res, { data: result });
    } catch (error) {
      next(error);
    }
  };
}
