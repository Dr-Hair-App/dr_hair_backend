import { randomUUID } from 'node:crypto';
import { getDatabaseBinding } from '../../../shared/database/runtime.js';
import { store } from '../../../shared/database/store.js';
import { config } from '../../../config/env.js';

const columns = `
  asset_id, owner_user_id, subject_user_id, uploaded_by_user_id, uploaded_by_role,
  bucket_kind, source_key, derivative_key, purpose, visibility, source_mime,
  source_bytes, source_sha256, derivative_mime, derivative_bytes,
  derivative_sha256, processing_status, idempotency_key, created_at, updated_at, deleted_at
`;

const mapRow = (row) => row ? ({
  assetId: row.asset_id,
  ownerUserId: row.owner_user_id,
  subjectUserId: row.subject_user_id,
  uploadedByUserId: row.uploaded_by_user_id,
  uploadedByRole: row.uploaded_by_role,
  bucketKind: row.bucket_kind,
  sourceKey: row.source_key,
  derivativeKey: row.derivative_key,
  purpose: row.purpose,
  visibility: row.visibility,
  sourceMime: row.source_mime,
  sourceBytes: Number(row.source_bytes || 0),
  sourceSha256: row.source_sha256,
  derivativeMime: row.derivative_mime,
  derivativeBytes: row.derivative_bytes == null ? null : Number(row.derivative_bytes),
  derivativeSha256: row.derivative_sha256,
  processingStatus: row.processing_status,
  idempotencyKey: row.idempotency_key,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  deletedAt: row.deleted_at,
}) : null;

const required = ['assetId', 'bucketKind', 'sourceKey', 'purpose', 'visibility', 'sourceMime', 'sourceBytes', 'sourceSha256', 'processingStatus'];

export class MediaAssetRepository {
  constructor({ database = null } = {}) {
    this.database = database;
  }

  _database() {
    const database = this.database || getDatabaseBinding();
    return database && typeof database.prepare === 'function' ? database : null;
  }

  _memoryOnlyAllowed() {
    const deploymentEnv = String(process.env.DRHAIR_DEPLOYMENT_ENV || '').trim().toLowerCase();
    return config.env === 'test'
      || (config.env === 'development' && (!deploymentEnv || deploymentEnv === 'development'));
  }

  async create(asset = {}) {
    const normalized = { ...asset, assetId: asset.assetId || randomUUID() };
    for (const field of required) {
      if (normalized[field] == null || normalized[field] === '') throw new TypeError(`Media asset ${field} is required.`);
    }
    if (!['admin', 'user'].includes(normalized.bucketKind)) throw new TypeError('Media asset bucketKind must be admin or user.');
    if (!['public', 'private'].includes(normalized.visibility)) throw new TypeError('Media asset visibility must be public or private.');
    if (!Number.isSafeInteger(Number(normalized.sourceBytes)) || Number(normalized.sourceBytes) <= 0) throw new TypeError('Media asset sourceBytes must be a positive integer.');
    if (!/^[a-f\d]{64}$/i.test(normalized.sourceSha256)) throw new TypeError('Media asset sourceSha256 must be a SHA-256 hex digest.');
    const now = new Date().toISOString();
    const database = this._database();
    if (!database) {
      if (!this._memoryOnlyAllowed()) throw new Error('D1 is required to persist media asset metadata.');
      store.mediaAssets ||= [];
      if (normalized.idempotencyKey) {
        const existing = store.mediaAssets.find((row) => row.uploaded_by_user_id === String(normalized.uploadedByUserId || '') && row.idempotency_key === normalized.idempotencyKey);
        if (existing) {
          if (existing.source_sha256 !== normalized.sourceSha256) throw new Error('Idempotency key was already used for different media.');
          return mapRow(existing);
        }
      }
      const row = {
        asset_id: normalized.assetId,
        owner_user_id: normalized.ownerUserId == null ? null : String(normalized.ownerUserId),
        subject_user_id: normalized.subjectUserId == null ? null : String(normalized.subjectUserId),
        uploaded_by_user_id: normalized.uploadedByUserId == null ? null : String(normalized.uploadedByUserId),
        uploaded_by_role: normalized.uploadedByRole || null,
        bucket_kind: normalized.bucketKind,
        source_key: normalized.sourceKey,
        derivative_key: normalized.derivativeKey || null,
        purpose: normalized.purpose,
        visibility: normalized.visibility,
        source_mime: normalized.sourceMime,
        source_bytes: Number(normalized.sourceBytes),
        source_sha256: normalized.sourceSha256.toLowerCase(),
        derivative_mime: normalized.derivativeMime || null,
        derivative_bytes: normalized.derivativeBytes == null ? null : Number(normalized.derivativeBytes),
        derivative_sha256: normalized.derivativeSha256 || null,
        processing_status: normalized.processingStatus,
        idempotency_key: normalized.idempotencyKey || null,
        created_at: now,
        updated_at: now,
        deleted_at: null,
      };
      store.mediaAssets.push(row);
      return mapRow(row);
    }
    await database.prepare(`
      INSERT INTO media_assets (
        asset_id, owner_user_id, subject_user_id, uploaded_by_user_id, uploaded_by_role,
        bucket_kind, source_key, derivative_key, purpose, visibility, source_mime,
        source_bytes, source_sha256, derivative_mime, derivative_bytes,
        derivative_sha256, processing_status, idempotency_key, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      normalized.assetId,
      normalized.ownerUserId == null ? null : String(normalized.ownerUserId),
      normalized.subjectUserId == null ? null : String(normalized.subjectUserId),
      normalized.uploadedByUserId == null ? null : String(normalized.uploadedByUserId),
      normalized.uploadedByRole || null,
      normalized.bucketKind,
      normalized.sourceKey,
      normalized.derivativeKey || null,
      normalized.purpose,
      normalized.visibility,
      normalized.sourceMime,
      Number(normalized.sourceBytes),
      normalized.sourceSha256.toLowerCase(),
      normalized.derivativeMime || null,
      normalized.derivativeBytes == null ? null : Number(normalized.derivativeBytes),
      normalized.derivativeSha256 || null,
      normalized.processingStatus,
      normalized.idempotencyKey || null,
      now,
      now,
    ).run();
    return { ...normalized, createdAt: now, updatedAt: now, deletedAt: null };
  }

  async findOwnedById(assetId, ownerUserId) {
    if (!assetId || !ownerUserId) return null;
    const database = this._database();
    if (!database) {
      if (!this._memoryOnlyAllowed()) throw new Error('D1 is required to read media asset metadata.');
      const row = (store.mediaAssets || []).find((entry) => entry.asset_id === String(assetId)
        && entry.owner_user_id === String(ownerUserId) && !entry.deleted_at);
      return mapRow(row);
    }
    const row = await database.prepare(`
      SELECT ${columns} FROM media_assets
      WHERE asset_id = ? AND owner_user_id = ? AND deleted_at IS NULL
      LIMIT 1
    `).bind(String(assetId), String(ownerUserId)).first();
    return mapRow(row);
  }

  async findById(assetId) {
    if (!assetId) return null;
    const database = this._database();
    if (!database) {
      if (!this._memoryOnlyAllowed()) throw new Error('D1 is required to read media asset metadata.');
      const row = (store.mediaAssets || []).find((entry) => entry.asset_id === String(assetId) && !entry.deleted_at);
      return mapRow(row);
    }
    const row = await database.prepare(`
      SELECT ${columns} FROM media_assets
      WHERE asset_id = ? AND deleted_at IS NULL
      LIMIT 1
    `).bind(String(assetId)).first();
    return mapRow(row);
  }

  async findByObjectKey(objectKey) {
    if (!objectKey) return null;
    const database = this._database();
    if (!database) {
      if (!this._memoryOnlyAllowed()) throw new Error('D1 is required to read media asset metadata.');
      const row = (store.mediaAssets || []).find((entry) =>
        (entry.source_key === String(objectKey) || entry.derivative_key === String(objectKey)) && !entry.deleted_at);
      return mapRow(row);
    }
    const row = await database.prepare(`
      SELECT ${columns} FROM media_assets
      WHERE (source_key = ? OR derivative_key = ?) AND deleted_at IS NULL
      LIMIT 1
    `).bind(String(objectKey), String(objectKey)).first();
    return mapRow(row);
  }

  async markDeleted(assetId, deletedAt = new Date().toISOString()) {
    if (!assetId) return false;
    const database = this._database();
    if (!database) {
      if (!this._memoryOnlyAllowed()) throw new Error('D1 is required to update media asset metadata.');
      const row = (store.mediaAssets || []).find((entry) => entry.asset_id === String(assetId) && !entry.deleted_at);
      if (!row) return false;
      row.deleted_at = deletedAt;
      row.updated_at = deletedAt;
      return true;
    }
    const result = await database.prepare(`
      UPDATE media_assets SET deleted_at = ?, updated_at = ?
      WHERE asset_id = ? AND deleted_at IS NULL
    `).bind(deletedAt, deletedAt, String(assetId)).run();
    return Number(result?.meta?.changes ?? result?.changes ?? 0) > 0;
  }
}

export { mapRow as mapMediaAssetRow };
