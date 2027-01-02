import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import { AdminHeader, Section } from "@/components/admin/bits";
import { requireStaffPage } from "@/lib/auth/session";
import { formatDate, formatMoney } from "@/lib/utils";
import { db } from "@/db";
import { inventoryMovements, priceHistory, productVariants, products, users, warehouses } from "@/db/schema";
import { getFinanceBranchScope } from "@/services/customer-finance";
import { scopeAllowsBranch } from "@/services/locations";

export const metadata: Metadata = { title: "Product activity history" };

export default async function ProductHistory({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requireStaffPage("inventory.manage");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const scope = await getFinanceBranchScope(actor);
  const [product] = await db.select().from(products).where(eq(products.id, id)).limit(1);
  if (!product) notFound();
  const variants = await db.select().from(productVariants).where(eq(productVariants.productId, id)).orderBy(asc(productVariants.createdAt));
  const rows = await db
    .select({ movement: inventoryMovements, warehouseName: warehouses.name, actorName: users.name })
    .from(inventoryMovements)
    .leftJoin(warehouses, eq(warehouses.id, inventoryMovements.warehouseId))
    .leftJoin(users, eq(users.id, inventoryMovements.actorId))
    .where(or(eq(inventoryMovements.productId, id), ...variants.map((v) => eq(inventoryMovements.variantId, v.id))))
    .orderBy(sql`${inventoryMovements.createdAt} desc`)
    .limit(500);
  const visible = rows.filter((r) => scopeAllowsBranch(scope, r.movement.branchId));
  const variantIds = variants.map((v) => v.id);
  const priceRows = variantIds.length
    ? await db
        .select({ history: priceHistory, actorName: users.name })
        .from(priceHistory)
        .leftJoin(users, eq(users.id, priceHistory.changedBy))
        .where(inArray(priceHistory.variantId, variantIds))
        .orderBy(desc(priceHistory.createdAt))
        .limit(200)
    : [];
  const skuByVariant = new Map(variants.map((v) => [v.id, v.sku]));
  return (
    <>
      <AdminHeader title={`${product.name} — activity`} description="Permanent product, variant, inventory movement and price history. Entries remain available after archival." actions={<><Link className="btn btn-outline" href={`/admin/products/${id}`}>Edit product</Link><a className="btn btn-outline" href={`/api/admin/inventory/export?productId=${id}`}>Export</a></>} />
      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        {variants.map((v) => <div key={v.id} className="card p-4"><p className="font-medium">{v.name}</p><p className="font-mono text-xs text-faint">{v.sku}</p><p className="mt-2 text-sm text-muted">{v.isActive ? "Active" : "Inactive"}{v.deletedAt ? " · archived" : ""}</p></div>)}
      </div>
      <Section title={`Inventory movements (${visible.length})`}>
        <div className="overflow-x-auto table-scroll" tabIndex={0}><table className="table"><thead><tr><th>Date</th><th>Type</th><th>Variant/SKU</th><th>Reference</th><th>Actor</th><th>Location</th><th className="text-right">Sellable</th><th className="text-right">Physical</th><th className="text-right">Before → after</th></tr></thead><tbody>
          {visible.map(({ movement: m, warehouseName, actorName }) => <tr key={m.id}><td>{formatDate(m.createdAt)}</td><td><span className="badge">{m.type.toLowerCase()}</span></td><td>{m.variantName ?? m.variantId}<div className="font-mono text-[11px] text-faint">{m.sku ?? "—"}</div></td><td>{m.referenceType ? `${m.referenceType}: ${m.referenceId ?? "—"}` : m.transactionRef ?? "—"}{m.note ? <div className="text-xs text-faint">{m.note}</div> : null}</td><td>{actorName ?? "System"}</td><td>{warehouseName ?? "Network"}{m.counterpartMovementId ? <div className="text-[10px] text-faint">paired movement</div> : null}</td><td className={`text-right tabular-nums ${m.quantity < 0 ? "text-warning" : ""}`}>{m.quantity > 0 ? `+${m.quantity}` : m.quantity}</td><td className="text-right tabular-nums">{m.physicalQuantity > 0 ? `+${m.physicalQuantity}` : m.physicalQuantity}</td><td className="text-right tabular-nums">{m.beforeQuantity ?? "—"} → {m.afterQuantity ?? "—"}</td></tr>)}
          {!visible.length ? <tr><td colSpan={9} className="py-10 text-center text-muted">No movements recorded for this product yet.</td></tr> : null}
        </tbody></table></div>
      </Section>
      <div className="mt-6">
        <Section title={`Price history (${priceRows.length})`}>
          <div className="overflow-x-auto table-scroll" tabIndex={0}><table className="table"><thead><tr><th>Date</th><th>Variant/SKU</th><th className="text-right">Retail (set to)</th><th className="text-right">Wholesale (set to)</th><th>Changed by</th></tr></thead><tbody>
            {priceRows.map(({ history: h, actorName }) => <tr key={h.id}><td>{formatDate(h.createdAt, true)}</td><td className="font-mono text-xs">{skuByVariant.get(h.variantId) ?? h.variantId}</td><td className="text-right tabular-nums">{formatMoney(h.retailPrice)}</td><td className="text-right tabular-nums text-muted">{h.wholesalePrice != null ? formatMoney(h.wholesalePrice) : "—"}</td><td>{actorName ?? "System"}</td></tr>)}
            {!priceRows.length ? <tr><td colSpan={5} className="py-10 text-center text-muted">No price changes recorded yet — edits from the product page and the bulk tools will appear here.</td></tr> : null}
          </tbody></table></div>
          <p className="p-4 text-xs text-muted">Each row is the price after that change; read oldest → newest (bottom-up) to see an edit move the price. Cost-price-only changes don’t add rows here.</p>
        </Section>
      </div>
    </>
  );
}
