#!/usr/bin/env python3
"""Tecno programme (Dec 2026), mirroring the Infinix/Itel rounds:
1. Screens_Tecno sheet — all 211 Tecno search models (tecno-models.csv) with own
   screen/model code + Nigeria prices where found on the web (54 models priced).
2. Added_Tecno sheet — coverage-gap adds vs the supplier import: downboard adds
   (no charging-board product), power-flex adds (no power-flex product), each with
   probable-variant tables and a full coverage table (211 models).
3. Workbook catalogue: downboard adds into All_763_importable + Charging_boards,
   power adds into All + Power_volume_flex, ALL 211 screens into All
   (Screens & Displays block, after Itel). Blank prices (never invented),
   stock 0, DRAFT, SKU sequences continued from the workbook maxima.
4. Summary counts updated; CSVs: tecno-screens.csv,
   added-tecno-downboards.csv, added-tecno-powerflex.csv.
Matching mirrors coverage-check.py/tecon analysis: phone-model name
(case-insensitive + supplier-shorthand aliases) or exact code; base-code
variant = probable. Tecno codes are short ([A-Z]{1,3}\\d{1,2}[A-Z]{0,2}).
"""
import csv, re
from collections import defaultdict
from copy import copy
import openpyxl
from openpyxl.utils import get_column_letter

XL = "data/brand-corrected-import/Brand-Corrected-Price-List.xlsx"
SRC = "data/brand-corrected-with-prices.csv"
MODELS = "data/brand-corrected-import/tecno-models.csv"
OUT_SCR = "data/brand-corrected-import/tecno-screens.csv"
OUT_BRD = "data/brand-corrected-import/added-tecno-downboards.csv"
OUT_PWR = "data/brand-corrected-import/added-tecno-powerflex.csv"
CHG, PWR = "Charging Ports & Flex", "Power & Volume Flex"
BRAND = "Tecno"
code_re = re.compile(r"\b[A-Z]{1,3}\d{1,2}[A-Z]{0,2}\b")

def base(c):
    return re.sub(r"([0-9])[A-Z]+$", r"\1", c.upper()) if c else ""

ALIAS = {"spk go3": "spark go 3", "spk30 4g": "spark 30"}
def norm(pm):
    p = (pm or "").strip()
    if p.lower().startswith("tecno "):
        p = p[6:].strip()
    k = re.sub(r"\s+", " ", p.lower().strip())
    k = re.sub(r"\s+board$", "", k)
    return ALIAS.get(k, k)

PX_SPARK8C = "https://phonexperts.ng/product/tft-lcd-screen-for-tecno-spark-8c-with-digitizer-full-assembly/"
PX_KG8 = "https://phonexperts.ng/product/tft-lcd-screen-for-tecno-spark-8-pro-kg8-camon-19-neo-infinix-hot-20s-with-digitizer-full-assembly/"
PX_POP5 = "https://phonexperts.ng/product/tft-lcd-screen-for-tecno-pop-5-pop-5-pro-bd4j-bd4h-pop-5x-lte-bd4-bd4i-bd4a-with-digitizer-full-assembly/"
PX_C19P5 = "https://phonexperts.ng/product/for-tecno-camon-19-pro-5g-oem-lcd-screen-with-digitizer-full-assembly/"
PX_C19NEO = "https://phonexperts.ng/product/oem-lcd-screen-for-tecno-camon-19-neo-with-digitizer-full-assembly/"
PX_SPARK20C = "https://phonexperts.ng/product/for-tecno-spark-20c-bg7n-oem-lcd-screen-with-digitizer-full-assembly/"
GW_POP5 = "https://gadgetworld.com.ng/product/tft-lcd-screen-for-tecno-pop-5-bd2-bd2p-bd3-bd1-with-digitizer-full-assembly/"
JIJI_T = "https://jiji.ng/11-phone-screens/tecno"
JIJI_S = "https://jiji.ng/11-phone-screens/tecno-spark"
JIJI_C = "https://jiji.ng/11-phone-screens/tecno-camon"
ONG_T = "https://ong.ng/s_11-phone-screens/t_tecno"

P = {
 "Spark 4 Lite": (14500, "GadgetWorld NG (Lagos), TFT assembly (KC8S listing)", "", ""),
 "Spark 6": (21300, "PhoneXperts NG (Lekki, Lagos), TFT assembly (KE7 listing)", "", ""),
 "Spark 7T": (14500, "GadgetWorld NG (Lagos), TFT assembly (KF6p listing)", "", ""),
 "Spark 8C": (18900, "PhoneXperts NG (Lekki, Lagos), TFT assembly (KG5/KG5H/KG5K/KG5J listing)", PX_SPARK8C, "GadgetWorld NG lists ₦15,000 for KG5K/KG5J"),
 "Spark Go 2022": (18900, "PhoneXperts NG (Lekki, Lagos), TFT assembly (KG5/KG5H/KG5K/KG5J listing)", PX_SPARK8C, "Shared KG5 assembly listing with Spark 8C"),
 "Spark 8 Pro": (28000, "PhoneXperts NG (Lekki, Lagos), TFT assembly (KG8 listing)", PX_KG8, "Listing also covers Camon 19 Neo / Infinix Hot 20S"),
 "Spark 8 Plus": (23500, "Jiji NG seller listing (Delta, Uvwie), original replacement", JIJI_S, ""),
 "Spark 9": (20000, "Jiji NG seller listing, original screen", JIJI_S, ""),
 "Spark 9 Pro": (19800, "PhoneXperts NG (Lekki, Lagos), OEM assembly", "", ""),
 "Spark Power 2": (11500, "Jiji NG seller listing (LC8 replacement)", JIJI_S, "Listing also mentions LC7/LC75 - confirm exact model"),
 "Spark 20C": (21800, "PhoneXperts NG (Lekki, Lagos), OEM assembly (BG7n listing)", PX_SPARK20C, ""),
 "Spark 20 Pro": (29500, "PhoneXperts NG (Lekki, Lagos), OEM assembly (KJ6 listing)", "", ""),
 "Spark 20 Pro 5G": (29500, "PhoneXperts NG (Lekki, Lagos), OEM assembly (KJ8 listing)", "", ""),
 "Spark 30": (18500, "Jiji NG seller listing, original screen with frame (KL6)", JIJI_S, ""),
 "Spark 40": (20000, "Jiji NG seller listing (Ikeja, Lagos), original screen (KM5)", JIJI_T, "Compatible listing at ₦15,000 also seen"),
 "Spark 40 Pro": (55000, "Jiji NG seller listing (Ikeja, Lagos), original AMOLED (KM6)", JIJI_T, ""),
 "Spark 40 Pro+": (55000, "Jiji NG seller listing (Ikeja, Lagos), original AMOLED (KM7)", JIJI_S, ""),
 "Spark Go 2024": (20500, "Jiji NG seller listing, screen with frame (BG6)", JIJI_T, ""),
 "Pop 5": (15000, "GadgetWorld NG (Lagos pickups), TFT assembly (BD2/BD2p/BD3/BD1 listing)", GW_POP5, "PhoneXperts covers BD4 family under Pop 5 LTE/Pro"),
 "Pop 5 LTE": (17600, "PhoneXperts NG (Lekki, Lagos), TFT assembly (BD4/BD4J combo listing)", PX_POP5, "Shared listing with Pop 5 Pro"),
 "Pop 5 Pro": (17600, "PhoneXperts NG (Lekki, Lagos), TFT assembly (BD4/BD4J combo listing)", PX_POP5, "Shared listing with Pop 5 LTE"),
 "Pop 8": (15000, "Ong.ng marketplace listing (Lagos, Ikeja)", ONG_T, ""),
 "Pop 9": (15000, "Jiji NG seller listing (Ikeja, Lagos)", JIJI_T, ""),
 "Pop 10": (15000, "Jiji NG seller listing (Ikeja, Lagos)", JIJI_T, ""),
 "Camon 12": (14500, "GadgetWorld NG (Lagos), TFT assembly", "", ""),
 "Camon 15 Pro": (12500, "Jiji NG seller listing (Ikeja, Lagos), CD8 replacement", JIJI_C, "Listing also covers Camon 15 Premier (CD8J)"),
 "Camon 16": (15500, "Jiji NG seller listing (Ikeja, Lagos), CE7 replacement", JIJI_C, "Listing also covers Pova (LD7)"),
 "Camon 17": (14000, "Jiji NG seller listing, CG6 replacement", JIJI_C, "PhoneXperts OEM assembly quoted ₦30,600"),
 "Camon 17 Pro": (43900, "PhoneXperts NG (Lekki, Lagos), OEM assembly with frame", "", ""),
 "Camon 18": (23500, "Jiji NG seller listing (Delta, Uvwie), original replacement", JIJI_C, ""),
 "Camon 18i": (19400, "PhoneXperts NG (Lekki, Lagos), TFT assembly (CG6 listing)", "", "CG6 code shared with Camon 17 - confirm model"),
 "Camon 19": (20000, "Jiji NG seller listing (Ikeja, Lagos), original screen (CI6)", JIJI_C, "PhoneXperts OEM (CI6n) quoted ₦27,000"),
 "Camon 19 Neo": (27400, "PhoneXperts NG (Lekki, Lagos), OEM assembly", PX_C19NEO, "Shared KG8 listing at ₦28,000 under Spark 8 Pro"),
 "Camon 19 Pro": (28700, "PhoneXperts NG (Lekki, Lagos), OEM assembly", PX_C19P5, "Listed alongside the Camon 19 Pro 5G page"),
 "Camon 19 Pro 5G": (28700, "PhoneXperts NG (Lekki, Lagos), OEM assembly (CI7n listing)", PX_C19P5, ""),
 "Camon 20": (20000, "Jiji NG seller listing (Ikeja, Lagos), incell LCD replacement (CK6)", JIJI_C, "Original AMOLED screens listed ₦50,000-₦60,000 on Jiji"),
 "Camon 20 Pro": (50000, "Jiji NG seller listing (Ikeja, Lagos), original OLED (CK7 in CK6/CK7/CK8/CK9 listing)", JIJI_C, ""),
 "Camon 20 Pro 5G": (50000, "Jiji NG seller listing (Ikeja, Lagos), original OLED (CK8 in CK6/CK7/CK8/CK9 listing)", JIJI_C, "PhoneXperts quotes a ₦106,800 original assembly - reconfirm"),
 "Camon 20 Premier 5G": (50000, "Jiji NG seller listing (Ikeja, Lagos), original OLED (CK9 in CK6/CK7/CK8/CK9 listing)", JIJI_C, ""),
 "Camon 30": (50000, "Jiji NG seller listing (Ikeja, Lagos), original screen (CL6/CL7/CL8 listing)", JIJI_C, ""),
 "Camon 30 5G": (50000, "Jiji NG seller listing (Ikeja, Lagos), original screen (CL6/CL7/CL8 listing)", JIJI_C, ""),
 "Camon 30 Pro 5G": (50000, "Jiji NG seller listing (Ikeja, Lagos), original screen (CL6/CL7/CL8 listing)", JIJI_C, ""),
 "Camon 30 Premier 5G": (55000, "Jiji NG seller listing (Ikeja, Lagos), original AMOLED (CL9)", JIJI_C, ""),
 "Camon 40": (60000, "Jiji NG seller listing (Ikeja, Lagos), original AMOLED (CM5)", JIJI_C, "Another Jiji listing at ₦65,000"),
 "Camon 40 Pro": (60000, "Jiji NG seller listing (Ikeja, Lagos), original AMOLED (CM6)", JIJI_T, "Original screen also listed at ₦75,000"),
 "Pova 4": (20500, "PhoneXperts NG (Lekki, Lagos), OEM assembly (LG7n listing)", "", "Shared listing with Pova Neo 2"),
 "Pova Neo 2": (20500, "PhoneXperts NG (Lekki, Lagos), OEM assembly (LG6n listing)", "", "Shared listing with Pova 4"),
 "Pova 5": (28900, "PhoneXperts NG (Lekki, Lagos), OEM assembly", "", ""),
 "Pova 5G": (27900, "PhoneXperts NG (Lekki, Lagos), TFT assembly (LE8 listing)", "", ""),
 "Pova 6 Neo": (47200, "PhoneXperts NG (Lekki, Lagos), OEM assembly", "", ""),
 "Pova 7": (20500, "Jiji NG seller listing (Ikeja, Lagos), screen with frame (LJ6)", JIJI_T, "Listing notes pairing with KI7/LI6 panels - confirm exact model"),
 "Pova Neo": (21400, "PhoneXperts NG (Lekki, Lagos), TFT assembly (LE6 listing)", "", ""),
 "Pova Slim 5G": (55000, "Jiji NG seller listing (Ikeja, Lagos), original AMOLED with frame (KM9)", JIJI_T, ""),
 "Phantom 9": (71100, "PhoneXperts NG (Lekki, Lagos), original AMOLED assembly (AB7 listing)", "", ""),
}

imp = list(csv.DictReader(open(SRC, encoding="utf-8")))
models = list(csv.DictReader(open(MODELS, encoding="utf-8")))
assert len(models) == 211, len(models)

def tecno_rows(cat):
    return [r for r in imp if r["category"] == cat and
            ((r["phoneModel"] or "").lower().startswith("tecno") or (r["brand"] or "").lower() == "tecno")]

def tier_maps(cat):
    bym, exact, basemap = defaultdict(list), defaultdict(list), defaultdict(list)
    for r in tecno_rows(cat):
        bym[norm(r["phoneModel"])].append(r)
        for c in {x.upper() for x in code_re.findall(((r["product"] or "") + " " + (r["phoneModel"] or "")).upper())}:
            exact[c].append(r); basemap[base(c)].append(r)
    return bym, exact, basemap

def classify(maps):
    bym, exact, basemap = maps
    out = {}
    for s in models:
        m, c = s["phoneModel"], s["screenModelCode"]
        hits = {id(x): x for x in bym.get(norm(m), []) + (exact.get(c.upper(), []) if c else [])}
        if hits:
            out[m] = ("covered", len(hits), "phone model" if bym.get(norm(m)) else "X-code")
        elif c and basemap.get(base(c)):
            cand = basemap[base(c)]
            exc = sorted({x.upper() for row in cand for x in code_re.findall(((row["product"] or "") + " " + (row["phoneModel"] or "")).upper()) if base(x) == base(c)})[:3]
            out[m] = ("probable", len({id(x) for x in cand}), "variant code " + ", ".join(exc))
        else:
            out[m] = ("missing", 0, "")
    return out

board_t = classify(tier_maps(CHG))
power_t = classify(tier_maps(PWR))
board_missing = [s for s in models if board_t[s["phoneModel"]][0] == "missing"]
power_missing = [s for s in models if power_t[s["phoneModel"]][0] == "missing"]
board_prob = [s for s in models if board_t[s["phoneModel"]][0] == "probable"]
power_prob = [s for s in models if power_t[s["phoneModel"]][0] == "probable"]
print(f"BOARD covered={sum(1 for v in board_t.values() if v[0]=='covered')} probable={len(board_prob)} MISSING={len(board_missing)}")
print(f"POWER covered={sum(1 for v in power_t.values() if v[0]=='covered')} probable={len(power_prob)} MISSING={len(power_missing)}")
assert len(board_missing) == 93 and len(power_missing) == 103, (len(board_missing), len(power_missing))
board_missing_set = {s["phoneModel"] for s in board_missing}
power_missing_set = {s["phoneModel"] for s in power_missing}

wb = openpyxl.load_workbook(XL)
allws = wb["All_763_importable"]
def max_sku(prefix):
    mx = 0
    for row in allws.iter_rows(min_row=2, max_col=2):
        v = row[1].value
        if v and str(v).startswith(prefix):
            mx = max(mx, int(str(v).split("-")[-1]))
    return mx
next_brd, next_pwr, next_scr = max_sku("AUR-BRD-") + 1, max_sku("AUR-PWR-") + 1, max_sku("AUR-SCR-") + 1
print(f"SKU starts: BRD {next_brd}, PWR {next_pwr}, SCR {next_scr}")

def tpl_vals(cat):
    for row in allws.iter_rows(min_row=2, max_row=allws.max_row):
        if row[3].value == BRAND and row[2].value == cat:
            return row[9].value, row[10].value, row[11].value
    return 0, 5, "DRAFT"
chg_tpl, pwr_tpl = tpl_vals(CHG), tpl_vals(PWR)
print("templates (stock,reorder,status):", chg_tpl, pwr_tpl)

def make_adds(missing, kind, start_n):
    out = []
    for i, s in enumerate(sorted(missing, key=lambda x: x["phoneModel"].casefold())):
        model, code, status = s["phoneModel"], s["screenModelCode"], s["codeStatus"] or ""
        coded = bool(code)
        weak = coded and not status.startswith("verified")
        sku = f"AUR-{'BRD' if kind=='board' else 'PWR'}-{start_n + i:06d}"
        other_missing = (model in power_missing_set) if kind == "board" else (model in board_missing_set)
        other_name = "power flex" if kind == "board" else "downboard"
        desc = (f"ADDED Dec 2026 (coverage gap): {'downboard (charging board)' if kind=='board' else 'power flex'} for Tecno {model}"
                + ("" if not coded else f" ({code})")
                + " — no supplier product/price yet; price needed before import/stocking."
                + (f" Also missing {other_name} — added too (Added_Tecno)." if other_missing else " Other part exists in catalogue.")
                + ("" if coded and not weak else " Screen/model code needs confirmation (see tecno-models.csv)." if coded else " Screen/model code unverified — confirm code."))
        out.append(dict(model=model, code=code, coded=coded, weak=weak, status=status, sku=sku,
                        product=f"Tecno {model} {'board' if kind=='board' else 'power'}" if not coded else f"Tecno {code} {'board' if kind=='board' else 'power'}",
                        phoneModel=f"Tecno {model}", desc=desc, other_missing=other_missing))
    return out

board_adds = make_adds(board_missing, "board", next_brd)
power_adds = make_adds(power_missing, "power", next_pwr)

SERIES_RANK = {"Spark": 0, "Spark Go": 1, "Pop": 2, "Camon": 3, "Pova": 4, "Phantom": 5, "Pouvoir": 6, "Other": 7}
def series_sort(s):
    return (SERIES_RANK.get(s["series"], 9), s["phoneModel"].casefold())

scr_rows = []
for i, s in enumerate(sorted(models, key=series_sort)):
    model, code, status = s["phoneModel"], s["screenModelCode"], s["codeStatus"] or ""
    coded = bool(code)
    weak = coded and not status.startswith("verified")
    price, basis, url, note = P.get(model, (None, "Nigeria price not found in listings checked (Dec 2026) - check supplier", "", ""))
    if weak:
        note = (note + f" Code status: {status}.").strip()
    elif not coded and status:
        note = (note + f" Code: {status}.").strip()
    scr_rows.append(dict(series=s["series"], model=model, code=code, codeStatus=status, coded=coded, weak=weak,
                         sku=f"AUR-SCR-{next_scr + i:04d}",
                         product=f"Tecno {model} Screen Display" + ("" if not coded else f" ({code})"),
                         price=price, basis=basis, url=url, notes=note))

hdr_src = wb["All_763_importable"][1]
def style_header(ws, row, values):
    for j, h in enumerate(values, 1):
        c = ws.cell(row=row, column=j, value=h); s = hdr_src[j - 1]
        c.font = copy(s.font); c.fill = copy(s.fill); c.alignment = copy(s.alignment); c.border = copy(s.border)
def title(ws, row, text):
    c = ws.cell(row=row, column=1, value=text)
    s1 = ws.cell(row=1, column=1)
    c.font = copy(s1.font); c.alignment = copy(s1.alignment)
    f = copy(c.font); f.bold = True; c.font = f
    return row + 1

# ---------- Screens_Tecno sheet ----------
if "Screens_Tecno" in wb.sheetnames:
    del wb["Screens_Tecno"]
ws = wb.create_sheet("Screens_Tecno", wb.sheetnames.index("Screens_Itel") + 1)
headers = ["Series","Phone Model","Screen model code","Code status","Proposed SKU","Product","Category","Brand","Nigeria price (NGN)","Price basis / source","Source URL","Notes"]
style_header(ws, 1, headers)
for i, r in enumerate(scr_rows, 2):
    vals = [r["series"], r["model"], r["code"] or "(unverified)", r["codeStatus"], r["sku"], r["product"], "Screens & Displays", "Tecno", r["price"], r["basis"], r["url"], r["notes"]]
    for j, v in enumerate(vals, 1):
        cell = ws.cell(row=i, column=j, value=v)
        if j == 9 and v:
            cell.number_format = '#,##0'
for j, w_ in enumerate([11,20,16,40,15,44,18,10,17,48,44,56], 1):
    ws.column_dimensions[get_column_letter(j)].width = w_
ws.freeze_panes = "A2"; ws.auto_filter.ref = f"A1:L{ws.max_row}"

# ---------- catalogue inserts ----------
def row_key(vals):
    return (str(vals[4]).casefold(), str(vals[0]).casefold())  # Phone Model, Product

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

def cat_vals(adds, cat, tpl):
    return [[a["product"], a["sku"], cat, BRAND, a["phoneModel"], None, None, None, None, tpl[0], tpl[1], tpl[2], a["desc"], None] for a in adds]

bvals, pvals = cat_vals(board_adds, CHG, chg_tpl), cat_vals(power_adds, PWR, pwr_tpl)
insert_sorted(wb["Charging_boards"], CHG, bvals)
insert_sorted(wb["Power_volume_flex"], PWR, pvals)
insert_sorted(allws, CHG, bvals)
insert_sorted(allws, PWR, pvals)

# screens into All (append at end: Screens block is last; Tecno after Itel within it)
tpl_row = 2
scr_start = allws.max_row + 1
for i, r in enumerate(scr_rows):
    desc = (f"Screen display for Tecno {r['model']}" + ("" if not r["coded"] else f" ({r['code']})")
            + f". Nigeria price: {r['basis']}." + (f" {r['notes']}" if r["notes"] else ""))
    vals = [r["product"], r["sku"], "Screens & Displays", BRAND, f"Tecno {r['model']}",
            r["price"], (r["price"] * 100 if r["price"] else None), None, None, 0, 5, "DRAFT", desc, None]
    rr = scr_start + i
    for j, v in enumerate(vals, 1):
        cell = allws.cell(row=rr, column=j, value=v)
        t = allws.cell(row=tpl_row, column=j)
        cell.font = copy(t.font); cell.fill = copy(t.fill); cell.alignment = copy(t.alignment)
        cell.border = copy(t.border); cell.number_format = t.number_format
allws.auto_filter.ref = f"A1:N{allws.max_row}"

# ---------- Added_Tecno sheet ----------
if "Added_Tecno" in wb.sheetnames:
    del wb["Added_Tecno"]
ws = wb.create_sheet("Added_Tecno", wb.sheetnames.index("Added_Itel") + 1)
r = 1
ws.cell(row=r, column=1, value="ADDED TECNO — coverage-gap downboards + power flex vs the Tecno search list (211 models)")
r = title(ws, r + 1, f"Summary: 211 Tecno search models (192 with code) · downboard covered {211-len(board_missing)-len(board_prob)} / probable {len(board_prob)} / added {len(board_missing)} · power covered {211-len(power_missing)-len(power_prob)} / probable {len(power_prob)} / added {len(power_missing)} · all 211 also added as screens (Screens_Tecno sheet). Added rows have blank prices (price needed), stock 0, DRAFT.")
r += 1
def adds_table(ws, r, adds, cat, kind_label):
    r = title(ws, r, f"{kind_label} ({len(adds)})")
    style_header(ws, r, ["Phone Model","Screen/X code","SKU","Product","Category","Brand","Retail NGN","Cost NGN","Stock","Status","Price status","Reason added"])
    r += 1
    for a in adds:
        other = "power flex" if cat == CHG else "downboard"
        reason = (f"Coverage gap: no {'downboard' if cat==CHG else 'power-flex'} product in supplier import — added Dec 2026; supplier price needed."
                  + (f" Also missing {other} — added too." if a["other_missing"] else f" {other.capitalize()} exists in catalogue."))
        if not a["coded"]:
            reason += " Code unverified — confirm code before ordering."
        elif a["weak"]:
            reason += f" Code status: {a['status']}."
        vals = [a["phoneModel"], "(unverified)" if not a["coded"] else a["code"], a["sku"], a["product"], cat, BRAND, None, None, 0, "DRAFT", "blank — price needed", reason]
        for j, v in enumerate(vals, 1):
            ws.cell(row=r, column=j, value=v)
        r += 1
    return r + 1

r = adds_table(ws, r, board_adds, CHG, "A. ADDED DOWNBOARDS (CHARGING BOARDS)")
r = adds_table(ws, r, power_adds, PWR, "B. ADDED POWER FLEX")
def prob_table(ws, r, prob_models, tiermap, label):
    if not prob_models:
        return title(ws, r, f"{label} (0)") + 1
    r = title(ws, r, f"{label} ({len(prob_models)})")
    style_header(ws, r, ["Phone Model","Screen/X code","Matched via","","","","","","","","",""]); r += 1
    for s in sorted(prob_models, key=lambda x: x["phoneModel"].casefold()):
        t = tiermap[s["phoneModel"]]
        ws.cell(row=r, column=1, value=s["phoneModel"])
        ws.cell(row=r, column=2, value=s["screenModelCode"])
        ws.cell(row=r, column=3, value=t[2])
        r += 1
    return r + 1
r = prob_table(ws, r, board_prob, board_t, "C. NOT ADDED — probable downboard coverage (variant code)")
r = prob_table(ws, r, power_prob, power_t, "D. NOT ADDED — probable power-flex coverage (variant code)")
r = title(ws, r, "E. FULL COVERAGE TABLE — all 211 Tecno search models")
style_header(ws, r, ["Phone Model","Screen/X code","Series","Downboard","Power flex","","","","","","",""]); r += 1
def tier_txt(t):
    return {"covered": f"covered ({t[1]})", "probable": f"probable — {t[2]}", "missing": "MISSING — added"}[t[0]]
for s in sorted(models, key=lambda x: x["phoneModel"].casefold()):
    m = s["phoneModel"]
    ws.cell(row=r, column=1, value=f"Tecno {m}")
    ws.cell(row=r, column=2, value=s["screenModelCode"] or "(unverified)")
    ws.cell(row=r, column=3, value=s["series"])
    ws.cell(row=r, column=4, value=tier_txt(board_t[m]))
    ws.cell(row=r, column=5, value=tier_txt(power_t[m]))
    r += 1
for j, w_ in enumerate([26,15,15,34,24,10,12,12,8,10,18,64], 1):
    ws.column_dimensions[get_column_letter(j)].width = w_
ws.freeze_panes = "A2"

# ---------- Summary ----------
sm = wb["Summary"]
def bump(cat, n):
    for row in sm.iter_rows(min_row=2, max_row=sm.max_row):
        if row[0].value == cat and row[1].value == BRAND:
            old = row[2].value
            assert isinstance(old, int), (cat, old)
            row[2].value = old + n
            print(f"Summary {cat}/Tecno: {old} -> {row[2].value}")
            return
    raise AssertionError(f"Summary row not found: {cat}")
bump(CHG, len(board_adds)); bump(PWR, len(power_adds))
priced = [r["price"] for r in scr_rows if r["price"]]
nr = sm.max_row + 1
for j, v in enumerate(["Screens & Displays", BRAND, len(scr_rows), min(priced) if priced else None, max(priced) if priced else None], 1):
    sm.cell(row=nr, column=j, value=v)

# ---------- README sheet ----------
rm = wb["README"]
base_r = rm.max_row + 1
lines = [("", ""), ("TECNO PROGRAMME (ADDED DEC 2026)", "b"),
         ("211 Tecno models researched (tecno-models.csv: model + own screen/model code; 192 coded with per-row source status incl. conflicts/single-source flags, 19 code-unknown). Screens_Tecno sheet lists all 211 as screen products (54 with Nigeria web prices); the same screens are in All_763_importable. Added_Tecno sheet records coverage-gap adds: 93 downboards and 103 power flexes with blank prices (price needed), stock 0, DRAFT — also inserted into Charging_boards / Power_volume_flex / All. All_763_importable now holds 1,845 rows (tab name unchanged). See tecno-models.csv for code sources/conflicts.", "")]
for k, (t, fmt) in enumerate(lines):
    c = rm.cell(row=base_r + k, column=1, value=t)
    s1 = rm.cell(row=1, column=1)
    c.font = copy(s1.font); c.alignment = copy(s1.alignment)
    if fmt == "b":
        f = copy(c.font); f.bold = True; c.font = f

wb.save(XL)

# ---------- CSVs ----------
scr_fields = ["series","phoneModel","screenModelCode","codeStatus","proposedSku","product","category","brand","nigeriaPriceNGN","priceBasis","sourceUrl","notes"]
with open(OUT_SCR, "w", newline="", encoding="utf-8") as f:
    w = csv.writer(f); w.writerow(scr_fields)
    for r in scr_rows:
        w.writerow([r["series"], r["model"], r["code"], r["codeStatus"], r["sku"], r["product"], "Screens & Displays", BRAND, r["price"] or "", r["basis"], r["url"], r["notes"]])
src_fields = ["product","sku","barcode","category","brand","phoneModel","sub_brand","compatibleDevices","description","retail_price_minor","cost_price_minor","available_quantity","reserved_quantity","reorder_level","status","created_at","updated_at","supplier_price_naira","price_match_status"]
def write_adds(adds, cat, tpl, path):
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f); w.writerow(src_fields)
        for a in adds:
            w.writerow([a["product"], a["sku"], "", cat, BRAND, a["phoneModel"], "", "", a["desc"], "", "", tpl[0], 0, tpl[1], tpl[2], "2026-12-27", "2026-12-27", "", "added-coverage-gap-no-price"])
write_adds(board_adds, CHG, chg_tpl, OUT_BRD)
write_adds(power_adds, PWR, pwr_tpl, OUT_PWR)

# ---------- readback ----------
wb2 = openpyxl.load_workbook(XL)
all2 = wb2["All_763_importable"]
print("sheets:", wb2.sheetnames)
print("All max_row:", all2.max_row, "| Screens_Tecno max_row:", wb2["Screens_Tecno"].max_row, "| Added_Tecno max_row:", wb2["Added_Tecno"].max_row)
def count(ws, cat, brand):
    return sum(1 for row in ws.iter_rows(min_row=2, max_row=ws.max_row) if row[2].value == cat and row[3].value == brand)
print("All Tecno charging:", count(all2, CHG, BRAND), "| Tecno power:", count(all2, PWR, BRAND),
      "| Tecno screens:", count(all2, "Screens & Displays", BRAND),
      "| Infinix screens:", count(all2, "Screens & Displays", "Infinix"),
      "| Itel screens:", count(all2, "Screens & Displays", "Itel"))
print("Charging_boards Tecno:", count(wb2["Charging_boards"], CHG, BRAND), "| Power sheet Tecno:", count(wb2["Power_volume_flex"], PWR, BRAND))
for row in wb2["Summary"].iter_rows(min_row=1, max_row=wb2["Summary"].max_row):
    if row[1].value == BRAND:
        print("Summary:", [c.value for c in row])
print("BRD SKU range:", board_adds[0]["sku"], "->", board_adds[-1]["sku"],
      "| PWR:", power_adds[0]["sku"], "->", power_adds[-1]["sku"],
      "| SCR:", scr_rows[0]["sku"], "->", scr_rows[-1]["sku"])
print("saved OK")
