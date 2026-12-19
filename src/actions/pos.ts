"use server";

import { revalidatePath } from "next/cache";
import { normalizeProductName } from "@/services/product-name";
import { z } from "zod";
import { runAction, type ActionState } from "@/lib/action";
import { requirePermission } from "@/lib/auth/session";
import { AppError, ForbiddenError } from "@/lib/errors";
import { hasPermission } from "@/services/auth";
import {
  checkoutPos,
  searchPosCustomers,
  searchPosProducts,
  type PosCheckoutInput,
  type PosCustomerSummary,
  type PosSaleReceipt,
} from "@/services/pos";

export async function searchPosProductsAction(
  query: string,
): Promise<NonNullable<ActionState<Awaited<ReturnType<typeof searchPosProducts>>>>> {
  return runAction(
    async () => {
      const actor = await requirePermission("pos.access");
      if (!hasPermission(actor, "pos.access")) throw new ForbiddenError("You do not have access to POS.");
      const q = z.string().max(120).parse(query);
      return { data: await searchPosProducts(q) };
    },
    { scope: "pos.search", audience: "admin" },
  );
}

export async function searchPosCustomersAction(
  query: string,
): Promise<NonNullable<ActionState<PosCustomerSummary[]>>> {
  return runAction(
    async () => {
      const actor = await requirePermission("pos.access");
      if (!hasPermission(actor, "pos.access")) throw new ForbiddenError("You do not have access to POS.");
      const q = z.string().max(80).parse(query);
      return { data: await searchPosCustomers(q) };
    },
    { scope: "pos.customers", audience: "admin" },
  );
}

export async function lookupPosOrderListAction(payload: string) {
  return runAction(async () => {
    const actor = await requirePermission("pos.access");
    if (!hasPermission(actor, "pos.access")) throw new ForbiddenError("You do not have access to POS.");
    let parsed: unknown;
    try { parsed = JSON.parse(payload); } catch { throw new AppError("The pasted product list could not be read.", "POS_LIST_INVALID", 400); }
    const schema = z.array(z.object({ rowNumber: z.number().int().positive(), productKey: z.string().trim().min(1).max(160), quantity: z.number().int().min(1).max(10_000) })).min(1).max(100);
    const input = schema.parse(parsed);
    const output: Array<{ rowNumber: number; productKey: string; quantity: number; candidates: Awaited<ReturnType<typeof searchPosProducts>>; exact: boolean }> = [];
    for (let i = 0; i < input.length; i += 8) {
      const chunk = await Promise.all(input.slice(i, i + 8).map(async (row) => {
        const found = await searchPosProducts(row.productKey);
        const key = row.productKey.trim().toLocaleLowerCase("en-US");
        const exact = found.filter((product) => product.sku.toLocaleLowerCase("en-US") === key || product.barcode?.toLocaleLowerCase("en-US") === key || normalizeProductName(product.name) === normalizeProductName(row.productKey));
        return { rowNumber: row.rowNumber, productKey: row.productKey, quantity: row.quantity, candidates: exact.length ? exact : found.slice(0, 5), exact: exact.length > 0 };
      }));
      output.push(...chunk);
    }
    return { data: output };
  }, { scope: "pos.list-lookup", audience: "admin" });
}

export async function checkoutPosAction(
  payload: string,
): Promise<NonNullable<ActionState<PosSaleReceipt>>> {
  return runAction(
    async () => {
      const actor = await requirePermission("pos.checkout");
      if (!hasPermission(actor, "pos.access")) {
        throw new ForbiddenError("You do not have access to POS.");
      }
      let input: PosCheckoutInput;
      try {
        input = JSON.parse(payload) as PosCheckoutInput;
      } catch {
        throw new AppError("POS checkout data could not be read. Please refresh and try again.", "POS_PAYLOAD_INVALID", 400);
      }
      const canDiscount = hasPermission(actor, "orders.manage") || hasPermission(actor, "marketing.manage");
      const order = await checkoutPos(input, actor.id, actor.name, { canDiscount });
      revalidatePath("/admin/pos");
      revalidatePath("/admin/orders");
      revalidatePath("/admin/inventory");
      return { data: order };
    },
    { scope: "pos.checkout", audience: "admin" },
  );
}
