# Implementation Status

Last updated: 2026-12-06 (latest: [Fixes and test review](#fixes-and-test-review-2026-12-03-to-2026-12-06-nothing-run-against-a-database-or-browser)) · **No release is complete.** Gates 4–10 are built but not accepted; some written requirements are still partial: see [Teams, policies and security 2026-12-01](#teams-policies-and-security-2026-12-01), [Scope reconciliation 2026-11-30](#scope-reconciliation-2026-11-30) and [Completion drive 2026-11-30](#completion-drive-2026-11-30). Every requirement with its status: [TRACEABILITY.md](TRACEABILITY.md). On 2026-12-01 typecheck, lint and 1071 unit tests (56 files) pass and all admin and API routes prerender; integration, E2E, the shop's part of the build and browser runs are missing. Migrations `20261129080000_gates7_10_enum_values`, `20261129090000_gates7_10`, `20261129100000_gates7_10_completion`, `20261130090000_teams_policies_vat`, `20261202090000_role_decisions` and `20261207090000_return_request_idempotency` (drafted 2026-12-07) are **written, not applied** by any recorded step (the database itself was not read on 2026-12-01). Gate 6: migration applied to dev; code built, acceptance pending. Details: [Implementation 2026-11-29](#implementation-2026-11-29-gates-710-and-release-1-gaps).

Client handover (2026-12-07): [HANDOVER.md](HANDOVER.md), with the checks run that day (typecheck, lint, unit 1179/1179 in 71 files, compile-only build exit 0; full build compiled, then stopped at `/brands/[slug]` page data with no database, by design).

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
| Address book (saved addresses) | ⏳ checkout prefills from the last order; managed address book in Gate 4. *Superseded (noted 2026-12-07): built, unverified; see the Gate 4 table, "Address book (WP4.5)"* | |
| Reservation expiry for unconfirmed orders | ⏳ Gate 4 (needs the job worker). *Superseded (noted 2026-12-07): built in Gate 6 per D-050 and D-047, unverified; see the Gate 4 table, "Reservation expiry for unconfirmed orders"* | |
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
| Conversion rate, net profit | ⛔ not tracked: no analytics; net profit needs formal accounts. Product ratings: 🟡 from approved reviews (2026-11-30) | |

## Gate 4: Order management, returns, payments, invoices 🟡 Built, acceptance pending (integration `oms.test.ts` 14/14 passed 2026-11-25; E2E not run)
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
| Address book (WP4.5) | ⏳ not built: checkout still prefills from the last order. *Later (noted 2026-12-07): built, unverified: `customers/address.service.ts`, `/account/addresses` (add, edit, default, delete), checkout offers saved addresses; table from the applied migration `20261011182637`. Only test: `storefront-account.spec.ts`, written, not run (TRACEABILITY P6.5)* | |
| Confirmation call queue page | ⏳ Gate 5 (with call logs); use the Pending filter. *Superseded (noted 2026-12-07): built in Gate 5: `/admin/orders/confirmations` (needs `support.view` and `orders.view`; logging calls needs `support.manage`; orders within the viewer's record scope), `getConfirmationQueue` in `support/call.service.ts`; states computed on page load from the call log, no scheduled job; retry after 60 min and 3 unreached attempts are code constants (`crm/rules.ts`), not settings; never cancels. Tests: `crm-rules.test.ts` (queue states, unit) and `crm.test.ts` "confirmation-call queue", which passed in run 2 on 2026-11-25 (the run's one failure was the Facebook identity test). `call.service.ts` has changed since, so a regression run is due (TRACEABILITY P7.2, P10.3)* | |
| Packing slip, invoice PDF file | ⏳ printable invoice page only. *Later (noted 2026-12-07): both built, unverified: `/admin/orders/[id]/packing-slip` (`orders.view`; tests `oms-extensions.test.ts` "packing slip data" and `admin-modules.spec.ts`, written, not run, TRACEABILITY P7.4) and `/admin/invoices/[id]/pdf` (with Bangla since D-083, TRACEABILITY P12.1)* | |
| Reservation expiry for unconfirmed orders | ⏳ needs the job worker (Gate 6). *Later (noted 2026-12-07): built in Gate 6 (D-050), unverified: `orders/reservation-expiry.ts` scheduled every 15 min (`jobs/scheduler.ts`), off until the owner switches it on in Settings → "Couriers and reservations" (hours 1–720, default 72; columns from the Gate 6 migration, applied to dev); the order is not cancelled (D-047) and staff can re-reserve. Test: `gate6.test.ts` "reservation expiry (D-050)", written, no run recorded* | |
| Settings UI for the return window | ⏳ `business_settings.returnWindowDays` (default 7). *Later (noted 2026-12-07): built, unverified: the "Return window (days after delivery)" field in Settings (business identity form, 0–365, audited; `settings/identity.service.ts`), used by `returns/return.service.ts`. The window rule is unit tested (`returns-rules.test.ts`); saving the setting has no test and the page has not been opened in a browser* | |

## Gate 5: CRM and call center 🟡 Built, acceptance pending (integration `crm.test.ts` 9/10: identity normalization defect; MVP 9 tests passed)
Scope (ROADMAP WP5.1–5.3, MVP 9, FR-CRM-01/02, SRS §9). Gaps resolved by decision: D-044 to D-048.

| Item | Status | Evidence |
|---|---|---|
| WP5.1 Customer 360: list/search (masked without `customers.pii`), profile, stats, merged timeline (orders, status, returns, notes, calls, tickets, tasks, leads, consent) | ✅ | unit `crm-rules.test.ts` (timeline); read-only smoke test on the shared DB (12 customers); integration `crm.test.ts` written, not run. *Clarified 2026-12-07: `crm.test.ts` (10 tests; the file is unchanged since commit `7ce35ab`, 2026-11-25 17:03, a minute before run 2 started) was run in run 2 on 2026-11-25 on the disposable test project: 9 passed, 1 failed (see "Integration run (2026-11-25)" and the Gate 5 verification log). The failure was "refuses an identity that already belongs to another customer" (a Facebook link without `https://`); `normalizeIdentity` was fixed afterwards and unit tested (`crm-rules.test.ts`), but the integration test has not been run again. The services have changed since, so a regression run is due. The "integration (written)" entries in the rows below are covered by the same run* |
| Tags, notes, extra identities (phone/email/Facebook) unique per business (no duplicate customers) | ✅ | unit (normalization); integration (written) |
| Consent per channel/purpose, opt-in marketing, append-only consent log; customer self-service in profile | ✅ | integration (written) |
| WP5.2 Leads NEW→CONTACTED→QUALIFIED→WON/LOST, phone dedup, won → one customer, assignment | ✅ | unit; integration (written) |
| Follow-up tasks with assignee, due date, in-app due/overdue reminders, links to customer/lead/order/ticket | ✅ | unit; integration (written) |
| WP5.3 Support tickets (staff + customer), SLA first response, internal notes, reopen on customer reply, assignment | ✅ | unit; integration (written, includes IDOR) |
| Call logs with dispositions, append-only, linked to customer by phone; CALL_BACK creates a follow-up | ✅ | unit; integration (written) |
| Confirmation-call queue integrated with Gate 4 (confirm via call, retry spacing, escalation, no auto-cancel) | ✅ | unit; read-only smoke test (3 pending orders queued) |
| **MVP 9** (agent assigns follow-up, opens ticket, logs call; masking; customer IDOR) | ⏳ **not accepted**: covered by `tests/integration/crm.test.ts`, which has not been run (no disposable database). *Clarified 2026-12-07: still not accepted. Against ROADMAP §3 item 9, run 2 (2026-11-25) passed the three MVP 9 tests (follow-up, ticket and call on the timeline; masking without `customers.pii`; permissions) and the ticket IDOR test ("shows a customer only their own tickets"). The last criterion, "a customer cannot read another customer's order", has no executed integration or browser test: it is covered by the unit test `security-customer-ownership.test.ts` (in-memory client) and by `storefront-account.spec.ts`, written, not run; the run `checkout.spec.ts` checks only the customer's own orders. Remaining: that order IDOR run, a regression run of `crm.test.ts`, and the owner's acceptance* | |
| Not in scope (not documented for Gate 5): duplicate merge, customer CSV export (Gate 7 reports), per-assignee record scoping, dialer, SMS/email reminders (Gate 6) | 💤 | |

## Release 1 modules
| Module | Gate | Status |
|---|---|---|
| Identity, staff roles, RBAC, audit service | 2 | ✅ (MFA ⏳ Gate 8) |
| Catalog: categories, attributes, products, variants, media, import/export | 2 | ✅ (collections ⏳ Gate 7, S3 ⛔) |
| Inventory ledger, reservations, purchasing | 3 | ✅ |
| Cart, wishlist, coupons, COD checkout | 3 | ✅ |
| OMS, manual Facebook/phone orders, returns, invoices, payments | 4 | 🟡 built, address book included; `oms.test.ts` passed 2026-11-25, E2E not run |
| CRM, tickets, call logs | 5 | 🟡 built; MVP 9 tests passed 2026-11-25, one other test failed (fixed in code, not run again); escalation and reply templates missing. *Superseded (noted 2026-12-07): escalation and reply templates were built in the completion drive, built but unverified; see "Completion drive 2026-11-30", item 2* |
| Couriers (manual) and messaging outbox | 6 | 🟡 built; migration `20261126090000_gate6_couriers_messaging` **applied** to dev (`migrate status`, 2026-11-29); acceptance pending; live providers ⛔ until credentials exist |
| Dashboard, reports, CMS, finance register | 7 | 🟡 built, unverified; needs the Gate 7–10 migrations |
| Security and release audit, staging, backups | 8 | 🟡 StaffScope, refunds, S3 driver, CI file and runbooks written; audit, drill and staging not run; MFA 💤 (D-059) |

## Implementation 2026-11-29: Gates 7–10 and Release 1 gaps
🟡 = code written and checked locally (types, lint, unit tests of the rules, compile-only build), **not verified** (no database, browser or provider run). Everything below that uses a new table works only after the three Gate 7–10 migrations are applied. Updated 2026-11-30.

| Area | State | Not done / blocked |
|---|---|---|
| Address book, track order, contact, content pages, collections, theme, reviews, bundles, restrictions, traceability, attribution | 🟡 | Restrictions per product and per category (inherited); tracking mode is editable until batch or serial records exist. Contact is a ticket, replies to guests are manual |
| Order assignment, risk flags, packing slip, refunds, PII and export audit, business identity | 🟡 | Partial fulfilment, split shipments and exchanges (PRD: later) |
| StaffScope (orders, leads, tasks, tickets, returns, invoices, shipments, calls, customers, warehouses, locations, dashboard and report totals, finance, COD statements, courier charges, message log) | 🟡 | Figures that cannot be limited to assigned records are hidden from assigned-only staff. Never run against data |
| Staff home: "Needs attention" queue for every role, module list for roles without reports, menu entries for own pages (My HR, My sales work) and for roles that may only approve, decide or request | 🟡 | Dashboard figures, product ratings and scope notices use records; not opened in a browser |
| Reports (7), exports, finance register, courier delivery targets, `METRICS.md` | 🟡 | Raw SQL never executed |
| Gate 8: S3 driver, image metadata stripping, CI workflow, backup script, `OPERATIONS.md`, `SECURITY_REVIEW.md` | 🟡 | Storage, CI and backup never executed; images uploaded before 2026-11-30 keep their metadata; MFA 💤 (D-059); staging ⛔ hosting |
| Couriers (Steadfast, Pathao, RedX), gateways (SSLCommerz, bKash), webhooks, integration settings | 🟡 UNCONFIGURED | Never called. Steadfast's API has a return request only; Pathao documents no cancel call, so staff record the cancellation. bKash notifications (signed SNS) built, no topic. Nagad, voice and accounting ⛔ no provider |
| Email (Resend), SMS (HTTP gateway), Meta inbox, campaigns, automation | 🟡 UNCONFIGURED, flags off | SMTP, inbound STOP, voice campaigns, Meta templates not built |
| Transfers (with batch and serial records), supplier bills, POS (cash only; shifts, receipts and receipt search, returns), wholesale (quotes by sales reps for their own dealers, hourly quote expiry) | 🟡 flags off | No POS card/wallet/offline (D-061) |
| Distribution, ledger (year-end close, opening balances), HR (own page, leave), production, import/LC | 🟡 flags off | No payroll or leave balances: no policy is documented |
| Approvals: chains, delegation, requests from purchase orders, leave, journal entries and commissions; the last decision runs the record's own service with the decider's permissions, and can be applied later by someone who may | 🟡 flag off | A record type named in `APPROVAL_REQUIRED_FOR` stays blocked until it is approved (D-065, built 2026-11-30). Refund payouts stay manual |
| Multi-business · supply chain | 💤 excluded · ⛔ no requirements (D-062) | |

Checks run on 2026-11-29: `tsc --noEmit` 0 errors · `eslint --max-warnings=0` 0 problems · unit files modules, env, order-transitions, csv: 75/75 · both migrations executed with all 12 existing ones in **in-memory** PostgreSQL 17.5 (PGlite), 44 constraint and trigger behaviours. Not run: full unit, integration, E2E, build, any provider, any real database.

Checks run on 2026-11-30 (Windows, no database: every connection string pointed at an unused local port): `next typegen` done · `tsc --noEmit` exit 0 · `eslint --max-warnings=0` exit 0 · `vitest run --project unit` exit 0, 320/320 in 36 files (34 new; `password.test.ts` now measures the longest event-loop pause, so it no longer fails on Windows timers) · `next build --experimental-build-mode compile` exit 0 (bundle only, no page generation). The third migration has not been executed anywhere, not even in memory. The three defects of the 2026-11-25 integration run are fixed in code but that suite was not run again. Not run: integration, E2E, full build (it reads the database), browser, any provider.

`wholesale.create` for Sales representative and Store admin: settled by existing policy, D-064. No migration was changed.

## Scope reconciliation 2026-11-30
Compared with PRD, SRS, Playbook, ROADMAP, GATE6_PLAN, ARCHITECTURE §6 and D-001 to D-063, by reading the documents and searching the code. A missing item means no implementation was found. Nothing was run against a database.

ROADMAP §2 counts a work package as done only when typecheck, lint, tests **and** build pass. By that rule:

| Phase | Release | Gate | Status |
|---|---|---|---|
| 0 | all | 0 Requirements | ✅ complete. The permission matrix is a draft and 17 decisions are Proposed |
| 1 | R1 | 1 Foundation | ✅ accepted 2026-10-11; regression run due |
| 2 | R1 | 2 Identity and catalog | ✅ accepted 2026-10-12, except product tags 🟡 and MFA 💤; regression run due |
| 2 | R1 | 3 Inventory and checkout | ✅ accepted 2026-10-12, except damaged-stock figure 🟡; regression run due |
| 3 | R1 | 4 OMS | 🟡 built, E2E not run; partial items below |
| 3 | R1 | 5 CRM | 🟡 built, not accepted; partial items below |
| 3 | R1 | 6 Couriers and messaging | 🟡 built, migration applied to dev, `gate6.test.ts` written but no run is recorded; live providers ⛔ |
| 3 | R1 | 7 Dashboard and launch | 🟡 built, never run on data; migrations not applied |
| 6 | R1 | 8 Security and release audit | 🟡 documents and code only; nothing executed |
| 4–5 | R2 | 9 Integrations, POS, wholesale | 🟡 built, flags off; live part ⛔ |
| 5 | R3 | 10 ERP | 🟡 built, flags off; supply chain ⛔, multi-business excluded |

**Partial: written requirement, incomplete code, no decision defers it** (as found; what was built since is in [Completion drive 2026-11-30](#completion-drive-2026-11-30))

| # | Requirement | What is missing | Needs a migration |
|---|---|---|---|
| 1 | Product tags (PRD §5) | the column exists; no editor, filter or storefront use | no |
| 2 | Ticket escalation and reply templates (PRD §10) | not built | yes |
| 3 | Configurable ticket SLA (PRD §10, D-044 Proposed) | fixed hours in code | yes |
| 4 | Payment notification; template language (PRD §11) | no payment event; staff edit English only (the sender can read other locales) | no |
| 5 | Partial payment rules (PRD §12) | not built; no rules are written | yes |
| 6 | Data retention (SRS §4, PRD §17) | no policy, no job | policy first |
| 7 | Audit correlation IDs (SRS §12) | the column is never filled | no |
| 8 | Core Web Vitals monitoring (PRD §17) | not built | no |
| 9 | Damaged/returned stock (PRD §8) | recorded as movements, no quantity shown | no |
| 10 | Invoice PDF (FR-INVOC-01) | printable page only, saved as PDF by the browser | no |
| 11 | Store credit (PRD §7) | outcome and credit note are recorded; no balance to spend. *Superseded by D-079 (2026-12-02): store credit is excluded, refunds go to the original payment method; nothing left to build* | yes (none since D-079) |
| 12 | Courier labels (FR-CUR-01) | the adapter has no label call | no |
| 13 | Campaign attribution (PRD §4 R2) | captured and shown per order; no report | no |
| 14 | Multi-branch finance reporting, purchase VAT (PRD §13, later) | ledger has no branch; purchase VAT is not tracked. *Later: purchase VAT built (D-072) and expenses by branch built (2026-12-01), both in migration `20261130090000_teams_policies_vat`, written, not applied; the ledger and purchases still carry no branch (TRACEABILITY P13.5)* | yes |
| 15 | Team scope (SRS §5, "where configured") | scope covers assigned records, warehouses and locations only | yes |
| 16 | Inbound STOP, SMTP, Meta templates (Gate 9) | not built | no |
| 17 | Tests (SRS §13, MVP 10, Gate 8) | no integration or E2E test covers Gates 7–10; the RBAC/IDOR suite is incomplete | no |

**Blocked:** Meta, courier APIs, SSLCommerz, bKash, SMS, email, S3 (credentials) · Nagad, voice, external accounting (no provider; ports only) · Pathao cancel call (none documented) · payroll, leave balances (no policy) · supply chain (no requirements, D-062) · staging, backup drill, rollback test (hosting) · everything on new tables (migrations).

**Deferred or excluded by document or decision:** MFA (D-059) · POS card, wallet, offline (D-061) · multi-business (D-001, D-062) · partial fulfilment, split shipments, linked exchanges (PRD §7) · bin locations (SRS §4) · upazila list (D-031) · dialer, duplicate-customer merge (Gate 5 scope) · Bangla and other localizations, extra themes (R3) · product comparison ("if enabled") · customer messages from automation rules (only tasks, notes, flags and tags).

**Flags and integrations (from code and `.env` names, no database read):** nothing in migrations, seeds or scripts enables a flag; while `feature_flags` does not exist, every flag reads as off. Release 3 cannot be switched on in production. `INTEGRATIONS_ENABLED` is unset, `EMAIL_PROVIDER=none`, `STORAGE_DRIVER=local`, and `.env` holds no provider credential. Rows in the database were not checked.

**Earlier gates:** all 12 earlier migrations are present and no migration was edited; the 15 migrations create the same 148 tables the schema declares; SRS §11 routes exist; Gate 6 jobs, ports and message events are present; unit tests of Gates 1–6 pass. Gate 6 behaviour changed on purpose: staff limited to assigned records no longer see COD statements or other orders' charges and messages. The draft matrix in ARCHITECTURE §6 gives Store admin less (payments, staff) than the code has since Gate 2; the owner has to sign off one of them.

**Before production:** (1) owner decisions: matrix sign-off, Proposed decisions, partial items 1–16: build or defer · (2) back up, then apply the three migrations to a disposable database first, then development (*as of 2026-12-07 six are pending: these three, `20261130090000_teams_policies_vat`, `20261202090000_role_decisions` and `20261207090000_return_request_idempotency`, written, not applied by any recorded step; see the header and HANDOVER §4B*) · (3) write the missing tests, run integration and E2E with a disposable database, fix what they find · (4) full build, browser pass at 360 px and desktop, Lighthouse accessibility ≥ 90 · (5) Gate 8: SECURITY_REVIEW checks, restricted database roles, dependency audit, remove the second lockfile · (6) staging, always-on worker host, S3 bucket, backup and restore drill, rollback test · (7) MFA or an accepted risk · (8) providers, one at a time in sandbox, only if wanted for launch.

## Completion drive 2026-11-30
Code for the partial items above. No migration was written, changed or applied; no database, provider or browser was used; every flag and integration stays off. **Built, awaiting verification** means: typecheck, lint, unit tests of the rules and a compile-only build pass, but the page and its queries have not run.

| # | Item | Result | Where |
|---|---|---|---|
| 1 | Product tags | built, awaiting verification | product editor, list filter, `/shop?tag=`, search, product page; `catalog/tags.ts` |
| 2 | Ticket escalation, reply templates | built, awaiting verification | `/admin/support/[id]`, `/admin/support/templates`; templates live in `notification_templates` and are never sent |
| 3 | Ticket SLA | built, awaiting verification; set by `SUPPORT_SLA_HOURS`. An owner screen needs a settings column (migration) | `crm/rules.ts` |
| 4 | Payment messages, template language | built, awaiting verification. English and Bangla; no Bangla text is invented, a missing one is sent in English | `/admin/messages/templates` |
| 5 | Partial payments | advance on COD orders built, awaiting verification, **off** (`ADVANCE_PAYMENTS_ENABLED`). 🟡 Who may ask for an advance, and online part payment, need an owner decision | order page; `payments/advance.*` |
| 6 | Data retention | job built, awaiting verification, **off** until a period is set. 🟡 The policy is the owner's; orders, payments, ledger, consent and audit records are never removed | `retention/*`, OPERATIONS §9 |
| 7 | Audit correlation IDs | built, awaiting verification | proxy, worker, audit log link, filter and CSV column |
| 8 | Core Web Vitals | built, awaiting verification; written to the log, not stored | `POST /api/vitals` |
| 9 | Damaged stock | built, awaiting verification | inventory tab and column |
| 10 | Invoice PDF | built, awaiting verification. 🟡 Text outside the built-in fonts (Bangla) is refused with a message; the printable page covers it. *Superseded by D-083 (2026-12-02): Noto Sans Bengali is embedded and shaped by `harfbuzzjs`; only letters neither font has are refused (TRACEABILITY P12.1)* | `/admin/invoices/[id]/pdf` |
| 11 | Store credit | 🟡 issued total shown on the customer; a balance to spend needs a ledger table (migration). *Superseded by D-079 (2026-12-02): excluded, refunds go to the original payment method; no ledger table or migration is planned* | customer page |
| 12 | Courier labels | our own label with a Code 128 barcode, awaiting verification; a courier's label needs its API | `/admin/couriers/[id]/label` |
| 13 | Campaign attribution report | built, awaiting verification (needs the Gate 7 migration) | `/admin/reports/attribution` |
| 14 | Branch finance, purchase VAT | 🟡 branch results report built, awaiting verification; expenses by branch and purchase VAT need columns (migration). *Later: both built (expenses by branch 2026-12-01, purchase VAT D-072); the migration is `20261130090000_teams_policies_vat`, written, not applied* | `/admin/accounts/reports/branch-results` |
| 15 | Team scope | 🟡 needs a table (migration). Assigned, warehouse and location limits were completed: the ledger and supplier bills are now closed to assigned-only staff | `features/guard.ts`, `accounting/access.ts` |
| 16 | Inbound STOP, SMTP, Meta templates | built, awaiting verification; live providers ⛔ | `/api/webhooks/sms/[provider]/inbound`, `integrations/email/smtp.ts`, channel inbox |
| 17 | Tests | unit tests added; `tests/integration/gate4-10-completion.test.ts` written, **not run**; 🟡 no browser tests for Gates 7–10 | `tests/` |

| Gate | Completed and locally verified | Implemented, awaiting database, browser or provider run | Partial | Blocked | Final status |
|---|---|---|---|---|---|
| 4 | rules of tags, advances, PDF, posting | items 1, 5, 9, 10 | store credit (11) (*superseded by D-079: excluded*) | – | Mostly complete |
| 5 | SLA, escalation and template rules | items 2, 3 | SLA screen | – | Mostly complete |
| 6 | message, label, STOP, SMTP rules | items 4, 12, 16 | – | couriers, SMS, email live | Mostly complete |
| 7 | report definitions, vitals rules | items 8, 13; dashboard, reports, content | team scope (15) | migrations | Mostly complete |
| 8 | correlation, retention rules | items 6, 7 | retention policy; security checks not executed | staging, backup drill, MFA decision | Partial: the audit itself has to be executed |
| 9 | template, webhook and POS rules | POS, wholesale, campaigns, inbox | team scope | all live providers | Mostly complete (flags off) |
| 10 | approval, year-end, branch rules | ledger, HR, production, import, approvals | item 14 | payroll policy, supply chain | Mostly complete (flags off, production blocked) |

### Release 2 and 3 pass (same day)
Built and locally checked (types, lint, unit tests, compile-only build); **not run on a database, in a browser or against a provider**. No migration, flag or credential was changed.

| Requirement | Result |
|---|---|
| Warehouse-aware purchasing and stock (PRD §4 R2, §8) | purchase orders choose the receiving warehouse; stock page and adjustments per warehouse. Only the main warehouse is offered while Transfers is off. Website, manual and wholesale orders still ship from the main one |
| Advanced purchasing, supplier management (PRD §4 R2) | drafts can be changed (stale forms refused, an earlier approval request becomes out of date); supplier page with received value, fill rate, on-time rate and delivery days |
| Warehouse scope on purchase orders (SRS §5) | list, detail, approval and supplier figures |
| Defects found and fixed in goods receipt | two receipts at once could exceed the order; the average cost counted one warehouse only; placing and cancelling were not guarded against a simultaneous change |
| Import approval workflow (PRD §14) | a draft import/export shipment can be sent through an approval chain; the last decision starts it |
| Reports of optional modules, location filter (PRD §15) | POS, wholesale and distribution, production, import/export; retail location filter on sales and products. Each exists only while its module is on |
| Automation triggers (PRD §11) | payment received, refund paid |
| Required approvals (D-065, PRD §14) | enforced inside the transaction of all five actions: place a purchase order, approve leave, post a manual journal entry, approve a commission, start a shipment. **Completed and locally verified** against the real service functions with a scripted client (pending, approved, rejected, edited, not required, module off); not run on a database |
| Stock ledger | warehouse filter and name while several warehouses are usable |
| Guard suite (SRS §13) | `tests/unit/route-guards.test.ts`: every admin page, action and route handler authenticates, every page of a flagged module checks its switch, the public route handlers are a fixed list. Which permission each one needs is still checked only by the services and the unrun integration tests |
| Browser tests for Gates 4–10 | `tests/e2e/gates4-10.spec.ts` written, **not run** |

Remaining, with the exact dependency:

| Item | Depends on |
|---|---|
| Spending store credit; team scope; purchase VAT; expenses by branch; owner screens for SLA, advances, approvals and retention | a new migration (VAT also on a tax policy). *Later: spending store credit is excluded (D-079); team scope, purchase VAT (D-072) and expenses by branch are built, in migration `20261130090000_teams_policies_vat`, written, not applied; SLA targets have a policy screen (D-069, Proposed)* |
| Payroll, leave balances; automatic ledger posting of write-offs, till differences, landed cost, overhead, commissions, courier charges and wholesale adjustments; who may ask for an advance; retention periods; closing a purchase order short; which chain a required approval must use | owner decisions |
| Supply chain | requirements (D-062) |
| Bangla text in the invoice PDF | a licensed Bangla font and a text-shaping library. *Superseded by D-083 (2026-12-02): built with Noto Sans Bengali (SIL OFL 1.1) and `harfbuzzjs`* |
| Couriers, gateways, SMS, email, Meta, voice, Nagad, external accounting, S3 | accounts and credentials (Nagad, voice and accounting also documentation) |
| Everything on Gate 7–10 tables | the three unapplied migrations |
| Integration, browser, full build, security checks, backup drill, staging | a disposable database and hosting |

## Teams, policies and security 2026-12-01
Where this differs from the sections above, this one is current (items 14 and 15 and the "team scope" rows). "Unit tested" means the real services on an in-memory client: no database, browser or provider was used. Nothing was applied, switched on or configured.

| Item | Result | Where |
|---|---|---|
| Team scope in lists, details, totals, exports and reports | unit tested; needs the migration | `identity/scope.ts`, `team-scope.test.ts` |
| Team management and team limit (D-067) | unit tested; needs the migration; not opened in a browser | `/admin/staff/teams`, Staff → Record limits, `staff-teams.test.ts` |
| Defect fixed: saving limits removed a team limit | regression tests | `staff/scope-actions.ts`, `identity/scope.ts` |
| Expenses by branch: record, filter, CSV with branch column and audited branch | unit tested; needs the migration | `finance-export.test.ts`, `security-medium-low.test.ts` |
| Policies: VAT on purchases, payroll, leave, ledger posting | 🟡 can be entered and checked, **cannot be switched on**: no calculation is built, and no rate or rule is set. Access unit tested (D-068) | `/admin/settings/policies`, `policy-security.test.ts` |
| Medium and Low audit findings | M1, M2 and M4–M17 and the Low findings have regression tests; M3 is not identifiable from the repository | `security-*.test.ts` |
| Permission matrix | documented as enforced and compared with the code by a test; the owner has to settle the differences with the draft | ARCHITECTURE §6, `permission-matrix.test.ts` |
| PostgreSQL integration, browser checks (with wholesale confirmation) | ⛔ not run: they apply every pending migration to the test database and empty it, which needs the owner's approval; `pg_dump` for the backup is not installed here | |

Checks on 2026-12-01: `tsc --noEmit` exit 0 · `eslint --max-warnings=0` exit 0 · `vitest run --project unit` 1015/1015, 53 files. Flags and integrations were not changed.

### Requirements audit (same day)
115 requirements: 37 complete, 10 partial, 1 missing, 63 blocked (45 on a database or browser run, 7 credentials, 7 owner decisions, 4 hosting), 4 not applicable. Details, module layers, workflows and the structural scan: [TRACEABILITY.md](TRACEABILITY.md).

| Fixed | Test |
|---|---|
| `admin/[...slug]`: an empty `generateStaticParams` failed every production build since the last module left "planned" | `route-guards.test.ts`, build |
| Moving product images and uploading content images were not audited | `media-audit.test.ts` |
| Browser-test database: same isolation guard as the integration one, and prepared without pnpm's shim (failed on Windows) | `test-db-guard.test.ts` |
| CI: production build and browser job (MVP 13), never executed | – |
| SRS §13 tests of webhooks, timeouts, opt-out, refunds, credit, bills, ledger, production | `provider-contracts.test.ts`, `money-stock-rules.test.ts` |

Checks after it: unit 1071/1071, 56 files · `tsc` exit 0 · `eslint` exit 0 · `pnpm build` with no database reachable: compiled and type checked, **stopped at page data** (`/brands/[slug]` reads the catalog, README) · the same build limited to admin and API routes (compile, then generate): 173/173 prerendered. The shop and account pages were not prerendered.

### Completion pass 2026-12-02
No database, browser or provider was used; nothing was applied, switched on, committed or configured.

| Item | Result | Where |
|---|---|---|
| S10.2 request ceiling per provider, `Retry-After` | built, unit tested | `integrations/rate-limit.ts`, `provider-rate-limit.test.ts` |
| P10.4 owner-set ticket SLA (D-069) | built, unit tested; needs migration `20261130090000` | Settings → Policies, `support-sla-policy.test.ts` |
| S15.1 API contracts | written from the code, kept complete by a test | `API.md`, `api-contracts.test.ts` |
| P17.12 Firefox, WebKit, 360 px | configured, never run | `playwright.config.ts`, CI |
| Security checklist: git history for credentials, raw HTML sinks | done, nothing found | SECURITY_REVIEW §5, §7 |
| Production build, unreachable database | compiled and type checked; stopped at page data for `/brands/[slug]` (`DatabaseNotReachable`), by design | |

115 requirements: **39 complete, 3 partial, 1 missing, 68 blocked** (45 on a database or browser run, 12 owner decisions, 7 credentials, 4 hosting), 4 not applicable. Several partial rows became owner decisions after the PRD, SRS §14 and decisions were read again: P2.4, P7.7, P12.3, P17.9, S5.2.

Checks: `tsc --noEmit` exit 0 · `eslint --max-warnings=0` exit 0 · `vitest run --project unit` 1114/1114, 59 files.

### Owner decisions implemented 2026-12-02 (D-071 to D-083)
No database, browser or provider was used; nothing was applied, switched on, committed or configured.

| Decision | Built | Tests |
|---|---|---|
| D-071 roles, export verb | attendance and supplier-bill CSVs need `reports.export`; HR role gains it | `role-decisions.test.ts` |
| D-072 VAT on purchases | policy terms on the order, VAT per receipt, non-recoverable VAT in stock cost, PO page card | `purchase-vat-rules.test.ts` |
| D-073 ledger posting | six postings by policy, off until validated and switched on; courier charges refused | `ledger-policy-posting.test.ts` |
| D-074 advances | `payments.advance` for owner, Store admin, Order agent | `role-decisions.test.ts` |
| D-075 leave balances | calculation, checks on request and approval, balance card | `leave-balance-rules.test.ts`, `leave-balance-service.test.ts` |
| D-077 location limits | purchases, COD statements, ledger, bills, import/export closed | `location-limit.test.ts`, `finance-export.test.ts` |
| D-079 store credit | outcome refused, refund to the original method | `security-medium-low.test.ts` |
| D-080 comparison | `/compare`, product page button, admin page; module off | `compare.test.ts` |
| D-082 retention | job scope pinned | `retention-scope.test.ts` |
| D-076, D-078, D-081 | out of Release 1 / BD and English; recorded | – |
| D-083 Bangla PDF | built the same day: embedded Noto Sans Bengali shaped by `harfbuzzjs`, ActualText; rendered with MuPDF and checked by eye | `invoice-pdf-bangla.test.ts` |
| D-073 follow-up | stock adjustments that remove stock now carry the average unit cost, so write-offs can be posted | `decisions-2026-12.test.ts` (integration, not run) |

New migration `20261202090000_role_decisions` (additive: appends two permission keys to system roles), written, **not applied**.

115 requirements: **44 complete, 1 partial, 0 missing, 66 blocked** (51 database or browser run, 7 credentials, 4 hosting, 4 owner input), 4 not applicable.

Checks: `next typegen` · `tsc --noEmit` exit 0 · `eslint --max-warnings=0` exit 0 · unit 1164/1164, 68 files · `next build` with an unreachable database: compiled and type checked, stopped collecting page data (shop pages are prerendered from the catalog, by design).

### Database tests for Gates 7–10, written 2026-12-02 (not run)
`tests/integration/pos.test.ts`, `wholesale.test.ts`, `distribution.test.ts`, `production.test.ts`, `trade.test.ts` and `decisions-2026-12.test.ts`, about 129 cases against the real services. Type checked and linted only.

Defects found while writing them, fixed:
| Where | Defect | Fix |
|---|---|---|
| `wholesale/order.service.ts` `convertQuote` | an assigned-only manager could convert any quote into an order and credit charge, unlike every other wholesale change | `assertBusinessWide` |
| `pos/sale.service.ts` | a sale sent as "card" was silently stored as cash (D-061 is cash only) | any other method is refused |
| `trade/trade.service.ts` preview | landed cost was split in SKU order but applied in variant order: on a rounding tie one minor unit could land on another line than shown | preview splits in the apply order |
| `production/production.service.ts` consumption | material cost read without the cost lock goods receipts take | `lockVariantCost`, in variant order |
| `inventory/inventory.service.ts` | stock taken out by an adjustment had no unit cost, so a write-off could never be posted (D-073) | records the average cost |
| `distribution/commission.service.ts` | comment said paid entries are never changed; they are reversed when the order is cancelled or returned | comment corrected |

Open, not changed (no documented rule): an inactive sales rep still earns on orders their quotes won. Closed since: work orders now choose warehouses as purchases do (D-084); a repeated wholesale payment answers from the order's current payment status (see 2026-12-03 below).

### Verification levels (2026-12-02)
| Level | What |
|---|---|
| Statically verified | `next typegen`, `tsc --noEmit` exit 0, `eslint --max-warnings=0` exit 0; production build compiled and type checked, stopped at page data without a database (by design) |
| Unit tested (in-memory client, no database) | 1164/1164 in 68 files, every service changed this day |
| Checked by eye | the Bangla invoice PDF, rendered with MuPDF |
| Integration tested | **nothing since 2026-11-25** (Gates 1–5); all Gate 6–10 and 2026-12-02 database tests are written and unrun |
| Browser tested | **nothing since October** (Gates 1–3 storefront and admin shell) |

115 requirements: **44 complete, 0 partial, 0 missing, 67 blocked** (52 database or browser run, 7 credentials, 4 hosting, 4 owner input), 4 not applicable.

### Fixes and test review, 2026-12-03 to 2026-12-06 (nothing run against a database or browser)
No database was connected, no migration applied, no provider or host contacted; nothing committed.

| Item | Tests executed | Database / browser tests | Review (recorded separately, not evidence) |
|---|---|---|---|
| Bundles carry every component's restrictions (P5.5, S3.1) in checkout, manual and wholesale orders, returns and the product notice | unit `bundle-restrictions.test.ts` | `catalog-extensions.test.ts`: written but not run | `catalog/restriction.service.ts` and every caller |
| Webhook processing lease (D-085): one processor per event, retry only after 5 minutes, only the claim holder closes it | unit `webhook-claim.test.ts` | – | `webhooks/webhook.service.ts` |
| Refund guard: any closed refund (SUCCEEDED, FAILED, CANCELLED) is final; migration `20261202090000_role_decisions` **written, not applied** | – | `oms-extensions.test.ts` (FAILED → PENDING refused): written but not run | the only writer changes PENDING rows only |
| Repeated wholesale payment, also two at the same moment: one ledger entry per key, answer from the order's current status | – | `wholesale.test.ts` (concurrent case added 2026-12-06): written but not run | locks order then account; key checked under the lock |
| D-084 production warehouses as purchases | – | `production.test.ts`: written but not run | `production.service.ts` `createWorkOrder` |
| Database tests `finance-reports`, `oms-extensions`, `catalog-extensions`, `wholesale`, `production` | – | written but not run | checked against the services; weak checks fixed (a missing figure counted as zero, `expect` inside an `if` that could be skipped); every table exists in a migration; reset per file; env and flags restored; uploads go to a temp folder; no network |
| Admin browser spec (order search, bulk status, packing slip, integrations page, drawer and pages at 360 px, `/api/vitals`) | – | `tests/e2e/admin-modules.spec.ts` (2026-12-06): written but not run | type checked and linted |

Noted, not changed: a webhook event of a kind that is never processed (bKash subscription notices) still has its attempt counter raised once; the retry job never selects those kinds, so nothing is retried. Tests that change a staff member's scope rely on React `cache()` not holding values outside a request, as the older integration files do.

Checks 2026-12-06: `next typegen` + `tsc --noEmit` exit 0 · `eslint --max-warnings=0` exit 0 · unit 1174/1174, 70 files · `pnpm build:offline`: compiled and type checked, stopped collecting page data for `/brands/[slug]` (no database, by design).

| Level | What |
|---|---|
| Integration tested | still **nothing since 2026-11-25** |
| Browser tested | still **nothing since October** |

115 requirements unchanged: **44 complete, 67 blocked** (52 database or browser run, 7 credentials, 4 hosting, 4 owner input), 4 not applicable. Written tests do not change a status.

### Review of the remaining test files, 2026-12-06 (later the same day; nothing run against a database or browser)
Reviewed against the services and pages: `pos`, `trade`, `distribution`, `content-people`, `decisions-2026-12`, `gate6` and `gate4-10-completion` (integration) and `storefront-account.spec.ts` (browser). Every mapped database and browser test file has now been reviewed. All of them are **written but not run**, and the review is not evidence.

| Kind | Changes |
|---|---|
| Browser spec would have failed as written | `storefront-account.spec.ts`: three selectors matched two elements ("Open order" icon link, "SEO title", the footer's "Email address"); it asserted a return success message that unmounts with its form. `checkout.spec.ts` had the same order-link selector. All fixed |
| Checks that could not fail | the second-booking test never reached ALREADY_BOOKED; the remittance difference was checked by a copy of the CHECK formula; the reply-template check counted a fixed-length list; the advance permission test used the wrong permission; the delivery permission test never reached `couriers.manage`; the branch report ran on an empty ledger; `> 0` and `every` checks on empty lists; `.rejects.toThrow()` without a reason; the storefront overflow check could not see content clipped inside `<main>`. Each now has an exact value or reason |
| Missing negative cases | attendance CSV without `reports.export` (decisions-2026-12); a phone number really stored and not exported (content-people) |
| Isolation | `.env` switches (scheduler job count, advance flags) and cleanups now in `finally`; feature flags upserted per test in decisions-2026-12 |
| Code defects fixed | `campaign.service` and `automation.service`: two saves with the same name at once gave a raw database error, now a field error. `pos/sale.service` `returnSale`: a repeat of a till return that went through was refused as "shift closed" after the shift closed; it now answers with the earlier return (case added to `pos.test.ts`) |

Found and not changed (need a decision or a migration): a till return with a zero refund has no idempotency record, so a double submit returns twice (needs a key column on returns: migration; fix drafted 2026-12-07, see below); an Order agent can take an advance but not take it back (`payments.record`); a corrective COD statement records the courier charge again; tests in several files depend on running in file order.

Follow-ups fixed afterwards (2026-12-07): `automation.service` `setAutomationRuleActive` now takes a transaction advisory lock per business and event before counting, so two simultaneous switch-ons cannot pass the 25-active-rules cap. `trade.service` `listExpiringLcs` now lists LCs still to expire first (soonest first, up to 200), then the most recently expired (up to 50), so long-expired LCs cannot push upcoming ones off the list; `trade.test.ts` asserts the order. Both are **written but not run** against a database. Checks after this change: `pnpm typecheck` exit 0 · `pnpm lint` exit 0 · `pnpm test` (unit) 1174/1174, 70 files.

Till return with nothing to refund (2026-12-07): the request key lived only on the refund row, which is not written when the refund is zero (payment already refunded another way, or a free line), so a repeat of the same form recorded and restocked the return again while units were left. Migration `20261207090000_return_request_idempotency` (additive: nullable `return_requests."idempotencyKey"` with a unique index; existing rows stay NULL, no backfill) is **drafted, not applied**. `pos/sale.service` `returnSale` now stores the key on the return, both repeat checks (before and under the shift and order locks) look for the return first and then for the refund (till returns recorded before), and a unique-key conflict on that index only (`return_requests_idempotencyKey_key`, matched by `lib/db/unique.ts` `isUniqueViolationOn`; every other unique-key error is re-thrown unchanged) re-reads the recorded return and answers "already recorded". `pos.test.ts`: new case (two copies at once, then a third: one return, one restock, one audit entry, no refund) and the older-return fallback; **written but not run**. Return and refund behaviour is otherwise unchanged. Unit test `unique-violation.test.ts` covers the index match (named index; fields and table when unnamed) and the non-matches (the return number, the refund key, other codes, errors that do not name the key). TRACEABILITY S4.1 now counts 18 migrations, 6 not applied. Checks: `pnpm typecheck` exit 0 · `pnpm lint` exit 0 · `pnpm test` (unit) 1179/1179, 71 files. Requirements unchanged: **44 complete, 67 blocked, 4 not applicable**.

Checks: `pnpm typecheck` exit 0 · `pnpm lint` exit 0 · `pnpm test` (unit) 1174/1174, 70 files. Requirements unchanged: **44 complete, 67 blocked, 4 not applicable**.

## Release 2 / 3
(Built, flags off, not accepted; see above.) POS, wholesale, live couriers/payments/SMS/Meta, multi-warehouse (R2) and dealers, SR, accounting ledger, production, import/LC, HR, approvals (R3): 💤 deferred. They are not navigable and their URLs return 404.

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
| Integration tests (`tests/integration/oms.test.ts`, 14 tests) | ✅ **14 passed, 0 failed, 0 skipped** (run 2, 2026-11-25, disposable test project; see "Integration run") |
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
| Integration `tests/integration/crm.test.ts` (10 tests, incl. MVP 9) | ❌ **9 passed, 1 failed, 0 skipped** (run 2). The 3 MVP 9 tests passed. Failure: "refuses an identity that already belongs to another customer": `normalizeIdentity` rejects Facebook links without `https://` (e.g. `facebook.com/Salma.Shop/`), so it raises ValidationError instead of ConflictError. **Code defect**, fix pending approval |
| E2E | ⛔ not run (needs `E2E_DATABASE_URL`, a separate `*_e2e` database; the Playwright web server also calls `pnpm`, which is not installed here) |

## Integration run (2026-11-25, disposable Supabase test project)
Setup: `TEST_DATABASE_URL` points at database `luxe_ecom_test` in a **separate Supabase project** (different project ref and region from `DATABASE_URL`). `tests/support/test-db-guard.ts` refuses any other target: the name must end in `_test`, it must not be the same server and database as `DATABASE_URL`, and it must be a different Supabase project. It is checked by `prepare-test-db.ts`, by `integration-setup.ts`, and by `resetDatabase()` via `current_database()`. All 11 migrations applied with `prisma migrate deploy`; database → schema diff empty. A read-only snapshot of the development database (migrations, users, customers, orders, products, audit logs, tables) was identical before and after.

Run 1 (16:00–16:17, setup hook timeout 120 s): 21 passed, 0 failed, 76 skipped. All 76 skips came from `beforeAll` timeouts: each query to the test project (ap-southeast-2) takes about 260 ms, and setup is hundreds of sequential queries.

**Run 2 (17:04:45–17:48:40, one process, files serial, setup hook timeout 600 s, per-test timeout 120 s). JSON report: `run2.json`:**

| File | Passed | Failed | Skipped |
|---|---|---|---|
| oms (**Gate 4**) | 14 | 0 | 0 |
| crm (**Gate 5**) | 9 | 1 | 0 |
| foundation | 5 | 0 | 0 |
| identity | 16 | 0 | 0 |
| catalog | 20 | 1 | 0 |
| catalog-csv | 8 | 0 | 0 |
| commerce | 14 | 1 | 0 |
| content-reports | 8 | 0 | 0 |
| **Total (97)** | **94** | **3** | **0** |

Failures (diagnosis; fixes await owner approval):
1. **crm › refuses an identity that already belongs to another customer**: `expected ValidationError: Enter a Facebook profile… to be an instance of ConflictError`. **Code defect (Gate 5):** `normalizeIdentity` only strips the Facebook prefix when the link has `http(s)://`; `facebook.com/…`, `www.facebook.com/…` and `m.facebook.com/…` are rejected.
2. **catalog › duplicates as a draft with suffixed SKUs**: `Foreign key constraint violated on the constraint: variant_option_values_variantId_fkey` in `tx.productVariant.create()` (product.service.ts:606). **Existing code weakness exposed by latency:** `duplicateProduct` uses Prisma's default 5 s interactive-transaction timeout (unchanged since the first commit; other product writes use `HEAVY_TRANSACTION`). The test took 9.7 s, so the transaction was closed mid-write. Not caused by Gates 4–5.
3. **commerce › never oversells: 10 concurrent checkouts for 3 units**: exactly 3 orders were created (no oversell), but one rejected checkout raised a raw `PrismaClientKnownRequestError` instead of `CheckoutError` (the error code is not in the report). **Most likely a test-environment/connection issue:** 10 concurrent transactions share a pool of 3 connections (`DB_POOL_MAX=3` in integration-setup) at about 260 ms per query, so a transaction can exceed `maxWait` (10 s). It shows that pool exhaustion surfaces as an unhandled error rather than a friendly message. To be confirmed by logging the error code.

Side effect found: the content-reports test writes an upload into the project's real `storage/uploads/` (a 33-byte PNG, 17:26), because tests use the same `STORAGE_LOCAL_DIR` as development. Not referenced by the dev database; left in place pending approval.
