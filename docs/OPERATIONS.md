# Operations runbook

How to run staging and production. This describes the intended procedure; no production environment exists yet and nothing here has been executed.

## 1. Environments
| | Development | Staging | Production |
|---|---|---|---|
| `APP_ENV` | development | staging | production |
| Database | dev database | its own project | its own project |
| Storage | local disk | its own bucket | its own bucket |
| Provider credentials | none | sandbox only | live, one provider at a time |
| Data | synthetic | synthetic or anonymized | real |

Never share a database, bucket or `AUTH_SECRET` between environments. SANDBOX providers are ignored when `APP_ENV=production`; Release 3 modules cannot be switched on there (D-057).

## 2. Environment variables
Set them in the host's secret store, never in the repository. The app validates them at boot (`src/lib/env/schema.ts`) and refuses to start on a bad value.

| Name | Where | Notes |
|---|---|---|
| `APP_ENV`, `APP_URL`, `LOG_LEVEL` | app, worker | `APP_URL` must be https in production |
| `DATABASE_URL` | app, worker, build | the restricted application role (section 8). Builds also read the database |
| `DB_POOL_MAX` | app, worker, build | use `1` for builds behind a connection-capped pooler |
| `AUTH_SECRET` | app, worker | at least 32 random characters; changing it signs everyone out |
| `STORAGE_DRIVER=s3`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | app | `local` is refused in production. The key needs get, put and delete on this bucket only |
| `NEXT_PUBLIC_STORE_NAME` | build | storefront name |
| `SHELL_PREVIEW` | – | must stay `false` in production |
| `WORKER_POLL_MS`, `WORKER_BATCH` | worker | defaults 5000 ms and 20 |
| `SUPPORT_SLA_HOURS` | app, worker | hours to the first ticket reply, e.g. `urgent=4,high=8,normal=24,low=72`; a wrong value keeps the defaults and is shown under Support, Reply templates |
| `ADVANCE_PAYMENTS_ENABLED`, `ADVANCE_PAYMENT_MAX_PERCENT` | app | advance payments on COD orders; off unless `true` |
| `APPROVAL_REQUIRED_FOR` | app | record types whose action waits for an approval (D-065), e.g. `PurchaseOrder,JournalEntry`. Applies while the Approvals module is on; wrong names are shown under Approvals, Chains. Activate a chain first, or nobody can approve |
| `RETENTION_*_DAYS` | worker | section 9; unset keeps everything |
| `INTEGRATIONS_ENABLED` and provider credentials | app, worker | leave unset until a provider is contracted. A provider runs only with credentials, this switch **and** a checked provider record |

`TEST_DATABASE_URL`, `E2E_DATABASE_URL` and `SEED_*` never exist in staging or production.

## 3. First deployment
1. Create the database, its roles (section 8) and a private bucket.
2. `pnpm install --frozen-lockfile`.
3. Apply migrations with the **migration** role: `pnpm db:deploy`.
4. `DB_POOL_MAX=1 pnpm build`, then `pnpm start` behind a proxy that terminates TLS and **overwrites** `X-Forwarded-For` (rate limits and audit IPs depend on it).
5. Start the worker (section 5).
6. Create the first owner: `pnpm bootstrap:owner --email … --name "…"`. Sign in, change the password.
7. In Admin: business details and returns, VAT, delivery zones, COD, staff and roles, then products.
8. Check `/api/health`, place and cancel a test order, issue an invoice, upload an image.

Never run `db:seed`, `db:seed:catalog`, `migrate dev`, `migrate reset` or `db push` against staging or production.

## 4. Releasing
1. CI is green (`.github/workflows/ci.yml`: typecheck, lint, unit, integration). CI never deploys.
2. Read every new `migration.sql`. Additive changes only; look for `DROP`, `TRUNCATE`, `RENAME`, type changes and `NOT NULL` on existing columns.
3. Back up (`scripts/backup-db.ps1`).
4. Staging first: migrate, deploy, run the section 3 checks.
5. Production: migrate, deploy the app, restart the worker.
6. Watch logs and `/api/health` for 30 minutes.

Two migrations add enum values and then use them (Gates 7–10). `prisma migrate deploy` applies them in order; do not merge them.

## 5. Worker
`pnpm worker` is a separate long-running process on the same code and variables. It sends outbox messages and runs scheduled checks (stuck shipments, reservation expiry, and, only while their module or integration is on, quote expiry, campaigns, courier polling and webhook retries). It cannot run on a request-only serverless host: use a container, a VM service (systemd, NSSM) or a platform worker, with automatic restart.

- Run one instance to start with. More are safe: events are claimed with `FOR UPDATE SKIP LOCKED` and jobs take advisory locks.
- Stop it with SIGTERM and allow about 30 seconds; it finishes the current batch.
- Alert when no `worker_heartbeats` row was updated for 5 minutes, or when DEAD outbox events grow.
- The shop keeps taking orders while the worker is down; messages and scheduled checks wait.

## 6. Monitoring
| Check | Alert when |
|---|---|
| `GET /api/health` every minute | not 200 twice in a row |
| Error logs (JSON, pino) | sudden rise; any `event loop delay high` that persists |
| Worker heartbeat | older than 5 minutes |
| Database connections | above 80% of the pooler's cap |
| Backup job | no new dump in 26 hours |
| Certificate and domain | 21 days before expiry |

## 7. Rollback and recovery
- **Bad release:** redeploy the previous build. Migrations are additive, so the previous build keeps working. Do not run "down" migrations. Once rows use a new enum value, an older build may fail to read them; in that case fix forward.
- **Bad migration:** `prisma migrate deploy` stops at the failure. Keep the previous build running, fix it in a new migration, and use `prisma migrate resolve` only after reading what was applied.
- **Bad data:** do not edit rows by hand; ledgers, invoices and audit logs reject changes. Correct through the app (adjustment, credit note, reversal).
- **Data loss:** restore into a separate database (`scripts/restore-drill.md`), check it, then point `DATABASE_URL` at it. Never restore over the live database.
- **Leaked secret:** rotate it at its source, update the secret store, restart app and worker. For `AUTH_SECRET` or a staff account also delete sessions (suspending a staff account does this).

Targets (owner to confirm): recovery point 24 hours with daily dumps (less with the provider's point-in-time recovery), recovery time 4 hours. Keep daily dumps for 14 days and monthly ones for 12 months; back up the bucket separately.

## 8. Database roles (D-022)
Documentation only: **not applied anywhere**. A database administrator runs this once per environment, after replacing the passwords and checking table owners. Rehearse on staging.

```sql
-- Owns the schema and runs migrations. Never used by the app or the worker.
CREATE ROLE luxe_migrator LOGIN PASSWORD '<generated>';
GRANT USAGE, CREATE ON SCHEMA public TO luxe_migrator;

-- Used by the app and the worker: rows only, no DDL, no TRUNCATE.
CREATE ROLE luxe_app LOGIN PASSWORD '<generated>' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO luxe_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO luxe_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO luxe_app;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM luxe_app;

-- Append-only tables: triggers already reject changes; privileges are the second lock.
REVOKE UPDATE, DELETE ON
  audit_logs, stock_movements, invoices, credit_notes, call_logs, consent_logs, shipment_events, message_dispatch_events,
  payment_transactions, credit_ledger_entries, supplier_payments, approval_decisions, automation_runs, channel_messages
FROM luxe_app;
REVOKE DELETE ON refunds, cod_remittances, courier_charges, journal_entries, pos_shifts, expenses, supplier_bills FROM luxe_app;
REVOKE ALL ON _prisma_migrations FROM luxe_app;

-- Tables created by later migrations.
ALTER DEFAULT PRIVILEGES FOR ROLE luxe_migrator IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO luxe_app;
ALTER DEFAULT PRIVILEGES FOR ROLE luxe_migrator IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO luxe_app;

-- Check: every row must be false.
SELECT has_table_privilege('luxe_app', 'audit_logs', 'TRUNCATE'), has_table_privilege('luxe_app', 'audit_logs', 'UPDATE'), has_schema_privilege('luxe_app', 'public', 'CREATE');
```
- Migrations must run as the owner of the existing tables. If another role owns them, `REASSIGN OWNED` or `ALTER TABLE … OWNER TO` first.
- After each migration that adds an append-only table, repeat the matching `REVOKE`.
- On Supabase, also revoke `anon` and `authenticated` on schema `public`: the app does not use the Supabase data API.

## 9. Data retention
Financial records and the audit log are kept indefinitely until the owner has legal advice (D-082). The optional job below is off until the owner sets a period. The worker then runs `retention.run` once a day, at most 1,000 rows of each kind per run, and writes one audit entry when something was removed.

| Variable (days) | Minimum | Removes |
|---|---|---|
| `RETENTION_MESSAGE_TEXT_DAYS` | 30 | subject and text of sent, delivered and skipped messages; the row and its history stay |
| `RETENTION_WEBHOOK_DAYS` | 90 | processed and ignored provider callbacks. They also stop a late duplicate from counting twice, so keep them longer than any provider retries |
| `RETENTION_JOB_RUN_DAYS` | 30 | finished job runs, except the latest of each job |
| `RETENTION_GUEST_CART_DAYS` | 30 | guest carts without changes |

Never removed: orders, payments, refunds, invoices, stock movements, ledger entries, consent history, audit log. A missing or smaller value keeps everything. Back up before switching a period on: removal cannot be undone.

Core Web Vitals are log lines `web.vital` (metric, value, rating, page shape; production builds only). Audit entries of one request or job share a correlation ID: open it from the audit log.

## 10. Test databases (before any integration or browser run)
Integration tests **empty** `TEST_DATABASE_URL` and browser tests **empty** `E2E_DATABASE_URL`. Neither may ever be the development or production database, and nothing falls back to `DATABASE_URL`.

1. Static check, no connection: `tests/support/test-db-guard.ts` (name ends in `_test` / `_e2e`, different server and database, different Supabase project). Every script and the test setup run it first.
2. Read-only check, with the owner's approval: `pnpm exec tsx scripts/verify-test-db.ts`. One connection, one `READ ONLY` transaction rolled back, catalogue estimates only. It confirms the server's `current_database()` and prints applied migrations and table sizes, so data that would be lost is seen before anything is emptied. It prints no credentials or hosts.
3. Backup: if step 2 shows anything worth keeping in the test database, dump it first (`scripts/backup-db.ps1` needs `pg_dump` of the server's major version). The development database is never written by tests; take a read-only snapshot before and after a run anyway, to show it did not change.
4. Only then, each with its own approval: `pnpm test:integration` (applies every pending migration to the test database, then empties it per file), and `pnpm test:e2e` (`E2E_BROWSERS=all` for every browser).

The browser database must be reachable from where the tests run: an `_e2e` database in the separate test project, not `localhost`, when this machine has no PostgreSQL.

## 11. Routine work
| When | What |
|---|---|
| Daily | backup succeeded; exceptions, refunds to pay out and DEAD messages reviewed |
| Weekly | dependency advisories; error log review |
| Monthly | staff accounts, roles and record limits; unused provider credentials |
| Quarterly | restore drill; rotate storage and provider keys |
