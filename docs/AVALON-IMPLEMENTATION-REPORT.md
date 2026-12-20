# AVALON Upgrade — Final Implementation Report (spec §18)

**Branch:** `arena/f09c53a3-aurex` · **PR:** #24 — **MERGED** into `main` (merge commit `057dec6`, 2026-12-20 18:50 UTC)
**Head:** `304ac29` · **Date:** 2026-12-20 · **Repo:** Obiorachibuike/Aurex (existing codebase extended, not rebuilt)

---

## 1. Verification status (all gates actually executed on this branch)

| Gate | Command | Result |
| --- | --- | --- |
| TypeScript | `npm run typecheck` | ✅ exit 0, no errors |
| Lint | `npm run lint` | ✅ exit 0, no errors/warnings |
| Unit + integration | `npm test` | ✅ **32/32 files, 302 tests passed** (embedded PostgreSQL 18.6) |
| Production build | `npm run build` | ✅ exit 0 (Next.js 16, all routes compiled) |
| End-to-end | `npm run test:e2e` | ✅ **9/9 journeys passed** (headless Chromium via `@sparticuz/chromium`, payment simulator) |
| Migrations | via test harness + `db:migrate` | ✅ 0026→0028 apply cleanly; health expects 29 |
| Merge | `gh pr merge 24 --merge` | ✅ PR #24 MERGED → `057dec6` on `main` |
| Production deploy | Vercel (auto, merge commit `057dec6`) | ✅ READY / PROMOTED (`dpl_HbbvQC2qV3MmxVzXz6WrymhftrmV`), `vercel-build` = migrate + next build green |

No gate was reported without being run. The last green run of every gate above was performed at commit `304ac29` immediately before the push.

## 2. Acceptance tests A–J (spec §16)

| ID | Requirement | Where verified | Status |
| --- | --- | --- | --- |
| A | Product-name uniqueness scoped to category + main brand + sub-brand, normalised, edit-safe | `tests/integration/avalon-acceptance.test.ts` + `tests/unit/product-name.test.ts` | ✅ |
| B | 25 initial brands, category–brand relationships, archive-not-delete | acceptance test B + migration `0024_seed_initial_brands.sql` | ✅ |
| C | Sub-brands as configurable records (DD/GX not hardcoded), dependent Category→Brand→Sub-brand | acceptance test C + `tests/unit` brand tests | ✅ |
| D | DB-level dependent filters across products/orders/inventory with pagination/search preserved | acceptance test D + existing catalogue-filter tests | ✅ |
| E | Bulk CSV import (validation, preview, duplicates, transactional, template) + filtered export | `tests/integration/product-import.test.ts` (11 tests) | ✅ |
| F | Purchasing draft→submit→approve/reject; stock only on confirmed receiving; partial/multiple sessions | `tests/integration/erp-procurement.test.ts` (7 tests) | ✅ |
| G | Auth/checkout hardening: server enforcement, login→checkout redirect, cart survival, Google OAuth, session expiry | acceptance test G + `checkout-payments.test.ts` (cart merge) + `google-oauth.test.ts` + e2e login flow | ✅ |
| H | Customer order history + order details with ownership checks | acceptance test H + `checkout-payments.test.ts` "protects orders from unauthorised access" + e2e | ✅ |
| I | Independent fulfilment vs payment statuses derived from money records; colour-coded badges with text labels, no purple/violet | acceptance test I (derive table + refund keeps fulfilment) + status-badge tests | ✅ |
| J | Unique sequential AVL numbers, preview never consumes a number, watermark on every PDF page, supplementary docs preserving originals, quotation/request ledger | acceptance test J (docs + full quotation flow) + `tests/unit/documents-pdf.test.ts` | ✅ |

## 3. What was built, by section

- **§1 Product names** — normalised (`nameKey`) uniqueness at category+brand+sub-brand scope, enforced by DB trigger (advisory-locked) and `reserveProductName` in create/update/import paths; edits of a product's own name are exempt.
- **§2 Brands** — 25 seeded brands (migration 0024 + base seed), category assignment via `category_brands`, **archive-not-delete** (`deleteBrand` sets `isActive=false`; products and history keep the brand).
- **§3 Sub-brands** — `sub_brands` table (child of main brand, unique name+slug per brand), full CRUD + admin UI; DD/GX are ordinary seeded records; dependent forms/filters (Category→Brand→Sub-brand) on product form, import workspace, filters, storefront request form and quotation builder.
- **§4 Dependent filtering** — DB-level filters on products, **orders** (EXISTS over order items → products) and **inventory** (joined-product conditions); category/brand/sub-brand selects on all three lists; search, pagination and counts preserved; CSV export carries the active filters.
- **§5 Import/export** — bulk product CSV import with template download, header mapping, brand/sub-brand validation, preview workspace, duplicate detection (incl. sub-brand-aware product keys), atomic rollback, plus filtered full export.
- **§6 Purchasing** — requisition CSV/paste with consolidation; PO goods-receipt line form now has paste-CSV import (SKU/item, qty, unit-cost column auto-mapping, matching, consolidation, editable preview, template); draft→submit→approve/reject; **stock moves only on a posted GRN**, partial and repeat receiving supported.
- **§7 Auth/checkout** — checkout requires sign-in server-side and redirects back (`/login?next=/checkout`), `safeNext` blocks open redirects, guest carts merge on login, Google OAuth (PKCE + state), session expiry surfaces a clear error, logout route present.
- **§8 Customer orders** — account order history + dedicated `/orders/[number]` detail page with ownership checks (user, guest token, or track-by-email).
- **§9 Fulfilment vs payment** — `payment_state` derived only from `payments`/`receivable_payments`/`refunds` (anti-double-count mirror rule), recalculated at every money event; fulfilment transitions never depend on money and vice versa; staff cannot hand-mark paid.
- **§10 Status UI** — colour-coded badges with explicit text labels (amber/orange/yellow/green/blue/teal/cyan/indigo/grey/brown), light+dark, no purple/violet; payment and fulfilment shown as separate badges.
- **§11 Invoices** — sequential `AVL-######` from `document_sequences` allocated only on issue (previews are `DRAFT-<uuid>`), AVALON watermark drawn on every PDF page, one canonical ISSUED invoice per order (unique index excludes previews and supplementary issues), supplementary invoices with their own numbers, originals immutable.
- **§12 Requests & quotations** — storefront request flow (brand/sub-brand/model/specs/image/link/instructions) attachable to the cart, reviewed at checkout, attached to the order transactionally; 15-status lifecycle with audit events; quotation draft→submit→customer approve/reject→admin override (reason required)→**add to existing order in one transaction** (stock, items, totals, base conversion, balance, supplementary charge idempotent per order+quotation, notifications with dedupe keys, supplementary/canonical invoice); internal costs and supplier details never leave the server for customers.
- **§13 Schema** — Drizzle/PostgreSQL; migrations 0026 (verified, never re-edited), 0027, 0028 — all additive/safe; snapshots in sync.
- **§14 UI** — AVALON black/gold responsive theme throughout the new surfaces.
- **§15 Errors** — structured `AppError` codes with actionable messages via `runAction`; no secrets or SQL leaked (classified error contract, tested).
- **§16 Tests** — see tables above; typecheck/lint/build/test/e2e all green.
- **§17 PR/merge/production** — PR #24 merged into `main` as `057dec6` after all §16 gates passed (user-approved). Vercel's Git integration auto-deployed the merge commit: production deployment `dpl_HbbvQC2qV3MmxVzXz6WrymhftrmV` is **READY / PROMOTED** on aliases `aurex-lake.vercel.app` and `aurex-obiorachibuikes-projects.vercel.app`; the build ran `npm run vercel-build` (migrations + `next build`) against the production `DATABASE_URL`, so production migrations applied successfully. A direct HTTP probe of the production URL from this sandbox is blocked by egress restrictions (only github/npm/pypi reachable) — the READY/PROMOTED state and green build are the verification evidence; a browser check of `https://aurex-lake.vercel.app` is the remaining human step.
- **§18 Report** — this document.

## 4. Design decisions worth noting

1. **Supplementary invoice = new issued document**, not a revision: issued invoices are immutable (`DOCUMENT_IMMUTABLE`), so a quotation add issues a second AVL-numbered invoice; migration 0028 narrowed the one-invoice-per-order index to `ISSUED AND NOT supplementary` so previews and supplements never collide with the canonical invoice.
2. **Checkout requires an account** (server-enforced, redirect back to checkout): chosen so requests, ownership checks and payment history bind to a real identity; guest browsing/cart still works, and guest carts are adopted at login.
3. **`deleteBrand` archives** instead of deleting (changed during acceptance work to satisfy §2; the previous hard-delete-with-reassign behaviour and its test were updated).
4. **Quotation add issues the order's first invoice as canonical** when the order has never been invoiced; otherwise it issues a supplementary invoice.

## 5. Honest gaps

- **Live HTTP check of production** could not be executed from this sandbox (network egress limited to github/npm/pypi). Vercel reports the production deployment of the merge commit as READY/PROMOTED with a green `vercel-build` (migrations + build); opening `https://aurex-lake.vercel.app` in a browser is the final confirmation step.
- **Google OAuth** needs `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` (+ optional `GOOGLE_REDIRECT_URI`) in the target environment; without them the login page shows "Google · not configured".
- **e2e is not wired into CI**: it requires the local recipe (embedded `db:dev`, `db:seed:demo`, payment-simulator env vars) documented in `tests/e2e/run.ts`.
- **Status colour rules** are verified by review and by label tests, not by an automated screenshot/diff test.
- Spec §5's "preview-edit" for the *product* import lives in the import workspace UI; automated tests cover the transactional/validation behaviour rather than DOM interactions (DOM covered for critical journeys by e2e).

## 6. Reproducing the verification

```bash
npm ci
npm run typecheck && npm run lint
npm test                       # embedded PostgreSQL, port 5439
npm run build
npm run db:dev                 # terminal 1: embedded PostgreSQL on 5433
export DATABASE_URL=postgresql://postgres:postgres@localhost:5433/aurex
npm run db:migrate && npm run db:seed:demo
ENABLE_PAYMENT_SIMULATOR=true PAYSTACK_SECRET_KEY=sk_test_simulator \
PAYSTACK_API_URL=http://127.0.0.1:3000/api/dev/paystack-sim \
NEXT_PUBLIC_APP_URL=http://localhost:3000 AUTH_SECRET=... SESSION_SECRET=... npm run dev
BASE_URL=http://localhost:3000 npm run test:e2e   # terminal 3
```
