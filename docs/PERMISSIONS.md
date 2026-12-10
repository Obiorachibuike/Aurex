# Permissions, roles and branch scoping

Source of truth: [`src/lib/auth/permissions.ts`](../src/lib/auth/permissions.ts) for the catalogue and roles,
[`src/services/locations.ts`](../src/services/locations.ts) for branch scoping. This document explains the rules
those files implement; when they disagree, the code wins and this page should be corrected.

## How a check happens

Every staff route resolves the signed-in user, loads their role, and calls `requirePermission` /
`requireStaffPage` before touching data. Server actions re-check the permission on the server even when the
button that triggered them was rendered for someone who has it — a hidden button is a UI detail, not a control.

Roles live in the database and map to the keys below. `super_admin` holds every permission, including
`staff.manage`; `admin` holds everything except `staff.manage`. The account matching `MAIN_ADMIN_EMAIL`
(`obiorachibuike22@gmail.com`, overridable by the `MAIN_ADMIN_EMAIL` environment variable) always keeps
protected super-admin privileges.

## Permission catalogue

| Permission | Grants |
| --- | --- |
| `admin.access` | Access the administration dashboard |
| `products.manage` | Create, edit and archive products, categories, brands and devices |
| `inventory.manage` | Adjust stock levels and view inventory reports |
| `inventory.transfer` | Request, approve, dispatch and receive stock transfers and adjustments |
| `orders.view` | View all customer orders |
| `orders.manage` | Update order fulfilment status and cancellations |
| `payments.manage` | Verify payments and process refunds |
| `customers.view` | View customer accounts |
| `customers.manage` | Manage customers, customer groups and wholesale approvals |
| `marketing.manage` | Manage coupons, discounts and reviews |
| `support.manage` | Handle support tickets and escalated conversations |
| `ai.manage` | Configure the AI assistant and knowledge base |
| `ai.analyst` | Ask the AI business analyst questions about business data |
| `settings.manage` | Change store, payment, shipping and tax configuration |
| `audit.view` | View audit logs |
| `staff.manage` | Assign staff roles |
| `pos.access` | Access the in-store point of sale |
| `pos.checkout` | Complete and record point-of-sale sales |
| `pos.shift` | Open and close cashier shifts and record cash movements |
| `branches.manage` | Create and configure branches, warehouses and staff branch assignments |
| `procurement.manage` | Manage suppliers, purchase orders and goods receiving |
| `procurement.approve` | Approve or reject purchase orders and stock transfers |
| `goods.receive` | Record goods received notes against purchase orders |
| `finance.view` | View financial dashboards, ledgers and reports |
| `finance.manage` | Record income, expenses and post accounting journal entries |
| `finance.reconcile` | Run payment provider reconciliation |
| `warehouses.view` / `.create` / `.edit` / `.approve` / `.manage` | View and operate warehouse locations, pick lists and cycle counts |
| `documents.view` / `.create` / `.approve` / `.export` | View, create, issue/void and export/share documents |
| `whatsapp.view` / `.create` / `.edit` / `.manage` / `.configure` | Work conversations, send messages, manage consent/templates and configure accounts |
| `transfers.view` / `.create` / `.edit` / `.approve` / `.manage` | Work stock transfers |
| `reports.view` / `.export` | Read and export operational/financial reports |
| `configuration.view` / `.manage` | Read or change advanced configuration |

The resources `products`, `categories`, `brands`, `orders`, `pos`, `inventory`, `customers`, `suppliers`,
`finance`, `marketing`, `ai` and `staff` use the same granular `view/create/edit/delete/approve/export/
manage/configure` pattern where granted. `permissionGranted()` treats a resource's `manage` grant as
implying its non-`manage` granular actions, so the server and navigation use the same rule.

## Roles

| Role | Staff | Permissions |
| --- | --- | --- |
| `customer` | no | — |
| `wholesale_customer` | no | — |
| `support_agent` | yes | `admin.access`, `orders.view`, `customers.view`, `support.manage` |
| `cashier` | yes | `admin.access`, `pos.access`, `pos.checkout`, `pos.shift` |
| `branch_manager` | yes | `admin.access`, `orders.view`, `orders.manage`, `customers.view`, `inventory.manage`, `inventory.transfer`, `procurement.manage`, `goods.receive`, `pos.access`, `pos.checkout`, `pos.shift`, `finance.view`, `audit.view`, `ai.analyst` |
| `inventory_manager` | yes | `admin.access`, `products.manage`, `inventory.manage`, `inventory.transfer`, `procurement.manage`, `goods.receive`, `branches.manage`, `orders.view` |
| `warehouse_staff` | yes | `admin.access`, `inventory.manage`, `inventory.transfer`, `goods.receive`, `orders.view`, `warehouses.view`, `inventory.view/create/edit`, `transfers.view/create/edit`, `documents.view` |
| `warehouse_supervisor` | yes | Warehouse operations plus `warehouses.approve/manage`, `inventory.approve`, `transfers.approve`, `reports.view`, `documents.create` |
| `sales_manager` | yes | `admin.access`, `orders.view`, `orders.manage`, `customers.view`, `customers.manage`, `payments.manage`, `pos.access`, `pos.checkout`, `pos.shift`, `branches.manage`, `finance.view`, `audit.view` |
| `marketing_manager` | yes | `admin.access`, `marketing.manage`, `customers.view`, `ai.manage` |
| `finance_staff` | yes | `admin.access`, `orders.view`, `payments.manage`, `finance.view`, `audit.view` |
| `accountant` | yes | `admin.access`, `orders.view`, `payments.manage`, `finance.view`, `finance.manage`, `finance.reconcile`, `procurement.manage`, `customers.view`, `audit.view`, `ai.analyst` |
| `procurement_officer` | yes | `admin.access`, `procurement.manage`, `procurement.approve`, `goods.receive`, `inventory.manage`, `inventory.transfer`, `orders.view`, `finance.view` |
| `sales_associate` | yes | POS, orders and customers plus `products.view`, `inventory.view`, `documents.view/create`, `reports.view` |
| `finance_manager` | yes | Finance approval/configuration, reports and document approval/export |
| `store_manager` | yes | everything except `staff.manage`, `settings.manage`, `finance.reconcile` — see the role definition |
| `admin` | yes | every permission except `staff.manage` |
| `super_admin` | yes | every permission |

Note the deliberate separations:

- `finance.view` is read-only reporting. Posting entries needs `finance.manage`, and running a provider
  reconciliation needs `finance.reconcile`. An accountant can do all three; a branch manager can only read.
- `procurement.manage` raises purchase orders; `procurement.approve` accepts or rejects them. Give the two to
  different people where the business wants four-eyes on buying.
- `goods.receive` is separate again: the person who confirms what physically arrived need not be the buyer.

## Branch scoping

A branch scope answers one question: *which branches may this person see?* `getBranchScope(user)` resolves it
from the `user_branches` table with three rules, in order:

1. Holders of `branches.manage` — and the main administrator — are **unrestricted** and see every branch.
2. Any other staff member with at least one row in `user_branches` is **restricted** to those branches.
3. A staff member with no branch assignment is **unrestricted**. This is what keeps a single-location install
   behaving exactly as it did before branches existed: nobody has to assign themselves to a branch to see
   their own shop.

Two consequences worth knowing:

- Records with `branch_id = null` (online sales, head-office entries) are visible to everyone. They are not
  attributable to a branch, so hiding them from a branch manager would hide real revenue.
- `inventory.on_hand` is a **network-wide** sellable counter and cannot be attributed to a branch. A scoped
  reader therefore sees network stock figures, while the per-location columns (`warehouse_stock` units and
  damaged counts) are filtered to their branches. `getStockOverview` documents this in place.

Scoping is applied by the caller through a `BranchScope` value — `{ unrestricted, branchIds }` — never by
trusting an argument from the client or from the AI analyst's tool arguments. The analyst reads the scope from
the session and rejects a request for another branch with `BRANCH_ACCESS_DENIED`.

`createBranch` always creates a default warehouse for the new branch and rejects a duplicate branch code with
`BRANCH_CODE_TAKEN`.

## Admin page → permission

| Page | Permission |
| --- | --- |
| `/admin` | `admin.access` (via the layout) |
| `/admin/ai`, `/admin/ai/knowledge` | `ai.manage` |
| `/admin/analyst` | `ai.analyst` |
| `/admin/audit` | `audit.view` |
| `/admin/branches` | `branches.manage` |
| `/admin/catalog`, `/admin/products`, `/admin/products/new`, `/admin/products/[id]`, `/admin/products/import` | `products.manage` |
| `/admin/customers`, `/admin/customers/[id]` | `customers.view` |
| `/admin/finance`, `/admin/ledger`, `/admin/supplier-invoices` | `finance.view` |
| `/admin/inventory` | `inventory.manage` |
| `/admin/warehouse` | `warehouses.view` or `inventory.view` |
| `/admin/documents` | `documents.view` |
| `/admin/whatsapp` | `whatsapp.view` |
| `/admin/global` | `settings.manage` (rate overrides also allow `finance.manage`) |
| `/admin/insights` | `ai.analyst` |
| `/admin/marketing` | `marketing.manage` |
| `/admin/orders`, `/admin/orders/[id]` | `orders.view` |
| `/admin/payments` | `payments.manage` |
| `/admin/pos` | `pos.access` |
| `/admin/purchase-orders`, `/admin/suppliers` | `procurement.manage` |
| `/admin/receivables` | `customers.view` |
| `/admin/receiving` | `goods.receive` |
| `/admin/settings`, `/admin/shipping` | `settings.manage` |
| `/admin/shifts` | `pos.shift` |
| `/admin/staff` | `staff.manage` |
| `/admin/support`, `/admin/support/[id]` | `support.manage` |
| `/admin/transfers` | `inventory.transfer` |
| `/admin/wholesale` | `customers.manage` |

## API routes

| Route | Permission |
| --- | --- |
| `POST /api/pos/sync` | active session + `pos.checkout` (same-origin only, 60 requests/minute per user) |
| `GET /api/pos/catalog` | `pos.access` |
| `GET`, `POST /api/analyst` | `ai.analyst` (30 requests/minute per user) |
