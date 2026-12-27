#!/usr/bin/env python3
"""Copy the 171 Infinix screen products from Screens_Infinix into the
All_763_importable catalogue sheet (same SKUs AUR-SCR-xxxx), in catalogue
format: Nigeria market price -> Retail (blank where not found), no supplier
cost, stock 0, DRAFT, source recorded in Description. Screens_Infinix sheet
remains the detailed record (basis/source URL per price).
"""
from copy import copy
import openpyxl

XL = "data/brand-corrected-import/Brand-Corrected-Price-List.xlsx"
wb = openpyxl.load_workbook(XL)
scr = wb["Screens_Infinix"]
allws = wb["All_763_importable"]

# template styles from first data row of All
tpl_row = 2
new_rows = []
for row in scr.iter_rows(min_row=2, max_row=scr.max_row):
    series, model, code, status, sku, product, cat, brand, price, basis, url, notes = [c.value for c in row]
    unverified = (code == "(unverified)")
    desc = (f"Screen display for Infinix {model}" + ("" if unverified else f" ({code})")
            + f". Nigeria price: {basis}." + (f" {notes}" if notes else "")
            + (" Screen code unverified — confirm code." if unverified else ""))
    new_rows.append([
        product, sku, "Screens & Displays", "Infinix", f"Infinix {model}",
        price, (price * 100 if price else None), None, None,
        0, 5, "DRAFT", desc, None,
    ])
assert len(new_rows) == 171, len(new_rows)
new_rows.sort(key=lambda v: (str(v[4]).casefold(), str(v[0]).casefold()))

existing_skus = {row[1].value for row in allws.iter_rows(min_row=2, max_col=2)}
assert not any(r[1] in existing_skus for r in new_rows), "SKU already in All sheet"

# sanity: All sheet currently ends with Power category (Screens sorts after it)
last_cat = allws.cell(row=allws.max_row, column=3).value
print("All sheet last category before append:", last_cat)
assert last_cat == "Power & Volume Flex", last_cat

start = allws.max_row + 1
for i, vals in enumerate(new_rows):
    r = start + i
    for j, v in enumerate(vals, 1):
        cell = allws.cell(row=r, column=j, value=v)
        t = allws.cell(row=tpl_row, column=j)
        cell.font = copy(t.font); cell.fill = copy(t.fill)
        cell.alignment = copy(t.alignment); cell.border = copy(t.border)
        cell.number_format = t.number_format
allws.auto_filter.ref = f"A1:N{allws.max_row}"

# README sheet note
rm = wb["README"]
base = rm.max_row + 1
lines = [("", ""), ("SCREENS ALSO IN ALL SHEET", "b"),
         ("The 171 Infinix screen products (Screens_Infinix) are also listed in All_763_importable in catalogue format (same AUR-SCR SKUs): Nigeria market price shown as Retail, no supplier cost yet, stock 0, DRAFT. Screens_Infinix keeps the full price basis/source per row. All_763_importable now holds 1,066 rows (763 supplier + 56 added downboards + 76 added power flexes + 171 screens).", "")]
for k, (t, fmt) in enumerate(lines):
    c = rm.cell(row=base + k, column=1, value=t)
    s1 = rm.cell(row=1, column=1)
    c.font = copy(s1.font); c.alignment = copy(s1.alignment)
    if fmt == "b":
        f = copy(c.font); f.bold = True; c.font = f

wb.save(XL)

# readback verify
wb2 = openpyxl.load_workbook(XL)
all2 = wb2["All_763_importable"]
scr_block = [row for row in all2.iter_rows(min_row=2, max_row=all2.max_row) if row[2].value == "Screens & Displays"]
print("All max_row:", all2.max_row, "| screens rows in All:", len(scr_block),
      "| priced:", sum(1 for r in scr_block if r[5].value))
print("categories in order (first rows of each block):")
prev = None
for row in all2.iter_rows(min_row=2, max_row=all2.max_row):
    if row[2].value != prev:
        print("  row", row[0].row, "->", row[2].value, "|", row[4].value)
        prev = row[2].value
for row in wb2["Summary"].iter_rows(min_row=1, max_row=wb2["Summary"].max_row):
    if row[1].value == "Infinix":
        print("Summary:", [c.value for c in row])
print("saved OK")
