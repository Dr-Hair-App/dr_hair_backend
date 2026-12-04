# R2 Two-Root Storage Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move Dr. Hair media to a private `users/` root and public `public/` root, safely migrate existing managed files, and make Admin and Flutter use shared client-side WebP upload services without changing their existing save flows.

**Architecture:** One existing R2 bucket remains. Backend key builders place environment below the two roots and enforce privacy by owner and media purpose; a resumable migration copies, verifies, rewrites references, and deletes only verified known sources. Admin and Flutter prepare WebP locally through shared bounded-parallel helpers while the backend remains authoritative for validation, authorization, and persistence.

**Tech Stack:** Cloudflare Workers/R2/D1, JavaScript, TypeScript/Next, Flutter/Dart, Node test runner, Flutter test runner.

**Spec:** `backend/docs/R2_MEDIA_LAYOUT.md`

## Global Constraints

- Keep the single bucket name `dr-hair-media`.
- Keep exactly two new top-level prefixes: `users/` and `public/`.
- Keep `production` and `testing` separated beneath each root.
- Treat every patient-owned object, including profile photos, as private.
- Never delete an unknown or unverified R2 source object.
- Preserve current upload, AI verification, record-save, and cancellation behavior.
- Convert images to WebP before Admin/Flutter upload and verify image signatures server-side.
- Bound parallel client conversion to a small configurable worker pool and preserve input order.

## Review Focus

- Legacy unindexed profile keys: classify only when owner/purpose metadata and key agree; preserve otherwise.
- Production/testing overlap in the shared bucket: destination must follow the Worker environment, not request-supplied data.
- D1 reference update failure: keep both copies and make the next migration run safely resume.
- HEIC/HEIF and malformed signatures: reject or convert locally without uploading original bytes.
- One failed file in a parallel batch: retain successful local results and surface the failed item without corrupting sibling upload/save state.

---

### Task 1: Canonical backend key builders

**Files:**
- Create: `backend/src/shared/storage/media-keys.js`
- Modify: `backend/src/shared/storage/runtime.js`
- Test: `backend/test/media-keys.test.js`

**Interfaces:**
- `userMediaKey({ userId, environment, category, assetId, extension }) -> string`
- `publicMediaKey({ environment, category, assetId, extension }) -> string`
- `classifyLegacyMediaKey(key, metadata) -> { root, userId, environment, category, destinationKey } | null`

- [ ] Write tests for valid keys, unsafe IDs/categories/extensions, environment separation, legacy image/report mapping, and unknown legacy keys.
- [ ] Run `node --test test/media-keys.test.js`; verify failures are caused by missing key helpers.
- [ ] Implement the helpers and adapt runtime environment resolution to return only `production` or `testing` for persisted remote keys.
- [ ] Re-run the focused key tests.

### Task 2: Backend storage and privacy enforcement

**Files:**
- Modify: `backend/src/modules/media/infrastructure/R2MediaStorage.js`
- Modify: `backend/src/modules/media/infrastructure/R2ImageStorage.js`
- Modify: `backend/src/modules/admin/infrastructure/ClinicalReportStorage.js`
- Modify: `backend/src/modules/admin/infrastructure/R2ClinicalReportUploadStorage.js`
- Modify: `backend/src/modules/products/domain/productMedia.js`
- Modify: `backend/src/modules/products/application/product-media-input.js`
- Modify: affected media routes/controllers and profile response flow as needed
- Test: existing R2/media/profile/product tests plus focused privacy tests

**Interfaces:**
- New uploads use canonical keys from Task 1.
- Patient-owned uploads have private metadata and owner checks; Admin public-content uploads have public metadata.
- Existing public asset URLs continue resolving through the API.

- [ ] Add failing tests for user-private profile/general assets, public product/content paths, owner/admin access, and legacy read compatibility.
- [ ] Run focused tests and confirm they fail for the expected path/authorization behavior.
- [ ] Update writers, key allowlists, deletion checks, object lookup, metadata, and authenticated delivery while preserving existing API response shapes.
- [ ] Re-run focused media/profile/product tests and inspect D1 and R2 bindings type checks.

### Task 3: Resumable R2 migration

**Files:**
- Create: `backend/src/modules/media/infrastructure/R2MediaMigration.js`
- Create: `backend/scripts/migrate-r2-media-layout.mjs` or a narrowly guarded Worker maintenance entry point if local bindings cannot enumerate remote objects
- Modify: `backend/src/modules/media/infrastructure/MediaAssetRepository.js`
- Modify: media-reference persistence for affected JSON payloads
- Test: `backend/test/r2-media-migration.test.js`

**Interfaces:**
- Inventory/dry-run is read-only and environment-scoped.
- Copy mode is idempotent and updates D1 references only after the target checksum matches.
- Delete mode accepts only source keys recorded as fully copied, referenced, and verified.

- [ ] Test resumability, cursor paging, checksum mismatch, D1 failure, duplicate invocation, unknown objects, and no deletion before verification.
- [ ] Run the focused migration tests and verify the unsafe cases fail closed.
- [ ] Implement paginated listing, metadata/key classification, streaming copy where supported, checksums, reference rewrites, and explicit verified-source deletion.
- [ ] Run migration against local fixtures, then obtain per-environment dry-run counts before touching remote R2.
- [ ] Copy and verify testing objects first, validate app/Admin reads, then migrate production; retain a complete report of skipped keys and never delete skipped objects.

### Task 4: Shared Admin and Flutter WebP upload services

**Files:**
- Modify: `admin/src/features/shared/lib/smart-image-upload.ts` and every image upload caller
- Test: `admin/test/smart_image_upload.test.mjs`
- Modify: `flutter_app/lib/core/media/data/smart_image_upload_service.dart` and every image upload caller
- Test: `flutter_app/test/core/media/smart_image_upload_service_test.dart` and affected feature tests

**Interfaces:**
- Admin: `prepareSmartImage`, `prepareSmartImages`, and `prepareMediaUploadFile` are the shared entry points.
- Flutter: `SmartImageUploadService.prepare` and `prepareMany` are the shared entry points.
- Both preserve established multipart field names, request counts, record save semantics, and per-image assessment AI checks.

- [ ] Add failing caller tests for WebP-only multipart payloads, bounded parallel preparation/order, failure isolation, and unchanged save/API behavior.
- [ ] Run affected focused tests to verify they fail first.
- [ ] Integrate the shared helper across all actual image upload entry points, preserving binary documents and backend checks.
- [ ] Run Admin focused tests/build/lint and Flutter focused tests/analyze.

### Task 5: Contract, documentation, and final verification

**Files:**
- Modify: `backend/docs/openapi.yaml`
- Modify: `backend/README.md`
- Modify: `admin/README.md` and `flutter_app/README.md` as needed
- Regenerate: `backend/worker-configuration.d.ts` with Wrangler

- [ ] Update the API contract and operator docs for the new layout, privacy, WebP behavior, and migration phases.
- [ ] Run backend focused and full tests, `npm run typecheck`, and `npm run build:cloudflare`.
- [ ] Run Admin and Flutter verification commands.
- [ ] Review diffs for unrelated changes, ensure migration reports show no unclassified destructive action, then deploy only after testing verification.
