#!/usr/bin/env python3
"""Add power-flex products for Infinix search models that have NO power flex
product in the current imported list (the power-flex analogue of
added-downboards.py).

Matching mirrors coverage-check.py, restricted to Power & Volume Flex rows:
covered = phone-model name (case-insensitive) or exact X-code match;
probable = base-code variant match only (NOT added, listed in the sheet);
missing = neither -> added here with blank price (never invent a price),
stock 0, DRAFT, next sequential AUR-PWR SKUs. Inserts into the workbook's
All_763_importable + Power_volume_flex sheets in sorted position, adds an
Added_PowerFlex sheet (with the probable-not-added table), updates Summary,
and writes added-powerflex.csv (source-CSV schema).
"""
import csv, re
from collections import defaultdict
from copy import copy
import openpyxl
from openpyxl.utils import get_column_letter

XL = "data/brand-corrected-import/Brand-Corrected-Price-List.xlsx"
SRC = "data/brand-corrected-with-prices.csv"
SCR = "data/brand-corrected-import/infinix-screens-nigeria-prices.csv"
COV = "data/brand-corrected-import/coverage-check.csv"
OUT = "data/brand-corrected-import/added-powerflex.csv"
CAT = "Power & Volume Flex"
code_re = re.compile(r"\bX\d{3,4}[A-Z]{0,2}\b", re.I)

def base(c):
    return re.sub(r"[A-Z]+$", "", c.upper()) if c else ""

def stripinf(pm):
    p = (pm or "").strip()
    return p[7:].strip() if p.lower().startswith("infinix ") else p

imp = list(csv.DictReader(open(SRC, encoding="utf-8")))
pwr = [r for r in imp if r["category"] == CAT]
scr = list(csv.DictReader(open(SCR, encoding="utf-8")))
boardgap = {r["phoneModel"] for r in csv.DictReader(open(COV, encoding="utf-8")) if r["section"] == "missing-from-import"}
scr_price = {r["phoneModel"]: r["nigeriaPriceNGN"] for r in scr}

by_model, exact, basemap = defaultdict(list), defaultdict(list), defaultdict(list)
for r in pwr:
    pm = (r["phoneModel"] or "").strip()
    if pm.lower().startswith("infinix"):
        by_model[stripinf(pm).lower()].append(r)
    for c in code_re.findall((r["product"] or "") + " " + pm):
        exact[c.upper()].append(r)
        basemap[base(c)].append(r)

missing, probable = [], []
for r in scr:
    m, c = r["phoneModel"], r["screenModelCode"]
    if by_model.get(m.lower()) or (c and exact.get(c.upper())):
        continue
    if c and basemap.get(base(c)):
        cand = basemap[base(c)]
        ex_codes = sorted({x.upper() for row in cand for x in code_re.findall((row["product"] or "") + " " + (row["phoneModel"] or "")) if base(x) == base(c)})[:3]
        ex_models = sorted({stripinf((row["phoneModel"] or "")) for row in cand})[:3]
        probable.append(dict(model=m, code=c, series=r["series"],
                             via=f"variant code {', '.join(ex_codes)} (import model: {', '.join(ex_models)})"))
    else:
        missing.append(r)

assert len(missing) == 76, len(missing)
missing.sort(key=lambda r: r["phoneModel"].casefold())
also_board_gap = {id(r): (r["phoneModel"] in boardgap) for r in missing}
print(f"missing power: {len(missing)} (of which also downboard-gap: {sum(also_board_gap.values())}); probable: {len(probable)}")

next_n = max(int(r["sku"].split("-")[-1]) for r in imp if r["sku"].startswith("AUR-PWR-")) + 1
new_rows = []
for i, r in enumerate(missing):
    model, code = r["phoneModel"], r["screenModelCode"]
    unverified = not code
    sku = f"AUR-PWR-{next_n + i:06d}"
    product = f"Infinix {model} power" if unverified else f"Infinix {code} power"
    desc = (f"ADDED Dec 2026 (coverage gap): power flex for Infinix {model}"
            + ("" if unverified else f" ({code})")
            + " — no supplier power-flex product/price yet; price needed before import/stocking."
            + (" Also added as downboard Dec 2026 (see Added_Downboards)." if also_board_gap[id(r)] else " Downboard product exists in catalogue.")
            + (" Screen code unverified — confirm code." if unverified else ""))
    new_rows.append(dict(model=model, code=code, unverified=unverified, sku=sku, product=product,
                         phoneModel=f"Infinix {model}", desc=desc, screen_price=scr_price.get(model, ""),
                         also_board=also_board_gap[id(r)]))

wb = openpyxl.load_workbook(XL)
hdr_src = wb["All_763_importable"][1]
# template stock/reorder/status from first Infinix power row in All sheet
tpl = None
for row in wb["All_763_importable"].iter_rows(min_row=2, max_row=wb["All_763_importable"].max_row):
    if row[3].value == "Infinix" and row[2].value == CAT:
        tpl = [c.value for c in row]
        break
assert tpl, "no Infinix power template row"
print("template:", tpl[0], "| stock:", tpl[9], "reorder:", tpl[10], "status:", tpl[11])

def row_key(vals):
    return (str(vals[4]).casefold(), str(vals[0]).casefold())  # Phone Model, Product

def insert_sorted(ws, values_list):
    for vals in sorted(values_list, key=row_key):
        start = end = None
        for row in ws.iter_rows(min_row=2, max_row=ws.max_row):
            if row[3].value == "Infinix" and row[2].value == CAT:
                if start is None:
                    start = row[0].row
                end = row[0].row
        assert start is not None
        k = row_key(vals)
        idx = end + 1
        for row in ws.iter_rows(min_row=start, max_row=end):
            if row_key([c.value for c in row]) > k:
                idx = row[0].row
                break
        ws.insert_rows(idx)
        for j, v in enumerate(vals, 1):
            ws.cell(row=idx, column=j, value=v)
    ws.auto_filter.ref = f"A1:N{ws.max_row}"

all_vals = [[r["product"], r["sku"], CAT, "Infinix", r["phoneModel"], None, None, None, None, tpl[9], tpl[10], tpl[11], r["desc"], None] for r in new_rows]
existing_skus = {row[1].value for row in wb["All_763_importable"].iter_rows(min_row=2, max_col=2)}
assert not any(r["sku"] in existing_skus for r in new_rows), "SKU collision"

insert_sorted(wb["All_763_importable"], all_vals)
insert_sorted(wb["Power_volume_flex"], all_vals)

# --- Added_PowerFlex sheet ---
if "Added_PowerFlex" in wb.sheetnames:
    del wb["Added_PowerFlex"]
ws = wb.create_sheet("Added_PowerFlex", 7)
def put(row, col, value):
    ws.cell(row=row, column=col, value=value)
def title(row, text):
    c = ws.cell(row=row, column=1, value=text)
    s1 = ws.cell(row=1, column=1)
    c.font = copy(s1.font); c.alignment = copy(s1.alignment)
    f = copy(c.font); f.bold = True; c.font = f
    return row + 1
def header(row, values):
    for j, h in enumerate(values, 1):
        c = ws.cell(row=row, column=j, value=h); s = hdr_src[j - 1]
        c.font = copy(s.font); c.fill = copy(s.fill); c.alignment = copy(s.alignment); c.border = copy(s.border)
    return row + 1

r = 1
put(r, 1, "ADDED POWER FLEX — Infinix search models with no power-flex product in the current imported list (76)")
r = title(r + 1, f"76 models added as power flex (blank price — no supplier product yet; price needed). {sum(1 for x in new_rows if x['also_board'])} also had no downboard (see Added_Downboards); {sum(1 for x in new_rows if not x['also_board'])} had a downboard but no power flex. Screen price = reference only, NOT the power-flex price.")
r += 1
r = header(r, ["Phone Model", "Screen/X code", "Proposed SKU", "Product", "Category", "Brand", "Retail NGN", "Cost NGN", "Stock", "Status", "Screen price NGN (ref only)", "Reason added / notes"])
data_start = r
for rec in new_rows:
    vals = [rec["phoneModel"], "(unverified)" if rec["unverified"] else rec["code"], rec["sku"], rec["product"], CAT, "Infinix",
            None, None, tpl[9], tpl[11], int(rec["screen_price"]) if rec["screen_price"] else None,
            ("Coverage gap: absent from supplier import for BOTH downboard and power flex (Coverage_Check A) — added as power flex Dec 2026; supplier price needed."
             if rec["also_board"] else
             "Coverage gap: downboard exists in catalogue but NO power-flex product in supplier import — added as power flex Dec 2026; supplier price needed.")
            + (" Code unverified — confirm code before ordering." if rec["unverified"] else "")]
    for j, v in enumerate(vals, 1):
        cell = ws.cell(row=r, column=j, value=v)
        if j == 11 and v:
            cell.number_format = '#,##0'
    r += 1
ws.auto_filter.ref = f"A{data_start - 1}:L{r - 1}"
r += 1
r = title(r, f"NOT ADDED — probable power-flex coverage via variant code only ({len(probable)})")
r = header(r, ["Phone Model", "Screen/X code", "Matched via", "", "", "", "", "", "", "", "", ""])
for rec in sorted(probable, key=lambda x: x["model"].casefold()):
    put(r, 1, f"Infinix {rec['model']}")
    put(r, 2, rec["code"])
    put(r, 3, rec["via"])
    r += 1
for j, w_ in enumerate([24, 15, 44, 32, 22, 10, 12, 12, 8, 10, 18, 72], 1):
    ws.column_dimensions[get_column_letter(j)].width = w_
ws.freeze_panes = "A2"

# --- Summary count ---
sm = wb["Summary"]
for row in sm.iter_rows(min_row=2, max_row=sm.max_row):
    if row[0].value == CAT and row[1].value == "Infinix":
        old = row[2].value
        assert isinstance(old, int), old
        row[2].value = old + len(new_rows)
        print(f"Summary {CAT}/Infinix: {old} -> {row[2].value} (min/max unchanged — new rows unpriced)")
        break

# --- README sheet note ---
rm = wb["README"]
base_r = rm.max_row + 1
lines = [("", ""), ("ADDED POWER FLEX (COVERAGE GAP)", "b"),
         ("76 Infinix power-flex products were added Dec 2026 for search-list models with no power-flex product in the supplier import: the 56 downboard-gap models (also in Added_Downboards) plus 20 models that had a downboard but no power flex. They are in All_763_importable and Power_volume_flex with blank prices (price needed), SKUs continuing the AUR-PWR sequence; full list in the Added_PowerFlex sheet (which also lists 17 probable variant-code-only models that were NOT added) and added-powerflex.csv in the repo.", "")]
for k, (t, fmt) in enumerate(lines):
    c = rm.cell(row=base_r + k, column=1, value=t)
    s1 = rm.cell(row=1, column=1)
    c.font = copy(s1.font); c.alignment = copy(s1.alignment)
    if fmt == "b":
        f = copy(c.font); f.bold = True; c.font = f

wb.save(XL)

# --- repo CSV ---
fields = ["product","sku","barcode","category","brand","phoneModel","sub_brand","compatibleDevices","description","retail_price_minor","cost_price_minor","available_quantity","reserved_quantity","reorder_level","status","created_at","updated_at","supplier_price_naira","price_match_status"]
with open(OUT, "w", newline="", encoding="utf-8") as f:
    w = csv.writer(f); w.writerow(fields)
    for rec in new_rows:
        w.writerow([rec["product"], rec["sku"], "", CAT, "Infinix", rec["phoneModel"], "", "", rec["desc"], "", "", tpl[9], 0, tpl[10], tpl[11], "2026-12-27", "2026-12-27", "", "added-coverage-gap-no-price"])

# --- readback ---
wb2 = openpyxl.load_workbook(XL)
allws, pwws = wb2["All_763_importable"], wb2["Power_volume_flex"]
print("sheets:", wb2.sheetnames)
print("All max_row:", allws.max_row, "| Power max_row:", pwws.max_row, "| Added_PowerFlex max_row:", wb2["Added_PowerFlex"].max_row)
def count_brand(ws, brand):
    return sum(1 for row in ws.iter_rows(min_row=2, max_row=ws.max_row) if row[3].value == brand)
print("All Infinix rows:", count_brand(allws, "Infinix"), "| Power Infinix rows:", count_brand(pwws, "Infinix"))
for row in wb2["Summary"].iter_rows(min_row=1, max_row=wb2["Summary"].max_row):
    if row[1].value == "Infinix":
        print("Summary:", [c.value for c in row])
for row in allws.iter_rows(min_row=2, max_row=allws.max_row):
    if row[4].value == "Infinix Zero 8" and row[2].value == CAT:
        r0 = row[0].row
        print("Zero 8 power at row", r0, "| prev:", allws.cell(r0-1, 5).value, "| next:", allws.cell(r0+1, 5).value,
              "| sku:", row[1].value, "| product:", row[0].value, "| prices:", row[5].value, row[8].value)
        break
print("SKU range:", new_rows[0]["sku"], "->", new_rows[-1]["sku"])
