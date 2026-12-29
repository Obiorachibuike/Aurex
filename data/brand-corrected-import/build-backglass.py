#!/usr/bin/env python3
"""Backglass programme (Dec 2026) — category "Backglass", iPhone first.
Design (owner-confirmed): ONE product row per phone model x color x type.
Colors are separate products; "Half" (glass panel only, incl. big-hole
no-disassembly covers) and "Complete" (rear housing assembly - glass fitted
to frame) are separate products. Nigeria price where found in listings
(blank otherwise, never invented); workbook only, DRAFT, stock 0.
For each brand:
1. Backglass_<Brand> sheet from <brand>-backglass.csv
   (phoneModel, color, glassType, priceNGN, priceBasis, sourceUrl, notes).
   phoneModel is validated against the brand's master model list
   (<brand>-models.csv); rows for non-master models are skipped + reported.
2. Rows mirrored into All_763_importable (Category "Backglass") and into the
   Backglass split sheet. Summary row appended/updated. SKU prefix AUR-BGL-####.
Coverage = master models with >=1 backglass row / master total (models with
no glass back, e.g. aluminium iPhones, listed as uncovered-with-reason).
NOT idempotent in create mode — guard aborts if the Backglass_<Brand> sheet
exists. Use --append to add only rows not already present (extension waves).
Usage: python3 build-backglass.py <iphone> [--append]
"""
import csv, re, sys
from copy import copy
import openpyxl
from openpyxl.utils import get_column_letter

brandkey = sys.argv[1]
APPEND = "--append" in sys.argv[2:]
XL = "data/brand-corrected-import/Brand-Corrected-Price-List.xlsx"
BASE = "data/brand-corrected-import"
CAT = "Backglass"
PFX = "AUR-BGL"

CFG = {
 "iphone": dict(BRAND="iPhone", MODELS=f"{BASE}/iphone-models.csv", BGL=f"{BASE}/iphone-backglass.csv",
                strip=["iphone "]),
}
cfg = CFG[brandkey]; BRAND = cfg["BRAND"]

def norm(pm):
    p = (pm or "").strip().lower()
    changed = True
    while changed:
        changed = False
        for pre in cfg["strip"]:
            if p.startswith(pre):
                p = p[len(pre):].strip(); changed = True
    return re.sub(r"\s+", " ", p.replace("-", " ").replace("/", " ").replace("(", " ").replace(")", " ")).strip()

masters = list(csv.DictReader(open(cfg["MODELS"], encoding="utf-8")))
master_by_norm = {norm(r["phoneModel"]): r["phoneModel"] for r in masters}
bgls = list(csv.DictReader(open(cfg["BGL"], encoding="utf-8")))

TYPE_DEF = {
 "Half": "glass panel only (incl. big-hole no-disassembly covers; bonded-glass models may need laser removal)",
 "Complete": "rear housing assembly - glass fitted to frame (small-parts/coil/lens inclusion varies by supplier - confirm checklist)",
}

candidates = []
for b in bgls:
    model = master_by_norm.get(norm(b["phoneModel"]))
    if not model:
        print(f"  SKIP {b['phoneModel']}/{b['color']}/{b['glassType']}: not in {BRAND} master")
        continue
    price = int(b["priceNGN"]) if (b["priceNGN"] or "").strip() else None
    basis = (b["priceBasis"] or "").strip()
    if not price and not basis:
        basis = "Nigeria price not found in listings checked (Dec 2026) - check supplier"
    candidates.append(dict(model=model, color=(b["color"] or "").strip(), gtype=(b["glassType"] or "").strip(),
                           price=price, basis=basis, url=(b["sourceUrl"] or "").strip(),
                           notes=(b["notes"] or "").strip()))

wb = openpyxl.load_workbook(XL)
sheet_name = f"Backglass_{BRAND}"
sheet_exists = sheet_name in wb.sheetnames
if sheet_exists and not APPEND:
    raise SystemExit(f"{sheet_name} already exists - use --append for extension waves; aborting.")

allws = wb["All_763_importable"]
def maxsku(pfx, ws):
    mx = 0
    for row in ws.iter_rows(min_row=2, max_col=2, values_only=True):
        m = re.match(pfx + r"-(\d+)$", row[1] or "")
        if m: mx = max(mx, int(m.group(1)))
    return mx

hdr_src = allws[1]
def style_header(ws, values):
    for j, h in enumerate(values, 1):
        c = ws.cell(row=1, column=j, value=h); s = hdr_src[j - 1]
        c.font = copy(s.font); c.fill = copy(s.fill); c.alignment = copy(s.alignment); c.border = copy(s.border)

def write_brand_rows(ws, rows_, start_row):
    for i, r in enumerate(rows_):
        vals = [r["model"], r["color"], r["gtype"], r["sku"], r["product"],
                CAT, BRAND, r["price"], r["basis"], r["url"], r["notes"]]
        for j, v in enumerate(vals, 1):
            cell = ws.cell(row=start_row + i, column=j, value=v)
            t = ws.cell(row=2, column=j)
            cell.font = copy(t.font); cell.fill = copy(t.fill); cell.alignment = copy(t.alignment)
            cell.border = copy(t.border)
            if j == 8 and v: cell.number_format = '#,##0'
    ws.auto_filter.ref = f"A1:K{ws.max_row}"

if sheet_exists:
    ws = wb[sheet_name]
    existing = {(r[0], r[1], r[2]) for r in ws.iter_rows(min_row=2, values_only=True) if r[0]}
    rows = [r for r in candidates if (r["model"], r["color"], r["gtype"]) not in existing]
    print(f"APPEND mode: {len(existing)} rows present; {len(candidates) - len(rows)} already present; adding {len(rows)} new")
    if not rows:
        print("Nothing to add; workbook unchanged.")
        sys.exit(0)
    start_row = ws.max_row + 1
else:
    rows = candidates
    anchor = f"Added_{BRAND}" if f"Added_{BRAND}" in wb.sheetnames else f"Screens_{BRAND}"
    ws = wb.create_sheet(sheet_name, wb.sheetnames.index(anchor) + 1)
    style_header(ws, ["Phone Model", "Color", "Type", "Proposed SKU", "Product",
                      "Category", "Brand", "Nigeria price (NGN)", "Price basis / source", "Source URL", "Notes"])
    for j, w_ in enumerate([18, 16, 11, 15, 44, 12, 11, 17, 42, 42, 58], 1):
        ws.column_dimensions[get_column_letter(j)].width = w_
    ws.freeze_panes = "A2"
    start_row = 2

maxBGL = maxsku(PFX, allws)
for i, r in enumerate(rows):
    r["sku"] = f"{PFX}-{maxBGL + 1 + i:04d}"
    r["product"] = f"{r['model']} - {r['color']}"  # owner rule Dec 2026: Backglass names carry colour; Half/Complete stays in Description/Type
write_brand_rows(ws, rows, start_row)

def all_vals(r):
    desc = (f"Backglass ({r['gtype']}): {TYPE_DEF.get(r['gtype'], '')}. Color: {r['color']} "
            f"(match frame color; shade names vary by seller/generation - confirm). "
            f"Nigeria price: {r['basis']}. Source: {r['url']}. {r['notes']}").strip()
    return [r["product"], r["sku"], CAT, BRAND, r["model"],
            r["price"], (r["price"] * 100 if r["price"] else None), None, None, 0, 5, "DRAFT", desc, r["model"]]

if "Backglass" in wb.sheetnames:
    bws = wb["Backglass"]
else:
    place_after = "Batteries" if "Batteries" in wb.sheetnames else "Power_volume_flex"
    bws = wb.create_sheet("Backglass", wb.sheetnames.index(place_after) + 1)
    style_header(bws, [c.value for c in allws[1]])
    for j, w_ in enumerate([44, 16, 14, 11, 24, 14, 14, 14, 14, 8, 12, 10, 70, 60], 1):
        bws.column_dimensions[get_column_letter(j)].width = w_
    bws.freeze_panes = "A2"

def append_rows(sheet, vals_list, tmpl_row=2):
    start = sheet.max_row + 1
    for i, vals in enumerate(vals_list):
        rr = start + i
        for j, v in enumerate(vals, 1):
            cell = sheet.cell(row=rr, column=j, value=v)
            t = sheet.cell(row=tmpl_row, column=j)
            cell.font = copy(t.font); cell.fill = copy(t.fill); cell.alignment = copy(t.alignment)
            cell.border = copy(t.border)
            if j in (6, 7, 8, 9) and v: cell.number_format = '#,##0'
    sheet.auto_filter.ref = f"A1:N{sheet.max_row}"
    return start

vals_list = [all_vals(r) for r in rows]
append_rows(allws, vals_list)
append_rows(bws, vals_list, tmpl_row=2 if bws.max_row >= 2 else 1)

# ---------- Summary (append or update) ----------
summ = wb["Summary"]
tmpl2 = list(summ[2])
all_prices = [r[7] for r in ws.iter_rows(min_row=2, values_only=True) if r[6] == BRAND and r[7]]
brand_count = sum(1 for r in ws.iter_rows(min_row=2, values_only=True) if r[6] == BRAND)
found = None
for row in summ.iter_rows(min_row=2):
    if row[0].value == CAT and row[1].value == BRAND: found = row; break
if found:
    found[2].value = brand_count
    found[3].value = min(all_prices) if all_prices else None
    found[4].value = max(all_prices) if all_prices else None
else:
    summ.append([CAT, BRAND, brand_count,
                 min(all_prices) if all_prices else None,
                 max(all_prices) if all_prices else None])
    rr = summ.max_row
    for j, c in enumerate(summ[rr], 1):
        t = tmpl2[j - 1]
        c.font = copy(t.font); c.fill = copy(t.fill); c.alignment = copy(t.alignment); c.border = copy(t.border)

wb.save(XL)

covered = {r[0] for r in ws.iter_rows(min_row=2, values_only=True) if r[0]}
uncovered = [r["phoneModel"] for r in masters if r["phoneModel"] not in covered]
total_priced = sum(1 for r in ws.iter_rows(min_row=2, values_only=True) if r[6] == BRAND and r[7])
print(f"{BRAND} backglass total now: {brand_count} products (priced: {total_priced}); "
      f"master coverage {len(covered)}/{len(masters)} models; uncovered={uncovered}")
with open(f"{BASE}/{brandkey}-backglass-coverage.txt", "w", encoding="utf-8") as f:
    f.write(f"{BRAND} backglass programme coverage (Dec 2026)\n")
    f.write(f"Backglass products: {brand_count} (priced: {total_priced})\n")
    f.write(f"Master models covered: {len(covered)}/{len(masters)}\n\n")
    f.write("Covered models:\n" + "\n".join(sorted(covered)) + "\n\n")
    f.write("Uncovered models (no glass back / no rows):\n" + "\n".join(uncovered) + "\n")

print(f"Saved {BRAND}. Added {len(rows)} rows ({PFX}-{maxBGL+1:04d}..{maxBGL+len(rows):04d}); All rows now: {allws.max_row - 1}")
