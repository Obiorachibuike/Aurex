#!/usr/bin/env python3
"""Zero 6 / Zero 6 Pro code correction (Dec 2026).

Firmware lists (infinixfirmware.io, androidmtk, halab-tech) consistently give
Zero 6 = X620 and Zero 6 Pro = X620B. The sheet previously had them swapped
(following unlocktool/service-centre listings). This patch swaps the codes in:
workbook sheets (Screens_Infinix, Added_Downboards, All_763_importable,
Charging_boards by SKU, Coverage_Check), infinix-screens-nigeria-prices.csv,
coverage-check.csv, and added-downboards.csv. Zero 9 stays unverified — no
X-code exists in firmware/APEX/GSMArena tables (searched again Dec 2026; only
unofficial rumor spec pages mention a "Zero 9", with no model number).
"""
import csv
import openpyxl

XL = "data/brand-corrected-import/Brand-Corrected-Price-List.xlsx"
SWAPS = [("Zero 6", "X620B", "X620"), ("Zero 6 Pro", "X620", "X620B")]
STATUS = "verified (firmware lists; some sites swap the X620/X620B suffix)"

wb = openpyxl.load_workbook(XL)

def find_rows(ws, col1based, val, min_row=1):
    return [row[0].row for row in ws.iter_rows(min_row=min_row, max_row=ws.max_row) if row[col1based - 1].value == val]

# Screens_Infinix: col2 model, col3 code, col4 status, col6 product
ws = wb["Screens_Infinix"]
for model, old, new in SWAPS:
    rows = find_rows(ws, 2, model, min_row=2)
    assert len(rows) == 1, (model, rows)
    r = rows[0]
    assert ws.cell(r, 3).value == old, (model, ws.cell(r, 3).value)
    ws.cell(r, 3).value = new
    ws.cell(r, 4).value = STATUS
    ws.cell(r, 6).value = f"Infinix {model} Screen Display ({new})"

# Added_Downboards: col1 display model, col2 code, col4 product
ws = wb["Added_Downboards"]
for model, old, new in SWAPS:
    rows = find_rows(ws, 1, f"Infinix {model}")
    assert len(rows) == 1, (model, rows)
    r = rows[0]
    assert ws.cell(r, 2).value == old, (model, ws.cell(r, 2).value)
    ws.cell(r, 2).value = new
    ws.cell(r, 4).value = f"Infinix {new} board"

# All + Charging by SKU (col2): col1 product, col13 description
for sh in ("All_763_importable", "Charging_boards"):
    ws = wb[sh]
    for sku, old, new in [("AUR-BRD-000632", "X620B", "X620"), ("AUR-BRD-000633", "X620", "X620B")]:
        rows = find_rows(ws, 2, sku, min_row=2)
        assert len(rows) == 1, (sh, sku, rows)
        r = rows[0]
        ws.cell(r, 1).value = f"Infinix {new} board"
        d = ws.cell(r, 13).value or ""
        assert f"({old})" in d, (sh, sku, d)
        ws.cell(r, 13).value = d.replace(f"({old})", f"({new})")

# Coverage_Check: col2 model, col3 code (Sections A and C)
ws = wb["Coverage_Check"]
for model, old, new in SWAPS:
    n = 0
    for row in ws.iter_rows(min_row=1, max_row=ws.max_row):
        if row[1].value == model and row[2].value == old:
            row[2].value = new
            n += 1
    assert n >= 1, (model, n)
    print(f"Coverage_Check {model}: updated {n} row(s) {old} -> {new}")

wb.save(XL)
print("workbook patched")

def patch_csv(path, fn):
    with open(path, newline="", encoding="utf-8") as f:
        rows = list(csv.DictReader(f)); fields = list(rows[0].keys()) if rows else []
    n = fn(rows)
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=fields); w.writeheader(); w.writerows(rows)
    print(path, "patched rows:", n)

def fix_screens(rows):
    n = 0
    for r in rows:
        for model, old, new in SWAPS:
            if r["phoneModel"] == model:
                assert r["screenModelCode"] == old, (model, r["screenModelCode"])
                r["screenModelCode"] = new
                r["codeStatus"] = STATUS
                r["product"] = f"Infinix {model} Screen Display ({new})"
                n += 1
    return n

def fix_coverage(rows):
    n = 0
    for r in rows:
        for model, old, new in SWAPS:
            if r["phoneModel"] == model and r["screenModelCode"] == old:
                r["screenModelCode"] = new
                n += 1
    return n

def fix_added(rows):
    n = 0
    for r in rows:
        for sku, old, new in [("AUR-BRD-000632", "X620B", "X620"), ("AUR-BRD-000633", "X620", "X620B")]:
            if r["sku"] == sku:
                r["product"] = f"Infinix {new} board"
                assert f"({old})" in r["description"], r["description"]
                r["description"] = r["description"].replace(f"({old})", f"({new})")
                n += 1
    return n

patch_csv("data/brand-corrected-import/infinix-screens-nigeria-prices.csv", fix_screens)
patch_csv("data/brand-corrected-import/coverage-check.csv", fix_coverage)
patch_csv("data/brand-corrected-import/added-downboards.csv", fix_added)

# readback
wb2 = openpyxl.load_workbook(XL)
for sh, col_model in [("Screens_Infinix", 2), ("Added_Downboards", 1)]:
    ws = wb2[sh]
    for row in ws.iter_rows(min_row=1, max_row=ws.max_row):
        v = row[col_model - 1].value
        if v in ("Zero 6", "Zero 6 Pro") or (isinstance(v, str) and v in ("Infinix Zero 6", "Infinix Zero 6 Pro")):
            print(sh, v, "-> code:", ws.cell(row[0].row, 3 if sh == "Screens_Infinix" else 2).value)
print("done")
