# Security review checklist

Written 2026-11-29 from reading the code. It records what the **code does** and what a person must still verify. Every box is open: none has been verified on a database, in a browser or on staging. Updated 2026-12-01 with the audit fixes; unit tests named below use an in-memory client.

## 1. Authentication and sessions
Code: Better Auth, server-side only; its HTTP handler is not mounted (D-023). Passwords 10–128 characters. Sign-in, registration, password reset and checkout are rate limited in PostgreSQL (`lib/security/rate-limit.ts`). The same message is shown for unknown email and wrong password. Temporary staff passwords force a change. Suspending or resetting staff deletes their sessions. Secure cookies in staging and production. Staff MFA is **not built** (D-059).
- [ ] Verify tomorrow: 9 wrong passwords for one email are refused, from two different IPs
- [ ] Verify tomorrow: a suspended staff member's open tab is signed out on the next click
- [ ] Verify tomorrow: session cookie is `Secure`, `HttpOnly` and `SameSite` on staging
- [ ] Owner decision: staff sessions last 14 days; shorten them until MFA exists

## 2. Permissions (RBAC) and record limits
Code: deny by default; every service calls `assertCan` before reading or writing, and pages check again. Role edits apply on the next request. Only owners can grant or change the owner role; the last active owner cannot be removed; nobody can change their own role or their own record limits (owners are never limited). Flagged modules check the flag in services as well as pages. Record limits (`identity/scope.ts`): assigned-only applies to orders (list, detail, status, notes, tracking, export, confirmation calls, payments, refunds, booking), leads, tasks and tickets; warehouse limits apply to adjustments, stock and movement lists, and goods receipt.
- [ ] Verify tomorrow: each system role against the matrix in ARCHITECTURE §6, by URL and by replaying an action
- [ ] Verify tomorrow: an assigned-only agent gets 404 for another agent's order by id, and cannot change it through a replayed form or a bulk update
- [ ] Verify tomorrow: a warehouse-limited operator cannot receive a purchase order for another warehouse
- Since 2026-11-30 the code also limits returns, invoices, shipments, customers, calls, the dashboard, reports, finance, courier charges and the message log to assigned records. Figures and COD statements that cannot be limited are hidden from assigned-only staff
- [ ] Verify: an assigned-only agent sees only their own figures on the dashboard and every report and export, and cannot open COD statements or another order's message text by id
- Found and fixed in the completion drive: the ledger, its reports and CSV, and supplier bills were open to assigned-only staff who hold those permissions. Pages answer 404 and services refuse
- [ ] Verify: an assigned-only accountant gets 404 on `/admin/accounts` and `/admin/purchasing/bills`, 403 on their exports, and does not see them in the menu
- [ ] Verify: warehouse-limited staff see, change and receive only purchase orders of their warehouses, and cannot adjust or order into another one by editing the form
- [ ] Verify: a POS report is limited to the actor's locations (assigned-only: own shifts), a distribution report to a rep's own dealers; production and import figures are hidden from assigned-only staff
- Required approvals (D-065) are checked in the service, in the transaction that performs the action, for every caller. They need `APPROVAL_REQUIRED_FOR` and the Approvals module: whoever can switch modules (audited) can lift them. Reversals and automatic postings of the ledger are not protected actions. Any active chain counts
- [ ] Verify: replaying the form of a hidden button is refused while a request is pending, rejected or older than an edit
- Team scope: built 2026-11-30, screens 2026-12-01 (D-067); regression tests `team-scope.test.ts`, `staff-teams.test.ts` on an in-memory client. Works only after migration `20261130090000_teams_policies_vat`
- Found and fixed 2026-12-01: saving record limits removed a person's team limit, because the form did not send it (`staff/scope-actions.ts`); policies were closed to assigned- and team-limited staff but open to warehouse- and location-limited staff (D-068, `policy-security.test.ts`)
- Expense CSV: limited to the actor's branches, names the branch, and the audit entry records the chosen branch (`finance-export.test.ts`)
- The enforced role matrix is in ARCHITECTURE §6 and compared with the code by `permission-matrix.test.ts`
- [ ] Verify on a database and in a browser: Teams page, team limit, policies page, branch export
- [ ] Owner decision: purchases, COD statements and the ledger carry no branch, so a retail-location limit does not narrow them (a warehouse limit narrows purchases only). Close them to location-limited staff, or keep?
- [ ] Owner decision: role differences listed in ARCHITECTURE §6
- [ ] Audit finding M3: no regression test or note with that number was found in the repository; confirm what it was and that it is fixed

## 3. Reading other people's records (IDOR)
Code: staff queries are scoped by `businessId`; customer queries by their own user or customer record. Order confirmation uses an unguessable token, not the number. `/media` serves only keys recorded in the database.
- [ ] Verify tomorrow: customer A cannot open B's order, return, ticket or address by number
- [ ] Verify tomorrow: nested ids (a flag, refund, shipment or note of another order) are refused

## 4. CSRF
Code: changes go through Server Actions (Next.js origin check) or upload routes that call `isSameOrigin`. Export routes are GET, read-only apart from an audit entry. CSP has `form-action 'self'` and `frame-ancestors 'none'`.
- [ ] Verify tomorrow: an upload POST with a foreign `Origin`, and with none, gets 403
- [ ] Verify tomorrow: a Server Action posted with a foreign `Origin` behind the real proxy is refused

## 5. Cross-site scripting (XSS)
Code: React escaping everywhere; `dangerouslySetInnerHTML` is used for JSON-LD (`<` escaped) and fixed scripts only. Video embeds are built from an allow-list of hosts. The CSP needs `script-src 'unsafe-inline'` because pages are prerendered without nonces.
- [x] Raw HTML sinks, scanned 2026-12-02: four `dangerouslySetInnerHTML`, two JSON-LD with `<` escaped, two fixed constants (sidebar state, listing filter mark); none takes user text
- [ ] Verify tomorrow: `<img src=x onerror=alert(1)>` in product title, order note, ticket, review, customer name and page content renders as text
- [ ] Accepted risk to confirm: `'unsafe-inline'` scripts, and `img-src https:`

## 6. Uploads and storage
Code: images are recognized by their bytes (JPEG, PNG, WebP), not by name or declared type; sizes and dimensions are capped; keys are random and validated. `/media` sends `nosniff` and a `sandbox` CSP. Local storage is refused in production. The S3 driver signs each request (SigV4), refuses redirects, has a 20 s timeout and never puts provider responses in errors. Uploaded images are not re-encoded, but metadata (EXIF location, comments, anything after the image) is removed before storage (`lib/image-strip.ts`, unit tested for JPEG); malformed files are refused. Images uploaded before 2026-11-30 keep their metadata.
- [ ] Verify tomorrow: an HTML or SVG file renamed `.png` is refused
- [ ] Verify tomorrow: put, get and delete against the real bucket; the bucket is private and the key cannot list other buckets
- [ ] Verify: a phone photo with a location uploads without it, and looks the same (JPEG, PNG and WebP)
- [ ] Decide: upload existing images again to remove their metadata

## 7. Secrets and logs
Code: environment variables are validated at boot; the database stores only the **names** of credential variables. The logger redacts passwords, tokens, cookies, phone and email fields; audit snapshots drop credential-like keys. `.env*` is git-ignored except the template. In development only, password-reset links are logged.
- [x] Search git history for real credentials: done 2026-12-02 over all 9 commits and the uncommitted tree (ignored files such as `.env` excluded): no connection string with a password, no AWS, Resend, Stripe or Slack key, no private key; `.env.example` only ever held placeholders. Nothing to rotate
- [ ] Repeat the search on the hosting provider's copy before going live (a fresh clone or CI run)
- [ ] Verify tomorrow: staging logs after sign-in, checkout and a failed webhook contain no phone, email, token or URL with a secret
- [ ] Verify tomorrow: database role hardening from OPERATIONS §8 on staging
- Request IDs: the proxy replaces a client's `x-request-id` on `/admin` and `/account`. Elsewhere a visitor can choose a UUID for their own entries; it proves nothing about who wrote them
- `/api/vitals` is public: same origin, 2 KB, strict schema, 300 lines a minute per process, page shape only (no slug, token or query)
- SMTP: TLS 1.2 or newer before sign-in, certificate checked, public host names and ports 465/587/2525 only, line breaks refused in addresses, credentials removed from error texts. Not verified against a real server
- [ ] Verify: no credential or address in logs after a refused SMTP sign-in and a refused recipient

## 8. CSV
Code: every export uses `lib/csv.ts`: cells starting with `= + - @`, tab, carriage return or line feed get a leading apostrophe; quotes and line breaks are quoted. Exports need their own permission; contact details are masked without `customers.pii`. Customer and order exports are audited.
- [ ] Verify tomorrow: a customer named `=HYPERLINK("http://x","y")` opens as text in Excel and LibreOffice
- [ ] Decide: also neutralize cells with spaces before `=`
- [ ] Decide: free text (customer name, order note) may contain contact details typed by people; it is exported as is

## 9. Webhooks
Code: size-capped; the Meta signature (HMAC-SHA256 over the raw body, constant-time) is verified before parsing; unconfigured endpoints answer 404; delivery receipts are deduplicated. SMS receipts may carry their token in the query string when a gateway cannot send headers. None was verified against a live provider. Payment and courier webhooks were being built in parallel when this was written: review them with the same list.
- [ ] Verify tomorrow: wrong, missing and replayed signatures; a body over the limit without `Content-Length`
- [ ] Verify tomorrow: proxy access logs do not keep the SMS token query string
- [ ] Verify before any gateway goes live: amount, currency and order are checked against our own record and a duplicate success is ignored

- Outgoing requests have a ceiling per provider and honour `Retry-After` (2026-12-02, `provider-rate-limit.test.ts`): a bulk job cannot flood a provider, and a call unsafe to repeat is still sent once

## 10. Personal data
Code: phone, email and address are masked without `customers.pii`. Opening a customer or an order with it writes one audit entry per person, record and day. Order search by part of a phone number now needs `customers.pii` (it allowed guessing a masked number). Invoices print the buyer's contact details to anyone with `invoices.view`.
- [ ] Verify tomorrow: the Courier operator and Finance roles see masked details on order pages, lists, packing slips and exports
- [ ] Verify tomorrow: opening the same customer twice writes one entry; the next business day writes another
- [ ] Decide: should invoices mask contact details on screen without `customers.pii`?

## 11. Money
Code: integer minor units; guarded updates; order and refund changes take row locks; refund requests are idempotent and limited to what was paid, again by database CHECKs and triggers. A gateway refund is completed only by the gateway hook.
- [ ] Verify tomorrow: two tabs requesting a full refund at once create one; a double click creates one
- [ ] Verify tomorrow: cancelled and failed refunds free their amount; a paid-out one cannot be changed, even in SQL
- [ ] Decide: one person can request and pay out a refund; require two?

## 12. Headers, dependencies, platform
Code: CSP, HSTS (not in development), `X-Frame-Options: DENY`, `nosniff`, referrer and permissions policies in `next.config.ts`.
- [ ] Verify tomorrow: headers on staging for a page, `/media` and an error page
- [ ] Verify tomorrow: `pnpm audit` and Next.js advisories
- [ ] Verify tomorrow: the proxy overwrites `X-Forwarded-For` (rate limits trust its first value)
- [ ] Remove `package-lock.json`: pnpm is the package manager, and two lockfiles can drift
