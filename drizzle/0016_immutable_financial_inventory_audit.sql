-- Ledger, stock-history and audit records are append-only. Corrections must be new linked rows
-- (reversals/adjustments), never rewrites of the original evidence.
-- 0014 installed preliminary immutability triggers before the historical snapshot backfills.
-- Drop them inside this migration transaction, backfill, then install the final append-only rules.
DROP TRIGGER IF EXISTS inventory_movements_immutable ON "inventory_movements";
DROP TRIGGER IF EXISTS customer_ledger_entries_immutable ON "customer_ledger_entries";
DROP TRIGGER IF EXISTS customer_ledger_allocations_immutable ON "customer_ledger_allocations";
DROP TRIGGER IF EXISTS audit_logs_immutable ON "audit_logs";
--> statement-breakpoint
-- Backfill human-readable snapshots on pre-ledger movement rows so product renames/archival do
-- not erase the meaning of historical evidence.
UPDATE "inventory_movements" AS m
SET
  "product_id" = COALESCE(m."product_id", pv."product_id"),
  "sku" = COALESCE(m."sku", pv."sku"),
  "variant_name" = COALESCE(m."variant_name", pv."name"),
  "product_name" = COALESCE(m."product_name", p."name")
FROM "product_variants" pv
INNER JOIN "products" p ON p."id" = pv."product_id"
WHERE m."variant_id" = pv."id"
  AND (m."product_id" IS NULL OR m."sku" IS NULL OR m."variant_name" IS NULL OR m."product_name" IS NULL);
--> statement-breakpoint
UPDATE "inventory_movements" AS m
SET "branch_id" = w."branch_id"
FROM "warehouses" w
WHERE m."warehouse_id" = w."id"
  AND m."branch_id" IS NULL
  AND w."branch_id" IS NOT NULL;
--> statement-breakpoint
-- Before 0014, quantity was the only signed movement field. For warehouse-bound rows it also
-- represented the physical effect; preserve that history instead of leaving physicalQuantity at 0.
UPDATE "inventory_movements"
SET "physical_quantity" = "quantity"
WHERE "warehouse_id" IS NOT NULL
  AND "physical_quantity" = 0
  AND "quantity" <> 0
  AND "type"::text IN ('RECEIVE','SALE','RETURN','ADJUST','COUNT','DAMAGE','LOSS','WRITE_OFF','CORRECTION','TRANSFER');
--> statement-breakpoint
-- Warehouse opening snapshots were taken at current on-hand. Rebase them against only the
-- movements that already existed at snapshot time; later movements must stay additive.
UPDATE "inventory_opening_balances" AS ob
SET "quantity" = ob."quantity" - hist.total
FROM (
  SELECT
    prior."id",
    COALESCE(SUM(CASE WHEN m."type"::text IN ('RESERVE','RELEASE','OPENING_BALANCE') THEN 0 ELSE m."physical_quantity" END), 0)::int AS total
  FROM "inventory_opening_balances" prior
  LEFT JOIN "inventory_movements" m
    ON m."variant_id" = prior."variant_id"
   AND m."warehouse_id" = prior."warehouse_id"
   AND m."created_at" <= prior."created_at"
  WHERE prior."warehouse_id" IS NOT NULL
    AND prior."source" = 'MIGRATION_WAREHOUSE_OPENING_SNAPSHOT'
  GROUP BY prior."id"
) hist
WHERE ob."id" = hist."id";
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.aurex_prevent_append_only_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '% is append-only; insert a correction row instead of updating or deleting history', TG_TABLE_NAME
    USING ERRCODE = '55000';
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS customer_ledger_entries_append_only ON "customer_ledger_entries";
CREATE TRIGGER customer_ledger_entries_append_only
BEFORE UPDATE OR DELETE ON "customer_ledger_entries"
FOR EACH ROW EXECUTE FUNCTION public.aurex_prevent_append_only_mutation();
--> statement-breakpoint
DROP TRIGGER IF EXISTS customer_ledger_allocations_append_only ON "customer_ledger_allocations";
CREATE TRIGGER customer_ledger_allocations_append_only
BEFORE UPDATE OR DELETE ON "customer_ledger_allocations"
FOR EACH ROW EXECUTE FUNCTION public.aurex_prevent_append_only_mutation();
--> statement-breakpoint
DROP TRIGGER IF EXISTS inventory_movements_append_only ON "inventory_movements";
CREATE TRIGGER inventory_movements_append_only
BEFORE UPDATE OR DELETE ON "inventory_movements"
FOR EACH ROW EXECUTE FUNCTION public.aurex_prevent_append_only_mutation();
--> statement-breakpoint
DROP TRIGGER IF EXISTS inventory_opening_balances_append_only ON "inventory_opening_balances";
CREATE TRIGGER inventory_opening_balances_append_only
BEFORE UPDATE OR DELETE ON "inventory_opening_balances"
FOR EACH ROW EXECUTE FUNCTION public.aurex_prevent_append_only_mutation();
--> statement-breakpoint
DROP TRIGGER IF EXISTS audit_logs_append_only ON "audit_logs";
CREATE TRIGGER audit_logs_append_only
BEFORE UPDATE OR DELETE ON "audit_logs"
FOR EACH ROW EXECUTE FUNCTION public.aurex_prevent_append_only_mutation();
--> statement-breakpoint
DROP TRIGGER IF EXISTS customer_ledger_reconciliations_append_only ON "customer_ledger_reconciliations";
CREATE TRIGGER customer_ledger_reconciliations_append_only
BEFORE UPDATE OR DELETE ON "customer_ledger_reconciliations"
FOR EACH ROW EXECUTE FUNCTION public.aurex_prevent_append_only_mutation();
--> statement-breakpoint
DROP TRIGGER IF EXISTS inventory_reconciliation_runs_append_only ON "inventory_reconciliation_runs";
CREATE TRIGGER inventory_reconciliation_runs_append_only
BEFORE UPDATE OR DELETE ON "inventory_reconciliation_runs"
FOR EACH ROW EXECUTE FUNCTION public.aurex_prevent_append_only_mutation();
--> statement-breakpoint
DROP TRIGGER IF EXISTS inventory_reconciliation_items_append_only ON "inventory_reconciliation_items";
CREATE TRIGGER inventory_reconciliation_items_append_only
BEFORE UPDATE OR DELETE ON "inventory_reconciliation_items"
FOR EACH ROW EXECUTE FUNCTION public.aurex_prevent_append_only_mutation();
