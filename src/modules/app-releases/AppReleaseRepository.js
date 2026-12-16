import { getDatabaseBinding } from '../../shared/database/runtime.js';
import { ServiceUnavailableError } from '../../shared/errors/index.js';

export async function publishedRelease(channel) {
  const database = getDatabaseBinding();
  if (!database) throw new ServiceUnavailableError('App downloads are temporarily unavailable.');
  return database.prepare(`SELECT id, channel, package_id, version_name, version_code,
    min_supported_build, min_sdk, size_bytes, sha256, signer_sha256, release_notes, published_at, object_key
    FROM app_releases WHERE channel = ? AND status = 'published'
      AND published_at IS NOT NULL AND julianday(published_at) <= julianday('now') LIMIT 1`)
    .bind(channel).first();
}

export function releaseMetadata(release) {
  return {
    id: release.id,
    packageId: release.package_id,
    versionName: release.version_name,
    versionCode: release.version_code,
    minSupportedBuild: release.min_supported_build,
    minSdk: release.min_sdk,
    sizeBytes: release.size_bytes,
    sha256: release.sha256,
    signerSha256: release.signer_sha256,
    releaseNotes: release.release_notes,
    publishedAt: release.published_at,
    downloadPath: `/api/v1/app/downloads/android/${encodeURIComponent(release.id)}/apk`,
  };
}

export function evaluateUpdate(release, build, sdk) {
  if (!release) return { status: 'none', release: null };
  const metadata = releaseMetadata(release);
  if (build >= release.version_code) return { status: 'none', release: null };
  if (sdk < release.min_sdk) return { status: 'unsupported', release: metadata };
  return { status: build < release.min_supported_build ? 'required' : 'optional', release: metadata };
}
