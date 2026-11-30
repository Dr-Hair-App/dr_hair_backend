# Dr. Hair Admin Panel and API Audit

**Date:** 2026-11-30  
**Scope:** Static review of `admin_panal/src/features/`, all `admin_panal/src/app/api/admin/` route handlers, and backend admin-facing repositories/controllers/routes. Only `backend/` was edited. No admin UI server or production endpoint was used.  
**Evidence limits:** The admin UI was reviewed from source, not physically clicked through. The connected Android device is unrelated to this admin-only task. SQLite plans and timings below were run against a read-only local Wrangler testing D1 database copied into isolated in-memory SQLite databases; output contains plans and timings only, no records. Benchmarks are indicative because this local fixture is small.

## Summary

The clearest admin issues are public cache headers on authenticated admin read routes, a Hair Tests screen that silently truncates and hides partial failures, stale Hair Tests rows after mutations, and an Orders screen that only fetches the backend’s first page. Backend improvements now replace several full-payload/N+1 paths, cache short-lived global dashboard/count results, repair audit export truncation, and add measured query indexes.

## Structured Findings

| ID | Severity | Area | Evidence and impact | Recommendation / status |
|---|---|---|---|---|
| UI-01 | P1 | Security / cache policy | Authenticated admin GET handlers return `Cache-Control: public` through `cacheableJson`: `admin_panal/src/app/api/admin/categories/route.ts:9-24`, `admin_panal/src/app/api/admin/features/route.ts:9-24`, `admin_panal/src/app/api/admin/products/route.ts:9-27`, `admin_panal/src/app/api/admin/appointments/schedule/route.ts:4-18`, and `admin_panal/src/app/api/admin/appointments/closed-dates/route.ts:4-17`. These responses depend on an admin cookie/Bearer token, but the shared cache policy does not vary on identity. A shared intermediary may reuse an authenticated response for another request. | UI backlog: return `noStoreJson` for all admin data; keep shared public cache only on truly public API routes. Backend router still enforces admin auth (`backend/src/modules/admin/presentation/admin.routes.js:32-35`); no direct backend bypass was confirmed. |
| UI-02 | P1 | Hair Tests completeness | `admin_panal/src/features/operations/components/hair-tests-page.tsx:39-67` loads only 100 patient profiles; `:90-99` requests only `limit=50` hair tests and one reports page. The screen merges those arrays at `:101-168` with no pagination/load-more control. Backend lists are paginated (`backend/src/modules/hair_test/infrastructure/HairTestRepository.js:530-559`). Larger datasets silently omit tests and older patients. | UI backlog: add server-driven page controls and targeted patient lookups; request complete report pagination. |
| UI-03 | P1 | Hair Tests freshness | The page reads tests/reports using 45-second `cachedFetch` (`admin_panal/src/features/operations/components/hair-tests-page.tsx:90-98`), but status and report-visibility mutations use raw `fetch` (`:274-335`). Raw mutations bypass `cachedFetch` invalidation (`admin_panal/src/features/shared/lib/api-cache.ts:324-337`), so navigating back within TTL may restore old status/visibility. | UI backlog: invalidate the affected list paths after writes or route mutations through the cache-aware helper. |
| UI-04 | P2 | Hair Tests errors | Failed tests/reports requests become `null` via `.catch(() => null)` (`admin_panal/src/features/operations/components/hair-tests-page.tsx:92-99`); `loadRecords` then writes a partial/empty merged list (`:168-171`). The patient preload also swallows failure (`:39-67`). An outage can look like a valid empty result. | UI backlog: keep the last good list and display per-source error/retry state. |
| UI-05 | P1 | Orders completeness | Orders screen requests `/api/admin/orders` without page/limit (`admin_panal/src/features/operations/components/orders-page.tsx:260-279`). The backend defaults to page 1, limit 50 (`backend/src/modules/commerce/infrastructure/OrderRepository.js:429-440`) and returns pagination metadata (`:476-482`); the UI filters only the returned array (`admin_panal/src/features/operations/components/orders-page.tsx:286-301`) and has no paging/load-more control. Older orders disappear from search and reports. | UI backlog: implement backend pagination and preserve filters across pages. |
| UI-10 | P2 | Appointments completeness / response metadata | `admin_panal/src/features/operations/components/operations-page.tsx:172-222` fetches appointments without paging, and the UI consumes only `data.items`. The backend caps this list to 250 (`backend/src/modules/appointments/infrastructure/AppointmentRepository.js:165-179`) and returns only `{items}` without total/page metadata (`backend/src/modules/appointments/presentation/appointment.controller.js:1292-1302`). Larger date ranges can silently omit rows, and the client cannot tell that more exist. | Add server pagination and response metadata, then page the appointment list; keep date range and status filters server-side. |
| UI-06 | P2 | Error visibility | Silent catches remain in `admin_panal/src/features/admin-users/components/patient-account-management.tsx:189-199`, `admin_panal/src/features/dashboard/components/dashboard.tsx:156,179`, `admin_panal/src/features/operations/components/operations-page.tsx:142-169,172-237`, and `admin_panal/src/features/shared/components/admin-application.tsx:332`. Several retain stale state without a visible warning. | UI backlog: display a non-blocking stale-data/error state with retry; retain the last successful data. Hair Tests partial failures are separately covered in UI-04. |
| UI-07 | P2 | Cache policy / freshness | Admin GET handlers generally use `no-store`, while `admin_panal/src/features/shared/lib/api-cache.ts:35-49,67-78,109-124` also supplies client-side TTL/SWR and identity scoping. That design is appropriate for small configuration/catalog reads, but mutation coverage is inconsistent where components use raw `fetch` rather than `cachedFetch`. | Audit every raw mutation/read pair and invalidate affected keys. Do not add client or edge caching for patient detail, report downloads, payment/refund state, or other frequently changing clinical/financial data. |
| UI-08 | P2 | List rendering / scale | Orders and Hair Tests are client-filtered lists after capped server fetches (`admin_panal/src/features/operations/components/orders-page.tsx:286-301`; `admin_panal/src/features/operations/components/hair-tests-page.tsx:90-168`). This also raises browser memory/render cost as caps are increased. | Paginate server-side; virtualize only if a page remains large. |
| UI-09 | Informational | Auth and contracts | Admin route handlers read the HttpOnly cookie and backend admin router applies `authenticateToken` + `requireAdmin` (`admin_panal/src/app/api/auth/login/route.ts:56-61`; `backend/src/modules/admin/presentation/admin.routes.js:32-35`). Login cookie uses `SameSite=Strict`. Static review did not confirm a role-check bypass or a frontend/backend field mismatch. | Keep authorization enforced by backend; add route contract tests for any future proxy changes. |
| BE-01 | P1, fixed | Dashboard latency / full data reads | Dashboard previously needed aggregate metrics from appointments, hair tests, reports, products and recent audit activity. Repository aggregate fallbacks could load full payload rows; product low-stock KPI only sampled the first 100 items. | Replaced with SQL counts/grouping and repository metric methods: appointment metrics (`AppointmentRepository.js:91-119`), test groups (`HairTestRepository.js:500-517`), report counts (`ClinicalReportRepository.js:162-179`), product counts/stock (`ProductRepository.js:165-185`), orchestration (`admin.controller.js:1724-1860`). 30-second Worker-isolate cache coalesces dashboard reads (`admin.controller.js:18-43`); bounded staleness is up to 30s. |
| BE-02 | P1, fixed | Patient detail N+1 | Patient detail previously queried treatments once per assessment. | Fetch patient treatments once alongside other independent data, then associate locally (`admin.controller.js:307-340`). Matching retains the prior numeric-reference rule to avoid unrelated treatment IDs. |
| BE-03 | P1, fixed | Media reference checks | Media delete/reference checks previously performed multiple repository lookups, including duplicate product-media scans. | Consolidated to one D1 SQL query with `EXISTS` checks in `MediaReferenceRepository.js:1-70`. Legacy media URLs with a retired host may still need explicit normalization; public-ID references remain covered. |
| BE-04 | P2, fixed | Oversized list payloads | Generic D1 model projections previously happened after full payload retrieval. | Flat positive projections now build SQL JSON projections (`shared/database/D1Model.js:289-316,513-520`); nested/exclusion projections retain the old path. |
| BE-05 | P1, fixed | Audit list/count/export | Unfiltered audit list count was repeated; the export route requested 1,000 entries but repository clamped list calls to 100. | Cache only the all-events count for 30s and clear on writes; filtered counts stay uncached. Export can now request up to 1,000 (`AuditEventRepository.js:18-46,126-174,217-231`). |
| BE-06 | P1, fixed | Admin query indexes | Local plans showed temporary sorts for action/actor audit lists, hair-test status lists, support status lists, plus table sort for unfiltered orders and scan for shared-report count. | Added expression indexes in `migrations/0011_admin_performance_indexes.sql:1-34`; plans below confirm use. Existing `0010_performance_indexes.sql` was preserved. |
| BE-07 | P2, fixed | Dashboard assessment count | Status-group summary omitted the valid `pending` state from the pending KPI; missing/null status records also differed from the in-memory non-draft behavior. | SQL and memory summaries now include pending and preserve non-draft count semantics (`HairTestRepository.js:500-529`); controller includes pending/submitted/under-review (`admin.controller.js:1781-1795`). |
| BE-08 | P2, remaining | Patient name substring search | Case-insensitive `%query%` matching cannot use a normal B-tree for name/email/phone (`UserRepository.js:277-306`). Query plan still narrows to user-role index, then evaluates substring matches. | Consider a maintained normalized search key or SQLite FTS after validating Cloudflare D1 FTS support and migration compatibility; retain current search semantics until then. |
| BE-09 | P2, bounded | Dashboard cache freshness | Dashboard summary cache is shared among admins and contains only aggregate KPIs/recent activity. It is not invalidated on every mutation (`admin.controller.js:18-43,1724-1860`). | 30s expiry is bounded and avoids repeated aggregate work; add explicit invalidation only if immediate post-write dashboard refresh becomes a product requirement. |
| BE-10 | Informational | Public cache invalidation | Admin mutation bump coverage includes admin reviews/flags/releases (`admin.controller.js:1618,1663,1686,1714,2073,2174`), commerce coupons (`commerce.controller.js:1222-1244`), reviews (`review.controller.js:44`), content (`content.controller.js:163-232`), categories (`category.controller.js:121-193`) and appointments (`appointment.controller.js:283,369`). | Keep regression coverage when adding public-data mutations. No missing bump was confirmed in the reviewed routes. |

## Before/After Local D1 Query Plans

Source: `.wrangler/state/v3/d1/miniflare-D1DatabaseObject/440f765e1b8dffb5daae21076ea3115dcc378f093b65d9678820658959fda5d5.sqlite`, opened read-only and cloned in memory. Baseline local DB had migrations through `0009`; the after clone applied `0010` and `0011`. Plans are from SQLite `EXPLAIN QUERY PLAN`; timings are average over 100 executions against the local fixture and are not production latency claims.

| # | Admin query | Before plan / avg | After plan / avg |
|---:|---|---|---|
| 1 | Audit newest page | `SCAN audit_events USING INDEX idx_audit_events_created_at_4` / 0.005 ms | same / 0.005 ms |
| 2 | Audit action + newest | action index + temporary B-tree / 0.009 ms | `idx_audit_events_action_created_read` / 0.004 ms |
| 3 | Audit actor + newest | actor index + temporary B-tree / 0.008 ms | `idx_audit_events_actor_created_read` / 0.004 ms |
| 4 | Hair-test status + newest | status index + temporary B-tree / 0.010 ms | `idx_hair_tests_status_created_read` / 0.004 ms |
| 5 | Orders newest page | table scan + temporary B-tree / 0.202 ms | `idx_orders_created_read` / 0.016 ms |
| 6 | Orders fulfillment/payment + newest | payment index / 0.005 ms | `idx_orders_fulfillment_payment_created_read` / 0.006 ms |
| 7 | Support status + newest | status index + temporary B-tree / 0.007 ms | `idx_support_status_created_read` / 0.003 ms |
| 8 | Patient name substring | role/created index then substring filter / 0.021 ms | same / 0.021 ms |
| 9 | Appointment status count | covering status index / 0.001 ms | same / 0.001 ms |
| 10 | Shared clinical-report count | table scan / 0.003 ms | `idx_clinical_reports_visibility_deleted_read` / 0.002 ms |

## Paired Local HTTP Before/After Benchmark

Two isolated Wrangler workers ran on loopback with local-only D1 bindings. The baseline used committed backend `HEAD` (`a8fe2d7`); the after run used the current working tree, so the comparison includes the accumulated uncommitted backend changes and does not isolate only this admin-audit subset. Each isolated D1 was migrated locally and seeded with the same 12,600 synthetic rows across users, appointments, reports, products, audit events, orders, and support inquiries. The local bootstrap admin was used with a synthetic JWT generated in memory and never printed. Each route got one warmup and 25 paired requests; every measured request returned HTTP 200. p95 is the 95th percentile within 25 samples.

| Endpoint | Before median / p95 | After median / p95 | Median change |
|---|---:|---:|---:|
| Dashboard summary | 15.56 / 17.87 ms | 2.94 / 3.33 ms | 81.1% faster |
| Audit logs | 3.16 / 4.03 ms | 3.24 / 3.81 ms | 2.7% slower |
| Patient substring search | 8.38 / 9.55 ms | 8.54 / 9.61 ms | 1.9% slower |
| Hair tests | 3.94 / 4.36 ms | 3.94 / 4.55 ms | 0.2% faster |
| Appointments | 4.41 / 5.17 ms | 4.60 / 5.44 ms | 4.3% slower |
| Orders | 4.05 / 5.30 ms | 3.24 / 3.99 ms | 20.2% faster |
| Support inquiries | 3.36 / 4.31 ms | 3.42 / 3.99 ms | 2.0% slower |
| Reports | 5.58 / 6.63 ms | 5.56 / 6.03 ms | 0.4% faster |

Material gains were in dashboard summary (including its 30s cache) and the unfiltered orders list. Other endpoint deltas were small/noisy and are not claimed as speedups. This comparison covers eight admin reads; SQLite plans independently show the migration indexes being used for targeted queries. Patient substring search remains a scan path.

## Coverage Inventory

All 54 TypeScript/TSX files under `admin_panal/src/features/` and all 76 route handlers under `admin_panal/src/app/api/admin/` were included in the source pass. Feature groups covered: dashboard; admin accounts and patient accounts; app management/releases; commerce/products/coupons/orders/payments; content/media/reviews; feature controls; legal; notifications; operations (appointments, audit/API traffic, tests, treatment, patient detail, support, reports); shared application/session/cache/request UI. Full path inventory follows.

### Feature source files

- `../admin_panal/src/features/admin-users/components/admin-account-management.tsx`
- `../admin_panal/src/features/admin-users/components/patient-account-management.tsx`
- `../admin_panal/src/features/app-management/components/app-management.tsx`
- `../admin_panal/src/features/app-management/components/app-updates-panel.tsx`
- `../admin_panal/src/features/app-management/components/notifications-panel.tsx`
- `../admin_panal/src/features/app-management/components/store-policies-panel.tsx`
- `../admin_panal/src/features/app-management/types.ts`
- `../admin_panal/src/features/commerce/components/commerce-overview.tsx`
- `../admin_panal/src/features/commerce/components/coupons-panel.tsx`
- `../admin_panal/src/features/commerce/components/product-management.tsx`
- `../admin_panal/src/features/commerce/components/products-panel.tsx`
- `../admin_panal/src/features/commerce/lib/demo-data.ts`
- `../admin_panal/src/features/commerce/lib/format.ts`
- `../admin_panal/src/features/commerce/types.ts`
- `../admin_panal/src/features/content/components/banner-preview-editor.tsx`
- `../admin_panal/src/features/content/components/content-management.tsx`
- `../admin_panal/src/features/content/lib/app-destinations.ts`
- `../admin_panal/src/features/content/lib/demo-data.ts`
- `../admin_panal/src/features/content/types.ts`
- `../admin_panal/src/features/dashboard/components/dashboard.tsx`
- `../admin_panal/src/features/feature-controls/components/feature-controls.tsx`
- `../admin_panal/src/features/legal/components/legal-shell.tsx`
- `../admin_panal/src/features/notifications/components/notification-center.tsx`
- `../admin_panal/src/features/operations/components/api-traffic-page.tsx`
- `../admin_panal/src/features/operations/components/appointment-billing-control.tsx`
- `../admin_panal/src/features/operations/components/appointment-schedule-control.tsx`
- `../admin_panal/src/features/operations/components/hair-tests-page.tsx`
- `../admin_panal/src/features/operations/components/operations-page.tsx`
- `../admin_panal/src/features/operations/components/orders-page.tsx`
- `../admin_panal/src/features/operations/components/patient-assessment-detail-page.tsx`
- `../admin_panal/src/features/operations/components/patient-care-options.tsx`
- `../admin_panal/src/features/operations/components/patient-detail-page.tsx`
- `../admin_panal/src/features/operations/components/received-payments-panel.tsx`
- `../admin_panal/src/features/operations/lib/hair-test-demo.ts`
- `../admin_panal/src/features/operations/types.ts`
- `../admin_panal/src/features/operations/utils/order-transaction-validation.d.ts`
- `../admin_panal/src/features/shared/components/admin-application.tsx`
- `../admin_panal/src/features/shared/components/admin-shell.tsx`
- `../admin_panal/src/features/shared/components/admin-tab-bar.tsx`
- `../admin_panal/src/features/shared/components/brand-logo.tsx`
- `../admin_panal/src/features/shared/components/full-size-image-viewer.tsx`
- `../admin_panal/src/features/shared/components/header-search.tsx`
- `../admin_panal/src/features/shared/components/mobile-admin-navigation.tsx`
- `../admin_panal/src/features/shared/components/panel-screen.tsx`
- `../admin_panal/src/features/shared/components/sign-in.tsx`
- `../admin_panal/src/features/shared/components/ui.tsx`
- `../admin_panal/src/features/shared/lib/admin-permissions.ts`
- `../admin_panal/src/features/shared/lib/admin-request-recorder.ts`
- `../admin_panal/src/features/shared/lib/api-cache.ts`
- `../admin_panal/src/features/shared/lib/demo-data.ts`
- `../admin_panal/src/features/shared/lib/permissions.ts`
- `../admin_panal/src/features/shared/lib/smart-image-upload.ts`
- `../admin_panal/src/features/shared/lib/use-session-state.ts`
- `../admin_panal/src/features/shared/types/index.ts`

### Admin API route handlers

- `../admin_panal/src/app/api/admin/accounts/[id]/access/route.ts`
- `../admin_panal/src/app/api/admin/accounts/[id]/rotate-password/route.ts`
- `../admin_panal/src/app/api/admin/accounts/[id]/route.ts`
- `../admin_panal/src/app/api/admin/accounts/[id]/status/route.ts`
- `../admin_panal/src/app/api/admin/accounts/route.ts`
- `../admin_panal/src/app/api/admin/api-traffic/route.ts`
- `../admin_panal/src/app/api/admin/appointments/[appointmentId]/refund/route.ts`
- `../admin_panal/src/app/api/admin/appointments/[appointmentId]/route.ts`
- `../admin_panal/src/app/api/admin/appointments/billing/route.ts`
- `../admin_panal/src/app/api/admin/appointments/closed-dates/[date]/route.ts`
- `../admin_panal/src/app/api/admin/appointments/closed-dates/route.ts`
- `../admin_panal/src/app/api/admin/appointments/route.ts`
- `../admin_panal/src/app/api/admin/appointments/schedule/route.ts`
- `../admin_panal/src/app/api/admin/audit-logs/export/route.ts`
- `../admin_panal/src/app/api/admin/audit-logs/route.ts`
- `../admin_panal/src/app/api/admin/care-plans/[id]/route.ts`
- `../admin_panal/src/app/api/admin/care-plans/[id]/withdraw/route.ts`
- `../admin_panal/src/app/api/admin/care-plans/route.ts`
- `../admin_panal/src/app/api/admin/categories/[id]/route.ts`
- `../admin_panal/src/app/api/admin/categories/route.ts`
- `../admin_panal/src/app/api/admin/commerce/sales-report/route.ts`
- `../admin_panal/src/app/api/admin/content/[id]/route.ts`
- `../admin_panal/src/app/api/admin/content/[id]/status/route.ts`
- `../admin_panal/src/app/api/admin/content/route.ts`
- `../admin_panal/src/app/api/admin/coupons/[id]/route.ts`
- `../admin_panal/src/app/api/admin/coupons/route.ts`
- `../admin_panal/src/app/api/admin/dashboard/summary/route.ts`
- `../admin_panal/src/app/api/admin/exports/[type]/route.ts`
- `../admin_panal/src/app/api/admin/features/[key]/route.ts`
- `../admin_panal/src/app/api/admin/features/route.ts`
- `../admin_panal/src/app/api/admin/hair-tests/[referenceNo]/route.ts`
- `../admin_panal/src/app/api/admin/hair-tests/[referenceNo]/status/route.ts`
- `../admin_panal/src/app/api/admin/hair-tests/route.ts`
- `../admin_panal/src/app/api/admin/health/route.ts`
- `../admin_panal/src/app/api/admin/media/videos/[id]/route.ts`
- `../admin_panal/src/app/api/admin/media/videos/route.ts`
- `../admin_panal/src/app/api/admin/media/videos/status/route.ts`
- `../admin_panal/src/app/api/admin/media/videos/youtube/route.ts`
- `../admin_panal/src/app/api/admin/notifications/route.ts`
- `../admin_panal/src/app/api/admin/orders/[orderId]/cancel/route.ts`
- `../admin_panal/src/app/api/admin/orders/[orderId]/fulfillment/route.ts`
- `../admin_panal/src/app/api/admin/orders/[orderId]/refund/route.ts`
- `../admin_panal/src/app/api/admin/orders/[orderId]/route.ts`
- `../admin_panal/src/app/api/admin/orders/[orderId]/shiprocket/pickup/retry/route.ts`
- `../admin_panal/src/app/api/admin/orders/[orderId]/shiprocket/return/route.ts`
- `../admin_panal/src/app/api/admin/orders/[orderId]/shiprocket/route.ts`
- `../admin_panal/src/app/api/admin/orders/[orderId]/tracking/route.ts`
- `../admin_panal/src/app/api/admin/orders/route.ts`
- `../admin_panal/src/app/api/admin/payments/route.ts`
- `../admin_panal/src/app/api/admin/products/[id]/inventory/route.ts`
- `../admin_panal/src/app/api/admin/products/[id]/route.ts`
- `../admin_panal/src/app/api/admin/products/route.ts`
- `../admin_panal/src/app/api/admin/releases/[platform]/route.ts`
- `../admin_panal/src/app/api/admin/releases/route.ts`
- `../admin_panal/src/app/api/admin/reports/mine/route.ts`
- `../admin_panal/src/app/api/admin/reports/route.ts`
- `../admin_panal/src/app/api/admin/reviews/[id]/route.ts`
- `../admin_panal/src/app/api/admin/reviews/route.ts`
- `../admin_panal/src/app/api/admin/support/inquiries/[id]/route.ts`
- `../admin_panal/src/app/api/admin/support/inquiries/route.ts`
- `../admin_panal/src/app/api/admin/treatments/[id]/route.ts`
- `../admin_panal/src/app/api/admin/treatments/[id]/withdraw/route.ts`
- `../admin_panal/src/app/api/admin/treatments/route.ts`
- `../admin_panal/src/app/api/admin/users/[userId]/archive/route.ts`
- `../admin_panal/src/app/api/admin/users/[userId]/assessments/[assessmentId]/photos/[photoIndex]/route.ts`
- `../admin_panal/src/app/api/admin/users/[userId]/diet-plan/route.ts`
- `../admin_panal/src/app/api/admin/users/[userId]/progress-checkins/[checkInId]/route.ts`
- `../admin_panal/src/app/api/admin/users/[userId]/reports/[reportId]/download/route.ts`
- `../admin_panal/src/app/api/admin/users/[userId]/reports/[reportId]/restore/route.ts`
- `../admin_panal/src/app/api/admin/users/[userId]/reports/[reportId]/route.ts`
- `../admin_panal/src/app/api/admin/users/[userId]/reports/[reportId]/visibility/route.ts`
- `../admin_panal/src/app/api/admin/users/[userId]/reports/route.ts`
- `../admin_panal/src/app/api/admin/users/[userId]/route.ts`
- `../admin_panal/src/app/api/admin/users/[userId]/status/route.ts`
- `../admin_panal/src/app/api/admin/users/route.ts`
- `../admin_panal/src/app/api/admin/users/segments/route.ts`

## Verification status

- Static route and feature audit: completed; UI not launched or clicked because the supplied scope explicitly requires source-only navigation.
- Query plans and local SQLite timings: completed as described above; no patient/admin payloads printed.
- Paired before/after HTTP latency run: completed with 12,600 synthetic rows per isolated local database, no real patient data, and no production services. See benchmark table above.
- Backend automated tests: `NODE_ENV=test npm test` passed, 570/570 (0 failed).
- TypeScript check: `npm run typecheck` passed.
- Cloudflare build: `npm run build:cloudflare` passed with dry-run marker; no deployment.
- No device UI navigation was performed; this admin audit brief required a static source review. No production endpoint or production database was used.
- Temporary Wrangler workers, configs, worktree and local databases were removed after the benchmark. No production endpoint, database, or deployment was used.
