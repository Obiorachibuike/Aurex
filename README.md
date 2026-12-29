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

**Brand-corrected board & power-flex price list (Dec 2026).** `data/brand-corrected-with-prices.csv` is the supplier list received 2026-12-27 (`DOC-20261227-WA0022_brand-corrected_with-prices.csv`): 764 DRAFT rows — 419 charging-port boards and 345 power/volume flexes across Tecno, Infinix, OPPO, Samsung, Redmi, Itel, Vivo, Huawei, iPhone, Nokia, Realme and Xiaomi, all at stock 0. **Its prices are in kobo minor units**: `retail_price_minor`/`cost_price_minor` hold e.g. `20000` for a ₦200 part and `supplier_price_naira` holds `200.0` (₦ = minor ÷ 100). `scripts/brand-corrected-import.ts` (logic in `src/lib/brand-corrected.ts`) cross-checks the three price columns against each other and converts exactly once.

```bash
npm run brand-corrected:import                 # dry run: counts, price ranges, held-back rows
npm run brand-corrected:import -- --csv        # (re)write data/brand-corrected-import/*.csv
DATABASE_URL="postgresql://…" npm run brand-corrected:import -- --apply           # upsert as DRAFT (source status)
DATABASE_URL="postgresql://…" npm run brand-corrected:import -- --apply --activate # upsert and publish ACTIVE
```

- Admin › Products › Import takes **one selected category and one selected brand per upload**, so `--csv` writes one file per category×brand pair in `data/brand-corrected-import/` (20 files today, ₦140–₦6,000), each with `retailPrice` already in naira. Upload each file with the category and brand named in `manifest.csv` selected; if a brand (e.g. Huawei, Redmi, iPhone) is not in the brand dropdown yet, create it first in Admin › Categories & brands — or use `--apply`, which creates missing brands. Products land as DRAFT at stock 0 either way.
- The import preview itself now also understands the source format directly: a column headed `*_minor` (e.g. `retail_price_minor`) is read as kobo and never multiplied by 100 again, and `available_quantity` maps to stock. This only covers price/stock columns — the category/brand selection rule above still applies, so prefer the split files.
- **One row is held back** in `data/brand-corrected-import/needs-price.csv`: *Realme A32 power* (`AUR-PWR-000581`) matched no supplier price (`price_match_status = not found`; cost/supplier columns empty — its lone `retail_price_minor` is not trusted). Add its real price to the source CSV and re-run; do not guess it.
- **Supplier “Realme ” prefix decoding.** 132 rows arrived with product names prefixed “Realme …” although they are other brands. The generator decodes the real brand from the model code (owner-confirmed 2026-12-27): X + 3–4 digits → Infinix (X650, X672…), containing ITEL → Itel, two letters + digit → Tecno (BD3, CK7N…), RMI/RIM → Redmi, HW → Huawei, OP → OPPO, iPhone → iPhone, P33+ → Itel, and POCO → Xiaomi (Poco is Xiaomi's sub-brand, so the POCO X3 board is `Xiaomi POCO X3 board`, not Infinix). Corrected product names have the “Realme ” prefix replaced by the real brand, and any remaining stray “Realme” token is stripped from names whose brand is not Realme (e.g. `OPPO OP REALME NOTE50 board` → `OPPO OP NOTE50 board`); only the held-back A32 row — a genuine Realme product — still says Realme.
- **Compatible models column.** The source CSV and every generated file carry a `compatibleDevices` column (clean model codes, comma-separated; the importer matches them to existing devices). 43 products are filled so far (31 boards, 12 power flexes) — blank means “no reliable multi-model source found yet”, never guessed. It started from the owner's rules (X650 **green** board = X626, **blue** board = X655 — SKU colour still to confirm; cross-brand downboard `X6511 = KG5K = S17`) and was extended by web research into spare-part listings that sell one part for several models (e.g. Redmi Note 10 = Note 10S = Poco M5s board, Vivo Y90/Y91/Y93/Y95/V11 board, Huawei Y5 2018 = Y5 Prime 2018 = Honor 7S, Tecno KG6 = KG6K, iPhone 8 = iPhone SE 2020, Redmi 9A/9C/10A/Poco C3 power flex). Variant-menu listings, display-combo lists and single-model listings were rejected as evidence; every applied group with its source URL and confidence level, plus rejected candidates, is logged in `data/brand-corrected-import/COMPATIBILITY-RESEARCH.md`. Board groups never apply to power flexes or vice versa. Groups live in `src/lib/brand-corrected.ts` (`deriveCompatibleDevices`, `SAME_DOWNBOARD_GROUPS`, `BOARD_COMPAT_GROUPS`, `POWER_COMPAT_GROUPS`) and in the source column; fill the source column to add more.
- **Phone Model column.** The source CSV and price-list workbook carry a `phoneModel` column: the marketing name behind each supplier code (`Tecno KF6 board` → Tecno Spark 7, `Infinix X6511 board` → Infinix Smart 6, `Tecno BD2 power` → Tecno Pop 5), decoded by `derivePhoneModel` in `src/lib/brand-corrected.ts` from code tables checked against APEX/GSMArena/Google Play device lists. Unknown codes keep the honest fallback `<Brand> <CODE>` (16 rows) instead of a guessed name. It is a display/sorting column only — not sent to Admin import. The workbook is sorted Category → Brand → Phone Model → Product, and generated import files are sorted by phone model within each category×brand file. On 76 rows the file's brand prefix disagrees with the phone behind the code (e.g. `OPPO OP X6516 power` is really an Infinix Smart 7 HD part, `Samsung NK 3.2 board` a Nokia 3.2); the Phone Model follows the code while the product stays stocked under the file brand — re-decode those rows like the original `Realme …` ones if desired.
- **Review before activating.** The file carries no images, and descriptions are only `Source: … | Brand: …` — link each part to its device model in Admin › Products first. One row to eyeball: *Redmi RMI K80-5Gboard* (`AUR-PRT-000515`, ₦2,200) is filed under Power & Volume Flex although its name says “board”. The 344 power-flex rows also overlap the earlier `AVL-PWR-*` catalogue in coverage under new `AUR-PWR-*` SKUs — check for duplicate listings before publishing both sets.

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


## Itel programme (Dec 2026)

Same exercise as Infinix, for Itel. `data/brand-corrected-import/itel-models.csv` is the compiled master list: **147 Itel models** with each phone's own screen/model code (A/L/P/S/W series) — **97 codes verified** against two sources (UnlockTool `unlocktool.org/supported-models/itel` chipsets, Excellent Phones full list, Crown LCD compatibility lists, deviceAtlas) and **50 unverified** (older obscure A/S/Vision models; tablet models AC13/AC50/AC60 included under "Other" — trim those if screens-only wanted). Conflicts are flagged per-row in `codeStatus` (A49, A50, A58 Pro, RS4, Vision 2 Plus/Vision 5 Plus).

`data/brand-corrected-import/build-itel.py` (same matching as the Infinix coverage check):

1. **`Screens_Itel` sheet** — all 147 models as screen products (SKUs `AUR-SCR-0172…0318`), each with its own screen code and a **Nigeria price where found** (8 models: A36 ₦20,900, A60/A60s ₦19,500, A70 ₦19,600, P36 ₦17,600, S16 ₦17,500, Vision 2 ₦20,800, Vision 3 ₦20,000 — PhoneXperts NG Lekki, some listings dated 2022–24, reconfirm before ordering; the other 139 are blank "check supplier", never invented). The same 147 screens are mirrored into `All_763_importable` (Screens & Displays block), stock 0, DRAFT.
2. **`Added_Itel` sheet** — coverage gaps vs the imported list (Charging/Power, phone-model name + exact code match; no probable-variant code matches found for Itel): **110 downboards added** (37 already covered) and **115 power flexes added** (32 covered), all with **blank prices** (price needed), stock 0, DRAFT. SKUs `AUR-BRD-000636…000745`, `AUR-PWR-001000…001114`. Includes the full 147-model coverage table. Added rows sorted into `Charging_boards` / `Power_volume_flex` / `All_763_importable`.
3. Source-schema CSVs: `itel-screens.csv`, `added-itel-downboards.csv`, `added-itel-powerflex.csv`.

Result: every one of the 147 Itel search models now has screen + downboard + power-flex rows in the All sheet (Itel: Charging 148, Power 145, Screens 147).


## Tecno programme (Dec 2026)

Same exercise as Infinix/Itel, for Tecno. `data/brand-corrected-import/tecno-models.csv` is the compiled master list: **211 Tecno models** with each phone's own screen/model code (Spark/Spark Go/Pop/Camon/Pova/Phantom/Pouvoir/Other) — **192 coded** with per-row `codeStatus` sources (UnlockTool Tecno list + APEX Tecno model-check as primaries; Crown combo lists, GSMArena Models fields, PhoneTech/Rounded parts indexes secondary), **19 code-unknown**. Conflicts flagged per-row (Spark 4 Lite KC8S vs BB4k, Spark 5/5 Air KD6 sharing, Camon 50 Pro CN5C/CN7C, Pouvoir 4 Pro LC8 vs Spark Power 2, Camon X CA8). TableT models (DroiPad 8H, MegaPad 10/11) sit in "Other". Excluded deliberately: Itel-shared A52 Lite/A52s Lite (already in the Itel list) and the Spark Slim concept.

`data/brand-corrected-import/build-tecno.py` (same matching as the coverage checks; Tecno short-code regex `[A-Z]{1,3}\d{1,2}[A-Z]{0,2}`):

1. **`Screens_Tecno` sheet** — all 211 models as screen products (SKUs `AUR-SCR-0319…0529`), each with its own screen code and a **Nigeria price where found** (54 models: Spark 4 Lite ₦14,500 … Phantom 9 ₦71,100 — PhoneXperts NG Lekki, GadgetWorld NG Lagos, Jiji/Ong Ikeja listings; some dated 2022–24, reconfirm; the other 157 are blank "check supplier", never invented). The same 211 screens are mirrored into `All_763_importable` (Screens & Displays block), stock 0, DRAFT.
2. **`Added_Tecno` sheet** — coverage gaps vs the imported list (Charging/Power, phone-model name + exact code match; base-code variant = probable, not added): **93 downboards added** (98 already covered, 20 probable) and **103 power flexes added** (91 covered, 17 probable), all with **blank prices** (price needed), stock 0, DRAFT. SKUs `AUR-BRD-000746…000838`, `AUR-PWR-001115…001217`. Includes the full 211-model coverage table. Added rows sorted into `Charging_boards` / `Power_volume_flex` / `All_763_importable`.
3. Source-schema CSVs: `tecno-screens.csv`, `added-tecno-downboards.csv`, `added-tecno-powerflex.csv`.

Result: every one of the 211 Tecno search models now has screen + downboard + power-flex rows in the All sheet (Tecno: Charging 181, Power 175, Screens 211; All sheet 1,845 rows total).


## Samsung programme (Dec 2026)

Same exercise, for Samsung. `data/brand-corrected-import/samsung-models.csv` is the compiled master list: **339 Samsung models** with each phone's own SM- screen/model code (Galaxy S 57, Galaxy A 95, Galaxy M 41, Galaxy F 20, Galaxy J 25, Galaxy Note 15, Galaxy Z 17 foldables, Other 69 incl. 49 tablets and XCover/On/C-series). Sources: UnlockTool Samsung list (515 regional/BIT-variant entries deduped to distinct phones — BIT suffixes are firmware anti-rollback bands, not different phones), GSMArena Models fields, KHwang MobileModels table, Samsung DE/IT device lists, PhoneXperts SM- listings. Per-row `codeStatus` flags verified vs single-source/conflict rows (e.g. Galaxy A13 SM-A135F vs A137F, Note20 Ultra 4G/5G twin codes, A8 Star/A8s SM-G885F/G8870). The supplier import carries **no SM- codes** and only 35 genuine Samsung models had charging rows (78 Samsung-brand rows include mislabels whose phoneModel is Infinix/Itel/Nokia/Tecno/Redmi), so coverage matching is by phone-model name.

`data/brand-corrected-import/build-samsung.py`:

1. **`Screens_Samsung` sheet** — all 339 models as screen products (SKUs `AUR-SCR-0530…0868`), each with its SM- code and a **Nigeria price where found** (54 models: J1 Mini ₦11,300 … A52s 5G ₦254,497 — PhoneXperts NG Lekki, GadgetWorld NG Lagos, Jiji/Ong Ikeja, Jumia; some listings dated, reconfirm before ordering; the other 285 are blank "check supplier", never invented; foldables left blank). The same 339 screens are mirrored into `All_763_importable` (Screens & Displays block), stock 0, DRAFT.
2. **`Added_Samsung` sheet** — coverage gaps vs the imported list: **304 downboards added** (35 already covered) and **321 power flexes added** (18 covered), all with **blank prices** (price needed), stock 0, DRAFT. SKUs `AUR-BRD-000839…001142`, `AUR-PWR-001218…001538`. Added rows sorted into `Charging_boards` / `Power_volume_flex` / `All_763_importable`.
3. Source-schema CSVs: `samsung-screens.csv`, `added-samsung-downboards.csv`, `added-samsung-powerflex.csv`.

Result: every one of the 339 Samsung search models now has screen + downboard + power-flex rows in the All sheet (Samsung: Charging 360 brand rows, Power 343, Screens 339; All sheet 2,809 rows total).


## Redmi programme (Dec 2026)

Same exercise, for Redmi. `data/brand-corrected-import/redmi-models.csv` is the compiled master list: **176 Redmi models** with Xiaomi model numbers where confirmed (Redmi Note 72, Redmi numbered 49, Redmi K 30, Redmi Turbo 3, Redmi A 9, Other 13 incl. Redmi Pad tablets and Y/S/Go/Play). Sources: UnlockTool Xiaomi list (212 entries; Redmi rows deduped, POCO/Xiaomi-proper excluded — POCO is a separate programme if wanted), APEX Xiaomi model-check table, GSMArena Models fields, PhoneXperts/GadgetWorld listing model numbers. **119 coded** with per-row `codeStatus`; 57 code-unverified (UnlockTool codename only) — older obscure models and very new ones (Note 15 series, Redmi 15/15C, K90) have no confirmed number yet; never invented. The supplier import carries no Xiaomi model numbers, so coverage matching is by phone-model name (+ supplier shorthand aliases like NOTE12P 5G).

`data/brand-corrected-import/build-redmi.py`:

1. **`Screens_Redmi` sheet** — all 176 models as screen products (SKUs `AUR-SCR-0869…1044`), each with its model number where known and a **Nigeria price where found** (45 models: Redmi 5A ₦13,500 … Note 13 ₦219,300 — PhoneXperts NG Lekki, GadgetWorld NG Lagos, Jumia NG, Jiji listings; reconfirm before ordering; the other 131 are blank "check supplier", never invented). The same 176 screens are mirrored into `All_763_importable` (Screens & Displays block), stock 0, DRAFT.
2. **`Added_Redmi` sheet** — coverage gaps vs the imported list: **144 downboards added** (32 already covered) and **152 power flexes added** (24 covered), all with **blank prices** (price needed), stock 0, DRAFT. SKUs `AUR-BRD-001143…001286`, `AUR-PWR-001539…001690`. Added rows sorted into `Charging_boards` / `Power_volume_flex` / `All_763_importable`.
3. Source-schema CSVs: `redmi-screens.csv`, `added-redmi-downboards.csv`, `added-redmi-powerflex.csv`.

Result: every one of the 176 Redmi search models now has screen + downboard + power-flex rows in the All sheet (Redmi: Charging 183 brand rows, Power 184, Screens 176; All sheet 3,281 rows total).


## OPPO programme (Dec 2026)

Same exercise, for OPPO. `data/brand-corrected-import/oppo-models.csv` is the compiled master list: **261 OPPO models** with CPH/P-code model numbers where confirmed (Oppo A 106, Oppo Reno 63, Oppo F 32, Oppo Find 22, Oppo K 18, Other 20 incl. R-series and tablets). Primary source: UnlockTool OPPO list (277 entries, deduped; list updated 2 Sep 2026). **229 coded** with per-row `codeStatus`; 32 code-unverified (no confirmed CPH found in sources checked — older obscure models) — never invented. Conflicts flagged per-row (Reno7 5G CPH2371 global vs PFJM10 China; Find X2 Neo / Reno3 Pro 5G both CPH2009; A1 Energy PHS110 vs PHJ110). The supplier import carries **no CPH codes** and many OPPO-brand rows carry Infinix/Tecno/Itel phoneModels (supplier mislabels), so coverage matching is by phone-model name (+ supplier shorthand aliases like A74 4G).

`data/brand-corrected-import/build-oppo.py`:

1. **`Screens_OPPO` sheet** — all 261 models as screen products (SKUs `AUR-SCR-1045…1305`), each with its CPH/P-code where known and a **Nigeria price where found** (71 models: A59/F1s ₦13,500 … Find X2 ₦220,000 — PhoneXperts NG Lekki, GadgetWorld NG Lagos, Jiji/Ong Ikeja listings; reconfirm before ordering; the other 190 are blank "check supplier", never invented). The same 261 screens are mirrored into `All_763_importable` (Screens & Displays block), stock 0, DRAFT.
2. **`Added_OPPO` sheet** — coverage gaps vs the imported list: **233 downboards added** (28 already covered) and **227 power flexes added** (34 covered), all with **blank prices** (price needed), stock 0, DRAFT. SKUs `AUR-BRD-001287…001519`, `AUR-PWR-001691…001917`. Added rows sorted into `Charging_boards` / `Power_volume_flex` / `All_763_importable`.
3. Source-schema CSVs: `oppo-screens.csv`, `added-oppo-downboards.csv`, `added-oppo-powerflex.csv`.

Result: every one of the 261 OPPO search models now has screen + downboard + power-flex rows in the All sheet (OPPO: Charging 267 brand rows, Power 302, Screens 261; All sheet 4,002 rows total).


## Vivo programme (Dec 2026)

Same exercise, for Vivo. `data/brand-corrected-import/vivo-models.csv` is the compiled master list: **225 Vivo models** with PD/V model numbers where confirmed (Vivo Y 102, Vivo V 38, Vivo X 33, Vivo S 12, Vivo Z 9, Vivo U 6, Vivo NEX 5, Vivo T 4, iQOO 16 — iQOO is filed under Vivo brand here, matching the supplier import). Primary source: UnlockTool Vivo list (225 entries, deduped — regional/firmware/storage variants merged, e.g. Y50 [1]/[2], V15 Pro UFS/eMMC). **202 coded** with per-row `codeStatus`; 23 code-unverified (later models past the UnlockTool list — X80–X100, V27–V30, Y29/Y200, iQOO Z9/Z9x, and truncated PDXXX listings) — never invented. Conflicts/shared-hardware rows flagged per-row (V9/V9 Pro PD1730F, V17/V19 Neo PD1948F, V20 code variants, S10/S10 Pro V2121A, Y51 (2015) vs Y51 (2020), Y93s chipset-only listing). The supplier import carries **no PD/V codes** and many Vivo-brand rows carry Tecno/Infinix/Itel/Redmi phoneModels (supplier mislabels), so coverage matching is by phone-model name.

`data/brand-corrected-import/build-vivo.py`:

1. **`Screens_Vivo` sheet** — all 225 models as screen products (SKUs `AUR-SCR-1306…1530`), each with its PD/V-code where known and a **Nigeria price where found** (29 models: Y28 4G ₦8,000 … X50 Pro ₦252,000 — PhoneXperts NG Lekki, Jiji Ikeja listings; reconfirm before ordering; the other 196 are blank "check supplier", never invented). The same 225 screens are mirrored into `All_763_importable` (Screens & Displays block), stock 0, DRAFT.
2. **`Added_Vivo` sheet** — coverage gaps vs the imported list: **211 downboards added** (14 already covered) and **211 power flexes added** (14 covered), all with **blank prices** (price needed), stock 0, DRAFT. SKUs `AUR-BRD-001520…001730`, `AUR-PWR-001918…002128`. Added rows sorted into `Charging_boards` / `Power_volume_flex` / `All_763_importable`.
3. Source-schema CSVs: `vivo-screens.csv`, `added-vivo-downboards.csv`, `added-vivo-powerflex.csv`.

Result: every one of the 225 Vivo search models now has screen + downboard + power-flex rows in the All sheet (Vivo: Charging 237 brand rows, Power 239, Screens 225; All sheet 4,649 rows total).


## Huawei programme (Dec 2026)

Same exercise, for Huawei. `data/brand-corrected-import/huawei-models.csv` is the compiled master list: **199 Huawei-brand models** with XXX-XXnn model codes where confirmed (Honor 93, Huawei nova 27, Huawei Y 22, Huawei P 21, Huawei Mate 16, Huawei Enjoy 12, tablets 5, Huawei GR 3 — Honor models are filed under Huawei brand here, matching the supplier import; split them into a separate Honor programme on request). Primary source: UnlockTool Huawei list (236 entries, deduped — regional/firmware variants merged, e.g. the 8 Honor Pad X7 listings and the many P30 Lite regional codes). **196 coded** with per-row `codeStatus`; 3 code-unverified (Y6 2017, GR3, Honor 6C Pro) — never invented. Conflicts/shared-hardware rows flagged per-row (P20 Lite/nova 3e ANE hardware, nova 9 SE/nova 10 Youth JLN codes, nova 10 SE/nova 12 SE BNE-LX1, Honor X9 5G/Magic 4 Lite ANY-NX1, GR5 2017 KILL-L21 vs BKK-L22). The supplier import carries **no model codes**, so coverage matching is by phone-model name (+ supplier shorthand aliases like Y7PRO 2019, Psmart 2019, 8X).

`data/brand-corrected-import/build-huawei.py`:

1. **`Screens_Huawei` sheet** — all 199 models as screen products (SKUs `AUR-SCR-1531…1729`), each with its model code where known and a **Nigeria price where found** (12 models: Y9 Prime 2019 ₦19,300 … Mate X ₦414,900 — PhoneXperts NG Lekki, Jiji Ikeja/Abuja listings; reconfirm before ordering; the other 187 are blank "check supplier", never invented). The same 199 screens are mirrored into `All_763_importable` (Screens & Displays block), stock 0, DRAFT.
2. **`Added_Huawei` sheet** — coverage gaps vs the imported list: **182 downboards added** (17 already covered) and **182 power flexes added** (17 covered), all with **blank prices** (price needed), stock 0, DRAFT. SKUs `AUR-BRD-001731…001912`, `AUR-PWR-002129…002310`. Added rows sorted into `Charging_boards` / `Power_volume_flex` / `All_763_importable`.
3. Source-schema CSVs: `huawei-screens.csv`, `added-huawei-downboards.csv`, `added-huawei-powerflex.csv`.

Result: every one of the 199 Huawei search models now has screen + downboard + power-flex rows in the All sheet (Huawei: Charging 211 brand rows, Power 206, Screens 199; All sheet 5,212 rows total).


## Nokia programme (Dec 2026)

Same exercise, for Nokia. `data/brand-corrected-import/nokia-models.csv` is the compiled master list: **77 Nokia models** with TA-/RM- codes where confirmed (Nokia numbered 27, Nokia C 22, feature phones 18, Nokia G 5, Nokia T 3, Other/HMD 2). Primary source: UnlockTool Nokia list (77 devices). **72 coded** with per-row `codeStatus`; 5 code-unverified (6.2 — shares the 7.2 screen listing, 7.2, 8.1, C5 Endi, HMD Crest) — never invented. The supplier import carries **no codes**; its 4 Nokia-brand boards (2.2, 2.4, 5.1 Plus, 5.3) plus 4 Nokia boards filed under Samsung (3.2, 4.2, 6.1, 7.2) count as coverage, so matching is by phone-model name.

`data/brand-corrected-import/build-rest.py nokia`:

1. **`Screens_Nokia` sheet** — all 77 models as screen products (SKUs `AUR-SCR-1730…1806`), each with its TA/RM code where known and a **Nigeria price where found** (4 models: 2.2 ₦19,400 … 6.2/7.2 ₦30,300 — PhoneXperts NG listings; reconfirm before ordering; the other 73 are blank "check supplier", never invented). The same 77 screens are mirrored into `All_763_importable` (Screens & Displays block), stock 0, DRAFT.
2. **`Added_Nokia` sheet** — coverage gaps vs the imported list: **69 downboards added** (8 already covered) and **77 power flexes added** (0 covered — the import has no Nokia power flexes), all with **blank prices** (price needed), stock 0, DRAFT. SKUs `AUR-BRD-001913…001981`, `AUR-PWR-002311…002387`. Added rows sorted into `Charging_boards` / `Power_volume_flex` / `All_763_importable`.
3. Source-schema CSVs: `nokia-screens.csv`, `added-nokia-downboards.csv`, `added-nokia-powerflex.csv`.

Result: every one of the 77 Nokia search models now has screen + downboard + power-flex rows in the All sheet (Nokia: Charging 73 brand rows, Power 77, Screens 77; All sheet 5,435 rows total).


## iPhone programme (Dec 2026)

Same exercise, for iPhone. `data/brand-corrected-import/iphone-models.csv` is the compiled master list: **16 iPhone models** (the 13 models in the supplier import — 7, 7 Plus, 8, X, XR, 11, 11 Pro, 11 Pro Max, 12, 12 mini, 13, 13 mini, 13 Pro — plus 12 Pro, 12 Pro Max and 13 Pro Max). Apple sells screens by model name + regional A-number variants, so each row carries a **representative A-number** with per-row `codeStatus` listing the other variants — confirm the variant before ordering (13 Pro Max variants A2484/A2641/A2643/A2644/A2645 verified from a PhoneXperts listing). The supplier import carries **no A-numbers** and its 20 boards are colour variants (black/white) of the 13 models, so coverage matching is by phone-model name.

`data/brand-corrected-import/build-rest.py iphone`:

1. **`Screens_iPhone` sheet** — all 16 models as screen products (SKUs `AUR-SCR-1807…1822`) with a **Nigeria price where found** (7 models: XR ₦21,000 … 12 Pro Max/13 Pro Max ₦84,500 — PhoneXperts NG DD OLED listings, Jiji GX/CVT-FHD listings; reconfirm before ordering; the other 9 are blank "check supplier", never invented). The same 16 screens are mirrored into `All_763_importable`, stock 0, DRAFT.
2. **`Added_iPhone` sheet** — coverage gaps vs the imported list: **3 downboards added** (12 Pro, 12 Pro Max, 13 Pro Max — 13 already covered) and **16 power flexes added** (0 covered), all with **blank prices** (price needed), stock 0, DRAFT. SKUs `AUR-BRD-001982…001984`, `AUR-PWR-002388…002403`. Added rows sorted into `Charging_boards` / `Power_volume_flex` / `All_763_importable`.
3. Source-schema CSVs: `iphone-screens.csv`, `added-iphone-downboards.csv`, `added-iphone-powerflex.csv`.

Result: every one of the 16 iPhone search models now has screen + downboard + power-flex rows in the All sheet (iPhone: Charging 23 brand rows, Power 16, Screens 16; All sheet 5,470 rows total).


## Realme programme (Dec 2026)

Same exercise, for Realme. `data/brand-corrected-import/realme-models.csv` is the compiled master list: **173 Realme models** with RMX/RMP/CPH codes where confirmed (Realme numbered 43, X/Q/V 43, C 36, Narzo 26, GT 18, Note 4, Pad/Tablet 3). Primary source: UnlockTool Realme list (183 entries, deduped — regional/firmware/diag-mode variants merged, e.g. C21Y-v2, C30 [Diag], duplicate 9 5G listings). **172 coded** with per-row `codeStatus`; 1 code-unverified (12 Pro 5G — code not captured in the fetched list) — never invented. UnlockTool repeats some codes across models (e.g. RMX3710, RMX3939, RMX3997) and a few entries may sit in chunk-boundary truncations of the fetched list — flagged where known, reconfirm before ordering. The supplier import has **one held Realme row only** (`Realme A32 power`, price held — "A32" is not a known Realme model, so it matches nothing in the master) and carries no codes, so coverage is zero and matching is by phone-model name.

`data/brand-corrected-import/build-rest.py realme`:

1. **`Screens_Realme` sheet** — all 173 models as screen products (SKUs `AUR-SCR-1823…1995`), each with its RMX/RMP/CPH code where known and a **Nigeria price where found** (1 model: C11 2021 ₦23,000 — Konga listing covering C11 2021/C20 2021/C21 2021, applied to the C11 2021 row; the other 172 are blank "check supplier", never invented). The same 173 screens are mirrored into `All_763_importable`, stock 0, DRAFT.
2. **`Added_Realme` sheet** — coverage gaps vs the imported list: **173 downboards added** and **173 power flexes added** (0 covered either way), all with **blank prices** (price needed), stock 0, DRAFT. SKUs `AUR-BRD-001985…002157`, `AUR-PWR-002404…002576`. Added rows sorted into `Charging_boards` / `Power_volume_flex` / `All_763_importable`.
3. Source-schema CSVs: `realme-screens.csv`, `added-realme-downboards.csv`, `added-realme-powerflex.csv`.

Result: every one of the 173 Realme search models now has screen + downboard + power-flex rows in the All sheet (Realme: Charging 173 brand rows, Power 173, Screens 173; All sheet 5,989 rows total).


## Xiaomi programme (Dec 2026)

Same exercise, for Xiaomi (including POCO, which was excluded from the Redmi programme). `data/brand-corrected-import/xiaomi-models.csv` is the compiled master list: **99 Xiaomi/POCO models** with UnlockTool codenames as the screen code (Xiaomi Mi 51, POCO 29, Xiaomi numbered 15, Xiaomi Pad 4) — all 99 coded by codename. Primary source: UnlockTool Xiaomi list (212 entries) **deduped against the Redmi programme** (176 models already built) by phone-model name-core and codename, so no Redmi-programme model is duplicated; POCO models stay here because the supplier import files POCO X3 under Xiaomi brand. One Redmi-named model not in the Redmi programme (Redmi 13 4G) is left out as a Redmi top-up candidate. The supplier import carries **no codes**; its Xiaomi-brand rows (Poco X3, 12 Lite, 13 Pro boards; Mi 9 power flex — supplier shorthand `12LITE 5G`/`13P 5G`/`9`) count as coverage, so matching is by phone-model name (+ those aliases).

`data/brand-corrected-import/build-rest.py xiaomi`:

1. **`Screens_Xiaomi` sheet** — all 99 models as screen products (SKUs `AUR-SCR-1996…2094`), each with its codename and a **Nigeria price where found** (2 models: Mi 9 ₦28,400, Poco X3 ₦37,700 — PhoneXperts NG listings; reconfirm before ordering; the other 97 are blank "check supplier", never invented). The same 99 screens are mirrored into `All_763_importable`, stock 0, DRAFT.
2. **`Added_Xiaomi` sheet** — coverage gaps vs the imported list: **96 downboards added** (3 already covered) and **98 power flexes added** (1 covered), all with **blank prices** (price needed), stock 0, DRAFT. SKUs `AUR-BRD-002158…002253`, `AUR-PWR-002577…002674`. Added rows sorted into `Charging_boards` / `Power_volume_flex` / `All_763_importable`.
3. Source-schema CSVs: `xiaomi-screens.csv`, `added-xiaomi-downboards.csv`, `added-xiaomi-powerflex.csv`. (Raw UnlockTool capture kept as `xiaomi-raw.csv`.)

Result: every one of the 99 Xiaomi search models now has screen + downboard + power-flex rows in the All sheet (Xiaomi: Charging 99 brand rows, Power 99, Screens 99; All sheet 6,282 rows total). With Nokia, iPhone, Realme and Xiaomi done, **every brand in the supplier import now has a full programme** — screens, downboards and power flexes for its whole search-model catalogue.


## Batteries programme — volume brands (Dec 2026)

New `Batteries` category, structured **one row per battery code** (a shared cell fits many phones — compatible models are listed on the row, no duplicates), for the volume brands first: Tecno, Infinix, Itel, Samsung, Redmi, Xiaomi (incl. POCO), OPPO. Remaining brands (Vivo, Huawei, Nokia, iPhone, Realme) follow later. `data/brand-corrected-import/build-batteries.py <brand>` builds each brand from its `<brand>-batteries.csv` master (batteryCode, capacityMah, compatibleModels, priceNGN, priceBasis, sourceUrl, notes) matched against that brand's screen-programme master model list; seller names that don't match any master model are reported, kept in Notes, and rows with zero matched models are skipped. Not idempotent — guarded, aborts if the `Batteries_<Brand>` sheet exists.

1. **`Batteries_<Brand>` sheet** per brand (Battery code, Capacity, Compatible models, Proposed SKU, Product, Category, Brand, Nigeria price, Price basis/source, Source URL, Notes), **Nigeria price where found** (PhoneXperts NG / Technocrat NG listings; blank = price needed, never invented; source conflicts flagged in Notes — confirm cell code before ordering). SKUs `AUR-BAT-0001…0093`: Samsung 14 (9 priced ₦11,700–14,100), Tecno 25 (5 priced ₦14,000–15,200), Infinix 15 (2 priced), Itel 10 (1 priced), Redmi 14 (11 priced), Xiaomi 2, OPPO 13 (0 priced). All mirrored into `All_763_importable` (Phone Model = first matched compatible model, Compatible models column filled) and the new **`Batteries` split sheet**, stock 0, DRAFT. Workbook only — no store products created.
2. Coverage vs master model lists: Tecno 83/211, Infinix 45/171, Itel 32/147, Samsung 25/339, Redmi 30/176, Xiaomi 2/99, OPPO 30/261 models covered by an evidenced battery code. Uncovered models have no evidenced cell in the listings checked — left uncovered, never guessed.
3. Known conflicts to reconfirm: Tecno BL-49FT vs BL-58CT (Spark 7), BL-48BT (Pop 5, single-source); Infinix BL-49GX vs BL-49JX (Note 11S), BL-49FX vs BL-49GX (Smart 5), BL-51BX vs BL-48DX (Hot 11); Itel BL-20HI (A16 Plus vs A23), BL-58HI vs BL-39LI (P36); Samsung EB-BA156ABY (A15 vs A22 listing); Redmi BN46 vs BN48 (Note 6 Pro), BN59 vs BN5A (Note 10 5G), BN54 (Note 9); OPPO BLP781 vs BLP803 group (A52). Cross-brand fits noted where evidenced (Tecno BL-39LT = itel BL-39LI).

Result: 93 battery products (28 priced), All sheet 6,375 rows, 41 sheets. Production/store untouched.


## Batteries programme — wave 2: Vivo, Huawei, Nokia, iPhone, Realme (Dec 2026)

Same design as wave 1 (one row per battery code, compatible models on the row, Nigeria price where found in listings else blank, workbook only, DRAFT/stock 0), now for the remaining five brands. With this wave **every brand in the supplier import has a Batteries programme**. `build-batteries.py <vivo|huawei|nokia|iphone|realme>` (CFG extended; Huawei alias `y6 ii`→`y6ii` for the master's `Huawei Y6ii` spelling).

1. **`Batteries_<Brand>` sheet** per brand, mirrored into `All_763_importable` + the `Batteries` split. SKUs `AUR-BAT-0094…0156`: Vivo 17 (3 priced: B-H9 ₦13,800, B-S1 ₦13,800, BA10 ₦14,400 — PhoneXperts NG), Huawei 10 (0 priced), Nokia 8 (0 priced), iPhone 15 (3 priced: XR ₦13,600, 12/12 Pro ₦15,400, 11 Pro Max ₦20,600 — PhoneXperts NG), Realme 13 (0 priced). Batteries total now **156 products (34 priced)**; All sheet **6,438 rows**, 46 sheets.
2. Coverage vs master model lists: Vivo 43/225, Huawei 28/199, Nokia 12/77, **iPhone 16/16 (full — per-model cells)**, Realme 56/173. Uncovered models have no evidenced cell in the listings checked — seller-listed names not in a master are reported and kept in sheet Notes (e.g. Huawei P9/Honor 8-era fits, Realme X2/8 Pro/10, Vivo Y19s BA61 — rows with zero matched models are skipped by the builder guard).
3. iPhone note: cells are per-model parts. Verified `616-xxxx` APNs used where evidenced (11: 616-00643, 11 Pro: 616-00659, 11 Pro Max: 616-00653); other rows carry a model token as the code with a "confirm cell code printed on battery" note — APNs were not verified in listings checked, never invented. iPhone 12/12 Pro share one 2815mAh cell (single row).
4. Known conflicts flagged in sheet Notes: Vivo Y19 (B-H9 vs B-K1), V15/V15 Pro (B-G1 vs B-G2/BE8), S1 (BH0 vs B-K3), Y02/Y02S/Y15s/Y16 (B-S7 vs B-W1), Y17 (B-G7 vs B-66); Huawei Y9 2019 (HB406689ECW vs HB396286ECW), P30 Pro capacity (4100 vs 4200mAh), HB526489EEW/HB526488EEW suffix; Nokia 5.1 (HE336 vs HE344), HE363 group suffixes; Realme 6i (BLP729 vs BLP757 vs BLP771), C17/Narzo 30 5G (BLP771 vs BLP803), 8i/Narzo 50A Prime (BLP771 vs BLP877), V15/X7 5G (BLP799 vs BLP833). Realme BLP729 row is the same fit family as the OPPO programme's BLP727 row.

Result: Batteries category complete for all 12 brands. Production/store untouched.


## Backglass programme — iPhone (Dec 2026)

New `Backglass` category (maps to the store's Housing & Frames category), iPhone first. Design (owner-confirmed): **one product row per phone model × color × type** — colors are separate products, and **Half** vs **Complete** are separate products. *Half* = glass panel only (incl. "big-hole" no-disassembly covers commonly stocked in NG; bonded-glass models may need laser removal). *Complete* = rear housing assembly, glass fitted to frame (small-parts/coil/lens inclusion varies by supplier — confirm checklist). `build-backglass.py iphone` builds from `iphone-backglass.csv` (phoneModel, color, glassType, priceNGN, priceBasis, sourceUrl, notes), validated against `iphone-models.csv`; not idempotent (guard aborts if `Backglass_iPhone` exists).

1. **`Backglass_iPhone` sheet** — **136 products** (68 Half + 68 Complete) across the 14 glass-back master models (iPhone 8 → 13 Pro Max), every factory colour its own row (2 colours on iPhone X up to 6 on XR/11/12/13; Red = (PRODUCT)RED). SKUs `AUR-BGL-0001…0136`. **Nigeria price where found** (12 rows: iPhone X Half ₦4,000 PhoneXperts big-hole listing; iPhone 11 Half ₦5,250 and 12 Pro Max Half ₦6,990 — Jumia NG marketplace listings, flagged reconfirm; Complete type unpriced — no NG listing found). All mirrored into `All_763_importable` + new **`Backglass` split sheet**, stock 0, DRAFT. Workbook only.
2. Coverage 14/16: iPhone 7/7 Plus have aluminium unibodies (no glass back exists) — correctly uncovered. Master gaps noted: 8 Plus/XS/XS Max not in `iphone-models.csv`.
3. Colour shades differ per generation ("Blue" on 12 ≠ 13) and aftermarket big-hole covers come in non-factory colours — match frame colour before ordering (flagged per row).

Result: All sheet **6,574 rows**, 48 sheets. Other brands' back covers/backglass can follow in the same category (Android plastic back covers are a separate product shape — confirm scope before building). Production/store untouched.


### Backglass extension — iPhone 14 to 18 (Dec 2026)

Extended to the full 14–18 lineups (owner-confirmed). `iphone-models.csv` grown 16 → **36 models** (+20: 14/14 Plus/Pro/Pro Max, 15 series, 16 series + 16e, 17 + Air + 17 Pro/Pro Max + 17e, 18 Pro/Pro Max; new rows have blank screen codes flagged "not yet researched" — screens/batteries programmes still cover the original 16). `build-backglass.py iphone --append` added **168 rows** (SKUs `AUR-BGL-0137…0304`), deduped against the existing sheet. Backglass total now **304 products (16 priced)**; coverage **34/36** (only iPhone 7/7 Plus uncovered — aluminium unibody).

Notes: 14/14 Plus and all 15/16/17 base models use removable back-glass design; 14 Pro/Pro Max bonded (laser note). 17/18 Pro aluminium unibodies have a glass (Ceramic Shield) back panel rather than a full-cover glass — flagged per row. **No standard iPhone 18 exists yet** (expected spring 2027, per MacRumors) — only 18 Pro/Pro Max built. One source mentions an "iPhone Duo" — unverified, not built. New prices (PhoneXperts big-hole listings, Half only): 14 Pro Gold ₦7,200 / Silver ₦7,400; 14 Pro Max Gold ₦8,000 / Deep Purple ₦8,000 (listed as Purple). All sheet now **6,742 rows**.


### Batteries extension — iPhone 14 to 18 (Dec 2026)

Extended with the same 20 master models as backglass (`build-batteries.py iphone --append`; builder gained append mode — existing codes deduped, Summary updated in place, coverage recomputed from sheet). **+19 battery products** (SKUs `AUR-BAT-0157…0175`): verified cell codes A2830 (14 Pro Max, 4323mAh), A3121 (15 Pro Max, 4422mAh), NA248H (16e **and 17e shared cell**, 4005mAh, PhoneXperts ₦57,500 — CNET reports 17e uses the same battery; confirm fitment). Other rows carry model-token codes with the standard "APN not verified — confirm code printed on battery" note; capacities from regulatory/teardown data (GSMArena, 9to5Mac, AppleInsider/Anatel, KB GSM, MacRumors EU energy labels). Variant note: 17 Pro/Pro Max, Air and 18 Pro/Pro Max capacities differ between physical-SIM and eSIM-only versions (field shows the physical-SIM figure stocked in NG, eSIM figure in Notes). iPhone batteries now **34 products (4 priced)**, coverage **36/36 models**. Batteries total **175 products (35 priced)**; All sheet **6,761 rows**.


### Back Covers programme — volume brands (Dec 2026)

New `Back Covers` category (owner-confirmed separate from iPhone `Backglass`; both map to the store's Housing & Frames category eventually), **volume brands first**: Samsung, Tecno, Infinix, Itel, Redmi, Xiaomi, OPPO. iPhone excluded (already covered by Backglass). Design (owner-confirmed): **one product row per master model** (colour is NOT a separate row in this wave — every row is flagged "confirm colour with supplier", and lens/frame variant notes are kept in Notes where sellers list them). `build-backcovers.py <brand>` builds one row per `<brand>-models.csv` model, price looked up from `<brand>-backcovers.csv`; seller models not in master are SKIP-reported (recorded in `<brand>-backcover-coverage.txt`), never assigned to a guessed model. Sheets: `Back_Covers_<Brand>` (7) + `Back_Covers` split; SKUs `AUR-BCV-0001…1404`; mirrored into All (Category `Back Covers`), DRAFT, stock 0, workbook only.

Result: **1,404 products, 100 priced** — Samsung 339 (29 priced, ₦2,000–35,400), Tecno 211 (21, ₦3,500–17,900), Infinix 171 (12, ₦4,500–16,100), Itel 147 (0), Redmi 176 (13, ₦3,000–12,600), Xiaomi 99 (5, ₦5,500–45,800), OPPO 261 (20, ₦3,800–17,800). All sheet now **8,165 rows**, 56 sheets. Prices are PhoneXperts NG listing prices found in Dec 2026 searches (blank = not found; USD wholesale listings on Sunsky/MobSpares were NOT used as NG prices, and Itel had no NG listing found). Conflicts are flagged in Notes, never silently resolved: colour-specific prices differ on several models (e.g. Samsung A04 Black ₦3,000 vs White ₦3,200; Galaxy S21 ₦4,200 vs ₦4,500 listings; Redmi Note 9 OEM ₦6,300 vs earlier sale ₦4,500; Redmi K40S Original ₦12,600 vs Glass ₦5,400), and shared-fit listings are assigned to both models with caution notes (OPPO A52/A92, A9/F11 — `A9 (2020)` NOT assigned — A5/A3s, A77 5G/A77s, Reno3 Pro 5G/Find X2 Neo; Redmi A1/A1+; Poco X3/X3 NFC). Variant flags: with-camera-lens-cover (Galaxy A23, A02, OPPO A77 5G/A77s), with-middle-frame (OPPO A78/A58), with-side-keys (Galaxy A6+ ₦17,800 outlier). Skip-reported seller models (in coverage txts): Redmi Note 12 Pro ₦19,900 (variant ambiguous — several Note 12 Pro masters), Xiaomi Mi Note 10 Lite / Mi 10 Pro / Poco F4 GT / Poco M5 / M5s / Mix 4 / Poco M7 Pro 5G (Green variant anomaly ₦1,100 seen) / Poco X3 Pro / Black Shark 4s, OPPO R11 Plus / Reno5 K. Wave 2 pending (Vivo, Huawei, Nokia, Realme — a Realme 3 ₦9,900 listing was seen and held for that wave).


### Image URL column — phase 1: Back Covers batch 1 (Dec 2026)

Owner-confirmed: add an **Image URL** field and search the web for an image link per item, rolled out **workbook-wide in phases** (placement: All + split + brand sheets). This batch: column added as **All col 15 `Image URL`** (workbook-wide; other categories blank until their phase), **`Back_Covers` split col 15**, and **col K on all seven `Back_Covers_<Brand>` sheets**. `add-images.py backcovers` backfills from per-brand `<brand>-backcover-images.csv` (phoneModel, imageUrl, sourceUrl, notes) harvested from PhoneXperts Back Cover category pages (actual replacement-part photos); non-master seller names are SKIP-reported in `backcover-images-report.txt`, never assigned to a guessed model. `build-backcovers.py` patched so wave-2 brands are born with the column. **Batch 1 result: 26 images** (Tecno 7/211 — category p1 complete, 72 listings total; Redmi 6/176; Xiaomi 3/99; OPPO 10/261 — Xiaomi/Redmi category p1 chunk0 of 623 listings, OPPO p1 chunk0 of 416 listings; Samsung 0/339 and Infinix 0/171 — category slugs still to discover; Itel 0/147 — no PhoneXperts back-cover category found). Skips recorded: Xiaomi 13T, Poco M4 Pro **4G** (master is 5G), Mi 10T Lite, Redmi Note 11 Pro+ 5G / Note 9 Pro 5G (variant naming), Oppo A54 5G, Oppo F21s Pro. Remaining queue: Tecno pp2–6, Xiaomi/Redmi 52 pp, OPPO 35 pp, Samsung/Infinix slug discovery, then Screens/Batteries/Backglass/charging-board phases. Note the store catalogue keeps its separate staff-approved image workflow (`data/catalogue-research/`, `catalogueImageReviews`) — workbook Image URLs are sourcing references until a product is published through that review.


### Image URL column — phase 1 batch 2 (Dec 2026)

Harvest continued from PhoneXperts Back Cover category pages. **Pagination discovery:** path pagination `/page/N/` works with the fetcher; `?product-page=N` is ignored (returns p1). **Samsung category found:** `galaxy-spare-parts/back-cover-galaxy-spare-parts` (**723 listings**, 61 pp). **Infinix has no Back Cover sub-category** under `infinix-spare-parts` (subcats are camera-parts/card-tray/flex-cable/lcd-screen/outer-glass/small-board — Infinix covers sit elsewhere, slug TBD). Pages fetched this batch: Tecno p2 chunk0, Xiaomi/Redmi p2 chunk0 + p1 chunk1, OPPO p2 chunk0 + p1 chunk1, Samsung p1 chunk0. **+33 images, cumulative 59/1,404 Back Covers** (Samsung 8, Tecno 11, Infinix 0, Itel 0, Redmi 15, Xiaomi 5, OPPO 20). New skip: Galaxy J3 Emerge (not in master). Price-side flag (no price changed): OPPO Reno5 4G is listed twice on PhoneXperts at ₦6,800 and ₦17,800 — the priced row currently carries ₦17,800, reconfirm. Remaining queue: Tecno pp2c1–6 (72 listings), Xiaomi/Redmi pp2c1–52 (623), OPPO pp2c1–35 (416), Samsung pp1c1–61 (723), Infinix slug discovery, Itel none found; then Screens/Batteries/Backglass phases.


### Product renaming — product name = phone model (Dec 2026)

Owner instruction: **for all categories, for all brands EXCEPT Tecno and Infinix, the Product name is exactly the Phone Model.** Applied workbook-wide with `rename-products.py` (dry-run verified, repeated section-header rows in `Added_Itel`/`Added_Tecno` guarded): All (6,731 rows), all splits, `Screens_*`, `Batteries_*` (first compatible model), `Back_Covers_*`, `Backglass_iPhone`, `Added_*` and `Needs_price` — 19,586 cells. Tecno/Infinix rows (1,434 in All) keep their full names (e.g. `Tecno Spark Screen Display (K7)`, `Infinix ... board`). Examples: `Samsung Galaxy S10 Screen Display (SM-G973F)` → `Galaxy S10`; `Samsung EB-BA505ABN Battery 4000mAh` → `Galaxy A20`; `iPhone 8 Backglass (Half) - Silver` → `iPhone 8`; `Redmi Note 10 Back Cover` → `Redmi Note 10`. **Consequence (expected):** names repeat across variants/categories — 2,438 distinct names over the 6,731 renamed All rows (max 17 rows sharing one name, e.g. a model with screens+boards+power+battery+back-cover rows); SKUs remain unique and Descriptions still carry part detail/code/colour. Parameterized builders patched (`build-batteries.py`, `build-backglass.py`, `build-backcovers.py`) so future appends follow the rule; legacy per-brand screens builders still emit old-style names if re-run — re-run `rename-products.py` after any such build. Meta sheets (README/Manifest/Summary/Coverage_Check) untouched; prices/images/stock unchanged.

## iPhone 14-18 completion + Vivo/Infinix brand fix (Dec 2026)

**Vivo brand fix (`fix-vivo-infinix.py`).** 5 supplier rows are Infinix
parts (X695/X697 boards = Note 10 Pro, X6812B = Hot 11S, X6831 = Hot 30,
X6710 = Note 30 VIP) but sat under Brand=Vivo with "Vivo X..." names; after
the renaming rule they appeared as Infinix products under Vivo. Rebranded
to **Infinix** with code-named products (`Infinix X695 board` etc.) in the
workbook (All + splits), `data/brand-corrected-with-prices.csv`, and the
`charging-ports--vivo/infinix.csv` + `power-volume-flex--vivo/infinix.csv`
import splits (Manifest recomputed: charging vivo 24 / infinix 84; power
vivo 25 / infinix 63). Verified: **0 Vivo rows contain an Infinix product
name; 0 Infinix rows have Product == Phone Model.**

**iPhone 14-18 for all categories (`complete-iphone-14-18.py`).** Screens
was the known gap: **+20** new rows (iPhone 14 series through 18 Pro Max,
SKUs `AUR-SCR-2095...2114`; NG prices found for iPhone 14 = NGN61,000
incell LCD and iPhone 14 Pro Max = NGN61,300 JK Hard OLED on PhoneXperts;
the other 18 blank - price needed). **+20 charging boards**
(`AUR-BRD-2254...2273`) and **+20 power/volume flex** (`AUR-PWR-2675...2694`)
gap-filled (blank prices) - 14-18 now covered in every category and also
gains a new **Back Covers** family (+20 `AUR-BCV-1405...1424`, new
`Back_Covers_iPhone` sheet + split + Summary row). A-numbers written into
`iphone-models.csv` from Apple Support "Identify your iPhone model"
(representative value + other-region variants in codeStatus). Workbook
8,165 -> 8,245 rows (+80), 0 duplicate SKUs. Summary iPhone: Charging 43,
Power 36, Screens 36, Back Covers 20 (Batteries 34 + Backglass 304
unchanged - they already covered 14-18). iPhone Duo (2026, A3447) seen on
the Apple page but deliberately not added (not in the master series list);
say the word if it should be included.

## Backglass product names carry colour (Dec 2026)

Owner instruction: for the Backglass category, the product name includes
the colour. **Format chosen by owner via ask_user: colour only** —
`Product = "{Phone Model} - {Color}"` (e.g. "iPhone 8 - Silver",
"iPhone 14 Pro Max - Deep Purple"). Half/Complete is NOT in the name
(owner's choice); it stays in the Description on All/split sheets and in
the Type column on Backglass_iPhone, so Half and Complete rows for a
colour share a name and are told apart by SKU + Description/Type.
Applied by `backglass-product-names.py` to all 304 Backglass rows on
All_763_importable, the Backglass split and Backglass_iPhone (152
distinct names; colours cross-checked against `iphone-backglass.csv`,
304/304). `build-backglass.py` patched to emit colour names;
`rename-products.py` patched to skip Category="Backglass" rows
(verified: dry-run now renames 0 workbook-wide). Back Covers product
names unchanged (model only, per rename rule).

## Image harvest batch 3 (Dec 2026): +26 (59 -> 85)

Tecno Back Cover category **fully harvested** (all 72 listings, pp1-6):
Tecno 11 -> 24 images. Samsung advanced (p1c1 + p2c0 + tag-page finds):
8 -> 20. **Itel first image**: P55 found via PhoneXperts search redirect
(product page, brand tag "itel Spare Parts" — Itel back covers exist as
product pages even though no category page). Infinix back-cover product
pages also exist (tagged "Back Cover, Infinix Spare Parts") although the
site search returned none; harvest route = brand-tag / back-cover-tag
pages. **Tag page `product-tag/back-cover/` = 1,169 results** — reservoir
for Infinix/Itel and wave-2 brands (Huawei Y5 2019/Nova 5T/Nova 6 5G,
Nokia C32 seen on p1). Title variants NOT in master (SKIP, not appended):
Tecno Pova 6 Neo 4G / Pova 5 4G / Pova 6 Pro; Samsung Galaxy A9 Star /
S21 Ultra 5G / Note9 / M31s 5G / Z Fold2 5G; OPPO Reno5 Pro+ 5G.
Totals: 85 images (Tecno 24, Samsung 20, OPPO 20, Redmi 15, Xiaomi 5,
Itel 1, Infinix 0). Queue: Samsung pp2c1-61, Xiaomi/Redmi pp2c1-52,
OPPO pp2c1-35, Infinix/Itel via tag pages; then Screens/Charging/Power/
Batteries/Backglass phases (8,160 products still without images).

## Image harvest batch 4 (Dec 2026): +16 (85 -> 101)

Xiaomi pp2c1+p3c0, OPPO pp2c1+p3c0, Samsung p2c1. Appended: OPPO +9
(R17 Pro, Reno2, A8, F7, A3, A83, A52, A92, Find X5), Xiaomi +4 (Poco F3,
Mi CC9, Mi 9 Lite, Mi Note 2), Redmi +2 (Note 8 Pro, Note 11T Pro),
Samsung +1 (S20 Ultra). Already had: Redmi Note 10 Pro, Galaxy A73 5G.
SKIPs (listing names not in masters, not appended): Mi 10T, Mi 10T Pro,
Mi Note 10, Mi Note 10 Pro, Poco X4 GT, Redmi Note 11 Pro+ 5G India,
Oppo A56 5G, Oppo Reno10 Pro+ (title/slug mismatch flagged), Galaxy
S21 FE 5G. Realme X2 Pro / Realme C75 4G seen in OPPO category are
Realme-brand (wave 2) — no sheet yet.
Totals: 101 images — Tecno 24/211 (category complete), Samsung 21/339,
OPPO 29/261, Redmi 17/176, Xiaomi 9/99, Itel 1/147, Infinix 0/171.
**8,144 products still have no image.** Queue: Back Covers — Samsung
pp3-61, Xiaomi/Redmi pp3c1-52, OPPO pp3c1-35, Infinix/Itel via brand-tag
(`product-tag/itel-spare-parts`, `product-tag/infinix-spare-parts`) and
the 1,169-result `product-tag/back-cover/` page; then Screens (2,114),
Charging (2,113), Power (2,115), Batteries (175) and Backglass (304)
phases (PhoneXperts brand subcategories, e.g. `lcd-screen-*`).

## Image harvest batch 5 (Dec 2026): +29 (101 -> 130)

Samsung pp3c0/c1 + p4c0 (+17: Note 8, A70, S20+, S20, S10e, S10, A20s,
A20, A10, A14, A52, A02s, M20, M31, A8 (2018), A8+ (2018), A21s), Xiaomi
pp3c1+p4c0 (+1 Mi 11i 5G; Redmi Note 7/7 Pro already had images), OPPO
pp3c1+p4c0 (+7: Find X6 Pro, A57, A58, Reno8 Pro+, Reno8 Lite, Reno5 5G,
Reno Z). SKIPs (not in masters): Galaxy A34, Galaxy M31 Prime, Poco F4
GT, Poco X2, Mi 11 Lite 4G, Mi Note 10 Lite, Redmi Note 9 Pro India,
Oppo Reno10 Pro, Oppo Reno8 Lite 5G, Oppo Find X3 Lite; Realme 7 Pro /
7 5G are wave-2 brand.
Totals: 130 images — Samsung 38/339, OPPO 36/261, Tecno 24/211 (category
complete), Redmi 21/176, Xiaomi 10/99, Itel 1/147, Infinix 0/171.
**8,115 products still without images.** Queue: Samsung p4c1 + pp5-61,
Xiaomi p4c1 + pp5-52, OPPO p4c1 + pp5-35, Infinix/Itel brand-tag pages;
then Screens/Charging/Power/Batteries/Backglass phases.

## Image harvest batch 6 (Dec 2026): +18 (130 -> 148)

Samsung p4c1+p5c0/c1 (+5: A11, M51, A71, S9+, S20 FE; S20 Ultra/A51
already imaged), Xiaomi p4c1+p5c0 (+3 Mi 9T Pro, Pocophone F1, Xiaomi
13; +4 Redmi: Note 8, K20, K20 Pro, Note 12 Pro 4G), OPPO p4c1+p5c0
(+6: A53s, Reno4 Pro 5G, Reno, Reno2 Z, Reno6 Pro+ 5G, Reno6 Pro 5G).
SKIPs (not in masters): Galaxy S21 5G, Galaxy A32 4G, Mi 9T, Redmi Note
11 (China), Redmi Note 13 Pro+ 5G, Redmi Note 12 Pro+ 5G, Redmi 12 4G,
Oppo A53 4G, Oppo A32 4G, Oppo A33; Realme 6 Pro is wave-2 brand.
Totals: 148 images — Samsung 43/339, OPPO 42/261, Redmi 25/176, Tecno
24/211 (complete), Xiaomi 13/99, Itel 1/147, Infinix 0/171.
**8,097 products still without images.** Queue: Samsung pp6-61, Xiaomi
p5c1 + pp6-52, OPPO p5c1 + pp6-35, Infinix/Itel tag pages; then the
Screens/Charging/Power/Batteries/Backglass phases.
