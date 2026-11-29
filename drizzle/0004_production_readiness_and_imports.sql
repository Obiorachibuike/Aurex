CREATE TYPE "public"."import_batch_status" AS ENUM('PREVIEW', 'PROCESSING', 'COMPLETED', 'FAILED', 'ROLLED_BACK');--> statement-breakpoint
CREATE TYPE "public"."import_duplicate_mode" AS ENUM('SKIP', 'UPDATE', 'FAIL');--> statement-breakpoint
CREATE TYPE "public"."import_execution_mode" AS ENUM('ATOMIC', 'PARTIAL');--> statement-breakpoint
CREATE TYPE "public"."import_row_status" AS ENUM('VALID', 'ERROR', 'CREATED', 'UPDATED', 'SKIPPED', 'ROLLED_BACK');--> statement-breakpoint
CREATE TABLE "product_import_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"file_name" text NOT NULL,
	"file_format" text NOT NULL,
	"file_size" integer NOT NULL,
	"file_hash" text NOT NULL,
	"status" "import_batch_status" DEFAULT 'PREVIEW' NOT NULL,
	"duplicate_mode" "import_duplicate_mode" DEFAULT 'SKIP' NOT NULL,
	"execution_mode" "import_execution_mode" DEFAULT 'ATOMIC' NOT NULL,
	"auto_create_categories" boolean DEFAULT false NOT NULL,
	"auto_create_brands" boolean DEFAULT false NOT NULL,
	"column_mapping" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"total_rows" integer DEFAULT 0 NOT NULL,
	"valid_rows" integer DEFAULT 0 NOT NULL,
	"created_count" integer DEFAULT 0 NOT NULL,
	"updated_count" integer DEFAULT 0 NOT NULL,
	"skipped_count" integer DEFAULT 0 NOT NULL,
	"error_count" integer DEFAULT 0 NOT NULL,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error_summary" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"actor_id" uuid,
	"rolled_back_by" uuid,
	"completed_at" timestamp with time zone,
	"rolled_back_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "product_import_rows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_id" uuid NOT NULL,
	"row_number" integer NOT NULL,
	"status" "import_row_status" DEFAULT 'VALID' NOT NULL,
	"action" text DEFAULT 'CREATE' NOT NULL,
	"sku" text,
	"barcode" text,
	"product_name" text,
	"raw_data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"normalized_data" jsonb,
	"issues" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"product_id" uuid,
	"variant_id" uuid,
	"previous_snapshot" jsonb,
	"stock_delta" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "product_import_batches" ADD CONSTRAINT "product_import_batches_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_import_batches" ADD CONSTRAINT "product_import_batches_rolled_back_by_users_id_fk" FOREIGN KEY ("rolled_back_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_import_rows" ADD CONSTRAINT "product_import_rows_batch_id_product_import_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."product_import_batches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_import_rows" ADD CONSTRAINT "product_import_rows_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_import_rows" ADD CONSTRAINT "product_import_rows_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "import_batches_status_idx" ON "product_import_batches" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "import_batches_actor_idx" ON "product_import_batches" USING btree ("actor_id");--> statement-breakpoint
CREATE INDEX "import_rows_batch_idx" ON "product_import_rows" USING btree ("batch_id","row_number");--> statement-breakpoint
CREATE INDEX "import_rows_status_idx" ON "product_import_rows" USING btree ("batch_id","status");--> statement-breakpoint
UPDATE "orders" SET "conversation_id" = NULL WHERE "conversation_id" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "ai_conversations" ac WHERE ac."id" = "orders"."conversation_id");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_conversation_id_ai_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."ai_conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "orders_conversation_idx" ON "orders" USING btree ("conversation_id");--> statement-breakpoint
CREATE INDEX "orders_source_idx" ON "orders" USING btree ("source","created_at");--> statement-breakpoint
INSERT INTO "permissions" ("key", "description") VALUES
  ('admin.access', 'Access the administration dashboard'),
  ('products.manage', 'Create, edit and archive products, categories, brands and devices'),
  ('inventory.manage', 'Adjust stock levels and view inventory reports'),
  ('orders.view', 'View all customer orders'),
  ('orders.manage', 'Update order fulfilment status and cancellations'),
  ('payments.manage', 'Verify payments and process refunds'),
  ('customers.view', 'View customer accounts'),
  ('customers.manage', 'Manage customers, customer groups and wholesale approvals'),
  ('marketing.manage', 'Manage coupons, discounts and reviews'),
  ('support.manage', 'Handle support tickets and escalated conversations'),
  ('ai.manage', 'Configure the AI assistant and knowledge base'),
  ('settings.manage', 'Change store, payment, shipping and tax configuration'),
  ('audit.view', 'View audit logs'),
  ('staff.manage', 'Assign staff roles'),
  ('pos.access', 'Access the in-store point of sale'),
  ('pos.checkout', 'Complete and record point-of-sale sales')
ON CONFLICT ("key") DO UPDATE SET "description" = EXCLUDED."description";--> statement-breakpoint
INSERT INTO "roles" ("key", "name", "description", "is_staff") VALUES
  ('customer', 'Customer', 'Retail customer', false),
  ('wholesale_customer', 'Wholesale customer', 'Approved wholesale buyer', false),
  ('support_agent', 'Customer Support', 'Handles customer service, orders and escalations', true),
  ('cashier', 'Cashier', 'Creates in-store sales using the shared product catalogue and inventory', true),
  ('inventory_manager', 'Inventory manager', 'Manages catalogue and stock', true),
  ('warehouse_staff', 'Warehouse staff', 'Handles stock receiving, picking and warehouse operations', true),
  ('sales_manager', 'Sales manager', 'Manages orders, customers and sales performance', true),
  ('marketing_manager', 'Marketing manager', 'Manages campaigns, coupons and customer engagement', true),
  ('finance_staff', 'Finance staff', 'Views payments, refunds and financial reports', true),
  ('store_manager', 'Store manager', 'Manages day-to-day store operations', true),
  ('admin', 'Administrator', 'Full store management', true),
  ('super_admin', 'Super administrator', 'Unrestricted access including staff roles', true)
ON CONFLICT ("key") DO UPDATE SET
  "name" = EXCLUDED."name",
  "description" = EXCLUDED."description",
  "is_staff" = EXCLUDED."is_staff";--> statement-breakpoint
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "roles" r
JOIN "permissions" p ON (
  (r."key" = 'support_agent' AND p."key" IN ('admin.access', 'orders.view', 'customers.view', 'support.manage')) OR
  (r."key" = 'cashier' AND p."key" IN ('admin.access', 'pos.access', 'pos.checkout')) OR
  (r."key" = 'inventory_manager' AND p."key" IN ('admin.access', 'products.manage', 'inventory.manage', 'orders.view')) OR
  (r."key" = 'warehouse_staff' AND p."key" IN ('admin.access', 'inventory.manage', 'orders.view')) OR
  (r."key" = 'sales_manager' AND p."key" IN ('admin.access', 'orders.view', 'orders.manage', 'customers.view', 'customers.manage', 'payments.manage', 'pos.access', 'pos.checkout', 'audit.view')) OR
  (r."key" = 'marketing_manager' AND p."key" IN ('admin.access', 'marketing.manage', 'customers.view', 'ai.manage')) OR
  (r."key" = 'finance_staff' AND p."key" IN ('admin.access', 'orders.view', 'payments.manage', 'audit.view')) OR
  (r."key" = 'store_manager' AND p."key" IN ('admin.access', 'products.manage', 'inventory.manage', 'orders.view', 'orders.manage', 'customers.view', 'customers.manage', 'marketing.manage', 'support.manage', 'ai.manage', 'pos.access', 'pos.checkout', 'audit.view')) OR
  (r."key" = 'admin' AND p."key" <> 'staff.manage') OR
  (r."key" = 'super_admin')
)
ON CONFLICT DO NOTHING;