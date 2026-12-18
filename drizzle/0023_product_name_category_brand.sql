-- Scope normalized product-name uniqueness to category + product type (brand).
-- Existing records are never deleted or rewritten; this allows the same name across brands.
CREATE OR REPLACE FUNCTION avalon_guard_product_category_name() RETURNS trigger AS $$
DECLARE normalized text;
DECLARE brand_key text;
BEGIN
  normalized := lower(regexp_replace(trim(NEW.name), '[[:space:]]+', ' ', 'g'));
  brand_key := coalesce(NEW.brand_id::text, 'none');
  PERFORM pg_advisory_xact_lock(hashtextextended('product-name:' || NEW.category_id::text || ':' || brand_key || ':' || normalized, 0));
  IF NEW.deleted_at IS NULL AND EXISTS (
    SELECT 1 FROM products p
    WHERE p.category_id = NEW.category_id
      AND p.brand_id IS NOT DISTINCT FROM NEW.brand_id
      AND p.deleted_at IS NULL
      AND p.id <> NEW.id
      AND lower(regexp_replace(trim(p.name), '[[:space:]]+', ' ', 'g')) = normalized
  ) THEN
    RAISE EXCEPTION 'product name already exists in category and product type' USING ERRCODE = '23505', CONSTRAINT = 'products_category_brand_normalized_name_uq';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
