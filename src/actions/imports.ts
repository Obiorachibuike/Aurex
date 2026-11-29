"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { runAction, str, type ActionState } from "@/lib/action";
import { requirePermission } from "@/lib/auth/session";
import { rollbackImportBatch } from "@/services/product-import";

export async function rollbackImportAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(
    async () => {
      const actor = await requirePermission("products.manage");
      const batchId = z.string().uuid().parse(str(fd, "batchId"));
      await rollbackImportBatch(batchId, actor.id);
      revalidatePath("/admin/products");
      revalidatePath("/admin/products/import");
      revalidatePath("/admin/inventory");
      revalidatePath("/", "layout");
      return { message: "Import batch rolled back and inventory movements reversed." };
    },
    { scope: "admin.imports.rollback", audience: "admin" },
  );
}
