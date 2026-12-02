/** Permission catalogue. Roles are stored in the database and mapped to these keys. */
export const PERMISSIONS = {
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
} as const;

export type PermissionKey = keyof typeof PERMISSIONS;
const ALL = Object.keys(PERMISSIONS) as PermissionKey[];

export const ROLE_KEYS = [
  "customer",
  "wholesale_customer",
  "support_agent",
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
    permissions: ["admin.access", "orders.view", "customers.view", "support.manage"],
  },
  cashier: {
    name: "Cashier",
    description: "Creates in-store sales using the shared product catalogue and inventory",
    isStaff: true,
    permissions: ["admin.access", "pos.access", "pos.checkout", "pos.shift"],
  },
  branch_manager: {
    name: "Branch manager",
    description: "Runs an assigned branch: sales, stock, transfers and branch reporting",
    isStaff: true,
    permissions: [
      "admin.access", "orders.view", "orders.manage", "customers.view", "inventory.manage", "inventory.transfer",
      "procurement.manage", "goods.receive", "pos.access", "pos.checkout", "pos.shift", "finance.view", "audit.view", "ai.analyst",
    ],
  },
  inventory_manager: {
    name: "Inventory manager",
    description: "Manages catalogue and stock",
    isStaff: true,
    permissions: ["admin.access", "products.manage", "inventory.manage", "inventory.transfer", "procurement.manage", "goods.receive", "branches.manage", "orders.view"],
  },
  warehouse_staff: {
    name: "Warehouse staff",
    description: "Handles stock receiving, picking and warehouse operations",
    isStaff: true,
    permissions: ["admin.access", "inventory.manage", "inventory.transfer", "goods.receive", "orders.view"],
  },
  sales_manager: {
    name: "Sales manager",
    description: "Manages orders, customers and sales performance",
    isStaff: true,
    permissions: ["admin.access", "orders.view", "orders.manage", "customers.view", "customers.manage", "payments.manage", "pos.access", "pos.checkout", "pos.shift", "branches.manage", "finance.view", "audit.view"],
  },
  marketing_manager: {
    name: "Marketing manager",
    description: "Manages campaigns, coupons and customer engagement",
    isStaff: true,
    permissions: ["admin.access", "marketing.manage", "customers.view", "ai.manage"],
  },
  finance_staff: {
    name: "Finance staff",
    description: "Views payments, refunds and financial reports",
    isStaff: true,
    permissions: ["admin.access", "orders.view", "payments.manage", "finance.view", "audit.view"],
  },
  accountant: {
    name: "Accountant",
    description: "Maintains the general ledger, income, expenses and reconciliations",
    isStaff: true,
    permissions: [
      "admin.access", "orders.view", "payments.manage", "finance.view", "finance.manage", "finance.reconcile",
      "procurement.manage", "customers.view", "audit.view", "ai.analyst",
    ],
  },
  procurement_officer: {
    name: "Procurement officer",
    description: "Buys stock: suppliers, purchase orders, receiving and reorder suggestions",
    isStaff: true,
    permissions: ["admin.access", "procurement.manage", "procurement.approve", "goods.receive", "inventory.manage", "inventory.transfer", "orders.view", "finance.view"],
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
