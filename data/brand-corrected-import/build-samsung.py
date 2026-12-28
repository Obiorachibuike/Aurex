#!/usr/bin/env python3
"""Samsung programme (Dec 2026), mirroring the Infinix/Itel/Tecno rounds:
1. Screens_Samsung sheet — all 339 Samsung search models (samsung-models.csv)
   with SM- screen/model code + Nigeria prices where found on the web.
2. Added_Samsung sheet — coverage-gap adds vs the 764-row supplier import:
   downboards + power/volume flexes with blank prices (price needed), stock 0.
3. Workbook catalogue: gap adds inserted into All_763_importable +
   Charging_boards / Power_volume_flex; ALL 339 screens appended to All
   (Screens & Displays block, after Tecno). Blank prices never invented,
   stock 0, DRAFT, SKU sequences continued from workbook maxima.
4. Summary counts updated; CSVs: samsung-screens.csv,
   added-samsung-downboards.csv, added-samsung-powerflex.csv.
Matching mirrors the coverage check: phone-model name (case-insensitive +
aliases) or exact SM- code. Import rows carry no SM- codes, so name matching
does most of the work.
"""
import csv, re
from collections import defaultdict
from copy import copy
import openpyxl
from openpyxl.utils import get_column_letter

XL = "data/brand-corrected-import/Brand-Corrected-Price-List.xlsx"
IMP = "data/brand-corrected-with-prices.csv"
MODELS = "data/brand-corrected-import/samsung-models.csv"
OUT_SCR = "data/brand-corrected-import/samsung-screens.csv"
OUT_BRD = "data/brand-corrected-import/added-samsung-downboards.csv"
OUT_PWR = "data/brand-corrected-import/added-samsung-powerflex.csv"
CHG, PWR, SCR = "Charging Ports & Flex", "Power & Volume Flex", "Screens & Displays"
BRAND = "Samsung"
TODAY = "2026-12-27"

code_re = re.compile(r"\bSM-[A-Z]\d{3}[A-Z]{0,2}\b")
ALIAS = {"a13 4g": "a13", "a16 4g": "a16", "a32 4g": "a32", "a22 4g": "a22",
         "a7 2018": "a7 (2018)", "a52s 5g": "a52s"}
def norm(pm):
    p = (pm or "").strip()
    if p.lower().startswith("samsung "): p = p[8:].strip()
    if p.lower().startswith("galaxy "): p = p[7:].strip()
    k = re.sub(r"\s+", " ", p.lower().strip())
    k = re.sub(r"\s+board$", "", k)
    k = re.sub(r"\s*plus\b", "+", k); k = re.sub(r"\s*\+\s*", "+", k)
    k = re.sub(r"^note(\d)", r"note \1", k)
    return ALIAS.get(k, k)

# Nigeria screen prices (NGN). Basis recorded per model; unlisted = not found.
P = {
 "Galaxy A01 Core": (15000, "Jiji Ikeja A01 Core listing"),
 "Galaxy A02": (21200, "PhoneXperts SM-A022 (May 2026)"),
 "Galaxy A02s": (23300, "PhoneXperts SM-A025F (GE version)"),
 "Galaxy A03 Core": (15000, "Jiji Ikeja A03 Core listing - indicative (shops group A03s/A03 Core)"),
 "Galaxy A10": (19000, "Ong.ng/Jiji A10 screen listing"),
 "Galaxy A12": (22600, "PhoneXperts SM-A125F"),
 "Galaxy A12 Nacho": (24700, "PhoneXperts SM-A127F"),
 "Galaxy A13": (25000, "Ong.ng Samsung A13 Screen listing (Ikeja)"),
 "Galaxy A16": (60000, "Jiji Ikeja A16 original AMOLED listing"),
 "Galaxy A20": (18000, "Ong.ng LCD Screen Replacement for Samsung Galaxy A20"),
 "Galaxy A32": (47000, "Jiji A32 4G screen listing (Ikeja, one of several)"),
 "Galaxy A32 5G": (25000, "Jiji A32 5G/A326B screen listing (Ikeja)"),
 "Galaxy A50": (55500, "PhoneXperts OLED SM-A505"),
 "Galaxy A51": (42880, "Jumia OLED SM-A515 listing"),
 "Galaxy A52s 5G": (254497, "Jumia Original Super AMOLED SM-A528B listing - top-end original, confirm before ordering"),
 "Galaxy A71": (70000, "Jiji A71 original AMOLED listing (Ikeja)"),
 "Galaxy A73 5G": (68000, "PhoneXperts SM-A736B listing"),
 "Galaxy A03": (29315, "Jumia OEM SM-A035G listing"),
 "Galaxy A03s": (20000, "Jiji A03s with frame listing (Ikeja)"),
 "Galaxy A05": (22500, "Jumia Samsung A05 LCD listing"),
 "Galaxy A06": (24950, "Jumia A06 TFT replacement screen listing"),
 "Galaxy A52 5G": (90000, "Ong.ng Galaxy A52 follow-come screen (USED unit, Ikeja) - indicative only"),
 "Galaxy A52": (70000, "360GadgetsAfrica Samsung screen guide: A52&A72 range NGN60-90k (shop estimate)"),
 "Galaxy A72": (70000, "360GadgetsAfrica Samsung screen guide: A52&A72 range NGN60-90k (shop estimate)"),
 "Galaxy S7 Edge": (149700, "PhoneXperts Super AMOLED SM-G935F original"),
 "Galaxy S8": (45000, "GadgetWorld S8/S8+/S9/S9+ screen-replacement service bundle - indicative"),
 "Galaxy S8+": (48000, "GadgetWorld S8+ follow-come LCD (confirm current price)"),
 "Galaxy S9": (40000, "Jiji S9 Incell LCD listing (Ikeja)"),
 "Galaxy S10+": (115000, "GadgetWorld S10+ AMOLED screen-repair service"),
 "Galaxy S20": (145000, "Ong.ng S20 5G original AMOLED listing (Ikeja)"),
 "Galaxy S20+": (120000, "Jiji S20 Plus OLED listing (Ojota)"),
 "Galaxy S20 Ultra": (125000, "Jiji S20 Ultra OLED listing (free installation)"),
 "Galaxy S20 FE": (65000, "Jiji S20 FE OLED listing (frame, fingerprint)"),
 "Galaxy S21": (165900, "PhoneXperts Original Super AMOLED SM-G991"),
 "Galaxy S21+": (115000, "360GadgetsAfrica 2026 guide: S21 Plus range NGN85-145k (midpoint, shop estimate)"),
 "Galaxy S21 Ultra": (155000, "360GadgetsAfrica 2026 guide: S21 Ultra range NGN110-200k (midpoint, shop estimate)"),
 "Galaxy S22": (112500, "360GadgetsAfrica 2026 guide: S22 range NGN75-150k (midpoint, shop estimate)"),
 "Galaxy S22+": (140000, "360GadgetsAfrica 2026 guide: S22 Plus range NGN110-185k (midpoint, shop estimate)"),
 "Galaxy S22 Ultra": (150700, "PhoneXperts SM-S908B (current offer price)"),
 "Galaxy S23": (130000, "360GadgetsAfrica 2026 guide: S23 range NGN95-165k (midpoint, shop estimate)"),
 "Galaxy S23+": (170000, "360GadgetsAfrica 2026 guide: S23 Plus range NGN130-210k (midpoint, shop estimate)"),
 "Galaxy S23 Ultra": (230000, "360GadgetsAfrica 2026 guide: S23 Ultra range NGN160-300k (midpoint, shop estimate)"),
 "Galaxy Note20 Ultra": (90000, "GadgetWorld Note 20 Ultra LCD replacement (confirm current price)"),
 "Galaxy Note20 Ultra 5G": (90000, "GadgetWorld Note 20 Ultra LCD replacement (confirm current price)"),
 "Galaxy J4 Core": (19000, "Ong.ng Samsung J4 Core Screen listing (Ikeja)"),
 "Galaxy J4+": (18000, "Ong.ng Samsung J4 Plus Screen listing (Ikeja)"),
 "Galaxy J6": (25000, "GadgetWorldNG Jiji J6 2018/J600 listing"),
 "Galaxy J1 Mini": (11300, "PhoneXperts J1 Mini/J105 listing"),
 "Galaxy Tab E 8.0": (56700, "PhoneXperts Tab E 8.0 T3777 listing"),
 "Galaxy Tab S 8.4": (66000, "PhoneXperts Tab S 8.4 LTE/T705 listing"),
 "Galaxy Tab S2 9.7": (151000, "PhoneXperts Tab S2 9.7/T810 listing"),
 "Galaxy Tab S 10.5": (82200, "PhoneXperts Tab S 10.5/T800 listing"),
 "Galaxy A5 (2016)": (43100, "PhoneXperts TFT SM-A510F listing"),
 "Galaxy A7 (2016)": (29600, "PhoneXperts SM-A710F listing"),
 "Galaxy A8 (2018)": (81900, "PhoneXperts SM-A530 listing"),
 "Galaxy A5 (2017)": (16000, "GadgetWorld A5 2017 (A520) LCD listing (confirm current price)"),
}
NOTE20_KEYS = {"Galaxy Note20 Ultra", "Galaxy Note20 Ultra 5G"}

models = list(csv.DictReader(open(MODELS, encoding="utf-8")))
assert len(models) == 339, len(models)
so = {"Galaxy S": 0, "Galaxy Note": 1, "Galaxy A": 2, "Galaxy M": 3, "Galaxy F": 4,
      "Galaxy J": 5, "Galaxy Z": 6, "Other": 7}
def sortkey(r):
    return (so.get(r["series"], 9), (r["phoneModel"] or "").lower().replace("galaxy ", ""), (r["phoneModel"] or "").lower())
models.sort(key=sortkey)

# fold models: leave price blank (not confirmed) regardless of dict
FOLD_PREFIX = ("Galaxy Z Fold", "Galaxy Z Flip")

# ---- coverage vs import -------------------------------------------------------
imp = list(csv.DictReader(open(IMP, encoding="utf-8")))
def tiers(cat):
    rows = [r for r in imp if r["category"] == cat and
            ((r["phoneModel"] or "").lower().startswith("samsung") or
             (r["brand"] or "").lower() == "samsung")]
    bym, exact = defaultdict(list), defaultdict(list)
    for r in rows:
        bym[norm(r["phoneModel"])].append(r)
        for c in {x.upper() for x in code_re.findall(((r["product"] or "") + " " + (r["phoneModel"] or "")).upper())}:
            exact[c].append(r)
    cov, miss = [], []
    for s in models:
        m, c = s["phoneModel"], s["screenModelCode"]
        (cov if (bym.get(norm(m)) or (c and exact.get(c.upper()))) else miss).append(s)
    return cov, miss
_, missB = tiers(CHG)
_, missP = tiers(PWR)

wb = openpyxl.load_workbook(XL)
allws = wb["All_763_importable"]
def maxsku(pfx, ws):
    mx = 0
    for row in ws.iter_rows(min_row=2, max_col=2, values_only=True):
        m = re.match(pfx + r"-(\d+)", row[1] or "")
        if m: mx = max(mx, int(m.group(1)))
    return mx
maxBRD = maxsku("AUR-BRD", allws); maxPWR = maxsku("AUR-PWR", allws); maxSCR = maxsku("AUR-SCR", allws)

def scr_entry(s, i):
    price, basis = P.get(s["phoneModel"], (None, ""))
    if s["phoneModel"].startswith(FOLD_PREFIX):
        price, basis = None, "Foldable - Nigeria price not confirmed; check supplier before ordering"
    if not price and not basis:
        basis = "Nigeria price not found in listings checked (Dec 2026) - check supplier"
    return dict(series=s["series"], model=s["phoneModel"], code=s["screenModelCode"],
                codeStatus=s["codeStatus"], sku=f"AUR-SCR-{maxSCR + 1 + i:04d}",
                product=f"Samsung {s['phoneModel']} Screen Display ({s['screenModelCode']})",
                price=price, basis=basis, notes="")
scr_rows = [scr_entry(s, i) for i, s in enumerate(models)]
priced = [r for r in scr_rows if r["price"]]
print(f"Screens: {len(scr_rows)} priced={len(priced)} range=({min(r['price'] for r in priced)}, {max(r['price'] for r in priced)})")

hdr_src = allws[1]
def style_header(ws, values):
    for j, h in enumerate(values, 1):
        c = ws.cell(row=1, column=j, value=h); s = hdr_src[j - 1]
        c.font = copy(s.font); c.fill = copy(s.fill); c.alignment = copy(s.alignment); c.border = copy(s.border)

# ---------- Screens_Samsung sheet ----------
if "Screens_Samsung" in wb.sheetnames: del wb["Screens_Samsung"]
ws = wb.create_sheet("Screens_Samsung", wb.sheetnames.index("Screens_Tecno") + 1)
headers = ["Series", "Phone Model", "Screen model code", "Code status", "Proposed SKU", "Product",
           "Category", "Brand", "Nigeria price (NGN)", "Price basis / source", "Source URL", "Notes"]
style_header(ws, headers)
for i, r in enumerate(scr_rows, 2):
    vals = [r["series"], r["model"], r["code"], r["codeStatus"], r["sku"], r["product"], SCR, BRAND,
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
        pm = f"Samsung {s['phoneModel']}"
        if kind == "board":
            product = f"Samsung {s['screenModelCode']} board"
            desc = (f"ADDED Dec 2026 (coverage gap): downboard (charging board) for {pm} ({s['screenModelCode']}) "
                    f"— no supplier product/price yet; price needed before import/stocking. "
                    f"Code status: {s['codeStatus']}.")
        else:
            product = f"Samsung {s['screenModelCode']} power flex"
            desc = (f"ADDED Dec 2026 (coverage gap): power & volume flex for {pm} ({s['screenModelCode']}) "
                    f"— no supplier product/price yet; price needed before import/stocking. "
                    f"Code status: {s['codeStatus']}.")
        out.append(dict(product=product, sku=f"AUR-{'BRD' if kind=='board' else 'PWR'}-{start+i:04d}",
                        phoneModel=pm, desc=desc, model=s["phoneModel"], code=s["screenModelCode"]))
    return out
board_adds = gap_rows(missB, "board", maxBRD + 1)
power_adds = gap_rows(missP, "power", maxPWR + 1)

def row_key(vals): return (str(vals[4]).casefold(), str(vals[0]).casefold())
def insert_sorted(ws, cat, values_list):
    for vals in sorted(values_list, key=row_key):
        start = end = None
        for row in ws.iter_rows(min_row=2, max_row=ws.max_row):
            if row[3].value == BRAND and row[2].value == cat:
                if start is None: start = row[0].row
                end = row[0].row
        assert start is not None, (ws.title, cat)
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
    desc = (f"Screen display for Samsung {r['model']} ({r['code']}). Nigeria price: {r['basis']}. "
            f"Code status: {r['codeStatus']}.")
    vals = [r["product"], r["sku"], SCR, BRAND, f"Samsung {r['model']}",
            r["price"], (r["price"] * 100 if r["price"] else None), None, None, 0, 5, "DRAFT", desc, None]
    rr = scr_start + i
    for j, v in enumerate(vals, 1):
        cell = allws.cell(row=rr, column=j, value=v)
        t = allws.cell(row=2, column=j)
        cell.font = copy(t.font); cell.fill = copy(t.fill); cell.alignment = copy(t.alignment)
        cell.border = copy(t.border)
        if j in (6, 7, 8, 9) and v: cell.number_format = '#,##0'
allws.auto_filter.ref = f"A1:N{allws.max_row}"

# ---------- Added_Samsung sheet ----------
if "Added_Samsung" in wb.sheetnames: del wb["Added_Samsung"]
wa = wb.create_sheet("Added_Samsung", wb.sheetnames.index("Screens_Samsung") + 1)
style_header(wa, [c.value for c in allws[1]])
add_all = bvals + pvals + [[r["product"], r["sku"], SCR, BRAND, f"Samsung {r['model']}", r["price"],
                            (r["price"] * 100 if r["price"] else None), None, None, 0, 5, "DRAFT",
                            f"Screen display for Samsung {r['model']} ({r['code']}). Nigeria price: {r['basis']}.", None]
                           for r in scr_rows]
for i, vals in enumerate(add_all, 2):
    for j, v in enumerate(vals, 1):
        wa.cell(row=i, column=j, value=v)
for j, w_ in enumerate([44, 16, 20, 10, 22, 14, 14, 14, 14, 8, 12, 10, 70, 16], 1):
    wa.column_dimensions[get_column_letter(j)].width = w_
wa.freeze_panes = "A2"; wa.auto_filter.ref = f"A1:N{wa.max_row}"

# ---------- Summary ----------
summ = wb["Summary"]
for row in summ.iter_rows(min_row=2):
    cat, br = row[0].value, row[1].value
    if br == BRAND and cat == CHG: row[2].value += len(board_adds)
    if br == BRAND and cat == PWR: row[2].value += len(power_adds)
tmpl2 = list(summ[2])
summ.append([SCR, BRAND, len(scr_rows), min(r["price"] for r in priced), max(r["price"] for r in priced)])
rr = summ.max_row
for j, c in enumerate(summ[rr], 1):
    t = tmpl2[j - 1]
    c.font = copy(t.font); c.fill = copy(t.fill); c.alignment = copy(t.alignment); c.border = copy(t.border)

wb.save(XL)

# ---------- CSVs ----------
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

print(f"Saved. Downboards added={len(board_adds)} (AUR-BRD-{maxBRD+1:04d}..{maxBRD+len(board_adds):04d}); "
      f"Power added={len(power_adds)} (AUR-PWR-{maxPWR+1:04d}..{maxPWR+len(power_adds):04d}); "
      f"Screens={len(scr_rows)} (AUR-SCR-{maxSCR+1:04d}..{maxSCR+len(scr_rows):04d}) priced={len(priced)}")
print("All rows now:", allws.max_row - 1)
