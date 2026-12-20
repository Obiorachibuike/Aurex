import { ExternalLink, Search } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { deleteBrandAction, deleteCategoryAction, deleteSubBrandAction, saveBrandAction, saveCategoryAction, saveDeviceAction, saveSubBrandAction } from "@/actions/admin";
import { AdminHeader, Section } from "@/components/admin/bits";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { requireStaffPage } from "@/lib/auth/session";
import { listTaxonomy } from "@/services/admin-catalog";

export const metadata: Metadata = { title: "Categories & brands" };

type Taxonomy = Awaited<ReturnType<typeof listTaxonomy>>;

function CategoryForm({ c, categories }: { c?: Taxonomy["categories"][number]; categories: Taxonomy["categories"] }) {
  const k = c?.id ?? "new";
  const parents = categories.filter((x) => x.id !== c?.id);
  return (
    <ActionForm action={saveCategoryAction} resetOnSuccess={!c} className="grid gap-3 sm:grid-cols-2">
      {c ? <input type="hidden" name="id" value={c.id} /> : null}
      <div><label className="label" htmlFor={`cn-${k}`}>Name</label><input id={`cn-${k}`} name="name" required minLength={2} maxLength={80} defaultValue={c?.name} className="input" /></div>
      <div>
        <label className="label" htmlFor={`cp-${k}`}>Parent category</label>
        <select id={`cp-${k}`} name="parentId" defaultValue={c?.parentId ?? ""} className="input">
          <option value="">None (top level)</option>
          {parents.map((p) => (<option key={p.id} value={p.id}>{p.name}</option>))}
        </select>
      </div>
      <div className="sm:col-span-2"><label className="label" htmlFor={`cd-${k}`}>Description</label><input id={`cd-${k}`} name="description" maxLength={500} defaultValue={c?.description ?? ""} className="input" /></div>
      <div className="sm:col-span-2"><label className="label" htmlFor={`ck-${k}`}>Search keywords (comma-separated)</label><input id={`ck-${k}`} name="keywords" defaultValue={(c?.keywords ?? []).join(", ")} className="input" /></div>
      <div><label className="label" htmlFor={`ci-${k}`}>Image URL (optional)</label><input id={`ci-${k}`} name="imageUrl" defaultValue={c?.imageUrl ?? ""} placeholder="https://… or /path" className="input" /></div>
      <div><label className="label" htmlFor={`cs-${k}`}>SKU prefix (optional)</label><input id={`cs-${k}`} name="skuPrefix" maxLength={5} defaultValue={c?.skuPrefix ?? ""} placeholder="e.g. SCR" className="input font-mono uppercase" /><p className="hint">Used for auto-generated SKUs: AUR-{`{PREFIX}`}-000001. Leave blank to derive from the name.</p></div>
      <div><label className="label" htmlFor={`co-${k}`}>Sort order</label><input id={`co-${k}`} name="sortOrder" type="number" min={0} max={999} defaultValue={c?.sortOrder ?? 0} className="input" /></div>
      <label className="flex items-center gap-2 self-end pb-3 text-sm"><input type="checkbox" name="isActive" defaultChecked={c?.isActive ?? true} className="check" /> Visible in store</label>
      <div className="sm:col-span-2"><SubmitButton className="btn-sm">{c ? "Save category" : "Add category"}</SubmitButton></div>
    </ActionForm>
  );
}

function BrandForm({ b, categories }: { b?: Taxonomy["brands"][number]; categories: Taxonomy["categories"] }) {
  const k = b?.id ?? "new";
  const selected = new Set(b?.categoryIds ?? []);
  return (
    <ActionForm action={saveBrandAction} resetOnSuccess={!b} className="grid gap-3 sm:grid-cols-2">
      {b ? <input type="hidden" name="id" value={b.id} /> : null}
      <div><label className="label" htmlFor={`bn-${k}`}>Name</label><input id={`bn-${k}`} name="name" required minLength={2} maxLength={60} defaultValue={b?.name} className="input" /></div>
      <div><label className="label" htmlFor={`bl-${k}`}>Logo URL (optional)</label><input id={`bl-${k}`} name="logoUrl" defaultValue={b?.logoUrl ?? ""} placeholder="https://… or /path" className="input" /></div>
      <div className="sm:col-span-2"><label className="label" htmlFor={`bd-${k}`}>Description</label><input id={`bd-${k}`} name="description" maxLength={500} defaultValue={b?.description ?? ""} className="input" /></div>
      <fieldset className="sm:col-span-2">
        <legend className="label">Categories this brand sells in</legend>
        <p className="hint mb-2">Products in a category can only use brands assigned to it. Leave all unticked to allow any brand (existing behaviour).</p>
        <div className="grid max-h-44 gap-1 overflow-y-auto rounded-lg border border-line p-3 sm:grid-cols-2">
          {categories.map((cat) => (
            <label key={cat.id} className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="categoryIds" value={cat.id} defaultChecked={selected.has(cat.id)} className="check" />
              {cat.name}
            </label>
          ))}
          {!categories.length ? <p className="text-sm text-muted">Add a category first.</p> : null}
        </div>
      </fieldset>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="isActive" defaultChecked={b?.isActive ?? true} className="check" /> Active</label>
      <div className="sm:col-span-2"><SubmitButton className="btn-sm">{b ? "Save brand" : "Add brand"}</SubmitButton></div>
    </ActionForm>
  );
}

function SubBrandForm({ sb, brands }: { sb?: Taxonomy["subBrands"][number]; brands: Taxonomy["brands"] }) {
  const k = sb?.id ?? "new";
  return (
    <ActionForm action={saveSubBrandAction} resetOnSuccess={!sb} className="grid gap-3 sm:grid-cols-2">
      {sb ? <input type="hidden" name="id" value={sb.id} /> : null}
      <div>
        <label className="label" htmlFor={`sb-brand-${k}`}>Main brand</label>
        <select id={`sb-brand-${k}`} name="brandId" required defaultValue={sb?.brandId ?? ""} className="input">
          <option value="" disabled>Select…</option>
          {brands.map((b) => (<option key={b.id} value={b.id}>{b.name}</option>))}
        </select>
      </div>
      <div><label className="label" htmlFor={`sb-name-${k}`}>Sub-brand name</label><input id={`sb-name-${k}`} name="name" required minLength={2} maxLength={60} defaultValue={sb?.name} placeholder="e.g. DD, GX" className="input" /></div>
      <div className="sm:col-span-2"><label className="label" htmlFor={`sb-desc-${k}`}>Description (optional)</label><input id={`sb-desc-${k}`} name="description" maxLength={500} defaultValue={sb?.description ?? ""} className="input" /></div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="isActive" defaultChecked={sb?.isActive ?? true} className="check" /> Active (archive instead of deleting)</label>
      <div className="self-end"><SubmitButton className="btn-sm">{sb ? "Save sub-brand" : "Add sub-brand"}</SubmitButton></div>
    </ActionForm>
  );
}

export default async function CatalogAdmin({ searchParams }: { searchParams: Promise<{ q?: string; view?: string; sbBrand?: string }> }) {
  await requireStaffPage("products.manage");
  const sp = await searchParams;
  const q = sp.q?.trim().toLowerCase() ?? "";
  const view = sp.view === "hidden" ? "hidden" : "all";
  const t = await listTaxonomy();

  const categories = t.categories.filter((c) => {
    if (view === "hidden" && c.isActive) return false;
    if (q && !`${c.name} ${c.slug} ${c.description ?? ""}`.toLowerCase().includes(q)) return false;
    return true;
  });
  const brands = t.brands.filter((b) => !q || `${b.name} ${b.slug} ${b.description ?? ""}`.toLowerCase().includes(q));
  const sbBrandId = sp.sbBrand ?? "";
  const subBrands = t.subBrands
    .filter((sb) => !sbBrandId || sb.brandId === sbBrandId)
    .filter((sb) => !q || `${sb.name} ${sb.description ?? ""}`.toLowerCase().includes(q));
  const nameOf = (id: string | null) => (id ? t.categories.find((c) => c.id === id)?.name ?? "—" : "Top level");

  return (
    <>
      <AdminHeader
        title="Categories, brands & device models"
        description="Categories and brands are managed here and drive the storefront, product forms and bulk import. Device models and their aliases drive compatibility search and the AI assistant — if two models share a nickname (e.g. “A15”), the store asks the customer which one they mean."
      />
      <form action="/admin/catalog" className="mb-4 flex flex-wrap gap-2">
        <div className="relative max-w-sm flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" aria-hidden />
          <input type="search" name="q" defaultValue={sp.q} placeholder="Search categories or brands" aria-label="Search categories or brands" className="input w-full pl-9" />
        </div>
        <select name="view" defaultValue={view} aria-label="Category visibility" className="input w-auto">
          <option value="all">All categories</option>
          <option value="hidden">Hidden only</option>
        </select>
        <button className="btn btn-outline">Search</button>
        {q || view !== "all" ? <Link href="/admin/catalog" className="btn btn-ghost">Clear</Link> : null}
      </form>

      <div className="grid gap-6 xl:grid-cols-2">
        <Section title={`Categories (${categories.length}${q || view !== "all" ? ` of ${t.categories.length}` : ""})`}>
          <ul className="divide-y divide-line">
            {categories.map((c) => (
              <li key={c.id} className="px-5 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-medium">
                      {c.name}
                      <span className="ml-2 text-xs font-normal text-faint">/{c.slug}</span>
                      {!c.isActive ? <span className="badge ml-2">Hidden</span> : null}
                    </p>
                    <p className="mt-0.5 text-xs text-faint">
                      {nameOf(c.parentId)} · {c.productCount} product{c.productCount === 1 ? "" : "s"} · {c.childCount} subcategor{c.childCount === 1 ? "y" : "ies"} · {c.brandIds.length} brand{c.brandIds.length === 1 ? "" : "s"} assigned
                      {c.skuPrefix ? <> · SKU prefix <span className="font-mono">{c.skuPrefix}</span></> : null}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <Link href={`/products?category=${c.slug}`} target="_blank" rel="noreferrer" className="link inline-flex items-center gap-1 text-xs">
                      <ExternalLink className="size-3" aria-hidden /> Preview
                    </Link>
                    <details>
                      <summary className="link cursor-pointer text-sm">Edit</summary>
                      <div className="mt-3"><CategoryForm c={c} categories={t.categories} /></div>
                    </details>
                  </div>
                </div>
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs text-danger">Delete…</summary>
                  <div className="mt-2 rounded-lg border border-danger/30 bg-danger/5 p-3">
                    {c.productCount > 0 ? (
                      <ActionForm action={deleteCategoryAction} className="grid gap-2">
                        <input type="hidden" name="id" value={c.id} />
                        <p className="text-sm"><strong>{c.productCount} product(s)</strong> use this category. They will be moved to the replacement below — no product or order record is deleted.</p>
                        <div>
                          <label className="label" htmlFor={`reassign-cat-${c.id}`}>Move products to</label>
                          <select id={`reassign-cat-${c.id}`} name="reassignToId" required className="input">
                            <option value="">Choose a category…</option>
                            {t.categories.filter((x) => x.id !== c.id).map((x) => (<option key={x.id} value={x.id}>{x.name}</option>))}
                          </select>
                        </div>
                        <SubmitButton className="btn-danger btn-sm" confirm={`Delete "${c.name}" and move ${c.productCount} product(s)?`}>Move products & delete</SubmitButton>
                      </ActionForm>
                    ) : c.childCount > 0 ? (
                      <p className="text-sm text-muted">This category has {c.childCount} subcategor{c.childCount === 1 ? "y" : "ies"}. Move or delete them first, then delete this category.</p>
                    ) : (
                      <ActionForm action={deleteCategoryAction}>
                        <input type="hidden" name="id" value={c.id} />
                        <SubmitButton className="btn-danger btn-sm" confirm={`Delete category "${c.name}"?`}>Delete category</SubmitButton>
                      </ActionForm>
                    )}
                  </div>
                </details>
              </li>
            ))}
            {!categories.length ? <li className="px-5 py-10 text-center text-sm text-muted">No categories match. Add one below.</li> : null}
          </ul>
          <div className="border-t border-line p-5">
            <details>
              <summary className="link cursor-pointer text-sm">Add a category</summary>
              <div className="mt-3"><CategoryForm categories={t.categories} /></div>
            </details>
          </div>
        </Section>

        <Section title={`Brands (${brands.length}${q ? ` of ${t.brands.length}` : ""})`}>
          <ul className="divide-y divide-line">
            {brands.map((b) => {
              const cats = b.categoryIds.map((id) => t.categories.find((c) => c.id === id)?.name).filter(Boolean) as string[];
              return (
                <li key={b.id} className="px-5 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-medium">
                        {b.name}
                        <span className="ml-2 text-xs font-normal text-faint">/{b.slug}</span>
                        {!b.isActive ? <span className="badge ml-2">Hidden</span> : null}
                      </p>
                      <p className="mt-0.5 text-xs text-faint">
                        {cats.length ? `Sells in: ${cats.join(", ")}` : "Not assigned to any category (usable everywhere)"}
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <Link href={`/products?brand=${b.slug}`} target="_blank" rel="noreferrer" className="link inline-flex items-center gap-1 text-xs">
                        <ExternalLink className="size-3" aria-hidden /> Preview
                      </Link>
                      <details>
                        <summary className="link cursor-pointer text-sm">Edit</summary>
                        <div className="mt-3"><BrandForm b={b} categories={t.categories} /></div>
                      </details>
                    </div>
                  </div>
                  <details className="mt-2">
                    <summary className="cursor-pointer text-xs text-danger">Delete…</summary>
                    <div className="mt-2 rounded-lg border border-danger/30 bg-danger/5 p-3">
                      <ActionForm action={deleteBrandAction} className="grid gap-2">
                        <input type="hidden" name="id" value={b.id} />
                        <p className="text-sm">Products using this brand will be moved to the replacement below. Historical orders keep their records.</p>
                        <div>
                          <label className="label" htmlFor={`reassign-brand-${b.id}`}>Move products to</label>
                          <select id={`reassign-brand-${b.id}`} name="reassignToId" className="input">
                            <option value="">No replacement (only works if no products use this brand)</option>
                            {t.brands.filter((x) => x.id !== b.id).map((x) => (<option key={x.id} value={x.id}>{x.name}</option>))}
                          </select>
                        </div>
                        <SubmitButton className="btn-danger btn-sm" confirm={`Delete brand "${b.name}"?`}>Delete brand</SubmitButton>
                      </ActionForm>
                    </div>
                  </details>
                </li>
              );
            })}
            {!brands.length ? <li className="px-5 py-10 text-center text-sm text-muted">No brands match. Add one below.</li> : null}
          </ul>
          <div className="border-t border-line p-5">
            <details>
              <summary className="link cursor-pointer text-sm">Add a brand</summary>
              <div className="mt-3"><BrandForm categories={t.categories} /></div>
            </details>
          </div>
        </Section>

        <Section title={`Sub-brands (${subBrands.length}${sbBrandId ? ` of ${t.subBrands.length}` : ""})`}>
          <form action="/admin/catalog" className="flex flex-wrap gap-2 border-b border-line p-5">
            <select name="sbBrand" defaultValue={sbBrandId} aria-label="Filter by brand" className="input w-auto" data-testid="subbrand-brand-filter">
              <option value="">All brands</option>
              {t.brands.filter((b) => b.isActive).map((b) => (<option key={b.id} value={b.id}>{b.name}</option>))}
            </select>
            {sbBrandId || sp.q ? <button className="btn btn-outline">Filter</button> : null}
            <input type="hidden" name="q" value={sp.q ?? ""} />
            <input type="hidden" name="view" value={view} />
          </form>
          <ul className="divide-y divide-line">
            {subBrands.map((sb) => (
              <li key={sb.id} className="px-5 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-medium">
                      {sb.name}
                      <span className="ml-2 text-xs font-normal text-faint">under {sb.brand}</span>
                      {!sb.isActive ? <span className="badge ml-2">Archived</span> : null}
                    </p>
                    <p className="mt-0.5 text-xs text-faint">{sb.productCount} product{sb.productCount === 1 ? "" : "s"}{sb.description ? ` · ${sb.description}` : ""}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <details>
                      <summary className="link cursor-pointer text-sm">Edit</summary>
                      <div className="mt-3 w-full min-w-72"><SubBrandForm sb={sb} brands={t.brands.filter((b) => b.isActive)} /></div>
                    </details>
                    {sb.productCount === 0 ? (
                      <details>
                        <summary className="cursor-pointer text-xs text-danger">Delete…</summary>
                        <div className="mt-2 rounded-lg border border-danger/30 bg-danger/5 p-3">
                          <ActionForm action={deleteSubBrandAction} className="grid gap-2">
                            <input type="hidden" name="id" value={sb.id} />
                            <p className="text-sm">No products use this sub-brand. If products did, you would archive it instead.</p>
                            <SubmitButton className="btn-danger btn-sm" confirm={`Delete sub-brand "${sb.name}"?`}>Delete sub-brand</SubmitButton>
                          </ActionForm>
                        </div>
                      </details>
                    ) : null}
                  </div>
                </div>
              </li>
            ))}
            {!subBrands.length ? <li className="px-5 py-10 text-center text-sm text-muted">No sub-brands match. Add one below.</li> : null}
          </ul>
          <div className="border-t border-line p-5">
            <details open={!t.subBrands.length}>
              <summary className="link cursor-pointer text-sm">Add a sub-brand</summary>
              <div className="mt-3"><SubBrandForm brands={t.brands.filter((b) => b.isActive)} /></div>
            </details>
          </div>
        </Section>

        <Section title={`Device models (${t.devices.length})`} className="xl:col-span-2">
          <ActionForm action={saveDeviceAction} resetOnSuccess className="grid gap-3 border-b border-line p-5 sm:grid-cols-2 lg:grid-cols-5">
            <div><label className="label" htmlFor="nd-brand">Brand</label><select id="nd-brand" name="brandId" required defaultValue="" className="input"><option value="" disabled>Select…</option>{t.brands.map((b) => (<option key={b.id} value={b.id}>{b.name}</option>))}</select></div>
            <div><label className="label" htmlFor="nd-name">Model name</label><input id="nd-name" name="name" required placeholder="Galaxy A15 4G" className="input" /></div>
            <div><label className="label" htmlFor="nd-mn">Model numbers</label><input id="nd-mn" name="modelNumbers" placeholder="SM-A155F, SM-A155M" className="input" /></div>
            <div><label className="label" htmlFor="nd-al">Aliases</label><input id="nd-al" name="aliases" placeholder="A15, A15 4G" className="input" /></div>
            <input type="hidden" name="isActive" value="on" />
            <div className="self-end"><SubmitButton>Add device</SubmitButton></div>
          </ActionForm>
          <div className="overflow-x-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead><tr><th>Device</th><th>Model numbers</th><th>Aliases</th><th><span className="sr-only">Edit</span></th></tr></thead>
              <tbody>
                {t.devices.map((d) => (
                  <tr key={d.id}>
                    <td>{d.brand} {d.name}{!d.isActive ? <span className="badge ml-2">Hidden</span> : null}</td>
                    <td className="font-mono text-xs text-muted">{d.modelNumbers.join(", ") || "—"}</td>
                    <td className="text-muted">{d.aliases.join(", ") || "—"}</td>
                    <td>
                      <details className="text-right">
                        <summary className="link cursor-pointer text-sm">Edit</summary>
                        <ActionForm action={saveDeviceAction} className="mt-2 grid w-64 max-w-[75vw] gap-2 text-left">
                          <input type="hidden" name="id" value={d.id} /><input type="hidden" name="brandId" value={d.brandId} />
                          <input name="name" aria-label="Model name" required defaultValue={d.name} className="input" />
                          <input name="modelNumbers" aria-label="Model numbers" defaultValue={d.modelNumbers.join(", ")} className="input" />
                          <input name="aliases" aria-label="Aliases" defaultValue={d.aliases.join(", ")} className="input" />
                          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="isActive" defaultChecked={d.isActive} className="check" /> Visible</label>
                          <SubmitButton className="btn-sm">Save</SubmitButton>
                        </ActionForm>
                      </details>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      </div>
    </>
  );
}
