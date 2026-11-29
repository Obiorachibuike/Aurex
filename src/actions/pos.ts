"use server";

import { z } from "zod";
import { runAction, type ActionState } from "@/lib/action";
import { requirePermission } from "@/lib/auth/session";
import { AppError, ForbiddenError } from "@/lib/errors";
import { hasPermission } from "@/services/auth";
import { checkoutPos, searchPosProducts, type PosCheckoutInput } from "@/services/pos";

export async function searchPosProductsAction(query: string): Promise<NonNullable<ActionState<Awaited<ReturnType<typeof searchPosProducts>>>>> {
  return runAction(async () => {
    const actor = await requirePermission("pos.access");
    if (!hasPermission(actor, "pos.access")) throw new ForbiddenError();
    const q = z.string().max(120).parse(query);
    return { data: await searchPosProducts(q) };
  });
}

export async function checkoutPosAction(payload: string): Promise<NonNullable<ActionState<{ id: string; number: string; total: number; status: string; replayed: boolean; cashierName: string; customerName: string; createdAt: Date; items: { productName: string; sku: string; quantity: number; unitPrice: number; lineTotal: number }[] }>>> {
  return runAction(async () => {
    const actor = await requirePermission("pos.checkout");
    if (!hasPermission(actor, "pos.access")) throw new Error("You do not have access to POS.");
    let input: PosCheckoutInput;
    try {
      input = JSON.parse(payload) as PosCheckoutInput;
    } catch {
      throw new AppError("POS checkout data could not be read. Please try again.");
    }
    const order = await checkoutPos(input, actor.id, actor.name);
    return { data: order };
  });
}
