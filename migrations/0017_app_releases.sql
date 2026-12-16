CREATE TABLE app_releases (
  id TEXT PRIMARY KEY NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('direct', 'play')),
  package_id TEXT NOT NULL,
  version_name TEXT NOT NULL,
  version_code INTEGER NOT NULL CHECK (version_code > 0),
  min_supported_build INTEGER NOT NULL CHECK (min_supported_build >= 0 AND min_supported_build <= version_code),
  min_sdk INTEGER NOT NULL CHECK (min_sdk > 0),
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  signer_sha256 TEXT NOT NULL CHECK (length(signer_sha256) = 64),
  object_key TEXT NOT NULL UNIQUE,
  release_notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'verifying', 'verified', 'scheduled', 'published', 'suspended')),
  published_at TEXT,
  action_actor TEXT,
  action_reason TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (channel, version_code)
);
CREATE UNIQUE INDEX app_releases_one_published_per_channel ON app_releases(channel) WHERE status = 'published';
CREATE TABLE app_release_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  release_id TEXT NOT NULL REFERENCES app_releases(id),
  previous_status TEXT NOT NULL,
  new_status TEXT NOT NULL,
  actor TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER app_releases_audit_status AFTER UPDATE OF status ON app_releases
WHEN OLD.status <> NEW.status
BEGIN
  INSERT INTO app_release_audit(release_id, previous_status, new_status, actor, reason)
  VALUES (NEW.id, OLD.status, NEW.status, coalesce(NEW.action_actor, 'system'), coalesce(NEW.action_reason, ''));
END;
