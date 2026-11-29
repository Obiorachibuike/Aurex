ALTER TABLE "payments" ALTER COLUMN "provider" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "pos_idempotency_key" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "payment_method" text DEFAULT 'GATEWAY' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "orders_pos_idempotency_key_uq" ON "orders" USING btree ("pos_idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "product_variants_barcode_lower_uq" ON "product_variants" USING btree (lower("barcode")) WHERE "product_variants"."barcode" is not null and "product_variants"."barcode" <> '';