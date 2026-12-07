# Client handover

Prepared 2026-12-07. This is the entry point for the client. It links to the detailed documents instead of repeating them; where they differ, [STATUS.md](STATUS.md) and [TRACEABILITY.md](TRACEABILITY.md) are current.

## 1. What is delivered
A unified commerce platform (Next.js, PostgreSQL through Prisma): storefront, customer account, and an admin console for catalog, inventory, purchasing, orders, returns, invoices, payments, CRM and support, couriers and messaging, reports and content (Release 1); POS, wholesale, integrations, multi-warehouse (Release 2); distribution, ledger, HR, production, import/export and approvals (Release 3). Release 2 and 3 modules are behind feature flags that are **off**; every third-party integration is **UNCONFIGURED** until credentials are supplied.

Requirements come from [PRD.md](PRD.md) and [SRS.md](SRS.md); every requirement is mapped to code and evidence in [TRACEABILITY.md](TRACEABILITY.md).

## 2. Status in plain terms
Counts from TRACEABILITY (115 requirements). A requirement is never counted as done because code or a test was written.

| Status | Count | Meaning |
|---|---|---|
| Verified | 44 | implemented and covered by a recorded run, or by a verification check that needs no database (TRACEABILITY "COMPLETE"). Runs from October–November 2026 predate later changes: a regression run is due |
| Implemented, awaiting a database or browser run | 52 | code and tests written (TRACEABILITY "BLOCKED V"); the tests have **not been run**, and the six pending migrations are not applied |
| Blocked: provider credentials | 7 | couriers, SMS/email, campaigns, payment gateways, voice, external accounting, Meta (BLOCKED P) |
| Blocked: hosting | 4 | backups, alerting, CI run, staging (BLOCKED H) |
| Blocked: owner decision | 4 | further countries/currencies, payroll rules, further languages, supply-chain scope (BLOCKED D) |
| Not applicable | 4 | excluded or deferred by a document or decision |

**No release is accepted yet, and the system is not production-ready.** Gates 1–3 were accepted in October 2026; Gates 4–10 are built but not accepted. Production needs, at least: the integration and browser runs passing, the pending migrations verified on staging, a working backup and restore, the security checks, and the owner's acceptance (section 4).

## 3. Checks run for this handover (2026-12-07, local machine, no database)
| Check | Result |
|---|---|
| `pnpm typecheck` (`next typegen` + `tsc --noEmit`) | exit 0 |
| `pnpm lint` (`eslint --max-warnings=0`) | exit 0 |
| `pnpm test` (unit) | 1179/1179 passed, 71 files |
| `next build --experimental-build-mode compile` (database URLs pointed at a closed local port) | exit 0 |
| `next build` (same) | compiled successfully, then stopped collecting page data at `/brands/[slug]` (`DatabaseNotReachable`): shop pages are prerendered from the catalog by design, so a full build needs a database |
| Integration tests, browser (E2E) tests, any migration, any provider | **not run** (each needs an approval below) |

## 4. Handover checklist
Tick in order. Steps marked **approval** touch a database, a provider or a remote, and need the owner's explicit go-ahead for that exact step.

**A. Code and repository**
- [ ] Most of the work since commit `7ce35ab` is **not in git yet**: on 2026-12-07, 138 tracked files were modified and 273 paths were untracked (548 files when untracked folders are counted file by file; 686 changed files in all), including 85 paths under `src/modules`, 67 under `src/app`, seven migration folders (the Gate 6 one, already applied to the development database, and the six pending ones), the integration and unit tests added since, `.github/workflows/ci.yml`, and several documents (this one included). The last two commits, `3a3e4a3` (Next.js security upgrade) and `7ce35ab` (Gates 4 and 5), are not pushed either (`main` ahead of `origin/main` by 2, as of the last fetch). Until all of it is committed and pushed, this working copy is the only copy. Review it, then commit and push (**approval**); CI then runs with throwaway databases only.
- [ ] Do not commit the untracked root `package-lock.json`: pnpm is the package manager, and SECURITY_REVIEW lists removing that second lockfile.
- [ ] Never commit `.env` or the local CA certificate (`/certs/supabase-test-ca.crt` is ignored). No secret, key or certificate file is among the uncommitted files (checked 2026-12-07); nothing is staged.
- [ ] Hand over the `.env` values through a password manager, not by e-mail or chat; rotate any secret that was shared during development.

**B. Database (see [UNBLOCKING_PLAN.md](UNBLOCKING_PLAN.md), "Approvals, in order")**
- [ ] Save the test project's CA certificate as `certs/supabase-test-ca.crt` (local check of its fingerprint and dates before use).
- [ ] **approval** `pnpm verify:test-db`: read-only check of `luxe_ecom_test` over verified TLS.
- [ ] **approval** `pnpm test:integration`: applies the six pending migrations to the test database only, empties it per file, runs the integration suite. Fix what it finds.
- [ ] **approval** browser run (`E2E_DATABASE_URL`, Playwright browsers): `pnpm test:e2e`.
- [ ] **approval**, later and separately: back up, then apply the six pending migrations to the development database (`prisma migrate deploy` applies them all, in order).
- [ ] **Production migrations** are a separate step with their own owner approval, and only after: the migrations passed the integration run and were applied and verified on staging (section E); a fresh production backup exists and a restore drill has succeeded (`scripts/restore-drill.md`); the rollback steps of OPERATIONS §7 are ready. Never apply a migration to production before staging.

**C. Owner decisions** (each changes what the code should do; nothing is assumed)
- [ ] 20 decisions are still *Proposed* in [DECISIONS.md](DECISIONS.md): D-001, D-003, D-005, D-006, D-007, D-009, D-011, D-014, D-015, D-016, D-021, D-022, D-025, D-027, D-031, D-034, D-044, D-069, D-070, D-085. Accept or change each.
- [ ] Group F of UNBLOCKING_PLAN: further countries/currencies, payroll rules, further languages, supply-chain scope.
- [ ] Should an Order agent be able to take back an advance they recorded? (Today: no, by D-074.)
- [ ] Should a corrective COD statement record the courier charge again? (Today: yes, which double-counts it when the courier did not deduct it twice.)
- [ ] Should an inactive sales rep keep earning on orders their quotes already won? (Today: yes.)
- [ ] MFA for staff (D-059: deferred) or a written accepted risk.

**D. Providers** (group D of UNBLOCKING_PLAN; sandbox first, one at a time)
- [ ] Couriers (Steadfast, Pathao, RedX), SMS gateway and e-mail, SSLCommerz and bKash, Meta app; Nagad, voice and external accounting also need documentation.

**E. Hosting and operations** (see [OPERATIONS.md](OPERATIONS.md))
- [ ] Hosting account, staging environment, always-on worker (§5), S3 bucket for uploads.
- [ ] Restricted database roles (§8), backups and one restore drill (`scripts/restore-drill.md`), log shipping and alerts (§6), one release and one rollback on staging (§4, §7).
- [ ] Security checks in [SECURITY_REVIEW.md](SECURITY_REVIEW.md) executed on staging, and a dependency audit.
- [ ] Full production build against the staging database; browser pass at 360 px and desktop.

## 5. Known open items (not defects of the delivered code unless stated)
- Till return with nothing to refund: a repeat of the same form recorded the return twice. **Fixed in code**; needs migration `20261207090000_return_request_idempotency` (drafted, not applied); its test is written but not run.
- Corrective COD statement: records the courier charge again and books it to the ledger again (decision C above).
- The TLS connection of the application to its own database (`DATABASE_URL`) does not request encryption (no `sslmode`); only the test-database check enforces verified TLS. Decide on TLS settings for each environment before production.
- Team scope and expenses by branch are built and need the pending migrations.
- Owner policies (Settings → Policies) are built but have no preset values and do nothing until the owner fills them in and switches them on: VAT on purchases (D-072), automatic ledger posting (D-073; also only after the accountant's account mappings are validated), leave balances (D-075) and ticket first-reply targets (D-069, still Proposed; until then `SUPPORT_SLA_HOURS` applies). Payroll records terms only and cannot be switched on: no pay calculation exists (D-076). They use tables from the pending migrations.
- Advances on COD orders are switched on with `ADVANCE_PAYMENTS_ENABLED` (D-074), required approvals with `APPROVAL_REQUIRED_FOR` (D-065), and data retention with the `RETENTION_*` periods (OPERATIONS §9); all are off by default.
- Store credit is not a feature (D-079, accepted): refunds go back to the original payment method, a return cannot be completed as "store credit", and there is no credit balance to spend. This is a decision, not unfinished work.
- Invoice PDFs render Bangla (D-083, accepted; P12.1 COMPLETE in TRACEABILITY): Noto Sans Bengali is embedded and the text is shaped by `harfbuzzjs`. Evidence: `invoice-pdf-bangla.test.ts`, and PDFs rendered with MuPDF and checked by eye (conjuncts, reordered vowel signs, ya-phala, Bangla digits, bold). Letters that neither embedded font has are refused, with the printable page as the fallback.

## 6. Where to find things
| Need | Document |
|---|---|
| Install, scripts, environment variables | [../README.md](../README.md), [../.env.example](../.env.example) |
| Architecture, permissions | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Every route | [ROUTES.md](ROUTES.md), API: [API.md](API.md) |
| Decisions | [DECISIONS.md](DECISIONS.md) |
| Requirement-by-requirement status | [TRACEABILITY.md](TRACEABILITY.md) |
| What blocks each item, approvals in order | [UNBLOCKING_PLAN.md](UNBLOCKING_PLAN.md) |
| Detailed build and verification history | [STATUS.md](STATUS.md) |
| Running the system | [OPERATIONS.md](OPERATIONS.md), [SECURITY_REVIEW.md](SECURITY_REVIEW.md), [METRICS.md](METRICS.md) |
