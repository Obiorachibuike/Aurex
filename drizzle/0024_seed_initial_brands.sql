-- Seed baseline device/product types without replacing existing logos, names, or active state.
INSERT INTO brands (name, slug, is_active)
VALUES
  ('Samsung', 'samsung', true),
  ('Apple (iPhone)', 'apple-iphone', true),
  ('Tecno', 'tecno', true),
  ('Infinix', 'infinix', true),
  ('itel', 'itel', true),
  ('Gionee', 'gionee', true),
  ('Xiaomi', 'xiaomi', true),
  ('Redmi', 'redmi', true),
  ('POCO', 'poco', true),
  ('OPPO', 'oppo', true),
  ('Vivo', 'vivo', true),
  ('Realme', 'realme', true),
  ('Huawei', 'huawei', true),
  ('Nokia', 'nokia', true),
  ('Motorola', 'motorola', true),
  ('OnePlus', 'oneplus', true),
  ('Google Pixel', 'google-pixel', true),
  ('Sony', 'sony', true),
  ('Honor', 'honor', true),
  ('ZTE', 'zte', true),
  ('Lenovo', 'lenovo', true),
  ('ASUS', 'asus', true),
  ('TCL', 'tcl', true),
  ('Nothing', 'nothing', true),
  ('Blackview', 'blackview', true)
ON CONFLICT (slug) DO NOTHING;
