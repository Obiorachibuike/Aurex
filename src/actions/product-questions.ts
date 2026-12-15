"use server";

import { revalidatePath } from "next/cache";
import { runAction, str, type ActionState } from "@/lib/action";
import { requireAnyPermission } from "@/lib/auth/session";
import { getViewer } from "@/lib/viewer";
import { askProductQuestion, moderateProductQuestion } from "@/services/product-questions";

export async function askProductQuestionAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { user } = await getViewer();
    await askProductQuestion(
      {
        productId: str(fd, "productId"),
        authorName: str(fd, "authorName") || user?.name || "",
        email: str(fd, "email") || user?.email || "",
        question: str(fd, "question"),
      },
      user,
    );
    revalidatePath(`/products/${str(fd, "slug")}`);
    return { message: "Thanks — your question was submitted for moderation. We will publish it with an answer." };
  }, { scope: "product_question.ask" });
}

export async function moderateProductQuestionAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("marketing.manage", "products.manage");
    await moderateProductQuestion(
      {
        id: str(fd, "id"),
        answer: str(fd, "answer"),
        decision: str(fd, "decision"),
        moderationNote: str(fd, "moderationNote"),
      },
      actor,
    );
    revalidatePath("/admin/questions");
    return { message: `Question ${str(fd, "decision") === "PUBLISHED" ? "published" : "rejected"}.` };
  }, { scope: "product_question.moderate", audience: "admin" });
}
