/**
 * Permission catalog (deny by default). Keys are `<module>.<verb>`; roles store key arrays.
 * The system role matrix mirrors docs/ARCHITECTURE.md §6 (pending owner sign-off).
 */

export const PERMISSION_GROUPS = {
  Catalog: {
    "catalog.view": "View products, categories, attributes and brands",
    "catalog.create": "Create products and catalog records",
    "catalog.update": "Edit products and catalog records",
    "catalog.publish": "Publish and unpublish products",
    "catalog.archive": "Archive products and catalog records",
    "catalog.delete": "Delete never-published drafts",
    "catalog.import": "Import products from CSV",
    "catalog.export": "Export products to CSV",
  },
  Inventory: {
    "inventory.view": "View stock levels and the movement ledger",
    "inventory.adjust": "Adjust stock with a reason",
    "inventory.transfer": "Manage warehouses and transfer stock between them",
    "purchasing.view": "View suppliers and purchase orders",
    "purchasing.manage": "Create purchase orders and receive goods",
    "purchasing.approve": "Approve purchase orders",
  },
  Orders: {
    "orders.view": "View orders",
    "orders.create": "Create manual (Facebook/phone) orders",
    "orders.update": "Confirm and progress orders, add notes",
    "orders.cancel": "Cancel orders",
    "orders.export": "Export orders",
    "orders.assign": "Assign orders to staff and resolve risk flags",
    "returns.manage": "Process return requests",
  },
  Fulfilment: {
    "couriers.view": "View shipments",
    "couriers.manage": "Book and update shipments",
    "couriers.reconcile": "Reconcile COD remittances and courier charges",
  },
  Customers: {
    "customers.view": "View customer records (contact details masked)",
    "customers.pii": "See unmasked phone, email and address",
    "customers.manage": "Edit customers, tags, leads and follow-ups",
    "customers.export": "Export customers",
    "support.view": "View support tickets and call logs",
    "support.manage": "Handle tickets and log calls",
  },
  Marketing: {
    "messaging.view": "View message templates and delivery logs",
    "messaging.manage": "Edit templates and send transactional messages",
    "campaigns.manage": "Run consented marketing campaigns and manage coupons",
    "content.manage": "Manage banners, pages and homepage content",
    "reviews.manage": "Moderate product reviews",
    "automation.manage": "Create and switch automation rules",
    "channels.manage": "Handle connected channel conversations",
  },
  Finance: {
    "payments.view": "View payments",
    "payments.record": "Record payments and COD collection",
    "payments.advance": "Take an advance on a Cash on Delivery order",
    "payments.reconcile": "Reconcile payments",
    "payments.refund": "Issue refunds",
    "invoices.view": "View invoices",
    "invoices.issue": "Issue invoices and credit notes",
    "finance.view": "View finance reports",
    "finance.manage": "Record expenses and settlements",
    "payables.view": "View supplier bills",
    "payables.manage": "Record supplier bills and payments",
  },
  "Retail and wholesale": {
    "pos.sell": "Sell at the till and run own shift",
    "pos.manage": "Manage locations, registers and all shifts",
    "wholesale.view": "View wholesale accounts, price lists and quotes",
    "wholesale.create": "Create quotes for own accounts",
    "wholesale.manage":"Manage wholesale accounts, price lists and quotes",
    "wholesale.credit": "Change credit limits and record account payments",
    "distribution.view": "View dealers, sales reps and routes",
    "distribution.manage": "Manage dealers, sales reps and routes",
    "commissions.approve": "Approve and pay sales commissions",
  },
  "ERP modules": {
    "accounting.view": "View the general ledger and its reports",
    "accounting.manage": "Manage accounts, draft journal entries and bank matching",
    "accounting.post": "Post and reverse journal entries",
    "accounting.close": "Close fiscal periods",
    "hr.view": "View employees, attendance and leave",
    "hr.manage": "Manage employees and attendance",
    "hr.approve": "Approve or reject leave",
    "production.view": "View BOMs and work orders",
    "production.manage": "Manage BOMs and run work orders",
    "trade.view": "View import/export shipments and LC references",
    "trade.manage": "Manage import/export shipments, LC references and landed cost",
    "approvals.view": "View approval requests",
    "approvals.request": "Submit approval requests",
    "approvals.decide": "Decide approval requests assigned to you",
    "approvals.manage": "Manage approval chains",
  },
  Insights: {
    "reports.view": "View dashboards and reports",
    "reports.export": "Export reports",
  },
  System: {
    "settings.view": "View business settings",
    "settings.manage": "Change business settings and integrations",
    "staff.view": "View staff accounts",
    "staff.manage": "Create, suspend and re-role staff",
    "roles.manage": "Create and edit roles",
    "audit.view": "View the audit log",
    "audit.export": "Export the audit log",
  },
} as const;

type Groups = typeof PERMISSION_GROUPS;
export type Permission = { [G in keyof Groups]: keyof Groups[G] }[keyof Groups] & string;

export const ALL_PERMISSIONS: readonly Permission[] = Object.values(PERMISSION_GROUPS).flatMap(
  (group) => Object.keys(group) as Permission[],
);

const PERMISSION_SET = new Set<string>(ALL_PERMISSIONS);

export function isPermission(value: string): value is Permission {
  return PERMISSION_SET.has(value);
}

/** Drops unknown keys (e.g. a permission removed from the catalog) and duplicates. */
export function sanitizePermissions(values: readonly string[]): Permission[] {
  return [...new Set(values.filter(isPermission))].sort();
}

export const OWNER_ROLE_KEY = "owner";

export interface SystemRoleDefinition {
  key: string;
  name: string;
  description: string;
  permissions: readonly Permission[];
}

export const SYSTEM_ROLES: readonly SystemRoleDefinition[] = [
  {
    key: OWNER_ROLE_KEY,
    name: "Business owner",
    description: "Full access, including staff, roles and settings. Cannot be edited.",
    permissions: ALL_PERMISSIONS,
  },
  {
    key: "store_admin",
    name: "Store admin",
    description: "Runs day-to-day operations across all modules.",
    permissions: ALL_PERMISSIONS.filter((p) => !["roles.manage", "audit.export"].includes(p)),
  },
  {
    key: "catalog_manager",
    name: "Catalog manager",
    description: "Owns products, categories, attributes, brands and imports.",
    permissions: [
      "catalog.view", "catalog.create", "catalog.update", "catalog.publish", "catalog.archive",
      "catalog.delete", "catalog.import", "catalog.export", "inventory.view", "reports.view",
    ],
  },
  {
    key: "order_agent",
    name: "Order agent",
    description: "Creates and confirms orders, including Facebook and phone orders.",
    permissions: [
      "catalog.view", "inventory.view", "orders.view", "orders.create", "orders.update", "orders.cancel",
      "customers.view", "customers.pii", "customers.manage", "support.view", "support.manage",
      "couriers.view", "couriers.manage", "payments.view", "invoices.view",
      // D-074: advances on COD orders are taken by Store admins and Order agents.
      "payments.advance",
    ],
  },
  {
    key: "courier_operator",
    name: "Courier operator",
    description: "Books shipments, handles delivery exceptions and returns.",
    permissions: [
      "orders.view", "orders.update", "returns.manage", "couriers.view", "couriers.manage",
      "customers.view", "support.view", "payments.view",
    ],
  },
  {
    key: "crm_agent",
    name: "CRM / call-center agent",
    description: "Customer records, follow-ups, tickets and confirmation calls.",
    permissions: [
      "orders.view", "customers.view", "customers.pii", "customers.manage", "support.view",
      "support.manage", "messaging.view", "reports.view",
    ],
  },
  {
    key: "marketing_manager",
    name: "Marketing manager",
    description: "Content, campaigns to consented customers and marketing reports.",
    permissions: [
      "catalog.view", "customers.view", "customers.export", "messaging.view", "messaging.manage",
      "campaigns.manage", "content.manage", "reports.view",
    ],
  },
  {
    key: "finance_officer",
    name: "Finance officer",
    description: "Payments, COD reconciliation, invoices, expenses and finance reports.",
    permissions: [
      "orders.view", "purchasing.view", "purchasing.approve", "couriers.view", "couriers.reconcile",
      "customers.view", "payments.view", "payments.record", "payments.reconcile", "payments.refund",
      "invoices.view", "invoices.issue", "finance.view", "finance.manage", "reports.view", "reports.export",
      "catalog.view", "inventory.view",
    ],
  },
  {
    key: "inventory_operator",
    name: "Inventory operator",
    description: "Stock adjustments, purchasing and goods receipts.",
    permissions: [
      "catalog.view", "inventory.view", "inventory.adjust", "purchasing.view", "purchasing.manage",
      "orders.view", "reports.view",
    ],
  },
  // SRS §5 roles for optional modules: their modules stay off until the owner switches them on.
  {
    key: "accountant",
    name: "Accountant",
    description: "General ledger, bank matching, payables and period close.",
    permissions: [
      "orders.view", "payments.view", "invoices.view", "finance.view", "payables.view", "payables.manage", "purchasing.view",
      "accounting.view", "accounting.manage", "accounting.post", "accounting.close", "reports.view", "reports.export",
    ],
  },
  {
    key: "hr_manager",
    name: "HR manager",
    description: "Employees, attendance and leave.",
    // reports.export: attendance CSV needs it as every export does (D-071).
    permissions: ["hr.view", "hr.manage", "hr.approve", "reports.export"],
  },
  {
    key: "pos_cashier",
    name: "POS cashier",
    description: "Sells at the till and runs their own shift.",
    permissions: ["catalog.view", "inventory.view", "pos.sell"],
  },
  {
    key: "sales_representative",
    name: "Sales representative",
    description: "Wholesale quotes, dealers and routes.",
    permissions: ["catalog.view", "inventory.view", "wholesale.view", "wholesale.create", "distribution.view"],
  },
];
