#!/usr/bin/env python3
"""OPPO programme (Dec 2026), mirroring the Infinix/Itel/Tecno/Samsung/Redmi rounds:
1. Screens_OPPO sheet — all 261 OPPO search models (oppo-models.csv) with
   CPH/P-code model numbers + Nigeria prices where found on the web.
2. Added_OPPO sheet — coverage-gap adds vs the 764-row supplier import:
   downboards + power/volume flexes with blank prices (price needed), stock 0.
3. Workbook catalogue: gap adds inserted into All_763_importable +
   Charging_boards / Power_volume_flex; ALL 261 screens appended to All
   (Screens & Displays block, after Redmi). Blank prices never invented,
   stock 0, DRAFT, SKU sequences continued from workbook maxima.
4. Summary counts updated; CSVs: oppo-screens.csv,
   added-oppo-downboards.csv, added-oppo-powerflex.csv.
Matching mirrors the coverage check: phone-model name (case-insensitive +
supplier-shorthand aliases) or exact model code. Import rows carry no codes,
so name matching does most of the work. Note: many OPPO-brand import rows
carry Infinix/Tecno phoneModels (supplier mislabels) — they match nothing.
"""
import csv, re
from collections import defaultdict
from copy import copy
import openpyxl
from openpyxl.utils import get_column_letter

XL = "data/brand-corrected-import/Brand-Corrected-Price-List.xlsx"
IMP = "data/brand-corrected-with-prices.csv"
MODELS = "data/brand-corrected-import/oppo-models.csv"
OUT_SCR = "data/brand-corrected-import/oppo-screens.csv"
OUT_BRD = "data/brand-corrected-import/added-oppo-downboards.csv"
OUT_PWR = "data/brand-corrected-import/added-oppo-powerflex.csv"
CHG, PWR, SCR = "Charging Ports & Flex", "Power & Volume Flex", "Screens & Displays"
BRAND = "OPPO"
TODAY = "2026-12-27"

code_re = re.compile(r"\b(?:CPH\d{4}|[A-Z]{4}\d{2}|OPD\d{4})\b")
ALIAS = {"a74 4g": "a74", "a76 4g": "a76", "a58 4g": "a58", "a60 4g": "a60",
         "a93 4g": "a93", "a78 4g": "a78", "a77 4g": "a77 (2022)", "a12 2020": "a12",
         "reno 3 4g": "reno 3", "reno 4 4g": "reno 4", "reno 5 4g": "reno 5",
         "a33": "a33 (2020)"}
def norm(pm):
    p = (pm or "").strip()
    if p.lower().startswith("oppo "): p = p[5:].strip()
    elif p.lower().startswith("oppo"): p = p[4:].strip()
    k = re.sub(r"\s+", " ", p.lower().strip())
    k = re.sub(r"\s+board$", "", k)
    k = re.sub(r"\s*\+\s*", "+", k)
    k = re.sub(r"^reno(\d)", r"reno \1", k)
    k = re.sub(r"reno (\d+) ([a-z])", r"reno \1\2", k)
    return ALIAS.get(k, k)

# Nigeria screen prices (NGN). Basis recorded per model; unlisted = not found.
P = {
 "Oppo A37": (14000, "GadgetWorld NG TFT assembly listing"),
 "Oppo A59 (2016)": (13500, "GadgetWorld NG combo listing (A59/F1s/A59s TFT)"),
 "Oppo F1s": (13500, "GadgetWorld NG combo listing (A59/F1s/A59s TFT)"),
 "Oppo A1k": (16000, "GadgetWorldNG Jiji listing (Ikeja)"),
 "Oppo A3s": (16000, "GadgetWorldNG Jiji listing (A5/A3S combo, Abuja)"),
 "Oppo A5": (16000, "GadgetWorldNG Jiji listing (A5/A3S combo, Abuja)"),
 "Oppo A12": (15000, "GadgetWorld NG LCD replacement listing; Jiji GWNG same price"),
 "Oppo A15": (17300, "PhoneXperts NG TFT listing (A15/A15s/A16K)"),
 "Oppo A15s": (17300, "PhoneXperts NG TFT listing (A15/A15s/A16K)"),
 "Oppo A16k": (17300, "PhoneXperts NG TFT listing (A15/A15s/A16K)"),
 "Oppo A16": (17500, "PhoneXperts NG original listing (A16/A16S/A54S)"),
 "Oppo A16s": (17500, "PhoneXperts NG original listing (A16/A16S/A54S)"),
 "Oppo A54s": (17500, "PhoneXperts NG original listing (A16/A16S/A54S)"),
 "Oppo A18": (17000, "PhoneXperts NG OEM listing"),
 "Oppo A38": (17100, "PhoneXperts NG OEM listing"),
 "Oppo A11": (19000, "PhoneXperts NG original listing (A11/A8/A5 2020/A9 2020/A11X/A31 combo)"),
 "Oppo A8": (19000, "PhoneXperts NG original listing (A11/A8/A5 2020/A9 2020/A11X/A31 combo)"),
 "Oppo A5 (2020)": (19000, "PhoneXperts NG original listing (A11/A8/A5 2020/A9 2020/A11X/A31 combo)"),
 "Oppo A9 (2020)": (19000, "PhoneXperts NG original listing (A11/A8/A5 2020/A9 2020/A11X/A31 combo)"),
 "Oppo A11x": (19000, "PhoneXperts NG original listing (A11/A8/A5 2020/A9 2020/A11X/A31 combo)"),
 "Oppo A31": (19000, "PhoneXperts NG original listing (A11/A8/A5 2020/A9 2020/A11X/A31 combo)"),
 "Oppo A53 (2020)": (17300, "PhoneXperts NG listing (A53 2020/A53s)"),
 "Oppo A53s": (17300, "PhoneXperts NG listing (A53 2020/A53s)"),
 "Oppo A73 5G": (20500, "PhoneXperts NG listing (CPH2161)"),
 "Oppo A93 5G": (44500, "PhoneXperts NG original listing (PCGM00)"),
 "Oppo Reno3": (52700, "PhoneXperts NG OLED combo listing (Reno3/Reno3 5G/Reno3 Youth/A91/F15/F17/A73/Find X2 Lite)"),
 "Oppo Reno3 5G": (52700, "PhoneXperts NG OLED combo listing (Reno3/Reno3 5G/Reno3 Youth/A91/F15/F17/A73/Find X2 Lite)"),
 "Oppo Reno3 Youth": (52700, "PhoneXperts NG OLED combo listing (Reno3/Reno3 5G/Reno3 Youth/A91/F15/F17/A73/Find X2 Lite)"),
 "Oppo A91": (52700, "PhoneXperts NG OLED combo listing (Reno3/Reno3 5G/Reno3 Youth/A91/F15/F17/A73/Find X2 Lite)"),
 "Oppo F15": (52700, "PhoneXperts NG OLED combo listing (Reno3/Reno3 5G/Reno3 Youth/A91/F15/F17/A73/Find X2 Lite)"),
 "Oppo F17": (52700, "PhoneXperts NG OLED combo listing (Reno3/Reno3 5G/Reno3 Youth/A91/F15/F17/A73/Find X2 Lite)"),
 "Oppo A73": (52700, "PhoneXperts NG OLED combo listing (Reno3/Reno3 5G/Reno3 Youth/A91/F15/F17/A73/Find X2 Lite)"),
 "Oppo Find X2 Lite": (52700, "PhoneXperts NG OLED combo listing (Reno3/Reno3 5G/Reno3 Youth/A91/F15/F17/A73/Find X2 Lite)"),
 "Oppo A54": (18800, "Jiji listing (A54/A55/A33 original screen, Ikeja)"),
 "Oppo A55": (18800, "Jiji listing (A54/A55/A33 original screen, Ikeja)"),
 "Oppo A33 (2020)": (18800, "Jiji listing (A54/A55/A33 original screen, Ikeja)"),
 "Oppo A56": (18900, "PhoneXperts NG original listing (A56 5G/A55 5G combo)"),
 "Oppo A55 5G": (18900, "PhoneXperts NG original listing (A56 5G/A55 5G combo)"),
 "Oppo A59 5G": (33200, "PhoneXperts NG OEM listing with frame"),
 "Oppo A2": (34100, "PhoneXperts NG OEM listing with frame (A2 5G, PJB110)"),
 "Oppo A58": (27000, "PhoneXperts NG OEM listing with frame (A58/A78)"),
 "Oppo A78": (27000, "PhoneXperts NG OEM listing with frame (A58/A78)"),
 "Oppo A57": (27000, "PhoneXperts NG OEM listing with frame (A57 4G)"),
 "Oppo A78 5G": (38000, "Ong.ng/Jiji listing (A78 5G original screen, Ikeja)"),
 "Oppo A76": (18000, "Ong.ng listing (A76 screen, Ikeja)"),
 "Oppo Reno": (110500, "PhoneXperts NG original listing (Reno/Reno 5G)"),
 "Oppo Reno 5G": (110500, "PhoneXperts NG original listing (Reno/Reno 5G)"),
 "Oppo Reno5": (158500, "PhoneXperts NG original listing (Reno5 4G/Reno5 K)"),
 "Oppo Reno5 5G": (176400, "PhoneXperts NG original OLED listing (Reno5 5G/Reno7 5G PEGM00 family)"),
 "Oppo Reno5 F": (26000, "Jiji listing (Reno5F/5Z screen, Ikeja)"),
 "Oppo Reno7 5G": (60000, "Jiji listing (Reno7 OLED screen, Ikeja)"),
 "Oppo Reno8": (70000, "Jiji listing (Reno8 original AMOLED screen, Ikeja)"),
 "Oppo Reno8 T": (90000, "Jiji listing (Reno8T AMOLED screen, Ikeja)"),
 "Oppo Reno11 5G": (50000, "Jiji listing (Reno 11 original screen, Ikeja)"),
 "Oppo Reno3 Pro 5G": (30000, "Jiji listing (Reno3pro 5g curved screen, Owerri)"),
 "Oppo Reno4 SE": (84700, "PhoneXperts NG OLED combo listing (Reno4 SE/Reno5 Z/Reno6 Z/Reno5 F/F19 Pro/A94/A94 5G/A95 5G)"),
 "Oppo Reno5 Z": (84700, "PhoneXperts NG OLED combo listing (Reno4 SE/Reno5 Z/Reno6 Z/Reno5 F/F19 Pro/A94/A94 5G/A95 5G)"),
 "Oppo Reno6 Z 5G": (84700, "PhoneXperts NG OLED combo listing (Reno4 SE/Reno5 Z/Reno6 Z/Reno5 F/F19 Pro/A94/A94 5G/A95 5G)"),
 "Oppo A94": (84700, "PhoneXperts NG OLED combo listing (Reno4 SE/Reno5 Z/Reno6 Z/Reno5 F/F19 Pro/A94/A94 5G/A95 5G)"),
 "Oppo A94 5G": (84700, "PhoneXperts NG OLED combo listing (Reno4 SE/Reno5 Z/Reno6 Z/Reno5 F/F19 Pro/A94/A94 5G/A95 5G)"),
 "Oppo A95 5G": (84700, "PhoneXperts NG OLED combo listing (Reno4 SE/Reno5 Z/Reno6 Z/Reno5 F/F19 Pro/A94/A94 5G/A95 5G)"),
 "Oppo F19 Pro": (84700, "PhoneXperts NG OLED combo listing names F19 Pro 4G (Reno4 SE family)"),
 "Oppo Find X2": (220000, "Jiji listing (Find X2 original OLED screen, Ikeja)"),
 "Oppo Find X3 Pro": (140000, "Ong.ng listing (Find X3 Pro original screen with fingerprint, Ikeja)"),
 "Oppo R7s Plus": (38400, "PhoneXperts NG original listing for OPPO R7s (apply to R7s Plus - confirm)"),
 "Oppo R9 Plus": (54600, "PhoneXperts NG TFT listing with frame"),
 "Oppo R17 Pro": (73000, "PhoneXperts NG original listing"),
 "Oppo RX17 Pro": (73000, "PhoneXperts NG original listing (same hardware as R17 Pro)"),
 "Oppo R9": (29800, "PhoneXperts NG TFT listing with frame (white)"),
 "Oppo F7": (16000, "GadgetWorldNG Jiji listing (F7/A3 combo, Ikeja)"),
 "Oppo A3 (2018)": (16000, "GadgetWorldNG Jiji listing (F7/A3 combo, Ikeja)"),
}

models = list(csv.DictReader(open(MODELS, encoding="utf-8")))
assert len(models) == 261, len(models)
so = {"Oppo Reno": 0, "Oppo F": 1, "Oppo A": 2, "Oppo K": 3, "Oppo Find": 4, "Other": 5}
def sortkey(r):
    k = (r["phoneModel"] or "").lower().replace("oppo ", "")
    return (so.get(r["series"], 9), k, (r["phoneModel"] or "").lower())
models.sort(key=sortkey)

imp = list(csv.DictReader(open(IMP, encoding="utf-8")))
def tiers(cat):
    rows = [r for r in imp if r["category"] == cat and
            ((r["phoneModel"] or "").lower().startswith("oppo") or
             (r["brand"] or "").lower() == "oppo")]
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

# ---------- Screens_OPPO sheet ----------
if "Screens_OPPO" in wb.sheetnames: del wb["Screens_OPPO"]
ws = wb.create_sheet("Screens_OPPO", wb.sheetnames.index("Screens_Redmi") + 1)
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
            product = f"OPPO {s['screenModelCode']} board" if s["screenModelCode"] else f"{pm} Charging Board"
            desc = (f"ADDED Dec 2026 (coverage gap): downboard (charging board) for {pm}{codefrag(s)} "
                    f"— no supplier product/price yet; price needed before import/stocking. {codenote}")
        else:
            product = f"OPPO {s['screenModelCode']} power flex" if s["screenModelCode"] else f"{pm} Power Flex"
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

# ---------- Added_OPPO sheet ----------
if "Added_OPPO" in wb.sheetnames: del wb["Added_OPPO"]
wa = wb.create_sheet("Added_OPPO", wb.sheetnames.index("Screens_OPPO") + 1)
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
