# AVALON unified commerce expansion — implementation checklist

Repository audit (branch `arena/43b29224-aurex`, base `a883a68`). Existing foundations are
reused rather than replaced: Drizzle/PostgreSQL schema and 19 migrations, RBAC and branch scopes,
immutable customer/finance/inventory ledgers, POS and online orders, procurement/GRN/accounting,
CRM segments/campaigns/abandoned-cart reminders, WhatsApp Cloud API inbox, AI analyst tools,
storefront search/currency/reviews, and document/PDF sharing.

## Phase 1 — data and safety invariants

- [ ] Add CRM contact-directory, identity-link/deduplication review, activity-timeline and customer-import records.
- [ ] Add credit-profile/limit requests and approvals with transactional, row-locked enforcement; audit all decisions.
- [ ] Add immutable loyalty accounts/ledger, referral codes/claims, configurable earn/redemption rules and refund reversal hooks.
- [ ] Add product requests/sourcing events and purchase requisitions linked to suppliers, purchase orders, receipts, products and eventual orders.
- [ ] Add product Q&A, supplier price history and supplier invoice three-way-match fields.
- [ ] Add WhatsApp provider/account fields for Meta Cloud API and OpenWA, including encrypted credentials and provider webhook idempotency.
- [ ] Extend delivery methods with fulfilment type, branch/pickup instructions and configurable thresholds without inventing rates.
- [ ] Generate and apply one migration; preserve historical order amounts/currencies and all existing data.

## Phase 2 — CRM, identity and lifecycle

- [ ] Customer directory combines registered, guest-order and WhatsApp contacts with search, filters, LTV, tags/segments and CSV import/export.
- [ ] Duplicate candidates are reviewable; automatic merges never happen on unverified email/phone. Verified-email account conversion links guest order history.
- [ ] Activity timeline includes orders (web/POS/WhatsApp), payments, support, notes, loyalty, referrals, credit, requests and campaign events.
- [ ] Guest carts gain secure token-based abandoned-cart detection/recovery; recovered revenue reports use real paid order totals.
- [ ] Birthday/anniversary automation requires consent and is auditable; existing campaign delivery, frequency caps and opt-outs remain authoritative.

## Phase 3 — credit, loyalty and referrals

- [ ] Customer credit profile exposes limit, terms, approved/pending status, balance, utilisation and history.
- [ ] Credit limit changes/requests are staff-approved, transaction-safe, branch-aware and idempotent.
- [ ] Existing partial/advance/allocated payments, refunds, adjustments and immutable statements are retained and surfaced.
- [ ] Statement delivery creates a secure expiring document and sends by email or an authorised WhatsApp conversation.
- [ ] Loyalty points post only for eligible paid purchases once per order and reverse on refunds; manual adjustments require reasons.
- [ ] Referral claims require a verified/completed referred purchase, block self-referral and duplicates, and are auditable.

## Phase 4 — demand, procurement and suppliers

- [ ] Storefront product requests flow through REQUESTED → SOURCING → ORDERED/LISTED → NOTIFIED/FULFILLED with customer communication.
- [ ] Requisitions support creation, approval/rejection and conversion to a real purchase order; AI can only recommend.
- [ ] PO/GRN/supplier invoice/payment flows remain connected to inventory and finance; supplier price history and performance are derived from records.
- [ ] GRN UI captures batch/serial/IMEI/expiry data where supplied; invoice matching reports quantity/value variances before payment.
- [ ] Low-stock suggestions show supplier evidence and create requisitions, never purchase orders automatically.

## Phase 5 — AI intelligence (read-only)

- [ ] Add a secured analytics service for customer insight, credit exposure and purchasing recommendations with branch-aware reads only.
- [ ] Register analyst tools with explicit permissions, data-source/freshness metadata and deterministic narration.
- [ ] Business advisor output states evidence, confidence, limitations and next authorised action; no arbitrary SQL, mutations or automatic spending.

## Phase 6 — WhatsApp commerce and shared inbox

- [ ] Provider abstraction supports Meta Cloud API and OpenWA (`/api`, `X-API-Key`, sessions, send-text/template, webhooks with HMAC).
- [ ] Credentials stay encrypted and are never returned/logged; account UI shows configuration state honestly when no credentials exist.
- [ ] Inbound messages, status updates and delivery failures remain idempotent for both providers; consent, service-window and rate-limit rules apply.
- [ ] Agents can link a customer, create a WhatsApp-sourced order and send its real payment/secure tracking link from the shared inbox.
- [ ] Catalogue answers, support escalation, product requests, notifications and opt-in campaigns use the same services as other channels.

## Phase 7 — storefront, checkout and delivery

- [ ] Preserve/search-enhance live search, filters, multi-currency snapshots, verified reviews/ratings and warranty/returns trust content.
- [ ] Add moderated product Q&A with staff answers, abuse controls and useful empty/error states.
- [ ] Guest checkout supports secure order lookup/tracking and optional account conversion without losing history.
- [ ] Delivery admin supports delivery/pickup/branch-dispatch types, branch assignment, fees, free thresholds, ETA/instructions; checkout only shows valid server quotes.
- [ ] Mobile/light/dark layouts, accessible controls and actionable errors are verified on new screens.

## Phase 8 — verification and release

- [ ] Add focused unit and real-PostgreSQL feature/regression tests for every new money, identity, permission and workflow invariant.
- [ ] Run existing and new test suites, lint, typecheck and production build; fix all regressions.
- [ ] Exercise key workflows with realistic test data, including unauthenticated/forbidden/branch-denied paths and concurrent/idempotent operations.
- [ ] Commit logically on `arena/43b29224-aurex`, open a detailed PR, review and merge to `main`.
- [ ] Verify the Vercel production deployment and report exact evidence, including any integration that could not be connected without credentials.