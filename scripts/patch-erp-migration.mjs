#!/usr/bin/env node
/**
 * Post-processes the generated ERP migration so it is safe to run against a populated database:
 *  1. `stock_transfers.reference` is backfilled with a unique value before NOT NULL/UNIQUE.
 *  2. The legacy `COMPLETED` transfer status is mapped to `RECEIVED` before the enum cast.
 *  3. The idempotent chart-of-accounts / expense-category / tax-rate seed is appended.
 * Run after `npx drizzle-kit generate --name erp_expansion`.
 */
import fs from "node:fs";
import { execFileSync } from "node:child_process";

const target = "drizzle/0006_erp_expansion.sql";
let sql = fs.readFileSync(target, "utf8");

const refOld = 'ALTER TABLE "stock_transfers" ADD COLUMN "reference" text NOT NULL;--> statement-breakpoint\n';
const refNew =
  "-- Backfill-safe: give every pre-existing transfer a unique reference before enforcing NOT NULL/UNIQUE.\n" +
  'ALTER TABLE "stock_transfers" ADD COLUMN "reference" text NOT NULL DEFAULT (\'TRF-\' || upper(substr(md5(gen_random_uuid()::text), 1, 10)));--> statement-breakpoint\n' +
  'ALTER TABLE "stock_transfers" ALTER COLUMN "reference" DROP DEFAULT;--> statement-breakpoint\n';
if (sql.includes(refOld)) sql = sql.replace(refOld, refNew);
else if (!sql.includes('DEFAULT (\'TRF-\'')) throw new Error("stock_transfers.reference backfill marker not found");

const statusOld = 'ALTER TABLE "stock_transfers" ALTER COLUMN "status" SET DEFAULT \'DRAFT\'::"public"."stock_transfer_status";--> statement-breakpoint\n';
const statusNew =
  "-- Legacy status values are mapped before the column becomes a typed enum.\n" +
  'UPDATE "stock_transfers" SET "status" = \'RECEIVED\' WHERE "status" = \'COMPLETED\';--> statement-breakpoint\n' +
  statusOld;
if (sql.includes(statusOld)) sql = sql.replace(statusOld, statusNew);
else if (!sql.includes("SET \"status\" = 'RECEIVED'")) throw new Error("stock_transfers.status mapping marker not found");

const seed = execFileSync("npx", ["tsx", "scripts/erp-seed-sql.ts"], { encoding: "utf8" }).trim();
if (!sql.includes("Idempotent accounting seed")) sql = `${sql.trimEnd()}\n${seed.replace(/\n/g, "--> statement-breakpoint\n")}\n`;

fs.writeFileSync(target, sql);
console.log(`patched ${target}`);
