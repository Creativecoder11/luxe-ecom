# Unblocking plan

Written 2026-12-02, updated 2026-12-06, for the 67 requirements that are BLOCKED in [TRACEABILITY.md](TRACEABILITY.md). Every blocked requirement is built in code; what remains is outside the codebase. Group A (locally fixable) is empty: missing test coverage, scripts and tooling found on 2026-12-02 were added the same day (`pnpm build:offline`, `pnpm verify:test-db`, OPERATIONS §10), and the last missing test file, `tests/e2e/admin-modules.spec.ts`, was written 2026-12-06.

Every database and browser test named below is written but not run. Every one of them has been reviewed (STATUS, 2026-12-03 to 2026-12-06, last section "Review of the remaining test files"); review is not evidence until the required approved test run is completed. Open findings of that review needing a decision or a migration are listed there.

Approvals are listed in the order they unblock the most, at the end.

## B. Database access and migrations (39)
**Blocker for all:** no run on a PostgreSQL database with every migration applied. The only isolated database is `TEST_DATABASE_URL` (separate Supabase project, `luxe_ecom_test`, passes `test-db-guard.ts`); its contents are unknown until the read-only check.
**Resolution, for all:** approvals 1 and 2 below; then `pnpm test:integration` (applies every pending migration to the test database only, then empties it per file). **Local:** no, needs approval. **External dependency:** none beyond the test project.

| ID | Implemented | Verification once approved |
|---|---|---|
| P2.2 | website, manual, POS, wholesale orders on one ledger | `oms`, `pos`, `wholesale` |
| P2.3 | modules switch off without breaking ordering | `gate4-10-completion` (modules on and off), every flagged file's "module off" case |
| P5.3 | bundles, price lists | `catalog-extensions`, `wholesale` |
| P5.5 | restrictions in checkout, manual, wholesale, returns | `catalog-extensions` |
| P5.7 | batch, expiry, serial, warranty | `catalog-extensions` |
| P7.3 | risk flags | `oms-extensions` |
| P8.1 | on hand, reserved, available, damaged | `oms-extensions`, `gate4-10-completion` |
| P8.3 | supplier performance, warehouses, transfers | `gate4-10-completion`, `oms-extensions` |
| P8.4 | no overselling, release on cancel/expiry | `commerce` (10 buyers), `gate6` |
| P9.1 | courier adapters, manual booking | `gate6` |
| P9.3 | stuck parcels, RTO, SLA, carrier rates | `gate6` |
| P9.5 | carrier reconciliation | `gate6` |
| P10.4 | SLA by owner policy | `decisions-2026-12` |
| P11.2 | templates, triggers, retry, delivery log | `gate6`, `gate4-10-completion` |
| P11.4 | automation builder | `content-people` |
| P12.3 | advance on COD, posting rules | `gate4-10-completion`, `decisions-2026-12` |
| P12.4 | refunds with limits | `oms-extensions` |
| P12.6 | POS | `pos` |
| P12.7 | wholesale price lists, limits, credit | `wholesale` |
| P12.8 | dealers, distribution, reps | `distribution` |
| P13.1 | COD register, expenses, purchase cost, metrics | `finance-reports` |
| P13.2 | chart, journals, AR/AP, bank, period close | `finance-reports` |
| P13.4 | VAT on purchases | `decisions-2026-12` |
| P13.5 | branch reporting | `finance-reports`, `gate4-10-completion` |
| P13.6 | automatic posting by policy | `decisions-2026-12`, `production` |
| P14.1 | employees, teams, attendance, leave | `content-people` |
| P14.2 | leave balances | `decisions-2026-12` |
| P14.4 | BOM, work orders | `production` |
| P14.5 | import/export, LC, landed cost | `trade` |
| P14.6 | approval chains | `gate4-10-completion`, `content-people` |
| P15.2 | reports | `finance-reports` (every definition's SQL) |
| P15.3 | report filters | `finance-reports` (every filter) |
| S2.1 | outbox, idempotent handlers, worker | `foundation`, `gate6`, `gate4-10-completion` |
| S3.1 | restrictions by category or product | `catalog-extensions` |
| S4.1 | entities, keys, indexes; migrations apply | `prisma migrate deploy` on the test database, then `prisma migrate diff` database → schema must be empty |
| S5.3 | scope by branch, assigned, warehouse, team | `content-people`, `gate4-10-completion`, `location-limit` cases in `decisions-2026-12` |
| S5.4 | location limits | `decisions-2026-12`, `trade` |
| S12.2 | correlation ids | `gate4-10-completion` |
| S13.1 | the SRS §13 test matrix | all of the above |

## C. Browser and E2E infrastructure (13)
**Blocker for all:** `E2E_DATABASE_URL` points at `localhost`, and this machine has no PostgreSQL; Firefox and WebKit are not installed for Playwright. A full production build also needs that database (S15.2).
**Resolution:** approval 3 below: an `_e2e` database in the separate test project (created by the owner, URL set by the owner), then `pnpm exec playwright install chromium firefox webkit` and `E2E_BROWSERS=all pnpm test:e2e`, which migrates and seeds the `_e2e` database, runs `pnpm build` (the full production build) and every browser project. **Local alternative:** a PostgreSQL 17 installed on this machine (also gives `pg_dump` for P17.6). **External dependency:** none beyond the test project.

| ID | Implemented | Verification once approved |
|---|---|---|
| P5.4 | brands, collections, tags, reviews, search | `catalog.spec`, `catalog-extensions` (database) |
| P6.2 | themes, pages, comparison (off) | `storefront-account.spec` |
| P6.5 | address book | `storefront-account.spec` |
| P6.7 | order list, timeline, cancel, return, support, preferences | `storefront-account.spec` |
| P6.8 | slugs, sitemap, canonical, legal and contact pages | `storefront.spec`, `storefront-account.spec` |
| P6.9 | accessibility | `storefront-account.spec` and `admin-modules.spec` at 360 px (headings, labels, alt, overflow, focus). Lighthouse is a separate manual pass on staging |
| P7.4 | picking and packing | `admin-modules.spec` (packing slip) |
| P16.1 | responsive admin, search, bulk actions | `admin-modules.spec` |
| P16.2 | integration settings with manual fallback | `admin-modules.spec` |
| P17.10 | Core Web Vitals collected | `admin-modules.spec` (`/api/vitals`), then the log on staging |
| P17.12 | cross-browser | `E2E_BROWSERS=all` |
| S12.1 | CSRF, XSS, uploads, IDOR checklist | browser specs plus SECURITY_REVIEW items "verify tomorrow" on staging |
| S15.2 | production build passes | `pnpm build` inside `pnpm test:e2e` (against the `_e2e` database); `pnpm build:offline` until then |

## D. Third-party credentials and providers (7)
**Blocker:** no contract or credentials. Code is complete and tested with mocked HTTP (`provider-contracts.test.ts`, `provider-rate-limit.test.ts`, `bkash-webhook.test.ts`, `messaging-rules.test.ts`); providers stay UNCONFIGURED (D-055). Mocked tests prove the code's side of the contract only, not the provider's. **Local:** no.

| ID | Needed from the owner | Then |
|---|---|---|
| P9.2 | Steadfast, Pathao, RedX API credentials (sandbox first) and webhook secrets | set the variables in `.env.example`, Settings → Integrations → check, `INTEGRATIONS_ENABLED=true` on staging, book one parcel |
| P11.1 | an SMS gateway contract (API URL, key, sender id) and an email provider (Resend key or SMTP) | the same, send to a test number and address |
| P11.3 | as P11.1, plus an approved sender id for bulk SMS | switch Campaigns on, send to a consenting test audience, check opt-out |
| P12.5 | SSLCommerz and bKash merchant credentials; Nagad documentation | sandbox payment, webhook, refund |
| S15.4 | a voice provider, and the legal check for autocalls | nothing is built beyond the port until then |
| S15.5 | an external accounting provider | the port exists |
| S15.6 | an approved Meta app (Messenger/WhatsApp) | webhook verification and one template message |

## E. Hosting and production environment (4)
**Local:** no. **Needed:** a hosting account and a staging environment.

| ID | Action | Verification |
|---|---|---|
| P17.6 | backups on the host; `pg_dump` matching the server version on the machine that runs `scripts/backup-db.ps1` | `scripts/restore-drill.md` once, into a scratch database |
| P17.7 | log shipping and alert rules on the host (OPERATIONS §6) | trigger one alert |
| S12.3 | push the branch to GitHub so `.github/workflows/ci.yml` runs (it uses throwaway service databases only) | green CI run |
| S12.4 | a staging environment and the release steps of OPERATIONS §4 | one release and one rollback on staging |

## F. Business decisions or missing requirements (4)
| ID | Exact decision needed |
|---|---|
| P2.4 | Which country or currency, after Bangladesh and BDT, and when (SRS §14 "supported countries"). Nothing to build until named |
| P14.3 | How pay is calculated (salary basis per employee, allowances, deductions, tax, pay period, approval), for which release. PRD §4 excludes payroll from Release 1 |
| P17.9 | Which language after English, for which release (SRS §14 "localization") |
| S15.3 | What "supply chain" covers (PRD/SRS name it only): processes, screens, reports |

Open questions that do not block a requirement: should an inactive sales rep keep earning on orders their quotes already won (the code says yes)?

## Approvals, in order
1. **Read-only check of the test database**: `pnpm verify:test-db` (one READ ONLY transaction on `TEST_DATABASE_URL`, rolled back; prints no credentials). Unblocks the backup decision.
2. **Integration run**: `pnpm test:integration`: applies every pending migration (`20261129080000_gates7_10_enum_values`, `20261129090000_gates7_10`, `20261129100000_gates7_10_completion`, `20261130090000_teams_policies_vat`, `20261202090000_role_decisions`, which also tightens the refund guard, and `20261207090000_return_request_idempotency`, drafted 2026-12-07, **not applied**: one nullable unique column `return_requests."idempotencyKey"`) to `luxe_ecom_test` and empties it. It also runs the new `pos.test.ts` case for a till return with nothing to refund sent twice (written but not run). Unblocks group B (39). If step 1 shows data worth keeping, a dump first (needs `pg_dump`).
3. **Browser run**: the owner creates an `_e2e` database in the test project and sets `E2E_DATABASE_URL`; then approve installing Firefox and WebKit for Playwright and `E2E_BROWSERS=all pnpm test:e2e`. Unblocks group C (13).
4. **Push to GitHub** so CI runs (S12.3), and commits.
5. **Provider credentials** (group D), sandbox first.
6. **Hosting and staging** (group E).
7. **Decisions** (group F).
8. Later and separately: migrations on the development database (six pending, including `20261207090000_return_request_idempotency`; `prisma migrate deploy` applies all of them in order, not one alone); production.
