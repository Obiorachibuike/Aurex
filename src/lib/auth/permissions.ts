/** Permission catalogue. Roles are stored in the database and mapped to these keys. */
const BASE_PERMISSIONS = {
  "admin.access": "Access the administration dashboard",
  "products.manage": "Create, edit and archive products, categories, brands and devices",
  "inventory.manage": "Adjust stock levels and view inventory reports",
  "orders.view": "View all customer orders",
  "orders.manage": "Update order fulfilment status and cancellations",
  "payments.manage": "Verify payments and process refunds",
  "customers.view": "View customer accounts",
  "customers.manage": "Manage customers, customer groups and wholesale approvals",
  "marketing.manage": "Manage coupons, discounts and reviews",
  "support.manage": "Handle support tickets and escalated conversations",
  "ai.manage": "Configure the AI assistant and knowledge base",
  "settings.manage": "Change store, payment, shipping and tax configuration",
  "audit.view": "View audit logs",
  "staff.manage": "Assign staff roles",
  "pos.access": "Access the in-store point of sale",
  "pos.checkout": "Complete and record point-of-sale sales",
  "pos.shift": "Open and close cashier shifts and record cash movements",
  "branches.manage": "Create and configure branches, warehouses and staff branch assignments",
  "inventory.transfer": "Request, approve, dispatch and receive stock transfers and adjustments",
  "procurement.manage": "Manage suppliers, purchase orders and goods receiving",
  "procurement.approve": "Approve or reject purchase orders and stock transfers",
  "goods.receive": "Record goods received notes against purchase orders",
  "finance.view": "View financial dashboards, ledgers and reports",
  "finance.manage": "Record income, expenses and post accounting journal entries",
  "finance.reconcile": "Run payment provider reconciliation",
  "ai.analyst": "Ask the AI business analyst questions about business data",
  "customer_finance.view": "View customer financial accounts, debt and statements",
  "customer_finance.manage": "Record customer charges, credits, adjustments and opening balances",
  "customer_finance.payments": "Record customer payments and allocate them to invoices",
  "customer_finance.refunds": "Approve financial refunds and reverse customer ledger entries",
  "customer_finance.reconcile": "Run customer ledger reconciliation and repair cached balances",
  "customer_finance.export": "Export customer debt, ledger and statement reports",
  "inventory.reconcile": "Run inventory reconciliation and post correction movements",
  "inventory.returns": "Approve, receive and restock customer returns",
  "quotations.manage": "Prepare, submit, revise and decide customer quotations",
  "quotations.override": "Add approved quotations to orders without customer approval (reason required)",
  "agents.sales": "Open the Sales Agent workspace: today's sales, quotations, unanswered questions and low-stock follow-ups",
  "agents.orders": "Open the Order Agent workspace: orders awaiting fulfilment, payment or attention",
  "agents.customers": "Open the Customer Agent workspace: support tickets, customer questions and wholesale applications",
} as const;

const ADVANCED_RESOURCES = [
  "products", "categories", "brands", "orders", "pos", "inventory", "warehouses", "transfers",
  "customers", "suppliers", "finance", "reports", "documents", "whatsapp", "marketing", "ai", "staff", "configuration",
] as const;
const ADVANCED_ACTIONS = ["view", "create", "edit", "delete", "approve", "export", "manage", "configure"] as const;
const ADVANCED_KEYS = ADVANCED_RESOURCES.flatMap((resource) => ADVANCED_ACTIONS.map((action) => `${resource}.${action}`)) as readonly string[];
type AdvancedPermissionKey = `${(typeof ADVANCED_RESOURCES)[number]}.${(typeof ADVANCED_ACTIONS)[number]}`;
const ADVANCED_PERMISSIONS = Object.fromEntries(
  ADVANCED_KEYS.map((key) => [key, `${key.split(".")[0]!.replace(/_/g, " ")} — ${key.split(".")[1]} access`]),
) as Record<AdvancedPermissionKey, string>;

export const PERMISSIONS = { ...BASE_PERMISSIONS, ...ADVANCED_PERMISSIONS } as const;

export type PermissionKey = keyof typeof PERMISSIONS;
const ALL = Object.keys(PERMISSIONS) as PermissionKey[];

/**
 * Resolves an exact permission grant. A resource-level `manage` grant implies the granular
 * actions for that same resource (for example `inventory.manage` satisfies `inventory.edit`).
 * The server and the admin navigation must use this same rule so a custom role can actually
 * reach the screens its permissions describe.
 */
export function permissionGranted(granted: readonly string[], permission: string): boolean {
  if (granted.includes(permission)) return true;
  const separator = permission.lastIndexOf(".");
  if (separator <= 0) return false;
  const resource = permission.slice(0, separator);
  const action = permission.slice(separator + 1);
  if (action === "manage") return false;
  return granted.includes(`${resource}.manage`);
}

export const ROLE_KEYS = [
  "customer",
  "wholesale_customer",
  "support_agent",
  "sales_agent",
  "order_agent",
  "customer_agent",
  "cashier",
  "branch_manager",
  "inventory_manager",
  "warehouse_staff",
  "sales_manager",
  "marketing_manager",
  "finance_staff",
  "accountant",
  "procurement_officer",
  "store_manager",
  "warehouse_supervisor",
  "sales_associate",
  "finance_manager",
  "admin",
  "super_admin",
] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

export const SYSTEM_ROLES: Record<RoleKey, { name: string; description: string; isStaff: boolean; permissions: PermissionKey[] }> = {
  customer: { name: "Customer", description: "Retail customer", isStaff: false, permissions: [] },
  wholesale_customer: { name: "Wholesale customer", description: "Approved wholesale buyer", isStaff: false, permissions: [] },
  support_agent: {
    name: "Customer Support",
    description: "Handles customer service, orders and escalations",
    isStaff: true,
    permissions: ["admin.access", "orders.view", "customers.view", "support.manage", "whatsapp.view", "whatsapp.create", "whatsapp.edit"],
  },
  sales_agent: {
    name: "Sales Agent",
    description: "Works sales leads: today's sales, quotations, customer questions and low-stock follow-ups",
    isStaff: true,
    permissions: ["admin.access", "agents.sales", "orders.view", "quotations.manage", "customers.view", "products.view", "inventory.view"],
  },
  order_agent: {
    name: "Order Agent",
    description: "Works the order queue: fulfilment, dispatch, payment follow-up and stale reservations",
    isStaff: true,
    permissions: ["admin.access", "agents.orders", "orders.view", "orders.manage", "customers.view", "inventory.view", "documents.view", "documents.create"],
  },
  customer_agent: {
    name: "Customer Agent",
    description: "Looks after customers: support tickets, product questions and wholesale applications",
    isStaff: true,
    permissions: ["admin.access", "agents.customers", "customers.view", "customers.manage", "support.manage", "orders.view", "whatsapp.view", "whatsapp.create"],
  },
  cashier: {
    name: "Cashier",
    description: "Creates in-store sales using the shared product catalogue and inventory",
    isStaff: true,
    permissions: ["admin.access", "pos.access", "pos.checkout", "pos.shift", "customer_finance.view", "customer_finance.payments"],
  },
  branch_manager: {
    name: "Branch manager",
    description: "Runs an assigned branch: sales, stock, transfers and branch reporting",
    isStaff: true,
    permissions: [
      "admin.access", "orders.view", "orders.manage", "customers.view", "inventory.manage", "inventory.transfer",
      "procurement.manage", "goods.receive", "pos.access", "pos.checkout", "pos.shift", "finance.view", "audit.view", "ai.analyst",
      "warehouses.view", "warehouses.create", "warehouses.edit", "inventory.view", "inventory.create", "inventory.edit", "inventory.export",
      "transfers.view", "transfers.create", "transfers.edit", "documents.view", "documents.create", "marketing.view", "ai.view",
      "customer_finance.view", "customer_finance.manage", "customer_finance.payments", "customer_finance.refunds", "customer_finance.reconcile", "customer_finance.export", "inventory.reconcile", "inventory.returns",
    ],
  },
  inventory_manager: {
    name: "Inventory manager",
    description: "Manages catalogue and stock",
    isStaff: true,
    permissions: ["admin.access", "products.manage", "inventory.manage", "inventory.transfer", "procurement.manage", "goods.receive", "branches.manage", "orders.view", "warehouses.view", "warehouses.create", "warehouses.edit", "warehouses.manage", "inventory.view", "inventory.create", "inventory.edit", "inventory.approve", "inventory.export", "inventory.reconcile", "inventory.returns", "transfers.view", "transfers.create", "transfers.edit", "transfers.approve", "documents.view", "documents.create"],
  },
  warehouse_staff: {
    name: "Warehouse staff",
    description: "Handles stock receiving, picking and warehouse operations",
    isStaff: true,
    permissions: ["admin.access", "inventory.manage", "inventory.transfer", "goods.receive", "orders.view", "warehouses.view", "inventory.view", "inventory.create", "inventory.edit", "inventory.returns", "transfers.view", "transfers.create", "transfers.edit", "documents.view"],
  },
  sales_manager: {
    name: "Sales manager",
    description: "Manages orders, customers and sales performance",
    isStaff: true,
    permissions: ["admin.access", "orders.view", "orders.manage", "customers.view", "customers.manage", "payments.manage", "pos.access", "pos.checkout", "pos.shift", "finance.view", "audit.view", "documents.view", "documents.create", "documents.export", "whatsapp.view", "whatsapp.create", "marketing.view", "ai.view", "customer_finance.view", "customer_finance.payments", "customer_finance.export", "inventory.returns"],
  },
  marketing_manager: {
    name: "Marketing manager",
    description: "Manages campaigns, coupons and customer engagement",
    isStaff: true,
    permissions: ["admin.access", "marketing.manage", "marketing.view", "marketing.create", "marketing.edit", "marketing.configure", "customers.view", "customers.manage", "ai.manage", "ai.view", "ai.analyst", "whatsapp.view", "whatsapp.create", "whatsapp.edit", "whatsapp.manage"],
  },
  finance_staff: {
    name: "Finance staff",
    description: "Views payments, refunds and financial reports",
    isStaff: true,
    permissions: ["admin.access", "orders.view", "payments.manage", "finance.view", "audit.view", "finance.create", "finance.edit", "finance.export", "documents.view", "documents.create", "documents.export", "customer_finance.view", "customer_finance.manage", "customer_finance.payments", "customer_finance.refunds", "customer_finance.reconcile", "customer_finance.export", "inventory.reconcile", "inventory.returns"],
  },
  accountant: {
    name: "Accountant",
    description: "Maintains the general ledger, income, expenses and reconciliations",
    isStaff: true,
    permissions: [
      "admin.access", "orders.view", "payments.manage", "finance.view", "finance.manage", "finance.reconcile",
      "procurement.manage", "customers.view", "audit.view", "ai.analyst",
      "finance.create", "finance.edit", "finance.export", "documents.view", "documents.create", "documents.export",
      "customer_finance.view", "customer_finance.manage", "customer_finance.payments", "customer_finance.refunds", "customer_finance.reconcile", "customer_finance.export", "inventory.reconcile", "inventory.returns",
    ],
  },
  procurement_officer: {
    name: "Procurement officer",
    description: "Buys stock: suppliers, purchase orders, receiving and reorder suggestions",
    isStaff: true,
    permissions: ["admin.access", "procurement.manage", "procurement.approve", "goods.receive", "inventory.manage", "inventory.transfer", "orders.view", "finance.view", "documents.view", "documents.create", "documents.export", "warehouses.view", "inventory.view"],
  },
  warehouse_supervisor: {
    name: "Warehouse supervisor",
    description: "Approves cycle counts, oversees receiving, picking and warehouse operations",
    isStaff: true,
    permissions: [
      "admin.access", "inventory.manage", "inventory.transfer", "goods.receive", "orders.view", "procurement.manage",
      "warehouses.view", "warehouses.create", "warehouses.edit", "warehouses.approve", "warehouses.manage",
      "transfers.view", "transfers.create", "transfers.edit", "transfers.approve", "transfers.manage",
      "inventory.view", "inventory.create", "inventory.edit", "inventory.approve", "inventory.export",
      "products.view", "documents.view", "documents.create", "reports.view", "inventory.reconcile", "inventory.returns",
    ],
  },
  sales_associate: {
    name: "Sales associate",
    description: "Handles customers, orders and point-of-sale selling",
    isStaff: true,
    permissions: [
      "admin.access", "pos.access", "pos.checkout", "orders.view", "orders.create", "orders.edit",
      "customers.view", "customers.create", "customers.edit", "products.view", "inventory.view",
      "documents.view", "documents.create", "reports.view",
    ],
  },
  finance_manager: {
    name: "Finance manager",
    description: "Approves refunds, limits and financial reporting",
    isStaff: true,
    permissions: [
      "admin.access", "orders.view", "payments.manage", "finance.view", "finance.manage", "finance.reconcile",
      "procurement.manage", "customers.view", "audit.view", "ai.analyst",
      "finance.view", "finance.create", "finance.edit", "finance.approve", "finance.export", "finance.manage", "finance.configure",
      "reports.view", "reports.export", "documents.view", "documents.create", "documents.approve", "documents.export",
      "customer_finance.view", "customer_finance.manage", "customer_finance.payments", "customer_finance.refunds", "customer_finance.reconcile", "customer_finance.export", "inventory.reconcile", "inventory.returns",
    ],
  },
  store_manager: {
    name: "Store manager",
    description: "Manages day-to-day store operations",
    isStaff: true,
    permissions: [
      "admin.access", "products.manage", "inventory.manage", "inventory.transfer", "branches.manage", "orders.view", "orders.manage",
      "customers.view", "customers.manage", "marketing.manage", "support.manage", "ai.manage", "ai.analyst",
      "pos.access", "pos.checkout", "pos.shift", "procurement.manage", "procurement.approve", "goods.receive",
      "finance.view", "finance.manage", "audit.view",
      "warehouses.view", "warehouses.create", "warehouses.edit", "warehouses.manage", "inventory.view", "inventory.create", "inventory.edit", "inventory.approve", "inventory.export",
      "transfers.view", "transfers.create", "transfers.edit", "transfers.approve", "documents.view", "documents.create", "documents.approve", "documents.export",
      "marketing.view", "marketing.create", "marketing.edit", "whatsapp.view", "whatsapp.create", "whatsapp.edit", "whatsapp.manage", "ai.view", "configuration.view",
      "customer_finance.view", "customer_finance.manage", "customer_finance.payments", "customer_finance.refunds", "customer_finance.reconcile", "customer_finance.export", "inventory.reconcile", "inventory.returns",
    ],
  },
  admin: {
    name: "Administrator",
    description: "Full store management",
    isStaff: true,
    permissions: ALL.filter((p) => p !== "staff.manage"),
  },
  super_admin: { name: "Super administrator", description: "Unrestricted access including staff roles", isStaff: true, permissions: ALL },
};

/** Default primary / main administrator email address. Always retains protected super_admin privileges. */
export const MAIN_ADMIN_EMAIL = "obiorachibuike22@gmail.com";

const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeAdminEmail(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

export function getMainAdminEmail(source?: Record<string, string | undefined>): string {
  const envSource: Record<string, string | undefined> = source ?? (typeof process !== "undefined" ? process.env : {});
  const configured = normalizeAdminEmail(envSource.MAIN_ADMIN_EMAIL);
  return SIMPLE_EMAIL_RE.test(configured) ? configured : MAIN_ADMIN_EMAIL;
}

export function isMainAdminEmail(email: string | null | undefined, source?: Record<string, string | undefined>): boolean {
  const normalized = normalizeAdminEmail(email);
  return normalized.length > 0 && normalized === getMainAdminEmail(source);
}
