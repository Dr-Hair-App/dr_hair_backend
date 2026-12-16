CREATE TABLE app_release_uploads (
  id TEXT PRIMARY KEY NOT NULL,
  multipart_upload_id TEXT NOT NULL UNIQUE,
  object_key TEXT NOT NULL UNIQUE,
  package_id TEXT NOT NULL CHECK (package_id = 'com.drhair'),
  version_name TEXT NOT NULL,
  version_code INTEGER NOT NULL CHECK (version_code > 0),
  min_supported_build INTEGER NOT NULL CHECK (min_supported_build >= 0 AND min_supported_build <= version_code),
  min_sdk INTEGER NOT NULL CHECK (min_sdk > 0),
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  signer_sha256 TEXT NOT NULL CHECK (length(signer_sha256) = 64),
  release_notes TEXT NOT NULL DEFAULT '',
  actor TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'completed', 'failed', 'aborted')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE app_release_upload_parts (
  upload_id TEXT NOT NULL REFERENCES app_release_uploads(id) ON DELETE CASCADE,
  part_number INTEGER NOT NULL CHECK (part_number > 0),
  etag TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  PRIMARY KEY (upload_id, part_number)
);

CREATE INDEX app_release_uploads_created_at ON app_release_uploads(created_at DESC);
