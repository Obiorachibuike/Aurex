CREATE TABLE "location_stock" (
	"location_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"batch_id" uuid,
	"on_hand" integer DEFAULT 0 NOT NULL,
	"reserved" integer DEFAULT 0 NOT NULL,
	"damaged" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "location_stock_location_id_variant_id_pk" PRIMARY KEY("location_id","variant_id")
);
--> statement-breakpoint
CREATE TABLE "stock_availability_alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"variant_id" uuid NOT NULL,
	"user_id" uuid,
	"email" text,
	"phone" text,
	"channel" text DEFAULT 'EMAIL' NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"notified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "customer_profiles" ADD COLUMN "date_of_birth" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD COLUMN "location_id" uuid;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD COLUMN "reference_type" text;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD COLUMN "reference_id" text;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD COLUMN "before_quantity" integer;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD COLUMN "after_quantity" integer;--> statement-breakpoint
ALTER TABLE "whatsapp_consents" ADD COLUMN "marketing_opt_in" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "location_stock" ADD CONSTRAINT "location_stock_location_id_warehouse_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."warehouse_locations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_stock" ADD CONSTRAINT "location_stock_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_stock" ADD CONSTRAINT "location_stock_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_availability_alerts" ADD CONSTRAINT "stock_availability_alerts_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_availability_alerts" ADD CONSTRAINT "stock_availability_alerts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "location_stock_variant_idx" ON "location_stock" USING btree ("variant_id");--> statement-breakpoint
CREATE INDEX "location_stock_wh_idx" ON "location_stock" USING btree ("warehouse_id");--> statement-breakpoint
CREATE INDEX "availability_alerts_variant_idx" ON "stock_availability_alerts" USING btree ("variant_id","status");--> statement-breakpoint
CREATE INDEX "availability_alerts_user_idx" ON "stock_availability_alerts" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "inventory_movements_location_idx" ON "inventory_movements" USING btree ("location_id");