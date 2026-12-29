#!/usr/bin/env python3
"""Batteries Batch 23 (Dec 2026) — Copy/Original deployment + images.

Owner-confirmed design:
- Each of the 175 existing battery rows (AUR-BAT-0001..0175) becomes the
  ORIGINAL variant: keeps its SKU and price; Product name gains " (Original)".
- A COPY twin is inserted directly below each Original (All_763_importable,
  Batteries split, Batteries_<Brand> sheets): fresh SKU AUR-BAT-0176..0350
  (assigned in original-SKU order), Product gains " (Copy)", price blank/TBC.
- Image URLs from batteries-images.csv (web-harvested per battery code,
  173/175 codes; AUR-BAT-0012 EB-BG900ABB and AUR-BAT-0109 B-66 have no
  verifiable product photo and stay blank) are written to All col O,
  Batteries col O (new) and Batteries_<Brand> col L (new), on both variants.
- Summary sheet Batteries product counts updated (x2 per brand).
Workbook only, DRAFT, stock 0. Run from repo root:
  python3 data/brand-corrected-import/deploy-batteries-copy-original.py
"""
import csv
from copy import copy
import openpyxl
from openpyxl.utils import get_column_letter

XL = "data/brand-corrected-import/Brand-Corrected-Price-List.xlsx"
BASE = "data/brand-corrected-import"

images = {r["sku"]: r["image_url"] for r in csv.DictReader(open(f"{BASE}/batteries-images.csv", encoding="utf-8"))}
print(f"harvested images: {len(images)}")

wb = openpyxl.load_workbook(XL)
allws = wb["All_763_importable"]

# ---- locate originals (All sheet) ----
orig_rows = []  # (row_idx, sku)
for row in allws.iter_rows(min_row=2, min_col=2, max_col=2):
    v = row[0].value
    if v and str(v).startswith("AUR-BAT-"):
        orig_rows.append((row[0].row, str(v)))
assert len(orig_rows) == 175, f"expected 175 battery rows in All, found {len(orig_rows)}"
orig_rows.sort(key=lambda t: t[1])
twin_sku = {sku: f"AUR-BAT-{176 + i:04d}" for i, (_, sku) in enumerate(orig_rows)}
print(f"originals: {len(orig_rows)} ({orig_rows[0][1]}..{orig_rows[-1][1]}); twins: {twin_sku[orig_rows[0][1]]}..{twin_sku[orig_rows[-1][1]]}")

def copy_style(src_cell, dst_cell):
    dst_cell.font = copy(src_cell.font); dst_cell.fill = copy(src_cell.fill)
    dst_cell.alignment = copy(src_cell.alignment); dst_cell.border = copy(src_cell.border)
    dst_cell.number_format = src_cell.number_format

# ---- All_763_importable + Batteries split (15/14-col layout) ----
def deploy_wide(ws, sku_col, prod_col, price_cols, desc_col, img_col, name):
    targets = []
    for row in ws.iter_rows(min_row=2, min_col=sku_col, max_col=sku_col):
        v = row[0].value
        if v and str(v).startswith("AUR-BAT-"):
            targets.append((row[0].row, str(v)))
    assert len(targets) == 175, f"{name}: expected 175, found {len(targets)}"
    for ridx, sku in sorted(targets, reverse=True):  # bottom-up so indices stay valid
        base_prod = ws.cell(ridx, prod_col).value
        desc = ws.cell(ridx, desc_col).value or ""
        # original: suffix + image
        ws.cell(ridx, prod_col).value = f"{base_prod} (Original)"
        if img_col:
            ws.cell(ridx, img_col).value = images.get(sku)
        ws.insert_rows(ridx + 1)
        # copy ALL values + styles from the Original row, then override twin fields
        for j in range(1, (img_col or desc_col) + 1):
            ws.cell(ridx + 1, j).value = ws.cell(ridx, j).value
            copy_style(ws.cell(ridx, j), ws.cell(ridx + 1, j))
        ws.cell(ridx + 1, prod_col).value = f"{base_prod} (Copy)"
        ws.cell(ridx + 1, sku_col).value = twin_sku[sku]
        for pc in price_cols:
            ws.cell(ridx + 1, pc).value = None
        ws.cell(ridx + 1, desc_col).value = f"COPY variant of {sku} - price TBC (owner to supply). " + desc
        if img_col:
            ws.cell(ridx + 1, img_col).value = images.get(sku)
    print(f"{name}: deployed 175 Copy twins below Originals")

# Batteries split: add Image URL col O first
bws = wb["Batteries"]
hdr_o = bws.cell(1, 15, value="Image URL")
copy_style(allws.cell(1, 15), hdr_o)
bws.column_dimensions["O"].width = 50.0

deploy_wide(allws, sku_col=2, prod_col=1, price_cols=[6, 7, 8, 9], desc_col=13, img_col=15, name="All")
deploy_wide(bws, sku_col=2, prod_col=1, price_cols=[6, 7, 8, 9], desc_col=13, img_col=15, name="Batteries")

# ---- Batteries_<Brand> sheets (11-col layout -> add col L Image URL) ----
brand_sheets = [s for s in wb.sheetnames if s.startswith("Batteries_")]
total = 0
for name in brand_sheets:
    ws = wb[name]
    hdr_l = ws.cell(1, 12, value="Image URL")
    copy_style(ws.cell(1, 11), hdr_l)
    ws.column_dimensions["L"].width = 50.0
    targets = []
    for row in ws.iter_rows(min_row=2, min_col=4, max_col=4):
        v = row[0].value
        if v and str(v).startswith("AUR-BAT-"):
            targets.append((row[0].row, str(v)))
    for ridx, sku in sorted(targets, reverse=True):
        base_prod = ws.cell(ridx, 5).value
        notes = ws.cell(ridx, 11).value or ""
        ws.cell(ridx, 5).value = f"{base_prod} (Original)"
        ws.cell(ridx, 12).value = images.get(sku)
        ws.insert_rows(ridx + 1)
        ws.cell(ridx + 1, 5).value = f"{base_prod} (Copy)"
        ws.cell(ridx + 1, 4).value = twin_sku[sku]
        ws.cell(ridx + 1, 8).value = None  # price blank/TBC
        ws.cell(ridx + 1, 9).value = "Copy variant - Nigeria price TBC (owner to supply)"
        ws.cell(ridx + 1, 11).value = f"COPY variant of {sku}. " + notes
        ws.cell(ridx + 1, 12).value = images.get(sku)
        for j in range(1, 13):
            copy_style(ws.cell(ridx, j), ws.cell(ridx + 1, j))
        ws.cell(ridx + 1, 5).value = f"{base_prod} (Copy)"
        ws.cell(ridx + 1, 4).value = twin_sku[sku]
        ws.cell(ridx + 1, 8).value = None
        ws.cell(ridx + 1, 9).value = "Copy variant - Nigeria price TBC (owner to supply)"
        ws.cell(ridx + 1, 11).value = f"COPY variant of {sku}. " + notes
        ws.cell(ridx + 1, 12).value = images.get(sku)
    total += len(targets)
    ws.auto_filter.ref = f"A1:L{ws.max_row}"
    print(f"{name}: {len(targets)} Originals + twins")
assert total == 175, f"brand sheets total {total} != 175"

# ---- filters + Summary ----
allws.auto_filter.ref = f"A1:O{allws.max_row}"
bws.auto_filter.ref = f"A1:O{bws.max_row}"
summ = wb["Summary"]
for row in summ.iter_rows(min_row=2):
    if row[0].value == "Batteries" and isinstance(row[2].value, (int, float)):
        row[2].value = int(row[2].value) * 2

wb.save(XL)
print(f"Saved. All rows now: {allws.max_row - 1}; Batteries split rows: {bws.max_row - 1}")
