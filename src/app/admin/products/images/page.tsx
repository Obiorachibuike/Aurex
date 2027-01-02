import { Check, ExternalLink, ImagePlus, Plus, RefreshCw, X } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import {
  addProductImageByLookupAction,
  bulkCreateProductsAction,
  createProductForCatalogueImageAction,
  decideCatalogueImageAction,
  editCatalogueImageNameAction,
  matchCatalogueImageAction,
  regenerateCatalogueImageAction,
} from "@/actions/catalogue-images";
import { AdminHeader, SearchForm, Tabs } from "@/components/admin/bits";
import { ReviewForm } from "@/components/admin/review-form";
import { ReviewKeyboard } from "@/components/admin/review-keyboard";
import { SubmitButton } from "@/components/ui/action-form";
import { Pagination, ProductImage } from "@/components/ui/bits";
import { requireStaffPage } from "@/lib/auth/session";
import { cloudinaryConfigured } from "@/lib/cloudinary";
import { listCatalogueImages, listShopBrands, listShopCategories, REVIEW_VIEWS, searchProductsForImageLookup, type ImageLookupProduct, type ReviewItem, type ReviewView } from "@/services/catalogue-images";

export const metadata: Metadata = { title: "Image review" };
export const maxDuration = 60;

const LABELS: Record<ReviewView, string> = { confirmed: "Ready to check", unconfirmed: "Not confirmed", no_photo: "Needs a photo", approved: "Approved", rejected: "Rejected", failed: "Failed", existing: "Already had images" };
const HINTS: Record<ReviewView, string> = {
  confirmed: "The source names this exact model. Compare each image with its photo, then approve it.",
  unconfirmed: "The photo may be a different version of the part, or staff made a new version. Check against real stock before approving.",
  no_photo: "No trustworthy photo of the exact part was found. Photograph your own stock on plain white paper and add it here.",
  approved: "These can be shown to customers.",
  rejected: "These are not shown to customers. Add a better photo to try again.",
  failed: "The part could not be separated from its background. Add another photo.",
  existing: "These products had images before this work and were not changed.",
};
const BULK = "bulk-approve";
const normCategory = (s: string) => s.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();

export default async function CatalogueImagesAdmin({ searchParams }: { searchParams: Promise<{ view?: string; q?: string; page?: string; lookup?: string; matchSku?: string; matchQ?: string; category?: string }> }) {
  await requireStaffPage("products.manage");
  const sp = await searchParams;
  const view = REVIEW_VIEWS.find((v) => v === sp.view) ?? "confirmed";
  const lookup = sp.lookup?.trim() || undefined;
  const matchSku = sp.matchSku || undefined;
  const matchQ = sp.matchQ?.trim() || undefined;
  const category = sp.category?.trim() || undefined;
  const [res, lookupData, matchData, shopCategories, shopBrands] = await Promise.all([
    listCatalogueImages({ view, q: sp.q, page: Number(sp.page) || 1, category }),
    lookup ? searchProductsForImageLookup(lookup) : Promise.resolve(null),
    matchSku && matchQ ? searchProductsForImageLookup(matchQ) : Promise.resolve(null),
    listShopCategories(),
    listShopBrands(),
  ]);
  const { counts, total } = res;
  const done = counts.approved + counts.existing;
  const percent = total ? Math.round((done / total) * 100) : 0;
  const href = (v: ReviewView, page?: number) => `/admin/products/images?${new URLSearchParams({ view: v, ...(category ? { category } : {}), ...(page && sp.q ? { q: sp.q } : {}), ...(page ? { page: String(page) } : {}) })}`;
  const uploads = cloudinaryConfigured();
  // Bulk-create category prefilled from the queue's category filter where the shop has a matching category.
  const bulkCategoryDefault = category ? (shopCategories.find((c) => normCategory(c.name) === normCategory(category))?.id ?? "") : "";
  return (
    <>
      <AdminHeader title="Image review" description="Product photos found for the price list. Customers see an image only after it is approved." actions={<Link href="/admin/products" className="btn btn-outline">All products</Link>} />
      <div className="card mb-6 p-4">
        <p className="text-sm"><strong className="tabular-nums">{done} of {total}</strong> products have an approved image{category ? <> in <strong>{category}</strong></> : null}</p>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-surface" role="progressbar" aria-label="Products with an approved image" aria-valuenow={done} aria-valuemin={0} aria-valuemax={total}>
          <div className="h-full bg-gold" style={{ width: `${percent}%` }} />
        </div>
      </div>
      <section className="card mb-6 p-4" aria-labelledby="image-lookup-h" data-testid="image-lookup-panel">
        <h2 id="image-lookup-h" className="font-semibold">Add an image to a product by name or SKU</h2>
        <p className="mt-1 max-w-3xl text-sm text-muted">
          Looking for a product that isn&apos;t in the review queue below? Search the live catalog here and attach a photo
          straight to the product — it goes on after any images it already has.
        </p>
        <form method="get" action="/admin/products/images" className="mt-3 flex flex-wrap gap-2">
          <input type="hidden" name="view" value={view} />
          <input type="search" name="lookup" defaultValue={lookup ?? ""} placeholder="Product name or SKU…" aria-label="Product name or SKU" className="input max-w-sm" />
          <button className="btn btn-outline">Find product</button>
          {lookup ? (
            <Link href={href(view)} className="btn btn-outline">
              Clear
            </Link>
          ) : null}
        </form>
        {!uploads ? <p className="mt-2 text-sm text-muted">Searching works, but adding photos needs the Cloudinary keys on this server.</p> : null}
        {lookupData ? (
          lookupData.products.length ? (
            <>
              <ul className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {lookupData.products.map((p) => (
                  <LookupCard key={p.id} product={p} uploads={uploads} />
                ))}
              </ul>
              {lookupData.truncated ? <p className="mt-3 text-sm text-muted">Showing the first 12 matches — add more of the name or SKU to narrow it down.</p> : null}
            </>
          ) : (
            <p className="mt-3 text-sm text-muted">No products match “{lookup}”. Check the spelling, or try a different name or SKU.</p>
          )
        ) : null}
      </section>

      <section className="card mb-6 p-4" aria-labelledby="bulk-create-h" data-testid="bulk-create-panel">
        <h2 id="bulk-create-h" className="font-semibold">Create all missing products at once</h2>
        <p className="mt-1 max-w-3xl text-sm text-muted">
          Every card in this queue that has no shop product yet{category ? <> in <strong>{category}</strong></> : null}
          {sp.q ? <> matching “<strong>{sp.q}</strong>”</> : null} gets its product created here at one price — with the price-before, quantity and status you set
          below (live and zero stock by default) — instead of opening each card. Cards that already have a product are left alone, and anything
          that cannot be created is named in the result. Use the queue&apos;s category filter and search below to limit
          which cards this covers.
        </p>
        <ReviewForm action={bulkCreateProductsAction} className="mt-3 flex flex-wrap items-end gap-3">
          <input type="hidden" name="queueCategory" value={category ?? ""} />
          <input type="hidden" name="queueQ" value={sp.q ?? ""} />
          <div>
            <label className="label" htmlFor="bulk-create-category">Category for the new products</label>
            <select id="bulk-create-category" name="categoryId" className="input" defaultValue={bulkCategoryDefault} required>
              <option value="" disabled>Choose a category…</option>
              {shopCategories.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="bulk-create-brand">Brand (optional)</label>
            <select id="bulk-create-brand" name="brandId" className="input" defaultValue="">
              <option value="">No brand</option>
              {shopBrands.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="bulk-create-price">Retail price each (₦)</label>
            <input id="bulk-create-price" name="retailPrice" className="input" inputMode="decimal" placeholder="e.g. 8500" required />
          </div>
          <div>
            <label className="label" htmlFor="bulk-create-compare">Price before each (₦, optional)</label>
            <input id="bulk-create-compare" name="compareAtPrice" className="input" inputMode="decimal" placeholder="e.g. 12000" />
          </div>
          <div>
            <label className="label" htmlFor="bulk-create-quantity">Quantity each (optional)</label>
            <input id="bulk-create-quantity" name="quantity" type="number" min="0" step="1" className="input" inputMode="numeric" placeholder="0" />
          </div>
          <div>
            <label className="label" htmlFor="bulk-create-status">Status</label>
            <select id="bulk-create-status" name="status" className="input" defaultValue="ACTIVE">
              <option value="ACTIVE">Active — live</option>
              <option value="DRAFT">Draft — hidden</option>
            </select>
          </div>
          <SubmitButton className="btn-gold" confirm="Create a shop product for every card in this queue view that does not have one yet, at this price?" pendingLabel="Creating products…"><Plus className="size-4" aria-hidden /> Create missing products</SubmitButton>
        </ReviewForm>
      </section>

      <Tabs current={href(view)} tabs={REVIEW_VIEWS.filter((v) => counts[v] || v === view || v === "confirmed").map((v) => [href(v), LABELS[v], counts[v]])} />
      <p className="mb-4 max-w-3xl text-sm text-muted">{HINTS[view]}</p>
      {view === "no_photo" ? (
        <p className="mb-4">
          <Link href="/admin/products/images/pick-list" className="btn btn-outline" data-testid="photo-pick-list">
            Photo pick-list (printable)
          </Link>
        </p>
      ) : null}
      {view === "confirmed" ? (
        <>
          <ReviewKeyboard />
          <p className="mb-4 max-w-3xl text-sm text-muted" data-testid="review-keyboard-hint">
            Keyboard: <strong>↑</strong>/<strong>↓</strong> move between cards, <strong>A</strong> approve, <strong>R</strong> reject, <strong>X</strong> tick for bulk approval.
          </p>
        </>
      ) : null}
      <SearchForm action="/admin/products/images" q={sp.q} placeholder="Search by name or SKU"><input type="hidden" name="view" value={view} />{category ? <input type="hidden" name="category" value={category} /> : null}</SearchForm>
      <form method="get" action="/admin/products/images" className="mb-4 flex flex-wrap items-end gap-2">
        <input type="hidden" name="view" value={view} />
        {sp.q ? <input type="hidden" name="q" value={sp.q} /> : null}
        <div>
          <label htmlFor="image-category-filter" className="label">Category</label>
          <select id="image-category-filter" name="category" defaultValue={category ?? ""} className="input max-w-xs" data-testid="image-category-filter">
            <option value="">All categories</option>
            {res.categories.map((c) => (
              <option key={c.name} value={c.name}>
                {c.name} ({c.count})
              </option>
            ))}
          </select>
        </div>
        <button className="btn btn-outline">Filter</button>
        {category ? (
          <Link href={`/admin/products/images?view=${view}${sp.q ? `&q=${encodeURIComponent(sp.q)}` : ""}`} className="btn btn-outline">
            Clear category
          </Link>
        ) : null}
      </form>
      {!uploads && view !== "existing" ? <p className="mb-4 max-w-3xl rounded-lg border border-line px-3.5 py-2.5 text-sm">You can approve and reject here. Making a new version needs the Cloudinary keys on this server.</p> : null}
      {view === "confirmed" && res.items.length ? (
        <ReviewForm action={decideCatalogueImageAction} id={BULK} className="mb-4">
          <input type="hidden" name="decision" value="APPROVED" />
          <SubmitButton confirm="Approve every ticked image? They will be shown to customers." pendingLabel="Approving…"><Check className="size-4" aria-hidden /> Approve ticked images</SubmitButton>
        </ReviewForm>
      ) : null}
      {res.items.length ? (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {res.items.map((item) => (
            <ReviewCard
              key={`${item.sku}:${item.imageUrl}`}
              item={item}
              uploads={uploads}
              matchCandidates={item.sku === matchSku && matchData ? matchData.products : undefined}
              matchQuery={item.sku === matchSku ? matchQ : undefined}
              matchOpen={item.sku === matchSku && Boolean(matchQ)}
              queueQ={sp.q}
              queuePage={res.page > 1 ? res.page : undefined}
              categoryFilter={category}
              shopCategories={shopCategories}
              shopBrands={shopBrands}
            />
          ))}
        </ul>
      ) : <p className="panel py-10 text-center text-muted">Nothing here.</p>}
      <div className="mt-5"><Pagination page={res.page} pageCount={res.pageCount} hrefFor={(p) => href(view, p)} /></div>
    </>
  );
}

function ReviewCard({ item, uploads, matchCandidates, matchQuery, matchOpen, queueQ, queuePage, categoryFilter, shopCategories, shopBrands }: {
  item: ReviewItem;
  uploads: boolean;
  matchCandidates?: ImageLookupProduct[];
  matchQuery?: string;
  matchOpen?: boolean;
  queueQ?: string;
  queuePage?: number;
  categoryFilter?: string;
  shopCategories: { id: string; name: string }[];
  shopBrands: { id: string; name: string }[];
}) {
  const { view, sku } = item;
  const editable = view !== "existing";
  const createDefaultCategoryId = shopCategories.find((c) => normCategory(c.name) === normCategory(item.category))?.id ?? "";
  return (
    <li className="card flex min-w-0 flex-col p-4" data-testid="catalogue-review-card" data-sku={sku}>
      <div className="flex items-start gap-3">
        {view === "confirmed" ? <input type="checkbox" name="sku" value={sku} form={BULK} aria-label={`Select ${item.name}`} className="mt-1 size-5 shrink-0" /> : null}
        <div className="min-w-0">
          <h2 className="font-semibold break-words">{item.name}</h2>
          <p className="font-mono text-xs break-all text-faint">{item.reference} · {sku}</p>
          <p className="mt-1.5">
            <span className="inline-block rounded-full border border-line bg-surface px-2 py-0.5 text-xs text-muted" data-testid="card-category">
              Category: {item.category}
            </span>
          </p>
          {item.nameEdited ? <p className="mt-1 text-xs text-muted">Catalogue name: {item.catalogueName}</p> : null}
        </div>
      </div>
      {item.imageUrl ? (
        <div className={item.hasSource ? "mt-3 grid grid-cols-2 gap-2" : "mt-3"}>
          <figure>
            <a href={item.imageUrl} target="_blank" rel="noreferrer" className="relative block aspect-square overflow-hidden rounded border border-line"><ProductImage src={item.imageUrl} alt={`${item.name} catalogue image`} sizes="320px" /></a>
            <figcaption className="mt-1 text-xs text-muted">Catalogue image</figcaption>
          </figure>
          {item.hasSource ? (
            <figure>
              <a href={`/api/admin/catalogue-image/source?sku=${encodeURIComponent(sku)}`} target="_blank" rel="noreferrer" className="block aspect-square overflow-hidden rounded border border-line bg-white">
                {/* eslint-disable-next-line @next/next/no-img-element -- staff-only route */}
                <img src={`/api/admin/catalogue-image/source?sku=${encodeURIComponent(sku)}`} alt={`${item.name} source photo`} loading="lazy" className="size-full object-contain" />
              </a>
              <figcaption className="mt-1 text-xs text-muted">Photo found online</figcaption>
            </figure>
          ) : null}
        </div>
      ) : null}
      <p className="mt-3 text-sm break-words">{item.notes}</p>
      {item.staffNote ? <p className="mt-1 text-sm break-words text-muted">Staff note: {item.staffNote}</p> : null}
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {item.sourceUrl ? <a href={item.sourceUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-gold-bright hover:underline">Source page <ExternalLink className="size-3.5" aria-hidden /></a> : null}
        {item.product ? <Link href={`/admin/products/${item.product.id}`} className="text-gold-bright hover:underline">Open product</Link> : <span className="text-muted">Not in the shop yet</span>}
        {item.manuallyMatched ? <span className="self-center rounded-full bg-gold/15 px-2 py-0.5 text-xs font-semibold text-gold-bright">Matched manually</span> : null}
        {item.nameMatched ? (
          <span className="self-center rounded-full border border-line px-2 py-0.5 text-xs text-muted">
            Found by name &amp; category{item.productCategoryName ? ` · ${item.productCategoryName}` : ""}
          </span>
        ) : null}
      </div>
      {view === "confirmed" && item.product?.images ? <p className="mt-2 text-sm text-muted">This product already has {item.product.images} image(s). Approving adds this one after them.</p> : null}
      {editable ? (
        <div className="mt-auto pt-4">
          {item.imageUrl ? (
            <ReviewForm action={decideCatalogueImageAction} className="flex flex-wrap gap-2">
              <input type="hidden" name="sku" value={sku} />
              {view !== "approved" ? <SubmitButton name="decision" value="APPROVED" className="btn-sm"><Check className="size-4" aria-hidden /> Approve</SubmitButton> : null}
              {view === "approved" && item.product && !item.onProduct ? <SubmitButton name="decision" value="APPROVED" className="btn-sm">Add to product</SubmitButton> : null}
              {view !== "rejected" ? <SubmitButton name="decision" value="REJECTED" className="btn-outline btn-sm"><X className="size-4" aria-hidden /> Reject</SubmitButton> : null}
            </ReviewForm>
          ) : null}
          <details className="mt-3" data-testid="edit-name-details">
            <summary className="cursor-pointer text-sm text-gold-bright">Edit name to match the shop</summary>
            <ReviewForm action={editCatalogueImageNameAction} className="mt-2 grid gap-2">
              <input type="hidden" name="sku" value={sku} />
              <div>
                <label className="label" htmlFor={`edit-name-${sku}`}>
                  Product name in the shop
                </label>
                <input id={`edit-name-${sku}`} name="name" className="input" defaultValue={item.name} maxLength={200} />
                <p className="hint">
                  Use the exact name of the product in the shop (same category) so this card finds it automatically. Catalogue name: {item.catalogueName} — leave blank to go back to
                  it.
                </p>
              </div>
              <SubmitButton className="btn-outline btn-sm justify-self-start" pendingLabel="Saving…">
                Save name
              </SubmitButton>
            </ReviewForm>
          </details>
          <details className="mt-3" open={matchOpen || undefined} data-testid="match-details">
            <summary className="cursor-pointer text-sm text-gold-bright">
              {item.manuallyMatched ? "Change matched product" : item.product ? "Match to a different product" : "Match to a product in the shop"}
            </summary>
            <div className="mt-2 grid gap-2">
              {item.manuallyMatched && item.product ? (
                <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
                  <span>Matched to “{item.product.name}”.</span>
                  <ReviewForm action={matchCatalogueImageAction} className="inline">
                    <input type="hidden" name="sku" value={sku} />
                    <input type="hidden" name="productId" value="" />
                    <SubmitButton className="btn-outline btn-sm">Unmatch</SubmitButton>
                  </ReviewForm>
                </div>
              ) : null}
              {!item.product && item.suggestions.length ? (
                <div data-testid="catalogue-suggestions">
                  <p className="text-sm font-medium">Did you mean…?</p>
                  <ul className="mt-1 grid gap-2">
                    {item.suggestions.map((s) => {
                      const categoryMismatch = s.categoryName ? normCategory(s.categoryName) !== normCategory(item.category) : false;
                      return (
                        <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gold/40 bg-gold/5 px-3 py-2 text-sm">
                          <span className="min-w-0">
                            <span className="font-medium break-words">{s.name}</span>{" "}
                            <span className="font-mono text-xs text-faint">{s.skus[0] ?? ""}</span>{" "}
                            <span className="text-muted"> · {s.categoryName ?? "—"} · {s.imageCount} image(s)</span>
                            {categoryMismatch ? (
                              <span className="ml-2 rounded-full border border-warning/50 bg-warning/10 px-2 py-0.5 text-xs font-semibold text-warning-ink">
                                Different category — item is {item.category}
                              </span>
                            ) : null}
                          </span>
                          <ReviewForm action={matchCatalogueImageAction}>
                            <input type="hidden" name="sku" value={sku} />
                            <input type="hidden" name="productId" value={s.id} />
                            <SubmitButton className="btn-sm" {...(categoryMismatch ? { confirm: `“${s.name}” is in ${s.categoryName}, but this item belongs to ${item.category}. Match anyway?` } : {})}>
                              Match
                            </SubmitButton>
                          </ReviewForm>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : null}
              <form method="get" action="/admin/products/images" className="flex flex-wrap gap-2">
                <input type="hidden" name="view" value={view} />
                {categoryFilter ? <input type="hidden" name="category" value={categoryFilter} /> : null}
                {queueQ ? <input type="hidden" name="q" value={queueQ} /> : null}
                {queuePage ? <input type="hidden" name="page" value={queuePage} /> : null}
                <input type="hidden" name="matchSku" value={sku} />
                <input type="search" name="matchQ" defaultValue={matchQuery ?? ""} placeholder="Search products by name or SKU…" aria-label={`Search products to match ${item.name}`} className="input max-w-xs" />
                <button className="btn btn-outline btn-sm">Find</button>
              </form>
              {matchCandidates ? (
                matchCandidates.length ? (
                  <ul className="grid gap-2">
                    {matchCandidates.map((c) => {
                      const categoryMismatch = normCategory(c.categoryName) !== normCategory(item.category);
                      return (
                        <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line px-3 py-2 text-sm">
                          <span className="min-w-0">
                            <span className="font-medium break-words">{c.name}</span>{" "}
                            <span className="font-mono text-xs text-faint">{c.skus[0] ?? ""}</span>
                            <span className="text-muted"> · {c.categoryName} · {c.imageCount} image(s)</span>
                            {categoryMismatch ? (
                              <span className="ml-2 rounded-full border border-warning/50 bg-warning/10 px-2 py-0.5 text-xs font-semibold text-warning-ink">
                                Different category — item is {item.category}
                              </span>
                            ) : null}
                          </span>
                          {item.product?.id === c.id ? (
                            <span className="text-xs font-semibold text-success-ink">Matched</span>
                          ) : (
                            <ReviewForm action={matchCatalogueImageAction}>
                              <input type="hidden" name="sku" value={sku} />
                              <input type="hidden" name="productId" value={c.id} />
                              <SubmitButton
                                className="btn-sm"
                                {...(categoryMismatch
                                  ? { confirm: `“${c.name}” is in ${c.categoryName}, but this item belongs to ${item.category}. Match anyway?` }
                                  : {})}
                              >
                                Match
                              </SubmitButton>
                            </ReviewForm>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="text-sm text-muted">No products match “{matchQuery}”.</p>
                )
              ) : null}
            </div>
          </details>
          {!item.product ? (
            <details className="mt-3" data-testid="create-product-details">
              <summary className="cursor-pointer text-sm text-gold-bright">Create the product in the shop</summary>
              <ReviewForm action={createProductForCatalogueImageAction} className="mt-2 grid gap-2">
                <input type="hidden" name="sku" value={sku} />
                <div>
                  <label className="label" htmlFor={`create-name-${sku}`}>
                    Product name
                  </label>
                  <input id={`create-name-${sku}`} name="name" className="input" defaultValue={item.name} maxLength={200} required />
                </div>
                <div>
                  <label className="label" htmlFor={`create-category-${sku}`}>
                    Category
                  </label>
                  <select id={`create-category-${sku}`} name="categoryId" className="input" defaultValue={createDefaultCategoryId} required>
                    <option value="" disabled>
                      Choose a category…
                    </option>
                    {shopCategories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <p className="hint">Prefilled from this item&apos;s category where possible — check it is the category this product belongs to.</p>
                </div>
                <div>
                  <label className="label" htmlFor={`create-brand-${sku}`}>
                    Brand (optional)
                  </label>
                  <select id={`create-brand-${sku}`} name="brandId" className="input" defaultValue="">
                    <option value="">No brand</option>
                    {shopBrands.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="label" htmlFor={`create-variant-sku-${sku}`}>
                    Variant SKU
                  </label>
                  <input id={`create-variant-sku-${sku}`} name="variantSku" className="input" defaultValue={sku} required />
                </div>
                <div>
                  <label className="label" htmlFor={`create-price-${sku}`}>
                    Retail price (₦)
                  </label>
                  <input id={`create-price-${sku}`} name="retailPrice" className="input" inputMode="decimal" placeholder="e.g. 8500" required />
                  <p className="hint">Created live by default, ready to take this image — adjust the fields below if needed.</p>
                </div>
                <div>
                  <label className="label" htmlFor={`create-compare-${sku}`}>
                    Price before (₦, optional)
                  </label>
                  <input id={`create-compare-${sku}`} name="compareAtPrice" className="input" inputMode="decimal" placeholder="e.g. 12000" />
                  <p className="hint">The old price shown struck through — leave blank when there is no discount.</p>
                </div>
                <div>
                  <label className="label" htmlFor={`create-quantity-${sku}`}>
                    Quantity (optional)
                  </label>
                  <input id={`create-quantity-${sku}`} name="quantity" type="number" min="0" step="1" className="input" inputMode="numeric" placeholder="0" />
                  <p className="hint">Stock to start with. Leave blank for zero.</p>
                </div>
                <div>
                  <label className="label" htmlFor={`create-status-${sku}`}>
                    Status
                  </label>
                  <select id={`create-status-${sku}`} name="status" className="input" defaultValue="ACTIVE">
                    <option value="ACTIVE">Active — live in the shop</option>
                    <option value="DRAFT">Draft — hidden from the shop</option>
                  </select>
                </div>
                <SubmitButton className="btn-gold btn-sm justify-self-start" pendingLabel="Creating…">
                  <Plus className="size-4" aria-hidden /> Create product
                </SubmitButton>
              </ReviewForm>
            </details>
          ) : null}
          {uploads ? (
            <details className="mt-3">
              <summary className="cursor-pointer text-sm text-gold-bright">{item.imageUrl ? "Make a new version" : "Add a photo"}</summary>
              <ReviewForm action={regenerateCatalogueImageAction} className="mt-3 grid gap-3">
                <input type="hidden" name="sku" value={sku} />
                <div>
                  <label className="label" htmlFor={`photo-${sku}`}>{item.hasSource ? "New photo (optional)" : "Photo"}</label>
                  <input id={`photo-${sku}`} name="photo" type="file" accept="image/jpeg,image/png,image/webp" required={!item.hasSource} className="input" />
                  <p className="hint">Plain white or light grey background, up to 5 MB.</p>
                </div>
                <div><label className="label" htmlFor={`title-${sku}`}>Heading</label><input id={`title-${sku}`} name="title" defaultValue={item.title} maxLength={90} required className="input" /></div>
                <div><label className="label" htmlFor={`specs-${sku}`}>Specification bar</label><input id={`specs-${sku}`} name="specs" defaultValue={item.specs} className="input" /><p className="hint">Only details you have checked, separated by •</p></div>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="lightPart" className="size-4" /> The part is white or silver</label>
                <SubmitButton className="btn-outline btn-sm justify-self-start" pendingLabel="Making image…"><RefreshCw className="size-4" aria-hidden /> Make image</SubmitButton>
              </ReviewForm>
            </details>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/** A live-catalog product found by name/SKU lookup, with a direct "add image" form. */
function LookupCard({ product, uploads }: { product: ImageLookupProduct; uploads: boolean }) {
  return (
    <li className="card flex min-w-0 flex-col p-4" data-testid="image-lookup-card" data-product-id={product.id}>
      <div className="min-w-0">
        <h3 className="font-semibold break-words">{product.name}</h3>
        <p className="mt-0.5 font-mono text-xs break-all text-faint">{product.skus.join(" · ") || "No SKU"}</p>
        <p className="mt-1 text-xs text-muted">
          {product.status} · {product.categoryName} · {product.imageCount} image(s) now
        </p>
      </div>
      {product.imageUrls.length ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {product.imageUrls.map((u) => (
            <span key={u} className="block size-16 overflow-hidden rounded border border-line">
              <ProductImage src={u} alt={`${product.name} current image`} sizes="64px" />
            </span>
          ))}
        </div>
      ) : null}
      <div className="mt-auto pt-4">
        <ReviewForm action={addProductImageByLookupAction} className="grid gap-2">
          <input type="hidden" name="productId" value={product.id} />
          <div>
            <label className="label" htmlFor={`lookup-photo-${product.id}`}>
              Photo
            </label>
            <input id={`lookup-photo-${product.id}`} name="photo" type="file" accept="image/jpeg,image/png,image/webp" required className="input" disabled={!uploads} />
            <p className="hint">JPEG, PNG or WebP, up to 5 MB.</p>
          </div>
          <div>
            <label className="label" htmlFor={`lookup-alt-${product.id}`}>
              Caption (optional)
            </label>
            <input id={`lookup-alt-${product.id}`} name="alt" className="input" placeholder={product.name} maxLength={200} disabled={!uploads} />
          </div>
          <SubmitButton className="btn-sm justify-self-start" disabled={!uploads} pendingLabel="Adding…">
            <ImagePlus className="size-4" aria-hidden /> Add image
          </SubmitButton>
        </ReviewForm>
        <p className="mt-2 text-sm">
          <Link href={`/admin/products/${product.id}`} className="text-gold-bright hover:underline">
            Open product
          </Link>
        </p>
      </div>
    </li>
  );
}
