#!/usr/bin/env python3
"""Add the 56 Infinix search models missing from the imported list as downboard
(charging board) products.

Rows are inserted into the workbook's All_763_importable and Charging_boards
sheets in sorted position (Category -> Brand -> Phone Model -> Product), a
dedicated Added_Downboards sheet records provenance, Summary Infinix charging
count is updated, and added-downboards.csv (source-CSV schema) is written in
the repo. Prices are LEFT BLANK (no supplier product exists for these models -
never invent a price); stock 0, DRAFT, next sequential AUR-BRD SKUs.
"""
import csv
from copy import copy
import openpyxl
from openpyxl.utils import get_column_letter

XL = "data/brand-corrected-import/Brand-Corrected-Price-List.xlsx"
COV = "data/brand-corrected-import/coverage-check.csv"
SCR = "data/brand-corrected-import/infinix-screens-nigeria-prices.csv"
SRC = "data/brand-corrected-with-prices.csv"
OUT = "data/brand-corrected-import/added-downboards.csv"
CAT = "Charging Ports & Flex"

cov = list(csv.DictReader(open(COV, encoding="utf-8")))
missing = [r for r in cov if r["section"] == "missing-from-import"]
assert len(missing) == 56, len(missing)

scr_price = {r["phoneModel"]: r["nigeriaPriceNGN"] for r in csv.DictReader(open(SCR, encoding="utf-8"))}
src_rows = list(csv.DictReader(open(SRC, encoding="utf-8")))
next_n = max(int(r["sku"].split("-")[-1]) for r in src_rows if r["sku"].startswith("AUR-BRD-")) + 1

missing.sort(key=lambda r: r["phoneModel"].casefold())
new_rows = []
for i, r in enumerate(missing):
    model, code = r["phoneModel"], r["screenModelCode"]
    unverified = code == "(unverified)"
    sku = f"AUR-BRD-{next_n + i:06d}"
    product = f"Infinix {model} board" if unverified else f"Infinix {code} board"
    phone_model = f"Infinix {model}"
    desc = (f"ADDED Dec 2026 (coverage gap): downboard for Infinix {model}"
            + ("" if unverified else f" ({code})")
            + " — no supplier product/price yet; price needed before import/stocking."
            + (" Screen code unverified — confirm board code." if unverified else ""))
    new_rows.append(dict(model=model, code=code, unverified=unverified, sku=sku,
                         product=product, phoneModel=phone_model, desc=desc,
                         screen_price=scr_price.get(model, ""), series=r["series"]))

wb = openpyxl.load_workbook(XL)
hdr_src = wb["All_763_importable"][1]

def row_key(vals):
    return (str(vals[4]).casefold(), str(vals[0]).casefold())  # Phone Model, Product

def insert_sorted(ws, values_list):
    """Insert each row (14-col values) into the Infinix charging block, sorted."""
    for vals in sorted(values_list, key=row_key):
        # find block bounds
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
            existing = [c.value for c in row]
            if row_key(existing) > k:
                idx = row[0].row
                break
        ws.insert_rows(idx)
        for j, v in enumerate(vals, 1):
            ws.cell(row=idx, column=j, value=v)
    ws.auto_filter.ref = f"A1:N{ws.max_row}"

all_vals = [[r["product"], r["sku"], CAT, "Infinix", r["phoneModel"], None, None, None, None, 0, 5, "DRAFT", r["desc"], None] for r in new_rows]
existing_skus = {row[1].value for row in wb["All_763_importable"].iter_rows(min_row=2, max_col=2)}
assert not any(r["sku"] in existing_skus for r in new_rows), "SKU collision"

insert_sorted(wb["All_763_importable"], all_vals)
insert_sorted(wb["Charging_boards"], all_vals)

# --- Added_Downboards sheet ---
if "Added_Downboards" in wb.sheetnames:
    del wb["Added_Downboards"]
ws = wb.create_sheet("Added_Downboards", 6)
def put(row, col, value):
    ws.cell(row=row, column=col, value=value)
r = 1
put(r, 1, "ADDED DOWNBOARDS — Infinix models missing from the supplier import (56)")
r += 1
c = ws.cell(row=r, column=1, value="These models are in the Infinix screens search list but had NO product in the imported supplier list (see Coverage_Check). Added Dec 2026 as downboard (charging board) products so the catalogue covers them. NO supplier price exists yet — Retail/Cost left blank (price needed); stock 0, DRAFT. Screen price column is a reference only (from Screens_Infinix) — it is NOT the board price.")
src1 = ws.cell(row=1, column=1); c.font = copy(src1.font); c.alignment = copy(src1.alignment)
r += 2
headers = ["Phone Model", "Screen/X code", "Proposed SKU", "Product", "Category", "Brand", "Retail NGN", "Cost NGN", "Stock", "Status", "Screen price NGN (ref only)", "Reason added / notes"]
for j, h in enumerate(headers, 1):
    c = ws.cell(row=r, column=j, value=h); s = hdr_src[j - 1]
    c.font = copy(s.font); c.fill = copy(s.fill); c.alignment = copy(s.alignment); c.border = copy(s.border)
r += 1
for rec in new_rows:
    vals = [rec["phoneModel"],
            "(unverified)" if rec["unverified"] else rec["code"],
            rec["sku"], rec["product"], CAT, "Infinix", None, None, 0, "DRAFT",
            int(rec["screen_price"]) if rec["screen_price"] else None,
            "Coverage gap: absent from supplier import (Coverage_Check A) — added as downboard Dec 2026; supplier price needed." + (" Code unverified — confirm board code before ordering." if rec["unverified"] else "")]
    for j, v in enumerate(vals, 1):
        cell = ws.cell(row=r, column=j, value=v)
        if j == 11 and v:
            cell.number_format = '#,##0'
    r += 1
for j, w_ in enumerate([24, 15, 15, 32, 22, 10, 12, 12, 8, 10, 18, 72], 1):
    ws.column_dimensions[get_column_letter(j)].width = w_
ws.freeze_panes = "A2"
ws.auto_filter.ref = f"A{r - len(new_rows) - 1}:L{r - 1}"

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
base = rm.max_row + 1
lines = [("", ""), ("ADDED DOWNBOARDS (COVERAGE GAP)", "b"),
         ("56 Infinix downboard (charging board) products were added Dec 2026 for search-list models that had no product in the supplier import (see Coverage_Check, section A). They appear in All_763_importable and Charging_boards with blank prices (no supplier product exists yet — price needed), stock 0, DRAFT, SKUs continuing the AUR-BRD sequence. Full list + provenance: Added_Downboards sheet and added-downboards.csv in the repo. 9 of them have unverified screen codes (flagged).", "")]
for k, (t, fmt) in enumerate(lines):
    c = rm.cell(row=base + k, column=1, value=t)
    s1 = rm.cell(row=1, column=1)
    c.font = copy(s1.font); c.alignment = copy(s1.alignment)
    if fmt == "b":
        f = copy(c.font); f.bold = True; c.font = f

wb.save(XL)

# --- repo CSV (source schema) ---
fields = ["product","sku","barcode","category","brand","phoneModel","sub_brand","compatibleDevices","description","retail_price_minor","cost_price_minor","available_quantity","reserved_quantity","reorder_level","status","created_at","updated_at","supplier_price_naira","price_match_status"]
with open(OUT, "w", newline="", encoding="utf-8") as f:
    w = csv.writer(f); w.writerow(fields)
    for rec in new_rows:
        w.writerow([rec["product"], rec["sku"], "", CAT, "Infinix", rec["phoneModel"], "", "", rec["desc"], "", "", 0, 0, 5, "DRAFT", "2026-12-27", "2026-12-27", "", "added-coverage-gap-no-price"])

# --- readback verify ---
wb2 = openpyxl.load_workbook(XL)
allws, chws = wb2["All_763_importable"], wb2["Charging_boards"]
print("sheets:", wb2.sheetnames)
print("All max_row:", allws.max_row, "| Charging max_row:", chws.max_row, "| Added max_row:", wb2["Added_Downboards"].max_row)
def count_brand(ws, brand):
    return sum(1 for row in ws.iter_rows(min_row=2, max_row=ws.max_row) if row[3].value == brand)
print("All Infinix rows:", count_brand(allws, "Infinix"), "| Charging Infinix rows:", count_brand(chws, "Infinix"))
sm2 = wb2["Summary"]
for row in sm2.iter_rows(min_row=1, max_row=sm2.max_row):
    if row[1].value == "Infinix":
        print("Summary:", [c.value for c in row])
# sort spot-check around an added model
for row in allws.iter_rows(min_row=2, max_row=allws.max_row):
    if row[4].value == "Infinix Hot 12i":
        r0 = row[0].row
        print("Hot 12i at row", r0, "| prev:", allws.cell(r0-1, 5).value, "| next:", allws.cell(r0+1, 5).value,
              "| sku:", row[1].value, "| price cells:", row[5].value, row[8].value)
        break
print("SKU range:", new_rows[0]["sku"], "->", new_rows[-1]["sku"])
