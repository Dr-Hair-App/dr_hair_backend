import assert from 'node:assert/strict';
import test from 'node:test';
const repositoryModule = await import('../src/modules/media/infrastructure/MediaAssetRepository.js').catch(() => ({}));

class FakeD1 {
  constructor() {
    this.rows = new Map();
    this.statements = [];
  }

  prepare(sql) {
    const statement = { sql, values: [] };
    this.statements.push(statement);
    return {
      bind: (...values) => {
        statement.values = values;
        return {
          run: async () => {
            if (sql.includes('INSERT INTO media_assets')) {
              const [assetId, ownerId, subjectId, uploaderId, uploaderRole, bucketKind, sourceKey, derivativeKey, purpose, visibility, sourceMime, sourceBytes, sourceSha, derivativeMime, derivativeBytes, derivativeSha, status, idempotencyKey] = values;
              this.rows.set(assetId, {
                asset_id: assetId, owner_user_id: ownerId, subject_user_id: subjectId,
                uploaded_by_user_id: uploaderId, uploaded_by_role: uploaderRole,
                bucket_kind: bucketKind, source_key: sourceKey, derivative_key: derivativeKey,
                purpose, visibility, source_mime: sourceMime, source_bytes: sourceBytes,
                source_sha256: sourceSha, derivative_mime: derivativeMime,
                derivative_bytes: derivativeBytes, derivative_sha256: derivativeSha,
                processing_status: status, idempotency_key: idempotencyKey,
              });
            }
            return { success: true };
          },
          first: async () => {
            if (sql.includes('WHERE asset_id = ? AND owner_user_id = ?')) {
              const [assetId, ownerId] = values;
              const row = this.rows.get(assetId);
              return row?.owner_user_id === ownerId ? row : null;
            }
            return null;
          },
        };
      },
    };
  }
}

test('media assets persist source and variant metadata in D1 and enforce owner-scoped lookup', async () => {
  assert.equal(typeof repositoryModule.MediaAssetRepository, 'function', 'the media asset repository must exist');
  const database = new FakeD1();
  const repository = new repositoryModule.MediaAssetRepository({ database });
  const asset = {
    assetId: 'asset-123', ownerUserId: '42', subjectUserId: '42',
    uploadedByUserId: '42', uploadedByRole: 'patient', bucketKind: 'user',
    sourceKey: 'drhair/images/user-42/profile/source.png', derivativeKey: 'drhair/images/user-42/profile/source.lossless.webp',
    purpose: 'profile', visibility: 'private', sourceMime: 'image/png', sourceBytes: 4000,
    sourceSha256: 'a'.repeat(64), derivativeMime: 'image/webp', derivativeBytes: 1000,
    derivativeSha256: 'b'.repeat(64), processingStatus: 'lossless_derivative_ready', idempotencyKey: 'profile-1',
  };

  const saved = await repository.create(asset);
  assert.equal(saved.assetId, 'asset-123');
  assert.equal(saved.sourceKey, asset.sourceKey);
  assert.equal(saved.derivativeKey, asset.derivativeKey);
  assert.equal(saved.sourceSha256, asset.sourceSha256);
  assert.equal(saved.derivativeSha256, asset.derivativeSha256);
  assert.equal(saved.ownerUserId, '42');

  assert.equal((await repository.findOwnedById('asset-123', '42'))?.assetId, 'asset-123');
  assert.equal(await repository.findOwnedById('asset-123', '41'), null);
  const lookup = database.statements.at(-1);
  assert.match(lookup.sql, /asset_id = \? AND owner_user_id = \?/);
  assert.deepEqual(lookup.values, ['asset-123', '41']);
});
