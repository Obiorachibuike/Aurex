/** Emits the idempotent accounting seed as SQL, so the migration carries the same data as seedBase. */
import { CHART_OF_ACCOUNTS_SEED, DEFAULT_TAX_RATES, EXPENSE_CATEGORY_SEED } from "@/db/seed/accounting";

const q = (v: unknown) => (v === null || v === undefined ? "null" : typeof v === "number" || typeof v === "boolean" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const out: string[] = ["/* ── Idempotent accounting seed so a deploy that only runs migrations still has a usable ledger ── */"];
for (const a of CHART_OF_ACCOUNTS_SEED) {
  out.push(
    `INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "subtype", "normal_balance", "description", "is_system", "is_active", "created_at", "updated_at") ` +
      `VALUES (gen_random_uuid(), ${q(a.code)}, ${q(a.name)}, ${q(a.type)}, ${q("subtype" in a ? a.subtype : null)}, ${q(a.normalBalance)}, ${q("description" in a ? a.description : null)}, true, true, now(), now()) ` +
      `ON CONFLICT ("code") DO NOTHING;`,
  );
}
for (const c of EXPENSE_CATEGORY_SEED) {
  out.push(
    `INSERT INTO "expense_categories" ("id", "code", "name", "kind", "account_id", "is_active", "created_at") ` +
      `VALUES (gen_random_uuid(), ${q(c.code)}, ${q(c.name)}, ${q(c.kind)}, (select "id" from "chart_of_accounts" where "code" = ${q(c.account)} limit 1), true, now()) ` +
      `ON CONFLICT ("code") DO NOTHING;`,
  );
}
for (const t of DEFAULT_TAX_RATES) {
  out.push(
    `INSERT INTO "tax_rates" ("id", "code", "name", "rate_bps", "prices_include_tax", "is_default", "is_active", "effective_from", "created_at", "updated_at") ` +
      `VALUES (gen_random_uuid(), ${q(t.code)}, ${q(t.name)}, ${t.rateBps}, ${t.pricesIncludeTax}, ${t.isDefault}, true, now(), now(), now()) ` +
      `ON CONFLICT ("code") DO NOTHING;`,
  );
}
process.stdout.write(out.join("\n") + "\n");
