CREATE TABLE "catalogue_image_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sku" text NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"image_url" text,
	"public_id" text,
	"title" text,
	"specs" text,
	"fingerprint" text,
	"published_url" text,
	"note" text,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalogue_image_reviews_sku_unique" UNIQUE("sku")
);
--> statement-breakpoint
ALTER TABLE "catalogue_image_reviews" ADD CONSTRAINT "catalogue_image_reviews_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;