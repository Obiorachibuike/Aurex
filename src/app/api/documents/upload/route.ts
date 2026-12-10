import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth/session";
import { isSameOrigin, jsonError } from "@/lib/http";
import { AppError } from "@/lib/errors";
import { uploadDocument } from "@/services/documents";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    if (!isSameOrigin(req)) throw new AppError("Cross-site document uploads are not allowed.", "CSRF_REJECTED", 403);
    const user = await requirePermission("documents.create");
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) throw new AppError("Choose a document to upload.", "DOCUMENT_FILE_REQUIRED", 400);
    const raw = {
      title: String(form.get("title") ?? file.name),
      type: String(form.get("type") ?? "UPLOAD"),
      category: String(form.get("category") ?? "") || undefined,
      entityType: String(form.get("entityType") ?? "") || undefined,
      entityId: String(form.get("entityId") ?? "") || undefined,
      customerId: String(form.get("customerId") ?? "") || undefined,
      supplierId: String(form.get("supplierId") ?? "") || undefined,
      branchId: String(form.get("branchId") ?? "") || undefined,
      notes: String(form.get("notes") ?? "") || undefined,
    };
    const doc = await uploadDocument(raw, { name: file.name, type: file.type, bytes: Buffer.from(await file.arrayBuffer()) }, user);
    return NextResponse.json({ success: true, document: { id: doc.id, number: doc.number, title: doc.title } });
  } catch (e) {
    return jsonError(e, "api.documents.upload", { req, audience: "admin" });
  }
}
