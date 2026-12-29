#!/usr/bin/env python3
"""Product renaming (owner instruction, Dec 2026): for ALL categories and
ALL brands EXCEPT Tecno and Infinix, the Product name is set to exactly the
Phone Model. Tecno/Infinix products keep their current full names
(e.g. "Tecno Spark 10 Pro Back Cover", "Infinix Hot 40 Screen Display ...").
Applied workbook-wide: All_763_importable, every split sheet, every
Screens_<Brand> / Batteries_<Brand> / Back_Covers_<Brand> sheet,
Backglass_iPhone, Added_* product sheets and Needs_price. Meta sheets
(README, Manifest, Summary, Coverage_Check) are skipped. On Batteries_*
sheets (no Phone Model column) the first compatible model is used.
SKUs, categories, prices, descriptions and images are untouched - note
many products will now share a name (variants of one model); the SKU
remains unique and the Description still carries the part detail.
Exception (owner, Dec 2026): Backglass-category rows keep colour names
("{Phone Model} - {Color}"); Half/Complete stays in the Description.
See backglass-product-names.py.
Usage: python3 rename-products.py [--dry-run]
"""
import sys
import openpyxl

DRY = "--dry-run" in sys.argv
XL = "data/brand-corrected-import/Brand-Corrected-Price-List.xlsx"
EXEMPT = {"Tecno", "Infinix"}
SKIP_SHEETS = {"README", "Manifest", "Summary", "Coverage_Check"}

wb = openpyxl.load_workbook(XL)
total = 0
brands_seen = set()
per_sheet = []
for sn in wb.sheetnames:
    if sn in SKIP_SHEETS:
        continue
    ws = wb[sn]
    hdr_row = pcol = bcol = mcol = ccol = None
    for r in range(1, 9):
        vals = [c.value for c in ws[r]]
        if "Product" in vals and "Brand" in vals and ("Phone Model" in vals or "Compatible models" in vals):
            hdr_row = r
            pcol = vals.index("Product") + 1
            bcol = vals.index("Brand") + 1
            mcol = (vals.index("Phone Model") if "Phone Model" in vals else vals.index("Compatible models")) + 1
            ccol = (vals.index("Category") + 1) if "Category" in vals else None
            break
    if hdr_row is None:
        print(f"{sn}: no product header found - skipped")
        continue
    changed = 0
    cols = [pcol, bcol, mcol] + ([ccol] if ccol else [])
    lcol, rcol = min(cols), max(cols)
    for row in ws.iter_rows(min_row=hdr_row + 1, min_col=lcol, max_col=rcol):
        brand = row[bcol - lcol].value
        if brand:
            brands_seen.add(str(brand))
        if not brand or str(brand) in EXEMPT or str(brand) == "Brand":
            continue  # blank, exempt brand, or a repeated section header row
        if ccol and str(row[ccol - lcol].value or "") == "Backglass":
            continue  # Backglass names carry the colour (owner rule, Dec 2026)
        model = row[mcol - lcol].value
        if not model:
            continue
        target = str(model).split(",")[0].strip()
        cell = ws.cell(row=row[0].row, column=pcol)
        if cell.value != target:
            changed += 1
            if not DRY:
                cell.value = target
    per_sheet.append((sn, changed))
    total += changed
    print(f"{sn}: renamed {changed}")

print(f"TOTAL renamed: {total} ({'DRY RUN - not saved' if DRY else 'saving'})")
print("Brands encountered:", sorted(brands_seen))
if not DRY:
    wb.save(XL)
    print("Saved", XL)
