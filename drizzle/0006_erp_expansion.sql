CREATE TYPE "public"."account_type" AS ENUM('ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE');--> statement-breakpoint
CREATE TYPE "public"."balance_side" AS ENUM('DEBIT', 'CREDIT');--> statement-breakpoint
CREATE TYPE "public"."financial_tx_kind" AS ENUM('INCOME', 'EXPENSE');--> statement-breakpoint
CREATE TYPE "public"."financial_tx_status" AS ENUM('PENDING', 'APPROVED', 'REJECTED');--> statement-breakpoint
CREATE TYPE "public"."forecast_confidence" AS ENUM('LOW', 'MEDIUM', 'HIGH');--> statement-breakpoint
CREATE TYPE "public"."grn_status" AS ENUM('DRAFT', 'POSTED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."journal_status" AS ENUM('DRAFT', 'POSTED', 'REVERSED');--> statement-breakpoint
CREATE TYPE "public"."offline_tx_status" AS ENUM('PENDING', 'SYNCED', 'FAILED', 'CONFLICT');--> statement-breakpoint
CREATE TYPE "public"."pos_cash_movement_type" AS ENUM('PAY_IN', 'PAY_OUT', 'SALE', 'REFUND');--> statement-breakpoint
CREATE TYPE "public"."pos_shift_status" AS ENUM('OPEN', 'CLOSED');--> statement-breakpoint
CREATE TYPE "public"."stock_adjustment_type" AS ENUM('DAMAGE', 'LOSS', 'COUNT', 'CORRECTION', 'RETURN', 'WRITE_OFF');--> statement-breakpoint
CREATE TYPE "public"."supplier_invoice_status" AS ENUM('OPEN', 'PARTIAL', 'PAID', 'VOID');--> statement-breakpoint
CREATE TYPE "public"."stock_transfer_status" AS ENUM('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'IN_TRANSIT', 'RECEIVED', 'PARTIALLY_RECEIVED', 'CANCELLED');--> statement-breakpoint
ALTER TYPE "public"."inventory_movement_type" ADD VALUE 'TRANSFER';--> statement-breakpoint
ALTER TYPE "public"."purchase_order_status" ADD VALUE 'APPROVED' BEFORE 'PARTIALLY_RECEIVED';--> statement-breakpoint
ALTER TYPE "public"."purchase_order_status" ADD VALUE 'REJECTED' BEFORE 'PARTIALLY_RECEIVED';--> statement-breakpoint
CREATE TABLE "anomaly_flags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"severity" text DEFAULT 'LOW' NOT NULL,
	"title" text NOT NULL,
	"detail" text NOT NULL,
	"entity_type" text,
	"entity_id" text,
	"metric" text,
	"metric_value" integer,
	"threshold" integer,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"detected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "branches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"code" text NOT NULL,
	"address" text,
	"city" text,
	"state" text,
	"country" text DEFAULT 'NG' NOT NULL,
	"phone" text,
	"email" text,
	"manager_id" uuid,
	"is_active" boolean DEFAULT true NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "branches_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "business_insights" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"period_start" timestamp with time zone,
	"period_end" timestamp with time zone,
	"branch_id" uuid,
	"generated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chart_of_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"type" "account_type" NOT NULL,
	"subtype" text,
	"normal_balance" "balance_side" NOT NULL,
	"description" text,
	"is_system" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chart_of_accounts_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "expense_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"kind" "financial_tx_kind" DEFAULT 'EXPENSE' NOT NULL,
	"account_id" uuid,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expense_categories_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "financial_transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "financial_tx_kind" NOT NULL,
	"category_id" uuid,
	"branch_id" uuid,
	"amount" integer NOT NULL,
	"payment_method" text DEFAULT 'CASH' NOT NULL,
	"description" text NOT NULL,
	"occurred_on" timestamp with time zone DEFAULT now() NOT NULL,
	"status" "financial_tx_status" DEFAULT 'PENDING' NOT NULL,
	"receipt_url" text,
	"journal_entry_id" uuid,
	"recorded_by" uuid,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "financial_tx_amount_positive" CHECK ("financial_transactions"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "goods_received_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"grn_id" uuid NOT NULL,
	"purchase_order_item_id" uuid,
	"variant_id" uuid NOT NULL,
	"quantity_received" integer DEFAULT 0 NOT NULL,
	"quantity_damaged" integer DEFAULT 0 NOT NULL,
	"quantity_missing" integer DEFAULT 0 NOT NULL,
	"unit_cost" integer DEFAULT 0 NOT NULL,
	"batch_number" text,
	"serial_numbers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "grn_items_non_negative" CHECK ("goods_received_items"."quantity_received" >= 0 and "goods_received_items"."quantity_damaged" >= 0 and "goods_received_items"."quantity_missing" >= 0)
);
--> statement-breakpoint
CREATE TABLE "goods_received_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text NOT NULL,
	"purchase_order_id" uuid NOT NULL,
	"warehouse_id" uuid,
	"status" "grn_status" DEFAULT 'POSTED' NOT NULL,
	"note" text,
	"received_by" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "goods_received_notes_number_unique" UNIQUE("number")
);
--> statement-breakpoint
CREATE TABLE "inventory_forecasts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"variant_id" uuid NOT NULL,
	"generated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"horizon_days" integer DEFAULT 30 NOT NULL,
	"sample_days" integer DEFAULT 0 NOT NULL,
	"units_sold" integer DEFAULT 0 NOT NULL,
	"avg_daily_units_x100" integer DEFAULT 0 NOT NULL,
	"on_hand" integer DEFAULT 0 NOT NULL,
	"reserved" integer DEFAULT 0 NOT NULL,
	"available" integer DEFAULT 0 NOT NULL,
	"reorder_threshold" integer DEFAULT 0 NOT NULL,
	"lead_time_days" integer DEFAULT 0 NOT NULL,
	"estimated_stockout_at" timestamp with time zone,
	"recommended_quantity" integer DEFAULT 0 NOT NULL,
	"confidence" "forecast_confidence" DEFAULT 'LOW' NOT NULL,
	"explanation" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventory_valuation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"method" text DEFAULT 'WEIGHTED_AVERAGE' NOT NULL,
	"branch_id" uuid,
	"total_units" integer DEFAULT 0 NOT NULL,
	"total_cost" bigint DEFAULT 0 NOT NULL,
	"total_retail" bigint DEFAULT 0 NOT NULL,
	"lines" integer DEFAULT 0 NOT NULL,
	"generated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "journal_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text NOT NULL,
	"entry_date" timestamp with time zone DEFAULT now() NOT NULL,
	"description" text NOT NULL,
	"source_type" text NOT NULL,
	"source_id" text,
	"branch_id" uuid,
	"status" "journal_status" DEFAULT 'POSTED' NOT NULL,
	"reversal_of_id" uuid,
	"reversed_by_id" uuid,
	"total_debit" bigint DEFAULT 0 NOT NULL,
	"total_credit" bigint DEFAULT 0 NOT NULL,
	"posted_by" uuid,
	"posted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "journal_entries_number_unique" UNIQUE("number"),
	CONSTRAINT "journal_entries_balanced" CHECK ("journal_entries"."total_debit" = "journal_entries"."total_credit")
);
--> statement-breakpoint
CREATE TABLE "journal_entry_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entry_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"debit" bigint DEFAULT 0 NOT NULL,
	"credit" bigint DEFAULT 0 NOT NULL,
	"memo" text,
	CONSTRAINT "journal_lines_non_negative" CHECK ("journal_entry_lines"."debit" >= 0 and "journal_entry_lines"."credit" >= 0),
	CONSTRAINT "journal_lines_one_sided" CHECK (("journal_entry_lines"."debit" > 0 and "journal_entry_lines"."credit" = 0) or ("journal_entry_lines"."debit" = 0 and "journal_entry_lines"."credit" > 0))
);
--> statement-breakpoint
CREATE TABLE "offline_transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"idempotency_key" text NOT NULL,
	"device_key" text NOT NULL,
	"branch_id" uuid,
	"shift_id" uuid,
	"cashier_id" uuid,
	"payload" jsonb NOT NULL,
	"status" "offline_tx_status" DEFAULT 'PENDING' NOT NULL,
	"order_id" uuid,
	"receipt" jsonb,
	"captured_offline" boolean DEFAULT false NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error_code" text,
	"last_error_message" text,
	"last_attempt_at" timestamp with time zone,
	"client_created_at" timestamp with time zone NOT NULL,
	"synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "offline_transactions_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "payment_reconciliation_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reconciliation_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"reference" text,
	"payment_id" uuid,
	"provider_amount" integer,
	"local_amount" integer,
	"note" text,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "payment_reconciliations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" "payment_provider" NOT NULL,
	"period_start" timestamp with time zone NOT NULL,
	"period_end" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'COMPLETED' NOT NULL,
	"matched_count" integer DEFAULT 0 NOT NULL,
	"unmatched_provider_count" integer DEFAULT 0 NOT NULL,
	"unmatched_local_count" integer DEFAULT 0 NOT NULL,
	"duplicate_reference_count" integer DEFAULT 0 NOT NULL,
	"discrepancy_count" integer DEFAULT 0 NOT NULL,
	"note" text,
	"run_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pos_cash_movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shift_id" uuid NOT NULL,
	"type" "pos_cash_movement_type" NOT NULL,
	"amount" integer NOT NULL,
	"reason" text,
	"reference" text,
	"actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pos_cash_movements_amount_positive" CHECK ("pos_cash_movements"."amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "pos_devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"branch_id" uuid,
	"name" text NOT NULL,
	"device_key" text NOT NULL,
	"last_seen_at" timestamp with time zone,
	"registered_by" uuid,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pos_devices_device_key_unique" UNIQUE("device_key")
);
--> statement-breakpoint
CREATE TABLE "pos_shifts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"branch_id" uuid,
	"device_id" uuid,
	"cashier_id" uuid NOT NULL,
	"status" "pos_shift_status" DEFAULT 'OPEN' NOT NULL,
	"opening_cash" integer DEFAULT 0 NOT NULL,
	"expected_cash" integer DEFAULT 0 NOT NULL,
	"actual_cash" integer,
	"discrepancy" integer,
	"note" text,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"closed_by" uuid,
	CONSTRAINT "pos_shifts_opening_non_negative" CHECK ("pos_shifts"."opening_cash" >= 0)
);
--> statement-breakpoint
CREATE TABLE "receivable_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid,
	"customer_id" uuid,
	"amount" integer NOT NULL,
	"method" text DEFAULT 'BANK_TRANSFER' NOT NULL,
	"reference" text NOT NULL,
	"paid_at" timestamp with time zone DEFAULT now() NOT NULL,
	"note" text,
	"recorded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "receivable_payments_reference_unique" UNIQUE("reference"),
	CONSTRAINT "receivable_payments_amount_positive" CHECK ("receivable_payments"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "sales_forecasts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope_type" text DEFAULT 'GLOBAL' NOT NULL,
	"scope_id" text,
	"period_start" timestamp with time zone NOT NULL,
	"period_end" timestamp with time zone NOT NULL,
	"expected_revenue" bigint DEFAULT 0 NOT NULL,
	"expected_units" integer DEFAULT 0 NOT NULL,
	"confidence" "forecast_confidence" DEFAULT 'LOW' NOT NULL,
	"method" text DEFAULT 'MOVING_AVERAGE' NOT NULL,
	"assumptions" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"generated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stock_adjustments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"variant_id" uuid NOT NULL,
	"warehouse_id" uuid,
	"branch_id" uuid,
	"type" "stock_adjustment_type" NOT NULL,
	"quantity_delta" integer NOT NULL,
	"previous_quantity" integer NOT NULL,
	"new_quantity" integer NOT NULL,
	"reason" text NOT NULL,
	"reference_type" text,
	"reference_id" text,
	"actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "supplier_invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text NOT NULL,
	"supplier_id" uuid NOT NULL,
	"purchase_order_id" uuid,
	"invoice_date" timestamp with time zone DEFAULT now() NOT NULL,
	"due_date" timestamp with time zone,
	"currency" text DEFAULT 'NGN' NOT NULL,
	"subtotal" integer DEFAULT 0 NOT NULL,
	"tax_total" integer DEFAULT 0 NOT NULL,
	"total" integer DEFAULT 0 NOT NULL,
	"paid_total" integer DEFAULT 0 NOT NULL,
	"status" "supplier_invoice_status" DEFAULT 'OPEN' NOT NULL,
	"notes" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_invoices_paid_lte_total" CHECK ("supplier_invoices"."paid_total" <= "supplier_invoices"."total")
);
--> statement-breakpoint
CREATE TABLE "supplier_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"supplier_id" uuid NOT NULL,
	"invoice_id" uuid,
	"amount" integer NOT NULL,
	"method" text DEFAULT 'BANK_TRANSFER' NOT NULL,
	"reference" text NOT NULL,
	"paid_at" timestamp with time zone DEFAULT now() NOT NULL,
	"note" text,
	"recorded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_payments_reference_unique" UNIQUE("reference"),
	CONSTRAINT "supplier_payments_amount_positive" CHECK ("supplier_payments"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "tax_rates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"rate_bps" integer NOT NULL,
	"prices_include_tax" boolean DEFAULT true NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"effective_from" timestamp with time zone DEFAULT now() NOT NULL,
	"effective_to" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_rates_code_unique" UNIQUE("code"),
	CONSTRAINT "tax_rates_rate_range" CHECK ("tax_rates"."rate_bps" >= 0 and "tax_rates"."rate_bps" <= 10000)
);
--> statement-breakpoint
CREATE TABLE "transaction_sync_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"offline_transaction_id" uuid NOT NULL,
	"attempt" integer DEFAULT 1 NOT NULL,
	"outcome" text NOT NULL,
	"http_status" integer,
	"error_code" text,
	"detail" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_branches" (
	"user_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"scope" text DEFAULT 'LOCAL' NOT NULL,
	"assigned_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_branches_user_id_branch_id_pk" PRIMARY KEY("user_id","branch_id")
);
--> statement-breakpoint
ALTER TABLE "purchase_order_items" DROP CONSTRAINT "po_items_qty";--> statement-breakpoint
ALTER TABLE "stock_transfer_items" DROP CONSTRAINT "stock_transfer_qty_pos";--> statement-breakpoint
-- Legacy status values are mapped before the column becomes a typed enum.
UPDATE "stock_transfers" SET "status" = 'RECEIVED' WHERE "status" = 'COMPLETED';--> statement-breakpoint
ALTER TABLE "stock_transfers" ALTER COLUMN "status" SET DEFAULT 'DRAFT'::"public"."stock_transfer_status";--> statement-breakpoint
ALTER TABLE "stock_transfers" ALTER COLUMN "status" SET DATA TYPE "public"."stock_transfer_status" USING "status"::"public"."stock_transfer_status";--> statement-breakpoint
ALTER TABLE "ai_conversations" ADD COLUMN "channel" text DEFAULT 'STOREFRONT' NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_conversations" ADD COLUMN "branch_id" uuid;--> statement-breakpoint
ALTER TABLE "customer_profiles" ADD COLUMN "credit_limit" integer;--> statement-breakpoint
ALTER TABLE "inventory" ADD COLUMN "reorder_quantity" integer DEFAULT 20 NOT NULL;--> statement-breakpoint
ALTER TABLE "inventory" ADD COLUMN "overstock_threshold" integer;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "branch_id" uuid;--> statement-breakpoint
ALTER TABLE "purchase_order_items" ADD COLUMN "quantity_damaged" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD COLUMN "branch_id" uuid;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD COLUMN "discount_total" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD COLUMN "approved_by" uuid;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD COLUMN "approved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD COLUMN "rejected_reason" text;--> statement-breakpoint
ALTER TABLE "stock_transfer_items" ADD COLUMN "damaged_quantity" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_transfer_items" ADD COLUMN "note" text;--> statement-breakpoint
-- Backfill-safe: give every pre-existing transfer a unique reference before enforcing NOT NULL/UNIQUE.
ALTER TABLE "stock_transfers" ADD COLUMN "reference" text NOT NULL DEFAULT ('TRF-' || upper(substr(md5(gen_random_uuid()::text), 1, 10)));--> statement-breakpoint
ALTER TABLE "stock_transfers" ALTER COLUMN "reference" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD COLUMN "requested_by" uuid;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD COLUMN "approved_by" uuid;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD COLUMN "approved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD COLUMN "rejected_reason" text;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD COLUMN "dispatched_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD COLUMN "dispatched_by" uuid;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD COLUMN "received_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD COLUMN "received_by" uuid;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "business_name" text;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "tax_id" text;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "bank_name" text;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "bank_account_name" text;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "bank_account_number" text;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "payment_terms_days" integer;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "credit_limit" integer;--> statement-breakpoint
ALTER TABLE "warehouses" ADD COLUMN "branch_id" uuid;--> statement-breakpoint
ALTER TABLE "warehouses" ADD COLUMN "manager_id" uuid;--> statement-breakpoint
ALTER TABLE "anomaly_flags" ADD CONSTRAINT "anomaly_flags_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "branches" ADD CONSTRAINT "branches_manager_id_users_id_fk" FOREIGN KEY ("manager_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_insights" ADD CONSTRAINT "business_insights_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_insights" ADD CONSTRAINT "business_insights_generated_by_users_id_fk" FOREIGN KEY ("generated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_categories" ADD CONSTRAINT "expense_categories_account_id_chart_of_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."chart_of_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_transactions" ADD CONSTRAINT "financial_transactions_category_id_expense_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."expense_categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_transactions" ADD CONSTRAINT "financial_transactions_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_transactions" ADD CONSTRAINT "financial_transactions_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_transactions" ADD CONSTRAINT "financial_transactions_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_transactions" ADD CONSTRAINT "financial_transactions_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_received_items" ADD CONSTRAINT "goods_received_items_grn_id_goods_received_notes_id_fk" FOREIGN KEY ("grn_id") REFERENCES "public"."goods_received_notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_received_items" ADD CONSTRAINT "goods_received_items_purchase_order_item_id_purchase_order_items_id_fk" FOREIGN KEY ("purchase_order_item_id") REFERENCES "public"."purchase_order_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_received_items" ADD CONSTRAINT "goods_received_items_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_received_notes" ADD CONSTRAINT "goods_received_notes_purchase_order_id_purchase_orders_id_fk" FOREIGN KEY ("purchase_order_id") REFERENCES "public"."purchase_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_received_notes" ADD CONSTRAINT "goods_received_notes_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_received_notes" ADD CONSTRAINT "goods_received_notes_received_by_users_id_fk" FOREIGN KEY ("received_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_forecasts" ADD CONSTRAINT "inventory_forecasts_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_valuation_runs" ADD CONSTRAINT "inventory_valuation_runs_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_valuation_runs" ADD CONSTRAINT "inventory_valuation_runs_generated_by_users_id_fk" FOREIGN KEY ("generated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_reversal_of_id_journal_entries_id_fk" FOREIGN KEY ("reversal_of_id") REFERENCES "public"."journal_entries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_reversed_by_id_journal_entries_id_fk" FOREIGN KEY ("reversed_by_id") REFERENCES "public"."journal_entries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_posted_by_users_id_fk" FOREIGN KEY ("posted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entry_lines" ADD CONSTRAINT "journal_entry_lines_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entry_lines" ADD CONSTRAINT "journal_entry_lines_account_id_chart_of_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."chart_of_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offline_transactions" ADD CONSTRAINT "offline_transactions_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offline_transactions" ADD CONSTRAINT "offline_transactions_shift_id_pos_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."pos_shifts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offline_transactions" ADD CONSTRAINT "offline_transactions_cashier_id_users_id_fk" FOREIGN KEY ("cashier_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offline_transactions" ADD CONSTRAINT "offline_transactions_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_reconciliation_items" ADD CONSTRAINT "payment_reconciliation_items_reconciliation_id_payment_reconciliations_id_fk" FOREIGN KEY ("reconciliation_id") REFERENCES "public"."payment_reconciliations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_reconciliation_items" ADD CONSTRAINT "payment_reconciliation_items_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_reconciliations" ADD CONSTRAINT "payment_reconciliations_run_by_users_id_fk" FOREIGN KEY ("run_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_cash_movements" ADD CONSTRAINT "pos_cash_movements_shift_id_pos_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."pos_shifts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_cash_movements" ADD CONSTRAINT "pos_cash_movements_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_devices" ADD CONSTRAINT "pos_devices_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_devices" ADD CONSTRAINT "pos_devices_registered_by_users_id_fk" FOREIGN KEY ("registered_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_shifts" ADD CONSTRAINT "pos_shifts_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_shifts" ADD CONSTRAINT "pos_shifts_device_id_pos_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."pos_devices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_shifts" ADD CONSTRAINT "pos_shifts_cashier_id_users_id_fk" FOREIGN KEY ("cashier_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_shifts" ADD CONSTRAINT "pos_shifts_closed_by_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receivable_payments" ADD CONSTRAINT "receivable_payments_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receivable_payments" ADD CONSTRAINT "receivable_payments_customer_id_users_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receivable_payments" ADD CONSTRAINT "receivable_payments_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_forecasts" ADD CONSTRAINT "sales_forecasts_generated_by_users_id_fk" FOREIGN KEY ("generated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_invoices" ADD CONSTRAINT "supplier_invoices_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_invoices" ADD CONSTRAINT "supplier_invoices_purchase_order_id_purchase_orders_id_fk" FOREIGN KEY ("purchase_order_id") REFERENCES "public"."purchase_orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_invoices" ADD CONSTRAINT "supplier_invoices_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_invoice_id_supplier_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."supplier_invoices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_rates" ADD CONSTRAINT "tax_rates_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_sync_logs" ADD CONSTRAINT "transaction_sync_logs_offline_transaction_id_offline_transactions_id_fk" FOREIGN KEY ("offline_transaction_id") REFERENCES "public"."offline_transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_branches" ADD CONSTRAINT "user_branches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_branches" ADD CONSTRAINT "user_branches_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_branches" ADD CONSTRAINT "user_branches_assigned_by_users_id_fk" FOREIGN KEY ("assigned_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "anomaly_flags_dedupe_uq" ON "anomaly_flags" USING btree ("kind","entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "anomaly_flags_status_idx" ON "anomaly_flags" USING btree ("status","detected_at");--> statement-breakpoint
CREATE INDEX "branches_manager_idx" ON "branches" USING btree ("manager_id");--> statement-breakpoint
CREATE INDEX "business_insights_kind_idx" ON "business_insights" USING btree ("kind","created_at");--> statement-breakpoint
CREATE INDEX "chart_of_accounts_type_idx" ON "chart_of_accounts" USING btree ("type","code");--> statement-breakpoint
CREATE INDEX "expense_categories_kind_idx" ON "expense_categories" USING btree ("kind");--> statement-breakpoint
CREATE INDEX "financial_tx_period_idx" ON "financial_transactions" USING btree ("occurred_on","kind");--> statement-breakpoint
CREATE INDEX "financial_tx_branch_idx" ON "financial_transactions" USING btree ("branch_id","occurred_on");--> statement-breakpoint
CREATE INDEX "financial_tx_status_idx" ON "financial_transactions" USING btree ("status");--> statement-breakpoint
CREATE INDEX "grn_items_grn_idx" ON "goods_received_items" USING btree ("grn_id");--> statement-breakpoint
CREATE INDEX "grn_items_variant_idx" ON "goods_received_items" USING btree ("variant_id");--> statement-breakpoint
CREATE INDEX "grn_po_idx" ON "goods_received_notes" USING btree ("purchase_order_id");--> statement-breakpoint
CREATE INDEX "inventory_forecasts_generated_idx" ON "inventory_forecasts" USING btree ("generated_at");--> statement-breakpoint
CREATE INDEX "inventory_forecasts_variant_idx" ON "inventory_forecasts" USING btree ("variant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "journal_entries_source_uq" ON "journal_entries" USING btree ("source_type","source_id");--> statement-breakpoint
CREATE INDEX "journal_entries_date_idx" ON "journal_entries" USING btree ("entry_date");--> statement-breakpoint
CREATE INDEX "journal_entries_status_idx" ON "journal_entries" USING btree ("status","entry_date");--> statement-breakpoint
CREATE INDEX "journal_lines_entry_idx" ON "journal_entry_lines" USING btree ("entry_id");--> statement-breakpoint
CREATE INDEX "journal_lines_account_idx" ON "journal_entry_lines" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "offline_tx_device_status_idx" ON "offline_transactions" USING btree ("device_key","status");--> statement-breakpoint
CREATE INDEX "offline_tx_order_idx" ON "offline_transactions" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "offline_tx_created_idx" ON "offline_transactions" USING btree ("client_created_at");--> statement-breakpoint
CREATE INDEX "recon_items_recon_idx" ON "payment_reconciliation_items" USING btree ("reconciliation_id","kind");--> statement-breakpoint
CREATE INDEX "pos_cash_movements_shift_idx" ON "pos_cash_movements" USING btree ("shift_id");--> statement-breakpoint
CREATE INDEX "pos_devices_branch_idx" ON "pos_devices" USING btree ("branch_id");--> statement-breakpoint
CREATE INDEX "pos_shifts_cashier_idx" ON "pos_shifts" USING btree ("cashier_id","opened_at");--> statement-breakpoint
CREATE INDEX "pos_shifts_branch_idx" ON "pos_shifts" USING btree ("branch_id","status");--> statement-breakpoint
CREATE INDEX "receivable_payments_customer_idx" ON "receivable_payments" USING btree ("customer_id","paid_at");--> statement-breakpoint
CREATE INDEX "sales_forecasts_scope_idx" ON "sales_forecasts" USING btree ("scope_type","scope_id","created_at");--> statement-breakpoint
CREATE INDEX "stock_adjustments_variant_idx" ON "stock_adjustments" USING btree ("variant_id","created_at");--> statement-breakpoint
CREATE INDEX "stock_adjustments_actor_idx" ON "stock_adjustments" USING btree ("actor_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_invoices_supplier_number_uq" ON "supplier_invoices" USING btree ("supplier_id",lower("number"));--> statement-breakpoint
CREATE INDEX "supplier_invoices_supplier_idx" ON "supplier_invoices" USING btree ("supplier_id","status");--> statement-breakpoint
CREATE INDEX "supplier_invoices_due_idx" ON "supplier_invoices" USING btree ("due_date");--> statement-breakpoint
CREATE INDEX "supplier_payments_supplier_idx" ON "supplier_payments" USING btree ("supplier_id","paid_at");--> statement-breakpoint
CREATE INDEX "sync_logs_tx_idx" ON "transaction_sync_logs" USING btree ("offline_transaction_id","created_at");--> statement-breakpoint
CREATE INDEX "user_branches_branch_idx" ON "user_branches" USING btree ("branch_id");--> statement-breakpoint
ALTER TABLE "ai_conversations" ADD CONSTRAINT "ai_conversations_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_dispatched_by_users_id_fk" FOREIGN KEY ("dispatched_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_received_by_users_id_fk" FOREIGN KEY ("received_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_manager_id_users_id_fk" FOREIGN KEY ("manager_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stock_transfers_status_idx" ON "stock_transfers" USING btree ("status","created_at");--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_reference_unique" UNIQUE("reference");--> statement-breakpoint
ALTER TABLE "purchase_order_items" ADD CONSTRAINT "po_items_received_lte_ordered" CHECK ("purchase_order_items"."quantity_received" + "purchase_order_items"."quantity_damaged" <= "purchase_order_items"."quantity_ordered");--> statement-breakpoint
ALTER TABLE "purchase_order_items" ADD CONSTRAINT "po_items_qty" CHECK ("purchase_order_items"."quantity_ordered" > 0 and "purchase_order_items"."quantity_received" >= 0 and "purchase_order_items"."quantity_damaged" >= 0);--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_non_negative" CHECK ("purchase_orders"."subtotal" >= 0 and "purchase_orders"."discount_total" >= 0 and "purchase_orders"."total" >= 0);--> statement-breakpoint
ALTER TABLE "stock_transfer_items" ADD CONSTRAINT "stock_transfer_received_lte" CHECK ("stock_transfer_items"."received_quantity" + "stock_transfer_items"."damaged_quantity" <= "stock_transfer_items"."quantity");--> statement-breakpoint
ALTER TABLE "stock_transfer_items" ADD CONSTRAINT "stock_transfer_qty_pos" CHECK ("stock_transfer_items"."quantity" > 0 and "stock_transfer_items"."received_quantity" >= 0 and "stock_transfer_items"."damaged_quantity" >= 0);
/* ── Idempotent accounting seed so a deploy that only runs migrations still has a usable ledger ── */--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '1000', 'Cash on Hand', 'ASSET', 'Current assets', 'DEBIT', 'Physical cash in branch drawers.', true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '1010', 'Bank — Paystack', 'ASSET', 'Current assets', 'DEBIT', 'Settlements held with Paystack.', true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '1020', 'Bank — Flutterwave', 'ASSET', 'Current assets', 'DEBIT', 'Settlements held with Flutterwave.', true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '1030', 'Bank — Other', 'ASSET', 'Current assets', 'DEBIT', 'Other business bank accounts.', true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '1100', 'Inventory', 'ASSET', 'Current assets', 'DEBIT', 'Stock valued at weighted-average cost.', true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '1200', 'Accounts Receivable', 'ASSET', 'Current assets', 'DEBIT', 'Amounts customers owe on credit sales.', true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '1300', 'VAT Input (Recoverable)', 'ASSET', 'Current assets', 'DEBIT', 'VAT paid to suppliers, recoverable from FIRS.', true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '2000', 'Accounts Payable', 'LIABILITY', 'Current liabilities', 'CREDIT', 'Amounts owed to suppliers.', true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '2100', 'VAT Output (Payable)', 'LIABILITY', 'Current liabilities', 'CREDIT', 'VAT charged to customers, payable to FIRS.', true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '2200', 'Withholding Tax Payable', 'LIABILITY', 'Current liabilities', 'CREDIT', 'WHT deducted from supplier payments.', true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '3000', 'Owner''s Equity', 'EQUITY', 'Equity', 'CREDIT', 'Capital contributed by the owners.', true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '3100', 'Retained Earnings', 'EQUITY', 'Equity', 'CREDIT', 'Accumulated profits kept in the business.', true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '4000', 'Sales Revenue', 'REVENUE', 'Operating revenue', 'CREDIT', 'Retail and POS sales, net of discounts.', true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '4100', 'Wholesale Sales Revenue', 'REVENUE', 'Operating revenue', 'CREDIT', 'Approved wholesale account sales.', true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '4200', 'Shipping Income', 'REVENUE', 'Operating revenue', 'CREDIT', 'Delivery fees charged to customers.', true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '4900', 'Other Income', 'REVENUE', 'Non-operating revenue', 'CREDIT', 'Income that is not from selling stock.', true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '5000', 'Cost of Goods Sold', 'EXPENSE', 'Cost of sales', 'DEBIT', 'Weighted-average cost of stock sold.', true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '5100', 'Inventory Adjustments & Shrinkage', 'EXPENSE', 'Cost of sales', 'DEBIT', 'Damaged, lost or written-off stock.', true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '6000', 'Rent', 'EXPENSE', 'Operating expenses', 'DEBIT', null, true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '6010', 'Salaries & Wages', 'EXPENSE', 'Operating expenses', 'DEBIT', null, true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '6020', 'Utilities', 'EXPENSE', 'Operating expenses', 'DEBIT', null, true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '6030', 'Transport & Logistics', 'EXPENSE', 'Operating expenses', 'DEBIT', null, true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '6040', 'Marketing & Advertising', 'EXPENSE', 'Operating expenses', 'DEBIT', null, true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '6050', 'Bank & Payment Fees', 'EXPENSE', 'Operating expenses', 'DEBIT', null, true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '6060', 'Repairs & Maintenance', 'EXPENSE', 'Operating expenses', 'DEBIT', null, true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '6070', 'Internet & Software', 'EXPENSE', 'Operating expenses', 'DEBIT', null, true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '6080', 'Professional Fees', 'EXPENSE', 'Operating expenses', 'DEBIT', null, true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") VALUES (gen_random_uuid(), '6900', 'Sundry Expenses', 'EXPENSE', 'Operating expenses', 'DEBIT', null, true, true, now(), now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "expense_categories" ("id", "code", "name", "kind", "account_id", "is_active", "created_at") VALUES (gen_random_uuid(), 'RENT', 'Rent', 'EXPENSE', (select "id" from "chart_of_accounts" where "code" = '6000' limit 1), true, now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "expense_categories" ("id", "code", "name", "kind", "account_id", "is_active", "created_at") VALUES (gen_random_uuid(), 'SALARIES', 'Salaries & wages', 'EXPENSE', (select "id" from "chart_of_accounts" where "code" = '6010' limit 1), true, now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "expense_categories" ("id", "code", "name", "kind", "account_id", "is_active", "created_at") VALUES (gen_random_uuid(), 'UTILITIES', 'Utilities (power, water)', 'EXPENSE', (select "id" from "chart_of_accounts" where "code" = '6020' limit 1), true, now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "expense_categories" ("id", "code", "name", "kind", "account_id", "is_active", "created_at") VALUES (gen_random_uuid(), 'TRANSPORT', 'Transport & logistics', 'EXPENSE', (select "id" from "chart_of_accounts" where "code" = '6030' limit 1), true, now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "expense_categories" ("id", "code", "name", "kind", "account_id", "is_active", "created_at") VALUES (gen_random_uuid(), 'MARKETING', 'Marketing & advertising', 'EXPENSE', (select "id" from "chart_of_accounts" where "code" = '6040' limit 1), true, now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "expense_categories" ("id", "code", "name", "kind", "account_id", "is_active", "created_at") VALUES (gen_random_uuid(), 'BANK_FEES', 'Bank & payment fees', 'EXPENSE', (select "id" from "chart_of_accounts" where "code" = '6050' limit 1), true, now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "expense_categories" ("id", "code", "name", "kind", "account_id", "is_active", "created_at") VALUES (gen_random_uuid(), 'REPAIRS', 'Repairs & maintenance', 'EXPENSE', (select "id" from "chart_of_accounts" where "code" = '6060' limit 1), true, now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "expense_categories" ("id", "code", "name", "kind", "account_id", "is_active", "created_at") VALUES (gen_random_uuid(), 'SOFTWARE', 'Internet & software', 'EXPENSE', (select "id" from "chart_of_accounts" where "code" = '6070' limit 1), true, now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "expense_categories" ("id", "code", "name", "kind", "account_id", "is_active", "created_at") VALUES (gen_random_uuid(), 'PROFESSIONAL', 'Professional fees', 'EXPENSE', (select "id" from "chart_of_accounts" where "code" = '6080' limit 1), true, now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "expense_categories" ("id", "code", "name", "kind", "account_id", "is_active", "created_at") VALUES (gen_random_uuid(), 'SUNDRY', 'Sundry expenses', 'EXPENSE', (select "id" from "chart_of_accounts" where "code" = '6900' limit 1), true, now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "expense_categories" ("id", "code", "name", "kind", "account_id", "is_active", "created_at") VALUES (gen_random_uuid(), 'OTHER_INCOME', 'Other income', 'INCOME', (select "id" from "chart_of_accounts" where "code" = '4900' limit 1), true, now()) ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "tax_rates" ("id", "code", "name", "rate_bps", "prices_include_tax", "is_default", "is_active", "effective_from", "created_at", "updated_at") VALUES (gen_random_uuid(), 'VAT', 'Nigerian VAT', 750, true, true, true, now(), now(), now()) ON CONFLICT ("code") DO NOTHING;
