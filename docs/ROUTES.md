# Route and Page Inventory

Legend: **R** = release · **G** = gate that makes it functional · Access: `public`, `customer` (own data only), `staff:<permission>`.

## Storefront (public)
| Route | Purpose | R | G | Access |
|---|---|---|---|---|
| `/` | Homepage: reference layout, owner content from Homepage settings, catalog-driven rails ✅ | 1 | 2 (data), 7 (CMS) ✅ | public |
| `/shipping-returns` | Delivery zones, fees, COD rules (from Settings) and returns policy ✅ | 1 | 7 | public |
| `/shop` | All products: filters, sort, pagination | 1 | 2 | public |
| `/categories/[slug]` | Category listing with category-specific facets | 1 | 2 | public |
| `/collections/[slug]` | Curated collection | 1 | 2 | public |
| `/brands/[slug]` | Brand page | 1 | 2 | public |
| `/compare?items=` | Product comparison, up to four products (D-080); 404 while the module is off | 1 | 7 | public, module on |
| `/products/[slug]` | Product detail: gallery, variant picker, stock, specs, delivery estimate, reviews | 1 | 2 | public |
| `/search` | Search results | 1 | 2 | public |
| `/cart` | Cart | 1 | 3 | public |
| `/checkout` | Checkout (guest or customer, BD address, COD) | 1 | 3 | public |
| `/checkout/success/[token]` | Order confirmation (unguessable token) | 1 | 3 ✅ | holder of token |
| `/track-order` | Order lookup by number + phone (rate-limited) | 1 | 4 | public |
| `/pages/[slug]` | Policies, FAQ, about, terms, privacy | 1 | 7 | public |
| `/contact` | Contact/support form | 1 | 5 | public |
| `/login`, `/register`, `/forgot-password`, `/reset-password` | Customer auth | 1 | 2 | public |

## Customer account
| Route | Purpose | R | G |
|---|---|---|---|
| `/account` | Overview | 1 | 2 |
| `/account/orders`, `/account/orders/[number]` | History, detail, tracking timeline, cancel (before confirmation) and return request (within the return window) ✅ | 1 | 4 |
| `/account/wishlist` | Wishlist | 1 | 3 |
| `/account/addresses` | Address book | 1 | 3 |
| `/account/returns` | Return requests ✅ | 1 | 4 |
| `/account/support` (+`/[number]`) | Raise a request, follow the thread, reply (internal staff notes never shown) ✅ | 1 | 5 |
| `/account/profile` | Profile, password, marketing preferences (opt-in, logged) ✅ | 1 | 2/5 |

## Admin (staff, all require auth + permission)
| Route | Purpose | Permission | R | G |
|---|---|---|---|---|
| `/admin` | Dashboard from real records, per-card ranges ✅ | reports.view | 1 | 7 |
| `/admin/catalog/products` (+`/new`, `/[id]`) | Products, variants, media | catalog.* | 1 | 2 |
| `/admin/catalog/categories` | Category tree + attribute templates | catalog.* | 1 | 2 |
| `/admin/catalog/attributes` | Attribute definitions | catalog.* | 1 | 2 |
| `/admin/catalog/brands` | Brands (collections move to Gate 7) | catalog.* | 1 | 2 |
| `/admin/catalog/products/import` (+ `/export` CSV download) | CSV import/export | catalog.import / catalog.export | 1 | 2 |
| `/admin/orders` (+`/new`, `/[id]`) | Unified order queue with bulk status, manual Facebook/phone entry, detail with workflow, courier tracking, notes, payment and invoice ✅ | orders.* | 1 | 4 |
| `/admin/orders/confirmations` | Confirmation call queue: pending orders in calling order; a "Confirmed" call confirms the order ✅ | support.view + orders.view (confirm: orders.update) | 1 | 5 |
| `/admin/returns` (+`/new?order=`, `/[id]`) | RMA queue, approve/reject, receive, inspect and restock, refund/credit ✅ | returns.manage | 1 | 4 |
| `/admin/omnichannel` | Channel sources and connection status (manual until integrated) ✅ | orders.view | 1 | 4 |
| `/admin/inventory` (+`/movements`) | Stock, adjustments ✅, ledger ✅ | inventory.* | 1 | 3 |
| `/admin/purchasing` (+`/new`, `/[id]`, `/suppliers`) | Purchase orders, receiving, suppliers ✅ | purchasing.* | 1 | 3 |
| `/admin/couriers` (shipments), `/admin/couriers/[id]` (timeline, tracking updates, exceptions, tracking correction, charges), `/admin/couriers/exceptions` (review list, stuck check), `/admin/couriers/providers` (couriers; API status Not connected) ✅; booking on `/admin/orders/[id]` | Manual courier ops; courier APIs UNCONFIGURED | couriers.view / couriers.manage | 1 | 6 |
| `/admin/couriers/remittances` (+`/[id]`) | COD courier statements: expected vs received, charges, discrepancies, reconcile ✅ | couriers.reconcile | 1 | 6 |
| `/admin/crm/customers` (+`/[id]` Customer 360), `/admin/crm/leads`, `/admin/crm/tasks` | CRM: timeline, tags, notes, identities, consent, leads, follow-ups ✅ | customers.* | 1 | 5 |
| `/admin/support` (+`/[id]`, `/calls`) | Tickets with first-response SLA, replies and internal notes; call log ✅ | support.* | 1 | 5 |
| `/admin/messages` (delivery log, queue, worker health, provider status, retry), `/admin/messages/[id]` (message and delivery history), `/admin/messages/templates` ✅; campaigns R2 | Messaging; SMS, email and Meta UNCONFIGURED (nothing is sent) | messaging.view / messaging.manage | 1 | 6 |
| `/admin/invoices` (+`/[id]` printable) | Invoices, credit notes ✅ | invoices.view | 1 | 4 |
| `/admin/payments` | COD ledger: outstanding, collected, remitted ✅ (record on the order page) | payments.* | 1 | 4 |
| `/admin/finance` | Expenses, COD settlements, purchase cost | finance.* | 1 | 7 |
| `/admin/reports` (+ sales, products, channels, inventory, couriers, crm) | Reports and exports | reports.* | 1 | 7 |
| `/admin/content` | Homepage settings ✅ (pages/blog later) | content.manage | 1 | 7 |
| `/admin/settings` (VAT, COD, checkout ✅; couriers and reservations: stuck-shipment days, reservation expiry ✅), `/admin/settings/shipping` (delivery zones ✅), business identity / integrations later | Settings | settings.* | 1 | 3 / 6 / 7 |
| `/admin/marketing/coupons` | Coupons ✅ | campaigns.manage | 1 | 3 |
| `/admin/staff` | Staff and roles | staff.* | 1 | 2 |
| `/admin/audit-logs` | Audit trail | audit.view | 1 | 2 |

### Added 2026-11-29 (code written, unverified)
`/admin/catalog/collections`, `/admin/catalog/bundles`, `/admin/catalog/reviews`, `/admin/catalog/comparison` (module on) · `/admin/inventory/traceability` · `/admin/content/pages`, `/admin/content/theme` · `/admin/finance` (+categories, purchases, settlements) · `/admin/reports/[report]` (+export) · `/admin/payments/refunds`, `/admin/payments/gateway` · `/admin/settings/modules`, `/admin/settings/integrations` · `/admin/orders/[id]/packing-slip` · `/unsubscribe/[token]` · `/payment/[provider]/return/[ref]`.
Flagged, off by default (404 while off): `/admin/inventory/transfers`, `/admin/purchasing/bills`, `/admin/marketing/campaigns`, `/admin/marketing/automation`, `/admin/omnichannel/inbox`, `/admin/pos`, `/admin/wholesale`, `/admin/dealers`, `/admin/sales-reps`, `/admin/accounts`, `/admin/hr`, `/admin/production`, `/admin/import-export`, `/admin/approvals`, `/account/wholesale`.
Webhooks `/api/webhooks/{courier,payment,sms}/[provider]` and `/api/webhooks/meta` exist and return 404 while their provider is unconfigured.

### Added 2026-11-30 (code written, unverified)
`/admin` is the home of every staff member: the dashboard with `reports.view`, otherwise their work queue and modules. `/admin/audit-logs/export`. Inside flagged modules: `/admin/pos/receipts` (pos.sell) · `/admin/accounts/opening`, `/admin/accounts/year-end` (accounting.view) · `/admin/sales-reps/me` and `/admin/sales-reps/commissions/export` (distribution.view) · `/admin/wholesale/quotes/export` (wholesale.view). `/admin/hr/me` is in the menu of every linked employee.

Completion drive (code written, unverified): `/admin/support/templates` (support.view; editing support.manage) · `/admin/invoices/[id]/pdf` (invoices.view) · `/admin/couriers/[id]/label` (couriers.view and orders.view) · `/admin/reports/attribution` (reports.view) · `/admin/accounts/reports/branch-results` (accounting.view, flagged) · `/shop?tag=` · `/admin/inventory?filter=damaged` · `/admin/messages/templates?lang=bn` · `/admin/audit-logs?request=` · `/admin/staff/teams` (staff.view; changes staff.manage) · `/admin/settings/policies` (settings.view without record limits; changes settings.manage and hr.manage or accounting.manage; both need migration `20261130090000_teams_policies_vat`). `/admin/accounts` and `/admin/purchasing/bills` answer 404 for staff limited to assigned records.

Release 2 and 3 pass: `/admin/purchasing/[id]/edit` (purchasing.manage, drafts) · `/admin/purchasing/suppliers/[id]` (purchasing.view) · `/admin/inventory?warehouse=` · `/admin/reports/pos` (pos.manage), `/admin/reports/distribution` (wholesale.view and distribution.view), `/admin/reports/production` (production.view), `/admin/reports/trade` (trade.view): reports.view as well, and 404 while the module is off · `?branch=` on sales, products and POS reports.

### Not built
`/admin/supply-chain`: no requirements exist (D-062).

## API / route handlers
| Route | Purpose | G |
|---|---|---|
| `GET /api/health` | Liveness + DB check | 1 |
| ~~`/api/auth/[...all]`~~ | Not mounted: auth runs through server actions (D-023) | — |
| `POST /admin/catalog/products/[id]/media` | Validated product image upload (same-origin, 5 MB/file) | 2 |
| `GET /media/[...key]` | Serves registered product and content images (nosniff, sandbox CSP) | 2 |
| `POST /admin/content/upload` | Validated homepage image upload (same-origin, 5 MB) | 7 |
| `GET /api/exports/[report]` | Permission-gated CSV | 7 |
| `POST /api/webhooks/courier/[provider]` | Verified, idempotent courier webhooks. 404 until a courier API is connected (Gate 9) | 9 |
| `POST /api/webhooks/payment/[provider]` | Verified payment webhooks (SSLCommerz; bKash as signed SNS messages). 404 until connected | 9 |
| `POST /api/webhooks/sms/[provider]` | Delivery receipts. 404 until an SMS provider is connected; a message becomes DELIVERED only from a real receipt | 9 |
| `POST /api/webhooks/sms/[provider]/inbound` | Customer texts; STOP withdraws SMS marketing consent. 404 until an SMS provider is connected; the text is not stored | 9 |
| `POST /api/vitals` | Core Web Vitals of storefront pages, same origin, 2 KB, log only | 8 |

Most mutations use **server actions**, which get Next.js origin checks for CSRF protection and Zod validation. Route handlers are reserved for webhooks, file streams and the auth endpoint.
