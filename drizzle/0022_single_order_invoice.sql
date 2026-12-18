-- Each order may have one canonical invoice document. This also makes invoice issuance idempotent under concurrent requests.
CREATE UNIQUE INDEX IF NOT EXISTS documents_one_order_invoice_idx
  ON documents (entity_id)
  WHERE entity_type = 'order' AND type = 'INVOICE' AND entity_id IS NOT NULL;
