import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/session";
import { jsonError } from "@/lib/http";
import { downloadDocument, getDocument, renderDocumentHtml } from "@/services/documents";
import { db } from "@/db";
import { documentVersions } from "@/db/schema";
import { and, eq } from "drizzle-orm";

export const dynamic = "force-dynamic";

/** Authenticated document output. PDF is rendered from the exact issued snapshot. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getCurrentUser();
    const { id } = await params;
    const url = new URL(req.url);
    const format = url.searchParams.get("format") ?? "pdf";
    const forceDownload = url.searchParams.get("download") === "1";
    if (format === "html") {
      const doc = await getDocument(id, user);
      const [version] = await db.select().from(documentVersions).where(and(eq(documentVersions.documentId, id), eq(documentVersions.version, doc.document.currentVersion))).limit(1);
      if (!version) return NextResponse.json({ success: false, error: { message: "Document version not found." } }, { status: 404 });
      return new NextResponse(renderDocumentHtml(version.snapshot as never, doc.document.number), {
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" },
      });
    }
    const file = await downloadDocument(id, user);
    return new NextResponse(new Uint8Array(file.bytes), {
      headers: {
        "Content-Type": file.mimeType,
        "Content-Disposition": `${forceDownload ? "attachment" : "inline"}; filename="${file.fileName.replace(/["\r\n]/g, "")}"`,
        "Cache-Control": "private, no-store",
        "X-Document-Id": file.documentId,
      },
    });
  } catch (e) {
    return jsonError(e, "api.documents.download", { req, audience: "admin" });
  }
}
