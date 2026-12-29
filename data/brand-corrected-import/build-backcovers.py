#!/usr/bin/env python3
"""Back Covers programme (Dec 2026) — volume brands first (owner-confirmed):
Samsung, Tecno, Infinix, Itel, Redmi, Xiaomi, OPPO. NEW workbook category
"Back Covers" (separate from iPhone "Backglass"; both map to the store's
Housing & Frames category later). iPhone excluded — already covered by
Backglass (Complete = rear housing assembly).
Design (owner-confirmed): ONE product row per phone model (all master
models, <brand>-models.csv). Colour is NOT a separate row in this wave —
flagged "confirm colour with supplier" (Android covers are colour/model
specific; stocked colours and lens/frame inclusion vary by listing).
Nigeria price where found in NG listings (PhoneXperts) — blank otherwise,
never invented; workbook only, DRAFT, stock 0.
For each brand:
1. Back_Covers_<Brand> sheet: one row per master model, price looked up
   from <brand>-backcovers.csv (phoneModel, priceNGN, priceBasis, sourceUrl,
   notes). Price-CSV entries with no master match are SKIP-reported
   (not assigned to a guessed model).
2. Rows mirrored into All_763_importable (Category "Back Covers") and the
   Back_Covers split sheet. Summary row appended. SKU prefix AUR-BCV-####.
Coverage = master models with a row / master total (by construction all).
NOT idempotent — guard aborts if the Back_Covers_<Brand> sheet exists.
Usage: python3 build-backcovers.py <samsung|tecno|infinix|itel|redmi|xiaomi|oppo>
"""
import csv, os, re, sys
from copy import copy
import openpyxl
from openpyxl.utils import get_column_letter

brandkey = sys.argv[1]
XL = "data/brand-corrected-import/Brand-Corrected-Price-List.xlsx"
BASE = "data/brand-corrected-import"
CAT = "Back Covers"
PFX = "AUR-BCV"

CFG = {
 "samsung": dict(BRAND="Samsung", MODELS=f"{BASE}/samsung-models.csv", BCV=f"{BASE}/samsung-backcovers.csv",
                 strip=["samsung ", "galaxy "], ALIAS={}, PREFIX="Samsung "),
 "tecno":   dict(BRAND="Tecno",   MODELS=f"{BASE}/tecno-models.csv",   BCV=f"{BASE}/tecno-backcovers.csv",
                 strip=["tecno "], ALIAS={}, PREFIX="Tecno "),
 "infinix": dict(BRAND="Infinix", MODELS=f"{BASE}/infinix-models.csv", BCV=f"{BASE}/infinix-backcovers.csv",
                 strip=["infinix "], ALIAS={}, PREFIX="Infinix "),
 "itel":    dict(BRAND="Itel",    MODELS=f"{BASE}/itel-models.csv",    BCV=f"{BASE}/itel-backcovers.csv",
                 strip=["itel "], ALIAS={}, PREFIX="Itel "),
 "redmi":   dict(BRAND="Redmi",   MODELS=f"{BASE}/redmi-models.csv",   BCV=f"{BASE}/redmi-backcovers.csv",
                 strip=["xiaomi ", "redmi "], ALIAS={}, PREFIX=""),
 "xiaomi":  dict(BRAND="Xiaomi",  MODELS=f"{BASE}/xiaomi-models.csv",  BCV=f"{BASE}/xiaomi-backcovers.csv",
                 strip=["xiaomi ", "redmi ", "pocophone ", "poco "], ALIAS={}, PREFIX=""),
 "oppo":    dict(BRAND="OPPO",    MODELS=f"{BASE}/oppo-models.csv",    BCV=f"{BASE}/oppo-backcovers.csv",
                 strip=["oppo "], ALIAS={}, PREFIX=""),
 "huawei":  dict(BRAND="Huawei",  MODELS=f"{BASE}/huawei-models.csv",  BCV=None,
                 strip=["huawei ", "honor "], ALIAS={}, PREFIX=""),
 "vivo":    dict(BRAND="Vivo",    MODELS=f"{BASE}/vivo-models.csv",    BCV=None,
                 strip=["vivo "], ALIAS={}, PREFIX=""),
 "nokia":   dict(BRAND="Nokia",   MODELS=f"{BASE}/nokia-models.csv",   BCV=None,
                 strip=["nokia "], ALIAS={}, PREFIX=""),
 "realme":  dict(BRAND="Realme",  MODELS=f"{BASE}/realme-models.csv",  BCV=None,
                 strip=["realme "], ALIAS={}, PREFIX=""),
}
cfg = CFG[brandkey]; BRAND = cfg["BRAND"]
IMGS = f"{BASE}/{brandkey}-backcover-images.csv"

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
master_by_norm = {}
for r in masters:
    k = norm(r["phoneModel"])
    if k in master_by_norm:
        print(f"  WARN duplicate norm {k!r}: {master_by_norm[k]!r} vs {r['phoneModel']!r}")
    master_by_norm[k] = r["phoneModel"]

price_entries = list(csv.DictReader(open(cfg["BCV"], encoding="utf-8"))) if cfg["BCV"] else []
price_by_norm, skipped = {}, []
for e in price_entries:
    model = master_by_norm.get(norm(e["phoneModel"]))
    if not model:
        skipped.append(e)
        print(f"  SKIP {e['phoneModel']}: not in {BRAND} master (price entry not assigned)")
        continue
    price_by_norm[norm(model)] = e

img_by_norm = {}
if os.path.exists(IMGS):
    for _e in csv.DictReader(open(IMGS, encoding="utf-8")):
        img_by_norm.setdefault(norm(_e["phoneModel"]), (_e["imageUrl"] or "").strip())

DEFAULT_BASIS = "Nigeria price not found in listings checked (Dec 2026) - check supplier"
DEFAULT_NOTES = ("One row per model (owner-confirmed design). Confirm colour and lens/frame variant "
                 "with supplier before ordering - covers are colour/model specific; listings vary "
                 "(some include camera lens cover, middle frame or side keys).")

wb = openpyxl.load_workbook(XL)
sheet_name = f"Back_Covers_{BRAND}"
if sheet_name in wb.sheetnames:
    raise SystemExit(f"{sheet_name} already exists - builder is not idempotent; aborting.")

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

anchor = f"Added_{BRAND}" if f"Added_{BRAND}" in wb.sheetnames else f"Screens_{BRAND}"
ws = wb.create_sheet(sheet_name, wb.sheetnames.index(anchor) + 1)
style_header(ws, ["Phone Model", "Compatible models", "Proposed SKU", "Product",
                  "Category", "Brand", "Nigeria price (NGN)", "Price basis / source", "Source URL", "Notes", "Image URL"])
for j, w_ in enumerate([24, 24, 15, 40, 13, 11, 16, 40, 40, 58, 50], 1):
    ws.column_dimensions[get_column_letter(j)].width = w_
ws.freeze_panes = "A2"

maxBCV = maxsku(PFX, allws)
rows = []
for i, m in enumerate(masters):
    model = m["phoneModel"]
    e = price_by_norm.get(norm(model))
    price = None; basis = DEFAULT_BASIS; url = ""; notes = DEFAULT_NOTES
    if e:
        price = int(e["priceNGN"]) if (e["priceNGN"] or "").strip() else None
        basis = (e["priceBasis"] or "").strip() or DEFAULT_BASIS
        url = (e["sourceUrl"] or "").strip()
        en = (e["notes"] or "").strip()
        notes = (en + " " if en else "") + DEFAULT_NOTES
    sku = f"{PFX}-{maxBCV + 1 + i:04d}"
    product = f"{cfg['PREFIX']}{model} Back Cover" if BRAND in ("Tecno", "Infinix") else model
    rows.append(dict(model=model, sku=sku, product=product, price=price, basis=basis, url=url, notes=notes, img=img_by_norm.get(norm(model), "")))

for i, r in enumerate(rows):
    vals = [r["model"], r["model"], r["sku"], r["product"], CAT, BRAND, r["price"], r["basis"], r["url"], r["notes"], r["img"]]
    for j, v in enumerate(vals, 1):
        cell = ws.cell(row=2 + i, column=j, value=v)
        t = ws.cell(row=2, column=j) if i else None
        if t is not None and i:
            cell.font = copy(t.font); cell.fill = copy(t.fill); cell.alignment = copy(t.alignment); cell.border = copy(t.border)
        if j == 7 and v: cell.number_format = '#,##0'
ws.auto_filter.ref = f"A1:K{ws.max_row}"

def all_vals(r):
    desc = (f"Back Cover (rear panel / battery cover) for {r['model']}. Confirm colour with supplier "
            f"(stocked colours vary by listing; lens/frame inclusion varies by variant). "
            f"Nigeria price: {r['basis']}. Source: {r['url']}. {r['notes']}").strip()
    return [r["product"], r["sku"], CAT, BRAND, r["model"],
            r["price"], (r["price"] * 100 if r["price"] else None), None, None, 0, 5, "DRAFT", desc, r["model"], r["img"]]

if "Back_Covers" in wb.sheetnames:
    bws = wb["Back_Covers"]
else:
    place_after = "Backglass" if "Backglass" in wb.sheetnames else "Batteries"
    bws = wb.create_sheet("Back_Covers", wb.sheetnames.index(place_after) + 1)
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
    sheet.auto_filter.ref = f"A1:O{sheet.max_row}"
    return start

vals_list = [all_vals(r) for r in rows]
append_rows(allws, vals_list)
append_rows(bws, vals_list, tmpl_row=2 if bws.max_row >= 2 else 1)

# ---------- Summary ----------
summ = wb["Summary"]
tmpl2 = list(summ[2])
all_prices = [r["price"] for r in rows if r["price"]]
found = None
for row in summ.iter_rows(min_row=2):
    if row[0].value == CAT and row[1].value == BRAND: found = row; break
if found:
    found[2].value = len(rows)
    found[3].value = min(all_prices) if all_prices else None
    found[4].value = max(all_prices) if all_prices else None
else:
    summ.append([CAT, BRAND, len(rows),
                 min(all_prices) if all_prices else None,
                 max(all_prices) if all_prices else None])
    rr = summ.max_row
    for j, c in enumerate(summ[rr], 1):
        t = tmpl2[j - 1]
        c.font = copy(t.font); c.fill = copy(t.fill); c.alignment = copy(t.alignment); c.border = copy(t.border)

wb.save(XL)

priced = [r["model"] for r in rows if r["price"]]
print(f"{BRAND} back covers: {len(rows)} products (priced: {len(priced)}); master coverage {len(rows)}/{len(masters)}")
with open(f"{BASE}/{brandkey}-backcover-coverage.txt", "w", encoding="utf-8") as f:
    f.write(f"{BRAND} back covers programme coverage (Dec 2026) - volume wave, one row per master model\n")
    f.write(f"Back Cover products: {len(rows)} (priced: {len(priced)})\n")
    f.write(f"Master models covered: {len(rows)}/{len(masters)}\n\n")
    f.write("Priced models (NG listing found):\n")
    for r in rows:
        if r["price"]: f.write(f"  {r['model']}: NGN {r['price']} - {r['basis']}\n")
    f.write("\nSeller-listed models not in master (price entries SKIPPED, not assigned):\n")
    for e in skipped:
        f.write(f"  {e['phoneModel']}: NGN {e['priceNGN']} - {e['priceBasis']}\n")

print(f"Saved {BRAND}. BackCovers={len(rows)} ({PFX}-{maxBCV+1:04d}..{maxBCV+len(rows):04d}); All rows now: {allws.max_row - 1}")
print("Skipped seller models:", [e["phoneModel"] for e in skipped] if skipped else "none")
