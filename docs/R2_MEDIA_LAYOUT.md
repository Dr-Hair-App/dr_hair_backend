# R2 media layout

## Goals

- Keep one Cloudflare R2 bucket, `dr-hair-media`.
- Use exactly two top-level prefixes: `users/` for private, user-owned data and `public/` for intentionally public assets.
- Keep production and testing objects isolated below the appropriate root.
- Convert image files to WebP before upload in the Admin browser and Flutter app; keep backend validation and format enforcement as a safety boundary.
- Copy existing managed objects, move their metadata and references, verify the copies, and only then delete verified source keys.

## Object keys

User-owned data is private and grouped by user ID:

```text
users/{userId}/{environment}/{category}/{assetId}.{extension}
```

Public catalog and app assets are intentionally public:

```text
public/{environment}/{category}/{assetId}.webp
```

`environment` is `production` or `testing`. User categories include `profiles`, `assessments`, `progress`, `general`, and `reports`. Public categories include `products`, `content`, and `general`. Non-image clinical documents keep their verified source format under `users/{userId}/.../reports/`.

The public/private decision is enforced by D1 media metadata and API authorization as well as the key prefix. A key name alone does not grant access. Patient media, including profile photos, must be private. Admin-uploaded catalog/content images are public.

## Migration safety

Migration is environment-scoped and idempotent. Inventory and dry-run are read-only. For each classified managed object, copy to its destination, compare size and SHA-256, update `media_assets` and every stored JSON/API reference, verify destination reads, then delete the source. Unknown or unreferenced objects are reported and retained until classified; a failed copy, checksum, reference update, or read verification prevents source deletion. The migration must be resumable after interruption.

## Client image preparation

The shared Admin and Flutter image services validate the input, convert it to WebP before network upload, and can prepare batches with bounded parallelism while preserving result order and each screen's existing save flow. Existing WebP files pass through after signature validation. The backend re-validates bytes and stores only WebP images; clinical ownership and AI checks stay in their existing backend flows.
