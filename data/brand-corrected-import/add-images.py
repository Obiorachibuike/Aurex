#!/usr/bin/env python3
"""Image URL backfill (Dec 2026) — phased rollout, phase 1: Back Covers.

Adds an "Image URL" column (owner-confirmed placement):
- All_763_importable: column O (15), workbook-wide (other categories stay
  blank until their phase),
- Back_Covers split sheet: column O (15),
- Back_Covers_<Brand> sheets: column K (11).
Populates from per-brand image CSVs (<brand>-backcover-images.csv:
phoneModel, imageUrl, sourceUrl, notes) harvested from PhoneXperts Back
Cover category pages (actual replacement-part photos). Model names are
matched to each brand master (<brand>-models.csv) with the same norm rules
as build-backcovers.py; entries with no master match are SKIP-reported in
backcover-images-report.txt (never assigned to a guessed model). First
image wins per model; later duplicates are reported. Idempotent: re-running
overwrites values, so later harvest batches just extend the CSVs.
Usage: python3 add-images.py backcovers
"""
import csv, re, sys
from copy import copy
import openpyxl
from openpyxl.utils import get_column_letter

phase = sys.argv[1] if len(sys.argv) > 1 else "backcovers"
assert phase in ("backcovers", "screens", "charging", "power"), "phase must be backcovers or screens"

XL = "data/brand-corrected-import/Brand-Corrected-Price-List.xlsx"
BASE = "data/brand-corrected-import"

CFG = {
 "samsung": dict(BRAND="Samsung", strip=["samsung ", "galaxy "], ALIAS={}),
 "tecno":   dict(BRAND="Tecno",   strip=["tecno "], ALIAS={}),
 "infinix": dict(BRAND="Infinix", strip=["infinix "], ALIAS={}),
 "itel":    dict(BRAND="Itel",    strip=["itel "], ALIAS={}),
 "redmi":   dict(BRAND="Redmi",   strip=["xiaomi ", "redmi "], ALIAS={}),
 "xiaomi":  dict(BRAND="Xiaomi",  strip=["xiaomi ", "redmi ", "pocophone ", "poco "], ALIAS={}),
 "oppo":    dict(BRAND="OPPO",    strip=["oppo "], ALIAS={}),
}
CFG_SCREENS = dict(CFG)
CFG_SCREENS["realme"] = dict(BRAND="Realme", strip=["realme "], ALIAS={})
CFG_SCREENS["huawei"] = dict(BRAND="Huawei", strip=["huawei ", "honor "], ALIAS={})
CFG_SCREENS["vivo"] = dict(BRAND="Vivo", strip=["vivo "], ALIAS={})
CFG_SCREENS["nokia"] = dict(BRAND="Nokia", strip=["nokia "], ALIAS={})
CFG_SCREENS["iphone"] = dict(BRAND="iPhone", strip=["iphone ", "apple "], ALIAS={})

def make_norm(cfg):
    def norm(pm):
        p = (pm or "").strip().lower()
        changed = True
        while changed:
            changed = False
            for pre in cfg["strip"]:
                if p.startswith(pre):
                    p = p[len(pre):].strip(); changed = True
        k = re.sub(r"\s+", " ", p.replace("-", " ").replace("/", " ").replace("(", " ").replace(")", " ")).strip()
        k = re.sub(r"\s*\+\s*", "+", k)
        return cfg["ALIAS"].get(k, k)
    return norm

wb = openpyxl.load_workbook(XL)
allws = wb["All_763_importable"]
splitws = wb["Back_Covers"]

def ensure_header(ws, col, title, style_from_col):
    c = ws.cell(row=1, column=col)
    if c.value != title:
        c.value = title
        s = ws.cell(row=1, column=style_from_col)
        c.font = copy(s.font); c.fill = copy(s.fill); c.alignment = copy(s.alignment); c.border = copy(s.border)
    ws.column_dimensions[get_column_letter(col)].width = 50
    return c

ensure_header(allws, 15, "Image URL", 14)
ensure_header(splitws, 15, "Image URL", 14)
allws.auto_filter.ref = f"A1:O{allws.max_row}"
splitws.auto_filter.ref = f"A1:O{splitws.max_row}"

# SKU -> row index maps (rebuilt per brand additions)
def sku_map(ws, sku_col):
    m = {}
    for row in ws.iter_rows(min_row=2, max_col=sku_col):
        v = row[sku_col - 1].value
        if v: m[v] = row[sku_col - 1].row
    return m

all_sku = sku_map(allws, 2)
split_sku = sku_map(splitws, 2)


if phase == "screens":
    sreport = []
    stot = 0
    for brandkey, cfg in CFG_SCREENS.items():
        BRAND = cfg["BRAND"]; norm = make_norm(cfg)
        import os
        csvpath = f"{BASE}/{brandkey}-screen-images.csv"
        sheetname = f"Screens_{BRAND}"
        if not os.path.exists(csvpath) or sheetname not in wb.sheetnames:
            sreport.append(f"{BRAND}: no screen-images CSV / sheet — skipped")
            print(sreport[-1]); continue
        masters = list(csv.DictReader(open(f"{BASE}/{brandkey}-models.csv", encoding="utf-8")))
        master_by_norm = {norm(r["phoneModel"]): r["phoneModel"] for r in masters}
        ws = wb[sheetname]
        ensure_header(ws, 13, "Image URL", 12)
        ws.auto_filter.ref = f"A1:M{ws.max_row}"
        sku_by_model = {}
        row_by_model = {}
        for row in ws.iter_rows(min_row=2, max_col=5):
            if row[1].value:
                sku_by_model[row[1].value] = row[4].value
                row_by_model[row[1].value] = row[1].row
        entries = list(csv.DictReader(open(csvpath, encoding="utf-8")))
        assigned, skipped, dupes = [], [], []
        seen_models = set()
        for e in entries:
            model = master_by_norm.get(norm(e["phoneModel"]))
            if not model:
                skipped.append(e["phoneModel"]); continue
            if model in seen_models:
                dupes.append(f"{model} (extra entry: {e['imageUrl']})"); continue
            seen_models.add(model)
            url = (e["imageUrl"] or "").strip()
            if not url: continue
            sku = sku_by_model.get(model)
            if model in row_by_model:
                ws.cell(row=row_by_model[model], column=13, value=url)
            if sku and sku in all_sku:
                allws.cell(row=all_sku[sku], column=15, value=url)
            assigned.append(model)
        stot += len(assigned)
        sreport.append(f"{BRAND}: screen images assigned {len(assigned)}/{len(masters)} models"
                      + (f"; SKIP (not in master): {', '.join(skipped)}" if skipped else "; SKIP: none")
                      + (f"; duplicates ignored: {'; '.join(dupes)}" if dupes else ""))
        print(sreport[-1])
    wb.save(XL)
    with open(f"{BASE}/screen-images-report.txt", "w", encoding="utf-8") as f:
        f.write("Screens image harvest — phased (updated Dec 2026)\n")
        f.write("Source: PhoneXperts LCD Screen category pages via wp/v2/product + wp/v2/media (actual part photos).\n\n")
        for line in sreport: f.write(line + "\n")
        f.write(f"\nTotal screen images assigned (this phase): {stot}.\n")
    print(f"Saved screens. Total screen images assigned: {stot}; All rows: {allws.max_row - 1}; Image URL col O on All, col M on Screens_<Brand> sheets.")
    sys.exit(0)


if phase in ("charging", "power"):
    SPLIT = "Charging_boards" if phase == "charging" else "Power_volume_flex"
    CATS = "Charging Ports & Flex" if phase == "charging" else "Power & Volume Flex"
    suffix = "charging" if phase == "charging" else "power"
    splitws2 = wb[SPLIT]
    ensure_header(splitws2, 15, "Image URL", 14)
    splitws2.auto_filter.ref = f"A1:O{splitws2.max_row}"
    split_sku2 = sku_map(splitws2, 2)
    # model -> (sku,row) on split sheet (Phone Model col 5, SKU col 2)
    LEAD = ('for','samsung','galaxy','vivo','oppo','realme','xiaomi','redmi','huawei','honor','tecno','infinix','itel','nokia','poco','oneplus','apple')
    TRAIL = ('tft','oled','amoled','cog','oem','original','global','china','eu','us','version','edition')
    def gnorm(s):
        q = (s or '').strip().lower().replace('-',' ').replace('/',' ').replace('(',' ').replace(')',' ')
        q = re.sub(r'\b(sm|rmx|cph|ta|pd|pe|pg|ph|pj|pk|pl|pm|pn|pa|pb|pc|pf|pi|rm|cm|ch)[a-z]?\d{3,5}[a-z]?\b',' ',q)
        toks = [x for x in re.sub(r'\s+',' ',q).strip().split(' ') if x]
        while toks and toks[0] in LEAD: toks = toks[1:]
        while toks and toks[-1] in TRAIL: toks = toks[:-1]
        q = re.sub(r'\s*\+\s*','+',' '.join(toks))
        return re.sub(r'\s+',' ',q).strip()
    def bgroup(s):
        q = ' ' + (s or '').lower() + ' '
        for tok, grp in (('samsung','samsung'),('galaxy','samsung'),('itel','itel'),('infinix','infinix'),('tecno','tecno'),('realme','realme'),('oppo','oppo'),('vivo','vivo'),('huawei','huawei'),('honor','huawei'),('nokia','nokia'),('iphone','iphone'),('apple','iphone'),('xiaomi','xiaomi'),('redmi','xiaomi'),('poco','xiaomi')):
            if f' {tok} ' in q or f' {tok}' in q[:q.find(' ')+len(tok)+1]:
                return grp
        return ''
    BGROUP = {'redmi':'xiaomi'}
    split_by_model = {}; split_ambig = set(); split_gnorm_all = {}
    for row in splitws2.iter_rows(min_row=2, max_col=5):
        if row[4].value and row[2].value == CATS:
            k = (bgroup(row[4].value), gnorm(row[4].value))
            if k in split_by_model and split_by_model[k][0] != row[1].value:
                split_ambig.add(k)
            split_by_model.setdefault(k, (row[1].value, row[4].row))
            split_gnorm_all.setdefault(gnorm(row[4].value), set()).add((row[1].value, row[4].row))
    for k in split_ambig: split_by_model.pop(k, None)
    def fullnorm(s):
        q = (s or '').strip().lower().replace('-',' ').replace('/',' ').replace('(',' ').replace(')',' ')
        q = re.sub(r'\s+',' ',q).strip()
        q = re.sub(r'^for\s+','',q)
        return re.sub(r'\s*\+\s*','+',q)
    split_full = {}
    for row in splitws2.iter_rows(min_row=2, max_col=5):
        if row[4].value and row[2].value == CATS:
            split_full.setdefault(fullnorm(row[4].value), []).append((row[1].value, row[4].row))
    sreport = []; stot = 0
    for brandkey, cfg in CFG_SCREENS.items():
        BRAND = cfg["BRAND"]; norm = make_norm(cfg)
        import os
        csvpath = f"{BASE}/{brandkey}-{suffix}-images.csv"
        if not os.path.exists(csvpath):
            continue
        masters = list(csv.DictReader(open(f"{BASE}/{brandkey}-models.csv", encoding="utf-8")))
        master_by_norm = {norm(r["phoneModel"]): r["phoneModel"] for r in masters}
        entries = list(csv.DictReader(open(csvpath, encoding="utf-8")))
        assigned, skipped, dupes = [], [], []
        seen_models = set()
        for e in entries:
            model = master_by_norm.get(norm(e["phoneModel"]))
            if not model:
                skipped.append(e["phoneModel"]); continue
            if model in seen_models:
                dupes.append(f"{model} (extra entry: {e['imageUrl']})"); continue
            seen_models.add(model)
            url = (e["imageUrl"] or "").strip()
            if not url: continue
            hits = split_full.get(fullnorm(model))
            if not hits:
                h = split_by_model.get((BGROUP.get(brandkey, brandkey), gnorm(model)))
                hits = [h] if h else None
            if not hits:
                cands = split_gnorm_all.get(gnorm(model), set())
                hits = list(cands) if len(cands) == 1 else None
            if hits:
                for sku, srow in hits:
                    splitws2.cell(row=srow, column=15, value=url)
                    if sku in all_sku:
                        allws.cell(row=all_sku[sku], column=15, value=url)
                assigned.append(model)
            else:
                skipped.append(model + ' (no workbook row)')
        stot += len(assigned)
        sreport.append(f"{BRAND}: {suffix} images assigned {len(assigned)}/{len(masters)} models"
                      + (f"; SKIP (not in master): {', '.join(skipped)}" if skipped else "; SKIP: none")
                      + (f"; duplicates ignored: {'; '.join(dupes)}" if dupes else ""))
        print(sreport[-1])
    wb.save(XL)
    with open(f"{BASE}/{suffix}-images-report.txt", "w", encoding="utf-8") as f:
        f.write(f"{CATS} image harvest — phased (updated Dec 2026)\n")
        f.write("Source: PhoneXperts part category pages via wp/v2/product + wp/v2/media (actual part photos).\n\n")
        for line in sreport: f.write(line + "\n")
        f.write(f"\nTotal {suffix} images assigned (this phase): {stot}.\n")
    print(f"Saved {suffix}. Total {suffix} images assigned: {stot}; All rows: {allws.max_row - 1}; Image URL col O on All + {SPLIT} split.")
    sys.exit(0)

report = []
tot_assigned = 0
for brandkey, cfg in CFG.items():
    BRAND = cfg["BRAND"]; norm = make_norm(cfg)
    masters = list(csv.DictReader(open(f"{BASE}/{brandkey}-models.csv", encoding="utf-8")))
    master_by_norm = {norm(r["phoneModel"]): r["phoneModel"] for r in masters}
    ws = wb[f"Back_Covers_{BRAND}"]
    ensure_header(ws, 11, "Image URL", 10)
    ws.auto_filter.ref = f"A1:K{ws.max_row}"
    # brand sheet: SKU by model
    sku_by_model = {}
    for row in ws.iter_rows(min_row=2, max_col=3):
        if row[0].value: sku_by_model[row[0].value] = row[2].value
    row_by_model = {}
    for row in ws.iter_rows(min_row=2, max_col=1):
        if row[0].value: row_by_model[row[0].value] = row[0].row

    entries = list(csv.DictReader(open(f"{BASE}/{brandkey}-backcover-images.csv", encoding="utf-8")))
    assigned, skipped, dupes = [], [], []
    seen_models = set()
    for e in entries:
        model = master_by_norm.get(norm(e["phoneModel"]))
        if not model:
            skipped.append(e["phoneModel"]); continue
        if model in seen_models:
            dupes.append(f"{model} (extra entry: {e['imageUrl']})"); continue
        seen_models.add(model)
        url = (e["imageUrl"] or "").strip()
        if not url: continue
        sku = sku_by_model.get(model)
        if model in row_by_model:
            ws.cell(row=row_by_model[model], column=11, value=url)
        if sku and sku in all_sku:
            allws.cell(row=all_sku[sku], column=15, value=url)
        if sku and sku in split_sku:
            splitws.cell(row=split_sku[sku], column=15, value=url)
        assigned.append(model)
    tot_assigned += len(assigned)
    report.append(f"{BRAND}: images assigned {len(assigned)}/{len(masters)} models"
                  + (f"; SKIP (not in master): {', '.join(skipped)}" if skipped else "; SKIP: none")
                  + (f"; duplicates ignored: {'; '.join(dupes)}" if dupes else ""))
    print(report[-1])

wb.save(XL)
with open(f"{BASE}/backcover-images-report.txt", "w", encoding="utf-8") as f:
    f.write("Back Covers image harvest — phased (updated Dec 2026)\n")
    f.write("Source: PhoneXperts Back Cover category pages (actual part photos). "
            "Models with no listing on fetched pages stay blank (reported, never invented).\n\n")
    for line in report: f.write(line + "\n")
    f.write(f"\nTotal images assigned (cumulative): {tot_assigned}.\n")
    f.write("Harvest method: PhoneXperts Back Cover category pages via fetch_page; "
            "path pagination /page/N/ works, ?product-page=N is IGNORED by the fetcher (returns p1). "
            "Each page = 2 chunks (~10 + ~2 listings). Categories: Tecno tecno-spare-parts/back-cover-tecno-spare-parts (72 listings, 6pp); "
            "Xiaomi/Redmi xiaomi-spare-parts/back-cover-xiaomi-spare-parts (623, 52pp); "
            "OPPO oppo-parts/back-cover-oppo-parts (416, 35pp); Samsung galaxy-spare-parts/back-cover-galaxy-spare-parts (723, 61pp, found batch2); "
            "Infinix: NO Back Cover subcat under infinix-spare-parts (subcats: camera-parts/card-tray/flex-cable/lcd-screen/outer-glass/small-board) - covers sit elsewhere, slug TBD; "
            "Itel: no PhoneXperts back-cover category found. Then Screens/Batteries/Backglass phases.\n")
print(f"Saved. Total images assigned: {tot_assigned}; All rows: {allws.max_row - 1}; Image URL col O on All + Back_Covers split, col K on brand sheets.")
