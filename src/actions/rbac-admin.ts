"use server";

import { revalidatePath } from "next/cache";
import { runAction, str, int, bool, type ActionState } from "@/lib/action";
import { requirePermission } from "@/lib/auth/session";
import { assignRoleToUser, assignWarehouseToUser, createCustomRole, listPermissionCatalogue, revokeWarehouseFromUser, updateCustomRole } from "@/services/rbac";

const revalidate = () => { revalidatePath("/admin/roles"); revalidatePath("/admin/staff"); };

export async function saveCustomRoleAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("staff.manage");
    const perms = fd.getAll("permissions").map(String).filter(Boolean);
    const payload = {
      name: str(fd, "name"),
      description: str(fd, "description") || undefined,
      key: str(fd, "key") || undefined,
      permissions: perms,
      maxRefundAmount: int(fd, "maxRefundAmount") || null,
      maxDiscountBps: int(fd, "maxDiscountBps") || null,
      maxPriceOverrideBps: int(fd, "maxPriceOverrideBps") || null,
      requireConfirmationFor: fd.getAll("requireConfirmationFor").map(String),
    };
    const id = str(fd, "roleId");
    if (id) await updateCustomRole(id, payload, actor, str(fd, "reason"));
    else await createCustomRole(payload, actor);
    revalidate();
    return { message: id ? "Custom role updated with an audit entry." : "Custom role created." };
  });
}

export async function updateStaffRoleAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("staff.manage");
    const result = await assignRoleToUser(str(fd, "userId"), str(fd, "roleId"), actor);
    revalidate();
    return { message: `Assigned ${result.roleName}. Existing sessions were signed out.` };
  });
}

export async function assignWarehouseScopeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("staff.manage");
    if (bool(fd, "revoke")) await revokeWarehouseFromUser(str(fd, "userId"), str(fd, "warehouseId"), actor);
    else await assignWarehouseToUser(str(fd, "userId"), str(fd, "warehouseId"), str(fd, "scope") === "MANAGER" ? "MANAGER" : "LOCAL", actor);
    revalidate();
    return { message: "Warehouse scope updated." };
  });
}

export async function permissionCatalogue() {
  await requirePermission("staff.manage");
  return listPermissionCatalogue();
}
