"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { runAction, str, int, type ActionState } from "@/lib/action";
import { requireAnyPermission, requirePermission } from "@/lib/auth/session";
import {
  assessOrderRisk,
  decideAiRecommendation,
  decidePricingRecommendation,
  generateInventoryAdvice,
  generatePricingAdvice,
  generateSalesAdvice,
  publishPricingRecommendation,
  reviewRiskAssessment,
} from "@/services/ai/advisory";

const revalidate = () => { revalidatePath("/admin/advisory"); revalidatePath("/admin/insights"); revalidatePath("/admin/products"); };

export async function generateInventoryAdviceAction(): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("ai.manage", "ai.analyst", "ai.view", "inventory.manage");
    const result = await generateInventoryAdvice({ horizonDays: 30, sampleDays: 120, reviewDays: 14, limit: 100 }, actor);
    revalidate();
    return { message: `${result.count} inventory recommendation(s) generated for review.`, data: result };
  });
}

export async function generateSalesForecastAction(): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("ai.manage", "ai.analyst", "ai.view");
    const result = await generateSalesAdvice({ horizonDays: 30, sampleDays: 120 }, actor);
    revalidate();
    return { message: "Sales forecast generated with assumptions and uncertainty.", data: result };
  });
}

export async function decideAiRecommendationAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("ai.manage", "ai.analyst", "inventory.manage");
    const result = await decideAiRecommendation(z.string().uuid().parse(str(fd, "recommendationId")), actor, {
      decision: (str(fd, "decision") || "ACCEPTED") as "ACCEPTED" | "EDITED" | "REJECTED",
      note: str(fd, "note") || undefined,
      editedQuantity: int(fd, "editedQuantity") || undefined,
      createDraftPurchase: str(fd, "createDraftPurchase") === "true",
    });
    revalidate();
    return { message: result.purchaseOrderId ? "Recommendation decided and a draft purchase order was created for review." : "Recommendation decision saved.", data: result };
  });
}

export async function assessOrderRiskAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("orders.view");
    const result = await assessOrderRisk(z.string().uuid().parse(str(fd, "orderId")), actor);
    revalidate();
    return { message: `Risk review: ${result.level.toLowerCase()} (${(result.scoreBps / 100).toFixed(0)}%). Human review only; no order action was taken.`, data: result };
  });
}

export async function reviewRiskAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("orders.manage", "finance.manage", "ai.manage");
    await reviewRiskAssessment(str(fd, "assessmentId"), actor, str(fd, "outcome") === "ESCALATED" ? "ESCALATED" : "CLEARED", str(fd, "note"));
    revalidate();
    return { message: "Risk review recorded." };
  });
}

export async function generatePricingAdviceAction(): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("products.manage", "products.edit");
    const result = await generatePricingAdvice(actor, 150);
    revalidate();
    return { message: `${result.count} pricing recommendation(s) generated. None were published automatically.`, data: result };
  });
}

export async function decidePricingAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("products.manage", "products.edit");
    await decidePricingRecommendation(str(fd, "recommendationId"), actor, {
      decision: (str(fd, "decision") || "ACCEPTED") as "ACCEPTED" | "EDITED" | "REJECTED",
      editedPrice: int(fd, "editedPrice") || undefined,
      note: str(fd, "note") || undefined,
    });
    revalidate();
    return { message: "Pricing decision saved. Publish explicitly to change the catalogue." };
  });
}

export async function publishPricingAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("products.manage", "products.edit");
    const result = await publishPricingRecommendation(str(fd, "recommendationId"), actor, str(fd, "confirmation"));
    revalidate();
    return { message: `Live price updated to ${(result.price / 100).toFixed(2)} after explicit confirmation.`, data: result };
  });
}
