#!/usr/bin/env python3
"""Fix Vivo/Infinix brand mixup (owner instruction, Dec 2026).

Five supplier rows are Infinix parts (codes X695/X697 = Note 10 Pro,
X6812B = Hot 11S, X6831 = Hot 30, X6710 = Note 30 VIP) but were filed
under Brand=Vivo with "Vivo ..." product names. After the Dec 2026 rename
(product = phone model for non-exempt brands) they showed as "Infinix ..."
products under Vivo. Resolution: Brand := Infinix and restore proper
Infinix product names (code + part type), so Infinix product names are
never merely the phone model. Applied to the workbook (All + splits),
data/brand-corrected-with-prices.csv, the charging-ports/power-volume-flex
import split CSVs (rows moved Vivo -> Infinix files), and the Manifest
sheet counts/min/max for the four affected files.
"""
import csv
import openpyxl

XL = "data/brand-corrected-import/Brand-Corrected-Price-List.xlsx"
BASE = "data/brand-corrected-import"
FIX = {
    "AUR-BRD-000247": "Infinix X695 board",
    "AUR-BRD-000248": "Infinix X697 board",
    "AUR-PWR-000777": "Infinix X6812B power",
    "AUR-PWR-000775": "Infinix X6831(HOT30) power",
    "AUR-PWR-000778": "Infinix X6710 power",
}

wb = openpyxl.load_workbook(XL)
for sn in ["All_763_importable", "Charging_boards", "Power_volume_flex"]:
    ws = wb[sn]
    n = 0
    for row in ws.iter_rows(min_row=2, max_col=4):
        sku = row[1].value
        if sku in FIX:
            row[3].value = "Infinix"
            row[0].value = FIX[sku]
            n += 1
    print(sn, "fixed", n)

# Manifest recompute for affected split files (after CSV moves below)
def split_stats(fname):
    rows = list(csv.DictReader(open(f"{BASE}/{fname}", encoding="utf-8")))
    prices = [float(r["retailPrice"]) for r in rows if (r.get("retailPrice") or "").strip()]
    return len(rows), (int(min(prices)) if prices else None), (int(max(prices)) if prices else None)

moves = [("charging-ports--vivo.csv", "charging-ports--infinix.csv", ["AUR-BRD-000247", "AUR-BRD-000248"]),
         ("power-volume-flex--vivo.csv", "power-volume-flex--infinix.csv",
          ["AUR-PWR-000777", "AUR-PWR-000775", "AUR-PWR-000778"])]
for src, dst, skus in moves:
    with open(f"{BASE}/{src}", encoding="utf-8", newline="") as f:
        rd = csv.DictReader(f); fields = rd.fieldnames; rows = list(rd)
    moving = [r for r in rows if r["sku"] in skus]
    keeping = [r for r in rows if r["sku"] not in skus]
    if not moving:
        print(f"already moved: {skus} not in {src}"); continue
    for r in moving:
        r["brand"] = "Infinix"; r["name"] = FIX[r["sku"]]
    with open(f"{BASE}/{src}", "w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields); w.writeheader(); w.writerows(keeping)
    with open(f"{BASE}/{dst}", encoding="utf-8", newline="") as f:
        rd2 = csv.DictReader(f); assert rd2.fieldnames == fields; existing = list(rd2)
    with open(f"{BASE}/{dst}", "w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields); w.writeheader(); w.writerows(existing + moving)
    print(f"moved {len(moving)} rows {src} -> {dst}")

man = wb["Manifest"]
for row in man.iter_rows(min_row=2, max_col=7):
    fname = row[0].value
    if fname in ("charging-ports--vivo.csv", "charging-ports--infinix.csv",
                 "power-volume-flex--vivo.csv", "power-volume-flex--infinix.csv"):
        cnt, mn, mx = split_stats(fname)
        row[4].value = cnt; row[5].value = mn; row[6].value = mx
        print("Manifest", fname, cnt, mn, mx)

wb.save(XL)

# source-of-truth CSV
csvpath = "data/brand-corrected-with-prices.csv"
with open(csvpath, encoding="utf-8", newline="") as f:
    rd = csv.DictReader(f); fields = rd.fieldnames; rows = list(rd)
n = 0
for r in rows:
    if r.get("sku") in FIX:
        r["brand"] = "Infinix"; r["product"] = FIX[r["sku"]]; n += 1
with open(csvpath, "w", encoding="utf-8", newline="") as f:
    w = csv.DictWriter(f, fieldnames=fields); w.writeheader(); w.writerows(rows)
print("source CSV fixed rows:", n)
