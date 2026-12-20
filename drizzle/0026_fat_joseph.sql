CREATE TYPE "public"."payment_state" AS ENUM('UNPAID', 'PARTIALLY_PAID', 'PAID', 'OVERPAID', 'PARTIALLY_REFUNDED', 'REFUNDED');--> statement-breakpoint
CREATE TYPE "public"."quotation_status" AS ENUM('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'SUPERSEDED', 'ADDED', 'CANCELLED');--> statement-breakpoint
ALTER TYPE "public"."order_status" ADD VALUE 'SOURCING' BEFORE 'READY_FOR_DISPATCH';--> statement-breakpoint
ALTER TYPE "public"."order_status" ADD VALUE 'COMPLETED' BEFORE 'CANCELLED';--> statement-breakpoint
ALTER TYPE "public"."order_status" ADD VALUE 'ON_HOLD' BEFORE 'REFUND_REQUESTED';--> statement-breakpoint
CREATE TABLE "order_adjustments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"type" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" text DEFAULT 'NGN' NOT NULL,
	"quotation_id" uuid,
	"description" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quotation_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"quotation_id" uuid NOT NULL,
	"product_name" text NOT NULL,
	"description" text,
	"brand_id" uuid,
	"sub_brand_id" uuid,
	"model_number" text,
	"compatibility" text,
	"requested_qty" integer DEFAULT 1 NOT NULL,
	"quoted_qty" integer DEFAULT 1 NOT NULL,
	"unit_price_minor" bigint NOT NULL,
	"line_total_minor" bigint NOT NULL,
	"internal_cost_minor" bigint,
	"supplier_sku" text,
	"product_id" uuid,
	"variant_id" uuid,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quotations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"order_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"status" "quotation_status" DEFAULT 'DRAFT' NOT NULL,
	"currency" text DEFAULT 'NGN' NOT NULL,
	"subtotal_minor" bigint DEFAULT 0 NOT NULL,
	"charges_minor" bigint DEFAULT 0 NOT NULL,
	"total_minor" bigint DEFAULT 0 NOT NULL,
	"supplier_name" text,
	"supplier_contact" text,
	"internal_note" text,
	"customer_note" text,
	"estimated_availability" text,
	"sourcing_timeframe" text,
	"approval_method" text,
	"override_reason" text,
	"overridden_by" uuid,
	"overridden_at" timestamp with time zone,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"submitted_at" timestamp with time zone,
	"added_to_order_at" timestamp with time zone,
	"added_by" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sub_brands" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"slug" text NOT NULL,
	"description" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "source" text DEFAULT 'CATALOGUE' NOT NULL;--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "quotation_item_id" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "payment_state" "payment_state" DEFAULT 'UNPAID' NOT NULL;--> statement-breakpoint
ALTER TABLE "product_requests" ADD COLUMN "brand_id" uuid;--> statement-breakpoint
ALTER TABLE "product_requests" ADD COLUMN "sub_brand_id" uuid;--> statement-breakpoint
ALTER TABLE "product_requests" ADD COLUMN "model_number" text;--> statement-breakpoint
ALTER TABLE "product_requests" ADD COLUMN "compatibility" text;--> statement-breakpoint
ALTER TABLE "product_requests" ADD COLUMN "specifications" text;--> statement-breakpoint
ALTER TABLE "product_requests" ADD COLUMN "reference_image_url" text;--> statement-breakpoint
ALTER TABLE "product_requests" ADD COLUMN "product_link" text;--> statement-breakpoint
ALTER TABLE "product_requests" ADD COLUMN "instructions" text;--> statement-breakpoint
ALTER TABLE "product_requests" ADD COLUMN "cart_id" uuid;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "sub_brand_id" uuid;--> statement-breakpoint
ALTER TABLE "order_adjustments" ADD CONSTRAINT "order_adjustments_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_adjustments" ADD CONSTRAINT "order_adjustments_quotation_id_quotations_id_fk" FOREIGN KEY ("quotation_id") REFERENCES "public"."quotations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_adjustments" ADD CONSTRAINT "order_adjustments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_items" ADD CONSTRAINT "quotation_items_quotation_id_quotations_id_fk" FOREIGN KEY ("quotation_id") REFERENCES "public"."quotations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_items" ADD CONSTRAINT "quotation_items_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_items" ADD CONSTRAINT "quotation_items_sub_brand_id_sub_brands_id_fk" FOREIGN KEY ("sub_brand_id") REFERENCES "public"."sub_brands"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_items" ADD CONSTRAINT "quotation_items_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_items" ADD CONSTRAINT "quotation_items_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_request_id_product_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."product_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_overridden_by_users_id_fk" FOREIGN KEY ("overridden_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sub_brands" ADD CONSTRAINT "sub_brands_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_adjustments_order_idx" ON "order_adjustments" USING btree ("order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "order_adjustments_quotation_uq" ON "order_adjustments" USING btree ("quotation_id");--> statement-breakpoint
CREATE INDEX "quotation_items_quotation_idx" ON "quotation_items" USING btree ("quotation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "quotations_request_version_uq" ON "quotations" USING btree ("request_id","version");--> statement-breakpoint
CREATE INDEX "quotations_order_idx" ON "quotations" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "quotations_status_idx" ON "quotations" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "sub_brands_brand_name_key_uq" ON "sub_brands" USING btree ("brand_id","name_key");--> statement-breakpoint
CREATE UNIQUE INDEX "sub_brands_brand_slug_uq" ON "sub_brands" USING btree ("brand_id","slug");--> statement-breakpoint
CREATE INDEX "sub_brands_brand_idx" ON "sub_brands" USING btree ("brand_id");--> statement-breakpoint
CREATE INDEX "sub_brands_name_idx" ON "sub_brands" USING btree ("name");--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_quotation_item_id_quotation_items_id_fk" FOREIGN KEY ("quotation_item_id") REFERENCES "public"."quotation_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_requests" ADD CONSTRAINT "product_requests_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_requests" ADD CONSTRAINT "product_requests_sub_brand_id_sub_brands_id_fk" FOREIGN KEY ("sub_brand_id") REFERENCES "public"."sub_brands"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_requests" ADD CONSTRAINT "product_requests_cart_id_carts_id_fk" FOREIGN KEY ("cart_id") REFERENCES "public"."carts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_sub_brand_id_sub_brands_id_fk" FOREIGN KEY ("sub_brand_id") REFERENCES "public"."sub_brands"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "order_items_quotation_item_uq" ON "order_items" USING btree ("quotation_item_id");--> statement-breakpoint
CREATE INDEX "order_items_source_idx" ON "order_items" USING btree ("order_id","source");--> statement-breakpoint
CREATE INDEX "orders_payment_state_idx" ON "orders" USING btree ("payment_state","created_at");--> statement-breakpoint
CREATE INDEX "product_requests_order_idx" ON "product_requests" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "product_requests_cart_idx" ON "product_requests" USING btree ("cart_id");--> statement-breakpoint
CREATE INDEX "product_requests_brand_idx" ON "product_requests" USING btree ("brand_id","sub_brand_id");--> statement-breakpoint
CREATE INDEX "products_sub_brand_idx" ON "products" USING btree ("sub_brand_id");
--> statement-breakpoint
UPDATE orders SET status = CASE status
  WHEN 'AWAITING_PAYMENT' THEN 'PENDING'
  WHEN 'PAID' THEN 'PROCESSING'
  WHEN 'REFUND_REQUESTED' THEN coalesce(
    (SELECT h.to_status::text FROM order_status_history h
      WHERE h.order_id = orders.id
        AND h.to_status IN ('PENDING','PROCESSING','READY_FOR_DISPATCH','SHIPPED','DELIVERED','CANCELLED')
      ORDER BY h.created_at DESC LIMIT 1),
    CASE WHEN paid_at IS NOT NULL THEN 'DELIVERED' ELSE 'CANCELLED' END)::order_status
  WHEN 'REFUNDED' THEN coalesce(
    (SELECT h.to_status::text FROM order_status_history h
      WHERE h.order_id = orders.id
        AND h.to_status IN ('PENDING','PROCESSING','READY_FOR_DISPATCH','SHIPPED','DELIVERED','CANCELLED')
      ORDER BY h.created_at DESC LIMIT 1),
    CASE WHEN paid_at IS NOT NULL THEN 'DELIVERED' ELSE 'CANCELLED' END)::order_status
  ELSE status
END
WHERE status IN ('AWAITING_PAYMENT','PAID','REFUND_REQUESTED','REFUNDED');
--> statement-breakpoint
UPDATE orders o SET payment_state = CASE
  WHEN s.refunded > 0 AND s.paid - s.refunded <= 0 THEN 'REFUNDED'
  WHEN s.refunded > 0 THEN 'PARTIALLY_REFUNDED'
  WHEN s.paid <= 0 THEN 'UNPAID'
  WHEN s.paid < o.total THEN 'PARTIALLY_PAID'
  WHEN s.paid > o.total THEN 'OVERPAID'
  ELSE 'PAID'
END::payment_state
FROM (
  SELECT o2.id,
    CASE
      WHEN coalesce(recv.received_sum, 0) = 0 AND o2.paid_at IS NOT NULL THEN o2.total
      ELSE coalesce(recv.received_sum, 0)
    END AS paid,
    coalesce(refd.refunded_sum, 0) AS refunded
  FROM orders o2
  LEFT JOIN LATERAL (
    SELECT (
      coalesce((SELECT sum(pay.amount) FROM payments pay
        WHERE pay.order_id = o2.id AND pay.status = 'SUCCESS' AND pay.currency = o2.currency), 0)
      + coalesce((SELECT sum(rec.amount) FROM receivable_payments rec
        WHERE rec.order_id = o2.id AND rec.currency = o2.currency
          AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id = rec.order_id AND p.reference = rec.reference AND p.status = 'SUCCESS')), 0)
    )::bigint AS received_sum
  ) recv ON true
  LEFT JOIN LATERAL (
    SELECT coalesce(sum(rf.amount), 0)::bigint AS refunded_sum FROM refunds rf
      WHERE rf.order_id = o2.id AND rf.financial_status = 'PROCESSED'
  ) refd ON true
) s
WHERE o.id = s.id;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION avalon_guard_product_category_name() RETURNS trigger AS $$
DECLARE normalized text;
DECLARE brand_key text;
DECLARE sub_key text;
BEGIN
  normalized := lower(regexp_replace(trim(NEW.name), '[[:space:]]+', ' ', 'g'));
  brand_key := coalesce(NEW.brand_id::text, 'none');
  sub_key := coalesce(NEW.sub_brand_id::text, 'none');
  PERFORM pg_advisory_xact_lock(hashtextextended('product-name:' || NEW.category_id::text || ':' || brand_key || ':' || sub_key || ':' || normalized, 0));
  IF NEW.deleted_at IS NULL AND EXISTS (
    SELECT 1 FROM products p
    WHERE p.category_id = NEW.category_id
      AND p.brand_id IS NOT DISTINCT FROM NEW.brand_id
      AND p.sub_brand_id IS NOT DISTINCT FROM NEW.sub_brand_id
      AND p.deleted_at IS NULL
      AND p.id <> NEW.id
      AND lower(regexp_replace(trim(p.name), '[[:space:]]+', ' ', 'g')) = normalized
  ) THEN
    RAISE EXCEPTION 'product name already exists in category, brand and sub-brand' USING ERRCODE = '23505', CONSTRAINT = 'products_category_brand_normalized_name_uq';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
