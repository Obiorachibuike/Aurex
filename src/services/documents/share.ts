import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { documents, documentVersions } from "@/db/schema";
import { AppError } from "@/lib/errors";
import { createPdf } from "./pdf";
import type { DocumentSnapshot } from "./index";

/** System-side download used only after an expiring share token has been verified. */
export async function downloadDocumentAsSystem(id: string) {
  const [doc] = await db.select().from(documents).where(eq(documents.id, id)).limit(1);
  if (!doc) throw new AppError("Document not found.", "DOCUMENT_NOT_FOUND", 404);
  const [version] = await db.select().from(documentVersions).where(and(eq(documentVersions.documentId, id), eq(documentVersions.version, doc.currentVersion))).limit(1);
  if (!version) throw new AppError("Document version not found.", "DOCUMENT_VERSION_NOT_FOUND", 404);
  if (version.content) return { fileName: version.fileName, mimeType: version.mimeType, bytes: Buffer.from(version.content), documentId: id };
  const snapshot = version.snapshot as unknown as DocumentSnapshot;
  const money = (amount: number) => `${snapshot.currency} ${(amount / 100).toFixed(2)}`;
  const lines = [
    { text: "AVALON", size: 20, bold: true },
    { text: `${snapshot.title} ${doc.number}`, size: 14, bold: true },
    { text: `Issued: ${doc.issuedAt?.toISOString() ?? doc.createdAt.toISOString()}` },
    ...snapshot.lines.map((line) => ({ text: `${line.description} — ${money(line.amount ?? 0)}` })),
    ...(snapshot.total != null ? [{ text: `Total: ${money(snapshot.total)}`, size: 13, bold: true }] : []),
  ];
  return { fileName: `${doc.number}.pdf`, mimeType: "application/pdf", bytes: createPdf(lines, { title: doc.title }), documentId: id };
}
