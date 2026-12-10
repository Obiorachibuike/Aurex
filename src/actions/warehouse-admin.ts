"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { runAction, str, int, type ActionState } from "@/lib/action";
import { requireAnyPermission } from "@/lib/auth/session";
import {
  approveCycleCount,
  assignPickList,
  createCycleCount,
  createPickList,
  createWarehouseLocation,
  createWarehouseZone,
  dispatchPickList,
  ensureVariantBarcode,
  notifyAvailabilityAlerts,
  packPickList,
  pickItem,
  recordCycleCountLine,
  scanCode,
  startCycleCount,
  submitCycleCount,
  upsertReorderRule,
} from "@/services/warehouse";

const revalidate = () => { revalidatePath("/admin/warehouse"); revalidatePath("/admin/inventory"); };

export async function createZoneAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("warehouses.create", "inventory.manage");
    await createWarehouseZone({ warehouseId: str(fd, "warehouseId"), name: str(fd, "name"), code: str(fd, "code"), type: str(fd, "type") || "STORAGE" }, actor);
    revalidate();
    return { message: "Warehouse zone saved." };
  });
}

export async function createLocationAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("warehouses.create", "inventory.manage");
    await createWarehouseLocation({ warehouseId: str(fd, "warehouseId"), zoneId: str(fd, "zoneId"), name: str(fd, "name"), code: str(fd, "code"), aisle: str(fd, "aisle"), rack: str(fd, "rack"), shelf: str(fd, "shelf"), bin: str(fd, "bin"), barcode: str(fd, "barcode") }, actor);
    revalidate();
    return { message: "Storage location saved." };
  });
}

export async function createBarcodeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("inventory.create", "products.manage");
    await ensureVariantBarcode(z.string().uuid().parse(str(fd, "variantId")), actor, str(fd, "symbology") === "EAN13" ? "EAN13" : str(fd, "symbology") === "QR" ? "QR" : "CODE128");
    revalidate();
    return { message: "Barcode generated." };
  });
}

export async function scanWarehouseCodeAction(_p: ActionState, fd: FormData): Promise<ActionState<{ result: unknown }>> {
  return runAction(async () => {
    const actor = await requireAnyPermission("inventory.view", "warehouses.view");
    const result = await scanCode(str(fd, "code"), str(fd, "warehouseId") || null, actor);
    return { message: result.type === "LOCATION" ? `Location ${result.location.code}` : `Product ${result.product.sku}`, data: { result } };
  });
}

export async function createPickListAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("inventory.create", "orders.edit");
    await createPickList({ orderId: z.string().uuid().parse(str(fd, "orderId")), warehouseId: z.string().uuid().parse(str(fd, "warehouseId")), assignedTo: str(fd, "assignedTo") || null }, actor);
    revalidate();
    return { message: "Pick list created from order items." };
  });
}

export async function packPickListAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("inventory.edit", "orders.edit");
    await packPickList(str(fd, "pickListId"), actor);
    revalidate();
    return { message: "Pick list packed." };
  });
}

export async function dispatchPickListAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("inventory.edit", "orders.edit");
    await dispatchPickList(str(fd, "pickListId"), actor, { carrier: str(fd, "carrier"), trackingNumber: str(fd, "trackingNumber") });
    revalidate();
    return { message: "Stock dispatched and handover recorded." };
  });
}

export async function createCycleCountAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("inventory.create", "warehouses.manage");
    const scheduled = str(fd, "scheduledAt");
    await createCycleCount({ warehouseId: str(fd, "warehouseId"), type: (str(fd, "type") || "SCHEDULED") as "SCHEDULED" | "RANDOM" | "LOCATION" | "BARCODE", locationId: str(fd, "locationId") || undefined, variantIds: str(fd, "variantIds") ? str(fd, "variantIds").split(",").map((x) => x.trim()).filter(Boolean) : undefined, scheduledAt: scheduled ? new Date(scheduled).toISOString() : undefined, note: str(fd, "note") || undefined }, actor);
    revalidate();
    return { message: "Cycle count started." };
  });
}

export async function countLineAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("inventory.edit", "warehouses.manage");
    await recordCycleCountLine({ cycleCountId: str(fd, "cycleCountId"), lineId: str(fd, "lineId"), countedQuantity: int(fd, "countedQuantity"), reason: str(fd, "reason") }, actor);
    revalidate();
    return { message: "Count line saved." };
  });
}

export async function submitCycleCountAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("inventory.edit", "warehouses.manage");
    await submitCycleCount(str(fd, "cycleCountId"), actor);
    revalidate();
    return { message: "Cycle count submitted for approval." };
  });
}

export async function approveCycleCountAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("inventory.approve", "warehouses.approve", "inventory.manage");
    await approveCycleCount(str(fd, "cycleCountId"), actor, str(fd, "decision") !== "reject", str(fd, "note"));
    revalidate();
    return { message: "Cycle count decision recorded." };
  });
}

export async function saveReorderRuleAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("inventory.manage", "procurement.manage");
    await upsertReorderRule({ variantId: str(fd, "variantId"), warehouseId: str(fd, "warehouseId"), reorderPoint: int(fd, "reorderPoint", 5), safetyStock: int(fd, "safetyStock", 0), reorderQuantity: int(fd, "reorderQuantity", 20), leadTimeDays: int(fd, "leadTimeDays") || null, maxStock: int(fd, "maxStock") || null }, actor);
    revalidate();
    return { message: "Reorder rule saved." };
  });
}

export async function notifyRestockAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("inventory.manage", "inventory.edit", "procurement.manage");
    const result = await notifyAvailabilityAlerts(str(fd, "variantId"), actor);
    revalidate();
    return { message: `${result.notified} availability alert(s) processed.` };
  });
}

export async function pickItemAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("inventory.edit", "orders.edit");
    await pickItem({
      pickListId: str(fd, "pickListId"),
      itemId: str(fd, "itemId"),
      barcode: str(fd, "barcode"),
      locationId: str(fd, "locationId") || undefined,
      quantity: int(fd, "quantity", 1),
    }, actor);
    revalidate();
    return { message: "Item scanned into the pick list." };
  });
}

export async function assignPickListAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("inventory.edit", "orders.edit");
    await assignPickList(str(fd, "pickListId"), str(fd, "assignedTo") || null, actor);
    revalidate();
    return { message: "Pick list assignment updated." };
  });
}

export async function startCycleCountAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("inventory.edit", "warehouses.manage");
    await startCycleCount(str(fd, "cycleCountId"), actor);
    revalidate();
    return { message: "Scheduled count started." };
  });
}
