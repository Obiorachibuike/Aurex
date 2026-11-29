ALTER TABLE "orders" ADD COLUMN "cashier_id" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_cashier_id_users_id_fk" FOREIGN KEY ("cashier_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_provider_method_consistent" CHECK (("payments"."payment_method" = 'GATEWAY' and "payments"."provider" is not null) or ("payments"."payment_method" <> 'GATEWAY' and "payments"."provider" is null));--> statement-breakpoint
INSERT INTO "permissions" ("key", "description") VALUES
  ('pos.access', 'Access the in-store point of sale'),
  ('pos.checkout', 'Complete and record point-of-sale sales')
ON CONFLICT ("key") DO UPDATE SET "description" = EXCLUDED."description";
--> statement-breakpoint
INSERT INTO "roles" ("key", "name", "description", "is_staff") VALUES
  ('cashier', 'Cashier', 'Creates in-store sales using the shared product catalogue and inventory', true)
ON CONFLICT ("key") DO UPDATE SET "name" = EXCLUDED."name", "description" = EXCLUDED."description", "is_staff" = true;
--> statement-breakpoint
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "roles" r
CROSS JOIN "permissions" p
WHERE r."key" IN ('cashier', 'sales_manager', 'store_manager', 'admin', 'super_admin')
  AND p."key" IN ('admin.access', 'pos.access', 'pos.checkout')
ON CONFLICT ("role_id", "permission_id") DO NOTHING;
