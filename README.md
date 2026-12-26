# AVALON — Premium Commerce & Retail Management Platform


**A KodexTeck Company.** AVALON unifies a premium online storefront, point of sale, inventory, orders, payments, customers and reporting in one commerce platform. It ships with retail and wholesale pricing, device-compatibility search, Paystack/Flutterwave payments, branch-aware operations, an admin dashboard and an AI sales assistant.

- [What is included](#what-is-included)
- [Run it on your computer](#run-it-on-your-computer)
- [Put it online with Vercel](#put-it-online-with-vercel)
- [Environment variables](#environment-variables)
- [Running the business day to day](#running-the-business-day-to-day)
- [The AI assistant](#the-ai-assistant)
- [Payments: how money is kept safe](#payments-how-money-is-kept-safe)
- [Product catalogue images](#product-catalogue-images)
- [Tests](#tests)
- [Project layout](#project-layout)
- [Demo data and known limits](#demo-data-and-known-limits)

---

## What is included

**Storefront** — home page, catalogue with search and filters (category, brand, device, price, stock), product pages with images, specifications, compatibility, stock, warranty and reviews, cart, coupon codes, authenticated checkout (email/password or Google sign-in), order confirmation and tracking, wishlist, customer account, wholesale application, about/contact/FAQ and policy pages.

**Wholesale** — customers apply, staff approve. Only approved accounts see wholesale prices, and only at or above each product's minimum quantity. Extra bulk tiers and customer groups are supported.

**Admin** (`/admin`) — a grouped, collapsible sidebar (Overview, Product Management, Sales and Orders, Inventory, Customers, Business Management, Finance, Marketing, System) with breadcrumbs, global search, quick actions, a notification centre, recently visited pages and a **View Website** shortcut. The dashboard and the new **Analytics** page (`/admin/analytics`) show live revenue, orders, products, customers, inventory value, low/out-of-stock counts, recent orders/payments and best sellers, with Today / Yesterday / This week / This month / This year / Custom range filters. Orders and fulfilment, payments and refunds, products, categories/brands/device models, inventory with a movement log, customers and roles, wholesale approvals and price rules, coupons, review moderation, delivery zones and fees, support tickets, AI assistant settings/knowledge base/conversations, store settings and an audit log are all included. The protected **Point of Sale** (`/admin/pos`) uses the same product variants, order records, payment ledger and inventory movements as online sales. Cashiers can scan barcodes or search manually into one cart, complete cash, terminal, transfer and split sales, and print a receipt. Beneath it sits an **offline register**: the catalogue, the basket and every completed cash sale are kept in IndexedDB on the device, so the till keeps trading with no internet and posts the queue to AVALON when the connection returns — see [Offline POS](docs/OFFLINE_POS.md). Cash drawers open and close at `/admin/shifts` with an expected-versus-counted reconciliation, and stock is tracked per branch and warehouse.

**Automatic SKUs** — new products and variants get a unique `AUR-{PREFIX}-000001` SKU on save (prefix from the category's configurable SKU prefix, e.g. `PHN` for Phones, `ACC` for Accessories). Numbers come from a transactional per-prefix sequence, so concurrent creation can never collide and a deleted product's SKU is never reused. Editing a product never changes its SKU; admins can still override a SKU manually (uniqueness is enforced), and bulk imports allocate sequence SKUs for rows without one.

**Bulk product import** — Admin › Products › Bulk Product Import accepts CSV, XLSX, XLS, JSON, TXT, DOCX, DOC and PDF files. A **category is required before upload** and an optional brand may be selected; the selected category applies to every imported row, and file brand values never create or override brands. Imports retain the dry-run, row-level validation and suggested fixes, category/brand revalidation, duplicate handling, atomic/partial execution, import summaries, history and rollback workflow. Existing products are never overwritten without an explicit update mode and confirmation.

**Categories & brands** — categories support parents/subcategories, images, descriptions, status and a configurable SKU prefix. Brands support descriptions, logos and a many-to-many assignment to categories: when a category has assigned brands, the product form's brand dropdown only offers those brands (and the server enforces it). Deleting a category or brand with products requires choosing a replacement — products and order history are always preserved.

**AVALON design system** — a centralized metallic gold, amber, orange, bronze, black, white and slate identity with a custom AVALON monogram, accessible Light/Dark/System themes, reusable buttons, fields, tables, badges, skeletons, toasts, structured error states, confirmation dialogs and ten pure-CSS metallic typography variants. See [Branding & design system](docs/BRANDING.md) for tokens, the `MetallicText` API and compatibility notes.

**Storefront preview** — staff can preview draft/archived products from the product list or editor (`/products/{slug}?preview=1`) exactly as customers will see them, with a banner and a one-click return to the editor. Drafts stay invisible to everyone else (404), and cart/checkout independently refuse non-active products.

**AI assistant** — a chat widget that finds parts, checks compatibility, stock and prices from the live database, answers policy questions from an editable knowledge base, builds a cart, takes delivery details, creates the order only after the customer confirms, and hands back a secure payment link.

**Executive intelligence & international selling** — Admin › Business intelligence now combines a deterministic business-health score, branch-scoped cash-flow outlook, and transparent recommendations with the existing forecasts and anomaly review. It uses verified payments, approved expenses, current stock and historical order snapshots; projections are labelled with confidence and limitations rather than presented as guarantees. Storefront prices can be shown in the shopper's selected currency with an explicit rate date, while orders retain their charged currency and immutable base-currency totals, costs, tax, shipping and discount snapshots for accurate historical reporting. Delivery zones can be restricted by country so domestic zones never leak into international checkout.

**Built with** Next.js (App Router) · React · TypeScript · Tailwind CSS · PostgreSQL · Drizzle ORM · Zod · React Hook Form · Vitest · Playwright.

---

## Run it on your computer

You need [Node.js 20 or newer](https://nodejs.org). You do **not** need to install PostgreSQL — a local database is bundled for development.

```bash
npm install

# 1. Start the bundled development database (leave this window open)
npm run db:dev

# 2. In a second window: create your settings file
cp .env.example .env.local
```

Open `.env.local` and set these lines (the rest can stay empty for now):

```ini
DATABASE_URL=postgresql://postgres:postgres@localhost:5433/aurex
AUTH_SECRET=any-long-random-text-at-least-32-characters
APP_URL=http://localhost:3000
CRON_SECRET=another-random-text

# Test payments without a Paystack account:
ENABLE_PAYMENT_SIMULATOR=true
PAYSTACK_SECRET_KEY=sk_test_simulator
PAYSTACK_API_URL=http://127.0.0.1:3000/api/dev/paystack-sim
```

> The bundled database listens on port 5433. To use another port: `DEV_DB_PORT=5440 npm run db:dev` and change `DATABASE_URL` to match.

```bash
# 3. Create the tables, then load the starter data
npm run db:migrate
npm run db:seed:demo      # categories, delivery zones, policies + clearly-labelled demo products

# 4. Start the site
npm run dev
```

Visit <http://localhost:3000>.

| Demo account | Email | Password |
| --- | --- | --- |
| Super administrator | `admin@avalon.test` | `AvalonDemo2026!` |
| Retail customer | `customer@avalon.test` | `AvalonDemo2026!` |
| Approved wholesale customer | `wholesale@avalon.test` | `AvalonDemo2026!` |

Demo coupons: `WELCOME10`, `FREESHIP`.

With the simulator on, "Place order" opens a **test payment page** where you choose *Pay successfully*, *Decline*, or *Pay but don't return* (to prove the webhook alone confirms an order). No real money moves.

---

## Put it online with Vercel

### 1. Create a database

Create a PostgreSQL database with any provider — [Neon](https://neon.tech), [Supabase](https://supabase.com) or Vercel Postgres all work. Copy its **pooled** connection string (it starts with `postgresql://`).

### 2. Import the project

In Vercel choose **Add New → Project**, pick this GitHub repository and keep the defaults. `vercel.json` already tells Vercel to run database migrations before each build.

### 3. Add environment variables

In **Project → Settings → Environment Variables** add at least:

| Name | Value |
| --- | --- |
| `DATABASE_URL` | the connection string from step 1 |
| `AUTH_SECRET` | a long random string (`openssl rand -base64 48`) |
| `APP_URL` | your site address, e.g. `https://www.avalon.ng` (no trailing slash) |
| `CRON_SECRET` | a random string (`openssl rand -hex 32`) |
| `PAYSTACK_SECRET_KEY` | from Paystack → Settings → API Keys & Webhooks |

Then deploy. See [all variables](#environment-variables) for email, uploads, Flutterwave and AI.

### 4. Load the starter data and create your admin login

`obiorachibuike22@gmail.com` is configured as the app's main administrator (overrideable via `MAIN_ADMIN_EMAIL`). Signing up or signing in with that email automatically grants protected `super_admin` access, and running migrations promotes any existing account with that email.

To seed starter data or create/reset an admin account directly from the CLI:

```bash
# categories, device models, delivery zones, policies and FAQs (no demo products)
DATABASE_URL="postgresql://…" npm run db:seed

# create or reset password for an administrator account (ADMIN_EMAIL defaults to the main admin)
DATABASE_URL="postgresql://…" ADMIN_PASSWORD="a-strong-password" ADMIN_NAME="Your Name" npm run admin:create
```

Do **not** run `db:seed:demo` on the live site unless you want the demo products and demo logins there.

### 5. Connect payment webhooks

Webhooks are how the gateway tells the store a payment succeeded even if the customer closes their browser. Without them, orders are only confirmed when the customer returns to the site or when the daily reconciliation runs.

| Gateway | Where | Webhook URL |
| --- | --- | --- |
| Paystack | Settings → API Keys & Webhooks | `https://YOUR-DOMAIN/api/webhooks/paystack` |
| Flutterwave | Settings → Webhooks (also set a **Secret hash** and put the same value in `FLUTTERWAVE_WEBHOOK_HASH`) | `https://YOUR-DOMAIN/api/webhooks/flutterwave` |

Start with the gateways' **test keys**, place a test order, then switch to live keys.

### 6. Scheduled job

`vercel.json` schedules `/api/cron` daily at 03:00 UTC, which is compatible with Vercel Hobby. For 15-minute processing, point an external scheduler at the same endpoint. It releases stock held by unpaid orders, re-checks pending payments with the gateway, sends queued email/WhatsApp messages, runs due marketing automation, refreshes configured exchange-rate providers and prunes expired sessions/tokens. Set `CRON_SECRET` (16+ characters) and keep the bearer secret in the scheduler configuration. Staff can also press **Reconcile pending payments** in Admin › Payments at any time.

### 7. Before you launch

- [ ] Replace the placeholder text in Admin › AI assistant › Knowledge base (shipping, returns, warranty, privacy, terms). **Have the privacy policy and terms reviewed by a lawyer** — the supplied text is a starting point, not legal advice.
- [ ] Set your store name, phone, email and address in Admin › Settings.
- [ ] Review delivery zones and fees in Admin › Delivery.
- [ ] Set the tax rate in Admin › Settings (default is 0%; confirm with your accountant).
- [ ] Add your real products; archive or delete anything labelled *Demo*.
- [ ] Verify your sending domain in Resend so emails are not marked as spam.
- [ ] Make sure `ENABLE_PAYMENT_SIMULATOR` is **not** set.

---

## Environment variables

`.env.example` lists every variable with a comment. Summary:

| Variable | Needed? | What it does |
| --- | --- | --- |
| `DATABASE_URL` | **Required** | PostgreSQL connection |
| `AUTH_SECRET` | **Required** | Signs secure links. The app refuses to start in production with a missing or short value |
| `APP_URL` | **Required** | Public site address used in emails, payment callbacks, sitemap |
| `CRON_SECRET` | **Required** | Protects the scheduled job endpoint |
| `PAYSTACK_SECRET_KEY`, `PAYSTACK_PUBLIC_KEY` | One gateway required | Paystack |
| `FLUTTERWAVE_SECRET_KEY`, `FLUTTERWAVE_PUBLIC_KEY`, `FLUTTERWAVE_WEBHOOK_HASH` | Optional | Flutterwave |
| `RESEND_API_KEY`, `EMAIL_FROM` | Recommended | Sends emails. Without it emails are logged but not delivered |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional | Enables customer Google sign-in/registration. Register `https://YOUR-DOMAIN/api/auth/google/callback` as an Authorized redirect URI in Google Cloud Console; optional `GOOGLE_REDIRECT_URI` must match it exactly. Google OAuth is not available until both credentials are configured. |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Recommended | Product image uploads. Without it, paste image links instead |
| `AGNES_API_KEY` / `OPENAI_API_KEY` / `AI_CUSTOM_API_KEY` | Optional | Connects a language model to the assistant |
| `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` | Optional | WhatsApp Cloud API notifications, conversations and signed webhooks |
| `OPENEXCHANGERATES_APP_ID` | Optional | Open Exchange Rates provider for international pricing |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Optional | Faster shared rate limiting |
| `SENTRY_DSN` | Optional | Error reporting |

Secret keys live only in environment variables. They are never stored in the database, shown in the admin, or sent to the browser. Admin › Settings shows which services are connected.

---

## Running the business day to day

| Task | Where |
| --- | --- |
| Add or edit a product, prices, images, compatible phones | Admin › Products (SKUs are generated automatically) |
| Manage categories, brands and which brands sell in each category | Admin › Categories & brands |
| Preview a draft product exactly as customers will see it | Admin › Products → Preview (staff only) |
| Switch between Light, Dark and System theme | Header theme icon (storefront and admin) |
| Receive stock, correct a count | Admin › Inventory (every change is logged) |
| Open or close a cash drawer, record pay-ins and pay-outs | Admin › POS Shifts |
| Sell with no internet and sync later | Admin › POS → Offline register |
| Move stock between branches or warehouses | Admin › Stock Transfers |
| Buy stock: suppliers, purchase orders, goods received | Admin › Suppliers / Purchase orders / Receiving |
| Record income, expenses, customer and supplier payments | Admin › Finance |
| Read the ledger, trial balance, P&L and balance sheet | Admin › General Ledger |
| Ask questions about the business in plain language | Admin › AI Business Analyst |
| Forecast stockouts, review pricing, review unusual patterns | Admin › Business Intelligence |
| Process an order: Paid → Processing → Ready → Shipped → Delivered | Admin › Orders → open the order |
| Approve or decline a refund request | Admin › Payments & refunds |
| Approve a wholesale applicant | Admin › Wholesale |
| Create a discount code | Admin › Coupons & reviews |
| Change delivery fees | Admin › Delivery |
| Give a staff member access | Admin › Customers → open the person → Role *(super administrator only)* |
| See who changed what | Admin › Audit log |
| Configure currencies, countries and exchange rates | Admin › International & currency |
| Manage bins, pick lists, cycle counts and reorder rules | Admin › Warehouse |
| Issue, share and correct financial documents | Admin › Documents |
| Manage WhatsApp accounts, conversations and consent | Admin › WhatsApp |

**Staff roles**

| Role | Can do |
| --- | --- |
| Super administrator | Everything, including roles and settings |
| Administrator | Everything except changing staff roles |
| Inventory manager | Products, categories, stock; view orders |
| Branch manager | An assigned branch: sales, stock, transfers, receiving, branch reports |
| Cashier | POS sales and their own cash drawer |
| Accountant | Ledger, income and expenses, receivables, payables, reconciliation |
| Procurement officer | Suppliers, purchase orders, receiving, reorder suggestions |
| Store manager | Day-to-day operations across products, stock, sales, staff-facing finance and the analyst |
| Support agent | View orders and customers, handle tickets and chats |

The full permission catalogue, the branch-scoping rule and the page-by-page permission map are in [docs/PERMISSIONS.md](docs/PERMISSIONS.md).

**Adding device models correctly matters.** In Admin › Categories & devices each phone model has *aliases* — the short names customers type. If two models share an alias (for example "A15" for both the Galaxy A15 4G and A15 5G), the store and the assistant ask the customer which one they have instead of guessing. Give each product only the exact models it fits.

**Prices** are typed in naira in the admin and stored exactly (in kobo) so totals never suffer rounding errors.

---

## The AI assistant

Open Admin › AI assistant.

- **Provider.** Out of the box the assistant uses a built-in engine that needs no API key and handles product search, compatibility questions, cart, checkout, order tracking and knowledge-base answers. To use a language model for more natural conversation, add `AGNES_API_KEY` (or `OPENAI_API_KEY`) as an environment variable, redeploy, then choose the provider and model name on this page. Any OpenAI-compatible endpoint can be used via *Custom*.
- **If the model provider is down** or returns an error, the assistant falls back to the built-in engine automatically.
- **Knowledge base.** Policy and business answers come only from the entries you publish here. The store's FAQ and policy pages are generated from the same entries, so there is one place to edit.
- **Questions to fix.** Anything the assistant could not answer, or that a customer marked 👎, appears here so you can add the missing answer.
- **Hand-over.** When a customer asks for a person (or the assistant cannot help), a support ticket is created. Staff reply from the conversation page and the reply appears in the customer's chat.
- **Cost.** Token usage is recorded per reply. Enter your provider's price per 1,000 tokens to see an estimated cost; the figure is an estimate, not a bill.

**Safeguards that cannot be switched off from the admin**

- Prices, stock, compatibility and order details come only from server tools that read the database. Product cards and totals shown in chat are built from those results, not from the model's wording.
- An order is created only after the customer confirms an exact summary. The confirmation is tied to the cart contents and address; if either changes, the customer is asked again.
- The assistant can look up an order only for the signed-in owner, for an order created in the same chat, or when the customer supplies the order number **and** the email used at checkout.
- It never takes card details; payment always happens on the gateway's page.
- Wholesale prices are returned only to approved wholesale accounts.
- Every tool call is logged and visible to staff.

---

## Payments: how money is kept safe

1. The server recalculates the total from current prices, coupon rules and delivery fees. Totals sent by the browser are ignored.
2. Stock is **reserved** when the order is placed, inside a database transaction with row locks, so two customers cannot buy the last unit.
3. The customer pays on the gateway's hosted page.
4. An order becomes **Paid** only after the server asks the gateway to verify the transaction and the amount and currency match. A browser redirect alone never marks an order paid.
5. Webhooks are signature-checked, recorded once (repeats are ignored), then re-verified with the gateway.
6. Stock is deducted exactly once, when payment is verified. Failed or expired payments release the reservation.
7. If a payment arrives after the reservation expired and the item has sold out, the payment is flagged **Requires review** for staff rather than overselling.
8. Staff cannot mark an order paid by hand; they can only ask the gateway to re-check it.
9. Refunds go through the gateway and are recorded with who approved them.

---

## Product catalogue images

Finished product images follow the AVALON catalogue standard (clean white backdrop, gold "AVALON" wordmark, watermark, product name and a one‑line spec) described in [docs/PRODUCT_IMAGE_STANDARD.md](docs/PRODUCT_IMAGE_STANDARD.md). Each finished image is named `PRODUCT-SLUG-AVALON.webp` and lives in `public/products/<SKU>/`.

**Building images from a research table.** `scripts/catalogue-images.ts` turns a TSV research table (`data/catalogue-research/picks.tsv`) into finished webp images. It crops and isolates the part from a real source photo, composites it on the standard backdrop, and records provenance in `progress.csv`.

```bash
npm run catalogue:image -- batch                                  # make every not-yet-finished image, skip unchanged rows
npm run catalogue:image -- batch --sku AVL-PWR-CY-X612            # re-make just one SKU
npm run catalogue:image -- batch --redo                           # re-make everything regardless of prior state
npm run catalogue:image -- create --sku AVL-PWR-CY-X612           # make a single image
npm run catalogue:image -- sync                                    # list SKU folders missing a finished image
npm run catalogue:image -- sync --apply                            # after deploy, copy finished images into the live manifest
```

Only photos with a plain, uncluttered backdrop can be processed automatically; rows whose exact part cannot be confirmed are routed to manual review (`data/catalogue-research/report-manual-review.csv`). Source photos are other sellers' listings — review [photo rights](#before-you-publish-catalogue-images) before publishing.

**Admin image review.** Staff approve, reject or regenerate each image at **Admin › Products › Image Review** (`/admin/products/images`). Customers see an image only after it is approved. Approving adds the new image after any the product already has; rejecting removes only the image this workflow added. "Make a new version" and "Add to product" need the Cloudinary keys on the server.

**Filling in product pages.** `scripts/catalogue-products.ts` turns the research into complete product records — name, description, specifications, brand, compatible device, quality grade, warranty, price, opening stock and image. Every value comes from data already in the repository; see the header of the script for the sources.

```bash
npm run catalogue:products -- --report                          # plan: brand split, duplicates, price range
npm run catalogue:products -- --csv                             # write data/catalogue-import/*.csv for Admin › Products › Import
npm run catalogue:products -- --apply --fix-existing --approve-images
```

- It is idempotent: re-running updates rather than duplicates, and repairs rows a previous run wrote badly.
- **Brand comes from the researched title, never the SKU prefix** — the prefix is not a brand code (`AVL-PWR-OP-*` holds OPPO, Tecno, Infinix, Redmi and itel parts).
- Prices are read as Naira and stored as kobo. (`scripts/seed-powerflex.ts` stored Naira directly, which made every price 100× too low; `--fix-existing` repairs those rows.)
- Fitment certainty from the research is kept visible to customers: verified rows show *Seller confirmed*, uncertain ones show *Unconfirmed* and carry the researched caveat in the description.
- `--approve-images` publishes each generated image through the same staff review workflow, so the decision and the actor are audited like a manual approval.
- `--stock N` sets the opening stock per product (default 20).

### Before you publish catalogue images

- **Photo rights.** The finished images are built from other sellers' listing photos. Get permission, or replace them with photos of your own stock, before publishing.
- **Source photos are not in git.** `data/catalogue-sources/` is gitignored: those 229 listing photos are other sellers' images. Without them, "Make a new version" in the Image Review page asks staff to upload a photo instead of reusing the saved one.
- **Do not overwrite approved images** without explicit approval. The batch command skips any SKU that already has an approved image.
- **Branch conflicts.** Another branch (`arena/b6001005-aurex`) carries its own images for many of the same products; check both against real stock before merging.

---

## Tests

```bash
npm run lint          # code style
npm run typecheck     # TypeScript
npm test              # unit + integration tests (starts its own temporary database)
npm run test:e2e      # browser tests — needs the site running with demo data and the simulator
npm run build         # production build
```

| Suite | Covers |
| --- | --- |
| Unit (`tests/unit`) | Retail/wholesale pricing rules, order totals, coupons, delivery fees, device and query matching |
| Integration (`tests/integration`) | Registration and sign-in, sessions, password reset, roles; product creation and search; inventory; cart; checkout; concurrent purchases of limited stock; payment verification, webhooks, duplicates, amount mismatch, failed and late payments; order access control; refunds; AI tools, permissions and order confirmation; multi-currency snapshots, bins/pick-pack-dispatch, cycle counts, reorder/availability alerts, immutable documents and WhatsApp consent/webhook verification |
| End-to-end (`tests/e2e`) | Compatibility prompt, guest checkout with simulated payment and stock deduction, failed payment and retry, webhook-only confirmation, wholesale visibility, admin access control, admin product creation, assistant conversation |

The integration tests use a stand-in for the payment gateways and a scripted stand-in for the language model. **Live Paystack, Flutterwave, Agnes AI, Resend and Cloudinary accounts were not exercised** — test each with its sandbox/test keys before going live.

---

## Project layout

```
drizzle/                 SQL migrations (generated — do not edit by hand)
assets/catalogue/        Fonts and watermark for catalogue images (docs/PRODUCT_IMAGE_STANDARD.md)
public/demo/             Demo product images (samples, not real stock)
scripts/                 dev database, migrate, seed, create-admin
src/
  app/(store)/           Customer-facing pages
  app/admin/             Admin dashboard pages
  app/api/               Webhooks, assistant, search suggestions, cron, health, uploads
  app/dev/, api/dev/     Payment simulator (development only)
  actions/               Server actions: validated, rate-limited entry points used by forms
  components/            UI components
  db/                    Database schema and seed data
  lib/                   Environment, validation, sessions, permissions, rate limiting, utilities
  services/              Business logic: pricing, cart, orders, payments, inventory, catalogue, AI
tests/                   Unit, integration and end-to-end tests
```

Changing the database: edit `src/db/schema.ts`, run `npm run db:generate -- --name what_changed`, commit the new file in `drizzle/`. Migrations run automatically on the next Vercel deploy.

`GET /api/health` returns the database status for uptime monitors.

---

## Demo data and known limits

- Demo products, reviews and accounts are flagged as demo in the database and labelled in the admin. The demo product photos are AI-generated illustrations, not photographs of real stock. Prices and compatibility in the demo data are examples only.
- Card payments, bank transfer, USSD and other channels are provided by Paystack/Flutterwave on their pages; this project does not process cards itself.
- NGN is the base/fallback currency. Additional currencies and countries are configured in Admin › International & currency; historical orders keep their original currency and exchange-rate snapshot.
- Notifications are sent by email and, when configured, WhatsApp Cloud API. SMS is not included. Marketing WhatsApp messages require customer opt-in.
- Courier handoff/tracking can be recorded on dispatch. Automatic carrier quoting/booking requires implementing the `ShippingProvider` interface in `src/services/shipping.ts`; the built-in provider uses admin-configured zone fees.
- Rate limiting uses the database unless Upstash Redis is configured.
- Scheduled work runs daily at 03:00 UTC when `vercel.json` is honoured. Configure an external scheduler for 15-minute processing when tighter timing is required. If the deployment platform invokes cron less often, abandoned orders hold stock until the next run unless staff press *Reconcile pending payments*.
