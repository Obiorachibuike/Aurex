import { ArrowDown, ArrowUp, ArrowUpDown, ClipboardList, Gauge, ListChecks, Plus, Upload } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { attachImagesBySkuAction, bulkAdjustPricesAction, bulkProductsAction, bulkSetRetailPriceAction, bulkSetWholesaleAction, productStatusAction, publishCompleteDraftsAction, setProductPriceAction, setProductQuantityAction } from "@/actions/admin";
import { AdminHeader, SearchForm } from "@/components/admin/bits";
import { SavedViews } from "@/components/admin/saved-views";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Pagination, ProductImage, StatusBadge } from "@/components/ui/bits";
import { requireStaffPage } from "@/lib/auth/session";
import { formatDate, formatMoney } from "@/lib/utils";
import { listProductsAdmin, listSavedViews, listTaxonomy, placeholderPriceBrandCounts } from "@/services/admin-catalog";
import { ProductExport } from "@/components/admin/product-export";

export const metadata: Metadata = { title: "Products" };
const STATUSES = ["DRAFT", "ACTIVE", "ARCHIVED"] as const;
/** Sortable columns of the products table, with the direction a first click applies. */
const SORTS = ["name", "status", "price", "stock", "sales"] as const;
const SORT_DEFAULT_DIR: Record<(typeof SORTS)[number], "asc" | "desc"> = { name: "asc", status: "asc", price: "asc", stock: "asc", sales: "desc" };

/** Data-quality queues, picked from one dropdown (deep links use the matching flag param). */
const QUALITY_FILTERS = [
  ["noDescription", "No description"],
  ["outOfStock", "Live but unbuyable (0 stock)"],
  ["noCompat", "No device compatibility"],
  ["noWholesale", "No wholesale price"],
  ["stalePrice", "Price stale (90d+)"],
] as const;
type QualityFilter = (typeof QUALITY_FILTERS)[number][0];

export default async function ProductsAdmin({ searchParams }: { searchParams: Promise<{ q?: string; status?: string; categoryId?: string; brandId?: string; subBrandId?: string; noImage?: string; needsPrice?: string; deadStock?: string; quality?: string; noDescription?: string; outOfStock?: string; noCompat?: string; noWholesale?: string; stalePrice?: string; sort?: string; dir?: string; page?: string }> }) {
  const user = await requireStaffPage("products.manage");
  const sp = await searchParams;
  const status = STATUSES.find((s) => s === sp.status);
  const sort = SORTS.find((s) => s === sp.sort);
  const dir = sort ? (sp.dir === "asc" || sp.dir === "desc" ? sp.dir : SORT_DEFAULT_DIR[sort]) : undefined;
  const noImage = sp.noImage === "1";
  const needsPrice = sp.needsPrice === "1";
  const deadStock = sp.deadStock === "1";
  const quality: QualityFilter | undefined =
    QUALITY_FILTERS.find(([key]) => key === sp.quality)?.[0]
    ?? (sp.noDescription === "1" ? "noDescription" : sp.outOfStock === "1" ? "outOfStock" : sp.noCompat === "1" ? "noCompat" : sp.noWholesale === "1" ? "noWholesale" : sp.stalePrice === "1" ? "stalePrice" : undefined);
  const noDescription = quality === "noDescription";
  const outOfStock = quality === "outOfStock";
  const noCompat = quality === "noCompat";
  const noWholesale = quality === "noWholesale";
  const stalePrice = quality === "stalePrice";
  const effectiveStatus = status ?? (needsPrice ? "DRAFT" : quality ? "ACTIVE" : undefined);
  const [res, taxonomy] = await Promise.all([
    listProductsAdmin({ q: sp.q, status: effectiveStatus, categoryId: sp.categoryId, brandId: sp.brandId, subBrandId: sp.subBrandId, noImage, needsPrice, deadStock, noDescription, outOfStock, noCompat, noWholesale, stalePrice, sort, dir, page: Number(sp.page) || 1 }),
    listTaxonomy(),
  ]);
  const placeholderBrands = needsPrice ? await placeholderPriceBrandCounts(sp.categoryId) : [];
  const savedViews = await listSavedViews(user.id);
  const categories = taxonomy.categories.filter((c) => c.isActive);
  // Dependent filters: a category narrows brands (when it has assignments), a brand narrows sub-brands.
  const category = categories.find((c) => c.id === sp.categoryId);
  const brands = taxonomy.brands
    .filter((b) => b.isActive)
    .filter((b) => (category && category.brandIds.length ? category.brandIds.includes(b.id) : true));
  const brand = taxonomy.brands.find((b) => b.id === sp.brandId);
  const subBrands = taxonomy.subBrands.filter((sb) => sb.isActive && (!sp.brandId || sb.brandId === sp.brandId) && (!brand || sb.brandId === brand.id));
  const baseParams = {
    ...(sp.q ? { q: sp.q } : {}),
    ...(status ? { status } : {}),
    ...(sp.categoryId ? { categoryId: sp.categoryId } : {}),
    ...(sp.brandId ? { brandId: sp.brandId } : {}),
    ...(sp.subBrandId ? { subBrandId: sp.subBrandId } : {}),
    ...(noImage ? { noImage: "1" } : {}),
    ...(needsPrice ? { needsPrice: "1" } : {}),
    ...(deadStock ? { deadStock: "1" } : {}),
    ...(quality ? { quality } : {}),
    ...(sort ? { sort } : {}),
    ...(dir ? { dir } : {}),
  };
  const href = (page: number) => `/admin/products?${new URLSearchParams({ ...baseParams, page: String(page) })}`;
  // Clicking the active column flips its direction; any other column starts at its default direction. Sorting returns to page 1.
  const sortHref = (key: (typeof SORTS)[number]) => {
    const nextDir = sort === key ? (dir === "asc" ? "desc" : "asc") : SORT_DEFAULT_DIR[key];
    return `/admin/products?${new URLSearchParams({ ...baseParams, sort: key, dir: nextDir })}`;
  };
  const sortHeader = (label: string, key: (typeof SORTS)[number], className?: string) => (
    <th key={key} className={className} aria-sort={sort === key ? (dir === "asc" ? "ascending" : "descending") : undefined}>
      <Link href={sortHref(key)} className={`inline-flex items-center gap-1 hover:text-gold-bright ${sort === key ? "font-semibold text-gold-bright" : ""}`} data-testid={`sort-${key}`}>
        {label}
        {sort === key ? (dir === "asc" ? <ArrowUp className="size-3.5" aria-hidden /> : <ArrowDown className="size-3.5" aria-hidden />) : <ArrowUpDown className="size-3.5 opacity-40" aria-hidden />}
      </Link>
    </th>
  );
  return (
    <>
      <AdminHeader
        title="Products"
        description={needsPrice ? `${res.total} draft(s) at the ₦1 placeholder price` : deadStock ? `${res.total} dead-stock product(s)` : noDescription ? `${res.total} live product(s) without a description` : outOfStock ? `${res.total} live product(s) customers can see but cannot buy (0 available)` : noCompat ? `${res.total} live product(s) with no device compatibility listed` : noWholesale ? `${res.total} live product(s) missing a wholesale price` : stalePrice ? `${res.total} live product(s) whose price hasn't changed in 90+ days` : noImage ? `${res.total} product(s) without an image` : `${res.total} product(s)`}
        actions={
          <div className="flex flex-wrap gap-2">
            <ProductExport query={new URLSearchParams(baseParams).toString()} />
            <Link href="/admin/products/health" className="btn btn-outline" data-testid="catalogue-health">
              <Gauge className="size-4" aria-hidden /> Catalogue health
            </Link>
            <Link href="/admin/products/prices" className="btn btn-outline" data-testid="price-list">
              Price list sheet
            </Link>
            <Link href="/admin/products/reorder" className="btn btn-outline" data-testid="reorder-list">
              <ListChecks className="size-4" aria-hidden /> Reorder list
            </Link>
            <Link href="/admin/inventory/stocktake" className="btn btn-outline" data-testid="stocktake-link">
              <ClipboardList className="size-4" aria-hidden /> Stocktake
            </Link>
            <Link href="/admin/products/import" className="btn btn-outline" data-testid="bulk-import">
              <Upload className="size-4" aria-hidden /> Bulk import
            </Link>
            <Link href="/admin/products/new" className="btn btn-gold" data-testid="new-product">
              <Plus className="size-4" aria-hidden /> Add product
            </Link>
          </div>
        }
      />
      <SavedViews currentParams={new URLSearchParams(baseParams).toString()} initialViews={savedViews} />
      <SearchForm action="/admin/products" q={sp.q} placeholder="Search by name or SKU">
        <select name="status" defaultValue={status ?? ""} aria-label="Status" className="input w-auto"><option value="">All statuses</option>{STATUSES.map((s) => (<option key={s} value={s}>{s[0] + s.slice(1).toLowerCase()}</option>))}</select>
        <select name="categoryId" defaultValue={sp.categoryId ?? ""} aria-label="Category" className="input w-auto" data-testid="filter-category"><option value="">All categories</option>{categories.map((c) => (<option key={c.id} value={c.id}>{c.name}</option>))}</select>
        <select name="brandId" defaultValue={sp.brandId ?? ""} aria-label="Brand" className="input w-auto" data-testid="filter-brand"><option value="">All brands</option>{brands.map((b) => (<option key={b.id} value={b.id}>{b.name}</option>))}</select>
        <select name="subBrandId" defaultValue={sp.subBrandId ?? ""} aria-label="Sub-brand" className="input w-auto" data-testid="filter-subbrand"><option value="">All sub-brands</option>{subBrands.map((sb) => (<option key={sb.id} value={sb.id}>{sb.name}</option>))}</select>
        <select name="noImage" defaultValue={noImage ? "1" : ""} aria-label="Images" className="input w-auto" data-testid="filter-no-image"><option value="">All images</option><option value="1">Without an image</option></select>
        <select name="needsPrice" defaultValue={needsPrice ? "1" : ""} aria-label="Price" className="input w-auto" data-testid="filter-needs-price"><option value="">All prices</option><option value="1">₦1 placeholder drafts</option></select>
        <select name="deadStock" defaultValue={deadStock ? "1" : ""} aria-label="Stock" className="input w-auto" data-testid="filter-dead-stock"><option value="">All stock</option><option value="1">Dead stock</option></select>
        <select name="quality" defaultValue={quality ?? ""} aria-label="Data quality" className="input w-auto" data-testid="filter-quality"><option value="">Catalogue complete</option>{QUALITY_FILTERS.map(([key, label]) => (<option key={key} value={key}>{label}</option>))}</select>
        {sort ? <input type="hidden" name="sort" value={sort} /> : null}
        {dir ? <input type="hidden" name="dir" value={dir} /> : null}
      </SearchForm>
      {needsPrice && placeholderBrands.length ? (
        <div className="mb-4 flex flex-wrap items-center gap-2" data-testid="placeholder-brand-chips">
          <span className="text-sm text-muted">Placeholder drafts by brand:</span>
          {placeholderBrands.map((b) => {
            const active = b.brandId ? sp.brandId === b.brandId : !sp.brandId;
            const params = new URLSearchParams(baseParams);
            if (b.brandId) params.set("brandId", b.brandId);
            else params.delete("brandId");
            return (
              <Link key={b.brandId ?? "none"} href={`/admin/products?${params}`} className={`badge ${active ? "bg-gold text-black" : ""}`}>{b.brand ?? "No brand"} ({b.count})</Link>
            );
          })}
        </div>
      ) : null}
      <section className="card mb-5 p-4" aria-labelledby="bulk-price-h" data-testid="bulk-price-panel">
        <h2 id="bulk-price-h" className="font-semibold">Set one price for a category and/or brand</h2>
        <p className="mt-1 max-w-3xl text-sm text-muted">
          Applies the price below to every product in the chosen category and/or brand only — the rest of the catalog
          is untouched. Leave a field on “Any” to not limit by it; at least one of category/brand must be chosen.
          Variants already at this price are left as they are. Tick “publish drafts” to also flip draft products in
          the scope live — e.g. pricing up the ₦1-placeholder import backlog above in one run.
        </p>
        <ActionForm action={bulkSetRetailPriceAction} className="mt-3 flex flex-wrap items-end gap-3">
          <div>
            <label className="label" htmlFor="bulk-price-category">Category</label>
            <select id="bulk-price-category" name="categoryId" className="input" defaultValue={sp.categoryId ?? ""}>
              <option value="">Any category</option>
              {categories.map((c) => (<option key={c.id} value={c.id}>{c.name}</option>))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="bulk-price-brand">Brand</label>
            <select id="bulk-price-brand" name="brandId" className="input" defaultValue={sp.brandId ?? ""}>
              <option value="">Any brand</option>
              {brands.map((b) => (<option key={b.id} value={b.id}>{b.name}</option>))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="bulk-price-retail">New retail price (₦)</label>
            <input id="bulk-price-retail" name="retailPrice" className="input" inputMode="decimal" placeholder="e.g. 8500" required />
          </div>
          <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" name="publishDrafts" className="size-4" /> Also publish drafts in this scope</label>
          <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" name="publishCompleteOnly" className="size-4" /> …but only complete ones (priced + photo + description)</label>
          <SubmitButton confirm="Set this price on every product in the chosen category/brand?" pendingLabel="Updating prices…">Update prices</SubmitButton>
        </ActionForm>
        <ActionForm action={bulkSetWholesaleAction} className="mt-4 flex flex-wrap items-end gap-3 border-t border-line pt-4">
          <div>
            <label className="label" htmlFor="wholesale-category">Category</label>
            <select id="wholesale-category" name="categoryId" className="input" defaultValue={sp.categoryId ?? ""}>
              <option value="">Any category</option>
              {categories.map((c) => (<option key={c.id} value={c.id}>{c.name}</option>))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="wholesale-brand">Brand</label>
            <select id="wholesale-brand" name="brandId" className="input" defaultValue={sp.brandId ?? ""}>
              <option value="">Any brand</option>
              {brands.map((b) => (<option key={b.id} value={b.id}>{b.name}</option>))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="wholesale-markup">Wholesale = cost + %</label>
            <input id="wholesale-markup" name="markupPercent" className="input" inputMode="decimal" placeholder="e.g. 25" required />
          </div>
          <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" name="onlyMissingWholesale" defaultChecked className="size-4" /> Only where wholesale is missing</label>
          <SubmitButton confirm="Set wholesale prices from cost plus this markup in the chosen category/brand?" pendingLabel="Updating wholesale prices…">Update wholesale</SubmitButton>
        </ActionForm>
        <p className="mt-2 max-w-3xl text-sm text-muted">Wholesale is worked out per variant from its cost price; variants without a cost, or whose cost + markup would meet the retail price, are skipped and reported. Untick “only where missing” to recompute existing wholesale prices too.</p>
        <ActionForm action={bulkAdjustPricesAction} className="mt-4 flex flex-wrap items-end gap-3 border-t border-line pt-4">
          <div>
            <label className="label" htmlFor="adjust-category">Category</label>
            <select id="adjust-category" name="categoryId" className="input" defaultValue={sp.categoryId ?? ""}>
              <option value="">Any category</option>
              {categories.map((c) => (<option key={c.id} value={c.id}>{c.name}</option>))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="adjust-brand">Brand</label>
            <select id="adjust-brand" name="brandId" className="input" defaultValue={sp.brandId ?? ""}>
              <option value="">Any brand</option>
              {brands.map((b) => (<option key={b.id} value={b.id}>{b.name}</option>))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="adjust-percent">Adjust retail by %</label>
            <input id="adjust-percent" name="percentAdjustment" className="input" inputMode="decimal" placeholder="e.g. 10 or -5" required />
          </div>
          <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" name="adjustWholesale" defaultChecked className="size-4" /> Also adjust wholesale</label>
          <SubmitButton confirm="Adjust every priced variant in the chosen category/brand by this percentage?" pendingLabel="Adjusting prices…">Adjust by %</SubmitButton>
        </ActionForm>
        <ActionForm action={publishCompleteDraftsAction} className="mt-4 flex flex-wrap items-end gap-3 border-t border-line pt-4">
          <div>
            <label className="label" htmlFor="publish-complete-category">Category</label>
            <select id="publish-complete-category" name="categoryId" className="input" defaultValue={sp.categoryId ?? ""}>
              <option value="">Any category</option>
              {categories.map((c) => (<option key={c.id} value={c.id}>{c.name}</option>))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="publish-complete-brand">Brand</label>
            <select id="publish-complete-brand" name="brandId" className="input" defaultValue={sp.brandId ?? ""}>
              <option value="">Any brand</option>
              {brands.map((b) => (<option key={b.id} value={b.id}>{b.name}</option>))}
            </select>
          </div>
          <SubmitButton confirm="Publish every complete draft in this scope (priced above ₦1, photographed and described)? Incomplete drafts stay drafts." pendingLabel="Publishing…">Publish complete drafts</SubmitButton>
        </ActionForm>
        <p className="mt-2 max-w-3xl text-sm text-muted">Percentage adjustment moves each variant’s own price (₦1 placeholders are skipped); wholesale scales along and is capped below the new retail. “Publish complete drafts” flips only drafts that are priced, photographed and described — half-finished imports stay safely in drafts.</p>
      </section>
      <section className="card mb-5 p-4" aria-labelledby="attach-images-h" data-testid="attach-images-panel">
        <h2 id="attach-images-h" className="font-semibold">Attach photos by SKU + URL list</h2>
        <p className="mt-1 max-w-3xl text-sm text-muted">
          Paste one “SKU, image URL” per line (from a spreadsheet) to fill products that have no photo yet — work
          through the “Without an image” filter above, copy its SKUs, and paste the list here. Products that already
          have a photo are left unchanged; unknown SKUs are reported back.
        </p>
        <ActionForm action={attachImagesBySkuAction} className="mt-3 flex flex-wrap items-end gap-3" resetOnSuccess>
          <textarea name="pairs" rows={4} className="input w-full max-w-xl font-mono text-xs" placeholder={"AUR-BAT-000123, https://example.com/photo.jpg\nAUR-SCR-000045, https://example.com/other.jpg"} aria-label="SKU and image URL list" data-testid="attach-pairs" />
          <SubmitButton confirm="Attach these photos to the matching products that have no image yet?" pendingLabel="Attaching photos…">Attach photos</SubmitButton>
        </ActionForm>
      </section>
      <p className="mb-3 max-w-3xl text-sm text-muted">
        Click a column heading to sort (click again to reverse) — sorting by Available brings low-stock items to the
        top. Quantity and price can be corrected right in the table (quantity applies to the main variant, price to
        single-variant products), and low-stock items are highlighted. Filter by “Without an image” to find products
        still needing a photo; the count above shows how many there are. The “Catalogue complete” dropdown opens the
        data-quality queues (no description, live-but-unbuyable, no device compatibility, no wholesale price, stale
        prices) — save any view you reuse with the Views row above. Tick products and use the toolbar for bulk
        actions (publish, archive, set price, move category, restock the main variant, or write descriptions);
        amber notes under prices flag likely pricing mistakes (below cost, or far from the category’s typical price).
      </p>
      <ActionForm action={bulkProductsAction} id="bulk-products-form" className="card mb-4 flex flex-wrap items-end gap-2 p-3" data-testid="bulk-products-toolbar">
        <input type="hidden" name="scopeStatus" value={effectiveStatus ?? ""} />
        <input type="hidden" name="scopeCategoryId" value={sp.categoryId ?? ""} />
        <input type="hidden" name="scopeBrandId" value={sp.brandId ?? ""} />
        <span className="pb-1 text-sm font-medium">Tick products below, then:</span>
        <SubmitButton name="op" value="ACTIVE" className="btn-outline btn-sm" confirm="Publish the ticked products?">Publish</SubmitButton>
        <SubmitButton name="op" value="DRAFT" className="btn-ghost btn-sm">Move to drafts</SubmitButton>
        <SubmitButton name="op" value="ARCHIVED" className="btn-ghost btn-sm" confirm="Archive the ticked products? They will disappear from the shop.">Archive</SubmitButton>
        <span className="flex items-center gap-1">
          <input type="text" name="retailPrice" inputMode="decimal" placeholder="New price (₦)" aria-label="New retail price for ticked products" className="input w-32 py-1" />
          <SubmitButton name="op" value="SET_PRICE" className="btn-outline btn-sm" confirm="Set this price on every variant of the ticked products?">Set price</SubmitButton>
        </span>
        <span className="flex items-center gap-1">
          <select name="categoryId" aria-label="Category for ticked products" className="input w-auto py-1" defaultValue="" data-testid="bulk-category">
            <option value="" disabled>Move to category…</option>
            {categories.map((c) => (<option key={c.id} value={c.id}>{c.name}</option>))}
          </select>
          <SubmitButton name="op" value="SET_CATEGORY" className="btn-outline btn-sm">Move</SubmitButton>
        </span>
        <span className="flex items-center gap-1">
          <input type="number" name="restockQuantity" min="0" step="1" placeholder="Qty" aria-label="Restock quantity for ticked products" className="input w-20 py-1" data-testid="bulk-restock-quantity" />
          <SubmitButton name="op" value="RESTOCK" className="btn-outline btn-sm" confirm="Set the main variant's stock to this quantity for every ticked product?">Restock to</SubmitButton>
        </span>
        <SubmitButton name="op" value="GENERATE_DESCRIPTIONS" className="btn-outline btn-sm" confirm="Write descriptions for the ticked products (or, if none are ticked, for up to 100 products without a description in the current scope)? Products that already have a description are never overwritten.">Write descriptions</SubmitButton>
      </ActionForm>
      {noDescription ? (
        <p className="mb-3 max-w-3xl text-sm text-muted" data-testid="no-description-hint">
          These live products show with empty descriptions. Tick the ones to fill, or press “Write descriptions” with
          nothing ticked to fill up to 100 in this scope — copy is written from each product’s own facts (AI when
          configured, otherwise the template writer); review the result here, then adjust on the product page if needed.
        </p>
      ) : null}
      <div className="panel overflow-x-auto table-scroll" tabIndex={0}>
        <table className="table">
          <thead><tr><th><span className="sr-only">Select</span></th>{sortHeader("Product", "name")}{sortHeader("Status", "status")}{sortHeader("Retail from", "price", "text-right")}<th className="text-right">Wholesale from</th>{sortHeader("Available", "stock", "text-right")}{sortHeader("Sold", "sales", "text-right")}<th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {res.rows.map((p) => (
              <tr key={p.id} data-testid="admin-product-row">
                <td><input type="checkbox" form="bulk-products-form" name="productId" value={p.id} aria-label={`Select ${p.name}`} className="size-4" data-testid="row-select" /></td>
                <td>
                  <Link href={`/admin/products/${p.id}`} className="flex items-center gap-3 hover:text-gold-bright">
                    <span className="relative size-10 shrink-0 overflow-hidden rounded-md bg-card"><ProductImage src={p.image} alt="" sizes="40px" /></span>
                    <span className="min-w-0"><span className="block max-w-xs truncate font-medium">{p.name}</span><span className="block text-xs text-faint">{p.category}{p.brand ? ` · ${p.brand}` : ""}{p.subBrand ? ` / ${p.subBrand}` : ""} · <span className="font-mono">{p.sku}</span></span>{!p.hasImage ? <span className="mt-0.5 block text-xs font-medium text-amber-600">No image — add one on the product page</span> : null}{p.descriptionBlank ? <span className="mt-0.5 block text-xs font-medium text-amber-600">No description</span> : null}{!p.isUniversal && !p.hasCompat ? <span className="mt-0.5 block text-xs font-medium text-amber-600">No device fit listed</span> : null}{p.staleSince ? <span className="mt-0.5 block text-xs text-faint">Price untouched since {formatDate(p.staleSince)}</span> : null}
                    {p.variantsList.length ? (
                      <details className="mt-1" data-testid="variant-expander">
                        <summary className="cursor-pointer text-xs font-medium text-gold-bright">{p.variantsList.length} variants — edit each price / quantity</summary>
                        <div className="mt-2 grid gap-1.5">
                          {p.variantsList.map((v) => (
                            <div key={v.variantId} className="flex flex-wrap items-center gap-2 rounded-md border border-line px-2 py-1.5 text-xs">
                              <span className="min-w-0"><span className="font-mono">{v.sku}</span> · {v.name}{v.isDefault ? " · main" : ""}{!v.isActive ? " · inactive" : ""}</span>
                              <span className="tabular-nums text-muted">Wholesale {v.wholesalePrice != null ? formatMoney(v.wholesalePrice) : "—"} · {v.onHand} on hand ({v.reserved} reserved)</span>
                              <ActionForm action={setProductPriceAction} className="ml-auto flex items-center gap-1">
                                <input type="hidden" name="variantId" value={v.variantId} />
                                <input type="text" name="retailPrice" inputMode="decimal" required defaultValue={String(v.retailPrice / 100)} aria-label={`Retail price for ${v.sku}`} className="input w-20 py-0.5 text-right tabular-nums" data-testid="variant-price" />
                                <SubmitButton className="btn-outline btn-sm">Set price</SubmitButton>
                              </ActionForm>
                              <ActionForm action={setProductQuantityAction} className="flex items-center gap-1">
                                <input type="hidden" name="variantId" value={v.variantId} />
                                <input type="number" name="quantity" min="0" step="1" required defaultValue={v.onHand} aria-label={`Quantity for ${v.sku}`} className="input w-16 py-0.5 text-right tabular-nums" data-testid="variant-quantity" />
                                <SubmitButton className="btn-outline btn-sm">Set qty</SubmitButton>
                              </ActionForm>
                            </div>
                          ))}
                        </div>
                      </details>
                    ) : null}</span>
                  </Link>
                </td>
                <td><StatusBadge status={p.status} />{p.isDemo ? <span className="badge ml-1">Demo</span> : null}</td>
                <td className="text-right tabular-nums">
                  {p.minPrice != null ? formatMoney(p.minPrice) : "—"}
                  {p.priceFlags.length ? <span className="mt-0.5 block text-[11px] font-medium text-amber-600">{p.priceFlags.join(" · ")}</span> : null}
                  {p.priceEdit ? (
                    <ActionForm action={setProductPriceAction} className="mt-1 flex items-center justify-end gap-1">
                      <input type="hidden" name="variantId" value={p.priceEdit.variantId} />
                      <input type="text" name="retailPrice" inputMode="decimal" required defaultValue={String(p.priceEdit.retailPrice / 100)} aria-label={`Retail price for ${p.name}`} className="input w-24 py-1 text-right tabular-nums" data-testid="row-price" />
                      <SubmitButton className="btn-outline btn-sm">Set</SubmitButton>
                    </ActionForm>
                  ) : null}
                </td>
                <td className="text-right tabular-nums text-muted">{p.minWholesale != null ? formatMoney(p.minWholesale) : "—"}{p.missingWholesale ? <span className="mt-0.5 block text-[11px] font-medium text-amber-600">Wholesale missing</span> : null}</td>
                <td className="text-right">
                  <span className={`badge ${p.available <= 0 ? "badge-red" : p.isLowStock ? "badge-amber" : ""}`} title={p.isLowStock ? "Low stock" : undefined}>{p.available}</span>
                  {p.quantityEdit ? (
                    <>
                      {p.quantityEdit.multi ? <span className="mt-0.5 block text-[11px] text-faint">main variant</span> : null}
                      <ActionForm action={setProductQuantityAction} className="mt-1 flex items-center justify-end gap-1">
                        <input type="hidden" name="variantId" value={p.quantityEdit.variantId} />
                        <input type="number" name="quantity" min="0" step="1" required defaultValue={p.quantityEdit.quantity} aria-label={`Quantity for ${p.name}`} className="input w-20 py-1 text-right tabular-nums" data-testid="row-quantity" />
                        <SubmitButton className="btn-outline btn-sm">Set</SubmitButton>
                      </ActionForm>
                    </>
                  ) : null}
                </td>
                <td className="text-right tabular-nums text-muted">{p.soldCount}</td>
                <td>
                  <div className="flex justify-end gap-1">
                    <Link href={`/products/${p.slug}?preview=1`} target="_blank" rel="noreferrer" className="btn btn-ghost btn-sm">Preview</Link>
                    <ActionForm action={productStatusAction} className="flex justify-end gap-1">
                      <input type="hidden" name="id" value={p.id} />
                      {p.status !== "ACTIVE" ? <SubmitButton name="status" value="ACTIVE" className="btn-outline btn-sm">Publish</SubmitButton> : <SubmitButton name="status" value="ARCHIVED" className="btn-ghost btn-sm">Archive</SubmitButton>}
                    </ActionForm>
                  </div>
                </td>
              </tr>
            ))}
            {!res.rows.length ? <tr><td colSpan={8} className="py-10 text-center text-muted">{needsPrice ? "No ₦1 placeholder drafts — that backlog is cleared." : deadStock ? "No dead stock." : noDescription ? "Every live product has a description." : outOfStock ? "Every live product is buyable — nothing at 0 stock." : noCompat ? "Every live part lists its device fit (or is universal)." : noWholesale ? "Every live priced product has a wholesale price." : stalePrice ? "No prices older than 90 days." : noImage ? "Every product has an image." : "No products match."}</td></tr> : null}
          </tbody>
        </table>
      </div>
      <div className="mt-5"><Pagination page={res.page} pageCount={res.pageCount} hrefFor={href} /></div>
    </>
  );
}
