#!/usr/bin/env python3
"""Build the Screens_Infinix sheet: 171 Infinix screen-display rows (phone model +
own screen/X code) with Nigeria (NGN) screen prices checked on the web (Dec 2026).
Sources per price are recorded in the sheet. Prices not found are left blank -
never invented. Adds sheet 'Screens_Infinix' to Brand-Corrected-Price-List.xlsx,
a Summary row, a README note, and writes infinix-screens-nigeria-prices.csv.
"""
import csv
from copy import copy
import openpyxl
from openpyxl.utils import get_column_letter

GW = "https://gadgetworld.com.ng/product-category/infinix-replacement-parts/"
PX = "https://phonexperts.ng/product-category/repair-spare-parts/infinix-spare-parts/lcd-screen-infinix-spare-parts/"
ONG = "https://ong.ng/s_11-phone-screens/t_infinix"
JIJI = "https://jiji.ng/11-phone-screens/infinix"
CC = "https://www.carlcare.com/ng/tips-detail/infinix-screen-and-battery-price/"
CC2 = "https://www.carlcare.com/ng/tips-detail/infinix-screen-replacement-price-in-nigeria/"
JUM = "https://www.jumia.com.ng/"

# (series, marketing model, screen/X code, code status)
M = [
 ("Zero","Zero","X506","verified"),("Zero","Zero 2","X509","verified"),("Zero","Zero 3","X552","verified"),
 ("Zero","Zero 4","X555","verified"),("Zero","Zero 4 Plus","X602","verified"),("Zero","Zero 5","X603","verified"),
 ("Zero","Zero 5 Pro","X603B","verified"),("Zero","Zero 6","X620B","verified - suffix swaps in some lists"),("Zero","Zero 6 Pro","X620","verified - suffix swaps in some lists"),
 ("Zero","Zero 8","X687","verified"),("Zero","Zero 8i","X687B","verified"),("Zero","Zero 9","","unverified - no code in checked tables"),
 ("Zero","Zero X","X6811B","verified"),("Zero","Zero X Pro","X6811","verified"),("Zero","Zero X Neo","X6810","verified"),
 ("Zero","Zero 5G","X6815","verified"),("Zero","Zero 20","X6821","verified"),("Zero","Zero 5G 2023","X6815C","verified"),
 ("Zero","Zero Ultra","X6820","verified"),("Zero","Zero 30","X6731B","verified"),("Zero","Zero 30 5G","X6731","verified"),
 ("Zero","Zero 40","X6860","verified"),("Zero","Zero 40 5G","X6861","verified"),("Zero","Zero Flip","X6962","verified"),
 ("Note","Hot Note","X551","verified"),("Note","Note 2","X600","verified"),("Note","Note 3","X601","verified"),
 ("Note","Note 3 Pro","X537","code disputed - X537 in one source, grouped under X601 in others"),("Note","Note 4","X572","verified"),("Note","Note 4 Pro","X571","verified"),
 ("Note","Note 5","X604","verified"),("Note","Note 5 Stylus","X605","verified"),("Note","Note 6","X610","verified"),
 ("Note","Note 7","X690","verified"),("Note","Note 7 Lite","X656","verified"),("Note","Note 8","X692","verified"),
 ("Note","Note 8i","X683B","verified"),("Note","Note 9","","unverified - no code in checked tables"),("Note","Note 10","X693","verified"),
 ("Note","Note 10 Pro","X695","verified"),("Note","Note 11","X663","verified"),("Note","Note 11 Pro","X697","verified"),
 ("Note","Note 11 Pro NFC","X697","family code - NFC variant"),("Note","Note 11i","X663","family code"),("Note","Note 11s","X698","verified"),
 ("Note","Note 12","X663","verified - also listed X670 in some firmware lists"),("Note","Note 12 5G","X671","verified"),
 ("Note","Note 12 Pro","X676","verified"),("Note","Note 12 Pro 5G","X671B","verified"),("Note","Note 12 G96","X670","verified"),
 ("Note","Note 12i","X6819","verified"),("Note","Note 12i 2022","X677","verified"),("Note","Note 12 2023","X676C","verified"),
 ("Note","Note 12 VIP","X672","verified"),("Note","Note 30","X6833B","verified"),("Note","Note 30 Pro","X678B","verified"),
 ("Note","Note 30 5G","X6711","verified"),("Note","Note 30 VIP","X6710","verified"),("Note","Note 30i","X6716","verified"),
 ("Note","Note 40","X6853","verified"),("Note","Note 40 5G","X6852","verified"),("Note","Note 40 Pro","X6850","verified"),
 ("Note","Note 40 Pro 5G","X6851","verified"),("Note","Note 40 Pro+ 5G","X6851B","verified"),("Note","Note 40X 5G","X6838","verified"),
 ("Note","Note 40S","X6850B","verified"),("Note","Note 40 Series Racing Edition","X6853","family code - Racing Edition variant"),
 ("Note","Note 50","X6858","verified"),("Note","Note 50 Pro","X6855","verified"),("Note","Note 50 Pro+ 5G","X6856","verified"),
 ("Note","Note 50X 5G+","X6857","verified"),("Note","Note 50S 5G+","X6870","verified"),("Note","Note Edge","","unverified - 2026 model, no code in checked tables"),
 ("Note","Note 60","X6879","verified"),("Note","Note 60 Pro","X6878","verified"),("Note","Note 60 Ultra","X6877","verified"),
 ("Hot","Hot 2","X510","verified"),("Hot","Hot 3","X554","verified"),("Hot","Hot S","X521","verified"),
 ("Hot","Hot 4","X557","verified"),("Hot","Hot 4 Pro","X556","verified"),("Hot","Hot 5","X559","verified"),
 ("Hot","Hot 5 Lite","X559","family code"),("Hot","Hot S3","X573","verified"),("Hot","Hot 6","X606","verified"),
 ("Hot","Hot 6 Pro","X608","verified"),("Hot","Hot 6X","X623","verified"),("Hot","Hot 7","X624","verified"),
 ("Hot","Hot 7 Pro","X625","verified"),("Hot","Hot 8","X650","verified"),("Hot","Hot 9","X655","verified"),
 ("Hot","Hot 9 Play","X680","verified"),("Hot","Hot 9 Pro","X655F","verified"),("Hot","Hot 10","X682","verified"),
 ("Hot","Hot 10i","X658","verified"),("Hot","Hot 10T","X689C","verified"),("Hot","Hot 10s","X689","verified"),
 ("Hot","Hot 10s NFC","X689","family code - NFC variant"),("Hot","Hot 10 Lite","X657B","verified"),("Hot","Hot 10 Play","X688B","verified"),
 ("Hot","Hot 11","X662","verified"),("Hot","Hot 11 Play","X688B","shared code/tray with Hot 10 Play"),("Hot","Hot 11s","X6812","verified"),
 ("Hot","Hot 11 2022","X675","verified"),("Hot","Hot 12","X6817","verified"),("Hot","Hot 12 Play","X6816","verified"),
 ("Hot","Hot 12 Pro","X668","verified"),("Hot","Hot 12i","X665","verified"),("Hot","Hot 20","X6826","verified"),
 ("Hot","Hot 20 Play","X6825","verified"),("Hot","Hot 20s","X6827","verified"),("Hot","Hot 20 5G","X666","verified"),
 ("Hot","Hot 20i","X665C","verified"),("Hot","Hot 30","X6831","verified"),("Hot","Hot 30i","X669","verified"),
 ("Hot","Hot 30i NFC","","unverified - NFC variant, no separate code in checked tables"),("Hot","Hot 30 Play","X6835","verified"),
 ("Hot","Hot 30 5G","X6832","verified"),("Hot","Hot 40","X6836","verified"),("Hot","Hot 40i","X6528","verified"),
 ("Hot","Hot 40 Pro","X6837","verified"),("Hot","Hot 50","X6882","verified"),("Hot","Hot 50i","X6531","verified"),("Hot","Hot 50 5G","X6720","verified"),
 ("Hot","Hot 50 Pro","X6881","verified"),("Hot","Hot 50 Pro+","X6880","verified"),("Hot","Hot 60","","unverified - base 4G code not in checked tables (5G is X6726)"),
 ("Hot","Hot 60i","X6728","verified"),("Hot","Hot 60 5G+","X6726","verified"),("Hot","Hot 60 Pro","X6885","verified"),
 ("Hot","Hot 60 Pro+","X6886","verified"),("Hot","Hot 70","X6895","verified"),("Hot","Hot 70 Pro","","unverified - no code in checked tables"),
 ("S","S2","X522","verified"),("S","S3X","X622","verified"),("S","S4","X626","verified"),
 ("S","S5","X652","verified"),("S","S5 Lite","X652","family code - shares X652 base in firmware lists"),("S","S5 Pro","X660","verified"),
 ("Smart","Smart","X5010","verified"),("Smart","Smart 2","X5515","verified"),("Smart","Smart 2 HD","X609","verified"),
 ("Smart","Smart 2 Pro","X5514","verified"),("Smart","Smart 3","X5516","verified"),("Smart","Smart 3 Plus","X627","verified"),
 ("Smart","Smart 4c","X653C","verified"),("Smart","Smart 4","X653","verified"),("Smart","Smart 5","X657","verified"),
 ("Smart","Smart 6","X6511","verified"),("Smart","Smart 6 HD","X6512","verified"),("Smart","Smart 6 Plus","X6823","verified - also X6511G variant"),
 ("Smart","Smart 7","X6515","verified"),("Smart","Smart 7 HD","X6516","verified"),("Smart","Smart 7 Plus","X6517","verified"),
 ("Smart","Smart 8","X6525","verified"),("Smart","Smart 8 HD","X6525","verified - shares base code with Smart 8 in firmware lists"),
 ("Smart","Smart 8 Pro","X6525B","verified"),("Smart","Smart 8 Plus","X6526","verified"),("Smart","Smart 9","X6532","verified"),
 ("Smart","Smart 9 HD","X6532C","verified"),("Smart","Smart 10","X6725","verified"),("Smart","Smart 10 Plus","X6725B","verified"),
 ("Smart","Smart 10 Pro","","unverified - no code in checked tables"),("Smart","Smart 10 HD","X6525D","verified"),
 ("Smart","Smart 20","","unverified - 2026 model, no code in checked tables"),("Smart","Smart 20e","","unverified - 2026 model, no code in checked tables"),
 ("GT","GT 10 Pro","X6739","verified"),("GT","GT 20 Pro","X6871","verified"),("GT","GT 30 Pro","X6873","verified"),
 ("GT","GT 30 5G","X6876","verified"),("GT","GT 50 Pro","X6891","verified"),
]
assert len(M) == 171, len(M)

# Nigeria price (NGN, screen part): model -> (price, basis, url, note)
P = {
 "Zero 2":(24500,"Carlcare NG official price list (incl. original part + repair, 2020 - reconfirm)",CC,""),
 "Zero 3":(11700,"Carlcare NG official price list (incl. repair, 2020 - reconfirm)",CC,""),
 "Zero 4":(16300,"Carlcare NG official price list (incl. repair, 2020 - reconfirm)",CC,""),
 "Zero 5":(18500,"Carlcare NG official price list (incl. repair, 2020 - reconfirm)",CC,""),
 "Zero 6":(21100,"Carlcare NG official price list (incl. repair, 2020 - reconfirm)",CC,""),
 "Zero 8":(25000,"Ong.ng Lagos (Ikeja) listing, checked Dec 2026",ONG,"Carlcare lists ₦23,900 (2020, incl. repair)"),
 "Zero X":(40000,"GadgetWorld NG, AMOLED assembly (confirm current price)",GW,"Listed jointly for Zero X / Zero X Pro"),
 "Zero X Pro":(40000,"GadgetWorld NG, AMOLED assembly (confirm current price)",GW,"Listed jointly for Zero X / Zero X Pro"),
 "Zero X Neo":(18500,"Jiji.ng listing X6810 replacement screen (generic)",JIJI,"Cheaper generic listing; AMOLED assembly listed at ₦40,000"),
 "Zero 5G":(27400,"PhoneXperts NG (Lekki, Lagos)",PX,"X6815/X6815B listing"),
 "Zero 20":(103900,"PhoneXperts NG, Original OLED assembly",PX,"Premium original OLED; cheaper grades may exist"),
 "Zero 30":(141200,"PhoneXperts NG, Original OLED assembly (Zero 30 4G listing)",PX,"Premium original OLED"),
 "Zero 30 5G":(143700,"PhoneXperts NG, Original OLED assembly",PX,"Premium original OLED"),
 "Zero 40":(50000,"Jiji.ng Lagos listing (X6860)",JIJI,""),
 "Note 2":(12800,"Carlcare NG (incl. repair, 2020; listed range ₦12,800-13,200)",CC,""),
 "Note 4":(14400,"Carlcare NG official price list (incl. repair, 2020 - reconfirm)",CC,""),
 "Note 4 Pro":(28700,"PhoneXperts NG (Lekki, Lagos)",PX,""),
 "Note 5":(17500,"Carlcare NG (incl. repair, 2020; listed range ₦17,500-21,750)",CC,""),
 "Note 6":(24000,"GadgetWorld NG (confirm current price)",GW,"PhoneXperts lists ₦74,900 for this model - confirm grade before ordering"),
 "Note 7":(13800,"Carlcare NG official price list (incl. repair, 2020 - reconfirm)",CC,""),
 "Note 8":(20000,"Ong.ng Lagos listing, checked Dec 2026",ONG,""),
 "Note 8i":(18000,"Ong.ng Lagos listing, checked Dec 2026",ONG,"PhoneXperts lists ₦13,000"),
 "Note 10":(20000,"Ong.ng Lagos listing, checked Dec 2026",ONG,""),
 "Note 10 Pro":(18500,"GadgetWorld NG (confirm current price)",GW,"Ong.ng lists ₦20,000; listing also covers Note 10 Pro NFC"),
 "Note 11":(35500,"GadgetWorld NG, AMOLED assembly (confirm current price)",GW,""),
 "Note 11 Pro NFC":(18500,"GadgetWorld NG (confirm current price)",GW,"Covered by Note 10 Pro / Note 10 Pro NFC listing"),
 "Note 12":(25000,"Ong.ng Lagos listing, checked Dec 2026",ONG,"AMOLED assembly listed at ₦35,500 (GadgetWorld); original OLED ₦50,000 (Ong.ng)"),
 "Note 12 5G":(76700,"PhoneXperts NG, AMOLED bundle listing (Note 12 family)",PX,"Bundle listing covers Note 11/12/12 VIP/12 5G/12 Pro 5G/12i 2022/12 2023"),
 "Note 12 Pro 5G":(76700,"PhoneXperts NG, AMOLED bundle listing (Note 12 family)",PX,"Bundle listing - see Note 12 5G"),
 "Note 12 G96":(35500,"GadgetWorld NG, AMOLED assembly (confirm current price)",GW,""),
 "Note 12i":(17000,"Jiji.ng Lagos listing, checked Dec 2026",JIJI,"Ong.ng lists ₦15,000"),
 "Note 12i 2022":(76700,"PhoneXperts NG, AMOLED bundle listing (Note 12 family)",PX,"Bundle listing - see Note 12 5G"),
 "Note 12 2023":(78500,"PhoneXperts NG, Original OLED assembly",PX,"PhoneXperts lists this under code X676B"),
 "Note 12 VIP":(76700,"PhoneXperts NG, AMOLED bundle listing (Note 12 family)",PX,"Bundle listing - see Note 12 5G"),
 "Note 30":(25000,"Ong.ng Lagos listing, checked Dec 2026",ONG,"PhoneXperts lists Note 30 4G OEM at ₦29,400"),
 "Note 30 Pro":(34200,"PhoneXperts NG, OEM assembly",PX,"Original OLED assembly listed at ₦103,900"),
 "Note 30i":(75800,"PhoneXperts NG, Original OLED assembly",PX,""),
 "Note 40 Pro":(50000,"Jiji.ng Lagos listing, original OLED (X6850)",JIJI,"Listing also covers X6851"),
 "Note 40 Pro 5G":(50000,"Jiji.ng Lagos listing, original OLED (X6850/X6851)",JIJI,"Shared listing with Note 40 Pro"),
 "Note 50":(98900,"Jiji.ng listing, original screen (Note 50 / 50 Pro / 50 Pro+ shared listing)",JIJI,"Shared original-screen listing"),
 "Note 50 Pro":(65000,"Jiji.ng Lagos listing (X6855)",JIJI,""),
 "Note 50 Pro+ 5G":(65000,"Jiji.ng Lagos listing (X6856)",JIJI,""),
 "Hot 2":(10200,"Carlcare NG official price list (incl. repair, 2020 - reconfirm)",CC,""),
 "Hot 4":(19900,"PhoneXperts NG (Lekki, Lagos)",PX,""),
 "Hot 5":(8800,"Carlcare NG (incl. repair, 2020; listed range ₦8,800-9,600)",CC,""),
 "Hot 5 Lite":(7800,"Carlcare NG (incl. repair, 2020 - reconfirm)",CC2,""),
 "Hot 6":(10200,"Carlcare NG official price list (incl. repair, 2020 - reconfirm)",CC,""),
 "Hot 6 Pro":(20800,"PhoneXperts NG (Lekki, Lagos)",PX,"GadgetWorld lists ₦14,500 (older listing)"),
 "Hot 7":(10800,"Carlcare NG official price list (incl. repair, 2020 - reconfirm)",CC,""),
 "Hot 7 Pro":(20400,"PhoneXperts NG (Lekki, Lagos)",PX,""),
 "Hot 8":(17200,"PhoneXperts NG (Lekki, Lagos)",PX,"GadgetWorld lists ₦14,500 (older listing); Carlcare ₦9,750 (2020)"),
 "Hot 9":(16500,"PhoneXperts NG (Lekki, Lagos)",PX,"Covers Hot 9 / Hot 9 Pro X655 family"),
 "Hot 9 Play":(15500,"GadgetWorld NG (confirm current price)",GW,"PhoneXperts with-frame assembly ₦20,400"),
 "Hot 9 Pro":(16500,"PhoneXperts NG (Lekki, Lagos)",PX,"Covers Hot 9 / Hot 9 Pro X655 family"),
 "Hot 10":(19600,"PhoneXperts NG (Lekki, Lagos)",PX,"Ong.ng lists ₦15,000; PhoneXperts also shows ₦16,400 sale price"),
 "Hot 10i":(14500,"GadgetWorld NG (confirm current price)",GW,"PhoneXperts lists ₦7,000 sale price (confirm); Jumia ₦18,960 seen"),
 "Hot 10s":(16000,"GadgetWorld NG (confirm current price)",GW,""),
 "Hot 10 Lite":(17600,"PhoneXperts NG (Smart 5 / Hot 10 Lite shared listing)",PX,"Shared listing with Smart 5 (X657 family)"),
 "Hot 10 Play":(15000,"Ong.ng Lagos listing, checked Dec 2026",ONG,"GadgetWorld lists ₦16,000"),
 "Hot 11":(18000,"Ong.ng Lagos listing, checked Dec 2026",ONG,"GadgetWorld X662 listing ₦15,500"),
 "Hot 11 Play":(16000,"GadgetWorld NG (confirm current price)",GW,"Shares X688B code/tray with Hot 10 Play"),
 "Hot 11s":(17500,"GadgetWorld NG (confirm current price)",GW,""),
 "Hot 11 2022":(19000,"PhoneXperts NG (Lekki, Lagos)",PX,""),
 "Hot 12":(18500,"GadgetWorld NG (confirm current price)",GW,"Listing jointly titles Hot 12 / Hot 12 Play"),
 "Hot 12 Play":(18500,"GadgetWorld NG (confirm current price)",GW,"Listing jointly titles Hot 12 / Hot 12 Play - confirm exact code"),
 "Hot 12i":(18000,"Ong.ng Lagos listing, checked Dec 2026",ONG,""),
 "Hot 20":(21900,"PhoneXperts NG (Lekki, Lagos)",PX,"Listed jointly for Hot 20 / Hot 20 Play (X6825)"),
 "Hot 20 Play":(21900,"PhoneXperts NG (Lekki, Lagos)",PX,"Listed jointly for Hot 20 / Hot 20 Play (X6825)"),
 "Hot 30":(20000,"Ong.ng Lagos listing, checked Dec 2026",ONG,""),
 "Hot 30i":(15000,"Ong.ng Lagos listing, checked Dec 2026",ONG,"PhoneXperts lists ₦19,700"),
 "Hot 30 5G":(29500,"PhoneXperts NG, OEM assembly (X6832)",PX,""),
 "Hot 40i":(41720,"Jumia Nigeria listing (shipped from abroad - usually higher)",JUM,""),
 "Hot 50":(20000,"Jiji.ng Lagos listing, checked Dec 2026",JIJI,""),
 "Hot 50 5G":(20500,"PhoneXperts NG, OEM assembly (Hot 50 5G listing)",PX,""),
 "Hot S3":(15000,"GadgetWorld NG (confirm current price)",GW,"X573/X573B listing"),
 "S2":(11800,"Carlcare NG official price list (incl. repair, 2020 - reconfirm)",CC,""),
 "S4":(20900,"PhoneXperts NG (Lekki, Lagos)",PX,""),
 "S5":(15900,"Carlcare NG (incl. repair, 2020 - reconfirm)",CC2,""),
 "S5 Pro":(23100,"PhoneXperts NG (Lekki, Lagos)",PX,""),
 "Smart 2":(15500,"GadgetWorld NG (confirm current price)",GW,"Carlcare 2020 price ₦7,100 incl. repair"),
 "Smart 2 Pro":(19900,"PhoneXperts NG (Lekki, Lagos)",PX,""),
 "Smart 4":(14500,"GadgetWorld NG (confirm current price)",GW,"Shared listing with Smart 4c; with-frame assembly ₦23,700 (PhoneXperts)"),
 "Smart 4c":(14500,"GadgetWorld NG (confirm current price)",GW,"Shared listing with Smart 4 (X653/X653C)"),
 "Smart 5":(17600,"PhoneXperts NG (Smart 5 / Hot 10 Lite shared listing)",PX,"Shared listing with Hot 10 Lite (X657 family); Carlcare lists ₦16,200 (2020)"),
 "Smart 6":(15500,"GadgetWorld NG (confirm current price)",GW,""),
 "Smart 6 Plus":(21700,"PhoneXperts NG (Smart 6 Plus India listing)",PX,""),
 "Smart 7 HD":(18200,"PhoneXperts NG (Lekki, Lagos)",PX,""),
 "Smart 8":(9500,"Ong.ng Lagos listing, checked Dec 2026",ONG,""),
 "Smart 8 HD":(9500,"Ong.ng Lagos listing (Smart 8)",ONG,"Shares X6525 base code with Smart 8 in firmware lists - confirm variant"),
 "Smart 8 Plus":(21800,"PhoneXperts NG (Lekki, Lagos)",PX,""),
 "Smart 9":(15000,"Ong.ng / Jiji Lagos listings, checked Dec 2026",ONG,"PhoneXperts lists ₦20,500"),
 "Smart 9 HD":(20500,"PhoneXperts NG, OEM assembly",PX,""),
 "Hot 40":(None,"PhoneXperts NG lists Hot 40 X6836 OEM assembly - confirm price",PX,""),
}

rows = []
for series, model, code, status in M:
    price, basis, url, note = P.get(model, (None, "Nigeria price not found in listings checked (Dec 2026) - check supplier", "", ""))
    if not code:
        note = (note + " Screen code unverified.").strip()
    rows.append(dict(series=series, model=model, code=code, codeStatus=status,
        product=f"Infinix {model} Screen Display" + (f" ({code})" if code else ""),
        price=price, basis=basis, url=url, note=note))
rows.sort(key=lambda r: r["model"].casefold())
for i, r in enumerate(rows, 1):
    r["sku"] = f"AUR-SCR-{i:04d}"

fields = ["series","phoneModel","screenModelCode","codeStatus","proposedSku","product","category","brand","nigeriaPriceNGN","priceBasis","sourceUrl","notes"]
with open("data/brand-corrected-import/infinix-screens-nigeria-prices.csv", "w", newline="") as f:
    w = csv.writer(f); w.writerow(fields)
    for r in rows:
        w.writerow([r["series"], r["model"], r["code"], r["codeStatus"], r["sku"], r["product"], "Screens & Displays", "Infinix", r["price"] or "", r["basis"], r["url"], r["note"]])

priced = [r for r in rows if r["price"]]
print("rows:", len(rows), "priced:", len(priced), "unverified code:", sum(1 for r in rows if not r["code"]))
print("price min/max:", min(r["price"] for r in priced), max(r["price"] for r in priced))

path = "data/brand-corrected-import/Brand-Corrected-Price-List.xlsx"
wb = openpyxl.load_workbook(path)
if "Screens_Infinix" in wb.sheetnames:
    del wb["Screens_Infinix"]
ws = wb.create_sheet("Screens_Infinix", 4)
headers = ["Series","Phone Model","Screen model code","Code status","Proposed SKU","Product","Category","Brand","Nigeria price (NGN)","Price basis / source","Source URL","Notes"]
hdr_src = wb["All_763_importable"][1]
for j, h in enumerate(headers, 1):
    c = ws.cell(row=1, column=j, value=h); s = hdr_src[j-1]
    c.font = copy(s.font); c.fill = copy(s.fill); c.alignment = copy(s.alignment); c.border = copy(s.border)
widths = [10,18,16,30,15,42,18,10,17,46,44,52]
for j, w_ in enumerate(widths, 1):
    ws.column_dimensions[get_column_letter(j)].width = w_
for i, r in enumerate(rows, 2):
    vals = [r["series"], r["model"], r["code"] or "(unverified)", r["codeStatus"], r["sku"], r["product"], "Screens & Displays", "Infinix", r["price"], r["basis"], r["url"], r["note"]]
    for j, v in enumerate(vals, 1):
        cell = ws.cell(row=i, column=j, value=v)
        if j == 9 and v:
            cell.number_format = '#,##0'
ws.freeze_panes = "A2"; ws.auto_filter.ref = f"A1:L{ws.max_row}"

# Summary sheet: append/insert screens line (defensive column mapping)
sm = wb["Summary"]
hdr = [(c.value if isinstance(c.value, str) else "") for c in sm[1]]
print("Summary headers:", hdr, "max_row", sm.max_row)
def find_col(keys):
    for i, h in enumerate(hdr):
        if any(k in h.lower() for k in keys):
            return i + 1
    return None
vals_row = {}
cc = find_col(["categor"]); bc = find_col(["brand"])
nc = find_col(["count","products","rows","items","qty","quantity"])
mn = find_col(["min","lowest"]); mx = find_col(["max","highest"])
if cc: vals_row[cc] = "Screens & Displays"
if bc: vals_row[bc] = "Infinix"
if nc: vals_row[nc] = len(rows)
if mn: vals_row[mn] = min(r["price"] for r in priced)
if mx: vals_row[mx] = max(r["price"] for r in priced)
if vals_row:
    insert_at = sm.max_row + 1
    for r_i in range(1, sm.max_row + 1):
        hit = False
        for c_i in range(1, sm.max_column + 1):
            v = sm.cell(r_i, c_i).value
            if isinstance(v, str) and "total" in v.lower():
                insert_at = r_i; hit = True; break
        if hit:
            break
    if insert_at <= sm.max_row:
        sm.insert_rows(insert_at)
    for c_i, v in vals_row.items():
        sm.cell(row=insert_at, column=c_i, value=v)
    print("Summary screens row at", insert_at, vals_row)
else:
    print("WARN: summary columns not recognised - skipped")

# README sheet: append section at end
rm = wb["README"]
base = rm.max_row + 1
lines = [("",""),("SCREENS & DISPLAYS — INFINIX (NEW)","b"),
 ("Screens_Infinix — 171 Infinix screen-display rows (one per marketing model), each with its own screen model code (X626, X650, …) beside the phone model. Sorted by Phone Model. Nigeria prices checked on the web in Dec 2026 (Ong.ng/Jiji Lagos listings, PhoneXperts & GadgetWorld NG, Carlcare NG official lists) — the Price basis column says which source each price came from. Blank price = no Nigerian listing found yet (check supplier) — never invented. Proposed AUR-SCR SKUs are not yet created in the store.",""),
 ("Carlcare prices include the original part + repair and are from 2020 lists (labelled in the sheet — reconfirm). Shop/marketplace prices are part-only asking prices; confirm current price before ordering. 9 models still have no verified X-code (marked “unverified”).","")]
for k, (t, fmt) in enumerate(lines):
    c = rm.cell(row=base + k, column=1, value=t)
    src = rm.cell(row=1, column=1)
    c.font = copy(src.font); c.alignment = copy(src.alignment)
    if fmt == "b":
        f = copy(c.font); f.bold = True; c.font = f
wb.save(path)
print("workbook saved with Screens_Infinix sheet")

wb2 = openpyxl.load_workbook(path)
ws2 = wb2["Screens_Infinix"]
print("sheets:", wb2.sheetnames)
print("headers:", [c.value for c in ws2[1]])
print("row2:", [ws2.cell(2, c).value for c in (2,3,5,9)])
print("max_row:", ws2.max_row)
print("Summary last rows:")
sm2 = wb2["Summary"]
for r_i in range(max(1, sm2.max_row - 3), sm2.max_row + 1):
    print(" ", [sm2.cell(r_i, c).value for c in range(1, sm2.max_column + 1)])
