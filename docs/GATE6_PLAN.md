# Gate 6 implementation plan: couriers, shipments, COD reconciliation and messaging

Status: **built; migration applied to the development database** (confirmed with `migrate status`, 2026-11-29). Acceptance pending. The text below is the original plan.
Sources: owner brief "Gate 6 – Couriers, shipments, COD reconciliation & messaging" (2026-11-26), ROADMAP §2 Gate 6 (WP6.1–WP6.4), MVP 6/11, ARCHITECTURE §§4, 6, 7, SRS §9, FR-CUR-01/02, FR-MSG, REQUIREMENTS_REVIEW (reservation expiry 72 h). Decisions: D-047 to D-056.

## 0. Scope (approved)
| WP | In scope | Not in scope |
|---|---|---|
| 6.1 Couriers and shipments | Courier management, manual booking, tracking code, consignment ID, COD amount, charge, timeline, events (deduplicated), exceptions dashboard, validated status machine synced with the order workflow, backfill of existing orders | Live courier APIs (no credentials) |
| 6.2 COD remittance | Statements, expected vs received, charges, discrepancy report, remittance history, settles payments through the Gate 4 ledger | Courier reports (Gate 7) |
| 6.3 Outbox worker and messaging | Custom worker (`FOR UPDATE SKIP LOCKED`), idempotent handlers, backoff, dead letter, health, graceful shutdown; templates (English), dispatch records, delivery history, retry UI, messaging dashboard, consent | Campaigns (R2), Bangla templates (locale column ready) |
| 6.4 Provider architecture | Courier / SMS / email ports and registry; Steadfast, Pathao, RedX stubs that report UNCONFIGURED; env-based credential validation | Any real provider call; "operational" claims before tests with real credentials |
| Reservation expiry | 72 h expiry of unconfirmed orders' reservations, stock released once, order preserved (D-050) | Automatic cancellation (D-047) |

Owner decisions (2026-11-26): no automatic cancellation on expiry (D-050); booking needs `couriers.manage`, granted to Order agent (D-051); shipment events are the only source of delivery statuses once a shipment exists (D-052); reconciliation may settle COD_COLLECTION_PENDING via collect + remit in one transaction (D-053); the pre-Gate 6 outbox backlog is marked `not dispatched` (D-054); no pg-boss (D-049).

## 1. Development database inspection (2026-11-26, read-only transaction)
- Target: Supabase pooler, database `postgres`, PostgreSQL 17.12. 11 migrations applied, none rolled back. 1 business.
- Orders: 11 (3 pending confirmation, 2 cancelled, 1 delivered, 1 return requested, 1 return approved, 3 returned). **6 have courier + tracking** ("Steadfast (manual)" ×1, "Pathao (manual)" ×5); all 6 were delivered (the returns are customer returns, not RTO).
- **Data finding:** tracking code `PTH-4455` is on 5 different orders. A plain unique index would fail the backfill, so uniqueness applies to new bookings only (D-056).
- **Data finding (pre-existing, not changed):** 5 of the 6 delivered orders have payment status COD_UNPAID (created before Gate 4's shipping side effects). They cannot be remitted until staff record collection; reconciliation reports them as discrepancies.
- Payments: 11 (8 COD_UNPAID, 1 COD_COLLECTED, 2 VOID); one payment per order; no order/payment status mismatch.
- Reservations: 6 ACTIVE on the 3 pending orders. Ages: **1090 h, 1080 h, 46 h**. Expiry is off by default (owner decision 2026-11-26); once switched on, the first run will expire the two oldest orders' reservations (orders stay open, flagged for review).
- Outbox: 42 PENDING events (old type names from 2026-10-19 such as `order.confirmed`, plus `order.placed`), none ever processed.
- No Gate 6 table exists yet. No customer consent rows yet. No staff currently hold the Order agent role.

## 2. Migration `20261126090000_gate6_couriers_messaging` (written, not applied)
One file, wrapped in `BEGIN`/`COMMIT`. Generated with `prisma migrate diff --from-schema <previous schema> --to-schema prisma/schema.prisma` (offline, no database), plus a hand-written section.

**New enums:** ProviderStatus, ShipmentStatus (10 SRS statuses), ShipmentEventSource, TrackingExceptionKind/Status, RemittanceStatus, RemittanceItemResult, CourierChargeKind, MessageChannel, MessagePurpose, DispatchStatus (QUEUED, SENT, DELIVERED, FAILED, SKIPPED_NO_CONSENT, UNCONFIGURED + SKIPPED_NO_RECIPIENT). `ReservationStatus` gains `EXPIRED`.

**New columns (nullable or defaulted):** `business_settings.stuckShipmentDays` (3, CHECK 1–30), `reservationExpiryHours` (72, CHECK 1–720), `reservationExpiryEnabled` (false: the owner switches expiry on); `outbox_events.lockedAt/lockedBy/note`; `orders.reservationExpiredAt`.

**New tables:**
| Table | Purpose | Key safety rules |
|---|---|---|
| `courier_providers` | Couriers per business; manual always works; `adapter` for a future API | CHECK: SANDBOX/ACTIVE only with adapter + `credentialRef` (env var name, regex-checked) + `verifiedAt` |
| `shipments` | Parcel per order | One live shipment per order; tracking unique per courier (new bookings); booked ⇒ tracking code; EXCEPTION ⇔ resume status |
| `shipment_events` | Timeline | `dedupKey` unique; append-only trigger |
| `tracking_exceptions` | Stuck, missing update, failed, damaged, RTO… | One OPEN per (shipment, kind) |
| `cod_remittances` | Courier statements | Statement entered once per courier; difference = received + charges − expected (CHECK); never deleted; immutable once not DRAFT (trigger) |
| `cod_remittance_items` | Statement lines | Only MATCHED lines settle; a payment/shipment settles once (partial unique); lines change only while DRAFT (trigger) |
| `courier_charges` | Delivery / COD fee / return charges | Amount ≥ 0; idempotency key; never deleted; only voidable once (trigger) |
| `messaging_providers` | SMS / email config (no row = UNCONFIGURED) | Same honesty CHECK |
| `notification_templates` | Editable templates per event/channel/locale | Unique (business, event, channel, locale); defaults in code |
| `message_dispatches` | One message per recipient/channel | `dedupKey` unique; CHECK: SENT/DELIVERED need a real provider + message id |
| `message_dispatch_events` | Delivery status history | Append-only trigger |
| `worker_heartbeats`, `job_runs` | Worker health, scheduled job runs | |

**Data changes (all reviewed):**
- D. Backfill: 4 courier providers per business (Steadfast, Pathao Courier, RedX, Own rider / other; API UNCONFIGURED) plus a manual provider for any unrecognised courier name; one shipment per tracked order (`backfilled = true`, status from order history only); one BACKFILL event per courier-related history row. Expected on dev: 4 providers, 6 shipments (all DELIVERED), 12 events.
- E. Outbox backlog: PENDING/FAILED rows set to SUCCEEDED, `processedAt = now()`, `note = 'not dispatched'` (expected 42 rows). DEAD rows untouched.
- F. `roles`: `couriers.manage` appended to the `order_agent` system role if missing.
- G. One `audit_logs` row per business (`system.gate6_migration`) with the counts above.

**Safety review:** no DROP/TRUNCATE/DELETE/RENAME/ALTER COLUMN; the only `DROP` text is `ON COMMIT DROP` on a temporary helper table. Existing columns and rows are untouched except sections E and F. `orders.courierName/trackingCode` are never modified. `ADD VALUE 'EXPIRED'` is not used in the same transaction. Apply with `prisma migrate deploy` only, after owner approval; then `prisma migrate diff` database → schema must be empty.

## 3. Worker (WP6.3)
- `src/jobs/worker.ts`, started with `pnpm worker` (`tsx --conditions=react-server`, because services import `server-only`). Pool of 1–2 connections.
- Claim (short transaction):
  ```sql
  UPDATE outbox_events SET status='PROCESSING', "lockedAt"=now(), "lockedBy"=$worker, attempts=attempts+1
  WHERE id IN (SELECT id FROM outbox_events WHERE status IN ('PENDING','FAILED') AND "availableAt" <= now()
               ORDER BY "availableAt" FOR UPDATE SKIP LOCKED LIMIT $batch) RETURNING *
  ```
- Handlers by event type (`order.placed`, `order.status_changed`, `shipment.status_changed`, `return.status_changed`); results are written with unique keys (dispatch `dedupKey`), so re-processing is a no-op.
- Failure: FAILED, `availableAt = now() + min(2^attempts × 30 s, 6 h)` ± jitter; DEAD after `maxAttempts` (8). DEAD/FAILED retry from the admin (audited, rate-limited).
- Recovery: PROCESSING with `lockedAt` older than 10 min → FAILED.
- Scheduled jobs (interval, `pg_try_advisory_xact_lock`): `shipments.detectStuck`, `reservations.expire`; each run recorded in `job_runs`.
- Health: `worker_heartbeats` updated every loop; the admin shows "worker offline" when the last beat is older than 2 minutes. Shutdown on SIGINT/SIGTERM/SIGBREAK (Windows) finishes the batch, marks `stoppedAt`.
- Logs: pino, no phone numbers or emails (masked).

## 4. Couriers and shipments (WP6.1)
- Ports in `src/integrations/courier/` (`book`, `track`, `cancel`, `status()`): `manual` implemented; `steadfast`, `pathao`, `redx` report UNCONFIGURED and make no network calls.
- `src/modules/shipments/transitions.ts` (pure): NOT_BOOKED → BOOKED → PICKED_UP → IN_TRANSIT → OUT_FOR_DELIVERY → DELIVERED; IN_TRANSIT/OUT_FOR_DELIVERY → FAILED → OUT_FOR_DELIVERY (re-attempt) or RTO_INITIATED → RETURNED_TO_ORIGIN; active → EXCEPTION → previous status.
- Order sync in the same transaction via `applyOrderTransition` (system or staff actor): BOOKED/PICKED_UP → order SHIPPED (stock SALE, COD pending), OUT_FOR_DELIVERY, DELIVERED, FAILED → DELIVERY_FAILED, RETURNED_TO_ORIGIN → RETURNED (restock + FAILED_COLLECTION). Order-page status changes to delivery statuses are refused when a live shipment exists (D-052).
- Booking on `/admin/orders/[id]` (order PACKED, `couriers.manage`); the existing tracking correction becomes a shipment correction (audited, orders columns kept in sync).
- Exceptions: STUCK opened by the job after `stuckShipmentDays` without an event; FAILED/RTO/DAMAGED raise exceptions; staff resolve them. Nothing is cancelled or refunded automatically.
- Pages: `/admin/couriers` (shipments), `/admin/couriers/[id]`, `/admin/couriers/exceptions`, `/admin/couriers/providers`, `/admin/couriers/remittances` (+ `/[id]`, `/new`).

## 5. COD reconciliation (WP6.2)
- `couriers.reconcile`. Draft remittance per courier statement; lines by tracking code; expected from the shipment COD; collected and charge entered. Results: MATCHED, SHORT, OVER, NOT_DELIVERED, UNKNOWN_PARCEL; totals server-side.
- Reconcile (one transaction): MATCHED lines → payment collect (if COD_COLLECTION_PENDING) + remit, each audited; charges recorded; remittance RECONCILED or DISPUTED; then immutable. Corrections are new remittances.
- The remit step becomes a transaction-scoped function reused by `recordPaymentOperation`.

## 6. Messaging (WP6.3)
- Templates (English defaults in code, editable rows override): `order.placed`, `order.confirmed`, `order.shipped`, `order.delivered`, `shipment.exception`, `return.status_changed`; SMS + email. Placeholders validated; preview from a sample order.
- Consent: transactional goes out unless the customer opted out of that channel's transactional purpose; marketing needs an explicit opt-in (none in this gate). Skips are recorded.
- No provider ⇒ `UNCONFIGURED`. Never SENT/DELIVERED without a provider message id (CHECK).
- Pages: `/admin/messages` (log, filters, retry, provider status, worker health), `/admin/messages/templates`.

## 7. Reservation expiry
Job `reservations.expire`: PENDING_CONFIRMATION orders older than `reservationExpiryHours` with ACTIVE reservations. Per order in one transaction: `UPDATE stock_reservations SET status='EXPIRED' WHERE id=… AND status='ACTIVE'` (exactly once), RELEASE stock movement, `orders.reservationExpiredAt = now()`, history note, system audit. Confirming such an order requires a successful re-reservation (staff action), which clears the flag. Idempotent; never touches confirmed or later orders.

## 8. External dependencies
| Item | Status |
|---|---|
| Courier API credentials (Steadfast, Pathao, RedX) | ⛔ not available: manual only, adapters UNCONFIGURED |
| SMS sender / masking ID, email provider | ⛔ not available: dispatches recorded UNCONFIGURED |
| Meta messaging | ⛔ not available; channel enum is extended additively when needed |
| Worker hosting in production (Vercel has no persistent processes) | Decision before production: always-on host running `pnpm worker`, or a cron route running one bounded batch |
| Production migration | Needs explicit owner approval |

## 9. Test plan
Unit: shipment transitions and order mapping, remittance classification and totals, backoff/dead-letter, template rendering, consent decisions, stuck detection, UNCONFIGURED never SENT. Integration (`TEST_DATABASE_URL` only, one session): manual booking → SHIPPED with one SALE; delivery; failure → RTO → restock once; duplicate event ignored; two concurrent workers process each event once; retry → DEAD → manual retry; stale PROCESSING recovery; remittance matched/short/over, no double remittance, immutability triggers; consent skip; reservation expiry once and never for confirmed orders; permission per action; audit rows.

## 10. Phases
1 ✅ audit · 2 ✅ schema + migration (not applied) · 3 couriers/shipments · 4 COD reconciliation · 5 worker · 6 messaging · 7 reservation expiry · 8 security review · 9 tests · 10 docs and readiness. The owner approves each phase.
