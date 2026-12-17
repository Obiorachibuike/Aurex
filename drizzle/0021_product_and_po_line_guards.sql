-- Preserve historical rows while preventing new normalized category/name and PO/variant duplicates.
-- Triggers take transaction-scoped advisory locks so concurrent writers serialize safely.
CREATE OR REPLACE FUNCTION avalon_guard_product_category_name() RETURNS trigger AS $$
DECLARE normalized text;
BEGIN
  normalized := lower(regexp_replace(trim(NEW.name), '[[:space:]]+', ' ', 'g'));
  PERFORM pg_advisory_xact_lock(hashtextextended('product-name:' || NEW.category_id::text || ':' || normalized, 0));
  IF NEW.deleted_at IS NULL AND EXISTS (
    SELECT 1 FROM products p WHERE p.category_id = NEW.category_id AND p.deleted_at IS NULL AND p.id <> NEW.id
      AND lower(regexp_replace(trim(p.name), '[[:space:]]+', ' ', 'g')) = normalized
  ) THEN
    RAISE EXCEPTION 'product name already exists in category' USING ERRCODE = '23505', CONSTRAINT = 'products_category_normalized_name_uq';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS products_category_normalized_name_guard ON products;
CREATE TRIGGER products_category_normalized_name_guard BEFORE INSERT OR UPDATE OF name, category_id, deleted_at ON products
FOR EACH ROW EXECUTE FUNCTION avalon_guard_product_category_name();

CREATE OR REPLACE FUNCTION avalon_guard_po_variant_line() RETURNS trigger AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('po-line:' || NEW.purchase_order_id::text || ':' || NEW.variant_id::text, 0));
  IF EXISTS (SELECT 1 FROM purchase_order_items i WHERE i.purchase_order_id = NEW.purchase_order_id AND i.variant_id = NEW.variant_id AND i.id <> NEW.id) THEN
    RAISE EXCEPTION 'variant already exists in purchase order' USING ERRCODE = '23505', CONSTRAINT = 'purchase_order_items_po_variant_uq';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS purchase_order_items_po_variant_guard ON purchase_order_items;
CREATE TRIGGER purchase_order_items_po_variant_guard BEFORE INSERT OR UPDATE OF purchase_order_id, variant_id ON purchase_order_items
FOR EACH ROW EXECUTE FUNCTION avalon_guard_po_variant_line();
