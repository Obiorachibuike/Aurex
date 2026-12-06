-- AVALON rebrand: update known default brand copy while preserving technical identifiers.
-- SKU/order prefixes (AUR-), cookie names, payment references and other compatibility
-- contracts are deliberately untouched. Custom store names are only changed when they
-- still equal the legacy default, so merchant-edited values are never overwritten.

UPDATE "store_settings"
SET "value" = jsonb_set("value", '{name}', '"AVALON"', true), "updated_at" = now()
WHERE "key" = 'store' AND "value"->>'name' = 'AUREX';--> statement-breakpoint
UPDATE "store_settings"
SET "value" = jsonb_set("value", '{legalName}', '"AVALON — A KodexTeck Company"', true), "updated_at" = now()
WHERE "key" = 'store' AND "value"->>'legalName' = 'AUREX — A KodexTeck Company';--> statement-breakpoint
UPDATE "store_settings"
SET "value" = jsonb_set("value", '{tagline}', '"Premium Commerce & Retail Management Platform"', true), "updated_at" = now()
WHERE "key" = 'store' AND "value"->>'tagline' = 'Built for Performance.';--> statement-breakpoint
UPDATE "store_settings"
SET "value" = jsonb_set("value", '{supportEmail}', '"support@avalon.ng"', true), "updated_at" = now()
WHERE "key" = 'store' AND "value"->>'supportEmail' = 'support@aurex.ng';--> statement-breakpoint
-- Rebrand merchant-editable notification copy in place (same JSON shape).
UPDATE "store_settings"
SET "value" = replace(replace("value"::text, 'AUREX', 'AVALON'), 'Aurex', 'Avalon')::jsonb, "updated_at" = now()
WHERE "key" IN ('store', 'notifications') AND ("value"::text LIKE '%AUREX%' OR "value"::text LIKE '%Aurex%');--> statement-breakpoint
-- Rename the seeded manufacturer brand only when doing so cannot violate uniqueness.
-- Its slug remains unchanged for existing product/filter links.
UPDATE "brands"
SET "name" = 'AVALON'
WHERE "name" = 'AUREX'
  AND NOT EXISTS (SELECT 1 FROM "brands" AS "existing" WHERE "existing"."name" = 'AVALON');--> statement-breakpoint
-- Rename only the exact demo accessory names created by the old seed.
UPDATE "products"
SET "name" = replace("name", 'AUREX', 'AVALON'), "updated_at" = now()
WHERE "name" IN ('AUREX 25W USB-C Fast Charger', 'AUREX Braided USB-C Cable (1.2m)');--> statement-breakpoint
-- Starter knowledge-base documents are brand copy; preserve their slugs/URLs.
UPDATE "knowledge_documents"
SET "title" = replace("title", 'AUREX', 'AVALON'),
    "content" = replace("content", 'AUREX', 'AVALON')
WHERE "title" LIKE '%AUREX%' OR "content" LIKE '%AUREX%';--> statement-breakpoint
UPDATE "knowledge_documents"
SET "content" = $avalon_about$AVALON is the Premium Commerce & Retail Management Platform from KodexTeck. We unify online storefront, point of sale, inventory, orders, payments, customers and reporting for modern retail teams.

Our catalogue supplies smartphone replacement parts — screens, batteries, charging ports, flex cables, camera modules, speakers, housings — plus screen protectors, accessories and board-level components to repair technicians, retailers and individual customers across Nigeria. Every part is listed against the exact phone models it fits, so you can order with confidence. Our tagline is Built for Performance.$avalon_about$
WHERE "slug" = 'about'
  AND "content" LIKE 'AVALON is a mobile technologies and electronics components brand owned by KodexTeck.%';--> statement-breakpoint

