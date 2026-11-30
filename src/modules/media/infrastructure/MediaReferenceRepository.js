import { isDatabaseConnected } from '../../../shared/database/database.js';
import { getDatabaseBinding } from '../../../shared/database/runtime.js';
import { store } from '../../../shared/database/store.js';
import { config } from '../../../config/env.js';

function productMediaUrls(publicId) {
  const path = String(publicId).split('/').map(encodeURIComponent).join('/');
  return [`${config.baseUrl.replace(/\/$/, '')}/api/v1/media/assets/${path}`];
}

export class MediaReferenceRepository {
  async isReferenced(publicId) {
    const candidateUrls = productMediaUrls(publicId);
    if (isDatabaseConnected()) {
      const database = getDatabaseBinding();
      const row = await database?.prepare(`
        SELECT CASE WHEN
          EXISTS (
            SELECT 1 FROM products
            WHERE EXISTS (
              SELECT 1 FROM json_each(products.payload, '$.images') AS image
              WHERE image.value IN (${candidateUrls.map(() => '?').join(', ')})
            )
            OR EXISTS (
              SELECT 1 FROM json_tree(products.payload, '$.media') AS media_value
              WHERE media_value.value IN (${[publicId, ...candidateUrls].map(() => '?').join(', ')})
            )
          )
          OR EXISTS (
            SELECT 1 FROM hair_tests, json_each(hair_tests.payload, '$.scalp_photos') AS photo
            WHERE json_extract(photo.value, '$.file_name') = ?
          )
          OR EXISTS (
            SELECT 1 FROM patient_progress_checkins, json_each(patient_progress_checkins.payload, '$.photos') AS photo
            WHERE json_extract(photo.value, '$.public_id') = ?
          )
          OR EXISTS (SELECT 1 FROM clinical_reports WHERE json_extract(payload, '$.public_id') = ?)
          OR EXISTS (SELECT 1 FROM videos WHERE json_extract(payload, '$.public_id') = ?)
          OR EXISTS (SELECT 1 FROM users WHERE json_extract(payload, '$.profile_url') IN (${candidateUrls.map(() => '?').join(', ')}))
        THEN 1 ELSE 0 END AS referenced
      `).bind(
        ...candidateUrls,
        publicId,
        ...candidateUrls,
        publicId,
        publicId,
        publicId,
        publicId,
        ...candidateUrls,
      ).first();
      return Boolean(row?.referenced);
    }
    return store.hairTests.some((item) => item.scalp_photos?.some((photo) => photo.file_name === publicId))
      || store.progressCheckIns.some((item) => item.photos?.some((photo) => photo.public_id === publicId))
      || store.clinicalReports.some((item) => item.public_id === publicId)
      || store.videos.some((item) => item.public_id === publicId)
      || (store.users || []).some((user) => candidateUrls.includes(user.profile_url))
      || store.products.some((product) => {
        const candidates = [
          ...(Array.isArray(product.media) ? product.media : []).flatMap((media) => [
            media?.public_id, media?.publicId, media?.asset_id, media?.name, media?.url,
            media?.originalPublicId, media?.originalUrl,
            ...(Array.isArray(media?.variants) ? media.variants.flatMap((variant) => [variant?.publicId, variant?.url]) : []),
          ]),
          ...(Array.isArray(product.images) ? product.images : []),
        ];
        return candidates.some((value) => value === publicId || candidateUrls.includes(value));
      });
  }
}
