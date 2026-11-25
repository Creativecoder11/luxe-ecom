# Implementation Status

Last updated: 2026-11-25 · Current gate: **Gates 4 and 5 built, not yet accepted**: their integration suites have been run against the disposable test database but did not execute (setup timed out; 0 of 24 tests ran). Next: make the remote test run complete, then Gate 6 (couriers manual + messaging outbox)

Legend: ✅ implemented and tested · 🟡 partial · 🧱 shell (layout only, clearly labelled) · ⏳ planned · ⛔ blocked (external dependency) · 💤 deferred (later release)

## Gate 0: Requirements and architecture ✅
| Item | Status | Where |
|---|---|---|
| Requirements and gap summary, conflicts | ✅ | [REQUIREMENTS_REVIEW.md](REQUIREMENTS_REVIEW.md) |
| Architecture, data model, dependency map, permission matrix | ✅ (draft for sign-off) | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Roadmap, MVP acceptance criteria | ✅ | [ROADMAP.md](ROADMAP.md) |
| Route inventory | ✅ | [ROUTES.md](ROUTES.md) |
| Decision log | ✅ | [DECISIONS.md](DECISIONS.md) |

## Gate 1: Foundation and design system ✅
| Item | Status | Evidence |
|---|---|---|
| Next.js 16.4 / React 19.3 / TS 6.0 strict (+`noUncheckedIndexedAccess`) / Tailwind 4.3 / pnpm / Node 24 | ✅ | typecheck, build |
| ESLint (next core-web-vitals + TS) with a Prisma import boundary rule | ✅ | lint; the rule was checked with a probe file |
| Zod-validated environment (production rules: https APP_URL, no shell preview) | ✅ | `tests/unit/env.test.ts` |
| Structured logging (pino) with credential/PII redaction | ✅ | used by `/api/health` |
| Security headers (CSP, HSTS in prod, XFO, nosniff, referrer, permissions) | ✅ | E2E + curl on the production build |
| Prisma 7 + pg adapter, first migration (Business, BusinessSettings, AuditLog, OutboxEvent) | ✅ | `prisma/migrations/20261011080414_foundation` |
| Append-only audit log (DB trigger), outbox idempotency key + CHECK | ✅ | `tests/integration/foundation.test.ts` |
| Dev seed (single business) | ✅ | `pnpm db:seed` |
| Money (integer minor units, allocation, ৳ lakh formatting) | ✅ | `tests/unit/money.test.ts` |
| BD mobile normalization (Bangla digits, E.164) and PII masking | ✅ | `tests/unit/phone.test.ts` |
| CSV export with formula-injection protection | ✅ | `tests/unit/csv.test.ts` |
| Design tokens (storefront + admin themes) and UI primitives | ✅ | `/styleguide` (dev/preview only) |
| Module registry: release, build status, navigability | ✅ | `tests/unit/modules.test.ts` |
| Storefront shell: header, search, mobile menu, footer, home, shop, search, cart | 🧱 | honest empty states; data arrives in Gates 2–3 |
| Customer account shell | 🧱 | 404 in production until Gate 2 auth |
| Admin shell: persistent collapsible sidebar, mobile drawer, dashboard layout | 🧱 | no figures shown; 404 in production until Gate 2 |
| Real HTTP 404s for unknown/unreleased admin and account paths | ✅ | `src/proxy.ts`, E2E (D-020) |
| `/api/health` (DB reachability, no detail leakage) | ✅ | E2E |
| Vitest (unit + integration projects), Playwright (desktop + mobile) | ✅ | see results below |

## Gate 2: Identity, permissions and catalog ✅
| Item | Status | Evidence |
|---|---|---|
| Staff and customer accounts (Better Auth, DB sessions, scrypt on the libuv pool) | ✅ | `tests/integration/identity.test.ts`, E2E admin + customer flows |
| Staff sign-in, forced change of temporary passwords, sign-out, session revocation on suspend/reset | ✅ | E2E `admin.spec.ts`, integration |
| Customer register / sign-in / profile / change password; staff accounts rejected on customer sign-in | ✅ | E2E `customer-auth.spec.ts` |
| Password reset: honest "email not configured"; in dev the link is logged, never claimed as sent | ✅ (email provider ⛔ not contracted) | E2E |
| Rate limiting (Postgres, fixed window) on sign-in, registration, password reset | ✅ | integration |
| Permission catalog (50 permissions), 9 system roles from the matrix, custom roles, privilege-escalation guard, last-owner guard | ✅ | integration |
| Staff management (create, re-role, suspend, reset password) and role editor UI | ✅ | E2E |
| Audit log: all privileged writes, viewer with filters | ✅ | integration + E2E |
| Proxy: optimistic session redirects + real 404 for unknown admin/account paths | ✅ | E2E |
| Staff MFA (TOTP) | ⏳ deferred to Gate 8 (D-027) | |
| Attribute definitions (6 types, validation rules, options with swatches, variant/filter/search flags) | ✅ | unit + integration |
| Category tree with inherited attribute templates, cycle prevention, hide/delete rules | ✅ | integration |
| Brands | ✅ | integration |
| Products: typed attributes, variant matrix, SKU/barcode uniqueness, exact prices, cost, publish rules, duplicate, archive/restore, delete only never-published drafts | ✅ | 20 integration tests; E2E |
| Cosmetics (shades), apparel (size × color), gadgets (specs, warranty) without schema changes | ✅ | `catalog.test.ts`, sample catalog |
| Product images (magic-byte validation, random keys, safe serving, alt text, ordering) | ✅ local storage · ⛔ S3 driver not implemented (needs bucket) | E2E upload test |
| CSV export (formula-safe) and validate-first import | ✅ | `catalog-csv.test.ts` |
| Storefront: home tiles/new arrivals, shop, category, brand, search, facets, sort, pagination, product page with variant picker, JSON-LD, sitemap, robots | ✅ | E2E `catalog.spec.ts` |
| Storefront caching with `use cache` + tag invalidation on admin writes | ✅ | E2E (publish → visible immediately) |
| Collections | ⏳ moved to Gate 7 (merchandising) | |
| Cart / ordering | ✅ done in Gate 3 | |

## Gate 3: Inventory, purchasing, cart and COD checkout ✅
| Item | Status | Evidence |
|---|---|---|
| Owner-configured VAT: prices include/exclude VAT, tax classes and rates, BIN (D-028) | ✅ | pricing unit tests; VAT-exclusive integration test |
| Owner-configured delivery zones: districts, base fee for included weight, extra per kg, free-delivery threshold, estimate, "rest of Bangladesh" (D-029) | ✅ | pricing + integration tests |
| Cash on Delivery across Bangladesh, switchable globally/per zone, COD fee, maximum COD order (D-030) | ✅ | integration tests (disabled zone, limit) |
| Bangladesh divisions and 64 districts | ✅ | unit test |
| Warehouse, stock balances, append-only stock ledger, reasoned adjustments, low/out-of-stock views | ✅ | integration (ledger, negative-stock refusal, append-only) |
| Suppliers, purchase orders (draft → approve → receive), partial receipts, over-receipt guard, moving-average cost (D-016) | ✅ | integration |
| Cart (guest cookie + account merge on sign-in), quantity capped by stock, server-side prices only | ✅ | integration + E2E |
| Coupons (percent with cap, fixed, free delivery; min order, dates in Dhaka time, total and per-customer limits) | ✅ | integration (limit holds under concurrency) |
| Wishlist | ✅ | E2E (via product page) |
| Checkout: live delivery quote by district, atomic order (snapshots, reservations, coupon redemption, COD payment, history, outbox event), idempotent | ✅ | integration (10 concurrent buyers for 3 units → exactly 3 orders; double submit → 1 order; tampered prices ignored) |
| Order confirmation page (unguessable token), My orders list/detail (IDOR-safe) | ✅ | E2E |
| Admin: settings, delivery zones, inventory, ledger, purchasing, suppliers, coupons | ✅ | E2E smoke + integration |
| Admin orders | 🟡 read-only list/detail (contact masked without `customers.pii`); workflows in Gate 4 | E2E |
| Address book (saved addresses) | ⏳ checkout prefills from the last order; managed address book in Gate 4 | |
| Reservation expiry for unconfirmed orders | ⏳ Gate 4 (needs the job worker) | |
| Upazila list | ⏳ free text for now (D-031) | |

## Design match: storefront and dashboard (owner request 2026-10-12) ✅
| Item | Status | Evidence |
|---|---|---|
| Storefront header (announcement bar, dark header, catalog/brand menus), hero banners, promo cards, category icon strip, product grid with colour swatches, banner slider, spotlight list, image tiles, masonry gallery, category tabs carousel, feature banner with product strip, statement + computed store figures, coupon countdown, split showcases, marquee, dark footer with newsletter | ✅ | screenshots at 1440 px and 390 px; E2E `storefront.spec.ts` |
| Admin → Homepage settings: 15 independently saved sections, image upload, link validation, audit log (D-035) | ✅ (blog/pages ⏳ Gate 7) | integration `content-reports.test.ts`; E2E save + upload |
| `/shipping-returns` page from configured zones/COD + owner returns policy | ✅ | E2E |
| Newsletter sign-up stored, nothing emailed (D-037) | ✅ | integration + E2E |
| Admin chrome: gradient active pill, collapsible nav groups, top-bar tabs, Add New menu, truthful "email not configured" banner | ✅ | E2E admin navigation |
| Dashboard from real records: sales/orders/AOV with like-for-like deltas, estimated gross profit, customers, cart abandonment, repeat purchase, revenue per customer, orders by channel, new customers, revenue vs gross profit by year, order status, monthly sales by channel, suppliers/products/brands/categories/stock cards, top categories and products (D-036) | ✅ | integration (figures equal sums over seeded orders; zeros before any sale; permission) + E2E |
| Conversion rate, net profit, product ratings | ⛔ shown as "not tracked" until analytics, expenses and reviews exist | |

## Gate 4: Order management, returns, payments, invoices 🟡 (built; DB-backed tests did not execute: setup timeout, see "Integration run")
| Item | Status | Evidence |
|---|---|---|
| Order state machine with stock/payment side effects, guarded against concurrent changes (D-039) | ✅ | unit `order-transitions.test.ts`; integration `oms.test.ts` written, not run |
| Manual courier tracking (courier + code required to ship, correctable), workflow timestamps | ✅ | integration (written) |
| Internal order notes, bulk status change, customer cancel before confirmation | ✅ | integration (written) |
| Manual Facebook/phone orders: server prices, reservations, phone dedup, duplicate warning, idempotent (WP4.2) | ✅ | integration (written) |
| COD collection/remittance separate from delivery, payments ledger (D-040) | ✅ | unit + integration (written) |
| Returns/RMA: request (staff/customer), approve/reject, receive, inspect, restock resaleable only, refund/credit (D-041) | ✅ | unit `returns-rules.test.ts`; integration (written) |
| Invoices (sequential, append-only snapshot, printable) and credit notes (D-042) | ✅ | unit `invoice-snapshot.test.ts`; integration (written) |
| Product discounts and product video (D-043) | ✅ | unit `product-discount-video.test.ts` |
| Channels page (honest connection state) | ✅ | build |
| Customer: cancel, return request, My returns | ✅ | build |
| Address book (WP4.5) | ⏳ not built: checkout still prefills from the last order | |
| Confirmation call queue page | ⏳ Gate 5 (with call logs); use the Pending filter | |
| Packing slip, invoice PDF file | ⏳ printable invoice page only | |
| Reservation expiry for unconfirmed orders | ⏳ needs the job worker (Gate 6) | |
| Settings UI for the return window | ⏳ `business_settings.returnWindowDays` (default 7) | |

## Gate 5: CRM and call center 🟡 (built; acceptance not yet verified: `crm.test.ts` did not execute)
Scope (ROADMAP WP5.1–5.3, MVP 9, FR-CRM-01/02, SRS §9). Gaps resolved by decision: D-044 to D-048.

| Item | Status | Evidence |
|---|---|---|
| WP5.1 Customer 360: list/search (masked without `customers.pii`), profile, stats, merged timeline (orders, status, returns, notes, calls, tickets, tasks, leads, consent) | ✅ | unit `crm-rules.test.ts` (timeline); read-only smoke test on the shared DB (12 customers); integration `crm.test.ts` written, not run |
| Tags, notes, extra identities (phone/email/Facebook) unique per business (no duplicate customers) | ✅ | unit (normalization); integration (written) |
| Consent per channel/purpose, opt-in marketing, append-only consent log; customer self-service in profile | ✅ | integration (written) |
| WP5.2 Leads NEW→CONTACTED→QUALIFIED→WON/LOST, phone dedup, won → one customer, assignment | ✅ | unit; integration (written) |
| Follow-up tasks with assignee, due date, in-app due/overdue reminders, links to customer/lead/order/ticket | ✅ | unit; integration (written) |
| WP5.3 Support tickets (staff + customer), SLA first response, internal notes, reopen on customer reply, assignment | ✅ | unit; integration (written, includes IDOR) |
| Call logs with dispositions, append-only, linked to customer by phone; CALL_BACK creates a follow-up | ✅ | unit; integration (written) |
| Confirmation-call queue integrated with Gate 4 (confirm via call, retry spacing, escalation, no auto-cancel) | ✅ | unit; read-only smoke test (3 pending orders queued) |
| **MVP 9** (agent assigns follow-up, opens ticket, logs call; masking; customer IDOR) | ⏳ **not accepted**: covered by `tests/integration/crm.test.ts`, which has not been run (no disposable database) | |
| Not in scope (not documented for Gate 5): duplicate merge, customer CSV export (Gate 7 reports), per-assignee record scoping, dialer, SMS/email reminders (Gate 6) | 💤 | |

## Release 1 modules
| Module | Gate | Status |
|---|---|---|
| Identity, staff roles, RBAC, audit service | 2 | ✅ (MFA ⏳ Gate 8) |
| Catalog: categories, attributes, products, variants, media, import/export | 2 | ✅ (collections ⏳ Gate 7, S3 ⛔) |
| Inventory ledger, reservations, purchasing | 3 | ✅ |
| Cart, wishlist, coupons, COD checkout | 3 | ✅ |
| OMS, manual Facebook/phone orders, returns, invoices, payments | 4 | 🟡 built; address book ⏳; DB-backed tests pending |
| CRM, tickets, call logs | 5 | 🟡 built; MVP 9 pending the integration run |
| Couriers (manual) and messaging outbox | 6 | ⏳ (live providers ⛔ until credentials exist) |
| Dashboard, reports, CMS, finance register | 7 | 🟡 dashboard + homepage CMS done; reports, pages/blog, finance ⏳ |
| Security and release audit, staging, backups | 8 | ⏳ |

## Release 2 / 3
POS, wholesale, live couriers/payments/SMS/Meta, multi-warehouse (R2) and dealers, SR, accounting ledger, production, import/LC, HR, approvals (R3): 💤 deferred. They are not navigable and their URLs return 404.

## Verification log (Gate 1, 2026-10-11, Node 24.14.1, PostgreSQL 16.14 local)
| Command | Result |
|---|---|
| `pnpm typecheck` (`next typegen && tsc --noEmit`) | ✅ pass, 0 errors |
| `pnpm lint` (`eslint --max-warnings=0`) | ✅ pass, 0 warnings |
| `pnpm test` (unit) | ✅ 56/56 tests, 5 files |
| `pnpm test:integration` (migrates `ucp_test`, real Postgres) | ✅ 5/5 tests |
| `pnpm build` | ✅ 40 routes (static / partial prerender; `/api/health` dynamic) |
| `pnpm test:e2e` (production build, Chromium desktop + Pixel 7) | ✅ 20 passed, 4 skipped (device-specific tests run only on their viewport) |
| Manual: production build without `SHELL_PREVIEW` | ✅ `/admin`, `/account`, `/styleguide` → 404; `/api/health` → 200 |

Problems found and fixed during verification:
1. Unknown admin paths returned a 200 soft 404 on the first request (PPR App Shell). Fixed with `src/proxy.ts` and recorded as D-020.
2. A stale `next-server` process from an earlier build was still bound to the test port and served old HTML. It was not a code defect. Manual smoke tests now stop servers by port.

Not yet done (and not claimed): CI pipeline, staging deployment, backup/restore drill, accessibility/Lighthouse audit, object storage driver, job worker (pg-boss). These belong to Gates 2–8.

## Verification log (Gate 2, 2026-10-12, Node 24.14.1, PostgreSQL 16.14 local)
| Command | Result |
|---|---|
| `pnpm typecheck` | ✅ pass |
| `pnpm lint` | ✅ pass, 0 warnings |
| `pnpm test` (unit) | ✅ 105/105 |
| `pnpm test:integration` (real Postgres) | ✅ 49/49 (foundation 5, identity 16, catalog 20, CSV 8) |
| `pnpm test:e2e` (fresh production build, E2E DB reset + seeded, 2 workers) | ✅ 61 passed, 4 skipped (device-specific) |

Problems found and fixed during Gate 2:
1. **Swallowed prerender signal**: `getSession()` caught Next's prerender postponement, which could bake a login redirect into static shells. Fixed with `unstable_rethrow`.
2. **Event-loop blocking password hashing** (pure-JS scrypt in the server bundle). Diagnosed with event-loop monitoring and a CPU profile, fixed with native scrypt (D-024).
3. **React 19 form reset** cleared emails after a failed sign-in. Non-secret values are now echoed back.
4. **Newly published products failed to render** (App Shell bailout for params not known at build). Storefront dynamic pages are now per-request routes; unknown slugs are soft 404s with `noindex` (D-020 update).
5. Global CSP overrode the media route's sandbox CSP; a specific header rule now applies.
6. E2E parallelism capped at 2 workers: a CPU profile showed one `next start` process saturated at 4 workers on a laptop. Set `E2E_WORKERS` to change it.

## Verification log (Gate 3, 2026-10-12)
| Command | Result |
|---|---|
| `pnpm typecheck` / `pnpm lint` | ✅ pass / ✅ 0 warnings |
| `pnpm test` (unit) | ✅ 120/120 |
| `pnpm test:integration` (real Postgres) | ✅ 65/65 (adds commerce 15: concurrency, idempotency, VAT, COD rules, purchasing) |
| `pnpm test:e2e` (fresh production build, 2 workers) | ✅ 71 passed, 4 skipped (device-specific), 0 server errors |

Problems found and fixed during Gate 3:
1. **Checkout transaction timeout under load**: Prisma's 5 s interactive-transaction default failed an order at 7.1 s. Fixed with an explicit budget (D-032).
2. **Product editor N+1 queries**: category templates were resolved one query at a time. They now take 2 queries resolved in memory, with an equivalence test.
3. Account-to-guest-order linking by phone was designed out (D-033).
4. Several E2E runs failed only while macOS background services pushed the load average above 100 (up to 179). Event-loop monitoring showed 2–5.5 s OS-level stalls. On a calm machine the suite passes with 1 and 2 workers. The expectation timeout was raised to 15 s.

## Verification log (Gate 4, 2026-11-25, Windows 10, Node 22.12, Supabase Postgres)
| Command | Result |
|---|---|
| `next typegen && tsc --noEmit` | ✅ pass |
| `eslint --max-warnings=0` | ✅ pass, 0 warnings |
| Unit tests | ✅ 203/204 (49 new). The failure is the existing `password.test.ts` event-loop timing check, which fails on this Windows machine with or without Gate 4 (timer granularity about 15.6 ms vs a 5 ms interval; 10 Node processes running) |
| `next build` (with `DB_POOL_MAX=1` while `next dev` was running) | ✅ pass; new routes are real pages (not placeholders) |
| `prisma migrate diff` database → schema after deploy | ✅ empty (no drift) |
| Read-only smoke test of the new services against the shared database | ✅ 5 returns, 11 orders, payments, channels and variants read correctly |
| Integration tests (`tests/integration/oms.test.ts`, 14 tests) | ⛔ **not verified**: run 2026-11-25 against the disposable test project (see "Integration run" below); the file's `beforeAll` setup timed out at 120 s, so all 14 tests were skipped: 0 passed, 0 failed |
| E2E | ⛔ not run (same reason) |

Audit findings (2026-11-25):
1. **Schema drift (critical, fixed):** two applied migrations had not been committed; see D-038. Backup of the affected tables: `db-backup-before-gate4/` (scratchpad, outside the repo).
2. A single shared remote database is used for development: running the integration/E2E suites needs a separate local `TEST_DATABASE_URL`.
3. `next build` exhausts Supabase session-mode connections (15) when `next dev` is running; use `DB_POOL_MAX=1` for builds or the transaction pooler.
4. `.env.example` was deleted in the working tree; restored from git (placeholders only) with a note on the test database.

## Verification log (Gate 5, 2026-11-25, Windows 10, Node 22.12, Supabase Postgres)
| Command | Result |
|---|---|
| Migration `20261125100000_gate5_crm_support` | ✅ new tables only (no DROP, no change to existing columns), applied with `prisma migrate deploy`; database → schema diff empty afterwards |
| `next typegen && tsc --noEmit` / `eslint --max-warnings=0` | ✅ / ✅ |
| Unit tests | ✅ 237/238 (15 new CRM rule tests + registry). The failure is the existing Windows-only `password.test.ts` timing check |
| `next build` (`DB_POOL_MAX=1`) | ✅ 10 new routes built as real pages |
| Read-only smoke test on the shared DB | ✅ 12 Customer 360 views and 60 timeline events loaded; masking verified (finance role sees `01932••••22`); confirmation queue lists the 3 pending orders |
| Integration `tests/integration/crm.test.ts` (10 tests, incl. MVP 9) | ⛔ **not verified**: run 2026-11-25 against the disposable test project; `beforeAll` setup timed out at 120 s, so all 10 tests were skipped: 0 passed, 0 failed. **MVP 9 is not yet demonstrated.** |
| E2E | ⛔ not run (needs `E2E_DATABASE_URL`, a separate `*_e2e` database; the Playwright web server also calls `pnpm`, which is not installed here) |

## Integration run (2026-11-25, disposable Supabase test project)
Setup: `TEST_DATABASE_URL` points at database `luxe_ecom_test` in a **separate Supabase project** (different project ref and region from `DATABASE_URL`). `tests/support/test-db-guard.ts` refuses any other target: the name must end in `_test`, it must not be the same server and database as `DATABASE_URL`, and it must be a different Supabase project. It is checked by `prepare-test-db.ts`, by `integration-setup.ts`, and by `resetDatabase()` via `current_database()`. All 11 migrations applied with `prisma migrate deploy`; database → schema diff empty. A read-only snapshot of the development database (migrations, users, customers, orders, products, audit logs, tables) was identical before and after.

Clean run (one process, files serial via `--no-file-parallelism`, 16:00–16:17, JSON report):

| File | Result |
|---|---|
| foundation | ✅ 5/5 passed |
| identity | ✅ 16/16 passed |
| oms (Gate 4) | ⛔ 14 skipped: `beforeAll` timed out (120 s) |
| crm (Gate 5) | ⛔ 10 skipped: `beforeAll` timed out (120 s) |
| catalog, catalog-csv, commerce, content-reports | ⛔ 52 skipped: `beforeAll` timed out (120 s) |
| **Total** | 97 tests: **21 passed, 0 failed, 76 skipped**; npm exit code 1 |

Cause: each query to the test project takes about 260 ms (it is in ap-southeast-2; dev is about 115 ms), and the shared setup (`resetDatabase` + `createBusiness` + catalog seed) is hundreds of sequential queries. These are timeouts, not assertion failures. An earlier attempt was discarded because two runs overlapped on the same database. Fixes made on the way: Vitest 5 ignores `fileParallelism` inside a project (now passed on the CLI), timeouts raised, and the `pnpm` dependency was removed from `prepare-test-db.ts`.
