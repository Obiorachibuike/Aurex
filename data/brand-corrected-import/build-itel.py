#!/usr/bin/env python3
"""Itel programme (Dec 2026), mirroring the Infinix rounds:
1. Screens_Itel sheet — all 147 Itel search models (itel-models.csv) with own
   screen/model code + Nigeria prices where found on the web (8 models priced).
2. Added_Itel sheet — coverage-gap adds: downboard adds (models with no
   charging-board product), power-flex adds (no power-flex product), each with
   probable-variant tables and a full coverage table.
3. Workbook catalogue: downboard adds into All_763_importable + Charging_boards,
   power adds into All + Power_volume_flex, ALL 147 screens into All
   (Screens & Displays block, after Infinix). Blank prices (never invented),
   stock 0, DRAFT, SKU sequences continued from the workbook maxima.
4. Summary counts updated; CSVs written: itel-screens.csv,
   added-itel-downboards.csv, added-itel-powerflex.csv.
Matching mirrors coverage-check.py: phone-model name (case-insensitive +
aliases for supplier shorthand) or exact code; base-code variant = probable.
"""
import csv, re
from collections import defaultdict
from copy import copy
import openpyxl
from openpyxl.utils import get_column_letter

XL = "data/brand-corrected-import/Brand-Corrected-Price-List.xlsx"
SRC = "data/brand-corrected-with-prices.csv"
MODELS = "data/brand-corrected-import/itel-models.csv"
OUT_SCR = "data/brand-corrected-import/itel-screens.csv"
OUT_BRD = "data/brand-corrected-import/added-itel-downboards.csv"
OUT_PWR = "data/brand-corrected-import/added-itel-powerflex.csv"
CHG, PWR = "Charging Ports & Flex", "Power & Volume Flex"
code_re = re.compile(r"\b[A-Z]{1,2}\d{3,4}[A-Z]{0,3}\b")

def base(c):
    return re.sub(r"([0-9])[A-Z]+$", r"\1", c.upper()) if c else ""

ALIAS = {"p33+": "p33 plus", "p36p": "p36 pro", "p36pl": "p36 pro", "p36play": "p36 play",
         "p38p": "p38 pro", "s18p": "s18 pro", "s25 ut": "s25 ultra", "a25p": "a25 pro",
         "vision 3plus": "vision 3 plus", "a632wm": "a04"}
def norm(pm):
    p = (pm or "").strip()
    if p.lower().startswith("itel "):
        p = p[5:].strip()
    k = re.sub(r"\s+", " ", p.lower().strip())
    return ALIAS.get(k, k)

PXA36 = "https://phonexperts.ng/product/tft-lcd-screen-for-itel-a36-with-digitizer-full-assembly/"
PXA60 = "https://phonexperts.ng/product/for-itel-a60-oem-lcd-screen-with-digitizer-full-assembly/"
PXA60S = "https://phonexperts.ng/product/for-itel-a60s-oem-lcd-screen-with-digitizer-full-assembly/"
P = {
 "A60": (19500, "PhoneXperts NG (Lekki, Lagos), OEM assembly", PXA60, ""),
 "A60s": (19500, "PhoneXperts NG (Lekki, Lagos), OEM assembly", PXA60S, ""),
 "A70": (19600, "PhoneXperts NG (Lekki, Lagos), OEM assembly", PXA60, ""),
 "A36": (20900, "PhoneXperts NG (Lekki, Lagos), TFT assembly", PXA36, ""),
 "P36": (17600, "PhoneXperts NG (Lekki, Lagos), TFT assembly (P36/P36 Pro LTE listing)", PXA36, "GadgetWorld NG lists ₦15,000 for the same listing"),
 "P36 Pro": (None, "Shares the P36 / P36 Pro LTE screen listing (PhoneXperts ₦17,600 under P36)", PXA36, ""),
 "S16": (17500, "PhoneXperts NG (Lekki, Lagos), TFT assembly", PXA36, "GadgetWorld NG lists ₦14,500"),
 "Vision 2": (20800, "PhoneXperts NG (Lekki, Lagos), TFT assembly", PXA36, ""),
 "Vision 3": (20000, "PhoneXperts NG (Lekki, Lagos), OEM assembly", PXA60S, ""),
}

imp = list(csv.DictReader(open(SRC, encoding="utf-8")))
models = list(csv.DictReader(open(MODELS, encoding="utf-8")))
assert len(models) == 147, len(models)

def itel_rows(cat):
    return [r for r in imp if r["category"] == cat and
            ((r["phoneModel"] or "").lower().startswith("itel") or (r["brand"] or "").lower() == "itel")]

def tier_maps(cat):
    bym, exact, basemap = defaultdict(list), defaultdict(list), defaultdict(list)
    for r in itel_rows(cat):
        bym[norm(r["phoneModel"])].append(r)
        for c in code_re.findall(((r["product"] or "") + " " + (r["phoneModel"] or "")).upper()):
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
assert len(board_missing) == 110 and len(power_missing) == 115, (len(board_missing), len(power_missing))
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
        if row[3].value == "Itel" and row[2].value == cat:
            return row[9].value, row[10].value, row[11].value
    return 0, 5, "DRAFT"
chg_tpl, pwr_tpl = tpl_vals(CHG), tpl_vals(PWR)
print("templates (stock,reorder,status):", chg_tpl, pwr_tpl)

def make_adds(missing, kind, start_n):
    out = []
    for i, s in enumerate(sorted(missing, key=lambda x: x["phoneModel"].casefold())):
        model, code = s["phoneModel"], s["screenModelCode"]
        unverified = not code
        sku = f"AUR-{'BRD' if kind=='board' else 'PWR'}-{start_n + i:06d}"
        other_missing = (model in power_missing_set) if kind == "board" else (model in board_missing_set)
        other_name = "power flex" if kind == "board" else "downboard"
        desc = (f"ADDED Dec 2026 (coverage gap): {'downboard (charging board)' if kind=='board' else 'power flex'} for Itel {model}"
                + ("" if unverified else f" ({code})")
                + " — no supplier product/price yet; price needed before import/stocking."
                + (f" Also missing {other_name} — added too (Added_Itel)." if other_missing else " Other part exists in catalogue.")
                + (" Screen/model code unverified — confirm code." if unverified else ""))
        out.append(dict(model=model, code=code, unverified=unverified, sku=sku,
                        product=f"Itel {model} {'board' if kind=='board' else 'power'}" if unverified else f"Itel {code} {'board' if kind=='board' else 'power'}",
                        phoneModel=f"Itel {model}", desc=desc, other_missing=other_missing))
    return out

board_adds = make_adds(board_missing, "board", next_brd)
power_adds = make_adds(power_missing, "power", next_pwr)

scr_rows = []
for i, s in enumerate(sorted(models, key=lambda x: x["phoneModel"].casefold())):
    model, code = s["phoneModel"], s["screenModelCode"]
    unverified = not code
    price, basis, url, note = P.get(model, (None, "Nigeria price not found in listings checked (Dec 2026) - check supplier", "", ""))
    if unverified:
        note = (note + " Screen code unverified.").strip()
    scr_rows.append(dict(series=s["series"], model=model, code=code, codeStatus=s["codeStatus"],
                         sku=f"AUR-SCR-{next_scr + i:04d}",
                         product=f"Itel {model} Screen Display" + ("" if unverified else f" ({code})"),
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

# ---------- Screens_Itel sheet ----------
if "Screens_Itel" in wb.sheetnames:
    del wb["Screens_Itel"]
ws = wb.create_sheet("Screens_Itel", wb.sheetnames.index("Screens_Infinix") + 1)
headers = ["Series","Phone Model","Screen model code","Code status","Proposed SKU","Product","Category","Brand","Nigeria price (NGN)","Price basis / source","Source URL","Notes"]
style_header(ws, 1, headers)
for i, r in enumerate(scr_rows, 2):
    vals = [r["series"], r["model"], r["code"] or "(unverified)", r["codeStatus"], r["sku"], r["product"], "Screens & Displays", "Itel", r["price"], r["basis"], r["url"], r["notes"]]
    for j, v in enumerate(vals, 1):
        cell = ws.cell(row=i, column=j, value=v)
        if j == 9 and v:
            cell.number_format = '#,##0'
for j, w_ in enumerate([10,18,16,34,15,42,18,10,17,46,44,52], 1):
    ws.column_dimensions[get_column_letter(j)].width = w_
ws.freeze_panes = "A2"; ws.auto_filter.ref = f"A1:L{ws.max_row}"

# ---------- catalogue inserts ----------
def row_key(vals):
    return (str(vals[4]).casefold(), str(vals[0]).casefold())  # Phone Model, Product

def insert_sorted(ws, cat, values_list):
    for vals in sorted(values_list, key=row_key):
        start = end = None
        for row in ws.iter_rows(min_row=2, max_row=ws.max_row):
            if row[3].value == "Itel" and row[2].value == cat:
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
    return [[a["product"], a["sku"], cat, "Itel", a["phoneModel"], None, None, None, None, tpl[0], tpl[1], tpl[2], a["desc"], None] for a in adds]

bvals, pvals = cat_vals(board_adds, CHG, chg_tpl), cat_vals(power_adds, PWR, pwr_tpl)
insert_sorted(wb["Charging_boards"], CHG, bvals)
insert_sorted(wb["Power_volume_flex"], PWR, pvals)
insert_sorted(allws, CHG, bvals)
insert_sorted(allws, PWR, pvals)

# screens into All (append at end: Screens block is last; Itel after Infinix within it)
tpl_row = 2
scr_start = allws.max_row + 1
scr_sorted = sorted(scr_rows, key=lambda r: (f"itel {r['model']}".casefold(), r["product"].casefold()))
for i, r in enumerate(scr_sorted):
    desc = (f"Screen display for Itel {r['model']}" + ("" if not r["code"] else f" ({r['code']})")
            + f". Nigeria price: {r['basis']}." + (f" {r['notes']}" if r["notes"] else ""))
    vals = [r["product"], r["sku"], "Screens & Displays", "Itel", f"Itel {r['model']}",
            r["price"], (r["price"] * 100 if r["price"] else None), None, None, 0, 5, "DRAFT", desc, None]
    rr = scr_start + i
    for j, v in enumerate(vals, 1):
        cell = allws.cell(row=rr, column=j, value=v)
        t = allws.cell(row=tpl_row, column=j)
        cell.font = copy(t.font); cell.fill = copy(t.fill); cell.alignment = copy(t.alignment)
        cell.border = copy(t.border); cell.number_format = t.number_format
allws.auto_filter.ref = f"A1:N{allws.max_row}"

# ---------- Added_Itel sheet ----------
if "Added_Itel" in wb.sheetnames:
    del wb["Added_Itel"]
ws = wb.create_sheet("Added_Itel", wb.sheetnames.index("Added_PowerFlex") + 1)
r = 1
ws.cell(row=r, column=1, value="ADDED ITEL — coverage-gap downboards + power flex vs the Itel search list (147 models)")
r = title(ws, r + 1, f"Summary: 147 Itel search models (97 with verified code, 50 unverified) · downboard covered {147-len(board_missing)-len(board_prob)} / probable {len(board_prob)} / added {len(board_missing)} · power covered {147-len(power_missing)-len(power_prob)} / probable {len(power_prob)} / added {len(power_missing)} · all 147 also added as screens (Screens_Itel sheet). Added rows have blank prices (price needed), stock 0, DRAFT.")
r += 1
def adds_table(ws, r, adds, cat, kind_label):
    r = title(ws, r, f"{kind_label} ({len(adds)})")
    r0 = r
    style_header(ws, r, ["Phone Model","Screen/X code","SKU","Product","Category","Brand","Retail NGN","Cost NGN","Stock","Status","Price status","Reason added"])
    r += 1
    for a in adds:
        other = "power flex" if cat == CHG else "downboard"
        reason = (f"Coverage gap: no {'downboard' if cat==CHG else 'power-flex'} product in supplier import — added Dec 2026; supplier price needed."
                  + (f" Also missing {other} — added too." if a["other_missing"] else f" {other.capitalize()} exists in catalogue."))
        if a["unverified"]:
            reason += " Code unverified — confirm code before ordering."
        vals = [a["phoneModel"], "(unverified)" if a["unverified"] else a["code"], a["sku"], a["product"], cat, "Itel", None, None, 0, "DRAFT", "blank — price needed", reason]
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
r = title(ws, r, "E. FULL COVERAGE TABLE — all 147 Itel search models")
style_header(ws, r, ["Phone Model","Screen/X code","Series","Downboard","Power flex","","","","","","",""]); r += 1
def tier_txt(t):
    return {"covered": f"covered ({t[1]})", "probable": f"probable — {t[2]}", "missing": "MISSING — added"}[t[0]]
for s in sorted(models, key=lambda x: x["phoneModel"].casefold()):
    m = s["phoneModel"]
    ws.cell(row=r, column=1, value=f"Itel {m}")
    ws.cell(row=r, column=2, value=s["screenModelCode"] or "(unverified)")
    ws.cell(row=r, column=3, value=s["series"])
    ws.cell(row=r, column=4, value=tier_txt(board_t[m]))
    ws.cell(row=r, column=5, value=tier_txt(power_t[m]))
    r += 1
for j, w_ in enumerate([24,15,15,34,24,10,12,12,8,10,18,64], 1):
    ws.column_dimensions[get_column_letter(j)].width = w_
ws.freeze_panes = "A2"

# ---------- Summary ----------
sm = wb["Summary"]
def bump(cat, n):
    for row in sm.iter_rows(min_row=2, max_row=sm.max_row):
        if row[0].value == cat and row[1].value == "Itel":
            old = row[2].value
            assert isinstance(old, int), (cat, old)
            row[2].value = old + n
            print(f"Summary {cat}/Itel: {old} -> {row[2].value}")
            return
    raise AssertionError(f"Summary row not found: {cat}")
bump(CHG, len(board_adds)); bump(PWR, len(power_adds))
priced = [r["price"] for r in scr_rows if r["price"]]
nr = sm.max_row + 1
for j, v in enumerate(["Screens & Displays", "Itel", len(scr_rows), min(priced) if priced else None, max(priced) if priced else None], 1):
    sm.cell(row=nr, column=j, value=v)

# ---------- README sheet ----------
rm = wb["README"]
base_r = rm.max_row + 1
lines = [("", ""), ("ITEL PROGRAMME (ADDED DEC 2026)", "b"),
         ("147 Itel models researched (itel-models.csv: model + own screen/model code; 97 verified, 50 unverified). Screens_Itel sheet lists all 147 as screen products (8 with Nigeria web prices); the same screens are in All_763_importable. Added_Itel sheet records coverage-gap adds: 110 downboards and 115 power flexes with blank prices (price needed), stock 0, DRAFT — also inserted into Charging_boards / Power_volume_flex / All. See coverage-check methodology in README repo file.", "")]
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
        w.writerow([r["series"], r["model"], r["code"], r["codeStatus"], r["sku"], r["product"], "Screens & Displays", "Itel", r["price"] or "", r["basis"], r["url"], r["notes"]])
src_fields = ["product","sku","barcode","category","brand","phoneModel","sub_brand","compatibleDevices","description","retail_price_minor","cost_price_minor","available_quantity","reserved_quantity","reorder_level","status","created_at","updated_at","supplier_price_naira","price_match_status"]
def write_adds(adds, cat, tpl, path):
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f); w.writerow(src_fields)
        for a in adds:
            w.writerow([a["product"], a["sku"], "", cat, "Itel", a["phoneModel"], "", "", a["desc"], "", "", tpl[0], 0, tpl[1], tpl[2], "2026-12-27", "2026-12-27", "", "added-coverage-gap-no-price"])
write_adds(board_adds, CHG, chg_tpl, OUT_BRD)
write_adds(power_adds, PWR, pwr_tpl, OUT_PWR)

# ---------- readback ----------
wb2 = openpyxl.load_workbook(XL)
all2 = wb2["All_763_importable"]
print("sheets:", wb2.sheetnames)
print("All max_row:", all2.max_row, "| Screens_Itel max_row:", wb2["Screens_Itel"].max_row, "| Added_Itel max_row:", wb2["Added_Itel"].max_row)
def count(ws, cat, brand):
    return sum(1 for row in ws.iter_rows(min_row=2, max_row=ws.max_row) if row[2].value == cat and row[3].value == brand)
print("All Itel charging:", count(all2, CHG, "Itel"), "| Itel power:", count(all2, PWR, "Itel"),
      "| Itel screens:", count(all2, "Screens & Displays", "Itel"), "| Infinix screens:", count(all2, "Screens & Displays", "Infinix"))
print("Charging_boards Itel:", count(wb2["Charging_boards"], CHG, "Itel"), "| Power sheet Itel:", count(wb2["Power_volume_flex"], PWR, "Itel"))
for row in wb2["Summary"].iter_rows(min_row=1, max_row=wb2["Summary"].max_row):
    if row[1].value == "Itel":
        print("Summary:", [c.value for c in row])
print("BRD SKU range:", board_adds[0]["sku"], "->", board_adds[-1]["sku"],
      "| PWR:", power_adds[0]["sku"], "->", power_adds[-1]["sku"],
      "| SCR:", scr_rows[0]["sku"], "->", scr_rows[-1]["sku"])
print("saved OK")
