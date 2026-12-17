"use client";
import { useState } from "react";
/* eslint-disable @next/next/no-img-element -- Cloudinary logo URLs are runtime managed, not build-time image domains. */

export function BrandingLogoField({ initialUrl }: { initialUrl: string }) {
  const [url, setUrl] = useState(initialUrl);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function upload(file?: File) {
    if (!file) return;
    setBusy(true); setMessage("");
    try {
      const form = new FormData(); form.set("file", file);
      const response = await fetch("/api/admin/upload?purpose=branding", { method: "POST", body: form });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error?.message || "Logo upload failed. Check the image and try again.");
      setUrl(data.url); setMessage("Uploaded. Review the preview, then publish with Save store information.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Logo upload failed."); }
    finally { setBusy(false); }
  }
  return <div className="sm:col-span-2 grid gap-2">
    <span className="label">Global AVALON logo · Super Administrator only</span>
    {url ? <div className="flex min-h-20 items-center gap-4 rounded-lg border border-line bg-card p-3"><img src={url} alt="Current AVALON logo preview" className="max-h-16 max-w-52 object-contain" referrerPolicy="no-referrer"/><button type="button" className="btn btn-ghost btn-sm" onClick={() => { setUrl(""); setMessage("Logo removal staged. Publish by saving store information."); }}>Remove</button></div> : <p className="text-sm text-muted">No uploaded logo; the built-in AVALON mark remains active.</p>}
    <input type="hidden" name="logoUrl" value={url}/>
    <label className="btn btn-outline w-fit cursor-pointer">{busy ? "Uploading…" : url ? "Replace logo" : "Upload logo"}<input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" disabled={busy} onChange={(e) => { void upload(e.currentTarget.files?.[0]); e.currentTarget.value = ""; }}/></label>
    <p className="text-xs text-faint">PNG, JPEG or WebP, max 5 MB. Uploaded assets are stored in the configured Cloudinary account. SVG/ICO are not accepted by the secure image pipeline.</p>
    {message ? <p className="text-sm text-muted" role="status">{message}</p> : null}
  </div>;
}
