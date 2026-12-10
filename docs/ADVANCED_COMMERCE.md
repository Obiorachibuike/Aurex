# Advanced commerce operations

This guide covers the multi-currency, warehouse, document and WhatsApp features added on top of the
original AVALON store. The server-side services are the source of truth; admin screens and server actions
only call those services after their own permission checks.

## International selling and currency snapshots

**Where:** Admin → International & currency (`/admin/global`), permission `settings.manage` for settings
and `finance.manage` for manual rates/rate refreshes.

- The **base currency** is the reporting currency. NGN is the installation fallback and cannot be disabled.
- Amounts are stored as integer minor units. Exchange rates are stored as integer parts-per-million
  (`rate_ppm`), so conversion never uses floating-point money arithmetic.
- Each order stores its charged currency, the base-currency equivalent and the exchange rate used. A later
  rate change never revalues an old order, invoice or payment.
- `Manual rates` is the safe default. Enter an override as **1 base = quote**. A manual override takes
  precedence over provider/seed rates until it expires; the rate history is append-only.
- To use an external provider, select it in Admin → International & currency. `exchangerate_host` needs no
  key. `openexchangerates` needs `OPENEXCHANGERATES_APP_ID`. A provider can only supply quotes for currencies
  that are enabled and marked as supported by the selected gateway.
- **International checkout** must be enabled before checkout can charge a non-NGN currency. Paystack and
  Flutterwave support is currency-specific; an unsupported currency must not be offered.
- The scheduled job calls the configured provider at most once every six hours. Manual installations make
  no network calls. Use **Fetch latest rates** in the admin for an immediate refresh.
- A direct pair is used first, then a configured inverse pair. If neither exists, checkout returns
  `FX_RATE_MISSING` rather than silently charging an unconverted amount.

## Warehouse bins, picking and stock counts

**Where:** Admin → Warehouse (`/admin/warehouse`). Access needs `warehouses.*` or the equivalent
`inventory.*` permissions; assignment and branch/warehouse scope are checked again in the service.

1. Create a **zone** (receiving, storage, picking, packing, dispatch, returns or damaged), then a **bin**
   inside it. Bins receive a unique barcode, either scanned or generated.
2. Generate product barcodes (CODE128, EAN13 or QR). Scanning a bin barcode resolves the location;
   scanning a product barcode resolves the variant and its stock context.
3. Stock is tracked at warehouse level (`warehouse_stock`) and bin level (`location_stock`). A bin has
   on-hand, reserved and damaged quantities; damaged units are not sellable.
4. For a paid/processing order, create a **pick list** at one warehouse. The operator scans the product
   and, when more than one bin has stock, the bin. Packing is blocked until every line has been scanned.
5. Dispatch consumes warehouse and bin stock once, records inventory movements and stores carrier/tracking
   details. A dispatch cannot be packed twice or dispatched before packing.
6. **Cycle counts** can be immediate, random, location-based or scheduled. Scheduled counts start as
   `DRAFT`; start the count, enter quantities with a reason, submit, then obtain approval. Approval applies
   the variance rather than silently overwriting stock.
7. **Reorder rules** combine available units and open purchase orders. A recommendation appears when that
   total is at or below the reorder point/safety stock; it suggests enough to restore the configured level.
8. **Availability alerts** are one-shot subscriptions. Email/WhatsApp notification is sent only after
   stock is available, then the alert becomes `NOTIFIED` and will not send again for the same subscription.

## Documents and financial corrections

**Where:** Admin → Documents (`/admin/documents`).

- Document numbers are generated per type/year (`INV-2026-000001`, `CN-…`, `PO-…`, and so on).
- Drafts can be revised with a change note. Issued financial documents are immutable: use a credit/debit
  note for a correction, or void with a reason where the workflow permits it.
- Every version stores its snapshot, rendered HTML and content hash. Downloads can be rendered as PDF.
- Share links are HMAC-signed, tied to the document and expire after seven days. Public download still
  requires the token; admin download requires `documents.export`.
- `documents.view`, `documents.create`, `documents.approve` and `documents.export` are checked in the
  service layer as well as the server action. Existing `finance`, `orders` and `procurement` grants remain
  compatible for the document actions they previously covered.

## WhatsApp Cloud API

**Where:** Admin → WhatsApp (`/admin/whatsapp`). Setup needs `whatsapp.configure`/`configuration.manage`;
conversations need `whatsapp.*` permissions.

1. Set `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET` and
   `WHATSAPP_VERIFY_TOKEN`, or connect an account in the admin. Database tokens are encrypted with
   `AUTH_SECRET`; the account list only reports whether a token exists.
2. Configure the Meta webhook as `GET|POST https://YOUR-DOMAIN/api/webhooks/whatsapp`. The verify token
   must match the environment or a connected account. POST requests are checked with
   `X-Hub-Signature-256` using the app secret and processed once.
3. Service messages are allowed unless the customer opted out. Marketing requires explicit opt-in when
   `marketingRequiresOptIn` is enabled. Inbound `STOP` opts the customer out; consent changes are stored
   per normalized phone number.
4. Approved templates are required outside the 24-hour customer-service window. Sync templates from the
   admin before using a new template.
5. The cron job retries queued/failed messages and processes scheduled campaigns; failures are reported
   per task without blocking payment reconciliation.

## Scheduling and environment

`vercel.json` invokes `GET /api/cron` daily at 03:00 UTC with the scheduler's bearer secret (Vercel Hobby does not permit sub-daily cron expressions). For 15-minute processing, use an external scheduler against the same endpoint. The route:

- reconciles pending payments and releases expired stock reservations;
- delivers queued email/WhatsApp notifications;
- queues due campaigns and runs marketing automation (abandoned carts, recovery, birthdays, warranty);
- refreshes exchange rates for a configured external provider (six-hour throttle);
- prunes expired sessions, old auth tokens and expired rate-limit counters.

`CRON_SECRET` (16+ characters) is required. Each optional task is isolated so one provider outage does not
block payment reconciliation. A manual run must send `Authorization: Bearer $CRON_SECRET`.

Useful variables in addition to the core `.env.example` values:

| Variable | Purpose |
| --- | --- |
| `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` | WhatsApp Cloud API credentials |
| `WHATSAPP_APP_SECRET` | Verifies inbound webhook signatures |
| `WHATSAPP_VERIFY_TOKEN` | Meta webhook subscription challenge |
| `WHATSAPP_BUSINESS_ACCOUNT_ID`, `WHATSAPP_API_VERSION` | Optional WhatsApp account metadata |
| `OPENEXCHANGERATES_APP_ID` | Open Exchange Rates provider |
| `SKIP_BASE_SEED=true` | Skips the idempotent role/permission seed in `scripts/migrate.ts` (normally leave unset) |

## Upgrading an existing database

`scripts/migrate.ts` applies all pending Drizzle migrations and then runs the idempotent base seed (unless
`SKIP_BASE_SEED=true`). That seed creates/updates the permission catalogue and role grants, so existing
staff receive the new `warehouses.*`, `documents.*`, `whatsapp.*` and related permissions without a manual
SQL step. It does not reset store data.

Migrations `0009_advanced_commerce` and `0010_warehouse_bin_and_customer_birthday` are additive. They create
the international, warehouse, document, WhatsApp and CRM tables/columns and their indexes. The recommended
upgrade check is to back up first, run `npm run db:migrate`, then confirm that existing orders still show
their original currency/totals and that staff can reach only the admin areas allowed by their role.
