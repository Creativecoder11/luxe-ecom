# Requirements traceability

Written 2026-12-01 from PRD v2.0, SRS v2.0, the Playbook, ROADMAP §3 and the decisions, checked against the code. The Word originals of PRD and SRS hold the same words as `PRD.md` and `SRS.md`. The requirements themselves are not changed here.

**Status**
- **COMPLETE**: implemented, and a recorded run covers it. Either integration or browser runs of Gates 1–5 (STATUS, October–November 2026), or a check of 2026-12-01 that needs no database. Runs of 2026 October–November are older than later changes: a regression run is still due.
- **PARTIAL**: some required function is missing in code.
- **MISSING**: not implemented.
- **BLOCKED**: the code is there, or cannot be written yet, and what remains is outside it: **V** a database or browser run (migrations not applied), **P** provider credentials, **D** an owner decision, **H** hosting.
- **N/A**: excluded or deferred by a document or decision.

What unblocks each BLOCKED row, and the approvals in order: [UNBLOCKING_PLAN.md](UNBLOCKING_PLAN.md).

A model, page or test file on its own never makes a row COMPLETE. Authorization of every row: `assertCan` in the service (deny by default), record limits in `identity/scope.ts`, pages and actions checked by `route-guards.test.ts`. Audit entries are written in the transaction of the change.

## PRD §2 and §3: principles and users
| ID | Requirement | Status | Where | Evidence or gap |
|---|---|---|---|---|
| P2.1 | Category-agnostic products and typed attributes | COMPLETE | `catalog/*`, `/admin/catalog` | `catalog.test.ts`, `catalog-attributes.test.ts` |
| P2.2 | Website, social, POS and wholesale orders share customer, stock, shipment and money records | BLOCKED V | `orders`, `pos`, `wholesale`, one ledger (`inventory/ledger.ts`) | website and manual proven by `oms.test.ts`; POS and wholesale never run on a database |
| P2.3 | Switching a module off never breaks ordering | BLOCKED V | `features/*`, `orIfTableMissing` | `modules.test.ts`, `route-guards.test.ts`; not run with modules on and off |
| P2.4 | Bangladesh first; country, currency and tax configurable | BLOCKED D | `bd-geo.ts`, settings, `lib/money.ts` | Release 1 scope settled by D-078 (Bangladesh, BDT); VAT, zones and COD are configurable and amounts carry a currency code. A later country or currency needs the owner to name it (SRS §14) before anything can be built. Upazila is free text (D-031) |
| P2.5 | Verified and planned integrations are separate | COMPLETE | `integrations/*`, D-055 checks | `provider-contracts.test.ts`, `shipment-transitions.test.ts` |
| P2.6 | Role permissions, audit, privacy | COMPLETE | `identity/*`, `audit/*` | `identity.test.ts`, `permission-matrix.test.ts` |
| P3.1 | Each PRD user group has a role with scoped access | COMPLETE | `identity/permissions.ts`, ARCHITECTURE §6 | matrix accepted (D-071); `permission-matrix.test.ts`, `role-decisions.test.ts`. Existing database roles get the two new keys from migration `20261202090000` (not applied) |

## PRD §5: products
| ID | Requirement | Status | Where | Evidence or gap |
|---|---|---|---|---|
| P5.1 | Create, edit, duplicate, archive, publish, unpublish, delete by retention rule | COMPLETE | `product.service.ts` | `catalog.test.ts` (the duplicate test failed in run 2, fixed in code, not run again) |
| P5.2 | Category tree and typed, validated, filterable attributes | COMPLETE | `category.service.ts`, `attribute.service.ts` | `catalog.test.ts` |
| P5.3 | Simple, variant and bundled products; images, SKU, barcode, weight, price lists, tax class, cost | BLOCKED V | products, `/admin/catalog/bundles`, `/admin/wholesale/price-lists` | simple and variant proven; bundles and extra price lists need the migrations; rules in `money-stock-rules.test.ts` |
| P5.4 | Brands, collections, tags, review moderation, search and facets | BLOCKED V | `/admin/catalog/*`, `/shop` | brands, search and facets proven (E2E); collections, tags, reviews not run |
| P5.5 | Regulated or restricted goods need policy checks | BLOCKED V | `restriction.service.ts` in checkout, manual and wholesale orders and returns; a bundle carries its components' rules | rules in `money-stock-rules.test.ts`, bundles in `bundle-restrictions.test.ts` (unit, run); `catalog-extensions.test.ts` written but not run |
| P5.6 | CSV import with report, duplicate SKU detection, export permission, safe media | COMPLETE | `catalog/csv.ts`, `media.service.ts` | `catalog-csv.test.ts`, `csv.test.ts`, `media-audit.test.ts` |
| P5.7 | Batch, expiry, serial and warranty where the product needs it | BLOCKED V | `/admin/inventory/traceability` | `money-stock-rules.test.ts` |

## PRD §6: storefront
| ID | Requirement | Status | Where | Evidence or gap |
|---|---|---|---|---|
| P6.1 | Homepage, banners, campaigns, brand pages, search, filters | COMPLETE | `(storefront)`, `/admin/content` | `content-reports.test.ts`, E2E |
| P6.2 | Themes and content pages | BLOCKED V | `/admin/content/theme`, `/pages`, `/compare` | themes and pages built; product comparison built 2026-12-02 as a flagged module, off (D-080), `compare.test.ts`; none run on a database or in a browser |
| P6.3 | Product page: variants, stock, returns, delivery estimate, specs, related, SEO | COMPLETE | `/products/[slug]` | E2E `catalog.spec.ts` |
| P6.4 | Account, guest checkout, cart, wishlist, coupons | COMPLETE | `cart`, `checkout`, `account` | `commerce.test.ts`, E2E |
| P6.5 | Address book | BLOCKED V | `/account/addresses`, `customers/address.service.ts`, checkout's saved addresses | written, not run: `storefront-account.spec.ts` ("address book: add, validate, edit, make default and delete; another customer's address is not found"). No unit or integration test covers it; no run is recorded. (Corrected 2026-12-07: earlier cited `security-customer-ownership.test.ts`, which has no address tests) |
| P6.6 | Checkout recalculated on the server; COD; online payment off until approved | COMPLETE | `checkout.service.ts` | `commerce.test.ts`, `pricing.test.ts` |
| P6.7 | Order list, timeline, cancel, return, support, preferences | BLOCKED V | `/account/*`, `/track-order` | services proven by `oms.test.ts` and `crm.test.ts`; screens never run in a browser |
| P6.8 | Slugs, sitemap, canonical, structured data, legal and contact pages | BLOCKED V | `sitemap.ts`, `robots.ts`, `/pages`, `/contact` | sitemap and structured data proven (E2E); pages and contact not run |
| P6.9 | Accessibility | BLOCKED V | all pages | no Lighthouse or 360 px pass on Gates 4–10 (MVP 14); 360 px checks written in `storefront-account.spec.ts` and `admin-modules.spec.ts`, not run |

## PRD §7: orders
| ID | Requirement | Status | Where | Evidence or gap |
|---|---|---|---|---|
| P7.1 | All order sources; manual social entry | COMPLETE | `manual-order.ts`, `channels.ts` | `oms.test.ts` |
| P7.2 | Duplicate check, confirmation calls, notes, statuses | COMPLETE | `order-workflow.ts`, `call.service.ts` | `oms.test.ts`, `crm.test.ts` |
| P7.3 | Risk flags | BLOCKED V | `risk.service.ts` | rules in `money-stock-rules.test.ts` |
| P7.4 | Picking and packing | BLOCKED V | order statuses, `/admin/orders/[id]/packing-slip` | `admin-modules.spec.ts` (bulk confirm, packing slip without prices) written but not run |
| P7.5 | Separate order, shipment, payment and return statuses; immutable snapshots | COMPLETE | state machines, snapshots | `oms.test.ts`, transition unit tests |
| P7.6 | Partial fulfilment, split shipments, exchanges | N/A | – | "can be introduced after" (PRD §7) |
| P7.7 | Returns: request, decision, receipt, inspection, restock, refund or credit | COMPLETE | `return.service.ts` | every step, refund and credit note proven by `oms.test.ts`; D-079: refunds go to the original payment method and "store credit" is refused (`security-medium-low.test.ts`, 2026-12-02). A store-credit balance is excluded from Release 1 |

## PRD §8 and §9: stock, purchasing, couriers
| ID | Requirement | Status | Where | Evidence or gap |
|---|---|---|---|---|
| P8.1 | On hand, reserved, available, damaged; audited ledger | BLOCKED V | `inventory/*` | ledger proven (`commerce.test.ts`); the damaged figure not run |
| P8.2 | Suppliers, orders, receiving, adjustments, reorder, cost | COMPLETE | `purchasing.service.ts` | `commerce.test.ts`, `costing.test.ts` |
| P8.3 | Supplier performance and several warehouses (R2) | BLOCKED V | `/admin/purchasing`, `/admin/inventory/transfers` | `gate9-10-rules.test.ts`; flag off |
| P8.4 | No overselling; cancellation and expiry release | BLOCKED V | conditional stock update, `reservation-expiry.ts` | 10-buyer test passed in October; its failed assertion of 2026-11-25 (raw error) is fixed, not run again |
| P8.5 | Bin locations | N/A | – | "later" (SRS §4) |
| P9.1 | Courier adapters, manual booking first | BLOCKED V | `shipments/*`, `/admin/couriers` | `provider-contracts.test.ts`; `gate6.test.ts` has no recorded run |
| P9.2 | Live booking, label, tracking, notifications | BLOCKED P | `integrations/courier` | Steadfast, Pathao, RedX written, never called; a courier's own label needs its API |
| P9.3 | Missing and stuck parcels, RTO, SLA, carrier rates | BLOCKED V | exceptions page, courier report | `shipment-transitions.test.ts` |
| P9.4 | Zones, fees, COD rules | COMPLETE | `/admin/settings/shipping` | `commerce.test.ts` |
| P9.5 | Carrier reconciliation and charge adjustment | BLOCKED V | `remittance.service.ts` | `remittance-rules.test.ts`; database run missing |

## PRD §10 and §11: customers, support, messages
| ID | Requirement | Status | Where | Evidence or gap |
|---|---|---|---|---|
| P10.1 | One customer record, dedup, 360° view | COMPLETE | `crm/*` | `crm.test.ts` (the Facebook link test failed in run 2, fixed, not run again) |
| P10.2 | Tags, segments, leads, notes, follow-ups, reminders, consent | COMPLETE | `work.service.ts`, `campaigns/audience.ts` | `crm.test.ts`; segments run only with Campaigns |
| P10.3 | Tickets, SLA, internal notes, call queue | COMPLETE | `support/*` | `crm.test.ts` |
| P10.4 | Escalation, reply templates, configurable SLA | BLOCKED V | `ticket.service.ts`, `/admin/support/templates`, Settings → Policies "Ticket first-reply targets" | owner screen added 2026-12-02 as a policy (no new migration: `business_policies` of `20261130090000`); `settings.manage` + `support.manage` edit, owner switches on; falls back to SUPPORT_SLA_HOURS, then D-044. `support-sla-policy.test.ts`, `policy-security.test.ts`. Needs the migration and a run |
| P10.5 | Call log at launch; dialer by provider | COMPLETE | `call.service.ts` | `crm.test.ts`; dialer N/A |
| P11.1 | Transactional messages by connected channel | BLOCKED P | `messaging/*` | rules `messaging-rules.test.ts`; email and SMS not contracted |
| P11.2 | Templates, language, triggers, retry, delivery log | BLOCKED V | `/admin/messages` | `outbox-backoff.test.ts`; `gate6.test.ts` not run |
| P11.3 | Bulk messages with consent, opt-out, sender compliance | BLOCKED P | `campaigns/*`, unsubscribe, STOP | opt-out link and receipts in `provider-contracts.test.ts`; flag off |
| P11.4 | Automation builder | BLOCKED V | `automation/*` | flag off; tasks, notes, flags and tags only (customer messages deferred) |

## PRD §12, §13, §14: money and ERP
| ID | Requirement | Status | Where | Evidence or gap |
|---|---|---|---|---|
| P12.1 | Numbered invoices, printable and PDF, credit notes | COMPLETE | `invoices/*`, `lib/pdf.ts`, `lib/pdf-font.ts` | `oms.test.ts`, `invoice-snapshot.test.ts`; Bangla built 2026-12-02 (D-083): Noto Sans Bengali embedded, shaped by `harfbuzzjs`, ActualText for copy and search. Rendered with MuPDF and checked by eye (conjuncts, reordered vowel signs, ya-phala, Bangla digits, bold); `invoice-pdf-bangla.test.ts`. Letters outside both fonts are still refused |
| P12.2 | COD due, collected and reconciled are distinct | COMPLETE | `payment.service.ts` | `oms.test.ts` |
| P12.3 | Partial payment and posting rules configurable | BLOCKED V | `advance.*` (off), ledger policies | D-074: advance on COD only, by Store admin and Order agent (`payments.advance`, `role-decisions.test.ts`); posting rules are the ledger policies (D-073). Off until ADVANCE_PAYMENTS_ENABLED; role keys need migration `20261202090000`; not run |
| P12.4 | Refunds with limits | BLOCKED V | `refund.service.ts`; database guard tightened in `20261202090000_role_decisions` (a closed refund is final) | `money-stock-rules.test.ts`; `oms-extensions.test.ts` written but not run; needs the migrations |
| P12.5 | Local payment gateways | BLOCKED P | SSLCommerz, bKash | `bkash-webhook.test.ts`, `provider-contracts.test.ts`; Nagad has no documentation |
| P12.6 | POS: scan, scope, cash close, returns, stock | BLOCKED V | `pos/*` | `gate9-10-rules.test.ts`; `pos.test.ts` (including a till return with nothing to refund sent twice) written but not run; repeat-return key needs migration `20261207090000` (not applied); flag off; card, wallet, offline N/A (D-061) |
| P12.7 | Wholesale price lists, limits, credit | BLOCKED V | `wholesale/*` | `money-stock-rules.test.ts`; `wholesale.test.ts` (incl. a repeated payment) written but not run; flag off |
| P12.8 | Dealers, distribution, sales representatives | BLOCKED V | `distribution/*` | `release2-3.test.ts`; flag off |
| P13.1 | COD register, expenses, purchase cost, sales metrics, gross profit | BLOCKED V | `finance/*`, `reports/*` | `finance-export.test.ts`, `report-definitions.test.ts` |
| P13.2 | Chart of accounts, journals, AR/AP, bank reconciliation, period close (later) | BLOCKED V | `accounting/*`, `bill.service.ts` | `gate9-10-rules.test.ts`, `money-stock-rules.test.ts`; flag off |
| P13.3 | VAT on sales | COMPLETE | settings, `pricing.ts` | VAT-exclusive integration test |
| P13.4 | VAT on purchases | BLOCKED V | `purchase-vat.rules.ts`, `purchasing.service.ts`, PO page | D-072 built 2026-12-02: terms from the owner's policy snapshotted on the order, VAT recorded per receipt, non-recoverable VAT in stock cost; `purchase-vat-rules.test.ts`. Needs migration `20261130090000`, the Payables module and a run. Was: form only; no rate or rule given, nothing calculated |
| P13.5 | Branch reporting | BLOCKED V | branch results, expenses by branch | `finance-export.test.ts`; purchases and the ledger carry no branch |
| P13.6 | Automatic posting of write-offs, till differences, landed cost, overhead, commissions, courier charges | BLOCKED V | `posting.service.ts`, `ledger-policies.ts` | D-073 built 2026-12-02: six postings with the accountant's accounts, off until each policy is validated and switched on; courier charges are already in COD statement postings (that policy refuses to switch on). `ledger-policy-posting.test.ts`. Needs the migrations, Accounts module, mappings and a run |
| P13.7 | Net profit is not claimed | COMPLETE | dashboard, METRICS | `content-reports.test.ts` |
| P14.1 | Employees, teams, attendance, leave with approval | BLOCKED V | `hr/*`, `/admin/staff/teams` | `staff-teams.test.ts`, `approval-enforcement.test.ts` |
| P14.2 | Leave balances | BLOCKED V | `leave-balance.rules.ts`, `hr.service.ts`, employee and My HR pages | D-075 built 2026-12-02: accrual, proration, carry forward, corrections, refusal beyond the balance, approval by policy; `leave-balance-rules.test.ts`, `leave-balance-service.test.ts`. Needs migration `20261130090000`, the HR module and a run |
| P14.3 | Payroll | BLOCKED D | `policies/rules.ts` (terms only) | outside Release 1 (D-076, PRD §4); no requirement for later releases says how pay is calculated, so nothing can be built without inventing rules |
| P14.4 | BOM, work orders, consumption, cost, quality | BLOCKED V | `production/*`; warehouses as purchases (D-084) | `money-stock-rules.test.ts`; `production.test.ts` written but not run; flag off |
| P14.5 | Import/export documents, LC references, landed cost, approval | BLOCKED V | `trade/*` | `release2-3.test.ts`; flag off |
| P14.6 | Approval chains, history, delegation | BLOCKED V | `approvals/*` | `approval-rules.test.ts`, `approval-enforcement.test.ts`; flag off |

## PRD §15 to §17: reports, experience, non-functional
| ID | Requirement | Status | Where | Evidence or gap |
|---|---|---|---|---|
| P15.1 | Live dashboard | COMPLETE | `dashboard.ts` | `content-reports.test.ts` |
| P15.2 | Sales, stock, courier, CRM and other reports | BLOCKED V | `/admin/reports` | definitions tested; every definition's SQL in `finance-reports.test.ts`, written but not run |
| P15.3 | Filters by period, channel, category, brand, location, agent, courier | BLOCKED V | `report-definitions.ts` | all seven exist; not run |
| P15.4 | Permission-guarded CSV | COMPLETE | `csv.ts`, exports | `csv.test.ts`, `catalog-csv.test.ts`, `finance-export.test.ts` |
| P16.1 | Responsive admin, search, bulk actions | BLOCKED V | `/admin` | 173/173 admin and API routes prerender; Gates 4–10 never opened in a browser; `admin-modules.spec.ts` (order search, bulk status, drawer and pages at 360 px) written but not run |
| P16.2 | Integration settings with manual fallback | BLOCKED V | `/admin/settings/integrations` | adapters tested; page checked by `admin-modules.spec.ts`, written but not run |
| P16.3 | Multi-business | N/A | – | D-001, D-062 |
| P17.1 | Server authorization and ownership | COMPLETE | services | `identity.test.ts`, `security-*.test.ts` |
| P17.2 | MFA for privileged accounts | N/A | – | deferred by D-059; accept the risk or build before launch |
| P17.3 | Validation, rate limits, TLS, secrets | COMPLETE | `lib/security`, `lib/env`, `next.config.ts` | `identity.test.ts`, `env.test.ts`, E2E headers |
| P17.4 | Safe uploads | COMPLETE | `image-meta.ts`, `image-strip.ts` | `image-meta.test.ts`, E2E |
| P17.5 | Retention | COMPLETE | `retention/*` | D-082: financial records and the audit log are kept indefinitely; the optional job touches only message texts, webhook events, job runs and guest carts (`retention-scope.test.ts`). Revisit after legal advice |
| P17.6 | Backup and restore rehearsal | BLOCKED H | `scripts/backup-db.ps1`, `restore-drill.md` | never executed; no `pg_dump` here |
| P17.7 | Logs and alerts | BLOCKED H | pino, OPERATIONS §6 | logs built; alerts need hosting |
| P17.8 | Integer money, explicit currency | COMPLETE | `lib/money.ts` | `money.test.ts` |
| P17.9 | Localization-ready content | BLOCKED D | message templates (language per template), `defaultLocale` | Release 1 is English only (D-078); content can carry a language. Further languages are R3 (PRD §4) and none is named (SRS §14), so no translation can be built yet |
| P17.10 | Core Web Vitals | BLOCKED V | `/api/vitals` | rules tested; endpoint answers checked by `admin-modules.spec.ts`, written but not run; nothing collected |
| P17.11 | Pagination, retry-safe integrations | COMPLETE | list services, `integrations/http.ts` | `provider-contracts.test.ts` |
| P17.12 | Cross-browser testing | BLOCKED V | `playwright.config.ts`, CI `e2e` job | Firefox, WebKit (desktop, iPhone) and a 360 px viewport added 2026-12-02 (`E2E_BROWSERS=all`, set in CI); never run |

## SRS
Rows above cover FR-CAT, FR-COM, FR-ORD, FR-PAY, FR-INV, FR-PUR, FR-CRM, FR-CUR, FR-MSG, FR-INVOC, FR-REP, FR-FIN, FR-POS, FR-WHO and FR-ERP. These are the SRS requirements the PRD does not state.

| ID | Requirement | Status | Where | Evidence or gap |
|---|---|---|---|---|
| S2.1 | Outbox, idempotent handlers | BLOCKED V | `jobs/*` | keys proven (`foundation.test.ts`); webhook processing lease (D-085) in `webhook-claim.test.ts` (unit, run); worker run not recorded |
| S2.2 | Ports for Meta, courier, SMS, voice, email, payment, accounting | COMPLETE | `integrations/*` | all seven exist; unconfigured |
| S3.1 | Market and return restrictions, compliance tags by category or product | BLOCKED V | `restriction.service.ts` | `money-stock-rules.test.ts`, `bundle-restrictions.test.ts`; `catalog-extensions.test.ts` written but not run |
| S3.2 | No unvalidated attribute keys in filters | COMPLETE | `listing-params.ts` | `listing-params.test.ts` |
| S4.1 | Entities, keys, indexes | BLOCKED V | 157 models, 18 migrations | schema valid; 6 migrations not applied by any recorded step (the four of Gates 7–10 and policies, `20261202090000_role_decisions`, and `20261207090000_return_request_idempotency`, drafted 2026-12-07; counted 2026-12-07); actor columns are plain ids by design |
| S5.1 | Twelve roles, deny by default | COMPLETE | `permissions.ts` | `permission-matrix.test.ts` |
| S5.2 | Verbs per module | COMPLETE | 81 keys | export, approve, refund, reconcile, advance and PII are separate; every CSV needs an export permission, including attendance and supplier bills since 2026-12-02 (D-071, `role-decisions.test.ts`); archive and delete stay combined in `*.manage` by decision |
| S5.3 | Scope by branch, assigned record, warehouse, team | BLOCKED V | `identity/scope.ts` | unit tests on an in-memory client; team scope needs the migration |
| S5.4 | Location limit on purchases, COD statements, ledger | BLOCKED V | `finance/scope.ts`, purchasing, remittance, accounting, finance register, guards, menu | D-077 built 2026-12-02: closed to location-limited staff in services, pages (404) and menus; `location-limit.test.ts`, `finance-export.test.ts` (in-memory client). Retail locations and staff limits need the Gate 7–10 migrations |
| S5.5 | Privileged writes and contact access audited | COMPLETE | `audit/*` | `media-audit.test.ts`, `security-*.test.ts`; two missing entries fixed 2026-12-01 |
| S6.1 | Atomic, idempotent order with snapshots and numbers | COMPLETE | `checkout.service.ts` | `commerce.test.ts` |
| S9.1 | Order, shipment, payment, lead and task lifecycles | COMPLETE | transition modules | unit transition tests, `oms.test.ts` |
| S10.1 | Adapter contract: timeout, retry, idempotency, verified webhooks | COMPLETE | `integrations/http.ts`, `webhook.service.ts` | `provider-contracts.test.ts` (no live call) |
| S10.2 | Adapter rate limits | COMPLETE | `integrations/rate-limit.ts`, `http.ts`, `messaging-http.ts` | per-provider ceiling on every courier, payment, SMS, email and Meta request (our own 60/min default: no provider publishes one), refusal without sending past a 5 s wait, `Retry-After` honoured up to 10 s, never on calls unsafe to repeat; `provider-rate-limit.test.ts` (2026-12-02). Per process, not shared between web and worker |
| S11.1 | Routes of SRS §11 | COMPLETE | `ROUTES.md` | all exist; link scan found none broken |
| S12.1 | CSRF, XSS, uploads, IDOR | BLOCKED V | SECURITY_REVIEW | code and unit tests; the checklist was never executed |
| S12.2 | Correlation ids | BLOCKED V | proxy, audit log | unit tested |
| S12.3 | CI | BLOCKED H | `.github/workflows/ci.yml` | never executed; build and browser job added 2026-12-01 |
| S12.4 | Staging, release, rollback | BLOCKED H | OPERATIONS | no environment |
| S13.1 | Test matrix: webhook spoof, timeout, duplicate callback, opt-out, race, CSV, IDOR | BLOCKED V | `tests/` | unit level complete; database tests now exist for every Gate 7–10 area: `pos`, `wholesale`, `distribution`, `production`, `trade` and `decisions-2026-12` (2026-12-02, about 129 cases: module switches, validation, permissions, record limits and IDOR, races, idempotency, rollback). Type checked and linted; **none run**, nor `gate6` and `gate4-10-completion` |
| S15.1 | Documented API contracts | COMPLETE | `API.md`, `ROUTES.md` | every route handler, webhook, export and the action conventions, written 2026-12-02 from the code; `api-contracts.test.ts` fails on an undocumented or stale route. The Playbook's `IMPLEMENTATION_PLAN.md` is covered by ROADMAP and this file |
| S15.2 | Production build passes | BLOCKED V | `pnpm build` | 2026-12-02 with an unreachable database: compiled (75 s), type checked (112 s), stopped collecting page data for `/brands/[slug]` (`DatabaseNotReachable`). That is by design: the shop is prerendered from the catalog (README), and the error is not hidden. A full build needs a reachable, isolated database |
| S15.3 | Supply chain (FR-ERP-01) | BLOCKED D | – | outside Release 1 (D-081); the PRD and SRS name it but define nothing (D-062), so it waits for the owner's requirements |
| S15.4 | Voice and autocall (FR-MSG-02) | BLOCKED P | `integrations/voice` (port only) | no provider, legal check first |
| S15.5 | External accounting adapter | BLOCKED P | `integrations/accounting` (port only) | no provider |
| S15.6 | Meta order capture and messaging | BLOCKED P | `channels/*`, flag off | no approved app |

## Modules by layer
✓ present in code · ◐ partly · – none. **Run** is the last recorded run on a database or in a browser: I integration, E browser, date 2026. Every module has a permission check, Zod validation, audit entries and business scoping in its services; differences are noted.

| Module | Screen | Service | Model | Record limits | Local tests | Run | Remaining |
|---|---|---|---|---|---|---|---|
| Authentication, users, roles | ✓ | ✓ | ✓ | n/a | identity rules, escalation | I, E Oct | MFA (D-059) |
| Staff, teams | ✓ | ✓ | ✓ | defines them | staff-teams, team-scope | teams never | migration |
| Branches, warehouses | ✓ | ✓ | ✓ | warehouse, location | scope tests | never | purchases and COD carry no branch |
| Products, categories, variants | ✓ | ✓ | ✓ | business-wide | catalog tests | I, E Oct | collections, bundles, reviews: migration |
| Inventory | ✓ | ✓ one ledger | ✓ | warehouse | ledger tests | I Oct | transfers: flag, migration |
| Purchasing, suppliers, receipts | ✓ | ✓ | ✓ | warehouse | release2-3, costing | I Oct | regression after later changes |
| Supplier bills | ✓ | ✓ | ✓ | closed to limited staff | money-stock-rules | never | flag, migration; VAT |
| Orders, customers | ✓ | ✓ | ✓ | assigned, team | many | I Nov | browser |
| Returns, refunds | ✓ | ✓ | ✓ | assigned, team | returns, refund rules | returns I Nov | refunds: migration (store credit excluded, D-079) |
| POS | ✓ | ✓ | ✓ | location, own shift | gate9-10-rules | never | flag, migration |
| Couriers, shipments | ✓ | ✓ | ✓ | assigned, team | transitions, provider-contracts | never | credentials |
| Payments, COD, reconciliation | ✓ | ✓ | ✓ | assigned; statements closed | remittance, gateway | COD I Nov | gateways: credentials |
| Finance, expenses | ✓ | ✓ | ✓ | location | finance-export | never | migration |
| Accounting, ledger | ✓ | ✓ | ✓ | closed to assigned and team | gate9-10, money-stock | never | flag; posting mappings |
| VAT | ✓ sales, purchases | ✓ | ✓ | policies closed to limited | policy-security, vat-rounding, purchase-vat-rules | sales I Oct | purchases: migration, run |
| Payroll | ◐ terms form | – | ◐ | closed to limited | policy-security | never | outside Release 1, no requirements (D-076) |
| Attendance, leave | ✓ | ✓ | ✓ | own page; `hr.*` sees every employee, no limit is specified | approval-enforcement | never | leave balances built (D-075): migration, run |
| Reports, dashboard, exports | ✓ | ✓ | n/a | figures hidden or limited | report-definitions, csv | dashboard I, E Oct | SQL of reports never run |
| Notifications, providers | ✓ | ✓ | ✓ | message log limited | messaging, provider-contracts | never | credentials |
| Settings, policies | ✓ | ✓ | ✓ | policies closed to limited | policy-security | settings I Oct | policy calculations |
| Approvals | ✓ | ✓ | ✓ | by chain | approval tests | never | flag, migration |
| Audit log | ✓ | ✓ append-only | ✓ | business-wide | media-audit and others | I, E Oct | – |
| Wholesale, distribution | ✓ | ✓ | ✓ | own dealers | release2-3, money-stock | never | flag, migration |
| Production, import/export | ✓ | ✓ | ✓ | closed to assigned | money-stock, release2-3 | never | flag, migration |

### Release 1 acceptance (ROADMAP §3)
1 to 5 shown in October–November (regression due) · 6 and 7 integration passed, browser not · 8 passed · 9 agent, masking and ticket-IDOR tests passed (run 2, 2026-11-25); the order-IDOR criterion has not been run; regression due · 10 not shown for reports · 11 shown locally · 12 shown · 13 **not met**: integration, browser tests, full build and CI · 14 **not met**: no pass at 360 px, no Lighthouse.

### Workflows
| Workflow | Connected in code | Shown |
|---|---|---|
| Checkout → reservation → confirm → ship → deliver → COD → invoice | yes | services, November; not in a browser |
| Return → inspection → restock → refund → ledger and credit | yes | up to credit note; refund payout never run |
| Purchase order → approval → receipt → cost → bill → payment → journal | yes | to cost; the rest never run |
| Shipment event → order status → stock → message outbox | yes | never run end to end |
| Quote → customer answer → order → credit → payment → aging | yes | never run |
| Till shift → sale → stock → receipt → return → close | yes | never run |
| Leave request → approval → record | yes | in-memory services only |
| Payment → webhook → verification → order → ledger | yes | adapters only; no gateway call |

## Structural scan 2026-12-01
| Finding | Verdict |
|---|---|
| `admin/[...slug]` returned an empty `generateStaticParams` | **defect**: every production build failed there; fixed, guarded by `route-guards.test.ts` |
| Moving product images and uploading content images wrote no audit entry | **defect** (ARCHITECTURE §1); fixed, `media-audit.test.ts` |
| Browser-test database was checked by name only, and prepared through pnpm's shim (fails on Windows) | **defect**; fixed, `test-db-guard.test.ts` |
| CI had no build or browser job (MVP 13) | **gap**; added |
| No tests of webhook spoofing, provider timeout, duplicate courier callback, refund, credit, bill, ledger and production rules (SRS §13) | **gap closed in code, open in runs**: unit (run) `provider-contracts`, `money-stock-rules`, `bkash-webhook`, `webhook-claim`; database (2026-12-02/03, written but not run) `oms-extensions` (refunds), `wholesale` (credit), `finance-reports` (bills, ledger), `production` |
| 100 service functions without a direct permission or audit call | false positives but the two above: they check through `enter`, `guard`, `allow` or `ownedX`, are customer or system paths, or run inside an audited caller |
| Links without a route (`/api` in robots, bKash paths) | false positives |
| Models read or written only through relations or raw SQL | false positives; `purchase_order_vat`, `goods_receipt_vat`, `supplier_bill_vat`, `leave_adjustments` wait for owner policies |
| Unused exports (`canTransferTransition`, `assertOrderInBusiness`, `visibleReports`, `TAG_TONES`, `VIDEO_FRAME_ORIGINS`) | harmless; transitions are guarded by conditional updates |
| Indexes without a leading `businessId`, actor ids without a foreign key | by design: single business, history keeps its actor |
| Raw SQL fragments (`Prisma.raw`) | constants only, no user input |

Two stock tables are written only by `inventory/ledger.ts`, invoices only by `invoice.service.ts`, journal entries only by `journal.service.ts`; every server action (265) is used; no placeholder or mock code was found in `src`.

## Documents that disagree
| Documents | Difference | What the code does |
|---|---|---|
| D-020 | says product, category and brand pages have no `generateStaticParams` | known slugs are prerendered at build; unknown ones are soft 404s |
| ARCHITECTURE §6 draft and code | Store admin, Order agent and Courier operator hold more than the draft | unchanged, listed there for sign-off |
| PRD §17 and D-059 | MFA required, deferred | not built |
| D-017 and D-042 | invoice number format | D-042 (D-060 settles it) |
| D-004 and D-049 | pg-boss | custom worker (settled) |
| ROADMAP gates and STATUS | "done" needs tests and build | no gate after 5 meets it; a full build had not been run since Gate 5 |
| SRS FR-INVOC-01 and invoice PDF | PDF copies | settled by D-083: Bangla is embedded and shaped in the PDF (`invoice-pdf-bangla.test.ts`) |
