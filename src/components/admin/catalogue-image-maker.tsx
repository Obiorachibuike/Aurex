"use client";

import { Download, Loader2, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { MAX_SPECS, MAX_TITLE_LENGTH, suggestSpecs } from "@/lib/catalogue-image/spec-line";

const MAX_UPLOAD = 4 * 1024 * 1024;
const MAX_SIDE = 2400;

async function errorMessage(res: Response, fallback: string) {
  const data = (await res.json().catch(() => null)) as { error?: string | { message?: string } } | null;
  return (typeof data?.error === "string" ? data.error : data?.error?.message) ?? fallback;
}

/** Phone photos are often larger than the server accepts; scale those down before sending. */
async function fitForUpload(file: File): Promise<Blob> {
  if (file.size <= MAX_UPLOAD) return file;
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext("2d")!;
  // JPEG has no transparency: without this, a cut-out PNG would gain a black background.
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("The photo could not be read."))), "image/jpeg", 0.92));
}

/** Creates an AVALON catalogue image from a product photo; staff check the result before it is added. */
export function CatalogueImageMaker({ productName, facts, uploadsEnabled, full, onCreated }: {
  productName: string;
  facts: { key: string; value: string }[];
  uploadsEnabled: boolean;
  full: boolean;
  onCreated: (image: { url: string; publicId?: string }) => void;
}) {
  const [photo, setPhoto] = useState<File | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  // Until staff edit them, the heading and bar follow what is entered in the form.
  const [title, setTitle] = useState<string | null>(null);
  const [specs, setSpecs] = useState<string | null>(null);
  const [result, setResult] = useState<{ blob: Blob; url: string } | null>(null);
  const [busy, setBusy] = useState<"create" | "add" | null>(null);
  const heading = title ?? productName;
  const bar = specs ?? suggestSpecs(facts).join(" • ");

  useEffect(() => () => { if (photoUrl) URL.revokeObjectURL(photoUrl); }, [photoUrl]);
  useEffect(() => () => { if (result) URL.revokeObjectURL(result.url); }, [result]);

  async function create() {
    if (!photo) return;
    setBusy("create");
    try {
      const form = new FormData();
      form.set("file", await fitForUpload(photo), "photo");
      form.set("title", heading);
      form.set("specs", bar);
      const res = await fetch("/api/admin/catalogue-image", { method: "POST", body: form });
      if (!res.ok) throw new Error(await errorMessage(res, "The image could not be created."));
      const blob = await res.blob();
      setResult({ blob, url: URL.createObjectURL(blob) });
    } catch (e) {
      setResult(null);
      toast.error(e instanceof Error ? e.message : "The image could not be created.");
    } finally {
      setBusy(null);
    }
  }

  async function add() {
    if (!result) return;
    setBusy("add");
    try {
      const form = new FormData();
      form.set("file", new File([result.blob], "catalogue.webp", { type: "image/webp" }));
      const res = await fetch("/api/admin/upload", { method: "POST", body: form });
      if (!res.ok) throw new Error(await errorMessage(res, "Upload failed"));
      const data = (await res.json()) as { url: string; publicId?: string };
      onCreated({ url: data.url, publicId: data.publicId });
      setResult(null);
      setPhoto(null);
      setPhotoUrl(null);
      toast.success("Image added. Save the product to publish it.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mt-4 rounded-lg border border-line p-4" data-testid="catalogue-image-maker">
      <h3 className="text-sm font-semibold">Create a catalogue image</h3>
      <p className="mt-1 text-xs text-muted">Photograph the complete part on plain white paper with clear space on every side. The part itself is never redrawn.</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label htmlFor="ci-photo" className="label">Product photo</label>
          <input
            id="ci-photo" type="file" accept="image/jpeg,image/png,image/webp" className="input"
            key={photo ? "chosen" : "empty"}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              setPhoto(file);
              setPhotoUrl(URL.createObjectURL(file));
              setResult(null);
            }}
          />
          {photo ? <p className="hint">{photo.name}</p> : null}
        </div>
        <div>
          <label htmlFor="ci-title" className="label">Heading</label>
          <input id="ci-title" maxLength={MAX_TITLE_LENGTH} value={heading} onChange={(e) => { setTitle(e.target.value); setResult(null); }} className="input" />
        </div>
        <div>
          <label htmlFor="ci-specs" className="label">Specification bar</label>
          <input id="ci-specs" value={bar} onChange={(e) => { setSpecs(e.target.value); setResult(null); }} placeholder="e.g. A037F • With frame • Black" className="input" />
          <p className="hint">Up to {MAX_SPECS} confirmed details, separated by • or |. Leave out anything you cannot verify.</p>
        </div>
      </div>
      <button type="button" onClick={create} disabled={!photo || !heading.trim() || busy !== null} className="btn btn-outline mt-3">
        {busy === "create" ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Sparkles className="size-4" aria-hidden />} Create image
      </button>
      {result && photoUrl ? (
        <div className="mt-4" data-testid="catalogue-image-result">
          <div className="grid max-w-3xl gap-3 sm:grid-cols-2">
            {[{ src: photoUrl, label: "Your photo" }, { src: result.url, label: "Catalogue image" }].map((x) => (
              <figure key={x.label}>
                {/* eslint-disable-next-line @next/next/no-img-element -- local preview */}
                <img src={x.src} alt={x.label} className="aspect-square w-full rounded border border-line bg-white object-contain" />
                <figcaption className="mt-1 text-xs text-muted">{x.label}</figcaption>
              </figure>
            ))}
          </div>
          <p className="mt-3 text-sm">Check that every connector, label and edge matches your photo. If part of a light or silver item is missing, retake it on light grey paper.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {uploadsEnabled ? (
              <button type="button" onClick={add} disabled={busy !== null || full} className="btn btn-gold">
                {busy === "add" ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null} Add to product
              </button>
            ) : null}
            <a href={result.url} download="catalogue.webp" className="btn btn-outline"><Download className="size-4" aria-hidden /> Download</a>
          </div>
          {full ? <p className="hint">This product already has 12 images. Remove one first.</p> : null}
        </div>
      ) : null}
    </div>
  );
}
