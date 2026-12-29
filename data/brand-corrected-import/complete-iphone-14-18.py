#!/usr/bin/env python3
"""Complete iPhone 14-18 for all categories (owner instruction, Dec 2026).

Batteries (34 products, 36/36) and Backglass (304, 34/36 - aluminium
7/7 Plus uncovered) were already completed. This script fills the gaps:
1. Screens: +20 rows (Screens_iPhone sheet + Added_iPhone mirror + All),
   representative A-numbers from Apple Support "Identify your iPhone
   model" (retrieved Dec 2026); also updates iphone-models.csv codes.
   NG prices only where an aftermarket PhoneXperts listing was found
   (iPhone 14 incell LCD NGN61,000; 14 Pro Max JK Hard OLED NGN61,300 -
   GX Hard OLED variant NGN70,400 also listed, noted).
2. Charging boards + power/volume flex: +20/+20 gap rows in
   Added_iPhone (+ All + Charging_boards/Power_volume_flex splits),
   blank prices, mirroring the existing Added_iPhone templates.
3. Back Covers: new Back_Covers_iPhone sheet, +20 rows (14-18 only;
   overlaps Backglass Complete concept - flagged in Notes) + All +
   Back_Covers split + Summary row.
Product names follow the Dec 2026 renaming rule (iPhone is not exempt:
Product = Phone Model). Summary iPhone counts recomputed from All.
Image URLs stay blank for the new rows (Screens/Backglass image phases
pending). Workbook only, DRAFT, stock 0.
"""
import csv, re
from copy import copy
import openpyxl
from openpyxl.utils import get_column_letter

XL = "data/brand-corrected-import/Brand-Corrected-Price-List.xlsx"
BASE = "data/brand-corrected-import"
APPLE = "https://support.apple.com/en-us/108044"

# model, representative A-number, other variants, price, basis, url, extra note
MODELS = [
 ("iPhone 14", "A2649", "A2881/A2882/A2883/A2884", 61000,
  "PhoneXperts NG listing (incell LCD aftermarket grade)",
  "https://phonexperts.ng/product-category/repair-spare-parts/iphone-14-parts/", ""),
 ("iPhone 14 Plus", "A2632", "A2885/A2886/A2887/A2888", None, "", "", ""),
 ("iPhone 14 Pro", "A2650", "A2889/A2890/A2891/A2892", None, "", "", ""),
 ("iPhone 14 Pro Max", "A2651", "A2893/A2894/A2895/A2896", 61300,
  "PhoneXperts NG listing (JK Hard OLED aftermarket grade)",
  "https://phonexperts.ng/product/gx-hard-oled-screen-for-iphone-14-pro-max/",
  "GX Hard OLED variant also listed at NGN70,400 on same seller - reconfirm grade/price."),
 ("iPhone 15", "A2846", "A3089/A3090/A3092", None, "", "", ""),
 ("iPhone 15 Plus", "A2847", "A3093/A3094/A3096", None, "", "", ""),
 ("iPhone 15 Pro", "A2848", "A3101/A3102/A3104", None, "", "", ""),
 ("iPhone 15 Pro Max", "A2849", "A3105/A3106/A3108", None, "", "", ""),
 ("iPhone 16", "A3081", "A3286/A3287/A3288", None, "", "", ""),
 ("iPhone 16 Plus", "A3082", "A3289/A3290/A3291", None, "", "", ""),
 ("iPhone 16 Pro", "A3083", "A3292/A3293/A3294", None, "", "", ""),
 ("iPhone 16 Pro Max", "A3084", "A3295/A3296/A3297", None, "", "", ""),
 ("iPhone 16e", "A3212", "A3408/A3409/A3410", None, "", "", ""),
 ("iPhone 17", "A3258", "A3519/A3520/A3521", None, "", "", ""),
 ("iPhone Air", "A3260", "A3516/A3517/A3518", None, "", "", ""),
 ("iPhone 17 Pro", "A3256", "A3522/A3523/A3524", None, "", "", ""),
 ("iPhone 17 Pro Max", "A3257", "A3525/A3526/A3527", None, "", "", ""),
 ("iPhone 17e", "A3575", "A3634/A3635", None, "", "", ""),
 ("iPhone 18 Pro", "A3472", "A3713/A3714/A3715", None, "", "", ""),
 ("iPhone 18 Pro Max", "A3473", "A3716/A3717/A3718", None, "", "", ""),
]
DEF_BASIS = "Nigeria price not found in listings checked (Dec 2026) - check supplier"
def status_text(others):
    return (f"representative A-number (also exist: {others}) - Apple Support "
            f"'Identify your iPhone model' retrieved Dec 2026 ({APPLE}); confirm variant before ordering")

# ---- update iphone-models.csv ----
mpath = f"{BASE}/iphone-models.csv"
mrows = list(csv.DictReader(open(mpath, encoding="utf-8")))
by_model = {r["phoneModel"]: r for r in mrows}
for model, rep, others, *_ in MODELS:
    assert model in by_model, model
    by_model[model]["screenModelCode"] = rep
    by_model[model]["codeStatus"] = status_text(others)
with open(mpath, "w", encoding="utf-8", newline="") as f:
    w = csv.DictWriter(f, fieldnames=list(mrows[0].keys())); w.writeheader(); w.writerows(mrows)
print("iphone-models.csv updated for", len(MODELS), "models")

wb = openpyxl.load_workbook(XL)
allws = wb["All_763_importable"]

def maxsku(pfx):
    mx = 0
    for row in allws.iter_rows(min_row=2, max_col=2, values_only=True):
        m = re.match(pfx + r"-(\d+)$", row[1] or "")
        if m: mx = max(mx, int(m.group(1)))
    return mx

def style_header(ws, values, src_row_cells):
    for j, h in enumerate(values, 1):
        c = ws.cell(row=1, column=j, value=h); s = src_row_cells[j - 1]
        c.font = copy(s.font); c.fill = copy(s.fill); c.alignment = copy(s.alignment); c.border = copy(s.border)

def append_with_style(ws, vals_list, tmpl_row=2, price_cols=(6, 7, 8, 9)):
    start = ws.max_row + 1
    for i, vals in enumerate(vals_list):
        rr = start + i
        for j, v in enumerate(vals, 1):
            cell = ws.cell(row=rr, column=j, value=v)
            t = ws.cell(row=tmpl_row, column=j)
            cell.font = copy(t.font); cell.fill = copy(t.fill); cell.alignment = copy(t.alignment); cell.border = copy(t.border)
            if j in price_cols and v: cell.number_format = '#,##0'
    return start

def all_vals(product, sku, cat, model, price, basis, url, notes):
    desc = ""
    if cat == "Screens & Displays":
        desc = f"Screen display for {model}. Nigeria price: {basis}." + (f" Source: {url}." if url else "") + (f" {notes}" if notes else "")
    elif cat == "Charging Ports & Flex":
        desc = notes
    elif cat == "Power & Volume Flex":
        desc = notes
    elif cat == "Back Covers":
        desc = (f"Back Cover (rear panel / battery cover) for {model}. Confirm colour with supplier "
                f"(stocked colours vary by listing; lens/frame inclusion varies by variant). "
                f"Nigeria price: {basis}. {notes}").strip()
    return [product, sku, cat, "iPhone", model, price,
            (price * 100 if price else None), None, None, 0, 5, "DRAFT", desc.strip(), model, None]

next_scr, next_brd, next_pwr, next_bcv = maxsku("AUR-SCR") + 1, maxsku("AUR-BRD") + 1, maxsku("AUR-PWR") + 1, maxsku("AUR-BCV") + 1
print(f"Next SKUs: SCR-{next_scr} BRD-{next_brd} PWR-{next_pwr} BCV-{next_bcv}")

scr_ws = wb["Screens_iPhone"]
add_ws = wb["Added_iPhone"]
scr_rows, added_scr_rows, board_rows, power_rows, bc_rows = [], [], [], [], []
for model, rep, others, price, basis, url, extra in MODELS:
    st = status_text(others)
    b = basis if price else DEF_BASIS
    sku = f"AUR-SCR-{next_scr:04d}"; next_scr += 1
    scr_notes = ("Added Dec 2026 (14-18 completion). " + extra).strip()
    scr_rows.append(["iPhone numbered", model, rep, st, sku, model, "Screens & Displays", "iPhone",
                     price, b, url or None, scr_notes or None])
    added_scr_rows.append(all_vals(model, sku, "Screens & Displays", model, price, b, url, extra))
    bsku = f"AUR-BRD-{next_brd:04d}"; next_brd += 1
    bdesc = (f"ADDED Dec 2026 (coverage gap, 14-18 completion): downboard (charging board) for {model} ({rep}) "
             f"— no supplier product/price yet; price needed before import/stocking. Code status: {st}")
    board_rows.append(all_vals(model, bsku, "Charging Ports & Flex", model, None, DEF_BASIS, "", bdesc))
    psku = f"AUR-PWR-{next_pwr:04d}"; next_pwr += 1
    pdesc = (f"ADDED Dec 2026 (coverage gap, 14-18 completion): power & volume flex for {model} ({rep}) "
             f"— no supplier product/price yet; price needed before import/stocking. Code status: {st}")
    power_rows.append(all_vals(model, psku, "Power & Volume Flex", model, None, DEF_BASIS, "", pdesc))
    vsku = f"AUR-BCV-{next_bcv:04d}"; next_bcv += 1
    bc_notes = ("One row per model (owner-confirmed design). Confirm colour and lens/frame variant with supplier "
                "before ordering. iPhone 14-18 completion Dec 2026; overlaps Backglass Complete concept "
                "(rear housing assembly) - Backglass_iPhone sheet remains the detailed per-colour listing.")
    bc_rows.append(dict(model=model, sku=vsku, vals=all_vals(model, vsku, "Back Covers", model, None, DEF_BASIS, "", bc_notes), notes=bc_notes))

append_with_style(scr_ws, scr_rows, tmpl_row=2, price_cols=(9,))
scr_ws.auto_filter.ref = f"A1:L{scr_ws.max_row}"
append_with_style(add_ws, board_rows + power_rows + added_scr_rows, tmpl_row=2)
add_ws.auto_filter.ref = f"A1:O{add_ws.max_row}"

# Back_Covers_iPhone sheet (insert after Added_iPhone)
anchor_idx = wb.sheetnames.index("Added_iPhone")
bcws = wb.create_sheet("Back_Covers_iPhone", anchor_idx + 1)
all_hdr = list(allws[1])
brand_hdr_src = list(wb["Back_Covers_Samsung"][1])
style_header(bcws, [c.value for c in brand_hdr_src], brand_hdr_src)
for j, w_ in enumerate([24, 24, 15, 40, 13, 11, 16, 40, 40, 58, 50], 1):
    bcws.column_dimensions[get_column_letter(j)].width = w_
bcws.freeze_panes = "A2"
bc_sheet_rows = [[r["model"], r["model"], r["sku"], r["model"], "Back Covers", "iPhone", None,
                  DEF_BASIS, None, r["notes"], None] for r in bc_rows]
append_with_style(bcws, bc_sheet_rows, tmpl_row=1, price_cols=(7,))
bcws.auto_filter.ref = f"A1:K{bcws.max_row}"

# All + splits
append_with_style(allws, added_scr_rows + board_rows + power_rows + [r["vals"] for r in bc_rows], tmpl_row=2)
allws.auto_filter.ref = f"A1:O{allws.max_row}"
append_with_style(wb["Charging_boards"], board_rows, tmpl_row=2)
wb["Charging_boards"].auto_filter.ref = f"A1:O{wb['Charging_boards'].max_row}"
append_with_style(wb["Power_volume_flex"], power_rows, tmpl_row=2)
wb["Power_volume_flex"].auto_filter.ref = f"A1:O{wb['Power_volume_flex'].max_row}"
append_with_style(wb["Back_Covers"], [r["vals"] for r in bc_rows], tmpl_row=2)
wb["Back_Covers"].auto_filter.ref = f"A1:O{wb['Back_Covers'].max_row}"

# Summary: recompute iPhone counts/prices from All; add Back Covers iPhone row
summ = wb["Summary"]
tmpl2 = list(summ[2])
from collections import defaultdict
groups = defaultdict(list)
for r in allws.iter_rows(min_row=2, values_only=True):
    if r[3] == "iPhone":
        groups[r[2]].append(r[5])
found_bc = None
for row in summ.iter_rows(min_row=2):
    if row[1].value != "iPhone":
        continue
    cat = row[0].value
    if cat in groups:
        prices = [p for p in groups[cat] if p]
        row[2].value = len(groups[cat])
        row[3].value = min(prices) if prices else None
        row[4].value = max(prices) if prices else None
        print("Summary updated", cat, len(groups[cat]), row[3].value, row[4].value)
    if cat == "Back Covers":
        found_bc = row
if not found_bc:
    prices = [p for p in groups["Back Covers"] if p]
    summ.append(["Back Covers", "iPhone", len(groups["Back Covers"]),
                 min(prices) if prices else None, max(prices) if prices else None])
    rr = summ.max_row
    for j, c in enumerate(summ[rr], 1):
        t = tmpl2[j - 1]
        c.font = copy(t.font); c.fill = copy(t.fill); c.alignment = copy(t.alignment); c.border = copy(t.border)
    print("Summary added Back Covers iPhone", len(groups["Back Covers"]))

wb.save(XL)
print(f"Saved. All rows now: {allws.max_row - 1}")
