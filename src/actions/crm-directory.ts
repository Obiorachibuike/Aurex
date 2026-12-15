"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { bool, optStr, runAction, str, type ActionState } from "@/lib/action";
import { requireAnyPermission, requirePermission } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import {
  createCustomerContact,
  detectIdentityCandidates,
  importCustomerContacts,
  linkVerifiedGuestOrders,
  reviewIdentityLink,
  syncCustomerDirectory,
} from "@/services/crm-directory";

const revalidate = (id?: string) => {
  revalidatePath("/admin/crm/contacts");
  revalidatePath("/admin/crm/imports");
  if (id) revalidatePath(`/admin/crm/contacts/${id}`);
};

export async function createContactAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("customers.manage", "customers.create");
    const tags = str(fd, "tags").split(",").map((tag) => tag.trim()).filter(Boolean);
    const row = await createCustomerContact({
      name: str(fd, "name"),
      email: optStr(fd, "email"),
      phone: optStr(fd, "phone"),
      whatsappPhone: optStr(fd, "whatsappPhone"),
      tags,
      notes: optStr(fd, "notes"),
      marketingOptIn: bool(fd, "marketingOptIn"),
      whatsappOptIn: bool(fd, "whatsappOptIn"),
    }, actor);
    revalidate(row.id);
    return { message: "Customer contact created." };
  }, { scope: "crm.contact.create", audience: "admin" });
}

export async function syncDirectoryAction(): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("customers.manage");
    const result = await syncCustomerDirectory(actor);
    revalidate();
    return { message: `Directory synchronised: ${result.contacts} contact(s), ${result.guestOrders} guest email group(s), ${result.conversations} WhatsApp conversation(s).`, data: result };
  }, { scope: "crm.directory.sync", audience: "admin" });
}

export async function detectIdentitiesAction(): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("customers.manage");
    const result = await detectIdentityCandidates(actor);
    revalidate();
    return { message: `${result.candidates} new identity candidate(s) queued for human review.` };
  }, { scope: "crm.identity.detect", audience: "admin" });
}

export async function reviewIdentityAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("customers.manage");
    await reviewIdentityLink(z.string().uuid().parse(str(fd, "identityId")), str(fd, "decision") === "approve", str(fd, "note"), actor);
    revalidate();
    return { message: "Identity review saved." };
  }, { scope: "crm.identity.review", audience: "admin" });
}

export async function importContactsAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("customers.manage", "customers.create");
    const file = fd.get("file");
    if (!(file instanceof File) || file.size === 0) throw new AppError("Choose a CSV file with name and email or phone columns.", "IMPORT_FILE_REQUIRED", 400);
    if (file.size > 5 * 1024 * 1024) throw new AppError("Customer imports are limited to 5 MB.", "IMPORT_FILE_TOO_LARGE", 400);
    if (!/\.csv$/i.test(file.name) && file.type !== "text/csv") throw new AppError("Upload a .csv file.", "IMPORT_FILE_TYPE", 400);
    const text = await file.text();
    const result = await importCustomerContacts(file.name, text, actor);
    revalidate();
    return { message: `Import complete: ${result.created} created, ${result.skipped} skipped, ${result.errors} error(s).`, data: result };
  }, { scope: "crm.contacts.import", audience: "admin" });
}

export async function linkVerifiedOrdersAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("customers.manage");
    const userId = z.string().uuid().parse(str(fd, "userId"));
    const result = await linkVerifiedGuestOrders(userId, actor.id);
    revalidate();
    return { message: result.linked ? `${result.linked} verified guest order(s) linked.` : "No new guest orders matched this verified account email." };
  }, { scope: "crm.identity.linkOrders", audience: "admin" });
}
