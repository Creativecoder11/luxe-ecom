/**
 * Module registry: the single source of truth for what exists, which release it belongs to
 * and how far it is built (D-013). Navigation, placeholder pages and docs/STATUS.md follow it.
 *
 * Build status meanings:
 *   planned      no code yet
 *   shell        layout/navigation only, no data or behaviour
 *   partial      some workflows work against the database
 *   implemented  all scoped workflows work against the database
 *   tested       implemented + automated tests cover acceptance criteria
 *
 * Never set a status above what the code and tests actually support.
 */

export type BuildStatus = "planned" | "shell" | "partial" | "implemented" | "tested";
export type Release = 1 | 2 | 3;

export type AdminGroup =
  | "Overview"
  | "Sales"
  | "Catalog"
  | "Inventory"
  | "Fulfilment"
  | "Customers"
  | "Marketing"
  | "Finance"
  | "Insights"
  | "System"
  | "Later releases";

export interface AdminModule {
  key: string;
  /** Permission required to see the module (navigation and pages). */
  permission: string;
  label: string;
  /** Path under /admin; "" is the dashboard. */
  path: string;
  group: AdminGroup;
  release: Release;
  /** Playbook gate that makes it functional. */
  gate: number;
  status: BuildStatus;
  summary: string;
  /** Needs an external provider contract/credentials before it can be active. */
  requiresProvider?: boolean;
  /**
   * Optional module: off until the owner switches it on in Settings → Modules. While off it is hidden from
   * navigation, its pages are 404 and its services refuse to run (src/modules/features).
   */
  flagged?: boolean;
  /** Pages of this module that other permissions open, for roles without `permission` (first match wins). */
  entryPoints?: readonly { permission: string; path: string }[];
}

export const ADMIN_GROUP_ORDER: readonly AdminGroup[] = [
  "Overview",
  "Sales",
  "Catalog",
  "Inventory",
  "Fulfilment",
  "Customers",
  "Marketing",
  "Finance",
  "Insights",
  "System",
  "Later releases",
];

export const adminModules: readonly AdminModule[] = [
  { key: "dashboard", permission: "reports.view", label: "Dashboard", path: "", group: "Overview", release: 1, gate: 7, status: "partial", summary: "What waits for you, and live KPIs computed from orders, payments, stock, couriers and CRM records." },

  { key: "orders", permission: "orders.view", label: "Orders", path: "orders", group: "Sales", release: 1, gate: 4, status: "implemented", summary: "Unified queue for website, Facebook-manual and phone orders: validated status workflow, manual courier tracking, internal notes, bulk updates and invoices." },
  { key: "returns", permission: "returns.manage", label: "Returns", path: "returns", group: "Sales", release: 1, gate: 4, status: "implemented", summary: "Return requests, inspection, restock decisions and refund or credit outcomes." },
  { key: "confirmations", permission: "support.view", label: "Confirmation calls", path: "orders/confirmations", group: "Sales", release: 1, gate: 5, status: "implemented", summary: "Orders awaiting confirmation, in calling order, with every call attempt logged." },
  { key: "omnichannel", permission: "orders.view", label: "Channels", path: "omnichannel", group: "Sales", release: 1, gate: 4, status: "implemented", summary: "Order sources and their connection state. Facebook is manual entry until Meta APIs are approved." },
  { key: "inbox", permission: "channels.manage", label: "Channel inbox", path: "omnichannel/inbox", group: "Sales", release: 2, gate: 9, status: "partial", flagged: true, requiresProvider: true, summary: "Conversations from a connected Meta app. Unconfigured until approved." },

  { key: "products", permission: "catalog.view", label: "Products", path: "catalog/products", group: "Catalog", release: 1, gate: 2, status: "implemented", summary: "Multi-category products, variants, SKUs, tags, media, pricing, SEO and publishing." },
  { key: "categories", permission: "catalog.view", label: "Categories", path: "catalog/categories", group: "Catalog", release: 1, gate: 2, status: "implemented", summary: "Category tree with category-specific attribute templates." },
  { key: "attributes", permission: "catalog.view", label: "Attributes", path: "catalog/attributes", group: "Catalog", release: 1, gate: 2, status: "implemented", summary: "Typed attribute definitions (size, shade, material, specs, warranty…)." },
  { key: "brands", permission: "catalog.view", label: "Brands", path: "catalog/brands", group: "Catalog", release: 1, gate: 2, status: "implemented", summary: "Brands shown on products and as storefront filters." },
  { key: "collections", permission: "catalog.view", label: "Collections", path: "catalog/collections", group: "Catalog", release: 1, gate: 7, status: "partial", summary: "Curated product collections shown on the storefront." },
  { key: "bundles", permission: "catalog.view", label: "Bundles", path: "catalog/bundles", group: "Catalog", release: 1, gate: 7, status: "partial", summary: "Bundles sold as one unit and stocked as their components." },
  { key: "reviews", permission: "reviews.manage", label: "Reviews", path: "catalog/reviews", group: "Catalog", release: 1, gate: 7, status: "partial", summary: "Customer reviews, shown only after moderation." },
  // PRD §6 "product comparison if enabled" (D-080): off by default; the owner switches it on in Settings → Modules.
  { key: "comparison", permission: "catalog.view", label: "Product comparison", path: "catalog/comparison", group: "Catalog", release: 1, gate: 7, status: "partial", flagged: true, summary: "Shoppers compare up to four products side by side: price, brand, category and specifications." },

  { key: "inventory", permission: "inventory.view", label: "Inventory", path: "inventory", group: "Inventory", release: 1, gate: 3, status: "implemented", summary: "Stock by variant and warehouse, movement ledger, adjustments, damaged units and low-stock alerts." },
  { key: "traceability", permission: "inventory.view", label: "Batches and serials", path: "inventory/traceability", group: "Inventory", release: 1, gate: 7, status: "partial", summary: "Batch, expiry and serial records for products that require them." },
  { key: "transfers", permission: "inventory.transfer", label: "Transfers", path: "inventory/transfers", group: "Inventory", release: 2, gate: 9, status: "partial", flagged: true, summary: "Warehouses and stock transfers between them." },
  { key: "purchasing", permission: "purchasing.view", label: "Purchasing", path: "purchasing", group: "Inventory", release: 1, gate: 3, status: "implemented", summary: "Suppliers, purchase orders and goods receipts." },
  { key: "payables", permission: "payables.view", label: "Supplier bills", path: "purchasing/bills", group: "Inventory", release: 2, gate: 9, status: "partial", flagged: true, summary: "Supplier bills, payments and balances." },

  { key: "couriers", permission: "couriers.view", label: "Couriers", path: "couriers", group: "Fulfilment", release: 1, gate: 6, status: "partial", summary: "Courier booking, parcel labels, shipment timeline, cancellations, exceptions, delivery targets and COD remittance. Courier APIs stay unconfigured until credentials exist.", requiresProvider: true },

  { key: "crm", permission: "customers.view", label: "Customers", path: "crm/customers", group: "Customers", release: 1, gate: 5, status: "implemented", summary: "One record per customer: contact, tags, consent, notes, orders, returns, calls and tickets on a single timeline." },
  { key: "leads", permission: "customers.view", label: "Leads", path: "crm/leads", group: "Customers", release: 1, gate: 5, status: "implemented", summary: "Inquiries from people who have not ordered yet: New → Contacted → Qualified → Won or Lost." },
  { key: "tasks", permission: "customers.view", label: "Follow-ups", path: "crm/tasks", group: "Customers", release: 1, gate: 5, status: "implemented", summary: "Follow-up tasks assigned to staff, with due and overdue reminders in the admin." },
  { key: "support", permission: "support.view", label: "Support", path: "support", group: "Customers", release: 1, gate: 5, status: "implemented", summary: "Support tickets with SLA, escalation, internal notes and reply templates; call logs with dispositions." },

  { key: "messages", permission: "messaging.view", label: "Messages", path: "messages", group: "Marketing", release: 1, gate: 6, status: "partial", summary: "Templates in English and Bangla, delivery logs, retries and worker health. SMS, email and Meta stay unconfigured until a provider is connected: nothing is sent.", requiresProvider: true },
  { key: "coupons", permission: "campaigns.manage", label: "Coupons", path: "marketing/coupons", group: "Marketing", release: 1, gate: 3, status: "implemented", summary: "Discount codes with usage limits." },
  { key: "campaigns", permission: "campaigns.manage", label: "Campaigns", path: "marketing/campaigns", group: "Marketing", release: 2, gate: 9, status: "partial", flagged: true, requiresProvider: true, summary: "Consent-governed SMS and email campaigns. Nothing is sent without a provider." },
  { key: "automation", permission: "automation.manage", label: "Automation", path: "marketing/automation", group: "Marketing", release: 2, gate: 9, status: "partial", flagged: true, summary: "Event rules that create tasks and flags." },
  { key: "content", permission: "content.manage", label: "Content", path: "content", group: "Marketing", release: 1, gate: 7, status: "partial", summary: "Homepage banners and sections, content pages, theme, announcement, social links and the returns policy." },

  { key: "payments", permission: "payments.view", label: "Payments", path: "payments", group: "Finance", release: 1, gate: 4, status: "implemented", summary: "COD collection and remittance tracking, separate from order status." },
  { key: "invoices", permission: "invoices.view", label: "Invoices", path: "invoices", group: "Finance", release: 1, gate: 4, status: "implemented", summary: "Sequential invoices, printable and PDF copies, and credit notes." },
  { key: "finance", permission: "finance.view", label: "Finance", path: "finance", group: "Finance", release: 1, gate: 7, status: "partial", summary: "Expenses, COD settlements and purchase cost. Operational reports, not formal accounts." },

  { key: "reports", permission: "reports.view", label: "Reports", path: "reports", group: "Insights", release: 1, gate: 7, status: "partial", summary: "Sales, product, channel, attribution, inventory, courier, CRM and enabled-module reports with published definitions." },

  { key: "settings", permission: "settings.view", label: "Settings", path: "settings", group: "System", release: 1, gate: 3, status: "partial", summary: "Business identity, VAT, Cash on Delivery, checkout rules, delivery zones, integrations, policies and optional modules." },
  { key: "staff", permission: "staff.view", label: "Staff & roles", path: "staff", group: "System", release: 1, gate: 2, status: "implemented", summary: "Staff accounts, roles, granular permissions, record limits and teams." },
  { key: "audit-logs", permission: "audit.view", label: "Audit log", path: "audit-logs", group: "System", release: 1, gate: 2, status: "implemented", summary: "Append-only record of privileged actions." },

  { key: "pos", permission: "pos.sell", label: "POS", path: "pos", group: "Later releases", release: 2, gate: 9, status: "partial", flagged: true, summary: "Cash-only retail point of sale: barcode scanning, shifts, receipts and returns." },
  { key: "wholesale", permission: "wholesale.view", label: "Wholesale", path: "wholesale", group: "Later releases", release: 2, gate: 9, status: "partial", flagged: true, summary: "Wholesale accounts, price lists, quotes and credit." },
  { key: "dealers", permission: "distribution.view", label: "Dealers", path: "dealers", group: "Later releases", release: 3, gate: 10, status: "partial", flagged: true, summary: "Dealer and distributor management." },
  { key: "sales-reps", permission: "distribution.view", label: "Sales reps", path: "sales-reps", group: "Later releases", release: 3, gate: 10, status: "partial", flagged: true, summary: "Sales representatives, their own working page and commissions." },
  { key: "accounts", permission: "accounting.view", label: "Accounting", path: "accounts", group: "Later releases", release: 3, gate: 10, status: "partial", flagged: true, summary: "General ledger, journals, automatic posting, bank matching, opening balances and year-end closing." },
  { key: "production", permission: "production.view", label: "Production", path: "production", group: "Later releases", release: 3, gate: 10, status: "partial", flagged: true, summary: "Bills of materials and work orders." },
  { key: "import-export", permission: "trade.view", label: "Import / LC", path: "import-export", group: "Later releases", release: 3, gate: 10, status: "partial", flagged: true, summary: "Import/export shipments and LC document tracking." },
  { key: "hr", permission: "hr.view", label: "HR", path: "hr", group: "Later releases", release: 3, gate: 10, status: "partial", flagged: true, entryPoints: [{ permission: "hr.approve", path: "hr/leave" }, { permission: "hr.manage", path: "hr/attendance" }], summary: "Employee records, attendance and leave, and each employee's own page." },
  { key: "approvals", permission: "approvals.view", label: "Approvals", path: "approvals", group: "Later releases", release: 3, gate: 10, status: "partial", flagged: true, entryPoints: [{ permission: "approvals.decide", path: "approvals" }, { permission: "approvals.request", path: "approvals" }, { permission: "approvals.manage", path: "approvals/chains" }], summary: "Approval chains, delegation, and decisions carried out on purchase orders, leave, journal entries and commissions." },
];

export function adminHref(module: Pick<AdminModule, "path">): string {
  return module.path ? `/admin/${module.path}` : "/admin";
}

export function findAdminModuleByPath(path: string): AdminModule | undefined {
  return adminModules.find((m) => m.path === path);
}

/** Release 2/3 modules are never navigable until built (PRD §18). */
export function isNavigable(module: AdminModule): boolean {
  return module.release === 1 || module.status !== "planned";
}

export const STATUS_LABEL: Record<BuildStatus, string> = {
  planned: "Not built yet",
  shell: "Layout preview",
  partial: "Partially available",
  implemented: "Available",
  tested: "Available",
};

/** Customer account sections (all become functional in the gates listed). */
export const accountSections: readonly { label: string; href: string; gate: number; status: BuildStatus; /** Shown only to customers who may use it. */ optional?: boolean }[] = [
  { label: "Overview", href: "/account", gate: 2, status: "implemented" },
  { label: "Orders", href: "/account/orders", gate: 3, status: "implemented" },
  { label: "Wishlist", href: "/account/wishlist", gate: 3, status: "implemented" },
  { label: "Addresses", href: "/account/addresses", gate: 3, status: "implemented" },
  { label: "Returns", href: "/account/returns", gate: 4, status: "implemented" },
  { label: "Support", href: "/account/support", gate: 5, status: "implemented" },
  { label: "Wholesale", href: "/account/wholesale", gate: 9, status: "partial", optional: true },
  { label: "Profile", href: "/account/profile", gate: 2, status: "implemented" },
];

/** Admin routes reachable without a staff session. */
export const PUBLIC_ADMIN_PATHS: ReadonlySet<string> = new Set(["/admin/login"]);

/**
 * Whether a path under /admin or /account maps to a registered, navigable section.
 * Used by src/proxy.ts to return a real HTTP 404 before rendering (a streamed notFound()
 * can only produce a soft 404 under Partial Prerendering).
 */
export function isKnownShellPath(pathname: string): boolean {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (path === "/admin" || path === "/account") return true;
  if (PUBLIC_ADMIN_PATHS.has(path)) return true;
  if (path === "/admin/change-password") return true;
  if (path.startsWith("/admin/")) {
    return adminModules.some((m) => {
      if (!m.path || !isNavigable(m)) return false;
      const href = adminHref(m);
      // Unbuilt modules have exactly one placeholder page; built modules own their sub-routes.
      return m.status === "planned" ? path === href : path === href || path.startsWith(`${href}/`);
    });
  }
  if (path.startsWith("/account/")) {
    // Built sections own their sub-routes (e.g. /account/orders/ORD-…); planned ones have one placeholder.
    return accountSections.some(
      (s) => path === s.href || (s.href !== "/account" && s.status !== "planned" && path.startsWith(`${s.href}/`)),
    );
  }
  return true;
}
