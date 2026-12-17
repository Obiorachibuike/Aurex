-- Preserve historical rows while preventing new normalized category/name and PO/product duplicates.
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

CREATE OR REPLACE FUNCTION avalon_guard_po_product_line() RETURNS trigger AS $$
DECLARE product_key uuid;
BEGIN
  SELECT product_id INTO product_key FROM product_variants WHERE id = NEW.variant_id;
  IF product_key IS NULL THEN RETURN NEW; END IF; -- FK validation supplies the canonical missing-variant error.
  PERFORM pg_advisory_xact_lock(hashtextextended('po-product:' || NEW.purchase_order_id::text || ':' || product_key::text, 0));
  IF EXISTS (
    SELECT 1 FROM purchase_order_items i
    INNER JOIN product_variants v ON v.id = i.variant_id
    WHERE i.purchase_order_id = NEW.purchase_order_id AND v.product_id = product_key AND i.id <> NEW.id
  ) THEN
    RAISE EXCEPTION 'product already exists in purchase order' USING ERRCODE = '23505', CONSTRAINT = 'purchase_order_items_po_product_uq';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS purchase_order_items_po_variant_guard ON purchase_order_items;
DROP TRIGGER IF EXISTS purchase_order_items_po_product_guard ON purchase_order_items;
CREATE TRIGGER purchase_order_items_po_product_guard BEFORE INSERT OR UPDATE OF purchase_order_id, variant_id ON purchase_order_items
FOR EACH ROW EXECUTE FUNCTION avalon_guard_po_product_line();
