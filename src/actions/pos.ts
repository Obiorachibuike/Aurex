"use server";

import { revalidatePath } from "next/cache";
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
