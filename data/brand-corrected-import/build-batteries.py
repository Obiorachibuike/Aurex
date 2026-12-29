#!/usr/bin/env python3
"""Batteries programme (Dec 2026) — volume brands first (owner-confirmed):
Tecno, Infinix, Itel, Samsung, Redmi, Xiaomi (incl. POCO), OPPO.
Design (owner-confirmed): ONE product row per battery code (how batteries are
stocked/sold), compatible phone models listed; Nigeria price where found in
listings (blank otherwise, never invented); workbook only, DRAFT, stock 0.
For each brand:
1. Batteries_<Brand> sheet from <brand>-batteries.csv (batteryCode, capacity,
   compatibleModels as listed by sellers, price/basis/source, notes).
   Compatible names are matched to the brand's master model list
   (<brand>-models.csv phoneModels); unmatched names are reported + noted.
2. Battery rows mirrored into All_763_importable (Category "Batteries",
   Phone Model = first compatible model, Compatible models column filled)
   and into the Batteries split sheet. Summary row appended.
Coverage = master models fitted by >=1 battery / master total (printed +
written to <brand>-battery-coverage.txt). NOT idempotent — guard aborts.
Usage: python3 build-batteries.py <brand> [--append]  (wave 1: tecno|infinix|itel|samsung|redmi|xiaomi|oppo;
wave 2 Dec 2026: vivo|huawei|nokia|iphone|realme)
"""
import csv, re, sys
from copy import copy
import openpyxl
from openpyxl.utils import get_column_letter

brandkey = sys.argv[1]
APPEND = "--append" in sys.argv[2:]
XL = "data/brand-corrected-import/Brand-Corrected-Price-List.xlsx"
BASE = "data/brand-corrected-import"
CAT = "Batteries"

CFG = {
 "tecno":   dict(BRAND="Tecno",   MODELS=f"{BASE}/tecno-models.csv",   BATS=f"{BASE}/tecno-batteries.csv",
                 strip=["tecno "], ALIAS={"spark go 2020": "spark go"}),
 "infinix": dict(BRAND="Infinix", MODELS=f"{BASE}/infinix-models.csv", BATS=f"{BASE}/infinix-batteries.csv",
                 strip=["infinix "], ALIAS={}),
 "itel":    dict(BRAND="Itel",    MODELS=f"{BASE}/itel-models.csv",    BATS=f"{BASE}/itel-batteries.csv",
                 strip=["itel "], ALIAS={}),
 "samsung": dict(BRAND="Samsung", MODELS=f"{BASE}/samsung-models.csv", BATS=f"{BASE}/samsung-batteries.csv",
                 strip=["samsung ", "galaxy "], ALIAS={}),
 "redmi":   dict(BRAND="Redmi",   MODELS=f"{BASE}/redmi-models.csv",   BATS=f"{BASE}/redmi-batteries.csv",
                 strip=["xiaomi ", "redmi "], ALIAS={}),
 "xiaomi":  dict(BRAND="Xiaomi",  MODELS=f"{BASE}/xiaomi-models.csv",  BATS=f"{BASE}/xiaomi-batteries.csv",
                 strip=["xiaomi ", "redmi ", "poco ", "pocophone "], ALIAS={}),
 "oppo":    dict(BRAND="OPPO",    MODELS=f"{BASE}/oppo-models.csv",    BATS=f"{BASE}/oppo-batteries.csv",
                 strip=["oppo "], ALIAS={}),
 "vivo":    dict(BRAND="Vivo",    MODELS=f"{BASE}/vivo-models.csv",    BATS=f"{BASE}/vivo-batteries.csv",
                 strip=["vivo "], ALIAS={}),
 "huawei":  dict(BRAND="Huawei",  MODELS=f"{BASE}/huawei-models.csv",  BATS=f"{BASE}/huawei-batteries.csv",
                 strip=["huawei ", "honor "], ALIAS={"y6 ii": "y6ii"}),
 "nokia":   dict(BRAND="Nokia",   MODELS=f"{BASE}/nokia-models.csv",   BATS=f"{BASE}/nokia-batteries.csv",
                 strip=["nokia "], ALIAS={}),
 "iphone":  dict(BRAND="iPhone",  MODELS=f"{BASE}/iphone-models.csv",  BATS=f"{BASE}/iphone-batteries.csv",
                 strip=["iphone "], ALIAS={}),
 "realme":  dict(BRAND="Realme",  MODELS=f"{BASE}/realme-models.csv",  BATS=f"{BASE}/realme-batteries.csv",
                 strip=["realme "], ALIAS={}),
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
    k = re.sub(r"\s+", " ", p.replace("-", " ").replace("/", " ").replace("(", " ").replace(")", " ")).strip()
    k = re.sub(r"\s*\+\s*", "+", k)
    return cfg["ALIAS"].get(k, k)

masters = list(csv.DictReader(open(cfg["MODELS"], encoding="utf-8")))
master_by_norm = {norm(r["phoneModel"]): r["phoneModel"] for r in masters}
bats = list(csv.DictReader(open(cfg["BATS"], encoding="utf-8")))

rows, unmatched_all, covered = [], {}, set()
for b in bats:
    listed = [x.strip() for x in (b["compatibleModels"] or "").split(";") if x.strip()]
    matched, unmatched = [], []
    for name in listed:
        m = master_by_norm.get(norm(name))
        if m and m not in matched: matched.append(m)
        elif not m: unmatched.append(name)
    if unmatched: unmatched_all[b["batteryCode"]] = unmatched
    if not matched:
        print(f"  SKIP {b['batteryCode']}: no master models matched {unmatched}")
        continue
    covered.update(matched)
    price = int(b["priceNGN"]) if (b["priceNGN"] or "").strip() else None
    basis = (b["priceBasis"] or "").strip()
    if not price and not basis:
        basis = "Nigeria price not found in listings checked (Dec 2026) - check supplier"
    cap = (b["capacityMah"] or "").strip()
    notes = (b["notes"] or "").strip()
    if unmatched:
        notes = (notes + " " if notes else "") + f"Also listed by seller (not in {BRAND} master): {', '.join(unmatched)}."
    rows.append(dict(code=b["batteryCode"], cap=cap, models=matched, price=price, basis=basis,
                     url=(b["sourceUrl"] or "").strip(), notes=notes))
uncovered = [r["phoneModel"] for r in masters if r["phoneModel"] not in covered]
print(f"{BRAND} batteries: {len(rows)} products; priced={sum(1 for r in rows if r['price'])}; "
      f"master coverage {len(covered)}/{len(masters)} models; uncovered={len(uncovered)}")

wb = openpyxl.load_workbook(XL)
sheet_exists = f"Batteries_{BRAND}" in wb.sheetnames
if sheet_exists and not APPEND:
    raise SystemExit(f"Batteries_{BRAND} already exists - use --append for extension waves; aborting.")
if sheet_exists:
    _existing_codes = {r[0] for r in wb[f"Batteries_{BRAND}"].iter_rows(min_row=2, values_only=True) if r[0]}
    _before = len(rows)
    rows = [r for r in rows if r["code"] not in _existing_codes]
    print(f"APPEND mode: {_before - len(rows)} battery codes already present; adding {len(rows)} new")
    if not rows:
        print("Nothing to add; workbook unchanged.")
        sys.exit(0)
allws = wb["All_763_importable"]
def maxsku(pfx, ws):
    mx = 0
    for row in ws.iter_rows(min_row=2, max_col=2, values_only=True):
        m = re.match(pfx + r"-(\d+)$", row[1] or "")
        if m: mx = max(mx, int(m.group(1)))
    return mx
maxBAT = maxsku("AUR-BAT", allws)
for i, r in enumerate(rows):
    r["sku"] = f"AUR-BAT-{maxBAT + 1 + i:04d}"
    r["product"] = (f"{BRAND} {r['code']} Battery {r['cap']}mAh" if r["cap"] else f"{BRAND} {r['code']} Battery") if BRAND in ("Tecno", "Infinix") else r["models"][0]
    r["compat"] = ", ".join(r["models"])

hdr_src = allws[1]
def style_header(ws, values):
    for j, h in enumerate(values, 1):
        c = ws.cell(row=1, column=j, value=h); s = hdr_src[j - 1]
        c.font = copy(s.font); c.fill = copy(s.fill); c.alignment = copy(s.alignment); c.border = copy(s.border)

# ---------- Batteries_<Brand> sheet ----------
if sheet_exists:
    ws = wb[f"Batteries_{BRAND}"]
    start_row = ws.max_row + 1
else:
    anchor = f"Added_{BRAND}" if f"Added_{BRAND}" in wb.sheetnames else f"Screens_{BRAND}"
    ws = wb.create_sheet(f"Batteries_{BRAND}", wb.sheetnames.index(anchor) + 1)
    headers = ["Battery code", "Capacity (mAh)", "Compatible models", "Proposed SKU", "Product",
               "Category", "Brand", "Nigeria price (NGN)", "Price basis / source", "Source URL", "Notes"]
    style_header(ws, headers)
    start_row = 2
for i, r in enumerate(rows):
    vals = [r["code"], (int(r["cap"]) if r["cap"].isdigit() else r["cap"]), r["compat"], r["sku"], r["product"],
            CAT, BRAND, r["price"], r["basis"], r["url"], r["notes"]]
    for j, v in enumerate(vals, 1):
        cell = ws.cell(row=start_row + i, column=j, value=v)
        if start_row > 2:
            t = ws.cell(row=2, column=j)
            cell.font = copy(t.font); cell.fill = copy(t.fill); cell.alignment = copy(t.alignment); cell.border = copy(t.border)
        if j == 8 and v: cell.number_format = '#,##0'
for j, w_ in enumerate([13, 14, 58, 15, 38, 12, 11, 17, 42, 42, 58], 1):
    ws.column_dimensions[get_column_letter(j)].width = w_
ws.freeze_panes = "A2"; ws.auto_filter.ref = f"A1:K{ws.max_row}"

# ---------- All + Batteries split ----------
def all_vals(r):
    desc = (f"Battery {r['code']}" + (f" ({r['cap']}mAh)" if r["cap"] else "") +
            f" fits: {r['compat']}. Nigeria price: {r['basis']}. Source: {r['url']}. {r['notes']}").strip()
    return [r["product"], r["sku"], CAT, BRAND, r["models"][0],
            r["price"], (r["price"] * 100 if r["price"] else None), None, None, 0, 5, "DRAFT", desc, r["compat"]]

if "Batteries" in wb.sheetnames:
    bws = wb["Batteries"]
else:
    bws = wb.create_sheet("Batteries", wb.sheetnames.index("Power_volume_flex") + 1)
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

# ---------- Summary ----------
summ = wb["Summary"]
tmpl2 = list(summ[2])
_sheet_prices = [r[7] for r in ws.iter_rows(min_row=2, values_only=True) if r[6] == BRAND and r[7]]
_sheet_count = sum(1 for r in ws.iter_rows(min_row=2, values_only=True) if r[6] == BRAND)
_found = None
for _row in summ.iter_rows(min_row=2):
    if _row[0].value == CAT and _row[1].value == BRAND: _found = _row; break
if _found:
    _found[2].value = _sheet_count
    _found[3].value = min(_sheet_prices) if _sheet_prices else None
    _found[4].value = max(_sheet_prices) if _sheet_prices else None
else:
    summ.append([CAT, BRAND, _sheet_count,
                 min(_sheet_prices) if _sheet_prices else None,
                 max(_sheet_prices) if _sheet_prices else None])
    rr = summ.max_row
    for j, c in enumerate(summ[rr], 1):
        t = tmpl2[j - 1]
        c.font = copy(t.font); c.fill = copy(t.fill); c.alignment = copy(t.alignment); c.border = copy(t.border)

wb.save(XL)

covered = set()
for r in ws.iter_rows(min_row=2, values_only=True):
    if r[6] == BRAND and r[2]:
        covered.update(x.strip() for x in str(r[2]).split(",") if x.strip())
uncovered = [r["phoneModel"] for r in masters if r["phoneModel"] not in covered]
_total = sum(1 for r in ws.iter_rows(min_row=2, values_only=True) if r[6] == BRAND)
_total_priced = sum(1 for r in ws.iter_rows(min_row=2, values_only=True) if r[6] == BRAND and r[7])
print(f"{BRAND} batteries total now: {_total} products (priced: {_total_priced}); master coverage {len(covered)}/{len(masters)}")
with open(f"{BASE}/{brandkey}-battery-coverage.txt", "w", encoding="utf-8") as f:
    f.write(f"{BRAND} batteries programme coverage (Dec 2026)\n")
    f.write(f"Battery products: {_total} (priced: {_total_priced})\n")
    f.write(f"Master models covered: {len(covered)}/{len(masters)}\n\n")
    f.write("Covered models:\n" + "\n".join(sorted(covered)) + "\n\n")
    f.write("Uncovered models (no battery code found in listings checked):\n" + "\n".join(uncovered) + "\n\n")
    f.write("Seller-listed compatible names not in master:\n")
    for code, un in unmatched_all.items():
        f.write(f"  {code}: {', '.join(un)}\n")

print(f"Saved {BRAND}. Batteries={len(rows)} (AUR-BAT-{maxBAT+1:04d}..{maxBAT+len(rows):04d}); All rows now: {allws.max_row - 1}")
print("Unmatched seller names:", unmatched_all if unmatched_all else "none")
