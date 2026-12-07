# HTTP and action contracts

Written 2026-12-02 from the code (SRS §15, Playbook `API.md`). Every `route.ts` under `src/app` is listed here; `tests/unit/api-contracts.test.ts` fails when one is added without a row. Pages are listed in [ROUTES.md](ROUTES.md).

## Conventions
- **Mutations are server actions**, not a public JSON API. Each action validates its input with Zod, calls a service in `src/modules`, and returns `{ ok, message, fieldErrors }` to its form (`src/lib/actions`). Next.js checks the origin of every action request; the body limit is the 1 MB default (D-026).
- **Authorization lives in the service**: `assertCan(actor, permission)`, deny by default, then record limits (`identity/scope.ts`). A route handler only signs the request in and maps errors. Module flags: a switched-off module answers 404 (D-057).
- **Errors** in staff routes: 401 not signed in · 403 missing permission or outside the record limit (`OUT_OF_SCOPE`) · 404 unknown or switched-off · 400/422 invalid input · 409 a state conflict · 503 a table of an unapplied migration. Messages never contain stack traces, SQL or provider text with secrets.
- **CSV exports** are `text/csv; charset=utf-8`, `Cache-Control: no-store`, an attachment, formula injection neutralised (`lib/csv.ts`), limited to the actor's records, and audited where they contain customer data.
- **Webhooks** read the raw body with a size cap (`webhooks/raw-body.ts`), verify the provider's signature or token in constant time **before** parsing, store the event once (idempotent by provider event id) and process it after the response (`after()`). Unknown or unconnected providers answer 404, so nothing reveals which are configured.
- **Outgoing provider calls** (couriers, payments, SMS, email, Meta): https only, timeout, retries only for calls safe to repeat, a request ceiling per provider and `Retry-After` (`integrations/http.ts`, `rate-limit.ts`). Nothing is called unless `INTEGRATIONS_ENABLED=true` and the provider has credentials and a successful check (D-055, D-057).

## Public
| Method and path | Purpose | Input | Answers |
|---|---|---|---|
| `GET /api/health` | Liveness and database reachability | – | 200 `{status:"ok",database:"ok",latencyMs}` · 503 `{status:"degraded",database:"unreachable"}`; never connection details |
| `POST /api/vitals` | Core Web Vitals from the storefront | JSON `{name,value,rating,path}`, same origin | 204 (also when sampled out) · 400 invalid · 403 cross-origin · 413 too large. Logged, not stored |
| `GET /media/[...key]` | Uploaded images | storage key | 200 the image (`nosniff`, `CSP: sandbox`) only when registered in the database · 404 otherwise |
| `GET`, `POST /payment/[provider]/return/[ref]` | Customer returns from a payment gateway | provider, payment reference; the gateway's query or form | 303 to the order confirmation after a server-side verification with the gateway (amounts in the request are never trusted) · 404 unknown · 413 · 429 · 503 not yet verifiable |

## Webhooks
| Method and path | Verification | Answers |
|---|---|---|
| `POST /api/webhooks/courier/[provider]` | Steadfast and RedX: bearer token; Pathao: its shared secret in `X-Pathao-Signature` (Pathao signs nothing); constant-time compare; max 32 KB | 202 accepted (Pathao also gets its integration header) · 400 invalid · 401 bad signature · 404 unknown or not connected · 413 · 500 |
| `POST /api/webhooks/payment/[provider]` | gateway signature or verification call; max 32 KB | 200 accepted (only starts a verification) · 400 · 401 · 404 · 413 · 500 |
| `GET /api/webhooks/meta` | `hub.verify_token` against the configured token | 200 the challenge · 403 wrong token · 404 not configured |
| `POST /api/webhooks/meta` | `X-Hub-Signature-256` over the raw body; max 1 MB | 200 · 400 · 401 · 404 |
| `POST /api/webhooks/sms/[provider]` | delivery receipts: `X-Webhook-Signature`, or a token (bearer, `X-Webhook-Token`, `?token=`) | 200 updated, duplicate or ignored · 400 · 401 · 404 unknown provider or message · 413 · 500 |
| `POST /api/webhooks/sms/[provider]/inbound` | as above; STOP replies record an opt-out | 200 (also duplicate, ignored, opted out) · 400 · 401 · 404 · 413 · 500 |

## Staff
All need a signed-in staff member (401 otherwise). Permission is checked by the service named.

| Method and path | Purpose | Permission | Notes |
|---|---|---|---|
| `POST /admin/catalog/products/[id]/media` | Upload product images | `catalog.update` | multipart, same origin, 5 MB per image, 5 per request, JPEG/PNG/WebP by magic bytes (D-026); audited |
| `POST /admin/content/upload` | Upload a homepage image | `content.manage` | multipart `file`, same origin, 5 MB; 422 no file; audited |
| `GET /admin/catalog/products/export` | Products CSV | `catalog.export` | |
| `GET /admin/orders/export` | Orders CSV | `orders.export` | filters as on the orders page; limited to assigned or team records |
| `GET /admin/crm/customers/export` | Customers CSV | `customers.view` and `customers.export` | contact details masked unless the actor may see them; audited |
| `GET /admin/audit-logs/export` | Audit log CSV | `audit.view` and `audit.export` | |
| `GET /admin/finance/export?register=` | Expenses, remittances or COD payments CSV | `finance.view` and `reports.export` | 404 unknown register · 403 `OUT_OF_SCOPE` · 503 before the migration |
| `GET /admin/reports/[report]/export` | A report as CSV | `reports.export` and the report's own permission | 404 unknown or its module off |
| `GET /admin/accounts/reports/export?report=&from=&to=&account=` | Trial balance, ledger and other accounting reports | `reports.export` (and `accounting.view`) | 404 while the Accounts module is off |
| `GET /admin/purchasing/bills/export` | Supplier bills CSV | `payables.view` | whole business only (closed to limited staff); 404 while Payables is off |
| `GET /admin/hr/attendance/export?from=&to=&department=` | Attendance CSV | `hr.view` | 1 to the maximum range of days; 404 while HR is off |
| `GET /admin/sales-reps/commissions/export` | Commissions CSV | `reports.export`, `distribution.view` | 404 while Sales reps is off |
| `GET /admin/wholesale/accounts/[id]/export` | A wholesale account statement | `reports.export` and wholesale access | 404 while Wholesale is off |
| `GET /admin/wholesale/quotes/export` | Quotes CSV | `reports.export` and wholesale access | 404 while Wholesale is off |
| `GET /admin/invoices/[id]/pdf` | Invoice or credit note PDF | `invoices.view` | English and Bangla (embedded Noto Sans Bengali, D-083); 422 only for letters neither font has, with the printable page as the fallback |

Attendance and supplier-bill exports need only the view permission, unlike the others; changing that changes what the HR and accounts roles may do, so it waits for the owner (see TRACEABILITY, P3.1).

## Background
- **Outbox** (`outbox_events`): written in the transaction of the change, handled by `src/jobs/worker.ts` with `FOR UPDATE SKIP LOCKED`; handlers are idempotent by event id (D-004, D-049).
- **Scheduled jobs** (`src/jobs/scheduler.ts`) run under transaction-scoped advisory locks: stuck shipments, reservation expiry, shipment polling and webhook retries (integrations on), quote expiry (Wholesale on), retention (when configured), campaigns.
