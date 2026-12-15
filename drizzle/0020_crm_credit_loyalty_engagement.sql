ALTER TABLE "carts" ADD COLUMN "recovery_email_opt_in" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "carts" ADD COLUMN "recovery_whatsapp_opt_in" boolean DEFAULT false NOT NULL;