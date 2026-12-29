#!/usr/bin/env python3
"""Redmi programme (Dec 2026), mirroring the Infinix/Itel/Tecno/Samsung rounds:
1. Screens_Redmi sheet — all 176 Redmi search models (redmi-models.csv) with
   Xiaomi model number + Nigeria prices where found on the web.
2. Added_Redmi sheet — coverage-gap adds vs the 764-row supplier import:
   downboards + power/volume flexes with blank prices (price needed), stock 0.
3. Workbook catalogue: gap adds inserted into All_763_importable +
   Charging_boards / Power_volume_flex; ALL 176 screens appended to All
   (Screens & Displays block, after Samsung). Blank prices never invented,
   stock 0, DRAFT, SKU sequences continued from workbook maxima.
4. Summary counts updated; CSVs: redmi-screens.csv,
   added-redmi-downboards.csv, added-redmi-powerflex.csv.
Matching mirrors the coverage check: phone-model name (case-insensitive +
supplier-shorthand aliases) or exact Xiaomi model number. Import rows carry
no model numbers, so name matching does most of the work.
"""
import csv, re
from collections import defaultdict
from copy import copy
import openpyxl
from openpyxl.utils import get_column_letter

XL = "data/brand-corrected-import/Brand-Corrected-Price-List.xlsx"
IMP = "data/brand-corrected-with-prices.csv"
MODELS = "data/brand-corrected-import/redmi-models.csv"
OUT_SCR = "data/brand-corrected-import/redmi-screens.csv"
OUT_BRD = "data/brand-corrected-import/added-redmi-downboards.csv"
OUT_PWR = "data/brand-corrected-import/added-redmi-powerflex.csv"
CHG, PWR, SCR = "Charging Ports & Flex", "Power & Volume Flex", "Screens & Displays"
BRAND = "Redmi"
TODAY = "2026-12-27"

code_re = re.compile(r"\b(?:\d{6}[A-Z]{2}|\d{5}[A-Z]{4}|M\d{4}[A-Z]{3,5})\b")
ALIAS = {"note12p 5g": "note 12 pro 5g", "note12 5g": "note 12 pro 5g", "note12 4g": "note 12",
         "note13 4g": "note 13", "note14 4g": "note 14", "a54g": "a5", "k805g": "k80",
         "6pro": "6 pro", "note12 pro": "note 12 pro"}
def norm(pm):
    p = (pm or "").strip()
    if p.lower().startswith("redmi "): p = p[6:].strip()
    elif p.lower().startswith("redmi"): p = p[5:].strip()
    k = re.sub(r"\s+", " ", p.lower().strip())
    k = re.sub(r"\s+board$", "", k)
    k = re.sub(r"\s*\+\s*", "+", k)
    k = re.sub(r"^note(\d)", r"note \1", k)
    return ALIAS.get(k, k)

# Nigeria screen prices (NGN). Basis recorded per model; unlisted = not found.
P = {
 "Redmi 5A": (13500, "GadgetWorld NG TFT assembly listing (confirm current price)"),
 "Redmi 9A": (17000, "GadgetWorld NG combo listing (9A/9C/9C NFC/9AT/9i/9 Activ/C31)"),
 "Redmi 9AT": (17000, "GadgetWorld NG combo listing (9A/9C/9C NFC/9AT/9i/9 Activ/C31)"),
 "Redmi 9C": (17000, "GadgetWorld NG combo listing (9A/9C/9C NFC/9AT/9i/9 Activ/C31)"),
 "Redmi 9i": (17000, "GadgetWorld NG combo listing (9A/9C/9C NFC/9AT/9i/9 Activ/C31)"),
 "Redmi 10A": (22200, "PhoneXperts NG original combo listing incl. 10A"),
 "Redmi 9": (25800, "Jumia NG (Phonezio) Redmi 9/9 Prime touchscreen assembly listing"),
 "Redmi 9 Prime": (25800, "Jumia NG (Phonezio) Redmi 9/9 Prime touchscreen assembly listing"),
 "Redmi 9T": (17500, "GadgetWorld NG listing (Note 9 4G/9 Power/9T, M2010J19SC)"),
 "Redmi 9 Power": (17500, "GadgetWorld NG listing (Note 9 4G/9 Power/9T, M2010J19SC)"),
 "Redmi 10": (24000, "GadgetWorldNG Jiji listing (Abuja)"),
 "Redmi 10C": (18000, "GadgetWorld NG combo listing (10C/Redmi 10 India)"),
 "Redmi 12": (23950, "Jumia NG screen replacement listing"),
 "Redmi 12C": (19950, "Jumia NG screen replacement listing"),
 "Redmi 13C": (23600, "PhoneXperts NG original assembly listing (13C 4G/5G)"),
 "Redmi 13C 5G": (23600, "PhoneXperts NG original assembly listing (13C 4G/5G)"),
 "Redmi 14C": (19990, "Jumia NG screen replacement listing"),
 "Redmi 10X 4G": (18500, "GadgetWorld NG listing (shared with Redmi Note 9)"),
 "Redmi Note 3": (20000, "Jumia NG screen replacement listing"),
 "Redmi Note 7": (16000, "GadgetWorld NG listing (Note 7/Note 7 Pro)"),
 "Redmi Note 7 Pro": (16000, "GadgetWorld NG listing (Note 7/Note 7 Pro)"),
 "Redmi Note 8": (21800, "PhoneXperts NG TFT assembly listing"),
 "Redmi Note 9": (18500, "GadgetWorld NG listing (Note 9/Redmi 10X 4G)"),
 "Redmi Note 9 4G": (17500, "GadgetWorld NG listing (M2010J19SC)"),
 "Redmi Note 9 5G": (19000, "GadgetWorld NG listing (M2007J22C)"),
 "Redmi Note 9T 5G": (19000, "GadgetWorld NG listing (Note 9 5G/9T 5G, M2007J22C)"),
 "Redmi Note 9S": (20000, "GadgetWorldNG Jiji listing (Note 9S/Note 9 Pro assembly)"),
 "Redmi Note 9 Pro": (20000, "GadgetWorldNG Jiji listing (Note 9S/Note 9 Pro assembly)"),
 "Redmi Note 10 5G": (32500, "Jumia NG listing (Note 10 5G/Poco M3 Pro/Note 10T 5G/Note 11SE combo)"),
 "Redmi Note 10 Pro 5G": (22500, "GadgetWorld NG listing (21061110AG)"),
 "Redmi Note 10 Pro": (89500, "Jumia NG AMOLED combo listing (Note 10 Pro 4G family) - TFT version also listed at NGN25,000"),
 "Redmi Note 10 Pro Max": (89500, "Jumia NG AMOLED combo listing (Note 10 Pro 4G family) - TFT version also listed at NGN25,000"),
 "Redmi Note 11": (18500, "GadgetWorld NG listing (21121119SC)"),
 "Redmi Note 11S": (28950, "Jumia NG listing (Note 11/11S/Poco M4 Pro combo, generic)"),
 "Redmi Note 11 Pro 4G": (89500, "Jumia NG AMOLED combo listing (Note 11 Pro 4G in Note 10 Pro family)"),
 "Redmi Note 12 Pro 4G": (89500, "Jumia NG AMOLED combo listing (Note 12 Pro 4G in Note 10 Pro family)"),
 "Redmi Note 11 Pro (China)": (71000, "GadgetWorld NG listing (Note 11 Pro China/11 Pro+ 5G)"),
 "Redmi Note 11 Pro+ 5G": (71000, "GadgetWorld NG listing (Note 11 Pro China/11 Pro+ 5G)"),
 "Redmi Note 11T Pro": (44800, "PhoneXperts NG listing (Note 11T Pro/11T Pro+/Poco X4 GT)"),
 "Redmi Note 11T Pro+": (44800, "PhoneXperts NG listing (Note 11T Pro/11T Pro+/Poco X4 GT)"),
 "Redmi Note 12": (23950, "Jumia NG TFT screen replacement listing"),
 "Redmi Note 12 Pro": (27000, "GadgetWorldNG Jiji listing (Note 12/Note 12 Pro replacement)"),
 "Redmi Note 13": (219300, "PhoneXperts NG original AMOLED listing"),
 "Redmi Note 13 Pro": (174700, "PhoneXperts NG original AMOLED listing (4G model)"),
 "Redmi Note 13 Pro 5G": (187000, "Jumia NG (Phonezio) AMOLED screen with frame listing"),
 "Redmi Note 13 5G": (77700, "PhoneXperts NG original AMOLED listing with frame"),
 "Redmi Note 14": (24950, "Jumia NG listing shared with Note 13 4G (full screen replacement)"),
}

models = list(csv.DictReader(open(MODELS, encoding="utf-8")))
assert len(models) == 176, len(models)
so = {"Redmi Note": 0, "Redmi": 1, "Redmi K": 2, "Redmi Turbo": 3, "Redmi A": 4, "Other": 5}
def sortkey(r):
    k = (r["phoneModel"] or "").lower().replace("redmi ", "")
    return (so.get(r["series"], 9), k, (r["phoneModel"] or "").lower())
models.sort(key=sortkey)

imp = list(csv.DictReader(open(IMP, encoding="utf-8")))
def tiers(cat):
    rows = [r for r in imp if r["category"] == cat and
            ((r["phoneModel"] or "").lower().startswith("redmi") or
             (r["brand"] or "").lower() == "redmi")]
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
print(f"Screens: {len(scr_rows)} priced={len(priced)} range=({min(r['price'] for r in priced)}, {max(r['price'] for r in priced)})")

hdr_src = allws[1]
def style_header(ws, values):
    for j, h in enumerate(values, 1):
        c = ws.cell(row=1, column=j, value=h); s = hdr_src[j - 1]
        c.font = copy(s.font); c.fill = copy(s.fill); c.alignment = copy(s.alignment); c.border = copy(s.border)

# ---------- Screens_Redmi sheet ----------
if "Screens_Redmi" in wb.sheetnames: del wb["Screens_Redmi"]
ws = wb.create_sheet("Screens_Redmi", wb.sheetnames.index("Screens_Samsung") + 1)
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
        codenote = f"Code status: {s['codeStatus']}."
        if kind == "board":
            product = f"Redmi {s['screenModelCode']} board" if s["screenModelCode"] else f"{pm} Charging Board"
            desc = (f"ADDED Dec 2026 (coverage gap): downboard (charging board) for {pm}{codefrag(s)} "
                    f"— no supplier product/price yet; price needed before import/stocking. {codenote}")
        else:
            product = f"Redmi {s['screenModelCode']} power flex" if s["screenModelCode"] else f"{pm} Power Flex"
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

# ---------- Added_Redmi sheet ----------
if "Added_Redmi" in wb.sheetnames: del wb["Added_Redmi"]
wa = wb.create_sheet("Added_Redmi", wb.sheetnames.index("Screens_Redmi") + 1)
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
