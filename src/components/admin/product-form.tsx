"use client";

import { ImagePlus, Loader2, Plus, Sparkles, Trash2 } from "lucide-react";
import { useActionState, useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { createBrandQuickAction, generateProductDescriptionAction, saveProductAction } from "@/actions/admin";
import { cn } from "@/lib/utils";
import { CatalogueImageMaker } from "./catalogue-image-maker";

type Opt = { id: string; name: string };
type BrandOpt = Opt & { categoryIds?: string[] };
type SubBrandOpt = Opt & { brandId: string };
type Device = { id: string; name: string; brand: string };
export type VariantForm = {
  id?: string; sku: string; barcode: string; name: string; retailPrice: string; compareAtPrice: string; wholesalePrice: string; costPrice: string;
  minWholesaleQty: string; stock: string; lowStockThreshold: string; attributes: { key: string; value: string }[];
};
export type ProductFormValue = {
  name: string; description: string; categoryId: string; brandId: string; subBrandId: string; qualityGrade: string; warrantyMonths: string; warrantyInfo: string;
  status: "DRAFT" | "ACTIVE" | "ARCHIVED"; isFeatured: boolean; isUniversal: boolean;
  specs: { key: string; value: string }[]; images: { url: string; alt: string; publicId?: string | null }[]; deviceIds: string[]; variants: VariantForm[];
};

export const EMPTY_VARIANT: VariantForm = { sku: "", barcode: "", name: "Standard", retailPrice: "", compareAtPrice: "", wholesalePrice: "", costPrice: "", minWholesaleQty: "1", stock: "0", lowStockThreshold: "", attributes: [] };
export const EMPTY_PRODUCT: ProductFormValue = { name: "", description: "", categoryId: "", brandId: "", subBrandId: "", qualityGrade: "", warrantyMonths: "0", warrantyInfo: "", status: "DRAFT", isFeatured: false, isUniversal: false, specs: [], images: [], deviceIds: [], variants: [EMPTY_VARIANT] };

export function ProductForm({ productId, initial, categories, brands, subBrands = [], devices, uploadsEnabled }: { productId?: string; initial: ProductFormValue; categories: Opt[]; brands: BrandOpt[]; subBrands?: SubBrandOpt[]; devices: Device[]; uploadsEnabled: boolean }) {
  const [v, setV] = useState(initial);
  const [state, formAction, pending] = useActionState(saveProductAction, null);
  const [uploading, startUpload] = useTransition();
  const [deviceFilter, setDeviceFilter] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [brandOptions, setBrandOptions] = useState<BrandOpt[]>(brands);
  const [newBrandName, setNewBrandName] = useState("");
  const [creatingBrand, setCreatingBrand] = useState(false);
  const [showNewBrand, setShowNewBrand] = useState(false);
  const [writingDescription, setWritingDescription] = useState(false);
  const [descriptionUndo, setDescriptionUndo] = useState<string | null>(null);
  const set = <K extends keyof ProductFormValue>(k: K, val: ProductFormValue[K]) => setV((p) => ({ ...p, [k]: val }));
  const setVariant = (i: number, patch: Partial<VariantForm>) => setV((p) => ({ ...p, variants: p.variants.map((x, j) => (j === i ? { ...x, ...patch } : x)) }));

  const payload = useMemo(
    () =>
      JSON.stringify({
        name: v.name, description: v.description, categoryId: v.categoryId, brandId: v.brandId || null, subBrandId: v.subBrandId || null, qualityGrade: v.qualityGrade || null,
        warrantyMonths: Number(v.warrantyMonths) || 0, warrantyInfo: v.warrantyInfo || null, status: v.status, isFeatured: v.isFeatured, isUniversal: v.isUniversal,
        specs: Object.fromEntries(v.specs.filter((s) => s.key.trim()).map((s) => [s.key.trim(), s.value])),
        images: v.images.map((i) => ({ url: i.url, alt: i.alt || null, publicId: i.publicId ?? null })),
        deviceIds: v.isUniversal ? [] : v.deviceIds,
        variants: v.variants.map((x) => ({ ...x, attributes: Object.fromEntries(x.attributes.filter((a) => a.key.trim()).map((a) => [a.key.trim(), a.value.trim()])) })),
      }),
    [v],
  );

  const shownDevices = useMemo(() => {
    const f = deviceFilter.trim().toLowerCase();
    return f ? devices.filter((d) => `${d.brand} ${d.name}`.toLowerCase().includes(f)) : devices;
  }, [devices, deviceFilter]);

  /** Brands valid for the selected category: assigned brands when the category has assignments, otherwise all brands. */
  const { shownBrands, brandsRestricted } = useMemo(() => {
    if (!v.categoryId) return { shownBrands: brandOptions, brandsRestricted: false };
    const assigned = brandOptions.filter((b) => b.categoryIds?.includes(v.categoryId));
    return assigned.length > 0 ? { shownBrands: assigned, brandsRestricted: true } : { shownBrands: brandOptions, brandsRestricted: false };
  }, [brandOptions, v.categoryId]);

  const brandHiddenByFilter = v.brandId && !shownBrands.some((b) => b.id === v.brandId);

  // Dependent Category → Brand → Sub-brand: sub-brands only exist under the chosen brand.
  const shownSubBrands = useMemo(() => (v.brandId ? subBrands.filter((sb) => sb.brandId === v.brandId) : []), [subBrands, v.brandId]);
  const subBrandHidden = v.subBrandId && !shownSubBrands.some((sb) => sb.id === v.subBrandId);

  const changeCategory = (categoryId: string) => {
    set("categoryId", categoryId);
    // Keep the brand only if it is valid for the new category.
    const assigned = brandOptions.filter((b) => b.categoryIds?.includes(categoryId));
    if (assigned.length > 0 && v.brandId && !assigned.some((b) => b.id === v.brandId)) set("brandId", "");
  };

  async function writeDescriptionWithAi() {
    if (!v.name.trim() || writingDescription) return;
    setWritingDescription(true);
    const res = await generateProductDescriptionAction({
      name: v.name,
      brand: brandOptions.find((b) => b.id === v.brandId)?.name ?? null,
      subBrand: subBrands.find((s) => s.id === v.subBrandId)?.name ?? null,
      category: categories.find((c) => c.id === v.categoryId)?.name ?? null,
      qualityGrade: v.qualityGrade || null,
      warrantyMonths: Number(v.warrantyMonths) || 0,
      warrantyInfo: v.warrantyInfo || null,
      universal: v.isUniversal,
      compatibleDevices: v.isUniversal ? [] : devices.filter((d) => v.deviceIds.includes(d.id)).map((d) => `${d.brand} ${d.name}`.trim()),
      variantNames: v.variants.map((x) => x.name).filter(Boolean),
      specs: v.specs.filter((s) => s.key.trim() && s.value.trim()),
      currentDescription: v.description || null,
    });
    setWritingDescription(false);
    if (!res.ok || !res.description) {
      toast.error(res.error ?? "Could not write the description.");
      return;
    }
    setDescriptionUndo(v.description);
    set("description", res.description);
    toast.success(
      res.source === "ai"
        ? `Description written by AI${res.model ? ` (${res.model})` : ""} — review it, then save.`
        : "Description drafted from the product details (no AI provider configured) — review it, then save.",
    );
  }

  async function createBrand() {
    const name = newBrandName.trim();
    if (!name) return;
    setCreatingBrand(true);
    const res = await createBrandQuickAction(name, v.categoryId || undefined);
    setCreatingBrand(false);
    if (!res.ok || !res.id) {
      toast.error(res.error ?? "Could not create the brand.");
      return;
    }
    setBrandOptions((prev) => [...prev, { id: res.id!, name: res.name!, categoryIds: v.categoryId ? [v.categoryId] : [] }]);
    set("brandId", res.id);
    setNewBrandName("");
    setShowNewBrand(false);
    toast.success(`Brand "${res.name}" created${v.categoryId ? " and assigned to this category" : ""}.`);
  }

  function upload(files: FileList | null) {
    if (!files?.length) return;
    startUpload(async () => {
      for (const file of Array.from(files).slice(0, 12 - v.images.length)) {
        const fd = new FormData();
        fd.set("file", file);
        try {
          const res = await fetch("/api/admin/upload", { method: "POST", body: fd });
          const data = (await res.json()) as { url?: string; publicId?: string; error?: string | { message?: string; referenceId?: string } };
          if (!res.ok || !data.url) {
            const msg = typeof data.error === "string" ? data.error : data.error?.message ?? "Upload failed";
            throw new Error(msg);
          }
          setV((p) => ({ ...p, images: [...p.images, { url: data.url!, alt: p.name, publicId: data.publicId }] }));
        } catch (e) {
          toast.error(e instanceof Error ? e.message : "Upload failed");
        }
      }
    });
  }
  const addUrl = () => {
    const u = imageUrl.trim();
    if (!u) return;
    if (!/^(https:\/\/|\/)/.test(u)) return void toast.error("Use an https:// image address.");
    set("images", [...v.images, { url: u, alt: v.name }]);
    setImageUrl("");
  };
  const fe = state && !state.ok ? state.fieldErrors : undefined;

  return (
    <form action={formAction} className="space-y-6" data-testid="product-form">
      {productId ? <input type="hidden" name="id" value={productId} /> : null}
      <input type="hidden" name="payload" value={payload} />
      {state && !state.ok ? (
        <div role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger">
          <p>{state.error}</p>
          {fe ? <ul className="mt-1.5 list-disc pl-5">{Object.entries(fe).map(([k, m]) => (<li key={k}>{m}</li>))}</ul> : null}
        </div>
      ) : null}
      {state?.ok ? <p role="status" className="rounded-lg border border-success/40 bg-success/10 px-4 py-3 text-sm text-success">{state.message}</p> : null}

      <fieldset className="panel space-y-4 p-5">
        <legend className="sr-only">A. Basic information</legend>
        <h2 className="font-semibold">A. Basic information</h2>
        <div><label htmlFor="p-name" className="label">Product name</label><input id="p-name" required maxLength={160} value={v.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Samsung Galaxy A15 4G Display Assembly" className="input" /></div>
        <div>
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="p-desc" className="label">Description</label>
            <button
              type="button"
              disabled={writingDescription || !v.name.trim()}
              onClick={() => void writeDescriptionWithAi()}
              className="btn btn-outline btn-sm"
              data-testid="ai-description-btn"
            >
              {writingDescription ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Sparkles className="size-3.5" aria-hidden />}
              {writingDescription ? "Writing…" : "Write with AI"}
            </button>
          </div>
          <textarea id="p-desc" rows={5} maxLength={8000} value={v.description} onChange={(e) => set("description", e.target.value)} className="input" />
          <p className="mt-1 text-xs text-muted">
            AI drafts from the product name, brand, category, specs and compatible models above — review before saving.
            {descriptionUndo !== null ? (
              <>
                {" "}
                <button
                  type="button"
                  onClick={() => {
                    set("description", descriptionUndo);
                    setDescriptionUndo(null);
                  }}
                  className="underline underline-offset-2"
                >
                  Undo AI draft
                </button>
              </>
            ) : null}
          </p>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <div><label htmlFor="p-grade" className="label">Quality grade</label><input id="p-grade" list="grades" value={v.qualityGrade} onChange={(e) => set("qualityGrade", e.target.value)} placeholder="e.g. Service Pack" className="input" /><datalist id="grades">{["Original", "Service Pack", "OEM", "High Copy", "Refurbished"].map((g) => (<option key={g} value={g} />))}</datalist></div>
          <div><label htmlFor="p-wm" className="label">Warranty (months)</label><input id="p-wm" type="number" min={0} max={120} value={v.warrantyMonths} onChange={(e) => set("warrantyMonths", e.target.value)} className="input" /></div>
          <div className="sm:col-span-2"><label htmlFor="p-wi" className="label">Warranty details (optional)</label><input id="p-wi" maxLength={1000} value={v.warrantyInfo} onChange={(e) => set("warrantyInfo", e.target.value)} className="input" /></div>
        </div>
      </fieldset>

      <fieldset className="panel space-y-4 p-5">
        <legend className="sr-only">B. Classification</legend>
        <h2 className="font-semibold">B. Classification</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="p-cat" className="label">Category</label>
            <select id="p-cat" required value={v.categoryId} onChange={(e) => changeCategory(e.target.value)} className="input">
              <option value="">Select…</option>
              {categories.map((c) => (<option key={c.id} value={c.id}>{c.name}</option>))}
            </select>
            {!categories.length ? <p className="hint">No categories yet — add one under Categories & brands first.</p> : null}
          </div>
          <div>
            <label htmlFor="p-brand" className="label">Brand{v.categoryId ? (brandsRestricted ? " (assigned to this category)" : "") : ""}</label>
            <select id="p-brand" value={v.brandId} onChange={(e) => { set("brandId", e.target.value); if (v.subBrandId) set("subBrandId", ""); }} className="input">
              <option value="">None / generic</option>
              {brandHiddenByFilter ? <option value={v.brandId}>Current brand (not assigned to this category)</option> : null}
              {shownBrands.map((b) => (<option key={b.id} value={b.id}>{b.name}</option>))}
            </select>
            {v.categoryId && !shownBrands.length ? (
              <p className="hint">No brands are assigned to this category yet. Create one below, or assign brands under Categories & brands.</p>
            ) : null}
            <button type="button" onClick={() => setShowNewBrand((s) => !s)} className="link mt-1.5 text-xs">+ Create a new brand</button>
            {showNewBrand ? (
              <div className="mt-2 flex gap-2">
                <input aria-label="New brand name" value={newBrandName} onChange={(e) => setNewBrandName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void createBrand(); } }} placeholder="e.g. Anker" className="input" />
                <button type="button" onClick={() => void createBrand()} disabled={creatingBrand || !newBrandName.trim()} className="btn btn-outline btn-sm shrink-0">
                  {creatingBrand ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null} Create
                </button>
              </div>
            ) : null}
          </div>
          <div>
            <label htmlFor="p-subbrand" className="label">Sub-brand{v.brandId ? "" : " (choose a brand first)"}</label>
            <select id="p-subbrand" value={v.subBrandId} disabled={!v.brandId} onChange={(e) => set("subBrandId", e.target.value)} className="input" data-testid="product-subbrand-select">
              <option value="">{v.brandId ? "None" : "—"}</option>
              {subBrandHidden ? <option value={v.subBrandId}>Current sub-brand</option> : null}
              {shownSubBrands.map((sb) => (<option key={sb.id} value={sb.id}>{sb.name}</option>))}
            </select>
            <p className="hint">{v.brandId ? "Optional — sub-brands of the selected brand (e.g. DD, GX)." : "Select a brand to see its sub-brands."}</p>
          </div>
        </div>
      </fieldset>

      <fieldset className="panel p-5">
        <legend className="sr-only">C–F. Variants, pricing, inventory and identification</legend>
        <h2 className="font-semibold">C–F. Variants, pricing, inventory & identification</h2>
        <p className="mt-1 text-sm text-muted">Prices are in naira. Leave wholesale empty if the item has no trade price. SKUs are generated automatically (AUR-…-000001) — only fill one in to override.</p>
        <div className="mt-4 space-y-4">
          {v.variants.map((x, i) => (
            <div key={i} className="rounded-xl border border-line bg-card/40 p-4">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <label className="label" htmlFor={`v-sku-${i}`}>SKU{x.id ? "" : " (auto-generated)"}</label>
                  <input id={`v-sku-${i}`} value={x.sku} onChange={(e) => setVariant(i, { sku: e.target.value.toUpperCase() })} placeholder={x.id ? "AUR-…" : "Leave blank — generated on save"} className="input font-mono" />
                  <p className="hint">{x.id ? "Editing this changes the SKU everywhere. It must stay unique." : "A unique SKU is assigned when you save. It is never reused."}</p>
                </div>
                <div><label className="label" htmlFor={`v-barcode-${i}`}>Barcode (optional)</label><input id={`v-barcode-${i}`} value={x.barcode} onChange={(e) => setVariant(i, { barcode: e.target.value.trim() })} placeholder="EAN / UPC / scanned code" className="input font-mono" /></div>
                <div><label className="label" htmlFor={`v-name-${i}`}>Variant name</label><input id={`v-name-${i}`} value={x.name} onChange={(e) => setVariant(i, { name: e.target.value })} placeholder="Standard, Black, With frame…" className="input" /></div>
                <div><label className="label" htmlFor={`v-rp-${i}`}>Retail price (₦)</label><input id={`v-rp-${i}`} required inputMode="decimal" value={x.retailPrice} onChange={(e) => setVariant(i, { retailPrice: e.target.value })} className="input" /></div>
                <div><label className="label" htmlFor={`v-cp-${i}`}>“Was” price (₦, optional)</label><input id={`v-cp-${i}`} inputMode="decimal" value={x.compareAtPrice} onChange={(e) => setVariant(i, { compareAtPrice: e.target.value })} className="input" /></div>
                <div><label className="label" htmlFor={`v-wp-${i}`}>Wholesale price (₦)</label><input id={`v-wp-${i}`} inputMode="decimal" value={x.wholesalePrice} onChange={(e) => setVariant(i, { wholesalePrice: e.target.value })} className="input" /></div>
                <div><label className="label" htmlFor={`v-cost-${i}`}>Cost price (₦, optional)</label><input id={`v-cost-${i}`} inputMode="decimal" value={x.costPrice} onChange={(e) => setVariant(i, { costPrice: e.target.value })} className="input" /><p className="hint">Used for inventory valuation. Never shown to customers.</p></div>
                <div><label className="label" htmlFor={`v-moq-${i}`}>Min. wholesale qty</label><input id={`v-moq-${i}`} type="number" min={1} value={x.minWholesaleQty} onChange={(e) => setVariant(i, { minWholesaleQty: e.target.value })} className="input" /></div>
                <div>
                  <label className="label" htmlFor={`v-st-${i}`}>{x.id ? "Stock on hand" : "Opening stock"}</label>
                  <input id={`v-st-${i}`} type="number" min={0} value={x.stock} disabled={!!x.id} onChange={(e) => setVariant(i, { stock: e.target.value })} className="input disabled:opacity-60" />
                  {x.id ? <p className="hint">Change stock from Inventory so every movement is logged.</p> : null}
                </div>
                <div><label className="label" htmlFor={`v-lt-${i}`}>Low-stock alert at</label><input id={`v-lt-${i}`} type="number" min={0} value={x.lowStockThreshold} onChange={(e) => setVariant(i, { lowStockThreshold: e.target.value })} className="input" placeholder="Category default" /></div>
              </div>
              <div className="mt-3">
                <p className="label">Variant attributes (optional)</p>
                <div className="space-y-2">
                  {x.attributes.map((a, j) => (
                    <div key={j} className="flex gap-2">
                      <input aria-label="Attribute name" value={a.key} onChange={(e) => setVariant(i, { attributes: x.attributes.map((y, k) => (k === j ? { ...y, key: e.target.value } : y)) })} placeholder="e.g. Colour, Size, Storage" className="input max-w-48" />
                      <input aria-label="Attribute value" value={a.value} onChange={(e) => setVariant(i, { attributes: x.attributes.map((y, k) => (k === j ? { ...y, value: e.target.value } : y)) })} placeholder="e.g. Black, 128GB" className="input" />
                      <button type="button" aria-label="Remove attribute" onClick={() => setVariant(i, { attributes: x.attributes.filter((_, k) => k !== j) })} className="btn btn-ghost btn-icon"><Trash2 className="size-4" aria-hidden /></button>
                    </div>
                  ))}
                </div>
                <button type="button" onClick={() => setVariant(i, { attributes: [...x.attributes, { key: "", value: "" }] })} className="btn btn-outline btn-sm mt-2"><Plus className="size-3.5" aria-hidden /> Add attribute</button>
              </div>
              {v.variants.length > 1 ? <button type="button" onClick={() => set("variants", v.variants.filter((_, j) => j !== i))} className="btn btn-ghost btn-sm mt-3 text-danger"><Trash2 className="size-3.5" aria-hidden /> Remove variant</button> : null}
            </div>
          ))}
        </div>
        <button type="button" onClick={() => set("variants", [...v.variants, { ...EMPTY_VARIANT, name: "" }])} className="btn btn-outline btn-sm mt-4"><Plus className="size-4" aria-hidden /> Add variant</button>
      </fieldset>

      <fieldset className="panel p-5">
        <legend className="sr-only">Images</legend>
        <h2 className="font-semibold">Images</h2>
        <p className="mt-1 text-sm text-muted">Up to 12. The first image is the main one. Every product image uses the AVALON catalogue layout: create it here from a photo of the actual part.</p>
        {v.images.length ? (
          <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
            {v.images.map((img, i) => (
              <li key={img.url + i} className="rounded-lg border border-line bg-card p-2">
                {/* eslint-disable-next-line @next/next/no-img-element -- admin preview of arbitrary https sources */}
                <img src={img.url} alt={img.alt} className="aspect-square w-full rounded bg-white object-contain" />
                <input aria-label="Alt text" value={img.alt} onChange={(e) => set("images", v.images.map((x, j) => (j === i ? { ...x, alt: e.target.value } : x)))} placeholder="Alt text" className="input mt-2 px-2 py-1 text-xs" />
                <div className="mt-1.5 flex justify-between text-xs">
                  {i > 0 ? <button type="button" className="link" onClick={() => set("images", [img, ...v.images.filter((_, j) => j !== i)])}>Make main</button> : <span className="text-gold-bright">Main</span>}
                  <button type="button" className="text-danger" onClick={() => set("images", v.images.filter((_, j) => j !== i))}>Remove</button>
                </div>
              </li>
            ))}
          </ul>
        ) : null}
        <CatalogueImageMaker
          productName={v.name}
          facts={[...v.variants.flatMap((x) => (v.variants.length === 1 ? x.attributes : [])), ...v.specs]}
          uploadsEnabled={uploadsEnabled}
          full={v.images.length >= 12}
          onCreated={(image) => setV((p) => ({ ...p, images: [...p.images, { ...image, alt: p.name }] }))}
        />
        <div className="mt-4 flex flex-wrap items-end gap-3">
          {uploadsEnabled ? (
            <label className={cn("btn btn-outline cursor-pointer", uploading && "pointer-events-none opacity-60")}>
              {uploading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <ImagePlus className="size-4" aria-hidden />} Upload finished images
              <input type="file" accept="image/jpeg,image/png,image/webp" multiple className="sr-only" onChange={(e) => { upload(e.target.files); e.target.value = ""; }} />
            </label>
          ) : <p className="text-xs text-muted">Uploads need Cloudinary keys (see README). Until then, paste an image address:</p>}
          <div className="flex min-w-64 flex-1 gap-2"><input aria-label="Image address" value={imageUrl} onChange={(e) => setImageUrl(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addUrl(); } }} placeholder="https://… or /demo/screen.jpg" className="input" /><button type="button" onClick={addUrl} className="btn btn-outline">Add</button></div>
        </div>
      </fieldset>

      <fieldset className="panel p-5">
        <legend className="sr-only">Compatibility</legend>
        <h2 className="font-semibold">Compatible devices</h2>
        <p className="mt-1 text-sm text-muted">Customers and the AI assistant rely on this to avoid wrong-part orders. Tick only the exact models this part fits.</p>
        <label className="mt-4 flex items-center gap-2 text-sm"><input type="checkbox" className="check" checked={v.isUniversal} onChange={(e) => set("isUniversal", e.target.checked)} /> Universal — works with any phone (cables, tools, chargers)</label>
        {!v.isUniversal ? (
          <>
            <input type="search" aria-label="Filter devices" value={deviceFilter} onChange={(e) => setDeviceFilter(e.target.value)} placeholder="Filter devices…" className="input mt-4 max-w-sm" />
            <div className="mt-3 grid max-h-64 gap-x-4 gap-y-1.5 overflow-y-auto rounded-lg border border-line p-3 sm:grid-cols-2 lg:grid-cols-3">
              {shownDevices.map((d) => (
                <label key={d.id} className="flex items-center gap-2 text-sm"><input type="checkbox" className="check" checked={v.deviceIds.includes(d.id)} onChange={(e) => set("deviceIds", e.target.checked ? [...v.deviceIds, d.id] : v.deviceIds.filter((x) => x !== d.id))} /> {d.brand} {d.name}</label>
              ))}
              {!shownDevices.length ? <p className="text-sm text-muted">No device matches. Add it under Categories & devices first.</p> : null}
            </div>
            <p className="hint">{v.deviceIds.length} selected</p>
          </>
        ) : null}
      </fieldset>

      <fieldset className="panel p-5">
        <legend className="sr-only">Specifications</legend>
        <h2 className="font-semibold">Specifications</h2>
        <div className="mt-3 space-y-2">
          {v.specs.map((s, i) => (
            <div key={i} className="flex gap-2">
              <input aria-label="Specification name" value={s.key} onChange={(e) => set("specs", v.specs.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))} placeholder="e.g. Capacity" className="input max-w-48" />
              <input aria-label="Specification value" value={s.value} onChange={(e) => set("specs", v.specs.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} placeholder="e.g. 5000mAh" className="input" />
              <button type="button" aria-label="Remove specification" onClick={() => set("specs", v.specs.filter((_, j) => j !== i))} className="btn btn-ghost btn-icon"><Trash2 className="size-4" aria-hidden /></button>
            </div>
          ))}
        </div>
        <button type="button" onClick={() => set("specs", [...v.specs, { key: "", value: "" }])} className="btn btn-outline btn-sm mt-3"><Plus className="size-4" aria-hidden /> Add specification</button>
      </fieldset>

      <fieldset className="panel p-5">
        <legend className="sr-only">G. Publishing</legend>
        <h2 className="font-semibold">G. Publishing</h2>
        <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-3">
          <div><label htmlFor="p-status" className="label">Status</label><select id="p-status" value={v.status} onChange={(e) => set("status", e.target.value as ProductFormValue["status"])} className="input w-auto"><option value="DRAFT">Draft (hidden)</option><option value="ACTIVE">Active (on sale)</option><option value="ARCHIVED">Archived</option></select></div>
          <label className="mt-5 flex items-center gap-2 text-sm"><input type="checkbox" className="check" checked={v.isFeatured} onChange={(e) => set("isFeatured", e.target.checked)} /> Feature on the home page</label>
        </div>
      </fieldset>

      <div className="sticky bottom-0 -mx-4 flex justify-end gap-3 border-t border-line bg-bg/95 px-4 py-3 backdrop-blur sm:-mx-8 sm:px-8">
        <button type="submit" disabled={pending || uploading} className="btn btn-gold w-full sm:w-auto" data-testid="save-product">{pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}{productId ? "Save changes" : "Create product"}</button>
      </div>
    </form>
  );
}
