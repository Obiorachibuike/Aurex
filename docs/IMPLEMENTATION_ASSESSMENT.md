# AVALON Repository Assessment and Implementation Plan

**Assessment date:** 29 November 2026
**Repository:** `Obiorachibuike/Avalon`
**Inspected base:** `b6a4ebfe530dfa8721f75dcfefa850ba21412ec2` (`main`)
**Working branch:** `arena/535903ce-avalon` (Arena-managed; kept in place)

## Repository and delivery-state inspection

- The working tree was clean at the start of this task. The current branch was at the same commit as `main`; no local developer edits needed preservation.
- The repository is a Next.js App Router application using TypeScript, PostgreSQL, Drizzle ORM, server actions, and a custom database-backed session system. Dependencies are pinned through `package-lock.json`; the package uses Next.js 16, React 19, Drizzle 0.45, PostgreSQL `pg`, Zod, Vitest, and Playwright.
- `main` includes merged PR #1 (storefront, admin, payments and AI) and PR #3 (compatibility confidence, WhatsApp Cloud notifications, RBAC and procurement).
- PR #2, **“Add WhatsApp product enquiries to the storefront”** (`feat/whatsapp-product-enquiries`), was open and draft at inspection. Its diff is limited to a product-page WhatsApp link and a README sentence. It does not overlap the POS, inventory, order, payment, product-variant form, or migration changes in this implementation. Its latest Vercel status comment reported an error; its checks should not be treated as passing. The work is left untouched for its author/reviewer.
- Remote branches include `main`, the source branches for merged PRs #1/#3, and the open WhatsApp branch. No separate active local work was present. No branch switch or new branch was made because the Arena branch is fixed for this session.
- Existing deployment files are `vercel.json` and the `vercel-build` script. Vercel builds run database migrations before `next build`. The connected Vercel project currently reports Git-triggered deployment creation as disabled (`gitProviderOptions.createDeployments: disabled`), although it has an existing production target. No deployment was started. Production deployment remains a separate authorization boundary.

## Existing functionality found

### Storefront and customer experience

- Responsive storefront, product/category pages, product search and suggestions, compatibility data, cart, guest/account checkout, coupons, shipping quotes, order confirmation/tracking, account, addresses, wishlist, wholesale applications, and reviews.
- Product model supports variants, retail/wholesale pricing, image rows, specifications, warranty, and structured device compatibility.
- AI assistant uses live catalogue, stock, policy and order tools; provider configuration supports a rule-based fallback.

### Administration and operations

- Admin overview; product, category, brand, device, image, inventory, order, payment/refund, customer, shipping, coupon, wholesale, support, staff-role, settings, AI, supplier, warehouse and purchase-order screens/services.
- Inventory is currently keyed by product variant. It has on-hand/reserved counters, conditional stock reservation, movement history, and low-stock notification logic.
- Procurement and warehouse-related schema exists, but it is not a complete branch-aware stock system wired into sales.

### Shared business logic and integrations

- `src/services/orders.ts` creates online/AI orders; `src/services/inventory.ts` atomically reserves and commits stock; `src/services/pricing.ts` and `totals.ts` calculate server-side price and totals.
- Paystack and Flutterwave gateway adapters verify transactions server-side. Webhook processing has signature verification and idempotent event records. Existing orders, payment attempts, refunds and order snapshots are persisted centrally.
- Cloudinary upload paths, email/WhatsApp notification dispatch, rate limiting, audit logs, migration scripts, seed scripts and integration tests are present.

## Gaps and architecture risks identified

1. There was no physical POS workspace, barcode lookup workflow, or POS checkout path.
2. Variant rows had a barcode column in the existing schema, but product management did not expose it and no uniqueness constraint protected barcode assignment.
3. Orders had a `WEB`/`AI` source, but not a POS source, cashier attribution, or checkout idempotency key.
4. Payment records modeled online providers only. Offline tender needed an explicit method distinct from gateway provider to avoid falsely representing a cash payment as a gateway transaction.
5. Online order creation and inventory operations were mature; a new POS needed to reuse the same totals, inventory movements, immutable item snapshots, central order table, payment ledger, and audit system.
6. Inventory and procurement each have warehouse abstractions, but the selling inventory counter remains single-location. There are no complete branch/register/shift entities or branch-aware atomic deduction semantics.
7. Multiple payment methods, split tenders, verified bank transfer, terminal reconciliation, returns, exchange/restock decisions, and cash movement/register closeout are not available as one end-to-end POS workflow.
8. Imports, import histories, background workers, advanced financial reports, and a full branch/staff access model are not complete end-to-end modules. Several related tables/features in the repo are foundational only.
9. Existing RBAC uses named roles backed by permissions. It is server-enforced, but a dedicated `CASHIER` role and explicit POS permissions were missing.
10. The large master specification cannot safely be delivered as one unreviewable rewrite. Additive, tested increments are preferable; production data and the current auth/payment/storage paths must remain intact.

## Data model relationships relevant to this implementation

- `products` → `product_variants` → `inventory` is the shared sellable catalogue and stock counter.
- `inventory_movements.variant_id` links to the same variants; `order_id` connects reservations and sale movements to central orders.
- `orders` → `order_items` preserves product/SKU/price snapshots; `payments` and `order_status_history` hang off the same order.
- `payments` → `payment_events` holds provider event idempotency; `refunds` reference original orders and optional payments.
- `users` → `roles` → `role_permissions` → `permissions` provides server-side authorization; `audit_logs.actor_id` records staff actions.
- `warehouses`, `warehouse_stock`, transfers, suppliers and purchase orders exist, but this assessment does not claim they are integrated into POS stock allocation.

## Existing reusable services/dependencies

No new package was needed. Reused: Drizzle/PostgreSQL transactions, Zod validation, RBAC/session helpers, audit logging, `InventoryService` reservation/commit functions, product variants and image storage, `computeTotals`, shared order snapshots/timeline, payment and reporting records, existing UI components, and Vitest/embedded PostgreSQL integration tests.

## Work implemented in this change

- Add a dedicated protected `/admin/pos` workspace with barcode/keyboard scanner input, manual catalogue search, product/stock/price cards, one mixed-entry cart, customer details, quantity/remove/clear controls, cash checkout, printable receipt, and order navigation where permitted.
- Expose barcode editing in product variants and enforce case-insensitive uniqueness with an additive index.
- Record POS cash sales as `POS` orders, cashier-attributed item snapshots/timeline, a `CASH` payment record without a gateway provider, atomic inventory reservations/commit movements, and an audit event.
- Add a unique POS idempotency key so retried checkouts do not create another order or deduct stock twice.
- Introduce explicit POS permissions and a seeded `cashier` role. Existing store/sales managers and administrators receive appropriate POS access.
- Keep a shared `recordOrderCreation` operation for the online and POS paths, while continuing to use the shared totals and inventory services.
- Prevent offline payments from entering the gateway verification/reconciliation path. Prevent offline refunds from being falsely represented as provider refunds.
- Add migrations `0002` and `0003`; both are additive, with no destructive operations. Migration `0003` also idempotently seeds the new POS permissions/cashier role and grants POS access to existing manager/admin roles, so existing production staff do not need a one-off full reseed.
- Add real PostgreSQL integration coverage for paid POS orders, stock movements, offline payment representation, idempotent replay, barcode search, and insufficient-stock rollback.

## Prioritized remaining implementation plan

### P0 — Before enabling this for live store use

1. The automatic Vercel preview build for this branch fails before `next build` because the preview environment has no `DATABASE_URL` (`scripts/migrate.ts` intentionally exits nonzero on Vercel rather than deploying with an unknown schema). Supply a dedicated non-production preview database through the owner's normal secret-management process, then rerun the deployment/check; do not point it at production. Before applying migration `0002`, scan for duplicate non-empty barcodes case-insensitively: the unique index will safely stop the migration if existing rows conflict, but resolving any such records requires an explicitly reviewed data-cleanup plan. Neither a preview database nor any production data was accessed or changed in this task.
2. Add branch/register/shift and cashier ownership enforcement; associate stock movements with a real store location.
3. Add verified bank-transfer and physical terminal reconciliation pathways; add split tender with server-side exact amount matching. Keep unpaid transfers `PENDING`; never treat a typed reference as proof.
4. Implement itemized returns and manual-cash refund recording with approval, cash movement, and one-time restocking.
5. Test real scanner hardware/browser focus behavior and print receipt layout at the target store.

### P1 — Integrated operations

- Branch inventory, transfers, stock counts and adjustments over a traceable ledger.
- Unified order list channel/date/branch/payment filters, more order transitions, cashier/branch reports, delivery and pickup status.
- Cash register openings, paid-in/out/refunds, expected/actual close and variance approvals.
- Customer search/creation and customer-linked POS purchase history.
- Bulk import with staged review, safe duplicate policies, row errors and retry; introduce asynchronous work only when the deployment supports it.

### P2 — Business and expansion features

- Returns/exchanges, multi-currency rules, configurable taxes, discount/coupon permissions, exports, staff granular permissions UI, notification retries, AI-assisted reviewed imports, and advanced reporting.
- Complete compatibility/device administration, upload lifecycle cleanup, branch-scoped access tests, backup/retention policies and privacy operations.

## Security / quality observations

- Important existing protections include server-side sessions and permission checks, Zod validation, hashed access tokens, server-side gateway verification, webhook signature validation, payment idempotency, stock reservation with conditional updates, audit logs, and soft archival.
- POS prices/stock are reloaded server-side; the browser only submits variant IDs and quantities. POS sale/order/payment/stock/audit writes occur in one database transaction. Offline payment rows are excluded from gateway verification.
- Offline cash refunds are intentionally not marked as successfully refunded automatically. They require a separate, audited manual-cash refund process before this can be production-complete.
- The test suite uses an embedded PostgreSQL instance. Final local verification: `npm test` passed (102 tests); `npm run typecheck` passed; `npm run lint` passed with 0 errors and one pre-existing React Compiler warning in `src/components/store/checkout-form.tsx`; `npm run build` passed. The POS integration tests separately passed after the final barcode-uniqueness and concurrent-replay assertions were added.
- A live Paystack/Flutterwave provider, Cloudinary, email, WhatsApp delivery and Vercel production environment cannot be verified with the local test suite or absent credentials.
- `npm ci` reported 11 moderate dependency audit findings; dependency changes were not made as part of this focused implementation.
