import "./load-env";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { closeDb, db } from "../src/db";
import { seedBase } from "../src/db/seed/base";
import { classifyError, redactSensitiveText } from "../src/lib/errors";

async function main() {
  if (!process.env.DATABASE_URL?.trim()) {
    console.error("[db:migrate] ENV_DATABASE_URL_MISSING: DATABASE_URL is not set — skipping migrations.");
    process.exit(process.env.VERCEL ? 1 : 0);
  }
  await migrate(db, { migrationsFolder: "./drizzle" });
  console.log("Migrations applied.");

  if (process.env.SKIP_BASE_SEED !== "true") {
    await seedBase(db);
    console.log("Base roles, permissions, and starter reference data verified.");
  }
  await closeDb();
}
main().catch((e) => {
  const classified = classifyError(e, { scope: "scripts.migrate", audience: "admin" });
  console.error(
    JSON.stringify({
      level: "error",
      where: "scripts.migrate",
      code: classified.code,
      message: redactSensitiveText(classified.message),
      description: redactSensitiveText(classified.description),
      action: classified.action,
    }),
  );
  process.exit(1);
});
