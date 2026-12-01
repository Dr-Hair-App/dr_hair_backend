# Dr. Hair production improvement audit

Date: 2026-12-01

Scope: `flutter_app/` route/API review plus a limited handset observation, and `backend/` source, database/index, and cache review. This audit pass changed no `flutter_app/` or `admin_panal/` source.

## Execution limits

- The requested Android device (`45GAWWAAK7CEGQL7`) is connected. Installed `com.drhair` v1.1.0 is **not debuggable** (`run-as` reports “package not debuggable”). The APK contains `assets/env.testing` with a localhost URL, but the compiled `APP_ENV` could not be verified. A sanitized local proxy received no app requests during a later Profile revisit; earlier screen visits happened before the proxy was enabled. The runtime API target remains unconfirmed.
- With mobile data temporarily disabled, the app stayed on the black logo/splash view for more than 26 seconds. PSS was ~125.1 MiB and ~123.3 MiB on snapshots about 20 seconds apart. After restoring mobile data, Home, Reviews, Videos, and Profile UI were opened read-only. PSS snapshots were ~221.4 MiB on Home, ~595.5 MiB on Videos, and ~242.9 MiB on Profile. No Flutter fatal-exception/OOM line appeared in the inspected log window. These are point observations, not a leak/crash assessment or comparable performance benchmark.
- No user-triggered OTP, sign-in, booking, payment, assessment submission, or other business mutation was issued. Because the runtime API target was unconfirmed during the online screen pass, automatic startup/network requests cannot be ruled out; the app was force-stopped when the local proxy showed no traffic. No deployment occurred. Complete safe coverage requires a verified test-targeted debug build.
- `backend_performance_plan.md` was not present under `/Users/sunil`; `backend/docs/API_ROADMAP.md` referenced by backend guidance is also absent. Current README, OpenAPI, code, tests, migrations, and worktree state were used instead.
- Backend tests and a dry-run build were run locally. No D1-bound local or remote API benchmark was available in this run; the before/after timing below is an in-process benchmark over deterministic in-memory test data and must not be treated as production latency.

## Flutter route and feature coverage map

Only Splash, Home, Reviews, Videos, and Profile were opened. The package is non-debug and runtime endpoint selection is unconfirmed. API paths below are static source mappings; no screen-level request/response trace is claimed (the later proxy-instrumented Profile revisit recorded none).

| Reachable route/screen or flow | Static feature/API coverage | Exercise status and observations |
|---|---|---|
| Splash and sign-in | Session restore, configuration, login/OTP verification | Offline splash remained on the logo view for >26 seconds; later Home opened. Sign-in and auth controls were not reached; no OTP was sent. |
| Complete profile and profile update | Profile fetch and update; patient identity/session | Not exercised. |
| Main shell: Home | App config, home summary, home content, videos, products, reviews; assessment/report prefetch | Opened; content appeared, but request source/payload freshness were not verified. Candidate redundant request: `HomeSummaryCubit` can conditionally fetch clinical record and also prefetch it; single-flight/cache may coalesce it. |
| Main shell: Reviews | Public review list | Opened; empty state and category filters rendered. Backend response was not traced. |
| Main shell: Videos | Public video and category feeds | Opened; video feed/player rendered. PSS snapshot rose to ~595.5 MiB (one sample); no leak conclusion. Backend response was not traced. |
| Main shell: Profile | Profile summary, settings navigation, sign-out | Opened read-only. Personal profile content was not copied into this report; API freshness/auth target were not verified. |
| Hair assessment | Draft read/write, scalp-image detection, multipart submission, AI status/retry, result | Not exercised. Upload, AI latency, error/retry, and duplicate submission behavior remain unverified on device. |
| Assessment result/report | Assessment detail/history and report download | Not exercised. |
| Treatment details / clinical record | Assessments, care plans, shared reports, appointments; report download | Not exercised. |
| Settings, about, policies | App settings and policy/content reads | Not exercised. |
| Routine, diet plan, reminders | Care events, routine steps, diet plan/suggestions, reminders | Not exercised. |
| Progress tracking | Progress check-in list/create/delete, private photo upload | Not exercised. |
| Clinic appointments | Availability, billing config, patient appointments, booking/payment/cancel | Not exercised. No booking or payment action was sent. |
| Products and product details | Product/catalog/category reads and recommendations | Not exercised. |
| Cart, checkout, orders, tracking | Cart, addresses, order/checkout/payment and shipment tracking | Not exercised. No order or payment action was sent. |
| Notifications | List/read state and device token handling | Not exercised. |
| No-internet state | Connectivity/error recovery path | Not exercised. |

Static cache inventory from Flutter feature code: content uses a 20-minute memory/persistent TTL and single-flight; app config uses a five-minute persisted stale-first cache; products use category/catalog/detail caches (15/5 minutes); reviews use five minutes; clinical API uses token-hash-keyed in-memory TTL/single-flight; care/order sync uses roughly three-minute/30-second TTLs. These can reduce repeat calls, but freshness, invalidation, and logout/account-switch behavior were not dynamically checked in this audit.

## Structured issue list

| ID | Area | Finding and evidence | Severity / confidence | Recommendation / status |
|---|---|---|---|---|
| F-01 | Home API calls | Home can conditionally fetch the clinical record for shared-report state and also invoke a general prefetch. Client single-flight/cache may coalesce the calls. | Medium / suspected, static only | Capture an authenticated device trace across cold load, tab revisit, and pull-to-refresh; remove only a demonstrated duplicate. |
| F-02 | Device coverage and endpoint certainty | Installed package is non-debug; it contains a localhost testing asset, but compiled `APP_ENV` is unknown. Home/Reviews/Videos/Profile UI opened, but auth, payload source, API correctness, and screen-level network calls were not verified; the later proxy-instrumented Profile revisit produced no API trace. | High / confirmed limitation | Use a verified test-targeted debug build, `adb reverse`, and synthetic local account/data; capture sanitized request IDs/timings and per-screen state. |
| F-03 | Startup/offline and media memory | Offline splash remained visible >26s. PSS samples: ~125.1 MiB offline splash, ~221.4 MiB Home, ~595.5 MiB Videos, then ~242.9 MiB Profile. No fatal log was found; the drop after leaving Videos suggests a transient player/render cost but does not rule out leaks. | Medium / observed once per state | Reproduce with repeatable sampling in a verified test build; profile player/controller teardown, decoded image/video buffers, and startup timeout paths. |
| F-04 | Local patient data | `Hive.openBox<dynamic>` opens a persistent box without a cipher; source stores patient home summaries, assessment answers/drafts, care/check-in data, and appointment summaries there. Session tokens use separate secure storage. | High / confirmed by source | Encrypt health-associated local data with a key held in secure storage, or minimize persisted data and define deletion/retention on sign-out and account switch. |
| F-05 | Cart synchronization | `CartCubit._syncFromBackend` only replaces local state when the remote cart has items. An authoritative empty cart can leave stale local items visible. | Medium / confirmed by source | Treat a successful empty response as authoritative; add account-switch/sign-out regression coverage. |
| F-06 | Home clinical summary cache | Patient-scoped Hive summary is emitted as loaded without a saved timestamp/expiry and can remain visible when refresh fails. | Medium / confirmed by source | Store freshness metadata, cap stale display, and visibly mark offline/stale clinical information. |
| F-07 | Client cache memory growth | Static product/category/catalog/detail cache maps expire entries on access but do not consistently prune expired keys or cap high-cardinality search/detail keys; similar maps exist in content/video/review code. | Low / static risk | Add bounded LRU/periodic pruning and instrument cache size; confirm with long-running search/navigation memory profiling. |
| F-08 | Home clinical read candidate | Home summary can request clinical record through a report-state fallback and a separate prefetch. Client single-flight/TTL reuse means duplicate wire requests are not proven. | Low / suspected only | Keep as a trace check; use a cold-start device request trace before changing call behavior. |
| F-09 | Dynamic route arguments | Some router branches use nullable casts from dynamic `state.extra`; unexpected non-null argument types can throw at runtime. No device crash was observed. | Low / static risk | Validate route extras at the boundary and provide a safe fallback for malformed deep links/navigation calls. |
| B-01 | `/api/v1/categories` | `ListCategoriesUseCase.execute({type})` previously read product, video, service, and concern data before checking the requested type. Video data was also selected twice when building video categories. | High / confirmed by code | Fixed: typed requests now read only their requested dataset; the video-category path shares one published-video read; full-list independent lookups run concurrently. Response shape preserved. |
| B-02 | Product catalog | Product listing performs a page query and exact `COUNT(*)` for every request. Search uses leading-wildcard text and JSON-array predicates, which ordinary B-tree indexes cannot accelerate; exact count repeats that match work. | Medium / confirmed by code | Benchmark representative catalog sizes. If consumers do not require exact totals, use `limit + 1`; consider an indexed search design only if search is a measured bottleneck. Existing category/root-cause indexes already cover common filters. |
| B-03 | Appointment availability cache | Public availability previously had an in-isolate map and shared edge caching, which could serve stale booked slots. | High / confirmed by code | Fixed: removed availability from public edge-cache paths and from the app cache middleware; responses now send `no-cache, no-store` headers. |
| B-04 | Legacy phone lookup | A miss on normalized phone lookup may scan legacy users missing normalized phone and filter/backfill in application code. This path can grow with user count. | Medium / confirmed by code | Measure how many legacy rows remain; run a safe backfill/migration before removing fallback. Do not cache login or patient lookup results. |
| C-01 | Public cache policy | Public products, categories, videos, reviews, content, services, and app config have cache headers and Cloudflare edge-cache path support. Those responses are suitable for bounded shared caching, subject to mutation/version invalidation. | Positive control | Keep TTLs bounded and verify cache invalidation/version bumps for admin mutations. |
| C-02 | Patient/private cache policy | Clinical records use private revalidation/ETag, while care, appointments, orders, cart, reports, and profile are user-specific. Shared edge caching is not appropriate. | Positive control | Preserve user scoping; use private/no-store where revalidation does not provide a value; do not cache patient responses across identities. |
| C-03 | Existing client caches | Flutter's TTL and single-flight caches are plausible for repeat-read reduction, but on-device invalidation and stale-data behavior remain unverified. | Medium / static only | Exercise cold/warm load, mutations, sign-out, and account switch while counting requests and checking patient isolation. |
| B-06 | Cache certainty | App middleware primarily sets cache headers; the current audit did not verify a real Cloudflare edge hit or D1 query avoidance. | Medium / not measured | Verify with request cache-status headers/Cloudflare traces in a separately authorized test environment. |
| B-07 | Database/index evidence | Migrations already include read indexes for appointments, categories, videos, content, notifications, hair tests, treatments, reviews, and product filters. No broad index was added without `EXPLAIN QUERY PLAN` evidence. | Low / confirmed by migration review | Capture local D1 query plans and timings with representative non-sensitive fixtures before adding more indexes. |
| B-08 | Email login lookup | The unique email index is partial (`email IS NOT NULL`); the login lookup combines email and normalized phone in an OR predicate, and SQLite can choose a table scan when it cannot prove the partial predicate. | High / confirmed by query plan | Fixed: added a full email expression index in migration `0010`; SQLite now reports `SEARCH users USING INDEX idx_users_email_lookup`. |
| B-09 | Product lookup and checkout | Product lookup accepted ID or SKU but the SKU predicate had no index; checkout resolved each cart item separately. | High / confirmed by code and query plan | Fixed: added the SKU index and `findByIds`; checkout preloads distinct product keys in one query. The SKU plan uses `idx_products_sku_lookup`. |
| B-10 | High volume filtered lists | Reviews, videos, content, orders, and support list paths had single-column indexes or no matching compound index for their common filter/order combinations. | Medium / confirmed by migration review | Fixed: migration `0010` adds targeted composite indexes. SQLite plans use the video/content/support composites; review may use the existing compatible review status/date index. |
| B-11 | Coupon list cost and data exposure | Public coupon listing invoked a full orders aggregation and returned global sales totals. The generic D1 aggregation path loads all orders into Worker memory. | High / confirmed by code | Fixed: public responses skip analytics and return zero/unavailable totals; admin D1 analytics now filters and groups coupon orders in SQL using the partial coupon index. |
| B-12 | Catalog cache invalidation | Public catalog/content caching needs bounded reuse, but coupon, review, feature flag, app release policy, and content mutations could leave cache entries stale. | Medium / confirmed by mutation paths | Fixed: affected mutations bump catalog version; category responses use a bounded 10-second isolate cache and clear it on local mutations. |
| B-13 | Auth/profile reads | Authenticated requests checked sessions and reloaded the same patient profile repeatedly; downstream controllers repeated the profile lookup. Session revocation must remain immediate. | High / confirmed by code | Fixed: added a bounded 5-second profile micro-cache, retain per-request session checks, attach `req._loadedUser`, and reuse it downstream. Admin profile/status/delete changes invalidate the cache. |
| B-14 | Rate limit D1 round trips | Counter increment used multiple sequential D1 operations, increasing request latency and allowing read/update races. | High / confirmed by code | Fixed: one atomic D1 upsert with `RETURNING`; existing user/default quota KV reads already run in parallel and have a short bounded cache. |
| B-15 | App config feature flags | `getAppConfig` evaluated flags one at a time after already loading the flag records. | Medium / confirmed by code | Fixed: evaluate the listed flags in memory via `evaluateMany`, avoiding per-flag database reads. |
| B-16 | Notifications recipient query | Notification list used a `$or` for a patient ID and broadcast (`NULL`) rows. | Medium / confirmed by code | Fixed: D1 performs separate indexed patient and broadcast queries, merges and paginates their bounded result sets. The exact total/unread counters remain separate count queries. |
| B-17 | Clinical record/home summary size | Clinical history arrays and home summary appointment history could grow without a fixed cap. | Medium / confirmed by code | Fixed: clinical record returns at most 100 per history family with `has_more`; home summary fetches only latest items and obtains report/appointment counts separately. |
| B-18 | R2 metadata reads | Metadata-only existence checks can avoid fetching object bodies. | Low / confirmed by source | Already addressed: R2 image/media metadata paths use `bucket.head`; body reads remain for operations that need file bytes. |
| B-19 | Appointment payment-order lookup | `findByPaymentOrderId()` filters `clinic_appointments.payment_order_id`, which had no matching expression index. | High / confirmed by schema/query | Fixed: `0012_appointment_payment_order_index.sql` adds a non-unique expression index to preserve legacy duplicates/empty IDs. On 100,000 synthetic SQLite rows, median lookup fell from 12.618 ms (table scan) to 0.0009 ms (indexed search), p95 from 12.7921 ms to 0.0017 ms. Synthetic SQLite only, not D1/HTTP latency. |
| B-20 | Product list/search | Product listing does a page query plus exact count per request; broad `%term%` search across JSON fields/nested `json_each` cannot use current filter indexes effectively. | Medium / confirmed by source | Measure with representative non-sensitive catalog fixtures; use bounded pagination/`limit + 1` if exact totals are unnecessary and consider normalized searchable columns or FTS before adding indexes. |
| B-21 | Review list | `ReviewRepository.findFiltered()` materializes every matching review and the use case returns the full result without a page/limit. | Medium / confirmed by source | Add bounded pagination and a stable cursor/order contract; retain public cache only for bounded public results. |
| B-22 | Notification inbox reads | Patient inbox uses six parallel D1 reads (patient/broadcast candidate lists, totals, unread counts). | Low / confirmed by source; frequency unmeasured | Measure device usage and D1 timings; consider a bounded aggregate query or counters only if measured cost warrants added complexity. |
| B-23 | Shared public cache version | One `catalog_cache_version` namespaces unrelated public route caches (catalog/content/reviews/config/closed dates/coupons); coupon and appointment-settings edits can evict unrelated cache entries. | Low / confirmed by source | Split cache generations by content domain if invalidation churn is measured; do not extend caching to patient/admin payloads or time-sensitive appointment availability. |
| C-04 | Unnecessary shared caching | Appointment availability is time-sensitive; coupon sales analytics are private aggregate data and expensive to compute globally. | High / confirmed by code | Fixed: availability is no-store and public coupon requests do not trigger or expose analytics. Patient-specific clinical, order, cart, appointment, and profile responses remain private. |

No crash, memory leak, wrong response payload, or incorrect patient data was reproduced in this run. This means **not observed**, not a verified absence.

## Backend optimization and verification

Changed files for the full M2/M3 work:

- `migrations/0010_performance_indexes.sql`
- `src/modules/commerce/infrastructure/OrderRepository.js`
- `src/modules/commerce/presentation/commerce.controller.js`
- `src/modules/categories/application/ListCategoriesUseCase.js`
- `src/modules/commerce/application/CheckoutUseCase.js`
- `src/modules/products/domain/IProductRepository.js`
- `src/modules/products/infrastructure/ProductRepository.js`
- `src/shared/middlewares/auth.middleware.js`
- `src/shared/middlewares/auth-user-cache.js`
- `src/modules/users/infrastructure/UserRepository.js`
- `src/modules/appointments/presentation/appointment.controller.js`
- `src/modules/admin/presentation/admin.controller.js`
- `src/modules/admin/infrastructure/FeatureFlagRepository.js`
- `src/modules/notifications/infrastructure/NotificationRepository.js`
- `src/modules/patient/presentation/patient-clinical.controller.js`
- `src/modules/hair_test/infrastructure/HairTestRepository.js`
- `src/modules/treatment/infrastructure/TreatmentRepository.js`
- `src/modules/admin/infrastructure/ClinicalReportRepository.js`
- `src/modules/appointments/infrastructure/AppointmentRepository.js`
- `src/shared/middlewares/d1-rate-limit-store.js`
- `src/shared/cache/catalog-cache-version.js`
- `src/app.js` and `cloudflare/index.ts`
- `src/modules/review/presentation/review.controller.js`
- `test/perf-phase1-auth-quota.test.js`, `test/perf-phase2-traffic-ratelimit.test.js`, and `test/perf-phase3-commerce.test.js`
- `test/categories.test.js`
- `test/appointment-availability.test.js` and `test/edge-caching-and-304.test.js`
- `docs/openapi.yaml` and this audit document.

The category optimization preserves the response payload. A deterministic comparison against the pre-change implementation over 3,000 in-memory products and 3,000 videos found deep-equal payloads for both full and `services` responses. In 50 measured executions after 10 warmups:

| Request | Before p50 / p95 | After p50 / p95 | Interpretation |
|---|---:|---:|---|
| All categories, use-case execution | 1.336 / 1.619 ms | 1.325 / 1.548 ms | ~0.8% p50 and ~4.4% p95 lower in this in-memory synthetic run; too small to generalize. |
| `type=services`, use-case execution | 1.335 / 1.552 ms | 0.001 / 0.002 ms | >99% lower local computation time because unrelated product/video work is skipped; DB/network cost is not represented. |

Static D1 read count for `type=services` falls from six repository/model reads to one. `type=videos` falls from three reads (video scan twice plus categories) to two (one video scan plus categories). The full response falls from six reads to five and independent lookups can run concurrently. D1 query timings and a full HTTP before/after latency comparison were unavailable; no real patient or remote database fixture was used.

Commands/results:

- `node --test test/categories.test.js` — 7 tests passed, including typed-work selection and single video-read regression checks.
- Local SQLite `EXPLAIN QUERY PLAN` after applying all migrations in an in-memory database: the combined email/normalized-phone login predicate uses `MULTI-INDEX OR` over both lookup indexes; the product ID/SKU/row-key predicate uses `MULTI-INDEX OR` over all three paths; video/content/support filtered lists use composite indexes; coupon analytics scans the partial coupon index rather than the orders table. This verifies plan selection, not live D1 latency.
- Synthetic coupon analytics comparison with 20,000 generated non-patient rows, matching before/after payload totals across both implementations:

  | Path | Median / max of 7 runs |
  |---|---:|
  | Full table payload scan + JavaScript aggregation (previous D1Model path) | 26.04 / 53.94 ms |
  | Partial-index scan + SQL group-by (new path) | 0.78 / 0.91 ms |

  This is an in-memory SQLite + Python harness, not a D1 or HTTP benchmark; it demonstrates the avoided row materialization and aggregation work only.
- Focused M2/M3 tests cover auth cache/session revalidation, atomic rate-limit upsert, parallel KV quota reads, category caching/invalidation, coupon privacy/SQL grouping, availability no-store, and clinical history limits.
- `npm test` — 586 tests passed, 0 failed (final run after the appointment index test was added).
- `npm run typecheck` — passed.
- `npm run build:cloudflare` — Wrangler dry-run build passed; no deployment was performed.
- No live or local HTTP response-time benchmark against a D1 database was run. Category/coupon measurements above and the payment-order lookup below are synthetic/in-memory; query plans and tests establish the intended work reduction, but real D1/API latency still needs measurement in an isolated test deployment with representative data.
- `0012_appointment_payment_order_index.sql` changed the synthetic 100,000-row SQLite lookup from a table scan (12.618 ms median / 12.7921 ms p95) to an indexed search (0.0009 ms median / 0.0017 ms p95), preserving the queried value. This is not a D1 benchmark.
- `adb devices -l` — device connected; mobile data was restored, the app was force-stopped, and the temporary `adb reverse` mapping/proxy was removed. Installed package is non-debug; runtime API target was not verified. Complete screen/API/memory coverage is pending a verified test-targeted debug installation.
- No secrets, OTPs, tokens, or patient details were added to this report. No `flutter_app/` or `admin_panal/` source file was modified.
