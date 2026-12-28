#!/usr/bin/env python3
"""Rest-of-brands programme (Dec 2026): Nokia, iPhone, Realme, Xiaomi.
Mirrors build-huawei.py (and the Infinix/Itel/Tecno/Samsung/Redmi/OPPO/Vivo rounds):
1. Screens_<Brand> sheet — all master search models (<brand>-models.csv) with
   model codes + Nigeria prices where found on the web.
2. Added_<Brand> sheet — coverage-gap adds vs the 764-row supplier import:
   downboards + power/volume flexes with blank prices (price needed), stock 0.
3. Workbook catalogue: gap adds inserted into All_763_importable +
   Charging_boards / Power_volume_flex; ALL screens appended to All
   (Screens & Displays block at end). Blank prices never invented, stock 0,
   DRAFT, SKU sequences continued from workbook maxima.
4. Summary counts updated (rows created when a brand/category pair is new);
   CSVs: <brand>-screens.csv, added-<brand>-downboards.csv,
   added-<brand>-powerflex.csv.
Usage: python3 build-rest.py <nokia|iphone|realme|xiaomi>
Matching mirrors the coverage check: phone-model name (case-insensitive +
supplier-shorthand aliases) or exact model code where the import carries one.
Xiaomi master = UnlockTool Xiaomi 212 minus models already in the Redmi
programme (deduped by name-core/codename); POCO stays with Xiaomi.
NOT idempotent — do not re-run a brand twice (guard aborts if sheets exist).
"""
import csv, re, sys
from collections import defaultdict
from copy import copy
import openpyxl
from openpyxl.utils import get_column_letter

brandkey = sys.argv[1]
XL = "data/brand-corrected-import/Brand-Corrected-Price-List.xlsx"
IMP = "data/brand-corrected-with-prices.csv"
BASE = "data/brand-corrected-import"
CHG, PWR, SCR = "Charging Ports & Flex", "Power & Volume Flex", "Screens & Displays"
TODAY = "2026-12-27"

CFG = {
 "nokia": dict(
   BRAND="Nokia", MODELS=f"{BASE}/nokia-models.csv", EXPECTED=77,
   code_re=re.compile(r"\bTA-\d{4}\b|\bRM-\d{4}\b"),
   strip_prefixes=["nokia "], ALIAS={},
   brand_match=lambda r: (r["brand"] or "").strip() == "Nokia" or (r["phoneModel"] or "").lower().startswith("nokia"),
   series_order={"Nokia numbered":0, "Nokia C":1, "Nokia G":2, "Nokia T":3, "Nokia feature phones":4, "Other":5},
   strip_for_sort="nokia ",
   P={
     "Nokia 2.2": (19400, "PhoneXperts NG TFT LCD listing"),
     "Nokia 3.2": (20200, "PhoneXperts NG TFT LCD listing (SP7466BL)"),
     "Nokia 6.2": (30300, "PhoneXperts NG Original LCD with frame listing (7.2/6.2 combo listing)"),
     "Nokia 7.2": (30300, "PhoneXperts NG Original LCD with frame listing (7.2/6.2 combo listing)"),
   }),
 "iphone": dict(
   BRAND="iPhone", MODELS=f"{BASE}/iphone-models.csv", EXPECTED=16,
   code_re=re.compile(r"\bA\d{4}\b"),
   strip_prefixes=["iphone "], ALIAS={},
   brand_match=lambda r: (r["brand"] or "").strip() == "iPhone",
   series_order={"iPhone numbered":0},
   strip_for_sort="iphone ",
   P={
     "iPhone XR": (21000, "CVT FHD market price list via Jiji listing (Surulere)"),
     "iPhone 11": (32000, "Jiji listings - Original screen (18,000 budget listings also seen)"),
     "iPhone 12 mini": (41400, "PhoneXperts NG RJ Incell listing"),
     "iPhone 12 Pro Max": (84500, "PhoneXperts NG DD Soft OLED listing (GX OLED 85,000 on Jiji)"),
     "iPhone 13": (70000, "Jiji GX screen listing (Ikeja)"),
     "iPhone 13 Pro": (80000, "Jiji DD Soft OLED listing"),
     "iPhone 13 Pro Max": (84500, "PhoneXperts NG DD Soft OLED listing (GX OLED 80,000-100,000 on Jiji)"),
   }),
 "realme": dict(
   BRAND="Realme", MODELS=f"{BASE}/realme-models.csv", EXPECTED=173,
   code_re=re.compile(r"\bRMX\d{3,4}[A-Z]?\b|\bRMP\d{4}\b|\bCPH\d{4}\b"),
   strip_prefixes=["realme "], ALIAS={},
   brand_match=lambda r: (r["brand"] or "").strip() == "Realme",
   series_order={"Realme numbered":0, "Realme C":1, "Realme Narzo":2, "Realme GT":3,
                 "Realme X/Q/V":4, "Realme Note":5, "Realme Pad/Tablet":6},
   strip_for_sort="realme ",
   P={
     "Realme C11 2021": (23000, "Konga listing - replacement screen for C11 2021/C20 2021/C21 2021 (applied to C11 2021 row)"),
   }),
 "xiaomi": dict(
   BRAND="Xiaomi", MODELS=f"{BASE}/xiaomi-models.csv", EXPECTED=99,
   code_re=None,
   strip_prefixes=["xiaomi ", "redmi ", "poco ", "pocophone "],
   ALIAS={"9": "mi 9", "12lite 5g": "12 lite", "13p 5g": "13 pro"},
   brand_match=lambda r: (r["brand"] or "").strip() == "Xiaomi" or any((r["phoneModel"] or "").lower().startswith(p) for p in ("xiaomi", "poco")),
   series_order={"Xiaomi numbered":0, "Xiaomi Mi":1, "POCO":2, "Xiaomi Pad":3},
   strip_for_sort="xiaomi ",
   P={
     "Xiaomi Poco X3": (37700, "PhoneXperts NG Original LCD listing (X3/X3 NFC/X3 Pro)"),
     "Xiaomi Mi 9": (28400, "PhoneXperts NG TFT LCD listing"),
   }),
}
cfg = CFG[brandkey]
BRAND = cfg["BRAND"]; P = cfg["P"]

def norm(pm):
    p = (pm or "").strip().lower()
    changed = True
    while changed:
        changed = False
        for pre in cfg["strip_prefixes"]:
            if p.startswith(pre):
                p = p[len(pre):].strip(); changed = True
    k = p.replace("-", " ").replace("/", " ")
    k = re.sub(r"\s+", " ", k).strip()
    k = re.sub(r"\s+board$", "", k)
    k = re.sub(r"\s+power$", "", k)
    return cfg["ALIAS"].get(k, k)

models = list(csv.DictReader(open(cfg["MODELS"], encoding="utf-8")))
assert len(models) == cfg["EXPECTED"], (brandkey, len(models))
so = cfg["series_order"]
def sortkey(r):
    k = (r["phoneModel"] or "").lower()
    if k.startswith(cfg["strip_for_sort"]): k = k[len(cfg["strip_for_sort"]):]
    return (so.get(r["series"], 9), k, (r["phoneModel"] or "").lower())
models.sort(key=sortkey)

imp = list(csv.DictReader(open(IMP, encoding="utf-8")))
def tiers(cat):
    rows = [r for r in imp if r["category"] == cat and cfg["brand_match"](r)]
    bym, exact = defaultdict(list), defaultdict(list)
    for r in rows:
        bym[norm(r["phoneModel"])].append(r)
        if cfg["code_re"]:
            for c in {x.upper() for x in cfg["code_re"].findall(((r["product"] or "") + " " + (r["phoneModel"] or "")).upper())}:
                exact[c].append(r)
    cov, miss = [], []
    for s in models:
        m, c = s["phoneModel"], s["screenModelCode"]
        (cov if (bym.get(norm(m)) or (c and cfg["code_re"] and exact.get(c.upper()))) else miss).append(s)
    return cov, miss
covB, missB = tiers(CHG)
covP, missP = tiers(PWR)
print(f"{BRAND}: master={len(models)} covered downboard={len(covB)}/{len(models)} power={len(covP)}/{len(models)}")

wb = openpyxl.load_workbook(XL)
if f"Screens_{BRAND}" in wb.sheetnames or f"Added_{BRAND}" in wb.sheetnames:
    raise SystemExit(f"Screens_{BRAND}/Added_{BRAND} already exists - builder already run; aborting.")
allws = wb["All_763_importable"]
def maxsku(pfx, ws):
    mx = 0
    for row in ws.iter_rows(min_row=2, max_col=2, values_only=True):
        m = re.match(pfx + r"-(\d+)", row[1] or "")
        if m: mx = max(mx, int(m.group(1)))
    return mx
maxBRD = maxsku("AUR-BRD", allws); maxPWR = maxsku("AUR-PWR", allws); maxSCR = maxsku("AUR-SCR", allws)

def codefrag(s):
    return f" ({s['screenModelCode']})" if s["screenModelCode"] else ""
def scr_entry(s, i):
    price, basis = P.get(s["phoneModel"], (None, ""))
    if not price and not basis:
        basis = "Nigeria price not found in listings checked (Dec 2026) - check supplier"
    return dict(series=s["series"], model=s["phoneModel"], code=s["screenModelCode"],
                codeStatus=s["codeStatus"], sku=f"AUR-SCR-{maxSCR + 1 + i:04d}",
                product=f"{s['phoneModel']} Screen Display{codefrag(s)}",
                price=price, basis=basis, notes="")
scr_rows = [scr_entry(s, i) for i, s in enumerate(models)]
priced = [r for r in scr_rows if r["price"]]
if priced:
    print(f"Screens: {len(scr_rows)} priced={len(priced)} range=({min(r['price'] for r in priced)}, {max(r['price'] for r in priced)})")
else:
    print(f"Screens: {len(scr_rows)} priced=0")

hdr_src = allws[1]
def style_header(ws, values):
    for j, h in enumerate(values, 1):
        c = ws.cell(row=1, column=j, value=h); s = hdr_src[j - 1]
        c.font = copy(s.font); c.fill = copy(s.fill); c.alignment = copy(s.alignment); c.border = copy(s.border)

# ---------- Screens_<Brand> sheet ----------
scr_idx = max(i for i, n in enumerate(wb.sheetnames) if n.startswith("Screens_"))
ws = wb.create_sheet(f"Screens_{BRAND}", scr_idx + 1)
headers = ["Series", "Phone Model", "Screen model code", "Code status", "Proposed SKU", "Product",
           "Category", "Brand", "Nigeria price (NGN)", "Price basis / source", "Source URL", "Notes"]
style_header(ws, headers)
for i, r in enumerate(scr_rows, 2):
    vals = [r["series"], r["model"], r["code"] or "(unverified)", r["codeStatus"], r["sku"], r["product"], SCR, BRAND,
            r["price"], r["basis"], "", r["notes"]]
    for j, v in enumerate(vals, 1):
        cell = ws.cell(row=i, column=j, value=v)
        if j == 9 and v: cell.number_format = '#,##0'
for j, w_ in enumerate([11, 20, 16, 40, 15, 44, 18, 10, 17, 48, 44, 56], 1):
    ws.column_dimensions[get_column_letter(j)].width = w_
ws.freeze_panes = "A2"; ws.auto_filter.ref = f"A1:L{ws.max_row}"

# ---------- gap adds ----------
def gap_rows(gap, kind, start):
    out = []
    for i, s in enumerate(gap):
        pm = s["phoneModel"]
        pfx = pm.split()[0]
        codenote = f"Code status: {s['codeStatus']}."
        if kind == "board":
            product = f"{pfx} {s['screenModelCode']} board" if s["screenModelCode"] else f"{pm} Charging Board"
            desc = (f"ADDED Dec 2026 (coverage gap): downboard (charging board) for {pm}{codefrag(s)} "
                    f"— no supplier product/price yet; price needed before import/stocking. {codenote}")
        else:
            product = f"{pfx} {s['screenModelCode']} power flex" if s["screenModelCode"] else f"{pm} Power Flex"
            desc = (f"ADDED Dec 2026 (coverage gap): power & volume flex for {pm}{codefrag(s)} "
                    f"— no supplier product/price yet; price needed before import/stocking. {codenote}")
        out.append(dict(product=product, sku=f"AUR-{'BRD' if kind=='board' else 'PWR'}-{start+i:04d}",
                        phoneModel=pm, desc=desc, model=pm, code=s["screenModelCode"]))
    return out
board_adds = gap_rows(missB, "board", maxBRD + 1)
power_adds = gap_rows(missP, "power", maxPWR + 1)

def row_key(vals): return (str(vals[4]).casefold(), str(vals[0]).casefold())
def insert_sorted(ws, cat, values_list):
    for vals in sorted(values_list, key=row_key):
        brand_rows = [row[0].row for row in ws.iter_rows(min_row=2, max_row=ws.max_row)
                      if row[3].value == BRAND and row[2].value == cat]
        if brand_rows:
            start, end = brand_rows[0], brand_rows[-1]
        else:
            cat_rows = [row[0].row for row in ws.iter_rows(min_row=2, max_row=ws.max_row) if row[2].value == cat]
            start = end = (cat_rows[-1] if cat_rows else max(2, ws.max_row))
        k = row_key(vals); idx = end + 1
        for row in ws.iter_rows(min_row=start, max_row=end):
            if row_key([c.value for c in row]) > k:
                idx = row[0].row; break
        ws.insert_rows(idx)
        for j, v in enumerate(vals, 1):
            ws.cell(row=idx, column=j, value=v)
    ws.auto_filter.ref = f"A1:N{ws.max_row}"

def cat_vals(adds, cat):
    return [[a["product"], a["sku"], cat, BRAND, a["phoneModel"], None, None, None, None, 0, 5, "DRAFT", a["desc"], None] for a in adds]
bvals, pvals = cat_vals(board_adds, CHG), cat_vals(power_adds, PWR)
insert_sorted(wb["Charging_boards"], CHG, bvals)
insert_sorted(wb["Power_volume_flex"], PWR, pvals)
insert_sorted(allws, CHG, bvals)
insert_sorted(allws, PWR, pvals)

# screens appended at end of All (Screens & Displays block last)
scr_start = allws.max_row + 1
for i, r in enumerate(scr_rows):
    desc = (f"Screen display for {r['model']}{(' (' + r['code'] + ')') if r['code'] else ''}. "
            f"Nigeria price: {r['basis']}. Code status: {r['codeStatus']}.")
    vals = [r["product"], r["sku"], SCR, BRAND, r["model"],
            r["price"], (r["price"] * 100 if r["price"] else None), None, None, 0, 5, "DRAFT", desc, None]
    rr = scr_start + i
    for j, v in enumerate(vals, 1):
        cell = allws.cell(row=rr, column=j, value=v)
        t = allws.cell(row=2, column=j)
        cell.font = copy(t.font); cell.fill = copy(t.fill); cell.alignment = copy(t.alignment)
        cell.border = copy(t.border)
        if j in (6, 7, 8, 9) and v: cell.number_format = '#,##0'
allws.auto_filter.ref = f"A1:N{allws.max_row}"

# ---------- Added_<Brand> sheet ----------
wa = wb.create_sheet(f"Added_{BRAND}", wb.sheetnames.index(f"Screens_{BRAND}") + 1)
style_header(wa, [c.value for c in allws[1]])
add_all = bvals + pvals + [[r["product"], r["sku"], SCR, BRAND, r["model"], r["price"],
                            (r["price"] * 100 if r["price"] else None), None, None, 0, 5, "DRAFT",
                            f"Screen display for {r['model']}. Nigeria price: {r['basis']}.", None]
                           for r in scr_rows]
for i, vals in enumerate(add_all, 2):
    for j, v in enumerate(vals, 1):
        wa.cell(row=i, column=j, value=v)
for j, w_ in enumerate([44, 16, 20, 10, 22, 14, 14, 14, 14, 8, 12, 10, 70, 16], 1):
    wa.column_dimensions[get_column_letter(j)].width = w_
wa.freeze_panes = "A2"; wa.auto_filter.ref = f"A1:N{wa.max_row}"

# ---------- Summary ----------
summ = wb["Summary"]
tmpl2 = list(summ[2])
def ensure_summary(cat, brand):
    for row in summ.iter_rows(min_row=2):
        if row[0].value == cat and row[1].value == brand:
            return row
    summ.append([cat, brand, 0, None, None])
    rr = summ.max_row
    for j, c in enumerate(summ[rr], 1):
        t = tmpl2[j - 1]
        c.font = copy(t.font); c.fill = copy(t.fill); c.alignment = copy(t.alignment); c.border = copy(t.border)
    return list(summ[rr])
ensure_summary(CHG, BRAND)[2].value += len(board_adds)
ensure_summary(PWR, BRAND)[2].value += len(power_adds)
srow = ensure_summary(SCR, BRAND)
srow[2].value = len(scr_rows)
if priced:
    srow[3].value = min(r["price"] for r in priced)
    srow[4].value = max(r["price"] for r in priced)

wb.save(XL)

# ---------- CSVs ----------
OUT_SCR = f"{BASE}/{brandkey}-screens.csv"
OUT_BRD = f"{BASE}/added-{brandkey}-downboards.csv"
OUT_PWR = f"{BASE}/added-{brandkey}-powerflex.csv"
with open(OUT_SCR, "w", newline="", encoding="utf-8") as f:
    w = csv.writer(f)
    w.writerow(["series", "phoneModel", "screenModelCode", "codeStatus", "proposedSku", "product",
                "category", "brand", "nigeriaPriceNGN", "priceBasis", "sourceUrl", "notes"])
    for r in scr_rows:
        w.writerow([r["series"], r["model"], r["code"], r["codeStatus"], r["sku"], r["product"], SCR,
                    BRAND, r["price"] or "", r["basis"], "", r["notes"]])

ADMIN_HDR = ["product", "sku", "barcode", "category", "brand", "phoneModel", "sub_brand",
             "compatibleDevices", "description", "retail_price_minor", "cost_price_minor",
             "available_quantity", "reserved_quantity", "reorder_level", "status", "created_at",
             "updated_at", "supplier_price_naira", "price_match_status"]
def write_adds(path, adds, cat):
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f); w.writerow(ADMIN_HDR)
        for a in adds:
            w.writerow([a["product"], a["sku"], "", cat, BRAND, a["phoneModel"], "", "", a["desc"],
                        "", "", 0, 0, 5, "DRAFT", TODAY, TODAY, "", "added-coverage-gap-no-price"])
write_adds(OUT_BRD, board_adds, CHG)
write_adds(OUT_PWR, power_adds, PWR)

print(f"Saved {BRAND}. Downboards added={len(board_adds)} (AUR-BRD-{maxBRD+1:04d}..{maxBRD+len(board_adds):04d}); "
      f"Power added={len(power_adds)} (AUR-PWR-{maxPWR+1:04d}..{maxPWR+len(power_adds):04d}); "
      f"Screens={len(scr_rows)} (AUR-SCR-{maxSCR+1:04d}..{maxSCR+len(scr_rows):04d}) priced={len(priced)}")
print("All rows now:", allws.max_row - 1)
