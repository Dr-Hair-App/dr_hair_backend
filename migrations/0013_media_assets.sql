CREATE TABLE IF NOT EXISTS media_assets (
  asset_id TEXT PRIMARY KEY NOT NULL,
  owner_user_id TEXT,
  subject_user_id TEXT,
  uploaded_by_user_id TEXT,
  uploaded_by_role TEXT,
  bucket_kind TEXT NOT NULL CHECK (bucket_kind IN ('admin', 'user')),
  source_key TEXT NOT NULL UNIQUE,
  derivative_key TEXT UNIQUE,
  purpose TEXT NOT NULL,
  visibility TEXT NOT NULL CHECK (visibility IN ('public', 'private')),
  source_mime TEXT NOT NULL,
  source_bytes INTEGER NOT NULL CHECK (source_bytes > 0),
  source_sha256 TEXT NOT NULL CHECK (length(source_sha256) = 64),
  derivative_mime TEXT,
  derivative_bytes INTEGER CHECK (derivative_bytes IS NULL OR derivative_bytes > 0),
  derivative_sha256 TEXT CHECK (derivative_sha256 IS NULL OR length(derivative_sha256) = 64),
  processing_status TEXT NOT NULL,
  idempotency_key TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_media_assets_owner_purpose_created
  ON media_assets(owner_user_id, purpose, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_media_assets_subject_purpose_created
  ON media_assets(subject_user_id, purpose, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_media_assets_uploader_created
  ON media_assets(uploaded_by_user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_media_assets_idempotency
  ON media_assets(uploaded_by_user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_media_assets_active_status
  ON media_assets(processing_status, created_at)
  WHERE deleted_at IS NULL;
