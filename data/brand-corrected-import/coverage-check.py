#!/usr/bin/env python3
"""Coverage check: imported list (763 products in the sheet) vs the 171 Infinix
screens search models.
A  = search models with NO imported product (definite missing).
A2 = search models matched only by a variant code (base-code match, e.g. X6857B
     in the import vs X6857 in the search list) - probably covered, flagged.
B  = imported Infinix phone models NOT in the search list, classified as
     name-variant of a search model / probable variant / no counterpart.
Matching is case-insensitive on the phone-model name, plus exact X-code match;
the imported side uses the phoneModel column (marketing name behind the code),
so cross-brand mislabelled rows still count.
Writes coverage-check.csv and adds a 'Coverage_Check' sheet to the workbook.
"""
import csv, re
from collections import defaultdict
from copy import copy
import openpyxl
from openpyxl.utils import get_column_letter

SRC = "data/brand-corrected-with-prices.csv"
SCR = "data/brand-corrected-import/infinix-screens-nigeria-prices.csv"
XL = "data/brand-corrected-import/Brand-Corrected-Price-List.xlsx"
OUT = "data/brand-corrected-import/coverage-check.csv"

code_re = re.compile(r"\bX\d{3,4}[A-Z]{0,2}\b", re.I)

def base_code(c):
    return re.sub(r"[A-Z]+$", "", c.upper()) if c else ""

def norm_key(s):
    return (s or "").strip().lower()

def strip_infinix(pm):
    p = (pm or "").strip()
    if p.lower().startswith("infinix "):
        p = p[7:].strip()
    return p

imp = list(csv.DictReader(open(SRC, newline="", encoding="utf-8")))
scr = list(csv.DictReader(open(SCR, newline="", encoding="utf-8")))

imp_by_model = defaultdict(list)          # lower model -> rows (Infinix phoneModel only)
imp_model_display = {}                    # lower model -> display name
imp_exact_codes = defaultdict(list)       # CODE -> rows (any imported row product text)
imp_base_codes = defaultdict(list)        # BASE -> rows
for r in imp:
    pm_raw = (r.get("phoneModel") or "").strip()
    if pm_raw.lower().startswith("infinix"):
        disp = strip_infinix(pm_raw)
        k = norm_key(disp)
        imp_by_model[k].append(r)
        imp_model_display.setdefault(k, disp)
    text = (r.get("product") or "") + " " + pm_raw
    for c in code_re.findall(text):
        cu = c.upper()
        imp_exact_codes[cu].append(r)
        imp_base_codes[base_code(cu)].append(r)

search_by_key = {norm_key(r["phoneModel"]): r for r in scr}
search_codes_exact = {r["screenModelCode"].upper(): r["phoneModel"] for r in scr if r["screenModelCode"]}
search_codes_base = defaultdict(list)
for r in scr:
    if r["screenModelCode"]:
        search_codes_base[base_code(r["screenModelCode"])].append(r["phoneModel"])

def rowset(rows):
    return {id(x): x for x in rows}

results = []   # per search model
for r in scr:
    model, code = r["phoneModel"], (r["screenModelCode"] or "")
    by_name = imp_by_model.get(norm_key(model), [])
    by_code = imp_exact_codes.get(code.upper(), []) if code else []
    exact = rowset(by_name + by_code)
    tier, how, n, examples = "missing", "", 0, []
    if exact:
        tier = "covered"
        how = "phone model" if by_name and by_code else ("phone model" if by_name else "X-code")
        n = len(exact)
        examples = sorted({(x.get("phoneModel") or "") for x in exact.values()})[:3]
    elif code and imp_base_codes.get(base_code(code)):
        tier = "probable"
        cand = imp_base_codes[base_code(code)]
        n = len(rowset(cand))
        ex_models = sorted({strip_infinix((x.get("phoneModel") or "")) for x in cand})[:3]
        ex_codes = sorted({c.upper() for x in cand for c in code_re.findall((x.get("product") or "") + " " + (x.get("phoneModel") or "")) if base_code(c) == base_code(code)})[:3]
        how = "variant code " + ", ".join(ex_codes) + (" (import model: " + ", ".join(ex_models) + ")" if ex_models else "")
    results.append(dict(series=r["series"], model=model, code=code or "(unverified)",
                        tier=tier, n=n, how=how, examples=", ".join(examples)))

covered = [x for x in results if x["tier"] == "covered"]
probable = [x for x in results if x["tier"] == "probable"]
missing = [x for x in results if x["tier"] == "missing"]

extra = []     # Section B classified
for k, mrows in sorted(imp_by_model.items()):
    if k in search_by_key:
        continue
    disp = imp_model_display[k]
    codes = sorted({c.upper() for x in mrows for c in code_re.findall((x.get("product") or "") + " " + (x.get("phoneModel") or ""))})
    exact_hit = next((search_codes_exact[c] for c in codes if c in search_codes_exact), None)
    base_hit = None
    if not exact_hit:
        for c in codes:
            if search_codes_base.get(base_code(c)):
                base_hit = search_codes_base[base_code(c)][0]
                break
    if re.fullmatch(r"X\d{3,4}[A-Z]{0,2}", disp, re.I) and disp.upper() in search_codes_exact:
        cls = f"Raw-code fallback in sheet — code matches search model {search_codes_exact[disp.upper()]}"
    elif exact_hit:
        cls = f"Name variant in sheet — same phone as search model {exact_hit}"
    elif base_hit:
        cls = f"Probable variant of search model {base_hit} (variant code)"
    else:
        cls = "No counterpart in search list"
    extra.append(dict(model=disp, n=len(mrows), codes=", ".join(codes), cls=cls,
                      skus=", ".join(x["sku"] for x in mrows[:5])))

genuine_b = [x for x in extra if x["cls"].startswith("No counterpart")]

print(f"Imported Infinix phone models (distinct): {len(imp_by_model)}")
print(f"Search models: {len(scr)} | covered: {len(covered)} | probable (variant code): {len(probable)} | MISSING: {len(missing)}")
print(f"Imported models not in search list: {len(extra)} (genuine: {len(genuine_b)})")
print("\n--- A2: probable (variant-code match only) ---")
for r in probable:
    print(f"  {r['model']} ({r['code']}) — {r['how']}")
print("\n--- A: search models MISSING from imported list ---")
cur = None
by_series = defaultdict(list)
for r in missing:
    by_series[r["series"]].append(r)
for s in ["Zero", "Note", "Hot", "S", "Smart", "GT"]:
    if s in by_series:
        print(f"[{s}] " + " · ".join(f"{r['model']} ({r['code']})" for r in by_series[s]))
print("\n--- B: imported Infinix models NOT in search list (classified) ---")
for r in extra:
    print(f"  {r['model']} x{r['n']} codes={r['codes'] or '-'} — {r['cls']}")

with open(OUT, "w", newline="", encoding="utf-8") as f:
    w = csv.writer(f)
    w.writerow(["section","series","phoneModel","screenModelCode","importedProducts","matchedBy","exampleSkus","notes"])
    secname = {"covered": "covered", "probable": "probable-variant-code", "missing": "missing-from-import"}
    for r in results:
        w.writerow([secname[r["tier"]], r["series"], r["model"], r["code"], r["n"], r["how"], r["examples"], ""])
    for r in extra:
        w.writerow(["imported-not-in-search", "Infinix", r["model"], r["codes"], r["n"], "", r["skus"], r["cls"]])

# --- workbook sheet ---
wb = openpyxl.load_workbook(XL)
if "Coverage_Check" in wb.sheetnames:
    del wb["Coverage_Check"]
ws = wb.create_sheet("Coverage_Check", 5)
hdr_src = wb["All_763_importable"][1]
def style_header(row, values):
    for j, h in enumerate(values, 1):
        c = ws.cell(row=row, column=j, value=h); s = hdr_src[[0,1,4,8,10][j-1]]
        c.font = copy(s.font); c.fill = copy(s.fill); c.alignment = copy(s.alignment); c.border = copy(s.border)
def section_title(row, text):
    c = ws.cell(row=row, column=1, value=text)
    src = ws.cell(row=1, column=1)
    c.font = copy(src.font); c.alignment = copy(src.alignment)
    f = copy(c.font); f.bold = True; c.font = f
    return row + 1

r = 1
ws.cell(row=r, column=1, value="COVERAGE CHECK — imported list (sheet, 763 products) vs Infinix screens search models (171)")
r = section_title(r + 1, f"Summary: {len(scr)} search models · {len(covered)} covered in the imported list · {len(probable)} probable (variant code only) · {len(missing)} MISSING · imported Infinix models not in search list: {len(extra)} ({len(genuine_b)} with no counterpart)")
r = section_title(r + 1, "Matched by phone-model name (sheet column, case-insensitive) OR exact X-code in the product; 'probable' = base-code variant match. Cross-brand mislabelled rows count via their decoded phone model. Checked Dec 2026.")
r += 1
r = section_title(r, f"A. SEARCH MODELS MISSING FROM THE IMPORTED LIST ({len(missing)} of {len(scr)})")
style_header(r, ["Series", "Phone Model", "Screen model code", "Imported products", "Note"]); r += 1
for rec in missing:
    ws.cell(row=r, column=1, value=rec["series"])
    ws.cell(row=r, column=2, value=rec["model"])
    ws.cell(row=r, column=3, value=rec["code"])
    ws.cell(row=r, column=4, value=0)
    ws.cell(row=r, column=5, value="No charging board / power flex product for this model in the imported list" + (" — code also unverified" if rec["code"] == "(unverified)" else ""))
    r += 1
r += 1
r = section_title(r, f"A2. PROBABLY COVERED — VARIANT CODE ONLY ({len(probable)})")
style_header(r, ["Series", "Phone Model", "Screen model code", "Imported products", "Matched by"]); r += 1
for rec in probable:
    ws.cell(row=r, column=1, value=rec["series"])
    ws.cell(row=r, column=2, value=rec["model"])
    ws.cell(row=r, column=3, value=rec["code"])
    ws.cell(row=r, column=4, value=rec["n"])
    ws.cell(row=r, column=5, value=rec["how"])
    r += 1
r += 1
r = section_title(r, f"B. IMPORTED INFINIX MODELS NOT IN THE SEARCH LIST ({len(extra)}; {len(genuine_b)} with no counterpart)")
style_header(r, ["Phone Model (as in sheet)", "Products", "Codes in products", "Example SKUs", "Classification"]); r += 1
for rec in extra:
    ws.cell(row=r, column=1, value=rec["model"])
    ws.cell(row=r, column=2, value=rec["n"])
    ws.cell(row=r, column=3, value=rec["codes"])
    ws.cell(row=r, column=4, value=rec["skus"])
    ws.cell(row=r, column=5, value=rec["cls"])
    r += 1
r += 1
r = section_title(r, f"C. FULL COVERAGE TABLE — all {len(scr)} search models")
style_header(r, ["Series", "Phone Model", "Screen model code", "Imported products", "Tier / matched by"]); r += 1
tier_label = {"covered": "covered", "probable": "probable (variant code)", "missing": "MISSING"}
for rec in results:
    ws.cell(row=r, column=1, value=rec["series"])
    ws.cell(row=r, column=2, value=rec["model"])
    ws.cell(row=r, column=3, value=rec["code"])
    ws.cell(row=r, column=4, value=rec["n"])
    ws.cell(row=r, column=5, value=tier_label[rec["tier"]] + ((" — " + rec["how"]) if rec["how"] else ""))
    r += 1

for j, w_ in enumerate([12, 36, 22, 16, 72], 1):
    ws.column_dimensions[get_column_letter(j)].width = w_
ws.freeze_panes = "A2"
wb.save(XL)
print("saved Coverage_Check sheet +", OUT, "max_row", ws.max_row)
