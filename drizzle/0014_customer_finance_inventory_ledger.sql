ALTER TYPE "public"."inventory_movement_type" ADD VALUE IF NOT EXISTS 'OPENING_BALANCE';--> statement-breakpoint
ALTER TYPE "public"."inventory_movement_type" ADD VALUE IF NOT EXISTS 'DAMAGE';--> statement-breakpoint
ALTER TYPE "public"."inventory_movement_type" ADD VALUE IF NOT EXISTS 'LOSS';--> statement-breakpoint
ALTER TYPE "public"."inventory_movement_type" ADD VALUE IF NOT EXISTS 'COUNT';--> statement-breakpoint
ALTER TYPE "public"."inventory_movement_type" ADD VALUE IF NOT EXISTS 'CORRECTION';--> statement-breakpoint
ALTER TYPE "public"."inventory_movement_type" ADD VALUE IF NOT EXISTS 'WRITE_OFF';--> statement-breakpoint
CREATE TYPE "public"."customer_ledger_entry_type" AS ENUM('OPENING_BALANCE', 'CHARGE', 'PAYMENT', 'PAYMENT_ALLOCATION', 'CREDIT', 'CREDIT_ALLOCATION', 'REFUND', 'ADJUSTMENT', 'WRITE_OFF', 'REVERSAL');--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "branch_id" uuid;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "old_values" jsonb;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "new_values" jsonb;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "transaction_ref" text;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD COLUMN "product_id" uuid;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD COLUMN "physical_quantity" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD COLUMN "sku" text;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD COLUMN "product_name" text;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD COLUMN "variant_name" text;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD COLUMN "branch_id" uuid;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD COLUMN "transfer_id" uuid;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD COLUMN "counterpart_movement_id" uuid;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD COLUMN "transaction_ref" text;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD COLUMN "unit_cost" integer;--> statement-breakpoint
ALTER TABLE "receivable_payments" ADD COLUMN "currency" text DEFAULT 'NGN' NOT NULL;--> statement-breakpoint
ALTER TABLE "receivable_payments" ADD COLUMN "branch_id" uuid;--> statement-breakpoint
ALTER TABLE "receivable_payments" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "receivable_payments" ADD COLUMN "evidence_url" text;--> statement-breakpoint
ALTER TABLE "receivable_payments" ADD COLUMN "provider" "payment_provider";--> statement-breakpoint
ALTER TABLE "receivable_payments" ADD COLUMN "provider_reference" text;--> statement-breakpoint
ALTER TABLE "receivable_payments" ADD COLUMN "verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "refunds" ADD COLUMN "financial_status" text DEFAULT 'PENDING' NOT NULL;--> statement-breakpoint
ALTER TABLE "refunds" ADD COLUMN "physical_status" text DEFAULT 'NOT_REQUIRED' NOT NULL;--> statement-breakpoint
ALTER TABLE "refunds" ADD COLUMN "branch_id" uuid;--> statement-breakpoint
ALTER TABLE "refunds" ADD COLUMN "return_id" uuid;--> statement-breakpoint
ALTER TABLE "refunds" ADD COLUMN "restocked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "refunds" ADD COLUMN "restocked_by" uuid;--> statement-breakpoint
CREATE TABLE "customer_account_balances" (
	"customer_id" uuid PRIMARY KEY NOT NULL,
	"account_number" text NOT NULL,
	"currency" text DEFAULT 'NGN' NOT NULL,
	"current_balance" bigint DEFAULT 0 NOT NULL,
	"credit_balance" bigint DEFAULT 0 NOT NULL,
	"unallocated_payments" bigint DEFAULT 0 NOT NULL,
	"total_charges" bigint DEFAULT 0 NOT NULL,
	"total_payments" bigint DEFAULT 0 NOT NULL,
	"last_entry_at" timestamp with time zone,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_account_balances_account_number_unique" UNIQUE("account_number")
);
--> statement-breakpoint
CREATE TABLE "customer_ledger_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entry_number" text NOT NULL,
	"customer_id" uuid NOT NULL,
	"branch_id" uuid,
	"type" "customer_ledger_entry_type" NOT NULL,
	"transaction_ref" text NOT NULL,
	"source_type" text NOT NULL,
	"source_id" text NOT NULL,
	"order_id" uuid,
	"payment_id" uuid,
	"refund_id" uuid,
	"journal_entry_id" uuid,
	"allocation_id" uuid,
	"debit" bigint DEFAULT 0 NOT NULL,
	"credit" bigint DEFAULT 0 NOT NULL,
	"balance_after" bigint NOT NULL,
	"currency" text DEFAULT 'NGN' NOT NULL,
	"description" text NOT NULL,
	"reason" text,
	"actor_id" uuid,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"due_at" timestamp with time zone,
	"reversal_of_id" uuid,
	"idempotency_key" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_ledger_entries_entry_number_unique" UNIQUE("entry_number"),
	CONSTRAINT "customer_ledger_entries_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "customer_ledger_non_negative" CHECK ("debit" >= 0 and "credit" >= 0),
	CONSTRAINT "customer_ledger_one_sided" CHECK (("debit" > 0 and "credit" = 0) or ("debit" = 0 and "credit" > 0) or ("debit" = 0 and "credit" = 0))
);
--> statement-breakpoint
CREATE TABLE "customer_ledger_allocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"source_entry_id" uuid NOT NULL,
	"target_entry_id" uuid,
	"kind" text NOT NULL,
	"amount" bigint NOT NULL,
	"transaction_ref" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"actor_id" uuid,
	"reason" text,
	"reversal_of_id" uuid,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_ledger_allocations_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "customer_alloc_amount_nonzero" CHECK ("amount" <> 0)
);
--> statement-breakpoint
CREATE TABLE "customer_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"note" text NOT NULL,
	"actor_id" uuid,
	"branch_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "customer_ledger_reconciliations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid,
	"expected_balance" bigint NOT NULL,
	"cached_balance" bigint NOT NULL,
	"expected_credit" bigint NOT NULL,
	"cached_credit" bigint NOT NULL,
	"expected_unallocated" bigint NOT NULL,
	"cached_unallocated" bigint NOT NULL,
	"status" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"run_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "customer_returns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text NOT NULL,
	"order_id" uuid NOT NULL,
	"customer_id" uuid,
	"refund_id" uuid,
	"exchange_order_id" uuid,
	"branch_id" uuid,
	"warehouse_id" uuid,
	"status" text DEFAULT 'REQUESTED' NOT NULL,
	"reason" text NOT NULL,
	"note" text,
	"requested_by" uuid,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"received_by" uuid,
	"received_at" timestamp with time zone,
	"restocked_by" uuid,
	"restocked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_returns_number_unique" UNIQUE("number")
);
--> statement-breakpoint
CREATE TABLE "customer_return_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"return_id" uuid NOT NULL,
	"order_item_id" uuid,
	"variant_id" uuid,
	"sku" text NOT NULL,
	"product_name" text NOT NULL,
	"quantity" integer NOT NULL,
	"received_quantity" integer DEFAULT 0 NOT NULL,
	"restocked_quantity" integer DEFAULT 0 NOT NULL,
	"damaged_quantity" integer DEFAULT 0 NOT NULL,
	"restock" boolean DEFAULT true NOT NULL,
	"condition" text DEFAULT 'UNOPENED' NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_return_items_qty" CHECK ("quantity" > 0 and "received_quantity" >= 0 and "restocked_quantity" >= 0 and "damaged_quantity" >= 0),
	CONSTRAINT "customer_return_items_received_lte" CHECK ("received_quantity" + "damaged_quantity" <= "quantity")
);
--> statement-breakpoint
CREATE TABLE "inventory_opening_balances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"variant_id" uuid NOT NULL,
	"warehouse_id" uuid,
	"quantity" integer NOT NULL,
	"snapshot_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source" text DEFAULT 'MIGRATION_OPENING_SNAPSHOT' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Preserve existing stock as an honestly-labelled opening snapshot. Historical movements remain
-- untouched; the opening quantity bridges them to current on-hand without inventing new activity.
INSERT INTO "inventory_opening_balances" ("variant_id", "warehouse_id", "quantity", "source")
SELECT
  i."variant_id",
  NULL,
  i."on_hand" - COALESCE(SUM(CASE WHEN m."type" IN ('RESERVE', 'RELEASE') THEN 0 ELSE m."quantity" END), 0),
  'MIGRATION_OPENING_SNAPSHOT'
FROM "inventory" i
LEFT JOIN "inventory_movements" m ON m."variant_id" = i."variant_id"
WHERE NOT EXISTS (
  SELECT 1 FROM "inventory_opening_balances" ob WHERE ob."variant_id" = i."variant_id"
)
GROUP BY i."variant_id", i."on_hand";
--> statement-breakpoint
-- Preserve each warehouse's physical on-hand position as a separate opening snapshot. Branch
-- reconciliation uses these rows; network sellable reconciliation uses the warehouse-less rows.
INSERT INTO "inventory_opening_balances" ("variant_id", "warehouse_id", "quantity", "source")
SELECT
  ws."variant_id",
  ws."warehouse_id",
  ws."on_hand",
  'MIGRATION_WAREHOUSE_OPENING_SNAPSHOT'
FROM "warehouse_stock" ws
WHERE NOT EXISTS (
  SELECT 1 FROM "inventory_opening_balances" ob
  WHERE ob."variant_id" = ws."variant_id" AND ob."warehouse_id" = ws."warehouse_id"
);
--> statement-breakpoint
CREATE TABLE "inventory_reconciliation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope" text DEFAULT 'NETWORK' NOT NULL,
	"branch_id" uuid,
	"status" text NOT NULL,
	"variants_checked" integer DEFAULT 0 NOT NULL,
	"discrepancy_count" integer DEFAULT 0 NOT NULL,
	"incomplete_count" integer DEFAULT 0 NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"run_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventory_reconciliation_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"warehouse_id" uuid,
	"expected_quantity" integer NOT NULL,
	"actual_quantity" integer NOT NULL,
	"movement_quantity" integer NOT NULL,
	"opening_quantity" integer NOT NULL,
	"difference" integer NOT NULL,
	"status" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "customer_ledger_customer_idx" ON "customer_ledger_entries" USING btree ("customer_id","occurred_at");--> statement-breakpoint
CREATE INDEX "customer_ledger_branch_idx" ON "customer_ledger_entries" USING btree ("branch_id","occurred_at");--> statement-breakpoint
CREATE INDEX "customer_ledger_transaction_idx" ON "customer_ledger_entries" USING btree ("transaction_ref");--> statement-breakpoint
CREATE INDEX "customer_ledger_source_idx" ON "customer_ledger_entries" USING btree ("source_type","source_id");--> statement-breakpoint
CREATE INDEX "customer_ledger_order_idx" ON "customer_ledger_entries" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "customer_ledger_payment_idx" ON "customer_ledger_entries" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "customer_ledger_reversal_idx" ON "customer_ledger_entries" USING btree ("reversal_of_id");--> statement-breakpoint
CREATE INDEX "customer_alloc_customer_idx" ON "customer_ledger_allocations" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE INDEX "customer_alloc_source_idx" ON "customer_ledger_allocations" USING btree ("source_entry_id");--> statement-breakpoint
CREATE INDEX "customer_alloc_target_idx" ON "customer_ledger_allocations" USING btree ("target_entry_id");--> statement-breakpoint
CREATE INDEX "customer_alloc_transaction_idx" ON "customer_ledger_allocations" USING btree ("transaction_ref");--> statement-breakpoint
CREATE INDEX "customer_notes_customer_idx" ON "customer_notes" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE INDEX "customer_returns_order_idx" ON "customer_returns" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "customer_returns_customer_idx" ON "customer_returns" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE INDEX "customer_returns_status_idx" ON "customer_returns" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "customer_returns_branch_idx" ON "customer_returns" USING btree ("branch_id","created_at");--> statement-breakpoint
CREATE INDEX "customer_return_items_return_idx" ON "customer_return_items" USING btree ("return_id");--> statement-breakpoint
CREATE INDEX "inventory_opening_variant_idx" ON "inventory_opening_balances" USING btree ("variant_id");--> statement-breakpoint
CREATE INDEX "inventory_opening_warehouse_idx" ON "inventory_opening_balances" USING btree ("warehouse_id","variant_id");--> statement-breakpoint
CREATE INDEX "inventory_recon_items_run_idx" ON "inventory_reconciliation_items" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "inventory_recon_items_variant_idx" ON "inventory_reconciliation_items" USING btree ("variant_id");--> statement-breakpoint
CREATE INDEX "inventory_movements_branch_idx" ON "inventory_movements" USING btree ("branch_id","created_at");--> statement-breakpoint
CREATE INDEX "inventory_movements_transfer_idx" ON "inventory_movements" USING btree ("transfer_id");--> statement-breakpoint
CREATE INDEX "inventory_movements_transaction_idx" ON "inventory_movements" USING btree ("transaction_ref");--> statement-breakpoint
CREATE INDEX "inventory_movements_reference_idx" ON "inventory_movements" USING btree ("reference_type","reference_id");--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_movements_idempotency_uq" ON "inventory_movements" USING btree ("idempotency_key");--> statement-breakpoint
CREATE INDEX "receivable_payments_branch_idx" ON "receivable_payments" USING btree ("branch_id","paid_at");--> statement-breakpoint
CREATE UNIQUE INDEX "receivable_payments_idempotency_uq" ON "receivable_payments" USING btree ("idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "receivable_payments_provider_reference_uq" ON "receivable_payments" USING btree ("provider","provider_reference");--> statement-breakpoint
CREATE INDEX "audit_logs_branch_idx" ON "audit_logs" USING btree ("branch_id","created_at");--> statement-breakpoint
CREATE INDEX "audit_logs_transaction_idx" ON "audit_logs" USING btree ("transaction_ref");--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_account_balances" ADD CONSTRAINT "customer_account_balances_customer_id_users_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_ledger_entries" ADD CONSTRAINT "customer_ledger_entries_customer_id_users_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_ledger_entries" ADD CONSTRAINT "customer_ledger_entries_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_ledger_entries" ADD CONSTRAINT "customer_ledger_entries_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_ledger_entries" ADD CONSTRAINT "customer_ledger_entries_payment_id_receivable_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."receivable_payments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_ledger_entries" ADD CONSTRAINT "customer_ledger_entries_refund_id_refunds_id_fk" FOREIGN KEY ("refund_id") REFERENCES "public"."refunds"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_ledger_entries" ADD CONSTRAINT "customer_ledger_entries_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_ledger_entries" ADD CONSTRAINT "customer_ledger_entries_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_ledger_entries" ADD CONSTRAINT "customer_ledger_entries_reversal_of_id_customer_ledger_entries_id_fk" FOREIGN KEY ("reversal_of_id") REFERENCES "public"."customer_ledger_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_ledger_allocations" ADD CONSTRAINT "customer_ledger_allocations_customer_id_users_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_ledger_allocations" ADD CONSTRAINT "customer_ledger_allocations_source_entry_id_customer_ledger_entries_id_fk" FOREIGN KEY ("source_entry_id") REFERENCES "public"."customer_ledger_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_ledger_allocations" ADD CONSTRAINT "customer_ledger_allocations_target_entry_id_customer_ledger_entries_id_fk" FOREIGN KEY ("target_entry_id") REFERENCES "public"."customer_ledger_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_ledger_allocations" ADD CONSTRAINT "customer_ledger_allocations_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_ledger_allocations" ADD CONSTRAINT "customer_ledger_allocations_reversal_of_id_customer_ledger_allocations_id_fk" FOREIGN KEY ("reversal_of_id") REFERENCES "public"."customer_ledger_allocations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_notes" ADD CONSTRAINT "customer_notes_customer_id_users_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_notes" ADD CONSTRAINT "customer_notes_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_notes" ADD CONSTRAINT "customer_notes_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_ledger_reconciliations" ADD CONSTRAINT "customer_ledger_reconciliations_customer_id_users_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_ledger_reconciliations" ADD CONSTRAINT "customer_ledger_reconciliations_run_by_users_id_fk" FOREIGN KEY ("run_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_returns" ADD CONSTRAINT "customer_returns_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_returns" ADD CONSTRAINT "customer_returns_customer_id_users_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_returns" ADD CONSTRAINT "customer_returns_refund_id_refunds_id_fk" FOREIGN KEY ("refund_id") REFERENCES "public"."refunds"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_returns" ADD CONSTRAINT "customer_returns_exchange_order_id_orders_id_fk" FOREIGN KEY ("exchange_order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_returns" ADD CONSTRAINT "customer_returns_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_returns" ADD CONSTRAINT "customer_returns_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_returns" ADD CONSTRAINT "customer_returns_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_returns" ADD CONSTRAINT "customer_returns_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_returns" ADD CONSTRAINT "customer_returns_received_by_users_id_fk" FOREIGN KEY ("received_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_returns" ADD CONSTRAINT "customer_returns_restocked_by_users_id_fk" FOREIGN KEY ("restocked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_return_items" ADD CONSTRAINT "customer_return_items_return_id_customer_returns_id_fk" FOREIGN KEY ("return_id") REFERENCES "public"."customer_returns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_return_items" ADD CONSTRAINT "customer_return_items_order_item_id_order_items_id_fk" FOREIGN KEY ("order_item_id") REFERENCES "public"."order_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_return_items" ADD CONSTRAINT "customer_return_items_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_opening_balances" ADD CONSTRAINT "inventory_opening_balances_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_opening_balances" ADD CONSTRAINT "inventory_opening_balances_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_reconciliation_runs" ADD CONSTRAINT "inventory_reconciliation_runs_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_reconciliation_runs" ADD CONSTRAINT "inventory_reconciliation_runs_run_by_users_id_fk" FOREIGN KEY ("run_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_reconciliation_items" ADD CONSTRAINT "inventory_reconciliation_items_run_id_inventory_reconciliation_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."inventory_reconciliation_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_reconciliation_items" ADD CONSTRAINT "inventory_reconciliation_items_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_reconciliation_items" ADD CONSTRAINT "inventory_reconciliation_items_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_transfer_id_stock_transfers_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."stock_transfers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_counterpart_movement_id_inventory_movements_id_fk" FOREIGN KEY ("counterpart_movement_id") REFERENCES "public"."inventory_movements"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receivable_payments" ADD CONSTRAINT "receivable_payments_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_restocked_by_users_id_fk" FOREIGN KEY ("restocked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_variant_id_product_variants_id_fk";--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_actor_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- Backfill existing customer activity into the unified subledger. This is an additive migration:
-- original orders, payments, refunds and accounting journals are never modified or deleted.
UPDATE "refunds" SET "financial_status" = 'PROCESSED' WHERE "status" = 'PROCESSED' AND "financial_status" = 'PENDING';
--> statement-breakpoint
DO $backfill$
DECLARE
  o record;
  p record;
  e record;
  c record;
  a record;
  v_customer uuid;
  v_amount bigint;
  v_entry uuid;
  v_allocation uuid;
  v_credit uuid;
  v_refund_entry uuid;
  v_remaining bigint;
  v_outstanding bigint;
  v_reversible bigint;
  v_use bigint;
  v_key text;
  v_currency text;
  v_base_total bigint;
BEGIN
  -- Accounts are created for every customer with historical order or payment activity.
  INSERT INTO "customer_account_balances" ("customer_id", "account_number", "currency")
  SELECT
    u."id",
    'CA-MIG-' || upper(substr(md5(u."id"::text), 1, 16)),
    COALESCE((
      SELECT o2."base_currency" FROM "orders" o2
      WHERE o2."user_id" = u."id" ORDER BY o2."created_at" DESC LIMIT 1
    ), 'NGN')
  FROM "users" u
  WHERE EXISTS (SELECT 1 FROM "orders" ord WHERE ord."user_id" = u."id")
     OR EXISTS (SELECT 1 FROM "receivable_payments" rp WHERE rp."customer_id" = u."id")
  ON CONFLICT ("customer_id") DO NOTHING;

  -- Bring already-successful gateway/POS tenders into the shared payment table first. The same
  -- idempotency keys are used by the runtime poster, so a later webhook cannot duplicate them.
  FOR p IN
    SELECT pay.*, ord."user_id" AS order_user_id, ord."branch_id" AS order_branch_id,
           ord."base_currency" AS order_base_currency
    FROM "payments" pay
    INNER JOIN "orders" ord ON ord."id" = pay."order_id"
    WHERE pay."status" IN ('SUCCESS', 'REFUNDED') AND ord."user_id" IS NOT NULL
  LOOP
    INSERT INTO "receivable_payments" (
      "order_id", "customer_id", "amount", "currency", "method", "reference", "paid_at",
      "note", "branch_id", "idempotency_key", "provider", "provider_reference", "verified_at", "created_at"
    ) VALUES (
      p."order_id", p."order_user_id", COALESCE(p."base_amount", p."amount"),
      COALESCE(p."base_currency", p."order_base_currency", 'NGN'),
      CASE WHEN p."provider" IS NOT NULL THEN p."provider"::text ELSE p."payment_method" END,
      p."reference", COALESCE(p."paid_at", p."created_at"), 'Historical payment backfill',
      p."order_branch_id", 'gateway:' || p."id"::text, p."provider",
      COALESCE(p."provider_transaction_id", p."reference"), p."verified_at", COALESCE(p."paid_at", p."created_at")
    )
    ON CONFLICT DO NOTHING;
  END LOOP;

  -- One immutable charge per historical order. Cancelled orders receive a linked reversal so the
  -- invoice history remains complete and their net balance is zero.
  FOR o IN SELECT * FROM "orders" WHERE "user_id" IS NOT NULL LOOP
    v_amount := COALESCE(NULLIF(o."base_total", 0), o."total");
    IF v_amount <= 0 THEN CONTINUE; END IF;
    v_key := 'order-charge:' || o."id"::text;
    INSERT INTO "customer_ledger_entries" (
      "entry_number", "customer_id", "branch_id", "type", "transaction_ref", "source_type",
      "source_id", "order_id", "debit", "credit", "balance_after", "currency", "description",
      "occurred_at", "due_at", "idempotency_key", "metadata", "created_at"
    ) VALUES (
      'CL-MIG-' || upper(substr(md5(v_key), 1, 24)), o."user_id", o."branch_id", 'CHARGE',
      'ORDER:' || o."id"::text, 'MIGRATION_ORDER', o."id"::text, o."id", v_amount, 0, 0,
      COALESCE(o."base_currency", 'NGN'), 'Order ' || o."number", o."created_at", NULL,
      v_key, jsonb_build_object('orderNumber', o."number", 'migrated', true),
      o."created_at"
    )
    ON CONFLICT ("idempotency_key") DO NOTHING;
    IF o."status" = 'CANCELLED' THEN
      SELECT "id" INTO v_entry FROM "customer_ledger_entries" WHERE "idempotency_key" = v_key;
      IF v_entry IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "customer_ledger_entries" WHERE "idempotency_key" = 'order-charge-reversal:' || o."id"::text
      ) THEN
        INSERT INTO "customer_ledger_entries" (
          "entry_number", "customer_id", "branch_id", "type", "transaction_ref", "source_type",
          "source_id", "order_id", "debit", "credit", "balance_after", "currency", "description",
          "reason", "occurred_at", "reversal_of_id", "idempotency_key", "metadata", "created_at"
        ) VALUES (
          'CL-MIG-' || upper(substr(md5('order-charge-reversal:' || o."id"::text), 1, 24)),
          o."user_id", o."branch_id", 'REVERSAL', 'ORDER:' || o."id"::text || ':REV',
          'MIGRATION_ORDER_REVERSAL', o."id"::text, o."id", 0, v_amount, 0,
          COALESCE(o."base_currency", 'NGN'), 'Cancellation of order ' || o."number",
          'Order was already cancelled before ledger migration', o."updated_at", v_entry,
          'order-charge-reversal:' || o."id"::text,
          jsonb_build_object('orderNumber', o."number", 'migrated', true), o."updated_at"
        );
      END IF;
    END IF;
  END LOOP;

  -- Payment entries for every legacy receivable and every gateway/POS payment.
  FOR p IN
    SELECT rp.*, ord."user_id" AS order_user_id, ord."base_currency" AS order_base_currency
    FROM "receivable_payments" rp
    LEFT JOIN "orders" ord ON ord."id" = rp."order_id"
    WHERE rp."customer_id" IS NOT NULL OR ord."user_id" IS NOT NULL
  LOOP
    v_customer := COALESCE(p."customer_id", p."order_user_id");
    IF v_customer IS NULL THEN CONTINUE; END IF;
    INSERT INTO "customer_account_balances" ("customer_id", "account_number", "currency")
    VALUES (v_customer, 'CA-MIG-' || upper(substr(md5(v_customer::text), 1, 16)), COALESCE(p."currency", p."order_base_currency", 'NGN'))
    ON CONFLICT ("customer_id") DO NOTHING;
    v_currency := COALESCE(p."currency", p."order_base_currency", 'NGN');
    v_key := CASE
      WHEN p."idempotency_key" LIKE 'gateway:%' THEN 'gateway-payment:' || substr(p."idempotency_key", 9)
      ELSE 'receivable-payment:' || p."id"::text
    END;
    INSERT INTO "customer_ledger_entries" (
      "entry_number", "customer_id", "branch_id", "type", "transaction_ref", "source_type",
      "source_id", "order_id", "payment_id", "debit", "credit", "balance_after", "currency",
      "description", "occurred_at", "idempotency_key", "metadata", "created_at"
    ) VALUES (
      'CL-MIG-' || upper(substr(md5(v_key), 1, 24)), v_customer, p."branch_id", 'PAYMENT',
      'PAY:' || p."id"::text, 'MIGRATION_RECEIVABLE_PAYMENT', p."id"::text, p."order_id", p."id",
      0, p."amount", 0, v_currency, 'Payment received · ' || replace(p."method", '_', ' '),
      p."paid_at", v_key, jsonb_build_object('reference', p."reference", 'migrated', true),
      p."created_at"
    )
    ON CONFLICT ("idempotency_key") DO NOTHING;
  END LOOP;

  -- Allocate historical payments to their order invoices (or oldest invoices for on-account
  -- receipts), leaving genuine overpayments unallocated instead of inventing an application.
  FOR e IN
    SELECT * FROM "customer_ledger_entries"
    WHERE "type" = 'PAYMENT'
      AND ("idempotency_key" LIKE 'receivable-payment:%' OR "idempotency_key" LIKE 'gateway-payment:%')
  LOOP
    SELECT e."credit" - e."debit" - COALESCE(SUM(al."amount"), 0)
      INTO v_remaining
      FROM "customer_ledger_allocations" al WHERE al."source_entry_id" = e."id";
    IF v_remaining <= 0 THEN CONTINUE; END IF;
    FOR c IN
      SELECT * FROM "customer_ledger_entries"
      WHERE "customer_id" = e."customer_id"
        AND "type" IN ('CHARGE', 'OPENING_BALANCE') AND "debit" > 0
        AND (e."order_id" IS NULL OR "order_id" = e."order_id")
      ORDER BY "occurred_at", "entry_number"
    LOOP
      SELECT c."debit" - c."credit"
        - COALESCE((SELECT SUM(r."credit" - r."debit") FROM "customer_ledger_entries" r WHERE r."reversal_of_id" = c."id"), 0)
        - COALESCE((SELECT SUM(al."amount") FROM "customer_ledger_allocations" al WHERE al."target_entry_id" = c."id"), 0)
        INTO v_outstanding;
      IF v_outstanding <= 0 THEN CONTINUE; END IF;
      v_use := LEAST(v_remaining, v_outstanding);
      v_allocation := gen_random_uuid();
      INSERT INTO "customer_ledger_allocations" (
        "id", "customer_id", "source_entry_id", "target_entry_id", "kind", "amount",
        "transaction_ref", "idempotency_key", "metadata"
      ) VALUES (
        v_allocation, e."customer_id", e."id", c."id", 'PAYMENT_TO_INVOICE', v_use,
        e."transaction_ref", 'migration-allocation:' || e."id"::text || ':' || c."id"::text,
        jsonb_build_object('migrated', true)
      );
      INSERT INTO "customer_ledger_entries" (
        "entry_number", "customer_id", "branch_id", "type", "transaction_ref", "source_type",
        "source_id", "order_id", "payment_id", "allocation_id", "debit", "credit",
        "balance_after", "currency", "description", "occurred_at", "idempotency_key", "metadata"
      ) VALUES (
        'CL-MIG-' || upper(substr(md5('migration-allocation-entry:' || v_allocation::text), 1, 24)),
        e."customer_id", c."branch_id", 'PAYMENT_ALLOCATION', e."transaction_ref",
        'MIGRATION_PAYMENT_ALLOCATION', v_allocation::text, c."order_id", e."payment_id",
        v_allocation, 0, 0, 0, e."currency", 'Historical payment allocation',
        e."occurred_at", 'migration-allocation-entry:' || v_allocation::text,
        jsonb_build_object('targetEntryId', c."id", 'amount', v_use, 'migrated', true)
      );
      v_remaining := v_remaining - v_use;
      IF v_remaining <= 0 THEN EXIT; END IF;
    END LOOP;
  END LOOP;

  -- Historical processed refunds: reverse the matching payment allocations, issue the credit note,
  -- then record the refund and its use of those released payment funds. This mirrors the runtime
  -- refund poster and leaves the account in the same position as a newly processed refund.
  FOR p IN
    SELECT r.*, ord."user_id", ord."branch_id" AS order_branch_id, ord."base_currency" AS order_base_currency,
           ord."base_total", ord."total" AS order_total, ord."number" AS order_number
    FROM "refunds" r
    INNER JOIN "orders" ord ON ord."id" = r."order_id"
    WHERE r."status" = 'PROCESSED' AND ord."user_id" IS NOT NULL
  LOOP
    v_base_total := COALESCE(NULLIF(p."base_total", 0), p."order_total");
    v_amount := CASE WHEN p."order_total" > 0
      THEN ROUND(p."amount"::numeric * v_base_total::numeric / p."order_total")::bigint
      ELSE p."amount" END;
    IF v_amount <= 0 THEN CONTINUE; END IF;
    v_currency := COALESCE(p."order_base_currency", 'NGN');
    v_remaining := v_amount;
    -- Release payment allocations on this order's charges.
    FOR a IN
      SELECT al.* FROM "customer_ledger_allocations" al
      INNER JOIN "customer_ledger_entries" target ON target."id" = al."target_entry_id"
      WHERE target."order_id" = p."order_id" AND al."kind" = 'PAYMENT_TO_INVOICE' AND al."amount" > 0
      ORDER BY al."created_at"
    LOOP
      SELECT a."amount" + COALESCE(SUM(rev."amount"), 0) INTO v_reversible
      FROM "customer_ledger_allocations" rev WHERE rev."reversal_of_id" = a."id";
      v_use := LEAST(v_remaining, GREATEST(0, v_reversible));
      IF v_use <= 0 THEN CONTINUE; END IF;
      v_allocation := gen_random_uuid();
      INSERT INTO "customer_ledger_allocations" (
        "id", "customer_id", "source_entry_id", "target_entry_id", "kind", "amount",
        "transaction_ref", "idempotency_key", "reversal_of_id", "reason", "metadata"
      ) VALUES (
        v_allocation, a."customer_id", a."source_entry_id", a."target_entry_id", 'REVERSAL', -v_use,
        'REFUND:' || p."id"::text, 'refund-allocation-reversal:REFUND:' || p."id"::text || ':' || a."id"::text,
        a."id", p."reason", jsonb_build_object('migrated', true)
      );
      INSERT INTO "customer_ledger_entries" (
        "entry_number", "customer_id", "branch_id", "type", "transaction_ref", "source_type",
        "source_id", "order_id", "allocation_id", "debit", "credit", "balance_after", "currency",
        "description", "occurred_at", "idempotency_key", "metadata"
      ) VALUES (
        'CL-MIG-' || upper(substr(md5('allocation-entry:' || v_allocation::text), 1, 24)),
        a."customer_id", p."order_branch_id", 'PAYMENT_ALLOCATION', 'REFUND:' || p."id"::text,
        'MIGRATION_ALLOCATION_REVERSAL', v_allocation::text, p."order_id", v_allocation,
        0, 0, 0, v_currency, 'Payment allocation reversed for refund', p."created_at",
        'allocation-entry:' || v_allocation::text, jsonb_build_object('reversedAllocationId', a."id", 'migrated', true)
      );
      v_remaining := v_remaining - v_use;
      IF v_remaining <= 0 THEN EXIT; END IF;
    END LOOP;
    -- Credit note entry.
    v_key := 'refund-credit:' || p."id"::text;
    v_credit := gen_random_uuid();
    INSERT INTO "customer_ledger_entries" (
      "id", "entry_number", "customer_id", "branch_id", "type", "transaction_ref", "source_type",
      "source_id", "order_id", "refund_id", "debit", "credit", "balance_after", "currency",
      "description", "reason", "occurred_at", "idempotency_key", "metadata"
    ) VALUES (
      v_credit, 'CL-MIG-' || upper(substr(md5(v_key), 1, 24)), p."user_id", p."order_branch_id",
      'CREDIT', 'REFUND:' || p."id"::text, 'REFUND', p."id"::text, p."order_id", p."id",
      0, v_amount, 0, v_currency, 'Credit note for refund on ' || p."order_number", p."reason",
      p."created_at", v_key, jsonb_build_object('migrated', true)
    )
    ON CONFLICT ("idempotency_key") DO NOTHING;
    -- Apply the credit note to this order's outstanding charges.
    v_remaining := v_amount;
    FOR c IN
      SELECT * FROM "customer_ledger_entries"
      WHERE "order_id" = p."order_id" AND "type" IN ('CHARGE', 'OPENING_BALANCE') AND "debit" > 0
      ORDER BY "occurred_at", "entry_number"
    LOOP
      SELECT c."debit" - c."credit"
        - COALESCE((SELECT SUM(r."credit" - r."debit") FROM "customer_ledger_entries" r WHERE r."reversal_of_id" = c."id"), 0)
        - COALESCE((SELECT SUM(al."amount") FROM "customer_ledger_allocations" al WHERE al."target_entry_id" = c."id"), 0)
        INTO v_outstanding;
      v_use := LEAST(v_remaining, GREATEST(0, v_outstanding));
      IF v_use <= 0 THEN CONTINUE; END IF;
      v_allocation := gen_random_uuid();
      INSERT INTO "customer_ledger_allocations" (
        "id", "customer_id", "source_entry_id", "target_entry_id", "kind", "amount",
        "transaction_ref", "idempotency_key", "reason", "metadata"
      ) VALUES (
        v_allocation, p."user_id", v_credit, c."id", 'CREDIT_TO_INVOICE', v_use,
        'REFUND:' || p."id"::text, 'refund-credit-allocation:' || p."id"::text || ':' || c."id"::text,
        p."reason", jsonb_build_object('migrated', true)
      );
      INSERT INTO "customer_ledger_entries" (
        "entry_number", "customer_id", "branch_id", "type", "transaction_ref", "source_type",
        "source_id", "order_id", "refund_id", "allocation_id", "debit", "credit",
        "balance_after", "currency", "description", "occurred_at", "idempotency_key", "metadata"
      ) VALUES (
        'CL-MIG-' || upper(substr(md5('allocation-entry:' || v_allocation::text), 1, 24)),
        p."user_id", c."branch_id", 'CREDIT_ALLOCATION', 'REFUND:' || p."id"::text,
        'MIGRATION_CREDIT_ALLOCATION', v_allocation::text, p."order_id", p."id", v_allocation,
        0, 0, 0, v_currency, 'Credit note applied to ' || p."order_number", p."created_at",
        'allocation-entry:' || v_allocation::text,
        jsonb_build_object('targetEntryId', c."id", 'amount', v_use, 'migrated', true)
      );
      v_remaining := v_remaining - v_use;
      IF v_remaining <= 0 THEN EXIT; END IF;
    END LOOP;
    -- Refund paid entry.
    v_key := 'refund:' || p."id"::text;
    v_refund_entry := gen_random_uuid();
    INSERT INTO "customer_ledger_entries" (
      "id", "entry_number", "customer_id", "branch_id", "type", "transaction_ref", "source_type",
      "source_id", "order_id", "refund_id", "debit", "credit", "balance_after", "currency",
      "description", "reason", "occurred_at", "idempotency_key", "metadata"
    ) VALUES (
      v_refund_entry, 'CL-MIG-' || upper(substr(md5(v_key), 1, 24)), p."user_id",
      p."order_branch_id", 'REFUND', 'REFUND:' || p."id"::text, 'REFUND', p."id"::text,
      p."order_id", p."id", v_amount, 0, 0, v_currency, 'Refund paid · ' || p."reason",
      p."reason", p."created_at", v_key, jsonb_build_object('migrated', true)
    )
    ON CONFLICT ("idempotency_key") DO NOTHING;
    -- Consume the payment funds released by the allocation reversals above.
    v_remaining := v_amount;
    FOR e IN
      SELECT * FROM "customer_ledger_entries"
      WHERE "customer_id" = p."user_id" AND "type" IN ('PAYMENT', 'OPENING_BALANCE') AND "credit" > 0
      ORDER BY CASE WHEN "order_id" = p."order_id" THEN 0 ELSE 1 END, "occurred_at"
    LOOP
      SELECT e."credit" - e."debit" - COALESCE(SUM(al."amount"), 0) INTO v_outstanding
      FROM "customer_ledger_allocations" al WHERE al."source_entry_id" = e."id";
      v_use := LEAST(v_remaining, GREATEST(0, v_outstanding));
      IF v_use <= 0 THEN CONTINUE; END IF;
      v_allocation := gen_random_uuid();
      INSERT INTO "customer_ledger_allocations" (
        "id", "customer_id", "source_entry_id", "target_entry_id", "kind", "amount",
        "transaction_ref", "idempotency_key", "reason", "metadata"
      ) VALUES (
        v_allocation, p."user_id", e."id", v_refund_entry, 'PAYMENT_REFUND', v_use,
        'REFUND:' || p."id"::text, 'refund-payment-allocation:' || p."id"::text || ':' || e."id"::text,
        p."reason", jsonb_build_object('migrated', true)
      );
      INSERT INTO "customer_ledger_entries" (
        "entry_number", "customer_id", "branch_id", "type", "transaction_ref", "source_type",
        "source_id", "order_id", "payment_id", "refund_id", "allocation_id", "debit", "credit",
        "balance_after", "currency", "description", "occurred_at", "idempotency_key", "metadata"
      ) VALUES (
        'CL-MIG-' || upper(substr(md5('allocation-entry:' || v_allocation::text), 1, 24)),
        p."user_id", p."order_branch_id", 'PAYMENT_ALLOCATION', 'REFUND:' || p."id"::text,
        'MIGRATION_PAYMENT_REFUND', v_allocation::text, p."order_id", e."payment_id", p."id",
        v_allocation, 0, 0, 0, v_currency, 'Payment applied to refund',
        p."created_at", 'allocation-entry:' || v_allocation::text, jsonb_build_object('migrated', true)
      );
      v_remaining := v_remaining - v_use;
      IF v_remaining <= 0 THEN EXIT; END IF;
    END LOOP;
  END LOOP;

  -- Running balances are written once, before immutability triggers are installed.
  WITH running AS (
    SELECT "id",
      SUM("debit" - "credit") OVER (
        PARTITION BY "customer_id" ORDER BY "occurred_at", "entry_number"
        ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
      )::bigint AS balance
    FROM "customer_ledger_entries"
  )
  UPDATE "customer_ledger_entries" cle SET "balance_after" = running.balance
  FROM running WHERE running."id" = cle."id";

  -- Rebuild the denormalised cache from the authoritative entries and allocations.
  UPDATE "customer_account_balances" acct SET
    "current_balance" = COALESCE(s.balance, 0),
    "total_charges" = COALESCE(s.charges, 0),
    "total_payments" = COALESCE(s.payments, 0),
    "last_entry_at" = s.last_entry,
    "version" = acct."version" + 1,
    "updated_at" = now()
  FROM (
    SELECT "customer_id",
      SUM("debit" - "credit")::bigint AS balance,
      SUM(CASE WHEN "type" IN ('CHARGE','OPENING_BALANCE') THEN "debit" - "credit" ELSE 0 END)::bigint AS charges,
      SUM(CASE WHEN "type" = 'PAYMENT' THEN "credit" - "debit" ELSE 0 END)::bigint AS payments,
      MAX("occurred_at") AS last_entry
    FROM "customer_ledger_entries" GROUP BY "customer_id"
  ) s WHERE s."customer_id" = acct."customer_id";

  UPDATE "customer_account_balances" acct SET "credit_balance" = GREATEST(0,
    COALESCE((SELECT SUM(cle."credit" - cle."debit") FROM "customer_ledger_entries" cle
              WHERE cle."customer_id" = acct."customer_id" AND cle."type" = 'CREDIT'), 0)
    - COALESCE((SELECT SUM(al."amount") FROM "customer_ledger_allocations" al
                INNER JOIN "customer_ledger_entries" se ON se."id" = al."source_entry_id"
                WHERE al."customer_id" = acct."customer_id" AND se."type" = 'CREDIT'), 0)
  );

  UPDATE "customer_account_balances" acct SET "unallocated_payments" = GREATEST(0,
    COALESCE((SELECT SUM(cle."credit" - cle."debit") FROM "customer_ledger_entries" cle
              WHERE cle."customer_id" = acct."customer_id"
                AND (cle."type" = 'PAYMENT' OR (cle."type" = 'OPENING_BALANCE' AND cle."credit" > 0))), 0)
    - COALESCE((SELECT SUM(al."amount") FROM "customer_ledger_allocations" al
                INNER JOIN "customer_ledger_entries" se ON se."id" = al."source_entry_id"
                WHERE al."customer_id" = acct."customer_id" AND se."type" IN ('PAYMENT','OPENING_BALANCE')), 0)
  );
END
$backfill$;
--> statement-breakpoint
-- Older integrations may still insert a movement directly. Enrich those rows too, while keeping
-- network sellable quantity and physical quantity as separate facts.
CREATE OR REPLACE FUNCTION enrich_inventory_movement() RETURNS trigger AS $$
DECLARE
  v_branch_id uuid;
  v_product_id uuid;
  v_sku text;
  v_variant_name text;
  v_product_name text;
BEGIN
  IF NEW."warehouse_id" IS NOT NULL AND NEW."branch_id" IS NULL THEN
    SELECT w."branch_id" INTO v_branch_id FROM "warehouses" w WHERE w."id" = NEW."warehouse_id";
    NEW."branch_id" := v_branch_id;
  END IF;
  IF NEW."product_id" IS NULL OR NEW."sku" IS NULL OR NEW."product_name" IS NULL OR NEW."variant_name" IS NULL THEN
    SELECT pv."product_id", pv."sku", pv."name", p."name"
      INTO v_product_id, v_sku, v_variant_name, v_product_name
      FROM "product_variants" pv
      INNER JOIN "products" p ON p."id" = pv."product_id"
      WHERE pv."id" = NEW."variant_id";
    IF FOUND THEN
      NEW."product_id" := COALESCE(NEW."product_id", v_product_id);
      NEW."sku" := COALESCE(NEW."sku", v_sku);
      NEW."variant_name" := COALESCE(NEW."variant_name", v_variant_name);
      NEW."product_name" := COALESCE(NEW."product_name", v_product_name);
    END IF;
  END IF;
  IF NEW."physical_quantity" = 0 AND NEW."quantity" <> 0
     AND NEW."warehouse_id" IS NOT NULL AND NEW."type" NOT IN ('RESERVE', 'RELEASE') THEN
    NEW."physical_quantity" := NEW."quantity";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER inventory_movements_enrich
BEFORE INSERT ON "inventory_movements"
FOR EACH ROW EXECUTE FUNCTION enrich_inventory_movement();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION prevent_customer_ledger_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'customer ledger records are immutable; create a reversal instead';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER customer_ledger_entries_immutable
BEFORE UPDATE OR DELETE ON "customer_ledger_entries"
FOR EACH ROW EXECUTE FUNCTION prevent_customer_ledger_mutation();
--> statement-breakpoint
CREATE TRIGGER customer_ledger_allocations_immutable
BEFORE UPDATE OR DELETE ON "customer_ledger_allocations"
FOR EACH ROW EXECUTE FUNCTION prevent_customer_ledger_mutation();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION prevent_inventory_movement_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'inventory movements are immutable; create a correction movement instead';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER inventory_movements_immutable
BEFORE UPDATE OR DELETE ON "inventory_movements"
FOR EACH ROW EXECUTE FUNCTION prevent_inventory_movement_mutation();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION prevent_audit_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit records are immutable';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER audit_logs_immutable
BEFORE UPDATE OR DELETE ON "audit_logs"
FOR EACH ROW EXECUTE FUNCTION prevent_audit_mutation();
--> statement-breakpoint
