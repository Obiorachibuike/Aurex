import { relations, sql, type SQL } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * AVALON database schema (PostgreSQL).
 * Money is stored as integer minor units (kobo for NGN).
 */

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });
const id = () => uuid("id").primaryKey().defaultRandom();
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").notNull().defaultNow();
const updatedAt = () =>
  ts("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/* ───────────────────────────── Enums ───────────────────────────── */

/**
 * Fulfilment lifecycle only. Financial standing lives on `orders.payment_state`, which is
 * derived from payment and refund records — never set by hand. Legacy values (AWAITING_PAYMENT,
 * PAID, REFUND_REQUESTED, REFUNDED) remain in the type so historical rows stay readable.
 */
export const orderStatus = pgEnum("order_status", [
  "PENDING",
  "AWAITING_PAYMENT",
  "PAID",
  "PROCESSING",
  "SOURCING",
  "READY_FOR_DISPATCH",
  "SHIPPED",
  "DELIVERED",
  "COMPLETED",
  "CANCELLED",
  "ON_HOLD",
  "REFUND_REQUESTED",
  "REFUNDED",
]);
/** Financial standing derived from captured payments minus processed refunds, in order currency. */
export const paymentState = pgEnum("payment_state", [
  "UNPAID",
  "PARTIALLY_PAID",
  "PAID",
  "OVERPAID",
  "PARTIALLY_REFUNDED",
  "REFUNDED",
]);
export const quotationStatus = pgEnum("quotation_status", [
  "DRAFT",
  "SUBMITTED",
  "APPROVED",
  "REJECTED",
  "SUPERSEDED",
  "ADDED",
  "CANCELLED",
]);
export const paymentStatus = pgEnum("payment_status", ["PENDING", "SUCCESS", "FAILED", "ABANDONED", "REFUNDED"]);
export const paymentProvider = pgEnum("payment_provider", ["PAYSTACK", "FLUTTERWAVE"]);
export const productStatus = pgEnum("product_status", ["DRAFT", "ACTIVE", "ARCHIVED"]);
export const wholesaleStatus = pgEnum("wholesale_status", ["NONE", "PENDING", "APPROVED", "REJECTED"]);
export const movementType = pgEnum("inventory_movement_type", [
  "OPENING_BALANCE",
  "RECEIVE",
  "ADJUST",
  "RESERVE",
  "RELEASE",
  "SALE",
  "RETURN",
  "TRANSFER",
  "DAMAGE",
  "LOSS",
  "COUNT",
  "CORRECTION",
  "WRITE_OFF",
]);
export const customerLedgerEntryType = pgEnum("customer_ledger_entry_type", [
  "OPENING_BALANCE",
  "CHARGE",
  "PAYMENT",
  "PAYMENT_ALLOCATION",
  "CREDIT",
  "CREDIT_ALLOCATION",
  "REFUND",
  "ADJUSTMENT",
  "WRITE_OFF",
  "REVERSAL",
]);
export const inventoryState = pgEnum("order_inventory_state", ["RESERVED", "COMMITTED", "RELEASED"]);
export const refundStatus = pgEnum("refund_status", ["REQUESTED", "APPROVED", "PROCESSED", "REJECTED"]);
export const couponType = pgEnum("coupon_type", ["PERCENT", "FIXED", "FREE_SHIPPING"]);
export const reviewStatus = pgEnum("review_status", ["PENDING", "APPROVED", "REJECTED"]);
export const notificationStatus = pgEnum("notification_status", ["QUEUED", "SENT", "FAILED", "SKIPPED"]);
export const ticketStatus = pgEnum("ticket_status", ["OPEN", "IN_PROGRESS", "RESOLVED"]);
export const conversationStatus = pgEnum("ai_conversation_status", ["ACTIVE", "ESCALATED", "CLOSED"]);
export const compatibilityConfidence = pgEnum("compatibility_confidence", ["VERIFIED", "MANUFACTURER", "SELLER", "AI_SUGGESTED", "UNCONFIRMED"]);
export const purchaseOrderStatus = pgEnum("purchase_order_status", ["DRAFT", "SUBMITTED", "APPROVED", "REJECTED", "PARTIALLY_RECEIVED", "RECEIVED", "CANCELLED"]);
export const campaignStatus = pgEnum("campaign_status", ["DRAFT", "SCHEDULED", "ACTIVE", "PAUSED", "COMPLETED", "CANCELLED"]);
export const campaignChannel = pgEnum("campaign_channel", ["EMAIL", "WHATSAPP", "IN_APP"]);
export const shipmentStatus = pgEnum("shipment_status", ["PENDING", "PROCESSING", "IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERED", "FAILED", "RETURNED"]);
export const importBatchStatus = pgEnum("import_batch_status", ["PREVIEW", "PROCESSING", "COMPLETED", "FAILED", "ROLLED_BACK"]);
export const importDuplicateMode = pgEnum("import_duplicate_mode", ["SKIP", "UPDATE", "FAIL"]);
export const importExecutionMode = pgEnum("import_execution_mode", ["ATOMIC", "PARTIAL"]);
export const importRowStatus = pgEnum("import_row_status", ["VALID", "ERROR", "CREATED", "UPDATED", "SKIPPED", "ROLLED_BACK"]);
export const accountType = pgEnum("account_type", ["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"]);
export const balanceSide = pgEnum("balance_side", ["DEBIT", "CREDIT"]);
export const journalStatus = pgEnum("journal_status", ["DRAFT", "POSTED", "REVERSED"]);
export const financialTxKind = pgEnum("financial_tx_kind", ["INCOME", "EXPENSE"]);
export const financialTxStatus = pgEnum("financial_tx_status", ["PENDING", "APPROVED", "REJECTED"]);
export const transferStatus = pgEnum("stock_transfer_status", [
  "DRAFT",
  "PENDING_APPROVAL",
  "APPROVED",
  "REJECTED",
  "IN_TRANSIT",
  "RECEIVED",
  "PARTIALLY_RECEIVED",
  "CANCELLED",
]);
export const grnStatus = pgEnum("grn_status", ["DRAFT", "POSTED", "CANCELLED"]);
export const supplierInvoiceStatus = pgEnum("supplier_invoice_status", ["OPEN", "PARTIAL", "PAID", "VOID"]);
export const offlineTxStatus = pgEnum("offline_tx_status", ["PENDING", "SYNCED", "FAILED", "CONFLICT"]);
export const posShiftStatus = pgEnum("pos_shift_status", ["OPEN", "CLOSED"]);
export const posCashMovementType = pgEnum("pos_cash_movement_type", ["PAY_IN", "PAY_OUT", "SALE", "REFUND"]);
export const stockAdjustmentType = pgEnum("stock_adjustment_type", ["DAMAGE", "LOSS", "COUNT", "CORRECTION", "RETURN", "WRITE_OFF"]);
export const forecastConfidence = pgEnum("forecast_confidence", ["LOW", "MEDIUM", "HIGH"]);


/* ───────────────────── Identity & access control ───────────────────── */

export const roles = pgTable("roles", {
  id: id(),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  description: text("description"),
  isStaff: boolean("is_staff").notNull().default(false),
  isSystem: boolean("is_system").notNull().default(true),
  updatedAt: updatedAt(),
  createdAt: createdAt(),
});

export const permissions = pgTable("permissions", {
  id: id(),
  key: text("key").notNull().unique(),
  description: text("description").notNull(),
});

export const rolePermissions = pgTable(
  "role_permissions",
  {
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
    permissionId: uuid("permission_id")
      .notNull()
      .references(() => permissions.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.permissionId] })],
);

export const customerGroups = pgTable("customer_groups", {
  id: id(),
  name: text("name").notNull().unique(),
  description: text("description"),
  createdAt: createdAt(),
});

export const customerSegments = pgTable("customer_segments", {
  id: id(),
  name: text("name").notNull(),
  description: text("description"),
  /** Declarative filter definition used by the segmentation engine. */
  definition: jsonb("definition").$type<Record<string, unknown>>().notNull().default({}),
  isSystem: boolean("is_system").notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const users = pgTable(
  "users",
  {
    id: id(),
    email: text("email").notNull(),
    passwordHash: text("password_hash").notNull(),
    name: text("name").notNull(),
    phone: text("phone"),
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id),
    emailVerifiedAt: ts("email_verified_at"),
    isSuspended: boolean("is_suspended").notNull().default(false),
    /** UI theme preference: "light" | "dark" | "system". Mirrored to a cookie for instant, flash-free rendering. */
    themePreference: text("theme_preference").notNull().default("dark"),
    /** Independent regional preferences. Null means "use the detected/default value". */
    locale: text("locale"),
    country: text("country"),
    currency: text("currency"),
    lastLoginAt: ts("last_login_at"),
    deletedAt: ts("deleted_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("users_email_uq").on(sql`lower(${t.email})`), index("users_role_idx").on(t.roleId)],
);

export const googleAccounts = pgTable(
  "google_accounts",
  {
    id: id(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    subject: text("subject").notNull(),
    email: text("email").notNull(),
    pictureUrl: text("picture_url"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("google_accounts_subject_uq").on(t.subject), uniqueIndex("google_accounts_user_uq").on(t.userId), index("google_accounts_email_idx").on(t.email)],
);

export const userSessions = pgTable(
  "user_sessions",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: ts("expires_at").notNull(),
    ip: text("ip"),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
  },
  (t) => [index("user_sessions_user_idx").on(t.userId), index("user_sessions_expires_idx").on(t.expiresAt)],
);

export const authTokens = pgTable(
  "auth_tokens",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type", { enum: ["VERIFY_EMAIL", "RESET_PASSWORD"] }).notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: ts("expires_at").notNull(),
    usedAt: ts("used_at"),
    createdAt: createdAt(),
  },
  (t) => [index("auth_tokens_user_idx").on(t.userId)],
);

export const customerProfiles = pgTable("customer_profiles", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  wholesaleStatus: wholesaleStatus("wholesale_status").notNull().default("NONE"),
  groupId: uuid("group_id").references(() => customerGroups.id, { onDelete: "set null" }),
  businessName: text("business_name"),
  preferences: jsonb("preferences").$type<CustomerPreferences>().notNull().default({}),
  marketingOptIn: boolean("marketing_opt_in").notNull().default(false),
  whatsappOptIn: boolean("whatsapp_opt_in").notNull().default(false),
  /** Optional, used only for customer-consented birthday automation. */
  dateOfBirth: timestamp("date_of_birth", { withTimezone: true }),
  /** Maximum outstanding balance allowed on credit sales; null disables credit for the account. */
  creditLimit: integer("credit_limit"),
  notes: text("notes"),
  updatedAt: updatedAt(),
});

export type CustomerPreferences = {
  preferredBrands?: string[];
  primaryDevice?: string;
  orderUpdatesByEmail?: boolean;
};

export const addresses = pgTable(
  "addresses",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    label: text("label"),
    fullName: text("full_name").notNull(),
    phone: text("phone").notNull(),
    line1: text("line1").notNull(),
    line2: text("line2"),
    city: text("city").notNull(),
    state: text("state").notNull(),
    country: text("country").notNull().default("NG"),
    isDefault: boolean("is_default").notNull().default(false),
    deletedAt: ts("deleted_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("addresses_user_idx").on(t.userId)],
);

/* ───────────────────────────── Catalogue ───────────────────────────── */

export const categories = pgTable(
  "categories",
  {
    id: id(),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    description: text("description"),
    /** Search keywords used by catalogue search and the AI assistant, e.g. ["screen","display","lcd"]. */
    keywords: text("keywords").array().notNull().default(sql`'{}'::text[]`),
    parentId: uuid("parent_id"),
    imageUrl: text("image_url"),
    /** Configurable 2–5 letter code used in auto-generated SKUs, e.g. "SCR" for Screens. Null = derive from the name. */
    skuPrefix: text("sku_prefix"),
    /** Default low-stock alert threshold for new variants in this category. Null = the global default (5). */
    lowStockThreshold: integer("low_stock_threshold"),
    sortOrder: integer("sort_order").notNull().default(0),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [index("categories_parent_idx").on(t.parentId)],
);

/** Staff-named bookmarks of products-table filter combinations (shared across devices). */
export const savedViews = pgTable(
  "saved_views",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** Query string (without the leading "?") that reproduces the view. */
    params: text("params").notNull().default(""),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("saved_views_user_idx").on(t.userId),
    uniqueIndex("saved_views_user_name_uq").on(t.userId, sql`lower(${t.name})`),
  ],
);

export const brands = pgTable("brands", {
  id: id(),
  name: text("name").notNull().unique(),
  slug: text("slug").notNull().unique(),
  description: text("description"),
  logoUrl: text("logo_url"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: createdAt(),
});

/**
 * Many-to-many assignment of brands to the categories they sell in
 * (e.g. Samsung/Apple under Phones, Anker/Oraimo under Accessories).
 * When a category has at least one assignment, products in that category
 * must use one of the assigned brands; categories with no assignments
 * accept any brand so existing catalogues keep working.
 */
export const categoryBrands = pgTable(
  "category_brands",
  {
    categoryId: uuid("category_id")
      .notNull()
      .references(() => categories.id, { onDelete: "cascade" }),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.categoryId, t.brandId] }), index("category_brands_brand_idx").on(t.brandId)],
);

/**
 * Sub-brands are secondary classifications owned by one main brand (e.g. iPhone → DD / GX for
 * replacement parts). The same sub-brand name may exist under different parents, never twice
 * under one parent — enforced by the (brand_id, name_key) unique index where name_key is the
 * lowercased, whitespace-collapsed form computed by the application.
 */
export const subBrands = pgTable(
  "sub_brands",
  {
    id: id(),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    /** Normalized duplicate key: lowercase, trimmed, internal whitespace collapsed. */
    nameKey: text("name_key").notNull(),
    slug: text("slug").notNull(),
    description: text("description"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("sub_brands_brand_name_key_uq").on(t.brandId, t.nameKey),
    uniqueIndex("sub_brands_brand_slug_uq").on(t.brandId, t.slug),
    index("sub_brands_brand_idx").on(t.brandId),
    index("sub_brands_name_idx").on(t.name),
  ],
);

/**
 * Monotonic per-prefix counters backing automatic SKU generation
 * (AUR-{PREFIX}-{000001}). The counter only ever moves forward, so a
 * generated SKU is never reused — even after the product is deleted.
 * Allocation happens inside the caller's transaction via an atomic
 * INSERT … ON CONFLICT DO UPDATE, which serialises concurrent creators.
 */
export const skuSequences = pgTable("sku_sequences", {
  prefix: text("prefix").primaryKey(),
  lastValue: integer("last_value").notNull().default(0),
  updatedAt: updatedAt(),
});

export const deviceModels = pgTable(
  "device_models",
  {
    id: id(),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id),
    /** Canonical model name without the brand, e.g. "Galaxy A15 4G". */
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    /** Manufacturer model numbers, e.g. ["SM-A155F"]. */
    modelNumbers: text("model_numbers").array().notNull().default(sql`'{}'::text[]`),
    /** Other names customers use, e.g. ["A15 4G", "A15"]. Shared aliases signal ambiguity. */
    aliases: text("aliases").array().notNull().default(sql`'{}'::text[]`),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [index("device_models_brand_idx").on(t.brandId), uniqueIndex("device_models_brand_name_uq").on(t.brandId, t.name)],
);

export const products = pgTable(
  "products",
  {
    id: id(),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    description: text("description").notNull().default(""),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => categories.id),
    brandId: uuid("brand_id").references(() => brands.id, { onDelete: "set null" }),
    /** Optional secondary classification owned by the main brand (e.g. iPhone → DD / GX). */
    subBrandId: uuid("sub_brand_id").references(() => subBrands.id, { onDelete: "set null" }),
    specs: jsonb("specs").$type<Record<string, string>>().notNull().default({}),
    qualityGrade: text("quality_grade"),
    warrantyMonths: integer("warranty_months").notNull().default(0),
    warrantyInfo: text("warranty_info"),
    status: productStatus("status").notNull().default("DRAFT"),
    isFeatured: boolean("is_featured").notNull().default(false),
    /** Universal products (e.g. cables, tools) fit every device and have no compatibility rows. */
    isUniversal: boolean("is_universal").notNull().default(false),
    /** Demo seed data marker — demo rows can be purged before going live. */
    isDemo: boolean("is_demo").notNull().default(false),
    soldCount: integer("sold_count").notNull().default(0),
    ratingAvg: integer("rating_avg_x100").notNull().default(0),
    ratingCount: integer("rating_count").notNull().default(0),
    deletedAt: ts("deleted_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("products_category_idx").on(t.categoryId),
    index("products_brand_idx").on(t.brandId),
    index("products_sub_brand_idx").on(t.subBrandId),
    index("products_status_idx").on(t.status, t.deletedAt),
    index("products_featured_idx").on(t.isFeatured),
    index("products_sold_idx").on(t.soldCount),
  ],
);

export const productImages = pgTable(
  "product_images",
  {
    id: id(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    alt: text("alt"),
    publicId: text("public_id"),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [index("product_images_product_idx").on(t.productId, t.sortOrder)],
);

export const productVariants = pgTable(
  "product_variants",
  {
    id: id(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    sku: text("sku").notNull().unique(),
    barcode: text("barcode"),
    name: text("name").notNull().default("Standard"),
    attributes: jsonb("attributes").$type<Record<string, string>>().notNull().default({}),
    retailPrice: integer("retail_price").notNull(),
    compareAtPrice: integer("compare_at_price"),
    wholesalePrice: integer("wholesale_price"),
    costPrice: integer("cost_price"),
    minWholesaleQty: integer("min_wholesale_qty").notNull().default(1),
    isDefault: boolean("is_default").notNull().default(false),
    isActive: boolean("is_active").notNull().default(true),
    deletedAt: ts("deleted_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("product_variants_product_idx").on(t.productId),
    uniqueIndex("product_variants_barcode_lower_uq").on(sql`lower(${t.barcode})`).where(sql`${t.barcode} is not null and ${t.barcode} <> ''`),
    check("variant_prices_positive", sql`${t.retailPrice} > 0 and (${t.wholesalePrice} is null or ${t.wholesalePrice} > 0)`),
    check("variant_min_wholesale_qty", sql`${t.minWholesaleQty} >= 1`),
  ],
);

export const productCompatibility = pgTable(
  "product_compatibility",
  {
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    deviceModelId: uuid("device_model_id")
      .notNull()
      .references(() => deviceModels.id, { onDelete: "cascade" }),
    note: text("note"),
    confidence: compatibilityConfidence("confidence").notNull().default("UNCONFIRMED"),
    source: text("source"),
    verifiedBy: uuid("verified_by").references(() => users.id, { onDelete: "set null" }),
    verifiedAt: ts("verified_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.productId, t.deviceModelId] }), index("product_compat_device_idx").on(t.deviceModelId), index("product_compat_confidence_idx").on(t.confidence)],
);

export const priceHistory = pgTable(
  "price_history",
  {
    id: id(),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => productVariants.id, { onDelete: "cascade" }),
    retailPrice: integer("retail_price").notNull(),
    wholesalePrice: integer("wholesale_price"),
    changedBy: uuid("changed_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("price_history_variant_idx").on(t.variantId, t.createdAt)],
);

/* ───────────────────────────── Inventory ───────────────────────────── */

export const inventory = pgTable(
  "inventory",
  {
    variantId: uuid("variant_id")
      .primaryKey()
      .references(() => productVariants.id, { onDelete: "cascade" }),
    onHand: integer("on_hand").notNull().default(0),
    reserved: integer("reserved").notNull().default(0),
    lowStockThreshold: integer("low_stock_threshold").notNull().default(5),
    /** Suggested purchase quantity when stock reaches the reorder threshold. */
    reorderQuantity: integer("reorder_quantity").notNull().default(20),
    /** Available stock above this level raises an overstock alert. Null disables the check. */
    overstockThreshold: integer("overstock_threshold"),
    lowStockNotifiedAt: ts("low_stock_notified_at"),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("inventory_non_negative", sql`${t.onHand} >= 0 and ${t.reserved} >= 0`),
    check("inventory_reserved_lte_on_hand", sql`${t.reserved} <= ${t.onHand}`),
  ],
);

export const inventoryMovements = pgTable(
  "inventory_movements",
  {
    id: id(),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => productVariants.id, { onDelete: "restrict" }),
    type: movementType("type").notNull(),
    /** Signed change to the network sellable ledger. Transfers net to zero here. */
    quantity: integer("quantity").notNull(),
    /** Signed physical change at the warehouse/branch; branch stock is derived from this column. */
    physicalQuantity: integer("physical_quantity").notNull().default(0),
    /** Product/variant snapshots make the movement readable after catalogue edits or archival. */
    productId: uuid("product_id").references(() => products.id, { onDelete: "restrict" }),
    sku: text("sku"),
    productName: text("product_name"),
    variantName: text("variant_name"),
    orderId: uuid("order_id"),
    note: text("note"),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "restrict" }),
    warehouseId: uuid("warehouse_id"),
    locationId: uuid("location_id"),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "restrict" }),
    transferId: uuid("transfer_id"),
    counterpartMovementId: uuid("counterpart_movement_id"),
    referenceType: text("reference_type"),
    referenceId: text("reference_id"),
    /** One shared reference joins the financial and physical events without merging their units. */
    transactionRef: text("transaction_ref"),
    idempotencyKey: text("idempotency_key"),
    unitCost: integer("unit_cost"),
    beforeQuantity: integer("before_quantity"),
    afterQuantity: integer("after_quantity"),
    createdAt: createdAt(),
  },
  (t) => [
    index("inventory_movements_variant_idx").on(t.variantId, t.createdAt),
    index("inventory_movements_order_idx").on(t.orderId),
    index("inventory_movements_warehouse_idx").on(t.warehouseId),
    index("inventory_movements_location_idx").on(t.locationId),
    index("inventory_movements_branch_idx").on(t.branchId, t.createdAt),
    index("inventory_movements_transfer_idx").on(t.transferId),
    index("inventory_movements_transaction_idx").on(t.transactionRef),
    index("inventory_movements_reference_idx").on(t.referenceType, t.referenceId),
    uniqueIndex("inventory_movements_idempotency_uq").on(t.idempotencyKey),
  ],
);

/** Bin-level stock. warehouse_stock remains the warehouse-level compatibility/aggregate view. */
export const locationStock = pgTable(
  "location_stock",
  {
    locationId: uuid("location_id").notNull().references(() => warehouseLocations.id, { onDelete: "cascade" }),
    variantId: uuid("variant_id").notNull().references(() => productVariants.id, { onDelete: "cascade" }),
    warehouseId: uuid("warehouse_id").notNull().references(() => warehouses.id, { onDelete: "cascade" }),
    batchId: uuid("batch_id"),
    onHand: integer("on_hand").notNull().default(0),
    reserved: integer("reserved").notNull().default(0),
    damaged: integer("damaged").notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.locationId, t.variantId] }), index("location_stock_variant_idx").on(t.variantId), index("location_stock_wh_idx").on(t.warehouseId)],
);

export const warehouses = pgTable("warehouses", {
  id: id(),
  /** Optional retail branch this warehouse belongs to; null for central/distribution sites. */
  branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
  managerId: uuid("manager_id").references(() => users.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  code: text("code").notNull().unique(),
  address: text("address"),
  city: text("city"),
  state: text("state"),
  country: text("country").notNull().default("NG"),
  isActive: boolean("is_active").notNull().default(true),
  isDefault: boolean("is_default").notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const warehouseLocations = pgTable(
  "warehouse_locations",
  {
    id: id(),
    warehouseId: uuid("warehouse_id").notNull().references(() => warehouses.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    code: text("code").notNull(),
    description: text("description"),
    zoneId: uuid("zone_id"),
    aisle: text("aisle"),
    rack: text("rack"),
    shelf: text("shelf"),
    bin: text("bin"),
    barcode: text("barcode"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("warehouse_locations_wh_code_uq").on(t.warehouseId, t.code), uniqueIndex("warehouse_locations_barcode_uq").on(t.barcode), index("warehouse_locations_wh_idx").on(t.warehouseId)],
);

export const warehouseStock = pgTable(
  "warehouse_stock",
  {
    warehouseId: uuid("warehouse_id").notNull().references(() => warehouses.id, { onDelete: "cascade" }),
    variantId: uuid("variant_id").notNull().references(() => productVariants.id, { onDelete: "cascade" }),
    locationId: uuid("location_id").references(() => warehouseLocations.id, { onDelete: "set null" }),
    onHand: integer("on_hand").notNull().default(0),
    reserved: integer("reserved").notNull().default(0),
    damaged: integer("damaged").notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.warehouseId, t.variantId] }),
    index("warehouse_stock_variant_idx").on(t.variantId),
    check("warehouse_stock_non_negative", sql`${t.onHand} >= 0 and ${t.reserved} >= 0 and ${t.damaged} >= 0`),
    check("warehouse_stock_reserved_lte", sql`${t.reserved} <= ${t.onHand}`),
  ],
);

export const stockTransfers = pgTable(
  "stock_transfers",
  {
    id: id(),
    /** Human reference, e.g. TRF-2601-8F3K2A. Unique so a double submit cannot duplicate a transfer. */
    reference: text("reference").notNull().unique(),
    fromWarehouseId: uuid("from_warehouse_id").notNull().references(() => warehouses.id),
    toWarehouseId: uuid("to_warehouse_id").notNull().references(() => warehouses.id),
    status: transferStatus("status").notNull().default("DRAFT"),
    note: text("note"),
    requestedBy: uuid("requested_by").references(() => users.id, { onDelete: "set null" }),
    approvedBy: uuid("approved_by").references(() => users.id, { onDelete: "set null" }),
    approvedAt: ts("approved_at"),
    rejectedReason: text("rejected_reason"),
    dispatchedAt: ts("dispatched_at"),
    dispatchedBy: uuid("dispatched_by").references(() => users.id, { onDelete: "set null" }),
    receivedAt: ts("received_at"),
    receivedBy: uuid("received_by").references(() => users.id, { onDelete: "set null" }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    completedAt: ts("completed_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("stock_transfers_from_idx").on(t.fromWarehouseId),
    index("stock_transfers_to_idx").on(t.toWarehouseId),
    index("stock_transfers_status_idx").on(t.status, t.createdAt),
  ],
);

export const stockTransferItems = pgTable(
  "stock_transfer_items",
  {
    id: id(),
    transferId: uuid("transfer_id").notNull().references(() => stockTransfers.id, { onDelete: "cascade" }),
    variantId: uuid("variant_id").notNull().references(() => productVariants.id),
    quantity: integer("quantity").notNull(),
    receivedQuantity: integer("received_quantity").notNull().default(0),
    /** Units that arrived damaged and are recorded as damaged stock, not available stock. */
    damagedQuantity: integer("damaged_quantity").notNull().default(0),
    note: text("note"),
  },
  (t) => [
    index("stock_transfer_items_transfer_idx").on(t.transferId),
    check("stock_transfer_qty_pos", sql`${t.quantity} > 0 and ${t.receivedQuantity} >= 0 and ${t.damagedQuantity} >= 0`),
    check("stock_transfer_received_lte", sql`${t.receivedQuantity} + ${t.damagedQuantity} <= ${t.quantity}`),
  ],
);

/* ─────────────────────── Suppliers & purchasing ─────────────────────── */

export const suppliers = pgTable("suppliers", {
  id: id(),
  name: text("name").notNull(),
  businessName: text("business_name"),
  /** Tax identification number (e.g. Nigerian TIN) where applicable. */
  taxId: text("tax_id"),
  bankName: text("bank_name"),
  bankAccountName: text("bank_account_name"),
  /** AES-256-GCM ciphertext; bank details are never returned in list responses or logs. */
  bankAccountNumber: text("bank_account_number"),
  paymentTermsDays: integer("payment_terms_days"),
  creditLimit: integer("credit_limit"),
  contactName: text("contact_name"),
  email: text("email"),
  phone: text("phone"),
  address: text("address"),
  city: text("city"),
  state: text("state"),
  country: text("country").notNull().default("NG"),
  leadTimeDays: integer("lead_time_days"),
  paymentTerms: text("payment_terms"),
  notes: text("notes"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const supplierProducts = pgTable(
  "supplier_products",
  {
    id: id(),
    supplierId: uuid("supplier_id").notNull().references(() => suppliers.id, { onDelete: "cascade" }),
    variantId: uuid("variant_id").notNull().references(() => productVariants.id, { onDelete: "cascade" }),
    supplierSku: text("supplier_sku"),
    unitCost: integer("unit_cost").notNull().default(0),
    currency: text("currency").notNull().default("NGN"),
    leadTimeDays: integer("lead_time_days"),
    isPreferred: boolean("is_preferred").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("supplier_products_uq").on(t.supplierId, t.variantId), index("supplier_products_variant_idx").on(t.variantId)],
);

export const purchaseOrders = pgTable(
  "purchase_orders",
  {
    id: id(),
    number: text("number").notNull().unique(),
    supplierId: uuid("supplier_id").notNull().references(() => suppliers.id),
    warehouseId: uuid("warehouse_id").references(() => warehouses.id, { onDelete: "set null" }),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
    status: purchaseOrderStatus("status").notNull().default("DRAFT"),
    currency: text("currency").notNull().default("NGN"),
    subtotal: integer("subtotal").notNull().default(0),
    discountTotal: integer("discount_total").notNull().default(0),
    shippingCost: integer("shipping_cost").notNull().default(0),
    taxTotal: integer("tax_total").notNull().default(0),
    total: integer("total").notNull().default(0),
    expectedAt: ts("expected_at"),
    receivedAt: ts("received_at"),
    approvedBy: uuid("approved_by").references(() => users.id, { onDelete: "set null" }),
    approvedAt: ts("approved_at"),
    rejectedReason: text("rejected_reason"),
    notes: text("notes"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("purchase_orders_supplier_idx").on(t.supplierId),
    index("purchase_orders_status_idx").on(t.status, t.createdAt),
    check("purchase_orders_non_negative", sql`${t.subtotal} >= 0 and ${t.discountTotal} >= 0 and ${t.total} >= 0`),
  ],
);

export const purchaseOrderItems = pgTable(
  "purchase_order_items",
  {
    id: id(),
    purchaseOrderId: uuid("purchase_order_id").notNull().references(() => purchaseOrders.id, { onDelete: "cascade" }),
    variantId: uuid("variant_id").notNull().references(() => productVariants.id),
    quantityOrdered: integer("quantity_ordered").notNull(),
    quantityReceived: integer("quantity_received").notNull().default(0),
    quantityDamaged: integer("quantity_damaged").notNull().default(0),
    unitCost: integer("unit_cost").notNull().default(0),
    lineTotal: integer("line_total").notNull().default(0),
  },
  (t) => [
    index("purchase_order_items_po_idx").on(t.purchaseOrderId),
    check("po_items_qty", sql`${t.quantityOrdered} > 0 and ${t.quantityReceived} >= 0 and ${t.quantityDamaged} >= 0`),
    check("po_items_received_lte_ordered", sql`${t.quantityReceived} + ${t.quantityDamaged} <= ${t.quantityOrdered}`),
  ],
);

/* ─────────────────────── Carts & wishlists ─────────────────────── */

export const carts = pgTable(
  "carts",
  {
    id: id(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    /** Hash of the guest cart cookie token. */
    tokenHash: text("token_hash").unique(),
    /** Optional recovery contact captured from the guest; never used to merge an identity without verification. */
    guestEmail: text("guest_email"),
    guestPhone: text("guest_phone"),
    /** Explicit guest recovery-channel consent captured on the cart. */
    recoveryEmailOptIn: boolean("recovery_email_opt_in").notNull().default(false),
    recoveryWhatsappOptIn: boolean("recovery_whatsapp_opt_in").notNull().default(false),
    status: text("status", { enum: ["ACTIVE", "CONVERTED"] }).notNull().default("ACTIVE"),
    couponCode: text("coupon_code"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("carts_active_user_uq").on(t.userId).where(sql`${t.status} = 'ACTIVE'`)],
);

export const cartItems = pgTable(
  "cart_items",
  {
    id: id(),
    cartId: uuid("cart_id")
      .notNull()
      .references(() => carts.id, { onDelete: "cascade" }),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => productVariants.id, { onDelete: "cascade" }),
    quantity: integer("quantity").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("cart_items_cart_variant_uq").on(t.cartId, t.variantId), check("cart_item_qty", sql`${t.quantity} > 0`)],
);

export const wishlists = pgTable("wishlists", {
  id: id(),
  userId: uuid("user_id")
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: "cascade" }),
  createdAt: createdAt(),
});

export const wishlistItems = pgTable(
  "wishlist_items",
  {
    wishlistId: uuid("wishlist_id")
      .notNull()
      .references(() => wishlists.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.wishlistId, t.productId] })],
);

/* ─────────────────── Coupons, shipping, orders ─────────────────── */

export const coupons = pgTable("coupons", {
  id: id(),
  code: text("code").notNull().unique(),
  description: text("description"),
  type: couponType("type").notNull(),
  /** PERCENT: whole percent (1-100). FIXED: minor units. FREE_SHIPPING: ignored. */
  value: integer("value").notNull().default(0),
  minSubtotal: integer("min_subtotal").notNull().default(0),
  maxDiscount: integer("max_discount"),
  usageLimit: integer("usage_limit"),
  perCustomerLimit: integer("per_customer_limit"),
  usedCount: integer("used_count").notNull().default(0),
  startsAt: ts("starts_at"),
  endsAt: ts("ends_at"),
  appliesToWholesale: boolean("applies_to_wholesale").notNull().default(false),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: createdAt(),
});

export const shippingZones = pgTable("shipping_zones", {
  id: id(),
  name: text("name").notNull().unique(),
  /**
   * Destination countries served by this zone (ISO 3166-1 alpha-2). Defaults to Nigeria so
   * existing installations keep their domestic delivery rules when international selling is
   * enabled. A country of "*" is an explicit worldwide fallback.
   */
  countries: text("countries").array().notNull().default(sql`'{NG}'::text[]`),
  /** States/regions covered. A zone with ["*"] is the fallback for all other regions in its countries. */
  states: text("states").array().notNull().default(sql`'{}'::text[]`),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: createdAt(),
});

export const shippingMethods = pgTable(
  "shipping_methods",
  {
    id: id(),
    zoneId: uuid("zone_id")
      .notNull()
      .references(() => shippingZones.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    provider: text("provider").notNull().default("manual"),
    baseFee: integer("base_fee").notNull(),
    perItemFee: integer("per_item_fee").notNull().default(0),
    freeAbove: integer("free_above"),
    etaMinDays: integer("eta_min_days").notNull(),
    etaMaxDays: integer("eta_max_days").notNull(),
    /** HOME_DELIVERY, PICKUP or BRANCH_DISPATCH. Non-delivery methods never claim courier routing. */
    fulfilmentType: text("fulfilment_type", { enum: ["HOME_DELIVERY", "PICKUP", "BRANCH_DISPATCH"] }).notNull().default("HOME_DELIVERY"),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
    pickupInstructions: text("pickup_instructions"),
    /** Optional order-subtotal eligibility bounds in the store currency's minor units. */
    minSubtotal: integer("min_subtotal"),
    maxSubtotal: integer("max_subtotal"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [index("shipping_methods_zone_idx").on(t.zoneId)],
);

export type AddressSnapshot = {
  fullName: string;
  phone: string;
  line1: string;
  line2?: string | null;
  city: string;
  state: string;
  country: string;
  postalCode?: string | null;
};

export type ShippingMethodSnapshot = {
  id: string;
  name: string;
  zone: string;
  provider: string;
  etaMinDays: number;
  etaMaxDays: number;
  fulfilmentType?: "HOME_DELIVERY" | "PICKUP" | "BRANCH_DISPATCH";
  branchId?: string | null;
  pickupInstructions?: string | null;
};

export const orders = pgTable(
  "orders",
  {
    id: id(),
    number: text("number").notNull().unique(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    cashierId: uuid("cashier_id").references(() => users.id, { onDelete: "set null" }),
    /** Retail branch the sale belongs to. Null for online orders fulfilled centrally. */
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
    /** Hash of the secret that lets a guest view this order from their confirmation link. */
    accessTokenHash: text("access_token_hash").notNull(),
    email: text("email").notNull(),
    phone: text("phone").notNull(),
    customerName: text("customer_name").notNull(),
    status: orderStatus("status").notNull().default("PENDING"),
    /** Derived from captured payments minus processed refunds — never written by hand. */
    paymentState: paymentState("payment_state").notNull().default("UNPAID"),
    pricingTier: text("pricing_tier", { enum: ["RETAIL", "WHOLESALE"] }).notNull().default("RETAIL"),
    /** Charged/display currency selected at checkout. Amounts on the order are in this currency. */
    currency: text("currency").notNull().default("NGN"),
    /** Reporting/base-currency snapshot captured once; historical orders never revalue. */
    baseCurrency: text("base_currency").notNull().default("NGN"),
    exchangeRatePpm: bigint("exchange_rate_ppm", { mode: "number" }).notNull().default(1_000_000),
    exchangeRateAt: ts("exchange_rate_at"),
    baseSubtotal: integer("base_subtotal"),
    baseDiscountTotal: integer("base_discount_total"),
    baseShippingTotal: integer("base_shipping_total"),
    baseTaxTotal: integer("base_tax_total"),
    baseTotal: integer("base_total"),
    locale: text("locale").notNull().default("en-NG"),
    countryCode: text("country_code").notNull().default("NG"),
    subtotal: integer("subtotal").notNull(),
    discountTotal: integer("discount_total").notNull().default(0),
    shippingTotal: integer("shipping_total").notNull().default(0),
    taxTotal: integer("tax_total").notNull().default(0),
    total: integer("total").notNull(),
    couponCode: text("coupon_code"),
    shippingAddress: jsonb("shipping_address").$type<AddressSnapshot>().notNull(),
    shippingMethodId: uuid("shipping_method_id").references(() => shippingMethods.id, { onDelete: "set null" }),
    shippingMethod: jsonb("shipping_method").$type<ShippingMethodSnapshot>().notNull(),
    notes: text("notes"),
    /** Online, AI-assisted, or physical point-of-sale origin. All channels share this order record. */
    source: text("source", { enum: ["WEB", "AI", "POS", "WHATSAPP"] }).notNull().default("WEB"),
    /** Stable client-generated key prevents a repeated POS checkout from creating another sale. */
    posIdempotencyKey: text("pos_idempotency_key"),
    conversationId: uuid("conversation_id").references((): AnyPgColumn => aiConversations.id, { onDelete: "set null" }),
    inventoryState: inventoryState("inventory_state").notNull().default("RESERVED"),
    reservationExpiresAt: ts("reservation_expires_at"),
    paidAt: ts("paid_at"),
    cancelledAt: ts("cancelled_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("orders_user_idx").on(t.userId, t.createdAt),
    index("orders_status_idx").on(t.status, t.createdAt),
    index("orders_payment_state_idx").on(t.paymentState, t.createdAt),
    index("orders_email_idx").on(sql`lower(${t.email})`),
    index("orders_created_idx").on(t.createdAt),
    index("orders_conversation_idx").on(t.conversationId),
    index("orders_source_idx").on(t.source, t.createdAt),
    uniqueIndex("orders_pos_idempotency_key_uq").on(t.posIdempotencyKey),
    check("orders_total_non_negative", sql`${t.total} >= 0`),
  ],
);

/** Order items snapshot product data at purchase time so history survives catalogue changes. */
export const orderItems = pgTable(
  "order_items",
  {
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    variantId: uuid("variant_id").references(() => productVariants.id, { onDelete: "set null" }),
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    productName: text("product_name").notNull(),
    productSlug: text("product_slug"),
    variantName: text("variant_name").notNull(),
    sku: text("sku").notNull(),
    imageUrl: text("image_url"),
    qualityGrade: text("quality_grade"),
    warrantyMonths: integer("warranty_months").notNull().default(0),
    unitPrice: integer("unit_price").notNull(),
    /** Base-currency equivalent at the order's captured FX rate; immutable after placement. */
    baseUnitPrice: integer("base_unit_price"),
    /** Base-currency unit cost captured at sale, so later cost edits never rewrite profit history. */
    baseUnitCost: integer("base_unit_cost"),
    /** Retail list price at purchase time, kept for reporting on wholesale savings. */
    listPrice: integer("list_price").notNull(),
    quantity: integer("quantity").notNull(),
    lineTotal: integer("line_total").notNull(),
    /** CATALOGUE items come from checkout/POS; QUOTATION items are added from an approved quotation. */
    source: text("source", { enum: ["CATALOGUE", "QUOTATION"] }).notNull().default("CATALOGUE"),
    /** Links a quotation-derived item back to its quotation line; unique so a quotation can only be added once. */
    quotationItemId: uuid("quotation_item_id").references((): AnyPgColumn => quotationItems.id, { onDelete: "set null" }),
  },
  (t) => [
    index("order_items_order_idx").on(t.orderId),
    index("order_items_variant_idx").on(t.variantId),
    uniqueIndex("order_items_quotation_item_uq").on(t.quotationItemId),
    index("order_items_source_idx").on(t.orderId, t.source),
  ],
);

export const orderStatusHistory = pgTable(
  "order_status_history",
  {
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    fromStatus: orderStatus("from_status"),
    toStatus: orderStatus("to_status").notNull(),
    note: text("note"),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("order_status_history_order_idx").on(t.orderId, t.createdAt)],
);

export const couponRedemptions = pgTable(
  "coupon_redemptions",
  {
    id: id(),
    couponId: uuid("coupon_id")
      .notNull()
      .references(() => coupons.id, { onDelete: "cascade" }),
    orderId: uuid("order_id")
      .notNull()
      .unique()
      .references(() => orders.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    email: text("email").notNull(),
    amount: integer("amount").notNull(),
    /** Set when the order is cancelled unpaid so the redemption no longer counts. */
    voidedAt: ts("voided_at"),
    createdAt: createdAt(),
  },
  (t) => [index("coupon_redemptions_coupon_idx").on(t.couponId)],
);

export const payments = pgTable(
  "payments",
  {
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    /** Null for offline tender such as cash; gateway-originated payments always name their provider. */
    provider: paymentProvider("provider"),
    paymentMethod: text("payment_method", { enum: ["GATEWAY", "CASH", "BANK_TRANSFER", "CARD_TERMINAL"] }).notNull().default("GATEWAY"),
    reference: text("reference").notNull().unique(),
    amount: integer("amount").notNull(),
    currency: text("currency").notNull().default("NGN"),
    /** Settlement snapshot in the merchant base currency; original amount/currency stay unchanged. */
    baseCurrency: text("base_currency").notNull().default("NGN"),
    baseAmount: integer("base_amount"),
    exchangeRatePpm: bigint("exchange_rate_ppm", { mode: "number" }),
    exchangeRateAt: ts("exchange_rate_at"),
    /** Difference between base-equivalent at checkout and verified settlement (integer minor units). */
    fxGainLoss: integer("fx_gain_loss").notNull().default(0),
    status: paymentStatus("status").notNull().default("PENDING"),
    authorizationUrl: text("authorization_url"),
    providerTransactionId: text("provider_transaction_id"),
    channel: text("channel"),
    failureReason: text("failure_reason"),
    expiresAt: ts("expires_at").notNull(),
    paidAt: ts("paid_at"),
    verifiedAt: ts("verified_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("payments_order_idx").on(t.orderId),
    index("payments_status_idx").on(t.status, t.expiresAt),
    check("payments_provider_method_consistent", sql`(${t.paymentMethod} = 'GATEWAY' and ${t.provider} is not null) or (${t.paymentMethod} <> 'GATEWAY' and ${t.provider} is null)`),
  ],
);

export const paymentEvents = pgTable(
  "payment_events",
  {
    id: id(),
    provider: paymentProvider("provider").notNull(),
    /** Deterministic key per provider event; the unique index makes webhook handling idempotent. */
    eventKey: text("event_key").notNull(),
    eventType: text("event_type").notNull(),
    reference: text("reference"),
    payload: jsonb("payload").notNull(),
    outcome: text("outcome"),
    processedAt: ts("processed_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("payment_events_provider_key_uq").on(t.provider, t.eventKey), index("payment_events_reference_idx").on(t.reference)],
);

export const refunds = pgTable(
  "refunds",
  {
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    paymentId: uuid("payment_id").references(() => payments.id, { onDelete: "set null" }),
    amount: integer("amount").notNull(),
    reason: text("reason").notNull(),
    status: refundStatus("status").notNull().default("REQUESTED"),
    providerReference: text("provider_reference"),
    adminNote: text("admin_note"),
    /** Financial settlement and physical return are independent workflows. */
    financialStatus: text("financial_status", { enum: ["PENDING", "PROCESSED", "REVERSED"] }).notNull().default("PENDING"),
    physicalStatus: text("physical_status", { enum: ["NOT_REQUIRED", "AWAITING_RETURN", "RECEIVED", "RESTOCKED", "DAMAGED"] }).notNull().default("NOT_REQUIRED"),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
    returnId: uuid("return_id"),
    restockedAt: ts("restocked_at"),
    restockedBy: uuid("restocked_by").references(() => users.id, { onDelete: "set null" }),
    requestedBy: uuid("requested_by").references(() => users.id, { onDelete: "set null" }),
    processedBy: uuid("processed_by").references(() => users.id, { onDelete: "set null" }),
    processedAt: ts("processed_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("refunds_order_idx").on(t.orderId), index("refunds_status_idx").on(t.status)],
);

export const shipments = pgTable(
  "shipments",
  {
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    carrier: text("carrier"),
    provider: text("provider"),
    trackingNumber: text("tracking_number"),
    trackingUrl: text("tracking_url"),
    status: shipmentStatus("status").notNull().default("PENDING"),
    estimatedDeliveryAt: ts("estimated_delivery_at"),
    shippedAt: ts("shipped_at"),
    deliveredAt: ts("delivered_at"),
    notes: text("notes"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("shipments_order_idx").on(t.orderId), index("shipments_status_idx").on(t.status)],
);

export const shipmentEvents = pgTable(
  "shipment_events",
  {
    id: id(),
    shipmentId: uuid("shipment_id").notNull().references(() => shipments.id, { onDelete: "cascade" }),
    status: shipmentStatus("status").notNull(),
    location: text("location"),
    description: text("description"),
    occurredAt: ts("occurred_at").notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [index("shipment_events_shipment_idx").on(t.shipmentId, t.occurredAt)],
);

/* ─────────────────────── Marketing & CRM ─────────────────────── */

export const campaigns = pgTable(
  "campaigns",
  {
    id: id(),
    name: text("name").notNull(),
    description: text("description"),
    status: campaignStatus("status").notNull().default("DRAFT"),
    channel: campaignChannel("channel").notNull().default("EMAIL"),
    segmentId: uuid("segment_id").references(() => customerSegments.id, { onDelete: "set null" }),
    subject: text("subject"),
    body: text("body").notNull().default(""),
    templateKey: text("template_key"),
    scheduledAt: ts("scheduled_at"),
    startedAt: ts("started_at"),
    completedAt: ts("completed_at"),
    /** Aggregate metrics (updated by delivery/track handlers). */
    metrics: jsonb("metrics").$type<{ sent: number; delivered: number; failed: number; clicks: number; conversions: number }>().notNull().default({ sent: 0, delivered: 0, failed: 0, clicks: 0, conversions: 0 }),
    trigger: text("trigger", { enum: ["MANUAL", "POST_PURCHASE", "ABANDONED_CART", "REACTIVATION", "RESTOCK", "WARRANTY", "BIRTHDAY", "ANNIVERSARY", "REPEAT_PURCHASE", "WHOLESALE"] }).notNull().default("MANUAL"),
    ruleId: uuid("rule_id"),
    frequencyCapHours: integer("frequency_cap_hours").notNull().default(72),
    requireConsent: boolean("require_consent").notNull().default(true),
    unsubscribeEnabled: boolean("unsubscribe_enabled").notNull().default(true),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("campaigns_status_idx").on(t.status, t.scheduledAt)],
);

export const campaignRecipients = pgTable(
  "campaign_recipients",
  {
    id: id(),
    campaignId: uuid("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    email: text("email"),
    phone: text("phone"),
    status: text("status", { enum: ["PENDING", "SENT", "FAILED", "SKIPPED", "CLICKED", "CONVERTED"] }).notNull().default("PENDING"),
    sentAt: ts("sent_at"),
    clickedAt: ts("clicked_at"),
    convertedAt: ts("converted_at"),
    error: text("error"),
    dedupeKey: text("dedupe_key").unique(),
    createdAt: createdAt(),
  },
  (t) => [index("campaign_recipients_campaign_idx").on(t.campaignId, t.status)],
);

export const abandonedCarts = pgTable(
  "abandoned_carts",
  {
    id: id(),
    cartId: uuid("cart_id").notNull().references(() => carts.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    email: text("email"),
    phone: text("phone"),
    status: text("status", { enum: ["PENDING", "NOTIFIED", "RECOVERED", "EXPIRED"] }).notNull().default("PENDING"),
    lastNotifiedAt: ts("last_notified_at"),
    recoveredAt: ts("recovered_at"),
    /** Legacy plaintext column retained for migration only; new links store only a SHA-256 hash. */
    recoveryToken: text("recovery_token").unique(),
    recoveryTokenHash: text("recovery_token_hash"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("abandoned_carts_status_idx").on(t.status, t.createdAt), index("abandoned_carts_cart_idx").on(t.cartId), uniqueIndex("abandoned_carts_recovery_token_hash_uq").on(t.recoveryTokenHash)],
);

/* ─────────────────────── Reviews & wholesale ─────────────────────── */

export const reviews = pgTable(
  "reviews",
  {
    id: id(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    authorName: text("author_name").notNull(),
    rating: integer("rating").notNull(),
    title: text("title"),
    body: text("body").notNull(),
    isVerifiedPurchase: boolean("is_verified_purchase").notNull().default(false),
    status: reviewStatus("status").notNull().default("PENDING"),
    isDemo: boolean("is_demo").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    index("reviews_product_idx").on(t.productId, t.status),
    uniqueIndex("reviews_product_user_uq").on(t.productId, t.userId),
    check("review_rating_range", sql`${t.rating} between 1 and 5`),
  ],
);

export const wholesaleApplications = pgTable(
  "wholesale_applications",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    businessName: text("business_name").notNull(),
    businessType: text("business_type").notNull(),
    registrationNumber: text("registration_number"),
    phone: text("phone").notNull(),
    address: text("address").notNull(),
    state: text("state").notNull(),
    expectedMonthlyVolume: text("expected_monthly_volume"),
    notes: text("notes"),
    status: wholesaleStatus("status").notNull().default("PENDING"),
    reviewedBy: uuid("reviewed_by").references(() => users.id, { onDelete: "set null" }),
    reviewNote: text("review_note"),
    reviewedAt: ts("reviewed_at"),
    createdAt: createdAt(),
  },
  (t) => [index("wholesale_applications_user_idx").on(t.userId), index("wholesale_applications_status_idx").on(t.status)],
);

/** Bulk/wholesale price rules. Narrowest scope wins ties; the lowest resulting price is used. */
export const wholesalePriceRules = pgTable(
  "wholesale_price_rules",
  {
    id: id(),
    name: text("name").notNull(),
    productId: uuid("product_id").references(() => products.id, { onDelete: "cascade" }),
    variantId: uuid("variant_id").references(() => productVariants.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id").references(() => categories.id, { onDelete: "cascade" }),
    groupId: uuid("group_id").references(() => customerGroups.id, { onDelete: "cascade" }),
    minQuantity: integer("min_quantity").notNull().default(1),
    /** FIXED: unit price in minor units. PERCENT_OFF: whole percent off the wholesale price. */
    priceType: text("price_type", { enum: ["FIXED", "PERCENT_OFF"] }).notNull(),
    value: integer("value").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [index("wholesale_rules_product_idx").on(t.productId), index("wholesale_rules_variant_idx").on(t.variantId)],
);

/* ─────────────────────── AI assistant & support ─────────────────────── */

export const aiConversations = pgTable(
  "ai_conversations",
  {
    id: id(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    /** Hash of the browser chat-session cookie; isolates guest conversations. */
    sessionHash: text("session_hash").notNull(),
    status: conversationStatus("status").notNull().default("ACTIVE"),
    title: text("title"),
    /** Server-owned workflow state (never written by the model directly). */
    state: jsonb("state").$type<Record<string, unknown>>().notNull().default({}),
    /** STOREFRONT: customer shopping assistant. BUSINESS: internal AI business analyst. */
    channel: text("channel", { enum: ["STOREFRONT", "BUSINESS"] }).notNull().default("STOREFRONT"),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
    hasUnresolved: boolean("has_unresolved").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("ai_conversations_session_idx").on(t.sessionHash), index("ai_conversations_user_idx").on(t.userId), index("ai_conversations_updated_idx").on(t.updatedAt)],
);

export const aiMessages = pgTable(
  "ai_messages",
  {
    id: id(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => aiConversations.id, { onDelete: "cascade" }),
    role: text("role", { enum: ["user", "assistant", "tool", "agent"] }).notNull(),
    content: text("content").notNull().default(""),
    /** Structured UI cards built from tool results (products, cart, order, payment link). */
    attachments: jsonb("attachments").$type<unknown[]>().notNull().default([]),
    toolCalls: jsonb("tool_calls").$type<unknown[]>(),
    toolCallId: text("tool_call_id"),
    feedback: integer("feedback"),
    unresolved: boolean("unresolved").notNull().default(false),
    provider: text("provider"),
    model: text("model"),
    promptTokens: integer("prompt_tokens").notNull().default(0),
    completionTokens: integer("completion_tokens").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("ai_messages_conversation_idx").on(t.conversationId, t.createdAt)],
);

export const aiToolExecutions = pgTable(
  "ai_tool_executions",
  {
    id: id(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => aiConversations.id, { onDelete: "cascade" }),
    toolName: text("tool_name").notNull(),
    input: jsonb("input").notNull(),
    output: jsonb("output"),
    status: text("status", { enum: ["OK", "DENIED", "INVALID", "ERROR"] }).notNull(),
    durationMs: integer("duration_ms").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("ai_tool_exec_conversation_idx").on(t.conversationId, t.createdAt)],
);

export const knowledgeDocuments = pgTable(
  "knowledge_documents",
  {
    id: id(),
    slug: text("slug").notNull().unique(),
    title: text("title").notNull(),
    type: text("type", { enum: ["FAQ", "POLICY", "BUSINESS", "WHOLESALE"] }).notNull(),
    content: text("content").notNull(),
    isPublished: boolean("is_published").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    searchVector: tsvector("search_vector").generatedAlwaysAs(
      (): SQL => sql`setweight(to_tsvector('english', ${knowledgeDocuments.title}), 'A') || setweight(to_tsvector('english', ${knowledgeDocuments.content}), 'B')`,
    ),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("knowledge_search_idx").using("gin", t.searchVector), index("knowledge_type_idx").on(t.type)],
);

export const supportTickets = pgTable(
  "support_tickets",
  {
    id: id(),
    number: text("number").notNull().unique(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    conversationId: uuid("conversation_id").references(() => aiConversations.id, { onDelete: "set null" }),
    name: text("name"),
    email: text("email"),
    phone: text("phone"),
    subject: text("subject").notNull(),
    message: text("message").notNull(),
    source: text("source", { enum: ["CONTACT_FORM", "AI_ESCALATION", "ADMIN"] }).notNull().default("CONTACT_FORM"),
    status: ticketStatus("status").notNull().default("OPEN"),
    assignedTo: uuid("assigned_to").references(() => users.id, { onDelete: "set null" }),
    internalNotes: text("internal_notes"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("support_tickets_status_idx").on(t.status, t.createdAt)],
);

/* ─────────────────── Notifications, audit, settings ─────────────────── */

export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    channel: text("channel", { enum: ["EMAIL", "WHATSAPP", "IN_APP", "PUSH"] }).notNull().default("EMAIL"),
    recipient: text("recipient").notNull(),
    template: text("template").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    status: notificationStatus("status").notNull().default("QUEUED"),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    /** Prevents the same business event from notifying twice (e.g. duplicate webhooks). */
    dedupeKey: text("dedupe_key").unique(),
    readAt: ts("read_at"),
    sentAt: ts("sent_at"),
    createdAt: createdAt(),
  },
  (t) => [index("notifications_status_idx").on(t.status, t.createdAt), index("notifications_user_idx").on(t.userId, t.createdAt)],
);

export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    channel: text("channel", { enum: ["EMAIL", "WHATSAPP", "IN_APP", "PUSH"] }).notNull(),
    template: text("template").notNull().default("*"),
    enabled: boolean("enabled").notNull().default(true),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.channel, t.template] })],
);

export const aiUsageLogs = pgTable(
  "ai_usage_logs",
  {
    id: id(),
    conversationId: uuid("conversation_id").references(() => aiConversations.id, { onDelete: "set null" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    provider: text("provider").notNull(),
    model: text("model"),
    promptTokens: integer("prompt_tokens").notNull().default(0),
    completionTokens: integer("completion_tokens").notNull().default(0),
    estimatedCostUsd: integer("estimated_cost_usd_x10000").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("ai_usage_logs_created_idx").on(t.createdAt), index("ai_usage_logs_user_idx").on(t.userId)],
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: id(),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
    oldValues: jsonb("old_values").$type<Record<string, unknown> | null>(),
    newValues: jsonb("new_values").$type<Record<string, unknown> | null>(),
    reason: text("reason"),
    transactionRef: text("transaction_ref"),
    ip: text("ip"),
    createdAt: createdAt(),
  },
  (t) => [
    index("audit_logs_created_idx").on(t.createdAt),
    index("audit_logs_entity_idx").on(t.entityType, t.entityId),
    index("audit_logs_branch_idx").on(t.branchId, t.createdAt),
    index("audit_logs_transaction_idx").on(t.transactionRef),
  ],
);

export const storeSettings = pgTable("store_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: updatedAt(),
});

export const newsletterSubscribers = pgTable("newsletter_subscribers", {
  id: id(),
  email: text("email").notNull().unique(),
  createdAt: createdAt(),
});

/** Fixed-window counters for rate limiting when Redis is not configured. */
export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull().default(0),
  resetAt: ts("reset_at").notNull(),
});

/* ─────────────────────── Bulk product imports ─────────────────────── */

export type ImportIssue = {
  field: string;
  code: string;
  problem: string;
  suggestedFix: string;
};

export const productImportBatches = pgTable(
  "product_import_batches",
  {
    id: id(),
    fileName: text("file_name").notNull(),
    fileFormat: text("file_format").notNull(),
    fileSize: integer("file_size").notNull(),
    fileHash: text("file_hash").notNull(),
    status: importBatchStatus("status").notNull().default("PREVIEW"),
    duplicateMode: importDuplicateMode("duplicate_mode").notNull().default("SKIP"),
    executionMode: importExecutionMode("execution_mode").notNull().default("ATOMIC"),
    autoCreateCategories: boolean("auto_create_categories").notNull().default(false),
    autoCreateBrands: boolean("auto_create_brands").notNull().default(false),
    /** Category selected by the user before the import; every imported product belongs to it. */
    categoryId: uuid("category_id").references(() => categories.id, { onDelete: "set null" }),
    /** Optional brand selected by the user; null means imported products stay unassigned. */
    brandId: uuid("brand_id").references(() => brands.id, { onDelete: "set null" }),
    /** Optional sub-brand of the selected brand; null means imported products stay unassigned. */
    subBrandId: uuid("sub_brand_id").references(() => subBrands.id, { onDelete: "set null" }),
    columnMapping: jsonb("column_mapping").$type<Record<string, string>>().notNull().default({}),
    totalRows: integer("total_rows").notNull().default(0),
    validRows: integer("valid_rows").notNull().default(0),
    createdCount: integer("created_count").notNull().default(0),
    updatedCount: integer("updated_count").notNull().default(0),
    skippedCount: integer("skipped_count").notNull().default(0),
    errorCount: integer("error_count").notNull().default(0),
    warnings: jsonb("warnings").$type<string[]>().notNull().default([]),
    errorSummary: jsonb("error_summary").$type<string[]>().notNull().default([]),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    rolledBackBy: uuid("rolled_back_by").references(() => users.id, { onDelete: "set null" }),
    completedAt: ts("completed_at"),
    rolledBackAt: ts("rolled_back_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("import_batches_status_idx").on(t.status, t.createdAt),
    index("import_batches_actor_idx").on(t.actorId),
  ],
);

export const productImportRows = pgTable(
  "product_import_rows",
  {
    id: id(),
    batchId: uuid("batch_id")
      .notNull()
      .references(() => productImportBatches.id, { onDelete: "cascade" }),
    rowNumber: integer("row_number").notNull(),
    status: importRowStatus("status").notNull().default("VALID"),
    action: text("action", { enum: ["CREATE", "UPDATE", "SKIP", "ERROR"] }).notNull().default("CREATE"),
    sku: text("sku"),
    barcode: text("barcode"),
    productName: text("product_name"),
    rawData: jsonb("raw_data").$type<Record<string, string>>().notNull().default({}),
    normalizedData: jsonb("normalized_data").$type<Record<string, unknown> | null>(),
    issues: jsonb("issues").$type<ImportIssue[]>().notNull().default([]),
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    variantId: uuid("variant_id").references(() => productVariants.id, { onDelete: "set null" }),
    previousSnapshot: jsonb("previous_snapshot").$type<Record<string, unknown> | null>(),
    stockDelta: integer("stock_delta").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    index("import_rows_batch_idx").on(t.batchId, t.rowNumber),
    index("import_rows_status_idx").on(t.batchId, t.status),
  ],
);

/* ═══════════════════ ERP expansion: locations, POS, procurement, finance, AI ═══════════════════
 * Additive tables for multi-branch/warehouse inventory, offline-first POS, procurement,
 * double-entry accounting and the AI business analyst. Money is integer minor units (kobo).
 */

/* ─────────────────────────── Branches (retail locations) ─────────────────────────── */

export const branches = pgTable(
  "branches",
  {
    id: id(),
    name: text("name").notNull(),
    code: text("code").notNull().unique(),
    address: text("address"),
    city: text("city"),
    state: text("state"),
    country: text("country").notNull().default("NG"),
    phone: text("phone"),
    email: text("email"),
    managerId: uuid("manager_id").references(() => users.id, { onDelete: "set null" }),
    isActive: boolean("is_active").notNull().default(true),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("branches_manager_idx").on(t.managerId)],
);

/** Staff→branch assignment. Branch managers are also recorded on `branches.manager_id`. */
export const userBranches = pgTable(
  "user_branches",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    branchId: uuid("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "cascade" }),
    /** LOCAL: scoped to this branch only. MANAGER: may approve transfers/POs for this branch. */
    scope: text("scope", { enum: ["LOCAL", "MANAGER"] }).notNull().default("LOCAL"),
    assignedBy: uuid("assigned_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.branchId] }), index("user_branches_branch_idx").on(t.branchId)],
);

/* ─────────────────────────── Offline-first POS ─────────────────────────── */

export const posDevices = pgTable(
  "pos_devices",
  {
    id: id(),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    /** Stable browser-generated device id; the unique key that scopes offline queues. */
    deviceKey: text("device_key").notNull().unique(),
    lastSeenAt: ts("last_seen_at"),
    registeredBy: uuid("registered_by").references(() => users.id, { onDelete: "set null" }),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [index("pos_devices_branch_idx").on(t.branchId)],
);

export const posShifts = pgTable(
  "pos_shifts",
  {
    id: id(),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
    deviceId: uuid("device_id").references(() => posDevices.id, { onDelete: "set null" }),
    cashierId: uuid("cashier_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: posShiftStatus("status").notNull().default("OPEN"),
    openingCash: integer("opening_cash").notNull().default(0),
    /** openingCash + cash sales − cash refunds + pay-ins − pay-outs, recomputed on close. */
    expectedCash: integer("expected_cash").notNull().default(0),
    actualCash: integer("actual_cash"),
    /** actualCash − expectedCash. Negative means the drawer is short. */
    discrepancy: integer("discrepancy"),
    note: text("note"),
    openedAt: ts("opened_at").notNull().defaultNow(),
    closedAt: ts("closed_at"),
    closedBy: uuid("closed_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    index("pos_shifts_cashier_idx").on(t.cashierId, t.openedAt),
    index("pos_shifts_branch_idx").on(t.branchId, t.status),
    check("pos_shifts_opening_non_negative", sql`${t.openingCash} >= 0`),
  ],
);

export const posCashMovements = pgTable(
  "pos_cash_movements",
  {
    id: id(),
    shiftId: uuid("shift_id")
      .notNull()
      .references(() => posShifts.id, { onDelete: "cascade" }),
    type: posCashMovementType("type").notNull(),
    /** Always positive; `type` decides the direction. */
    amount: integer("amount").notNull(),
    reason: text("reason"),
    reference: text("reference"),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("pos_cash_movements_shift_idx").on(t.shiftId), check("pos_cash_movements_amount_positive", sql`${t.amount} >= 0`)],
);

/**
 * Server-side record of every offline (and online) POS transaction a device submits.
 * `idempotencyKey` is generated by the POS client before the sale, so a replayed sync can
 * never create a second order or a second stock deduction.
 */
export const offlineTransactions = pgTable(
  "offline_transactions",
  {
    id: id(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    deviceKey: text("device_key").notNull(),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
    shiftId: uuid("shift_id").references(() => posShifts.id, { onDelete: "set null" }),
    cashierId: uuid("cashier_id").references(() => users.id, { onDelete: "set null" }),
    /** The full checkout payload as captured on the device (prices included for audit). */
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    status: offlineTxStatus("status").notNull().default("PENDING"),
    /** Set once the sale exists server-side; proves the sync succeeded. */
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
    /** Server receipt returned to the device so it can reprint without reconnecting. */
    receipt: jsonb("receipt").$type<Record<string, unknown> | null>(),
    /** True when the device recorded the sale while it could not reach the server. */
    capturedOffline: boolean("captured_offline").notNull().default(false),
    attempts: integer("attempts").notNull().default(0),
    lastErrorCode: text("last_error_code"),
    lastErrorMessage: text("last_error_message"),
    lastAttemptAt: ts("last_attempt_at"),
    clientCreatedAt: ts("client_created_at").notNull(),
    syncedAt: ts("synced_at"),
    createdAt: createdAt(),
  },
  (t) => [
    index("offline_tx_device_status_idx").on(t.deviceKey, t.status),
    index("offline_tx_order_idx").on(t.orderId),
    index("offline_tx_created_idx").on(t.clientCreatedAt),
  ],
);

export const transactionSyncLogs = pgTable(
  "transaction_sync_logs",
  {
    id: id(),
    offlineTransactionId: uuid("offline_transaction_id")
      .notNull()
      .references(() => offlineTransactions.id, { onDelete: "cascade" }),
    attempt: integer("attempt").notNull().default(1),
    outcome: text("outcome", { enum: ["ACCEPTED", "DUPLICATE", "REJECTED", "ERROR"] }).notNull(),
    httpStatus: integer("http_status"),
    errorCode: text("error_code"),
    detail: text("detail"),
    createdAt: createdAt(),
  },
  (t) => [index("sync_logs_tx_idx").on(t.offlineTransactionId, t.createdAt)],
);

/* ─────────────────────────── Inventory operations ─────────────────────────── */

/** Every manual or system stock change with previous/new quantity, reason and location. */
export const stockAdjustments = pgTable(
  "stock_adjustments",
  {
    id: id(),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => productVariants.id, { onDelete: "cascade" }),
    warehouseId: uuid("warehouse_id").references(() => warehouses.id, { onDelete: "set null" }),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
    type: stockAdjustmentType("type").notNull(),
    /** Signed change applied to on-hand stock. */
    quantityDelta: integer("quantity_delta").notNull(),
    previousQuantity: integer("previous_quantity").notNull(),
    newQuantity: integer("new_quantity").notNull(),
    reason: text("reason").notNull(),
    /** Related record: order, purchase order, GRN, transfer… */
    referenceType: text("reference_type"),
    referenceId: text("reference_id"),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("stock_adjustments_variant_idx").on(t.variantId, t.createdAt), index("stock_adjustments_actor_idx").on(t.actorId)],
);

export const inventoryValuationRuns = pgTable("inventory_valuation_runs", {
  id: id(),
  /** Weighted-average cost is the only method implemented; recorded so reports stay auditable. */
  method: text("method").notNull().default("WEIGHTED_AVERAGE"),
  branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
  totalUnits: integer("total_units").notNull().default(0),
  /**
   * Money totals are catalog-wide sums in minor units, so they need a wider type than a single
   * order total: int4 caps at ₦21,474,836.47 and a valuation of a full catalog passes that easily.
   */
  totalCost: bigint("total_cost", { mode: "number" }).notNull().default(0),
  totalRetail: bigint("total_retail", { mode: "number" }).notNull().default(0),
  lines: integer("lines").notNull().default(0),
  generatedBy: uuid("generated_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

/* ─────────────────────────── Procurement ─────────────────────────── */

export const goodsReceivedNotes = pgTable(
  "goods_received_notes",
  {
    id: id(),
    number: text("number").notNull().unique(),
    purchaseOrderId: uuid("purchase_order_id")
      .notNull()
      .references(() => purchaseOrders.id, { onDelete: "cascade" }),
    warehouseId: uuid("warehouse_id").references(() => warehouses.id, { onDelete: "set null" }),
    status: grnStatus("status").notNull().default("POSTED"),
    note: text("note"),
    receivedBy: uuid("received_by").references(() => users.id, { onDelete: "set null" }),
    receivedAt: ts("received_at").notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [index("grn_po_idx").on(t.purchaseOrderId)],
);

export const goodsReceivedItems = pgTable(
  "goods_received_items",
  {
    id: id(),
    grnId: uuid("grn_id")
      .notNull()
      .references(() => goodsReceivedNotes.id, { onDelete: "cascade" }),
    purchaseOrderItemId: uuid("purchase_order_item_id").references(() => purchaseOrderItems.id, { onDelete: "set null" }),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => productVariants.id, { onDelete: "cascade" }),
    quantityReceived: integer("quantity_received").notNull().default(0),
    quantityDamaged: integer("quantity_damaged").notNull().default(0),
    quantityMissing: integer("quantity_missing").notNull().default(0),
    /** Unit cost actually paid, used to update the weighted-average cost. */
    unitCost: integer("unit_cost").notNull().default(0),
    batchNumber: text("batch_number"),
    serialNumbers: jsonb("serial_numbers").$type<string[]>().notNull().default([]),
    expiresAt: ts("expires_at"),
    locationId: uuid("location_id"),
  },
  (t) => [
    index("grn_items_grn_idx").on(t.grnId),
    index("grn_items_variant_idx").on(t.variantId),
    check("grn_items_non_negative", sql`${t.quantityReceived} >= 0 and ${t.quantityDamaged} >= 0 and ${t.quantityMissing} >= 0`),
  ],
);

export const supplierInvoices = pgTable(
  "supplier_invoices",
  {
    id: id(),
    number: text("number").notNull(),
    supplierId: uuid("supplier_id")
      .notNull()
      .references(() => suppliers.id, { onDelete: "cascade" }),
    purchaseOrderId: uuid("purchase_order_id").references(() => purchaseOrders.id, { onDelete: "set null" }),
    invoiceDate: ts("invoice_date").notNull().defaultNow(),
    dueDate: ts("due_date"),
    currency: text("currency").notNull().default("NGN"),
    subtotal: integer("subtotal").notNull().default(0),
    taxTotal: integer("tax_total").notNull().default(0),
    total: integer("total").notNull().default(0),
    /** Maintained by the payment recorder inside the same transaction as the payment rows. */
    paidTotal: integer("paid_total").notNull().default(0),
    status: supplierInvoiceStatus("status").notNull().default("OPEN"),
    /** Three-way match evidence: purchase order + posted goods receipts + supplier invoice. */
    matchStatus: text("match_status", { enum: ["UNMATCHED", "MATCHED", "VARIANCE", "APPROVED_OVERRIDE"] }).notNull().default("UNMATCHED"),
    matchVariance: integer("match_variance").notNull().default(0),
    matchDetail: jsonb("match_detail").$type<Record<string, unknown>>().notNull().default({}),
    matchedAt: ts("matched_at"),
    matchedBy: uuid("matched_by").references(() => users.id, { onDelete: "set null" }),
    notes: text("notes"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("supplier_invoices_supplier_number_uq").on(t.supplierId, sql`lower(${t.number})`),
    index("supplier_invoices_supplier_idx").on(t.supplierId, t.status),
    index("supplier_invoices_due_idx").on(t.dueDate),
    check("supplier_invoices_paid_lte_total", sql`${t.paidTotal} <= ${t.total}`),
  ],
);

export const supplierPayments = pgTable(
  "supplier_payments",
  {
    id: id(),
    supplierId: uuid("supplier_id")
      .notNull()
      .references(() => suppliers.id, { onDelete: "cascade" }),
    invoiceId: uuid("invoice_id").references(() => supplierInvoices.id, { onDelete: "set null" }),
    amount: integer("amount").notNull(),
    method: text("method", { enum: ["BANK_TRANSFER", "CASH", "CHEQUE", "CARD", "OTHER"] }).notNull().default("BANK_TRANSFER"),
    /** Bank/provider reference; unique so a payment cannot be recorded twice. */
    reference: text("reference").notNull().unique(),
    paidAt: ts("paid_at").notNull().defaultNow(),
    note: text("note"),
    recordedBy: uuid("recorded_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("supplier_payments_supplier_idx").on(t.supplierId, t.paidAt), check("supplier_payments_amount_positive", sql`${t.amount} > 0`)],
);

/* ─────────────────────────── Accounting ─────────────────────────── */

export const chartOfAccounts = pgTable(
  "chart_of_accounts",
  {
    id: id(),
    code: text("code").notNull().unique(),
    name: text("name").notNull(),
    type: accountType("type").notNull(),
    /** Free-form grouping such as "Current assets" or "Operating expenses". */
    subtype: text("subtype"),
    normalBalance: balanceSide("normal_balance").notNull(),
    description: text("description"),
    isSystem: boolean("is_system").notNull().default(false),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("chart_of_accounts_type_idx").on(t.type, t.code)],
);

export const journalEntries = pgTable(
  "journal_entries",
  {
    id: id(),
    number: text("number").notNull().unique(),
    entryDate: ts("entry_date").notNull().defaultNow(),
    description: text("description").notNull(),
    /** Originating record, e.g. ORDER / REFUND / EXPENSE / SUPPLIER_PAYMENT / ADJUSTMENT. */
    sourceType: text("source_type").notNull(),
    sourceId: text("source_id"),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
    status: journalStatus("status").notNull().default("POSTED"),
    /** Corrections are reversals, never edits: this points at the entry being corrected. */
    reversalOfId: uuid("reversal_of_id").references((): AnyPgColumn => journalEntries.id, { onDelete: "set null" }),
    reversedById: uuid("reversed_by_id").references((): AnyPgColumn => journalEntries.id, { onDelete: "set null" }),
    /** bigint: one entry may sum several lines, so the ceiling is higher than a single payment. */
    totalDebit: bigint("total_debit", { mode: "number" }).notNull().default(0),
    totalCredit: bigint("total_credit", { mode: "number" }).notNull().default(0),
    postedBy: uuid("posted_by").references(() => users.id, { onDelete: "set null" }),
    postedAt: ts("posted_at"),
    createdAt: createdAt(),
  },
  (t) => [
    /** One journal entry per source record — posting the same sale twice is impossible. */
    uniqueIndex("journal_entries_source_uq").on(t.sourceType, t.sourceId),
    index("journal_entries_date_idx").on(t.entryDate),
    index("journal_entries_status_idx").on(t.status, t.entryDate),
    check("journal_entries_balanced", sql`${t.totalDebit} = ${t.totalCredit}`),
  ],
);

export const journalEntryLines = pgTable(
  "journal_entry_lines",
  {
    id: id(),
    entryId: uuid("entry_id")
      .notNull()
      .references(() => journalEntries.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => chartOfAccounts.id),
    debit: bigint("debit", { mode: "number" }).notNull().default(0),
    credit: bigint("credit", { mode: "number" }).notNull().default(0),
    memo: text("memo"),
  },
  (t) => [
    index("journal_lines_entry_idx").on(t.entryId),
    index("journal_lines_account_idx").on(t.accountId),
    check("journal_lines_non_negative", sql`${t.debit} >= 0 and ${t.credit} >= 0`),
    check("journal_lines_one_sided", sql`(${t.debit} > 0 and ${t.credit} = 0) or (${t.debit} = 0 and ${t.credit} > 0)`),
  ],
);

export const expenseCategories = pgTable(
  "expense_categories",
  {
    id: id(),
    code: text("code").notNull().unique(),
    name: text("name").notNull(),
    kind: financialTxKind("kind").notNull().default("EXPENSE"),
    accountId: uuid("account_id").references(() => chartOfAccounts.id, { onDelete: "set null" }),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [index("expense_categories_kind_idx").on(t.kind)],
);

/** Manually recorded income and expenses (rent, salaries, fuel, other sales…). */
export const financialTransactions = pgTable(
  "financial_transactions",
  {
    id: id(),
    kind: financialTxKind("kind").notNull(),
    categoryId: uuid("category_id").references(() => expenseCategories.id, { onDelete: "set null" }),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
    amount: integer("amount").notNull(),
    paymentMethod: text("payment_method", { enum: ["CASH", "BANK_TRANSFER", "CARD", "CHEQUE", "OTHER"] }).notNull().default("CASH"),
    description: text("description").notNull(),
    occurredOn: ts("occurred_on").notNull().defaultNow(),
    status: financialTxStatus("status").notNull().default("PENDING"),
    receiptUrl: text("receipt_url"),
    journalEntryId: uuid("journal_entry_id").references(() => journalEntries.id, { onDelete: "set null" }),
    recordedBy: uuid("recorded_by").references(() => users.id, { onDelete: "set null" }),
    approvedBy: uuid("approved_by").references(() => users.id, { onDelete: "set null" }),
    approvedAt: ts("approved_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("financial_tx_period_idx").on(t.occurredOn, t.kind),
    index("financial_tx_branch_idx").on(t.branchId, t.occurredOn),
    index("financial_tx_status_idx").on(t.status),
    check("financial_tx_amount_positive", sql`${t.amount} > 0`),
  ],
);

/** Configurable tax rates with effective dates. Business logic never hardcodes a rate. */
export const taxRates = pgTable(
  "tax_rates",
  {
    id: id(),
    code: text("code").notNull().unique(),
    name: text("name").notNull(),
    /** Basis points: 750 = 7.5%. Integer arithmetic keeps money exact. */
    rateBps: integer("rate_bps").notNull(),
    pricesIncludeTax: boolean("prices_include_tax").notNull().default(true),
    isDefault: boolean("is_default").notNull().default(false),
    isActive: boolean("is_active").notNull().default(true),
    effectiveFrom: ts("effective_from").notNull().defaultNow(),
    effectiveTo: ts("effective_to"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [check("tax_rates_rate_range", sql`${t.rateBps} >= 0 and ${t.rateBps} <= 10000`)],
);

/** Customer payments against outstanding (credit) sale balances. */
export const receivablePayments = pgTable(
  "receivable_payments",
  {
    id: id(),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
    customerId: uuid("customer_id").references(() => users.id, { onDelete: "set null" }),
    amount: integer("amount").notNull(),
    currency: text("currency").notNull().default("NGN"),
    method: text("method", { enum: ["CASH", "BANK_TRANSFER", "CARD", "CARD_TERMINAL", "CHEQUE", "OTHER", "PAYSTACK", "FLUTTERWAVE"] }).notNull().default("BANK_TRANSFER"),
    reference: text("reference").notNull().unique(),
    paidAt: ts("paid_at").notNull().defaultNow(),
    note: text("note"),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
    /** Stable client/server key so retries cannot create another receipt. */
    idempotencyKey: text("idempotency_key"),
    evidenceUrl: text("evidence_url"),
    provider: paymentProvider("provider"),
    providerReference: text("provider_reference"),
    verifiedAt: ts("verified_at"),
    recordedBy: uuid("recorded_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("receivable_payments_customer_idx").on(t.customerId, t.paidAt),
    index("receivable_payments_branch_idx").on(t.branchId, t.paidAt),
    uniqueIndex("receivable_payments_idempotency_uq").on(t.idempotencyKey),
    uniqueIndex("receivable_payments_provider_reference_uq").on(t.provider, t.providerReference),
    check("receivable_payments_amount_positive", sql`${t.amount} > 0`),
  ],
);

export const paymentReconciliations = pgTable("payment_reconciliations", {
  id: id(),
  provider: paymentProvider("provider").notNull(),
  periodStart: ts("period_start").notNull(),
  periodEnd: ts("period_end").notNull(),
  status: text("status", { enum: ["COMPLETED", "FAILED"] }).notNull().default("COMPLETED"),
  matchedCount: integer("matched_count").notNull().default(0),
  unmatchedProviderCount: integer("unmatched_provider_count").notNull().default(0),
  unmatchedLocalCount: integer("unmatched_local_count").notNull().default(0),
  duplicateReferenceCount: integer("duplicate_reference_count").notNull().default(0),
  discrepancyCount: integer("discrepancy_count").notNull().default(0),
  note: text("note"),
  runBy: uuid("run_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

export const paymentReconciliationItems = pgTable(
  "payment_reconciliation_items",
  {
    id: id(),
    reconciliationId: uuid("reconciliation_id")
      .notNull()
      .references(() => paymentReconciliations.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["MATCHED", "UNMATCHED_PROVIDER", "UNMATCHED_LOCAL", "DUPLICATE_REFERENCE", "DISCREPANCY"] }).notNull(),
    reference: text("reference"),
    paymentId: uuid("payment_id").references(() => payments.id, { onDelete: "set null" }),
    providerAmount: integer("provider_amount"),
    localAmount: integer("local_amount"),
    note: text("note"),
    resolvedAt: ts("resolved_at"),
  },
  (t) => [index("recon_items_recon_idx").on(t.reconciliationId, t.kind)],
);

/* ─────────────────────────── AI business intelligence ─────────────────────────── */

export const businessInsights = pgTable(
  "business_insights",
  {
    id: id(),
    kind: text("kind", { enum: ["DAILY_SUMMARY", "WEEKLY_REPORT", "MONTHLY_SUMMARY", "INVENTORY", "PROCUREMENT", "BRANCH_COMPARISON", "CUSTOM"] }).notNull(),
    title: text("title").notNull(),
    summary: text("summary").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    periodStart: ts("period_start"),
    periodEnd: ts("period_end"),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
    generatedBy: uuid("generated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("business_insights_kind_idx").on(t.kind, t.createdAt)],
);

export const inventoryForecasts = pgTable(
  "inventory_forecasts",
  {
    id: id(),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => productVariants.id, { onDelete: "cascade" }),
    generatedAt: ts("generated_at").notNull().defaultNow(),
    horizonDays: integer("horizon_days").notNull().default(30),
    sampleDays: integer("sample_days").notNull().default(0),
    unitsSold: integer("units_sold").notNull().default(0),
    /** Average daily units × 100 so the column stays an exact integer. */
    avgDailyUnitsX100: integer("avg_daily_units_x100").notNull().default(0),
    onHand: integer("on_hand").notNull().default(0),
    reserved: integer("reserved").notNull().default(0),
    available: integer("available").notNull().default(0),
    reorderThreshold: integer("reorder_threshold").notNull().default(0),
    leadTimeDays: integer("lead_time_days").notNull().default(0),
    estimatedStockoutAt: ts("estimated_stockout_at"),
    recommendedQuantity: integer("recommended_quantity").notNull().default(0),
    confidence: forecastConfidence("confidence").notNull().default("LOW"),
    explanation: text("explanation").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [index("inventory_forecasts_generated_idx").on(t.generatedAt), index("inventory_forecasts_variant_idx").on(t.variantId)],
);

export const salesForecasts = pgTable(
  "sales_forecasts",
  {
    id: id(),
    /** GLOBAL, BRANCH or PRODUCT. */
    scopeType: text("scope_type", { enum: ["GLOBAL", "BRANCH", "PRODUCT"] }).notNull().default("GLOBAL"),
    scopeId: text("scope_id"),
    periodStart: ts("period_start").notNull(),
    periodEnd: ts("period_end").notNull(),
    /** bigint: a period-wide revenue forecast in minor units can exceed the int4 ceiling. */
    expectedRevenue: bigint("expected_revenue", { mode: "number" }).notNull().default(0),
    expectedUnits: integer("expected_units").notNull().default(0),
    confidence: forecastConfidence("confidence").notNull().default("LOW"),
    method: text("method").notNull().default("MOVING_AVERAGE"),
    assumptions: text("assumptions").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    generatedBy: uuid("generated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("sales_forecasts_scope_idx").on(t.scopeType, t.scopeId, t.createdAt)],
);

/** Flagged patterns for human review. Never an accusation — always "needs review". */
export const anomalyFlags = pgTable(
  "anomaly_flags",
  {
    id: id(),
    kind: text("kind").notNull(),
    severity: text("severity", { enum: ["INFO", "LOW", "MEDIUM", "HIGH"] }).notNull().default("LOW"),
    title: text("title").notNull(),
    detail: text("detail").notNull(),
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    metric: text("metric"),
    metricValue: integer("metric_value"),
    threshold: integer("threshold"),
    status: text("status", { enum: ["OPEN", "REVIEWED", "DISMISSED"] }).notNull().default("OPEN"),
    reviewedBy: uuid("reviewed_by").references(() => users.id, { onDelete: "set null" }),
    reviewedAt: ts("reviewed_at"),
    detectedAt: ts("detected_at").notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    /** The same finding on the same entity is only raised once. */
    uniqueIndex("anomaly_flags_dedupe_uq").on(t.kind, t.entityType, t.entityId),
    index("anomaly_flags_status_idx").on(t.status, t.detectedAt),
  ],
);


/* ────────────────── Customer financial management ────────────────── */

/**
 * Cached, reconcilable account balances. The immutable customer ledger is authoritative; this
 * row is locked and updated in the same transaction as each posting so concurrent reads never see
 * half a payment.
 */
export const customerAccountBalances = pgTable("customer_account_balances", {
  customerId: uuid("customer_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "restrict" }),
  accountNumber: text("account_number").notNull().unique(),
  currency: text("currency").notNull().default("NGN"),
  currentBalance: bigint("current_balance", { mode: "number" }).notNull().default(0),
  creditBalance: bigint("credit_balance", { mode: "number" }).notNull().default(0),
  unallocatedPayments: bigint("unallocated_payments", { mode: "number" }).notNull().default(0),
  totalCharges: bigint("total_charges", { mode: "number" }).notNull().default(0),
  totalPayments: bigint("total_payments", { mode: "number" }).notNull().default(0),
  lastEntryAt: ts("last_entry_at"),
  version: integer("version").notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const customerLedgerEntries = pgTable(
  "customer_ledger_entries",
  {
    id: id(),
    entryNumber: text("entry_number").notNull().unique(),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "restrict" }),
    type: customerLedgerEntryType("type").notNull(),
    /** Stable business reference shared with the related payment/order/inventory records. */
    transactionRef: text("transaction_ref").notNull(),
    sourceType: text("source_type").notNull(),
    sourceId: text("source_id").notNull(),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "restrict" }),
    paymentId: uuid("payment_id").references(() => receivablePayments.id, { onDelete: "restrict" }),
    refundId: uuid("refund_id").references(() => refunds.id, { onDelete: "restrict" }),
    journalEntryId: uuid("journal_entry_id").references(() => journalEntries.id, { onDelete: "restrict" }),
    allocationId: uuid("allocation_id"),
    /** Double-entry subledger: only one side is positive except allocation audit rows. */
    debit: bigint("debit", { mode: "number" }).notNull().default(0),
    credit: bigint("credit", { mode: "number" }).notNull().default(0),
    balanceAfter: bigint("balance_after", { mode: "number" }).notNull(),
    currency: text("currency").notNull().default("NGN"),
    description: text("description").notNull(),
    reason: text("reason"),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "restrict" }),
    occurredAt: ts("occurred_at").notNull().defaultNow(),
    dueAt: ts("due_at"),
    /** Reversal rows point at the original; the original row is never edited. */
    reversalOfId: uuid("reversal_of_id").references((): AnyPgColumn => customerLedgerEntries.id, { onDelete: "restrict" }),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    index("customer_ledger_customer_idx").on(t.customerId, t.occurredAt),
    index("customer_ledger_branch_idx").on(t.branchId, t.occurredAt),
    index("customer_ledger_transaction_idx").on(t.transactionRef),
    index("customer_ledger_source_idx").on(t.sourceType, t.sourceId),
    index("customer_ledger_order_idx").on(t.orderId),
    index("customer_ledger_payment_idx").on(t.paymentId),
    index("customer_ledger_reversal_idx").on(t.reversalOfId),
    check("customer_ledger_non_negative", sql`${t.debit} >= 0 and ${t.credit} >= 0`),
    check("customer_ledger_one_sided", sql`(${t.debit} > 0 and ${t.credit} = 0) or (${t.debit} = 0 and ${t.credit} > 0) or (${t.debit} = 0 and ${t.credit} = 0)`),
  ],
);

/**
 * Immutable allocation of credit funds (payments, credit notes, write-offs) to charge entries or
 * refunds. Positive rows consume funds; a reversal row carries the negative amount of the original.
 */
export const customerLedgerAllocations = pgTable(
  "customer_ledger_allocations",
  {
    id: id(),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    sourceEntryId: uuid("source_entry_id")
      .notNull()
      .references(() => customerLedgerEntries.id, { onDelete: "restrict" }),
    targetEntryId: uuid("target_entry_id").references(() => customerLedgerEntries.id, { onDelete: "restrict" }),
    kind: text("kind", { enum: ["PAYMENT_TO_INVOICE", "CREDIT_TO_INVOICE", "PAYMENT_REFUND", "CREDIT_REFUND", "WRITE_OFF", "REVERSAL"] }).notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(),
    transactionRef: text("transaction_ref").notNull(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "restrict" }),
    reason: text("reason"),
    reversalOfId: uuid("reversal_of_id").references((): AnyPgColumn => customerLedgerAllocations.id, { onDelete: "restrict" }),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    index("customer_alloc_customer_idx").on(t.customerId, t.createdAt),
    index("customer_alloc_source_idx").on(t.sourceEntryId),
    index("customer_alloc_target_idx").on(t.targetEntryId),
    index("customer_alloc_transaction_idx").on(t.transactionRef),
    check("customer_alloc_amount_nonzero", sql`${t.amount} <> 0`),
  ],
);

export const customerNotes = pgTable(
  "customer_notes",
  {
    id: id(),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    note: text("note").notNull(),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "restrict" }),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("customer_notes_customer_idx").on(t.customerId, t.createdAt)],
);

export const customerLedgerReconciliations = pgTable("customer_ledger_reconciliations", {
  id: id(),
  customerId: uuid("customer_id").references(() => users.id, { onDelete: "restrict" }),
  expectedBalance: bigint("expected_balance", { mode: "number" }).notNull(),
  cachedBalance: bigint("cached_balance", { mode: "number" }).notNull(),
  expectedCredit: bigint("expected_credit", { mode: "number" }).notNull(),
  cachedCredit: bigint("cached_credit", { mode: "number" }).notNull(),
  expectedUnallocated: bigint("expected_unallocated", { mode: "number" }).notNull(),
  cachedUnallocated: bigint("cached_unallocated", { mode: "number" }).notNull(),
  status: text("status", { enum: ["MATCH", "REPAIRED", "MISMATCH"] }).notNull(),
  detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
  runBy: uuid("run_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

/* ────────────────── Physical returns and exchanges ────────────────── */

export const customerReturns = pgTable(
  "customer_returns",
  {
    id: id(),
    number: text("number").notNull().unique(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "restrict" }),
    customerId: uuid("customer_id").references(() => users.id, { onDelete: "restrict" }),
    refundId: uuid("refund_id").references(() => refunds.id, { onDelete: "set null" }),
    /** Replacement sale for an exchange; financial and stock events stay separately linked. */
    exchangeOrderId: uuid("exchange_order_id").references(() => orders.id, { onDelete: "set null" }),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "restrict" }),
    warehouseId: uuid("warehouse_id").references(() => warehouses.id, { onDelete: "restrict" }),
    status: text("status", { enum: ["REQUESTED", "APPROVED", "RECEIVED", "RESTOCKED", "REJECTED", "CANCELLED"] }).notNull().default("REQUESTED"),
    reason: text("reason").notNull(),
    note: text("note"),
    requestedBy: uuid("requested_by").references(() => users.id, { onDelete: "set null" }),
    approvedBy: uuid("approved_by").references(() => users.id, { onDelete: "set null" }),
    approvedAt: ts("approved_at"),
    receivedBy: uuid("received_by").references(() => users.id, { onDelete: "set null" }),
    receivedAt: ts("received_at"),
    restockedBy: uuid("restocked_by").references(() => users.id, { onDelete: "set null" }),
    restockedAt: ts("restocked_at"),
    /** FULL restores sellable network stock; PHYSICAL_ONLY follows a refund that already did so. */
    stockMode: text("stock_mode", { enum: ["FULL", "PHYSICAL_ONLY"] }).notNull().default("FULL"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("customer_returns_order_idx").on(t.orderId),
    index("customer_returns_customer_idx").on(t.customerId, t.createdAt),
    index("customer_returns_status_idx").on(t.status, t.createdAt),
    index("customer_returns_branch_idx").on(t.branchId, t.createdAt),
  ],
);

export const customerReturnItems = pgTable(
  "customer_return_items",
  {
    id: id(),
    returnId: uuid("return_id")
      .notNull()
      .references(() => customerReturns.id, { onDelete: "cascade" }),
    orderItemId: uuid("order_item_id").references(() => orderItems.id, { onDelete: "restrict" }),
    variantId: uuid("variant_id").references(() => productVariants.id, { onDelete: "restrict" }),
    sku: text("sku").notNull(),
    productName: text("product_name").notNull(),
    quantity: integer("quantity").notNull(),
    receivedQuantity: integer("received_quantity").notNull().default(0),
    restockedQuantity: integer("restocked_quantity").notNull().default(0),
    damagedQuantity: integer("damaged_quantity").notNull().default(0),
    restock: boolean("restock").notNull().default(true),
    condition: text("condition", { enum: ["UNOPENED", "OPENED", "DAMAGED", "DEFECTIVE"] }).notNull().default("UNOPENED"),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t) => [
    index("customer_return_items_return_idx").on(t.returnId),
    check("customer_return_items_qty", sql`${t.quantity} > 0 and ${t.receivedQuantity} >= 0 and ${t.restockedQuantity} >= 0 and ${t.damagedQuantity} >= 0`),
    check("customer_return_items_received_lte", sql`${t.receivedQuantity} + ${t.damagedQuantity} <= ${t.quantity}`),
  ],
);

/* ────────────────── Inventory reconciliation ────────────────── */

/** Snapshot used as the honest starting point when immutable movement tracking was introduced. */
export const inventoryOpeningBalances = pgTable(
  "inventory_opening_balances",
  {
    id: id(),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => productVariants.id, { onDelete: "restrict" }),
    warehouseId: uuid("warehouse_id").references(() => warehouses.id, { onDelete: "restrict" }),
    quantity: integer("quantity").notNull(),
    snapshotAt: ts("snapshot_at").notNull().defaultNow(),
    source: text("source").notNull().default("MIGRATION_OPENING_SNAPSHOT"),
    createdAt: createdAt(),
  },
  (t) => [
    index("inventory_opening_variant_idx").on(t.variantId),
    index("inventory_opening_warehouse_idx").on(t.warehouseId, t.variantId),
  ],
);

export const inventoryReconciliationRuns = pgTable("inventory_reconciliation_runs", {
  id: id(),
  scope: text("scope").notNull().default("NETWORK"),
  branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
  status: text("status", { enum: ["MATCH", "DISCREPANCY", "INCOMPLETE_HISTORY"] }).notNull(),
  variantsChecked: integer("variants_checked").notNull().default(0),
  discrepancyCount: integer("discrepancy_count").notNull().default(0),
  incompleteCount: integer("incomplete_count").notNull().default(0),
  detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
  runBy: uuid("run_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

export const inventoryReconciliationItems = pgTable(
  "inventory_reconciliation_items",
  {
    id: id(),
    runId: uuid("run_id")
      .notNull()
      .references(() => inventoryReconciliationRuns.id, { onDelete: "cascade" }),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => productVariants.id, { onDelete: "restrict" }),
    warehouseId: uuid("warehouse_id").references(() => warehouses.id, { onDelete: "restrict" }),
    expectedQuantity: integer("expected_quantity").notNull(),
    actualQuantity: integer("actual_quantity").notNull(),
    movementQuantity: integer("movement_quantity").notNull(),
    openingQuantity: integer("opening_quantity").notNull(),
    difference: integer("difference").notNull(),
    status: text("status", { enum: ["MATCH", "DISCREPANCY", "INCOMPLETE_HISTORY"] }).notNull(),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index("inventory_recon_items_run_idx").on(t.runId), index("inventory_recon_items_variant_idx").on(t.variantId)],
);

/* ───────────────────────────── Relations ───────────────────────────── */

export const usersRelations = relations(users, ({ one, many }) => ({
  role: one(roles, { fields: [users.roleId], references: [roles.id] }),
  profile: one(customerProfiles, { fields: [users.id], references: [customerProfiles.userId] }),
  addresses: many(addresses),
  orders: many(orders),
}));
export const rolesRelations = relations(roles, ({ many }) => ({ permissions: many(rolePermissions) }));
export const rolePermissionsRelations = relations(rolePermissions, ({ one }) => ({
  role: one(roles, { fields: [rolePermissions.roleId], references: [roles.id] }),
  permission: one(permissions, { fields: [rolePermissions.permissionId], references: [permissions.id] }),
}));
export const customerProfilesRelations = relations(customerProfiles, ({ one }) => ({
  user: one(users, { fields: [customerProfiles.userId], references: [users.id] }),
  group: one(customerGroups, { fields: [customerProfiles.groupId], references: [customerGroups.id] }),
}));
export const addressesRelations = relations(addresses, ({ one }) => ({
  user: one(users, { fields: [addresses.userId], references: [users.id] }),
}));
export const categoriesRelations = relations(categories, ({ many }) => ({ products: many(products), brandLinks: many(categoryBrands) }));
export const brandsRelations = relations(brands, ({ many }) => ({ products: many(products), devices: many(deviceModels), categoryLinks: many(categoryBrands) }));
export const categoryBrandsRelations = relations(categoryBrands, ({ one }) => ({
  category: one(categories, { fields: [categoryBrands.categoryId], references: [categories.id] }),
  brand: one(brands, { fields: [categoryBrands.brandId], references: [brands.id] }),
}));
export const deviceModelsRelations = relations(deviceModels, ({ one, many }) => ({
  brand: one(brands, { fields: [deviceModels.brandId], references: [brands.id] }),
  compatibility: many(productCompatibility),
}));
export const productsRelations = relations(products, ({ one, many }) => ({
  category: one(categories, { fields: [products.categoryId], references: [categories.id] }),
  brand: one(brands, { fields: [products.brandId], references: [brands.id] }),
  images: many(productImages),
  variants: many(productVariants),
  compatibility: many(productCompatibility),
  reviews: many(reviews),
}));
export const productImagesRelations = relations(productImages, ({ one }) => ({
  product: one(products, { fields: [productImages.productId], references: [products.id] }),
}));
export const productVariantsRelations = relations(productVariants, ({ one }) => ({
  product: one(products, { fields: [productVariants.productId], references: [products.id] }),
  inventory: one(inventory, { fields: [productVariants.id], references: [inventory.variantId] }),
}));
export const inventoryRelations = relations(inventory, ({ one }) => ({
  variant: one(productVariants, { fields: [inventory.variantId], references: [productVariants.id] }),
}));
export const inventoryMovementsRelations = relations(inventoryMovements, ({ one }) => ({
  variant: one(productVariants, { fields: [inventoryMovements.variantId], references: [productVariants.id] }),
  actor: one(users, { fields: [inventoryMovements.actorId], references: [users.id] }),
}));
export const productCompatibilityRelations = relations(productCompatibility, ({ one }) => ({
  product: one(products, { fields: [productCompatibility.productId], references: [products.id] }),
  device: one(deviceModels, { fields: [productCompatibility.deviceModelId], references: [deviceModels.id] }),
}));
export const cartsRelations = relations(carts, ({ many }) => ({ items: many(cartItems) }));
export const cartItemsRelations = relations(cartItems, ({ one }) => ({
  cart: one(carts, { fields: [cartItems.cartId], references: [carts.id] }),
  variant: one(productVariants, { fields: [cartItems.variantId], references: [productVariants.id] }),
}));
export const wishlistItemsRelations = relations(wishlistItems, ({ one }) => ({
  wishlist: one(wishlists, { fields: [wishlistItems.wishlistId], references: [wishlists.id] }),
  product: one(products, { fields: [wishlistItems.productId], references: [products.id] }),
}));
export const shippingZonesRelations = relations(shippingZones, ({ many }) => ({ methods: many(shippingMethods) }));
export const shippingMethodsRelations = relations(shippingMethods, ({ one }) => ({
  zone: one(shippingZones, { fields: [shippingMethods.zoneId], references: [shippingZones.id] }),
}));
export const ordersRelations = relations(orders, ({ one, many }) => ({
  user: one(users, { fields: [orders.userId], references: [users.id] }),
  items: many(orderItems),
  payments: many(payments),
  history: many(orderStatusHistory),
  shipments: many(shipments),
  refunds: many(refunds),
}));
export const orderItemsRelations = relations(orderItems, ({ one }) => ({
  order: one(orders, { fields: [orderItems.orderId], references: [orders.id] }),
}));
export const orderStatusHistoryRelations = relations(orderStatusHistory, ({ one }) => ({
  order: one(orders, { fields: [orderStatusHistory.orderId], references: [orders.id] }),
  actor: one(users, { fields: [orderStatusHistory.actorId], references: [users.id] }),
}));
export const paymentsRelations = relations(payments, ({ one }) => ({
  order: one(orders, { fields: [payments.orderId], references: [orders.id] }),
}));
export const refundsRelations = relations(refunds, ({ one }) => ({
  order: one(orders, { fields: [refunds.orderId], references: [orders.id] }),
  payment: one(payments, { fields: [refunds.paymentId], references: [payments.id] }),
}));
export const shipmentsRelations = relations(shipments, ({ one, many }) => ({
  order: one(orders, { fields: [shipments.orderId], references: [orders.id] }),
  events: many(shipmentEvents),
}));
export const reviewsRelations = relations(reviews, ({ one }) => ({
  product: one(products, { fields: [reviews.productId], references: [products.id] }),
  user: one(users, { fields: [reviews.userId], references: [users.id] }),
}));
export const wholesaleApplicationsRelations = relations(wholesaleApplications, ({ one }) => ({
  user: one(users, { fields: [wholesaleApplications.userId], references: [users.id] }),
}));
export const aiConversationsRelations = relations(aiConversations, ({ one, many }) => ({
  user: one(users, { fields: [aiConversations.userId], references: [users.id] }),
  messages: many(aiMessages),
  toolExecutions: many(aiToolExecutions),
}));
export const aiMessagesRelations = relations(aiMessages, ({ one }) => ({
  conversation: one(aiConversations, { fields: [aiMessages.conversationId], references: [aiConversations.id] }),
}));
export const aiToolExecutionsRelations = relations(aiToolExecutions, ({ one }) => ({
  conversation: one(aiConversations, { fields: [aiToolExecutions.conversationId], references: [aiConversations.id] }),
}));
export const supportTicketsRelations = relations(supportTickets, ({ one }) => ({
  user: one(users, { fields: [supportTickets.userId], references: [users.id] }),
  assignee: one(users, { fields: [supportTickets.assignedTo], references: [users.id] }),
}));
export const auditLogsRelations = relations(auditLogs, ({ one }) => ({
  actor: one(users, { fields: [auditLogs.actorId], references: [users.id] }),
}));

export const warehousesRelations = relations(warehouses, ({ many }) => ({
  locations: many(warehouseLocations),
  stock: many(warehouseStock),
}));
export const warehouseLocationsRelations = relations(warehouseLocations, ({ one }) => ({
  warehouse: one(warehouses, { fields: [warehouseLocations.warehouseId], references: [warehouses.id] }),
}));
export const warehouseStockRelations = relations(warehouseStock, ({ one }) => ({
  warehouse: one(warehouses, { fields: [warehouseStock.warehouseId], references: [warehouses.id] }),
  variant: one(productVariants, { fields: [warehouseStock.variantId], references: [productVariants.id] }),
  location: one(warehouseLocations, { fields: [warehouseStock.locationId], references: [warehouseLocations.id] }),
}));
export const stockTransfersRelations = relations(stockTransfers, ({ one, many }) => ({
  fromWarehouse: one(warehouses, { fields: [stockTransfers.fromWarehouseId], references: [warehouses.id] }),
  toWarehouse: one(warehouses, { fields: [stockTransfers.toWarehouseId], references: [warehouses.id] }),
  items: many(stockTransferItems),
}));
export const stockTransferItemsRelations = relations(stockTransferItems, ({ one }) => ({
  transfer: one(stockTransfers, { fields: [stockTransferItems.transferId], references: [stockTransfers.id] }),
  variant: one(productVariants, { fields: [stockTransferItems.variantId], references: [productVariants.id] }),
}));
export const suppliersRelations = relations(suppliers, ({ many }) => ({
  products: many(supplierProducts),
  purchaseOrders: many(purchaseOrders),
}));
export const supplierProductsRelations = relations(supplierProducts, ({ one }) => ({
  supplier: one(suppliers, { fields: [supplierProducts.supplierId], references: [suppliers.id] }),
  variant: one(productVariants, { fields: [supplierProducts.variantId], references: [productVariants.id] }),
}));
export const purchaseOrdersRelations = relations(purchaseOrders, ({ one, many }) => ({
  supplier: one(suppliers, { fields: [purchaseOrders.supplierId], references: [suppliers.id] }),
  warehouse: one(warehouses, { fields: [purchaseOrders.warehouseId], references: [warehouses.id] }),
  items: many(purchaseOrderItems),
}));
export const purchaseOrderItemsRelations = relations(purchaseOrderItems, ({ one }) => ({
  purchaseOrder: one(purchaseOrders, { fields: [purchaseOrderItems.purchaseOrderId], references: [purchaseOrders.id] }),
  variant: one(productVariants, { fields: [purchaseOrderItems.variantId], references: [productVariants.id] }),
}));
export const shipmentEventsRelations = relations(shipmentEvents, ({ one }) => ({
  shipment: one(shipments, { fields: [shipmentEvents.shipmentId], references: [shipments.id] }),
}));
export const campaignsRelations = relations(campaigns, ({ one, many }) => ({
  segment: one(customerSegments, { fields: [campaigns.segmentId], references: [customerSegments.id] }),
  recipients: many(campaignRecipients),
}));
export const campaignRecipientsRelations = relations(campaignRecipients, ({ one }) => ({
  campaign: one(campaigns, { fields: [campaignRecipients.campaignId], references: [campaigns.id] }),
  user: one(users, { fields: [campaignRecipients.userId], references: [users.id] }),
}));
export const abandonedCartsRelations = relations(abandonedCarts, ({ one }) => ({
  cart: one(carts, { fields: [abandonedCarts.cartId], references: [carts.id] }),
  user: one(users, { fields: [abandonedCarts.userId], references: [users.id] }),
}));
export const aiUsageLogsRelations = relations(aiUsageLogs, ({ one }) => ({
  conversation: one(aiConversations, { fields: [aiUsageLogs.conversationId], references: [aiConversations.id] }),
  user: one(users, { fields: [aiUsageLogs.userId], references: [users.id] }),
}));
export const productImportBatchesRelations = relations(productImportBatches, ({ one, many }) => ({
  actor: one(users, { fields: [productImportBatches.actorId], references: [users.id] }),
  rows: many(productImportRows),
}));
export const productImportRowsRelations = relations(productImportRows, ({ one }) => ({
  batch: one(productImportBatches, { fields: [productImportRows.batchId], references: [productImportBatches.id] }),
  product: one(products, { fields: [productImportRows.productId], references: [products.id] }),
  variant: one(productVariants, { fields: [productImportRows.variantId], references: [productVariants.id] }),
}));

/* ═══════════════════════ Advanced global & commerce modules ═══════════════════════ */

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

/* ──────────────────────── Global currencies & regions ──────────────────────── */

export const currencies = pgTable("currencies", {
  code: text("code").primaryKey(),
  name: text("name").notNull(),
  symbol: text("symbol").notNull(),
  /** Number of fractional digits used for amounts; all supported currencies use 2. */
  minorUnit: integer("minor_unit").notNull().default(2),
  defaultLocale: text("default_locale").notNull().default("en-NG"),
  isActive: boolean("is_active").notNull().default(true),
  /** Gateway switches are informational and explicit: never enable a currency a gateway cannot charge. */
  paystackSupported: boolean("paystack_supported").notNull().default(false),
  flutterwaveSupported: boolean("flutterwave_supported").notNull().default(false),
  /** Manual presentation overrides; Intl remains the fallback. */
  formatting: jsonb("formatting").$type<{ symbolPosition?: "prefix" | "suffix"; groupSeparator?: string; decimalSeparator?: string }>().notNull().default({}),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const exchangeRates = pgTable(
  "exchange_rates",
  {
    id: id(),
    baseCurrency: text("base_currency").notNull().references(() => currencies.code),
    quoteCurrency: text("quote_currency").notNull().references(() => currencies.code),
    /** 1 base = ratePpm / 1,000,000 quote. Integer arithmetic avoids floating-point FX drift. */
    ratePpm: bigint("rate_ppm", { mode: "number" }).notNull(),
    provider: text("provider").notNull().default("manual"),
    source: text("source", { enum: ["PROVIDER", "MANUAL", "SEED"] }).notNull().default("MANUAL"),
    isOverride: boolean("is_override").notNull().default(false),
    effectiveAt: ts("effective_at").notNull().defaultNow(),
    expiresAt: ts("expires_at"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t) => [
    index("exchange_rates_pair_idx").on(t.baseCurrency, t.quoteCurrency, t.effectiveAt),
    index("exchange_rates_effective_idx").on(t.effectiveAt),
    uniqueIndex("exchange_rates_manual_effective_uq").on(t.baseCurrency, t.quoteCurrency, t.effectiveAt, t.source),
    // rate must be positive
  ],
);

export const countries = pgTable("countries", {
  code: text("code").primaryKey(),
  name: text("name").notNull(),
  defaultCurrency: text("default_currency").notNull().references(() => currencies.code),
  defaultLocale: text("default_locale").notNull(),
  phoneCode: text("phone_code").notNull(),
  phoneExample: text("phone_example"),
  postalCodeLabel: text("postal_code_label").notNull().default("Postal code"),
  postalCodeRequired: boolean("postal_code_required").notNull().default(false),
  postalCodePattern: text("postal_code_pattern"),
  addressFormat: jsonb("address_format").$type<{ fields: string[]; stateLabel?: string; cityLabel?: string }>().notNull().default({ fields: ["line1", "line2", "city", "state", "postalCode"] }),
  timezone: text("timezone").notNull().default("Africa/Lagos"),
  taxLabel: text("tax_label").notNull().default("VAT"),
  taxBps: integer("tax_bps").notNull().default(0),
  paymentMethods: jsonb("payment_methods").$type<string[]>().notNull().default(["GATEWAY"]),
  delivery: jsonb("delivery").$type<{ international?: boolean; customsRequired?: boolean; etaDays?: [number, number] }>().notNull().default({}),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const locales = pgTable("locales", {
  code: text("code").primaryKey(),
  languageName: text("language_name").notNull(),
  nativeName: text("native_name").notNull(),
  direction: text("direction", { enum: ["ltr", "rtl"] }).notNull().default("ltr"),
  fallbackCode: text("fallback_code"),
  isActive: boolean("is_active").notNull().default(false),
  isReviewed: boolean("is_reviewed").notNull().default(false),
  /** 0–10000 basis points of reviewed keys available; incomplete locales are not exposed. */
  completionBps: integer("completion_bps").notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/* ───────────────────────────── WhatsApp Commerce ───────────────────────────── */

export const whatsappAccounts = pgTable(
  "whatsapp_accounts",
  {
    id: id(),
    name: text("name").notNull(),
    /** META uses Graph Cloud API; OPENWA uses a self-hosted OpenWA gateway. */
    provider: text("provider", { enum: ["META", "OPENWA"] }).notNull().default("META"),
    /** OpenWA base URL ending in /api, stored without credentials. */
    baseUrl: text("base_url"),
    /** OpenWA session UUID used in /sessions/{id}/messages/*. */
    sessionId: text("session_id"),
    apiKeyEncrypted: text("api_key_encrypted"),
    webhookSecretEncrypted: text("webhook_secret_encrypted"),
    phoneNumberId: text("phone_number_id").notNull(),
    wabaId: text("waba_id"),
    displayPhone: text("display_phone"),
    apiVersion: text("api_version").notNull().default("v23.0"),
    /** Optional per-account token; env credentials take precedence. Encrypted with AUTH_SECRET. */
    accessTokenEncrypted: text("access_token_encrypted"),
    appSecretEncrypted: text("app_secret_encrypted"),
    webhookVerifyToken: text("webhook_verify_token").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    status: text("status", { enum: ["DISCONNECTED", "CONNECTED", "ERROR"] }).notNull().default("DISCONNECTED"),
    lastCheckedAt: ts("last_checked_at"),
    lastHealth: jsonb("last_health").$type<Record<string, unknown>>().notNull().default({}),
    settings: jsonb("settings").$type<{ autoReply?: boolean; aiAssistant?: boolean; businessHours?: string; welcomeMessage?: string }>().notNull().default({}),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("whatsapp_accounts_phone_uq").on(t.phoneNumberId)],
);

export const whatsappConsents = pgTable(
  "whatsapp_consents",
  {
    id: id(),
    phone: text("phone").notNull().unique(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    status: text("status", { enum: ["OPTED_IN", "OPTED_OUT"] }).notNull(),
    /** Marketing requires a separate explicit opt-in; inbound service messages are not consent. */
    marketingOptIn: boolean("marketing_opt_in").notNull().default(false),
    source: text("source", { enum: ["CHECKOUT", "ACCOUNT", "INBOUND", "ADMIN", "IMPORT", "UNSUBSCRIBE"] }).notNull().default("INBOUND"),
    optedInAt: ts("opted_in_at"),
    optedOutAt: ts("opted_out_at"),
    lastMessageAt: ts("last_message_at"),
    note: text("note"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("whatsapp_consents_user_idx").on(t.userId)],
);

export const whatsappConversations = pgTable(
  "whatsapp_conversations",
  {
    id: id(),
    accountId: uuid("account_id").references(() => whatsappAccounts.id, { onDelete: "set null" }),
    phone: text("phone").notNull(),
    contactName: text("contact_name"),
    customerId: uuid("customer_id").references(() => users.id, { onDelete: "set null" }),
    assignedTo: uuid("assigned_to").references(() => users.id, { onDelete: "set null" }),
    status: text("status", { enum: ["OPEN", "PENDING", "RESOLVED", "ARCHIVED"] }).notNull().default("OPEN"),
    /** WhatsApp customer-service window: free-form replies only until this time. */
    serviceWindowExpiresAt: ts("service_window_expires_at"),
    lastMessageAt: ts("last_message_at"),
    lastInboundAt: ts("last_inbound_at"),
    unreadCount: integer("unread_count").notNull().default(0),
    aiEnabled: boolean("ai_enabled").notNull().default(true),
    /** Last customer query summary — never raw credentials or payment data. */
    context: jsonb("context").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("whatsapp_conversations_account_phone_uq").on(t.accountId, t.phone), index("whatsapp_conversations_status_idx").on(t.status, t.lastMessageAt)],
);

export const whatsappMessages = pgTable(
  "whatsapp_messages",
  {
    id: id(),
    conversationId: uuid("conversation_id").notNull().references(() => whatsappConversations.id, { onDelete: "cascade" }),
    accountId: uuid("account_id").references(() => whatsappAccounts.id, { onDelete: "set null" }),
    direction: text("direction", { enum: ["INBOUND", "OUTBOUND"] }).notNull(),
    waMessageId: text("wa_message_id"),
    type: text("type", { enum: ["TEXT", "TEMPLATE", "IMAGE", "DOCUMENT", "ORDER", "REACTION", "UNKNOWN"] }).notNull().default("TEXT"),
    body: text("body").notNull().default(""),
    templateName: text("template_name"),
    templateLanguage: text("template_language"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    status: text("status", { enum: ["RECEIVED", "QUEUED", "SENT", "DELIVERED", "READ", "FAILED"] }).notNull().default("QUEUED"),
    error: text("error"),
    attempts: integer("attempts").notNull().default(0),
    nextRetryAt: ts("next_retry_at"),
    aiGenerated: boolean("ai_generated").notNull().default(false),
    campaignRecipientId: uuid("campaign_recipient_id"),
    sentAt: ts("sent_at"),
    deliveredAt: ts("delivered_at"),
    readAt: ts("read_at"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("whatsapp_messages_wa_id_uq").on(t.waMessageId),
    index("whatsapp_messages_conversation_idx").on(t.conversationId, t.createdAt),
    index("whatsapp_messages_retry_idx").on(t.status, t.nextRetryAt),
  ],
);

export const whatsappTemplates = pgTable(
  "whatsapp_templates",
  {
    id: id(),
    accountId: uuid("account_id").references(() => whatsappAccounts.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    language: text("language").notNull().default("en"),
    category: text("category", { enum: ["MARKETING", "UTILITY", "AUTHENTICATION"] }).notNull().default("UTILITY"),
    status: text("status", { enum: ["DRAFT", "PENDING", "APPROVED", "REJECTED", "PAUSED", "DISABLED"] }).notNull().default("DRAFT"),
    components: jsonb("components").$type<unknown[]>().notNull().default([]),
    body: text("body").notNull().default(""),
    providerTemplateId: text("provider_template_id"),
    rejectionReason: text("rejection_reason"),
    lastSyncedAt: ts("last_synced_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("whatsapp_templates_account_name_lang_uq").on(t.accountId, t.name, t.language)],
);

export const whatsappWebhookEvents = pgTable(
  "whatsapp_webhook_events",
  {
    id: id(),
    /** Meta event id when present, otherwise deterministic payload hash. Unique = idempotent. */
    eventKey: text("event_key").notNull().unique(),
    kind: text("kind").notNull(),
    phoneNumberId: text("phone_number_id"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    outcome: text("outcome"),
    processedAt: ts("processed_at"),
    error: text("error"),
    createdAt: createdAt(),
  },
  (t) => [index("whatsapp_webhook_events_created_idx").on(t.createdAt)],
);

/* ──────────────────────────────── Documents ──────────────────────────────── */

export const documents = pgTable(
  "documents",
  {
    id: id(),
    number: text("number").notNull().unique(),
    type: text("type", { enum: ["INVOICE", "PURCHASE_ORDER", "RECEIPT", "CREDIT_NOTE", "DEBIT_NOTE", "DELIVERY_NOTE", "REFUND", "SUPPLIER_INVOICE", "TRANSFER", "WARRANTY", "AGREEMENT", "UPLOAD"] }).notNull(),
    status: text("status", { enum: ["DRAFT", "ISSUED", "VOID", "SUPERSEDED"] }).notNull().default("DRAFT"),
    title: text("title").notNull(),
    category: text("category"),
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    customerId: uuid("customer_id").references(() => users.id, { onDelete: "set null" }),
    supplierId: uuid("supplier_id"),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
    currency: text("currency").notNull().default("NGN"),
    /** Money totals are integer minor units; labels are snapshots of their issuance context. */
    amount: bigint("amount", { mode: "number" }),
    locale: text("locale").notNull().default("en-NG"),
    /** Financial documents are immutable after issue; corrections require notes or a new version chain. */
    immutable: boolean("immutable").notNull().default(true),
    /**
     * Supplementary invoice issued after an order changes (e.g. an approved quotation was
     * added). Only non-supplementary invoices are covered by the one-invoice-per-order
     * unique index, so issuance stays idempotent while supplements get their own AVL number.
     */
    supplementary: boolean("supplementary").notNull().default(false),
    currentVersion: integer("current_version").notNull().default(1),
    issuedAt: ts("issued_at"),
    issuedBy: uuid("issued_by").references(() => users.id, { onDelete: "set null" }),
    dueAt: ts("due_at"),
    validUntil: ts("valid_until"),
    notes: text("notes"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("documents_type_status_idx").on(t.type, t.status),
    index("documents_entity_idx").on(t.entityType, t.entityId),
    index("documents_customer_idx").on(t.customerId, t.createdAt),
  ],
);

export const documentVersions = pgTable(
  "document_versions",
  {
    id: id(),
    documentId: uuid("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    fileName: text("file_name").notNull(),
    mimeType: text("mime_type").notNull(),
    /** Secure server-side storage; generated documents use renderedHtml/renderedText. */
    storageKey: text("storage_key"),
    content: bytea("content"),
    contentSha256: text("content_sha256"),
    renderedHtml: text("rendered_html"),
    renderedText: text("rendered_text"),
    snapshot: jsonb("snapshot").$type<Record<string, unknown>>().notNull().default({}),
    changeNote: text("change_note"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("document_versions_doc_version_uq").on(t.documentId, t.version), index("document_versions_doc_idx").on(t.documentId)],
);

export const documentSequences = pgTable(
  "document_sequences",
  {
    type: text("type").primaryKey(),
    prefix: text("prefix").notNull(),
    year: integer("year").notNull(),
    nextNumber: integer("next_number").notNull().default(1),
    updatedAt: updatedAt(),
  },
);

export const documentActivities = pgTable(
  "document_activities",
  {
    id: id(),
    documentId: uuid("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
    action: text("action").notNull(),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index("document_activities_doc_idx").on(t.documentId, t.createdAt)],
);

/* ─────────────────────────── Granular RBAC ─────────────────────────── */

export const userWarehouseAssignments = pgTable(
  "user_warehouse_assignments",
  {
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    warehouseId: uuid("warehouse_id").notNull().references(() => warehouses.id, { onDelete: "cascade" }),
    scope: text("scope", { enum: ["LOCAL", "MANAGER"] }).notNull().default("LOCAL"),
    assignedBy: uuid("assigned_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.warehouseId] }), index("user_warehouses_warehouse_idx").on(t.warehouseId)],
);

export const roleRestrictions = pgTable("role_restrictions", {
  roleId: uuid("role_id").primaryKey(),
  /** Null = unlimited (only the protected super administrator should normally be unlimited). */
  maxRefundAmount: bigint("max_refund_amount", { mode: "number" }),
  maxDiscountBps: integer("max_discount_bps"),
  maxPriceOverrideBps: integer("max_price_override_bps"),
  requireConfirmationFor: jsonb("require_confirmation_for").$type<string[]>().notNull().default([]),
  updatedAt: updatedAt(),
});

export const permissionChangeLogs = pgTable(
  "permission_change_logs",
  {
    id: id(),
    roleId: uuid("role_id").notNull(),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    action: text("action", { enum: ["CREATE_ROLE", "UPDATE_ROLE", "DELETE_ROLE", "GRANT", "REVOKE", "ASSIGN_ROLE", "SET_SCOPE", "SET_LIMITS"] }).notNull(),
    before: jsonb("before").$type<Record<string, unknown> | null>(),
    after: jsonb("after").$type<Record<string, unknown> | null>(),
    reason: text("reason"),
    createdAt: createdAt(),
  },
  (t) => [index("permission_changes_role_idx").on(t.roleId, t.createdAt)],
);

/* ─────────────────────────────── CRM ─────────────────────────────── */

export const marketingSubscriptions = pgTable(
  "marketing_subscriptions",
  {
    id: id(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    email: text("email"),
    phone: text("phone"),
    channel: campaignChannel("channel").notNull(),
    status: text("status", { enum: ["SUBSCRIBED", "UNSUBSCRIBED"] }).notNull().default("SUBSCRIBED"),
    token: text("token").notNull().unique(),
    source: text("source").notNull().default("account"),
    consentedAt: ts("consented_at"),
    revokedAt: ts("revoked_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("marketing_subscriptions_user_idx").on(t.userId, t.channel), index("marketing_subscriptions_email_idx").on(t.email)],
);

export const campaignAutomationRules = pgTable(
  "campaign_automation_rules",
  {
    id: id(),
    name: text("name").notNull(),
    trigger: text("trigger", { enum: ["POST_PURCHASE", "ABANDONED_CART", "REACTIVATION", "RESTOCK", "WARRANTY", "BIRTHDAY", "ANNIVERSARY", "REPEAT_PURCHASE", "WHOLESALE"] }).notNull(),
    channel: campaignChannel("channel").notNull().default("EMAIL"),
    segmentId: uuid("segment_id"),
    templateKey: text("template_key"),
    subject: text("subject"),
    body: text("body").notNull().default(""),
    delayMinutes: integer("delay_minutes").notNull().default(0),
    cooldownHours: integer("cooldown_hours").notNull().default(72),
    maxPerCustomer: integer("max_per_customer").notNull().default(3),
    isActive: boolean("is_active").notNull().default(true),
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    lastRunAt: ts("last_run_at"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("campaign_rules_trigger_idx").on(t.trigger, t.isActive)],
);

export const campaignRuns = pgTable(
  "campaign_runs",
  {
    id: id(),
    ruleId: uuid("rule_id").references(() => campaignAutomationRules.id, { onDelete: "cascade" }),
    campaignId: uuid("campaign_id"),
    status: text("status", { enum: ["RUNNING", "COMPLETED", "FAILED"] }).notNull().default("RUNNING"),
    eligible: integer("eligible").notNull().default(0),
    sent: integer("sent").notNull().default(0),
    skipped: integer("skipped").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    conversions: integer("conversions").notNull().default(0),
    revenue: bigint("revenue", { mode: "number" }).notNull().default(0),
    error: text("error"),
    startedAt: ts("started_at").notNull().defaultNow(),
    completedAt: ts("completed_at"),
  },
  (t) => [index("campaign_runs_rule_idx").on(t.ruleId, t.startedAt)],
);

export const customerMetrics = pgTable("customer_metrics", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  firstOrderAt: ts("first_order_at"),
  lastOrderAt: ts("last_order_at"),
  orderCount: integer("order_count").notNull().default(0),
  totalSpent: bigint("total_spent", { mode: "number" }).notNull().default(0),
  grossProfit: bigint("gross_profit", { mode: "number" }).notNull().default(0),
  averageOrderValue: bigint("average_order_value", { mode: "number" }).notNull().default(0),
  averageDaysBetweenOrders: integer("average_days_between_orders"),
  /** Transparent estimate: historical gross profit / observed years × a capped retention multiplier. */
  estimatedClv: bigint("estimated_clv", { mode: "number" }).notNull().default(0),
  clvMethod: text("clv_method").notNull().default("HISTORICAL_GROSS_PROFIT_ANNUALIZED"),
  clvIsEstimate: boolean("clv_is_estimate").notNull().default(true),
  updatedAt: updatedAt(),
});

export const cartRecoveryEvents = pgTable(
  "cart_recovery_events",
  {
    id: id(),
    abandonedCartId: uuid("abandoned_cart_id").notNull(),
    token: text("token").notNull().unique(),
    channel: campaignChannel("channel").notNull(),
    ruleId: uuid("rule_id"),
    recipient: text("recipient").notNull(),
    status: text("status", { enum: ["SENT", "CLICKED", "CONVERTED", "EXPIRED", "STOPPED"] }).notNull().default("SENT"),
    sentAt: ts("sent_at").notNull().defaultNow(),
    clickedAt: ts("clicked_at"),
    convertedAt: ts("converted_at"),
    orderId: uuid("order_id"),
  },
  (t) => [index("cart_recovery_abandoned_idx").on(t.abandonedCartId, t.sentAt)],
);

/* ───────────────────────── Warehouse expansion ───────────────────────── */

export const warehouseZones = pgTable(
  "warehouse_zones",
  {
    id: id(),
    warehouseId: uuid("warehouse_id").notNull().references(() => warehouses.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    code: text("code").notNull(),
    type: text("type", { enum: ["RECEIVING", "STORAGE", "PICKING", "PACKING", "DISPATCH", "RETURNS", "DAMAGED"] }).notNull().default("STORAGE"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("warehouse_zones_wh_code_uq").on(t.warehouseId, t.code)],
);

export const productBarcodes = pgTable(
  "product_barcodes",
  {
    id: id(),
    variantId: uuid("variant_id").notNull().references(() => productVariants.id, { onDelete: "cascade" }),
    code: text("code").notNull().unique(),
    symbology: text("symbology", { enum: ["CODE128", "EAN13", "QR"] }).notNull().default("CODE128"),
    isPrimary: boolean("is_primary").notNull().default(false),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("product_barcodes_variant_idx").on(t.variantId)],
);

export const stockBatches = pgTable(
  "stock_batches",
  {
    id: id(),
    variantId: uuid("variant_id").notNull().references(() => productVariants.id, { onDelete: "cascade" }),
    warehouseId: uuid("warehouse_id").notNull().references(() => warehouses.id, { onDelete: "cascade" }),
    locationId: uuid("location_id"),
    batchNumber: text("batch_number").notNull(),
    quantity: integer("quantity").notNull().default(0),
    unitCost: integer("unit_cost"),
    manufacturedAt: ts("manufactured_at"),
    expiresAt: ts("expires_at"),
    receivedAt: ts("received_at").notNull().defaultNow(),
    referenceType: text("reference_type"),
    referenceId: text("reference_id"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("stock_batches_identity_uq").on(t.variantId, t.warehouseId, t.batchNumber), index("stock_batches_expiry_idx").on(t.expiresAt)],
);

export const serialNumbers = pgTable(
  "serial_numbers",
  {
    id: id(),
    variantId: uuid("variant_id").notNull().references(() => productVariants.id, { onDelete: "cascade" }),
    serial: text("serial").notNull(),
    status: text("status", { enum: ["IN_STOCK", "RESERVED", "SOLD", "RETURNED", "DAMAGED", "TRANSFERRED"] }).notNull().default("IN_STOCK"),
    warehouseId: uuid("warehouse_id").references(() => warehouses.id, { onDelete: "set null" }),
    locationId: uuid("location_id"),
    batchId: uuid("batch_id").references(() => stockBatches.id, { onDelete: "set null" }),
    orderId: uuid("order_id"),
    receivedAt: ts("received_at"),
    soldAt: ts("sold_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("serial_numbers_variant_serial_uq").on(t.variantId, t.serial), index("serial_numbers_status_idx").on(t.status, t.warehouseId)],
);

export const pickLists = pgTable(
  "pick_lists",
  {
    id: id(),
    number: text("number").notNull().unique(),
    orderId: uuid("order_id"),
    warehouseId: uuid("warehouse_id").notNull().references(() => warehouses.id, { onDelete: "cascade" }),
    status: text("status", { enum: ["PENDING", "PICKING", "PACKED", "DISPATCHED", "CANCELLED"] }).notNull().default("PENDING"),
    assignedTo: uuid("assigned_to").references(() => users.id, { onDelete: "set null" }),
    packedBy: uuid("packed_by").references(() => users.id, { onDelete: "set null" }),
    dispatchedBy: uuid("dispatched_by").references(() => users.id, { onDelete: "set null" }),
    carrier: text("carrier"),
    trackingNumber: text("tracking_number"),
    note: text("note"),
    createdAt: createdAt(),
    packedAt: ts("packed_at"),
    dispatchedAt: ts("dispatched_at"),
  },
  (t) => [index("pick_lists_order_idx").on(t.orderId), index("pick_lists_status_idx").on(t.status, t.createdAt)],
);

export const pickListItems = pgTable(
  "pick_list_items",
  {
    id: id(),
    pickListId: uuid("pick_list_id").notNull().references(() => pickLists.id, { onDelete: "cascade" }),
    variantId: uuid("variant_id").notNull().references(() => productVariants.id, { onDelete: "cascade" }),
    locationId: uuid("location_id"),
    batchId: uuid("batch_id"),
    serialId: uuid("serial_id"),
    quantity: integer("quantity").notNull(),
    pickedQuantity: integer("picked_quantity").notNull().default(0),
    status: text("status", { enum: ["PENDING", "PICKED", "SHORT", "PACKED"] }).notNull().default("PENDING"),
    createdAt: createdAt(),
  },
  (t) => [index("pick_list_items_list_idx").on(t.pickListId)],
);

export const cycleCounts = pgTable(
  "cycle_counts",
  {
    id: id(),
    number: text("number").notNull().unique(),
    warehouseId: uuid("warehouse_id").notNull().references(() => warehouses.id, { onDelete: "cascade" }),
    type: text("type", { enum: ["SCHEDULED", "RANDOM", "LOCATION", "BARCODE"] }).notNull().default("SCHEDULED"),
    status: text("status", { enum: ["DRAFT", "COUNTING", "PENDING_APPROVAL", "APPROVED", "CANCELLED"] }).notNull().default("DRAFT"),
    locationId: uuid("location_id"),
    scheduledAt: ts("scheduled_at"),
    startedAt: ts("started_at"),
    submittedAt: ts("submitted_at"),
    approvedAt: ts("approved_at"),
    approvedBy: uuid("approved_by").references(() => users.id, { onDelete: "set null" }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    note: text("note"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("cycle_counts_wh_status_idx").on(t.warehouseId, t.status)],
);

export const cycleCountLines = pgTable(
  "cycle_count_lines",
  {
    id: id(),
    cycleCountId: uuid("cycle_count_id").notNull().references(() => cycleCounts.id, { onDelete: "cascade" }),
    variantId: uuid("variant_id").notNull().references(() => productVariants.id, { onDelete: "cascade" }),
    locationId: uuid("location_id"),
    batchId: uuid("batch_id"),
    expectedQuantity: integer("expected_quantity").notNull(),
    countedQuantity: integer("counted_quantity"),
    variance: integer("variance"),
    reason: text("reason"),
    countedBy: uuid("counted_by").references(() => users.id, { onDelete: "set null" }),
    countedAt: ts("counted_at"),
    createdAt: createdAt(),
  },
  (t) => [index("cycle_count_lines_count_idx").on(t.cycleCountId)],
);

export const stockAvailabilityAlerts = pgTable(
  "stock_availability_alerts",
  {
    id: id(),
    variantId: uuid("variant_id").notNull().references(() => productVariants.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    email: text("email"),
    phone: text("phone"),
    channel: text("channel", { enum: ["EMAIL", "WHATSAPP"] }).notNull().default("EMAIL"),
    status: text("status", { enum: ["ACTIVE", "NOTIFIED", "CANCELLED"] }).notNull().default("ACTIVE"),
    notifiedAt: ts("notified_at"),
    createdAt: createdAt(),
  },
  (t) => [index("availability_alerts_variant_idx").on(t.variantId, t.status), index("availability_alerts_user_idx").on(t.userId)],
);

export const reorderRules = pgTable(
  "reorder_rules",
  {
    id: id(),
    variantId: uuid("variant_id").notNull().references(() => productVariants.id, { onDelete: "cascade" }),
    warehouseId: uuid("warehouse_id").references(() => warehouses.id, { onDelete: "cascade" }),
    reorderPoint: integer("reorder_point").notNull().default(5),
    safetyStock: integer("safety_stock").notNull().default(0),
    reorderQuantity: integer("reorder_quantity").notNull().default(20),
    maxStock: integer("max_stock"),
    leadTimeDays: integer("lead_time_days"),
    isActive: boolean("is_active").notNull().default(true),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("reorder_rules_variant_wh_uq").on(t.variantId, t.warehouseId)],
);

/* ─────────────────────────── AI advisory records ─────────────────────────── */

export const aiRecommendations = pgTable(
  "ai_recommendations",
  {
    id: id(),
    domain: text("domain", { enum: ["INVENTORY", "SALES", "RISK", "PRICING", "CRM"] }).notNull(),
    kind: text("kind").notNull(),
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    title: text("title").notNull(),
    summary: text("summary").notNull(),
    recommendation: jsonb("recommendation").$type<Record<string, unknown>>().notNull().default({}),
    /** 0–10000 basis points. Statistical confidence, not certainty. */
    confidenceBps: integer("confidence_bps").notNull().default(0),
    status: text("status", { enum: ["PENDING", "ACCEPTED", "EDITED", "REJECTED", "EXPIRED"] }).notNull().default("PENDING"),
    decidedBy: uuid("decided_by").references(() => users.id, { onDelete: "set null" }),
    decidedAt: ts("decided_at"),
    decisionNote: text("decision_note"),
    expiresAt: ts("expires_at"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("ai_recommendations_domain_status_idx").on(t.domain, t.status, t.createdAt), index("ai_recommendations_entity_idx").on(t.entityType, t.entityId)],
);

export const riskAssessments = pgTable(
  "risk_assessments",
  {
    id: id(),
    subjectType: text("subject_type", { enum: ["ORDER", "PAYMENT", "CUSTOMER", "STAFF", "REFUND"] }).notNull(),
    subjectId: text("subject_id").notNull(),
    scoreBps: integer("score_bps").notNull(),
    level: text("level", { enum: ["LOW", "MEDIUM", "HIGH"] }).notNull().default("LOW"),
    signals: jsonb("signals").$type<{ code: string; detail: string; weightBps: number }[]>().notNull().default([]),
    explanation: text("explanation").notNull(),
    requiresHumanReview: boolean("requires_human_review").notNull().default(true),
    reviewedBy: uuid("reviewed_by").references(() => users.id, { onDelete: "set null" }),
    reviewedAt: ts("reviewed_at"),
    outcome: text("outcome", { enum: ["OPEN", "CLEARED", "ESCALATED"] }).notNull().default("OPEN"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("risk_assessments_subject_uq").on(t.subjectType, t.subjectId), index("risk_assessments_level_idx").on(t.level, t.createdAt)],
);

export const pricingRecommendations = pgTable(
  "pricing_recommendations",
  {
    id: id(),
    variantId: uuid("variant_id").notNull().references(() => productVariants.id, { onDelete: "cascade" }),
    currentPrice: integer("current_price").notNull(),
    suggestedPrice: integer("suggested_price"),
    unitCost: integer("unit_cost"),
    currentMarginBps: integer("current_margin_bps"),
    suggestedMarginBps: integer("suggested_margin_bps"),
    reason: text("reason").notNull(),
    evidence: jsonb("evidence").$type<Record<string, unknown>>().notNull().default({}),
    status: text("status", { enum: ["PENDING", "ACCEPTED", "EDITED", "REJECTED"] }).notNull().default("PENDING"),
    decidedBy: uuid("decided_by").references(() => users.id, { onDelete: "set null" }),
    decidedAt: ts("decided_at"),
    createdAt: createdAt(),
  },
  (t) => [index("pricing_recommendations_variant_idx").on(t.variantId, t.createdAt)],
);

/* ═══════════════════════ Unified CRM, credit & demand expansion ═══════════════════════ */

/** A person known through an account, guest checkout, WhatsApp or an authorised import. */
export const customerContacts = pgTable(
  "customer_contacts",
  {
    id: id(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    email: text("email"),
    phone: text("phone"),
    whatsappPhone: text("whatsapp_phone"),
    source: text("source", { enum: ["REGISTERED", "GUEST_ORDER", "WHATSAPP", "IMPORT", "MANUAL"] }).notNull().default("MANUAL"),
    status: text("status", { enum: ["ACTIVE", "MERGED", "ARCHIVED"] }).notNull().default("ACTIVE"),
    emailVerifiedAt: ts("email_verified_at"),
    phoneVerifiedAt: ts("phone_verified_at"),
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
    notes: text("notes"),
    marketingOptIn: boolean("marketing_opt_in").notNull().default(false),
    whatsappOptIn: boolean("whatsapp_opt_in").notNull().default(false),
    firstSeenAt: ts("first_seen_at").notNull().defaultNow(),
    lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
    mergedIntoId: uuid("merged_into_id").references((): AnyPgColumn => customerContacts.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("customer_contacts_user_uq").on(t.userId),
    index("customer_contacts_email_idx").on(sql`lower(${t.email})`),
    index("customer_contacts_phone_idx").on(t.phone),
    index("customer_contacts_status_idx").on(t.status, t.lastSeenAt),
  ],
);

/** Reviewable identity candidates. Approval is required before combining two contacts. */
export const customerIdentityLinks = pgTable(
  "customer_identity_links",
  {
    id: id(),
    primaryContactId: uuid("primary_contact_id").notNull().references(() => customerContacts.id, { onDelete: "cascade" }),
    secondaryContactId: uuid("secondary_contact_id").notNull().references(() => customerContacts.id, { onDelete: "cascade" }),
    status: text("status", { enum: ["PENDING", "APPROVED", "REJECTED"] }).notNull().default("PENDING"),
    confidenceBps: integer("confidence_bps").notNull().default(0),
    reason: text("reason").notNull(),
    evidence: jsonb("evidence").$type<Record<string, unknown>>().notNull().default({}),
    requestedBy: uuid("requested_by").references(() => users.id, { onDelete: "set null" }),
    reviewedBy: uuid("reviewed_by").references(() => users.id, { onDelete: "set null" }),
    reviewedAt: ts("reviewed_at"),
    decisionNote: text("decision_note"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("customer_identity_pair_uq").on(t.primaryContactId, t.secondaryContactId),
    index("customer_identity_status_idx").on(t.status, t.createdAt),
    check("customer_identity_distinct", sql`${t.primaryContactId} <> ${t.secondaryContactId}`),
  ],
);

/** Customer-facing and staff-only CRM activity. Derived records keep their source references. */
export const customerTimelineEvents = pgTable(
  "customer_timeline_events",
  {
    id: id(),
    contactId: uuid("contact_id").references(() => customerContacts.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    type: text("type", { enum: ["ORDER", "PURCHASE", "PAYMENT", "REFUND", "SUPPORT", "NOTE", "LOYALTY", "REFERRAL", "CREDIT", "PRODUCT_REQUEST", "CAMPAIGN", "IDENTITY", "IMPORT", "OTHER"] }).notNull().default("OTHER"),
    title: text("title").notNull(),
    description: text("description"),
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    occurredAt: ts("occurred_at").notNull().defaultNow(),
  },
  (t) => [index("customer_timeline_contact_idx").on(t.contactId, t.occurredAt), index("customer_timeline_user_idx").on(t.userId, t.occurredAt)],
);

export const customerImportBatches = pgTable(
  "customer_import_batches",
  {
    id: id(),
    fileName: text("file_name").notNull(),
    status: text("status", { enum: ["PREVIEW", "COMPLETED", "FAILED"] }).notNull().default("PREVIEW"),
    totalRows: integer("total_rows").notNull().default(0),
    createdRows: integer("created_rows").notNull().default(0),
    skippedRows: integer("skipped_rows").notNull().default(0),
    errorRows: integer("error_rows").notNull().default(0),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    completedAt: ts("completed_at"),
  },
  (t) => [index("customer_imports_created_idx").on(t.createdAt)],
);

export const customerImportRows = pgTable(
  "customer_import_rows",
  {
    id: id(),
    batchId: uuid("batch_id").notNull().references(() => customerImportBatches.id, { onDelete: "cascade" }),
    rowNumber: integer("row_number").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    status: text("status", { enum: ["VALID", "CREATED", "SKIPPED", "ERROR"] }).notNull(),
    error: text("error"),
    contactId: uuid("contact_id").references(() => customerContacts.id, { onDelete: "set null" }),
  },
  (t) => [index("customer_import_rows_batch_idx").on(t.batchId, t.rowNumber)],
);

/** Staff-approved credit facility. The immutable customer ledger remains the balance authority. */
export const customerCreditProfiles = pgTable("customer_credit_profiles", {
  customerId: uuid("customer_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  status: text("status", { enum: ["DISABLED", "PENDING", "APPROVED", "SUSPENDED"] }).notNull().default("DISABLED"),
  creditLimit: bigint("credit_limit", { mode: "number" }).notNull().default(0),
  currency: text("currency").notNull().default("NGN"),
  paymentTermsDays: integer("payment_terms_days").notNull().default(0),
  approvedBy: uuid("approved_by").references(() => users.id, { onDelete: "set null" }),
  approvedAt: ts("approved_at"),
  riskNote: text("risk_note"),
  updatedAt: updatedAt(),
});

export const customerCreditLimitRequests = pgTable(
  "customer_credit_limit_requests",
  {
    id: id(),
    customerId: uuid("customer_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    currentLimit: bigint("current_limit", { mode: "number" }).notNull().default(0),
    requestedLimit: bigint("requested_limit", { mode: "number" }).notNull(),
    requestedTermsDays: integer("requested_terms_days").notNull().default(0),
    reason: text("reason").notNull(),
    status: text("status", { enum: ["PENDING", "APPROVED", "REJECTED", "CANCELLED"] }).notNull().default("PENDING"),
    requestedBy: uuid("requested_by").references(() => users.id, { onDelete: "set null" }),
    reviewedBy: uuid("reviewed_by").references(() => users.id, { onDelete: "set null" }),
    reviewedAt: ts("reviewed_at"),
    decisionNote: text("decision_note"),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    createdAt: createdAt(),
  },
  (t) => [index("credit_limit_requests_status_idx").on(t.status, t.createdAt), index("credit_limit_requests_customer_idx").on(t.customerId, t.createdAt)],
);

export const loyaltyRules = pgTable("loyalty_rules", {
  id: id(),
  name: text("name").notNull(),
  isActive: boolean("is_active").notNull().default(true),
  /** Minor units of eligible completed spend required for one point (NGN by default). */
  spendPerPoint: bigint("spend_per_point", { mode: "number" }).notNull().default(10_000),
  minOrderTotal: bigint("min_order_total", { mode: "number" }).notNull().default(0),
  /** One point is worth this many minor units when redeemed, subject to maxRedeemBps. */
  pointValueMinor: bigint("point_value_minor", { mode: "number" }).notNull().default(100),
  maxRedeemBps: integer("max_redeem_bps").notNull().default(2_000),
  eligibleSources: text("eligible_sources").array().notNull().default(sql`'{WEB,AI,POS,WHATSAPP}'::text[]`),
  referralRewardPoints: integer("referral_reward_points").notNull().default(0),
  referralMinOrderTotal: bigint("referral_min_order_total", { mode: "number" }).notNull().default(0),
  pointsExpiryDays: integer("points_expiry_days"),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const loyaltyAccounts = pgTable("loyalty_accounts", {
  customerId: uuid("customer_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  pointsBalance: bigint("points_balance", { mode: "number" }).notNull().default(0),
  lifetimeEarned: bigint("lifetime_earned", { mode: "number" }).notNull().default(0),
  lifetimeRedeemed: bigint("lifetime_redeemed", { mode: "number" }).notNull().default(0),
  tier: text("tier").notNull().default("MEMBER"),
  version: integer("version").notNull().default(0),
  updatedAt: updatedAt(),
});

/** Immutable points ledger. Positive points credit the customer; negative points redeem/reverse. */
export const loyaltyLedger = pgTable(
  "loyalty_ledger",
  {
    id: id(),
    customerId: uuid("customer_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    type: text("type", { enum: ["EARN", "REDEEM", "REVERSAL", "ADJUSTMENT", "EXPIRY"] }).notNull(),
    points: bigint("points", { mode: "number" }).notNull(),
    balanceAfter: bigint("balance_after", { mode: "number" }).notNull(),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "restrict" }),
    refundId: uuid("refund_id").references(() => refunds.id, { onDelete: "restrict" }),
    reversalOfId: uuid("reversal_of_id").references((): AnyPgColumn => loyaltyLedger.id, { onDelete: "restrict" }),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    reason: text("reason"),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    expiresAt: ts("expires_at"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    index("loyalty_ledger_customer_idx").on(t.customerId, t.createdAt),
    index("loyalty_ledger_order_idx").on(t.orderId),
    check("loyalty_points_nonzero", sql`${t.points} <> 0`),
  ],
);

export const referralCodes = pgTable("referral_codes", {
  id: id(),
  code: text("code").notNull().unique(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: createdAt(),
});

export const referralClaims = pgTable(
  "referral_claims",
  {
    id: id(),
    codeId: uuid("code_id").notNull().references(() => referralCodes.id, { onDelete: "restrict" }),
    referrerId: uuid("referrer_id").notNull().references(() => users.id, { onDelete: "restrict" }),
    referredUserId: uuid("referred_user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
    referredOrderId: uuid("referred_order_id").references(() => orders.id, { onDelete: "set null" }),
    status: text("status", { enum: ["PENDING", "QUALIFIED", "REWARDED", "REJECTED"] }).notNull().default("PENDING"),
    rewardPoints: integer("reward_points").notNull().default(0),
    rejectionReason: text("rejection_reason"),
    qualifiedAt: ts("qualified_at"),
    rewardedAt: ts("rewarded_at"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("referral_claims_referred_user_uq").on(t.referredUserId),
    index("referral_claims_referrer_idx").on(t.referrerId, t.createdAt),
    check("referral_no_self", sql`${t.referrerId} <> ${t.referredUserId}`),
  ],
);

/** A customer request for a product AVALON does not currently stock. */
export const productRequests = pgTable(
  "product_requests",
  {
    id: id(),
    requestNumber: text("request_number").notNull().unique(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    contactId: uuid("contact_id").references(() => customerContacts.id, { onDelete: "set null" }),
    customerName: text("customer_name").notNull(),
    email: text("email"),
    phone: text("phone"),
    productName: text("product_name").notNull(),
    description: text("description"),
    categoryId: uuid("category_id").references(() => categories.id, { onDelete: "set null" }),
    brandId: uuid("brand_id").references(() => brands.id, { onDelete: "set null" }),
    subBrandId: uuid("sub_brand_id").references(() => subBrands.id, { onDelete: "set null" }),
    modelNumber: text("model_number"),
    /** Customer-stated device compatibility, e.g. "iPhone 11 / 11 Pro". */
    compatibility: text("compatibility"),
    specifications: text("specifications"),
    referenceImageUrl: text("reference_image_url"),
    productLink: text("product_link"),
    instructions: text("instructions"),
    /** Set while the request lives in a shopping cart; cleared when attached to an order at checkout. */
    cartId: uuid("cart_id").references(() => carts.id, { onDelete: "set null" }),
    quantity: integer("quantity").notNull().default(1),
    budgetMinor: bigint("budget_minor", { mode: "number" }),
    currency: text("currency").notNull().default("NGN"),
    status: text("status", {
      enum: [
        "REQUESTED",
        "REVIEWING",
        "SOURCING",
        "QUOTATION_READY",
        "AWAITING_APPROVAL",
        "APPROVED",
        "ADDED_TO_ORDER",
        "ORDERED",
        "PARTIALLY_SOURCED",
        "LISTED",
        "NOTIFIED",
        "FULFILLED",
        "UNAVAILABLE",
        "REJECTED",
        "CANCELLED",
      ],
    })
      .notNull()
      .default("REQUESTED"),
    source: text("source", { enum: ["WEB", "WHATSAPP", "ADMIN"] }).notNull().default("WEB"),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
    assignedTo: uuid("assigned_to").references(() => users.id, { onDelete: "set null" }),
    supplierId: uuid("supplier_id").references(() => suppliers.id, { onDelete: "set null" }),
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    purchaseOrderId: uuid("purchase_order_id").references(() => purchaseOrders.id, { onDelete: "set null" }),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
    expectedAt: ts("expected_at"),
    staffNote: text("staff_note"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("product_requests_status_idx").on(t.status, t.createdAt),
    index("product_requests_customer_idx").on(t.userId, t.createdAt),
    index("product_requests_order_idx").on(t.orderId),
    index("product_requests_cart_idx").on(t.cartId),
    index("product_requests_brand_idx").on(t.brandId, t.subBrandId),
  ],
);

export const productRequestEvents = pgTable(
  "product_request_events",
  {
    id: id(),
    requestId: uuid("request_id").notNull().references(() => productRequests.id, { onDelete: "cascade" }),
    fromStatus: text("from_status"),
    toStatus: text("to_status").notNull(),
    note: text("note"),
    isCustomerVisible: boolean("is_customer_visible").notNull().default(true),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("product_request_events_request_idx").on(t.requestId, t.createdAt)],
);

/**
 * An administrator's priced offer for a requested product. Versions are immutable once
 * superseded: revising creates a new version so approval history is never rewritten.
 * Internal cost and supplier fields are private to staff and never rendered for customers.
 */
export const quotations = pgTable(
  "quotations",
  {
    id: id(),
    requestId: uuid("request_id")
      .notNull()
      .references(() => productRequests.id, { onDelete: "cascade" }),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
    version: integer("version").notNull().default(1),
    status: quotationStatus("status").notNull().default("DRAFT"),
    currency: text("currency").notNull().default("NGN"),
    /** Sum of quoted line totals, integer minor units. */
    subtotalMinor: bigint("subtotal_minor", { mode: "number" }).notNull().default(0),
    /** Approved additional charges (sourcing/delivery), integer minor units. */
    chargesMinor: bigint("charges_minor", { mode: "number" }).notNull().default(0),
    totalMinor: bigint("total_minor", { mode: "number" }).notNull().default(0),
    /** Internal — never shown to customers. */
    supplierName: text("supplier_name"),
    supplierContact: text("supplier_contact"),
    internalNote: text("internal_note"),
    customerNote: text("customer_note"),
    estimatedAvailability: text("estimated_availability"),
    sourcingTimeframe: text("sourcing_timeframe"),
    /** How approval was obtained: the customer's decision or a permissioned admin override. */
    approvalMethod: text("approval_method", { enum: ["CUSTOMER", "ADMIN_OVERRIDE"] }),
    overrideReason: text("override_reason"),
    overriddenBy: uuid("overridden_by").references(() => users.id, { onDelete: "set null" }),
    overriddenAt: ts("overridden_at"),
    decidedBy: uuid("decided_by").references(() => users.id, { onDelete: "set null" }),
    decidedAt: ts("decided_at"),
    submittedAt: ts("submitted_at"),
    addedToOrderAt: ts("added_to_order_at"),
    addedBy: uuid("added_by").references(() => users.id, { onDelete: "set null" }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("quotations_request_version_uq").on(t.requestId, t.version),
    index("quotations_order_idx").on(t.orderId),
    index("quotations_status_idx").on(t.status, t.createdAt),
  ],
);

/** One priced line inside a quotation. `internalCostMinor`/`supplierName` are staff-only. */
export const quotationItems = pgTable(
  "quotation_items",
  {
    id: id(),
    quotationId: uuid("quotation_id")
      .notNull()
      .references(() => quotations.id, { onDelete: "cascade" }),
    productName: text("product_name").notNull(),
    description: text("description"),
    brandId: uuid("brand_id").references(() => brands.id, { onDelete: "set null" }),
    subBrandId: uuid("sub_brand_id").references(() => subBrands.id, { onDelete: "set null" }),
    modelNumber: text("model_number"),
    compatibility: text("compatibility"),
    requestedQty: integer("requested_qty").notNull().default(1),
    quotedQty: integer("quoted_qty").notNull().default(1),
    /** Selling price per unit shown to the customer, integer minor units. */
    unitPriceMinor: bigint("unit_price_minor", { mode: "number" }).notNull(),
    lineTotalMinor: bigint("line_total_minor", { mode: "number" }).notNull(),
    /** Internal purchase cost — never exposed to customers. */
    internalCostMinor: bigint("internal_cost_minor", { mode: "number" }),
    /** Internal supplier reference — never exposed to customers. */
    supplierSku: text("supplier_sku"),
    /** Set once the sourced product exists in the catalogue. */
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    variantId: uuid("variant_id").references(() => productVariants.id, { onDelete: "set null" }),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("quotation_items_quotation_idx").on(t.quotationId)],
);

/**
 * Financial adjustments applied to an order after checkout (approved quotation additions,
 * discounts, credits). Every adjustment is auditable and money is integer minor units.
 */
export const orderAdjustments = pgTable(
  "order_adjustments",
  {
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    type: text("type", { enum: ["QUOTATION_ADD", "DISCOUNT", "CREDIT", "WRITE_OFF", "OTHER"] }).notNull(),
    /** Signed effect on the order total in order currency; positive increases the total. */
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    currency: text("currency").notNull().default("NGN"),
    quotationId: uuid("quotation_id").references(() => quotations.id, { onDelete: "set null" }),
    description: text("description"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("order_adjustments_order_idx").on(t.orderId),
    // One adjustment per quotation — a retried "add to order" can never charge twice.
    uniqueIndex("order_adjustments_quotation_uq").on(t.quotationId),
  ],
);

export const purchaseRequisitions = pgTable(
  "purchase_requisitions",
  {
    id: id(),
    number: text("number").notNull().unique(),
    status: text("status", { enum: ["DRAFT", "SUBMITTED", "APPROVED", "REJECTED", "CONVERTED", "CANCELLED"] }).notNull().default("DRAFT"),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
    warehouseId: uuid("warehouse_id").references(() => warehouses.id, { onDelete: "set null" }),
    supplierId: uuid("supplier_id").references(() => suppliers.id, { onDelete: "set null" }),
    neededBy: ts("needed_by"),
    notes: text("notes"),
    requestedBy: uuid("requested_by").references(() => users.id, { onDelete: "set null" }),
    submittedAt: ts("submitted_at"),
    approvedBy: uuid("approved_by").references(() => users.id, { onDelete: "set null" }),
    approvedAt: ts("approved_at"),
    rejectedReason: text("rejected_reason"),
    purchaseOrderId: uuid("purchase_order_id").references(() => purchaseOrders.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("purchase_requisitions_status_idx").on(t.status, t.createdAt)],
);

export const purchaseRequisitionItems = pgTable(
  "purchase_requisition_items",
  {
    id: id(),
    requisitionId: uuid("requisition_id").notNull().references(() => purchaseRequisitions.id, { onDelete: "cascade" }),
    variantId: uuid("variant_id").references(() => productVariants.id, { onDelete: "set null" }),
    description: text("description").notNull(),
    quantity: integer("quantity").notNull(),
    estimatedUnitCost: bigint("estimated_unit_cost", { mode: "number" }).notNull().default(0),
    supplierId: uuid("supplier_id").references(() => suppliers.id, { onDelete: "set null" }),
    productRequestId: uuid("product_request_id").references(() => productRequests.id, { onDelete: "set null" }),
  },
  (t) => [index("purchase_requisition_items_req_idx").on(t.requisitionId), check("purchase_requisition_qty_positive", sql`${t.quantity} > 0`)],
);

/** Moderated product questions; only PUBLISHED rows are visible on the storefront. */
export const productQuestions = pgTable(
  "product_questions",
  {
    id: id(),
    productId: uuid("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    contactId: uuid("contact_id").references(() => customerContacts.id, { onDelete: "set null" }),
    authorName: text("author_name").notNull(),
    email: text("email"),
    question: text("question").notNull(),
    answer: text("answer"),
    status: text("status", { enum: ["PENDING", "PUBLISHED", "REJECTED"] }).notNull().default("PENDING"),
    isVerifiedPurchase: boolean("is_verified_purchase").notNull().default(false),
    answeredBy: uuid("answered_by").references(() => users.id, { onDelete: "set null" }),
    answeredAt: ts("answered_at"),
    moderatedBy: uuid("moderated_by").references(() => users.id, { onDelete: "set null" }),
    moderatedAt: ts("moderated_at"),
    moderationNote: text("moderation_note"),
    createdAt: createdAt(),
  },
  (t) => [index("product_questions_product_idx").on(t.productId, t.status, t.createdAt), index("product_questions_status_idx").on(t.status, t.createdAt)],
);

export const supplierPriceHistory = pgTable(
  "supplier_price_history",
  {
    id: id(),
    supplierId: uuid("supplier_id").notNull().references(() => suppliers.id, { onDelete: "cascade" }),
    variantId: uuid("variant_id").notNull().references(() => productVariants.id, { onDelete: "cascade" }),
    unitCost: bigint("unit_cost", { mode: "number" }).notNull(),
    currency: text("currency").notNull().default("NGN"),
    source: text("source", { enum: ["SUPPLIER_PRODUCT", "PURCHASE_ORDER", "SUPPLIER_INVOICE", "MANUAL"] }).notNull(),
    sourceId: text("source_id"),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    recordedAt: ts("recorded_at").notNull().defaultNow(),
  },
  (t) => [index("supplier_price_variant_idx").on(t.variantId, t.recordedAt), index("supplier_price_supplier_idx").on(t.supplierId, t.recordedAt)],
);

/** Staff decisions on researched catalogue images (data/catalogue-research). Nothing reaches the shop until it is approved here. */
export const catalogueImageReviews = pgTable("catalogue_image_reviews", {
  id: id(),
  sku: text("sku").notNull().unique(),
  status: text("status", { enum: ["PENDING", "APPROVED", "REJECTED"] }).notNull().default("PENDING"),
  /** Set when staff made a new version; otherwise the image bundled with the app is used. */
  imageUrl: text("image_url"),
  publicId: text("public_id"),
  title: text("title"),
  specs: text("specs"),
  /** Identifies the bundled image that was reviewed, so a changed one is reviewed again. */
  fingerprint: text("fingerprint"),
  /** The address this workflow added to the product, so a replacement or rejection removes only that image. */
  publishedUrl: text("published_url"),
  /** Staff-matched product in the shop when the SKU does not resolve to a product (or resolves wrongly). Null = fall back to the SKU owner. */
  matchedProductId: uuid("matched_product_id").references(() => products.id, { onDelete: "set null" }),
  /** Staff-edited product name used for display and shop name+category matching instead of the catalogue row's name. Null = catalogue name. */
  nameOverride: text("name_override"),
  note: text("note"),
  reviewedBy: uuid("reviewed_by").references(() => users.id, { onDelete: "set null" }),
  reviewedAt: ts("reviewed_at"),
  createdAt: createdAt(),
});
