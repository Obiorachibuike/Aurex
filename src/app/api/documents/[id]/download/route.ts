import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/session";
import { jsonError } from "@/lib/http";
import { downloadDocument, downloadSharedDocument, verifyDocumentShareToken } from "@/services/documents";

export const dynamic = "force-dynamic";

/** Secure download: authenticated export permission or a signed expiring share token. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const share = new URL(req.url).searchParams.get("share");
    const user = await getCurrentUser();
    if (user) {
      const file = await downloadDocument(id, user);
      return new NextResponse(new Uint8Array(file.bytes), { headers: { "Content-Type": file.mimeType, "Content-Disposition": `attachment; filename="${file.fileName.replace(/["\r\n]/g, "")}"`, "Cache-Control": "private, no-store", "X-Document-Id": file.documentId } });
    }
    if (!verifyDocumentShareToken(id, share)) {
      return NextResponse.json({ success: false, error: { code: "DOCUMENT_SHARE_INVALID", message: "This secure document link is invalid or has expired." } }, { status: 403 });
    }
    const file = await downloadSharedDocument(id);
    return new NextResponse(new Uint8Array(file.bytes), {
      headers: {
        "Content-Type": file.mimeType,
        "Content-Disposition": `attachment; filename="${file.fileName.replace(/["\r\n]/g, "")}"`,
        "Cache-Control": "private, no-store",
        "X-Document-Id": file.documentId,
      },
    });
  } catch (e) {
    return jsonError(e, "api.documents.shared-download", { req });
  }
}
