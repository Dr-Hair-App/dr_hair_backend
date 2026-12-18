# Dr. Hair API

Express API for the Dr. Hair Flutter app and admin panel, deployed as a Cloudflare Worker. D1 is the durable database, R2 stores images and private clinical documents, and YouTube streams video content. No existing database or media records are imported into the fresh D1/R2 development environment.

## Local development

Requirements: Node.js 22 or later and npm.

```sh
npm ci
npm run dev
npx wrangler d1 migrations apply dr-hair-testing --env testing --local
```

`npm run dev` and `npm start` run the Worker locally with the `testing` environment and force `--local`. D1, R2, KV, and other bindings use Wrangler's local emulators and persist under `.wrangler/state`; these commands do not read or write remote testing resources or production. The `testing` environment still declares remote resources for deliberate staging acceptance, so keep `--local` in the normal dev scripts. Set `SHIPROCKET_STAGING_MODE=mock` to use the deterministic local simulator; it never calls Shiprocket's live API. The local environment has no production `MEDIA_BUCKET` compatibility binding, Durable Object binding, or rate-limit binding. Use only test accounts and test data. Remote test resources must be provisioned before a separately authorized remote acceptance run.

Shiprocket does not provide a separate API sandbox endpoint in its current API reference. `SHIPROCKET_TEST_MODE=true` is an explicit production-only simulator switch: it overrides live credentials and sends Shiprocket operations to the in-process mock. Keep it off during real fulfillment; simulated shipment IDs and AWBs must not be treated as carrier bookings. The default is `false`.

`npm run build:cloudflare` performs a Wrangler dry-run. `npm run deploy` targets the production Worker and its custom domain `api.drhairindia.com`; do not run it for routine local work.

The production D1 database is `dr-hair-production`. Create catalog, clinic, and admin configuration through the application/admin APIs. Do not seed historical production data. Migration `0004_admin_module_flags.sql` creates the initial admin navigation flags. Configure the first Super Admin ID and display name as Worker variables (`SUPER_ADMIN_ID`, `SUPER_ADMIN_NAME`). Generate its password hash with `npm run admin:setup`, then store it as the Worker secret `SUPER_ADMIN_PASSWORD_HASH` on `dr-hair-backend`. Never put the hash in `wrangler.jsonc` or commit it.

### Payment and delivery environment setup

Cashfree defaults to `CASHFREE_ENV=TEST`. For a separately provisioned production database and Worker, set `CASHFREE_ENV=PRODUCTION` and `CASHFREE_LIVE_PAYMENTS_ENABLED=true` only after merchant activation. Store `CASHFREE_LIVE_APP_ID` and `CASHFREE_LIVE_KEY_SECRET` as Worker secrets. Set HTTPS `WEB_APP_PUBLIC_URL` and `CASHFREE_WEBHOOK_URL` to the corresponding live web origin and `/api/v1/commerce/webhook/payment` endpoint. Keep sandbox and live orders in separate databases. Never switch the gateway mode on a database containing unsettled sandbox payments.

Configure Shiprocket's webhook to POST to `/api/v1/commerce/webhooks/carrier-updates` with an `x-api-key` matching the `SHIPROCKET_WEBHOOK_SECRET` Worker secret. Configure the provider dashboard separately. Missing secrets cause the receiver to reject updates. Keep Shiprocket test mode off only when real fulfillment is intended. Live Cashfree checkout rejects simulated or unconfigured delivery services.

## Persistence and media

D1 is authoritative for users, appointments, assessments, treatments, products, carts, orders, payments, inventory, webhooks, notifications, and admin settings. Migrations are in `migrations/`. High-use fields have SQLite expression indexes; all D1 statements bind request values.

R2 uses the single `dr-hair-media` bucket in production and testing, with two managed roots: `users/{userId}/{environment}/{category}/...` for private patient media and `public/{environment}/{category}/...` for public product and app assets. Production and testing remain isolated beneath each root. Admin and Flutter prepare images as WebP before upload; the Worker verifies image bytes and ownership metadata, converts supported non-WebP inputs up to Cloudflare Images' 20 MiB input limit, and stores WebP only. Existing WebP images up to the 25 MiB per-file limit are accepted. D1 stores asset metadata and ownership. Public catalog images are served through the backend, while clinical photos and reports require an authenticated owner/Admin request and short-lived signed API URLs. The super-admin-only `POST /api/v1/admin/storage/r2-media-layout/migrate` endpoint inventories or migrates classified legacy keys page by page. Unknown keys are retained, and a source is removed only after its destination, references, checksum, and metadata are verified. Video upload/storage is disabled: Admin video entries must use YouTube URLs and play through YouTube streaming. Admin and patient API data is not shared-cached. `PUBLIC_CONFIG_KV` stores optional usage-policy limits; an empty testing namespace uses application defaults.

## Worker secrets

Set secrets only in the intended Worker environment with Wrangler or the Cloudflare dashboard. Keep `JWT_SECRET`, Super Admin credentials, SMS/OTP credentials, `CASHFREE_App_ID`, `CASHFREE_KEY_SECRET`, and `CASHFREE_WEBHOOK_URL` out of source control; use separate sandbox credentials and callback endpoints for testing. New Cashfree checkout sessions use sandbox mode in this migration. Local development uses local bindings and keeps Shiprocket disabled.

## API routes and design

The OpenAPI contract is in [`docs/openapi.yaml`](docs/openapi.yaml). Swagger UI is served at `/api/docs`. Route groups include `/api/v1/auth`, `/api/v1/users`, `/api/v1/hair-tests`, `/api/v1/treatments`, `/api/v1/products`, `/api/v1/commerce`, `/api/v1/appointments`, `/api/v1/media`, `/api/v1/videos`, and `/api/v1/admin`.

Cloudflare bindings and the production-only deployment flow are documented in [`docs/CLOUDFLARE_MIGRATION.md`](docs/CLOUDFLARE_MIGRATION.md). Local code edits do not change live resources until the production deploy command is run.

## Referral gifts

Apply migration `0015_referral_rewards.sql` with the other D1 migrations before enabling the Flutter screens. The testing Worker offers a ₹100 store gift after a referred patient's verified Cashfree sandbox order of at least ₹500 is delivered. Set `REFERRAL_REWARD_INR` and `REFERRAL_MIN_ORDER_INR` to configure new referrals. Each gift retains the amounts set when the referral was applied. Patients apply the gift code in their cart, and checkout verifies ownership and reserves the gift against one order at a time.

The production Worker currently supports only Cashfree sandbox payments. New production referrals stay closed with sandbox payments so test transactions cannot earn real store gifts. Referral gift balances represent store discounts. Migration 0016 adds a separate paid wallet ledger for testing/staging with Cashfree TEST. It supports split Cashfree payments for product orders (at least ₹1 through Cashfree) and full wallet payments for patient-initiated in-clinic bookings. Failed or cancelled product orders release wallet funds when the order is cancelled, and a full processed refund or booking cancellation reverses the wallet debit.
