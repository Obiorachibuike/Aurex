ALTER TABLE "documents" ADD COLUMN "supplementary" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- One canonical (non-supplementary) invoice per order; supplementary invoices issued
-- after order changes carry their own sequential AVL number and are excluded here.
DROP INDEX IF EXISTS "documents_one_order_invoice_idx";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "documents_one_order_invoice_idx" ON "documents" ("entity_id") WHERE entity_type = 'order' AND type = 'INVOICE' AND entity_id IS NOT NULL AND NOT supplementary AND status = 'ISSUED';
