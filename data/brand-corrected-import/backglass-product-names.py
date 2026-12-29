#!/usr/bin/env python3
"""Backglass product names carry the colour (owner instruction, Dec 2026).

Product := "{Phone Model} - {Color}" for every Backglass row (304 rows:
one per model x colour x Half/Complete). The owner chose colour-only in
the name; Half/Complete remains in the Description (All/split sheets)
and in the Type column (Backglass_iPhone sheet), so the Half and
Complete rows for a colour share a product name and are told apart by
SKU + Description. Applied to All_763_importable, the Backglass split
and Backglass_iPhone. Colour source: the Backglass_iPhone Color column,
cross-checked against iphone-backglass.csv (model, color, glassType).
SKUs/prices/images untouched. rename-products.py and build-backglass.py
patched so the rule survives future builds/reruns.
Usage: python3 backglass-product-names.py [--dry-run]
"""
import csv, sys
import openpyxl

DRY = "--dry-run" in sys.argv
XL = "data/brand-corrected-import/Brand-Corrected-Price-List.xlsx"
BASE = "data/brand-corrected-import"

csvrows = list(csv.DictReader(open(f"{BASE}/iphone-backglass.csv", encoding="utf-8")))
csvset = {(r["phoneModel"], r["color"], r["glassType"]) for r in csvrows}
print(f"CSV rows: {len(csvrows)}")

wb = openpyxl.load_workbook(XL)

# SKU -> (model, color, type) from the Backglass_iPhone sheet itself
bip = wb["Backglass_iPhone"]
sku_map = {}
for row in bip.iter_rows(min_row=2, values_only=True):
    if row[3]:
        sku_map[row[3]] = (row[0], row[1], row[2])
    assert row[1] and str(row[1]).strip(), f"blank colour in Backglass_iPhone: {row}"
missing = [(s, v) for s, v in sku_map.items() if v not in csvset]
print(f"Backglass_iPhone SKUs mapped: {len(sku_map)}; not in CSV: {len(missing)}")
assert len(sku_map) == 304 and not missing, missing[:5]

def new_name(sku):
    model, color, _ = sku_map[sku]
    return f"{model} - {color}"

# Backglass_iPhone: Product is column E (5), SKU column D (4)
n = 0
for row in bip.iter_rows(min_row=2, max_col=5):
    cell = row[4]
    target = new_name(row[3].value)
    if cell.value != target:
        n += 1
        if not DRY:
            cell.value = target
print(f"Backglass_iPhone: {n} names updated")

# Backglass split + All: Product col 1, SKU col 2 (All: Category col 3 == Backglass)
for sn in ["Backglass", "All_763_importable"]:
    ws = wb[sn]
    n = checked = 0
    unknown = []
    for row in ws.iter_rows(min_row=2, max_col=3):
        sku = row[1].value
        if not sku:
            continue
        if sn == "All_763_importable" and row[2].value != "Backglass":
            continue
        checked += 1
        if sku not in sku_map:
            unknown.append(sku)
            continue
        target = new_name(sku)
        if row[0].value != target:
            n += 1
            if not DRY:
                row[0].value = target
    print(f"{sn}: {checked} Backglass rows checked, {n} names updated, unknown SKUs {unknown}")
    assert checked == 304 and not unknown

print(f"{'DRY RUN - not saved' if DRY else 'saving'}")
if not DRY:
    wb.save(XL)
    print("Saved", XL)
