#!/usr/bin/env python3
"""Backglass Batch 24 (Dec 2026) — images for the 304 iPhone backglass rows.

Sources (owner: images first, category-by-category; Batteries done Batch 23):
- PhoneXperts title-search harvest via wp/v2/product?search= (Glass Battery
  Back Cover iPhone / Big Camera Hole / Back Glass), featured_media resolved
  via wp/v2/media?include=. Big-hole/no-disassembly listings -> Half rows;
  holder/magsafe/flash/lens assembly listings -> Complete rows; plain glass
  listings -> Half preferred. Colour-named listings filed on the matching
  workbook colour (aliases: seller Black->Midnight/Space Black, Silver/White
  ->Starlight/Silver, Purple->Deep Purple). Shared listing 607489
  ("17 Pro Max / 17 Pro") filed under both models.
- Web search fallback for models PhoneXperts doesn't list: iPhone 16
  (RepairPartsUSA), 16 Plus (AppleProductsFix), Air + 17e + 18 Pro Max
  (eBay listings), 18 Pro (iFixit guide photo).
Output: backglass-images.csv (one row per workbook SKU) + workbook writes:
All_763_importable col O, Backglass split col O (new), Backglass_iPhone
col L (new). Run from repo root.
"""
import base64, csv
from copy import copy
import openpyxl

XL = "data/brand-corrected-import/Brand-Corrected-Price-List.xlsx"
BASE = "data/brand-corrected-import"
PX = "https://phonexperts.ng/wp-content/uploads"
REST = "https://phonexperts.ng/wp-json/wp/v2/product"

MEDIA = {  # featured_media id -> source_url (resolved via media?include=, Batch 24 harvest)
 609588:f"{PX}/2026/09/IP4P0041PL.jpg", 609569:f"{PX}/2026/09/IP4P0040PL.jpg",
 626172:f"{PX}/2026/12/IP7P1708LL.jpg", 626122:f"{PX}/2026/12/IP7P1636PL.jpg",
 607484:f"{PX}/2026/09/IP7P1635E.jpg", 607322:f"{PX}/2026/09/IP4P0112YL.jpg",
 607306:f"{PX}/2026/09/IP4P0111YL.jpg", 627543:f"{PX}/2026/12/IPXG9615BL.jpg",
 458502:f"{PX}/2025/10/IP4P0042RL.jpg", 457703:f"{PX}/2025/10/IP4P0019YL-1.jpg",
 625779:f"{PX}/2026/12/IP6P0176WL.jpg", 625291:f"{PX}/2026/12/IP6P0004JL.jpg",
 625304:f"{PX}/2026/12/SPS8494WL.jpg", 625281:f"{PX}/2026/12/SPS8493WL.jpg",
 625271:f"{PX}/2026/12/IP6P0003WL.jpg", 625952:f"{PX}/2026/12/IP5P0114BL.jpg",
 483290:f"{PX}/2026/05/IP5P0112BL.jpg", 625940:f"{PX}/2026/12/IP5P0109LL.jpg",
 495301:f"{PX}/2026/05/IP5P0086LL.jpg", 465718:f"{PX}/2026/05/IP5P0085YL.jpg",
 485395:f"{PX}/2026/05/IP5P0018LL.jpg", 463932:f"{PX}/2026/05/IP5P0017LL.jpg",
 283972:f"{PX}/2025/10/IP8F4566SL.jpg", 282101:f"{PX}/2025/10/IP1P0020T.jpg",
 282087:f"{PX}/2025/10/IP1P0014T.jpg", 625762:f"{PX}/2026/12/IP130080FL.jpg",
 625751:f"{PX}/2026/12/IP130077JL.jpg", 560742:f"{PX}/2026/09/IP130037JL.jpg",
 625740:f"{PX}/2026/12/IP130035FL.jpg", 480461:f"{PX}/2026/05/IP130019FL.jpg",
 511509:f"{PX}/2026/05/IP110021GL.jpg", 280822:f"{PX}/2025/10/IP110020GL.jpg",
 276394:f"{PX}/2025/10/IP110022GL.jpg", 464063:f"{PX}/2026/05/IP8F6350WL.jpg",
 625197:f"{PX}/2026/12/IPXR1236RL.jpg", 270031:f"{PX}/2025/10/IPXG0334WL.jpg",
 172828:f"{PX}/2023/05/IP4P0112YL-1.jpg", 172800:f"{PX}/2023/05/IP4P0112RL.jpg",
 172793:f"{PX}/2023/05/IP4P0112PL.jpg", 172785:f"{PX}/2023/05/IP4P0112LL.jpg",
 172773:f"{PX}/2023/05/IP4P0112BL.jpg", 172766:f"{PX}/2023/05/IP4P0112WL.jpg",
 172759:f"{PX}/2023/05/IP4P0111WL.jpg", 172752:f"{PX}/2023/05/IP4P0111BL.jpg",
 172745:f"{PX}/2023/05/IP4P0111PL.jpg", 172738:f"{PX}/2023/05/IP4P0111YL.jpg",
 625353:f"{PX}/2026/12/IP2P0017LL.jpg", 480836:f"{PX}/2026/05/IP2M0010GL.jpg",
 480260:f"{PX}/2026/05/IP120040JL.jpg", 625446:f"{PX}/2026/12/IP120020PL.jpg",
 100709:f"{PX}/2023/03/IP4P0040BL.jpg", 98712:f"{PX}/2023/03/IP4P0041BL.jpg",
 44746:f"{PX}/2023/03/IP4P0042BL.jpg", 44740:f"{PX}/2023/03/IP4P0042SL.jpg",
 44734:f"{PX}/2023/03/IP4P0042PL.jpg", 44728:f"{PX}/2023/03/IP4P0042LL.jpg",
 44721:f"{PX}/2023/03/IP4P0042RL.jpg", 39299:f"{PX}/2023/03/IP4P0019SL-2.jpg",
 39274:f"{PX}/2023/03/IP4P0019BL.jpg", 39143:f"{PX}/2023/03/IP4P0019LL.jpg",
 39130:f"{PX}/2023/03/IP4P0019PL.jpg", 36323:f"{PX}/2023/03/IP4P0040PL.jpg",
 36311:f"{PX}/2023/03/IP4P0040JL.jpg", 36304:f"{PX}/2023/03/IP4P0040WL.jpg",
 36072:f"{PX}/2023/03/IP4P0041PL.jpg", 36065:f"{PX}/2023/03/IP4P0041JL.jpg",
 36058:f"{PX}/2023/03/IP4P0041SL.jpg", 164196:f"{PX}/2023/03/IP4P0019YL.jpg",
}
PROD = {609588:609597,609569:609582,626172:607531,626122:607506,607484:607489,
 607322:607333,607306:607312,627543:552964,458502:458508,457703:457715,
 625779:296222,625291:295700,625304:295686,625281:295672,625271:295658,
 625952:295518,483290:295502,625940:295484,495301:295220,465718:295202,
 485395:288054,463932:288034,283972:283978,282101:282107,282087:282093,
 625762:281786,625751:281738,560742:281584,625740:281562,480461:281484,
 511509:280844,280822:280830,276394:276398,464063:273194,625197:270059,
 270031:270037,172828:172834,172800:172806,172793:172799,172785:172791,
 172773:172779,172766:172772,172759:172765,172752:172758,172745:172751,
 172738:172744,625353:282418,480836:282280,480260:281185,625446:281109,
 100709:100715,98712:98718,44746:44751,44740:44745,44734:44739,44728:44733,
 44721:44727,39299:39307,39274:39291,39143:39154,39130:39141,36323:36329,
 36311:36317,36304:36310,36072:36078,36065:36071,36058:36064,164196:164200}

def dec(thumb):
    b64 = thumb.split("/g:ce/")[1].replace("/", ""); b64 += "=" * (-len(b64) % 4)
    return base64.b64decode(b64).decode()

WEB = {  # model -> (image_url, source_url, note)  [web-search fallback, code/model in listing title]
 "iPhone 16": ("https://repairpartsusa.com/cdn/shop/files/iphone-16-back-cover-magsafe-White_800x.jpg?v=1758457171",
   "https://repairpartsusa.com/products/iphone-16-back-glass-battery-cover-with-frame-magsafe-magnet-camera-lens-camera-bezel-metal-plate-white",
   "Web search (RepairPartsUSA complete back cover w/ frame, White pictured)"),
 "iPhone 16 Plus": (dec("https://imgs.search.brave.com/oCmgMjcjeyD1ZxxpvmUhqP-cbZJLbM9sVShSqt7FKto/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9jZG4uZnJlZXdlYnN0b3JlLmNvbS9yZXNpemUvODcxMjUwL2lwaG9uZTE2cGx1c2JhdHRlcnliYWNrY292ZXJ3aXRoY2FtZXJhbGVuc2NvdmVyNF8xNzMzMTE5OTYyMDcwLmpwZy80MDAvNDAwLzYwLz9iZz1mZmZmZmY"),
   "https://www.appleproductsfix.com/product/original-glass-back-battery-cover-for-iphone-16plusv2v2",
   "Web search (AppleProductsFix original glass back cover)"),
 "iPhone Air": (dec("https://imgs.search.brave.com/DMR7HDKLOlDeE7a4EWQrb1vX1DoH1mW5Ec8G0PXahQM/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9pLmViYXlpbWcuY29tL2ltYWdlcy9nLy1wWUFBZVN3Z2JscWJ0aXQvcy1sMTYwMC5qcGc"),
   "https://www.ebay.com/itm/389996523599", "Web search (eBay iPhone Air back glass listing photo)"),
 "iPhone 17e": (dec("https://imgs.search.brave.com/by3a94Xai_m77Ln6x5mK6Dkty46sAtUf7k9xHQBN4ek/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9pLmViYXlpbWcuY29tL2ltYWdlcy9nL3ZWc0FBZVN3ZFVKcWV1aGQvcy1sMTYwMC5wbmc"),
   "https://ebay.com/itm/366598623988", "Web search (eBay iPhone 17e rear glass listing photo)"),
 "iPhone 18 Pro": (dec("https://imgs.search.brave.com/RK_Zfs8SsqPHtyIotDg5AOlqMsmLJ8jZtkNH90l2kvs/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9ndWlkZS1pbWFnZXMtY2RuLmlmaXhpdC5jb20vaWdpLzJuRlRTSkE0Rmd3b3VoZ0gubWVkaXVt"),
   "https://www.ifixit.com/Guide/iPhone+18+Pro+Back+Glass+Replacement/240030",
   "Web search (iFixit 18 Pro back glass guide photo)"),
 "iPhone 18 Pro Max": (dec("https://imgs.search.brave.com/UOJA5zj5wSUZDGPxQP5VYOhJoMTyeO4kH2QgySi1v-g/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9pLmViYXlpbWcuY29tL2ltYWdlcy9nL2thY0FBZVN3THZ4cTBmbVUvcy1sMTYwMC5qcGc"),
   "https://www.ebay.com/itm/206630701388", "Web search (eBay 18 Pro Max glass back cover listing photo)"),
}

# (model, pref, workbook_colour_or_None, media_id, kind_note)
L = [
 ("iPhone 8","Half",None,464063,"big-hole no-disassembly"), ("iPhone 8","Complete",None,283972,"glass panel (mirror surface)"),
 ("iPhone X","Half",None,270031,"big-hole no-disassembly"), ("iPhone X","Complete",None,627543,"glass panel (Red pictured)"),
 ("iPhone XR","either",None,625197,"big-hole no-disassembly"),
 ("iPhone 11","either",None,511509,"glass panel"),
 ("iPhone 11 Pro","Half",None,280822,"glass panel"), ("iPhone 11 Pro","Complete",None,282087,"transparent glass panel"),
 ("iPhone 11 Pro Max","Half",None,276394,"glass panel"), ("iPhone 11 Pro Max","Complete",None,282101,"transparent frosted glass panel"),
 ("iPhone 12","either",None,625446,"big-hole no-disassembly"),
 ("iPhone 12 mini","either",None,480836,"big-hole no-disassembly"),
 ("iPhone 12 Pro","either",None,480260,"big-hole no-disassembly"),
 ("iPhone 12 Pro Max","either",None,625353,"big-hole no-disassembly"),
 ("iPhone 13","Half",None,625740,"big-hole no-disassembly"), ("iPhone 13","Complete",None,480461,"glass panel"),
 ("iPhone 13 mini","either",None,625762,"big-hole no-disassembly"),
 ("iPhone 13 Pro","either",None,625751,"big-hole no-disassembly"),
 ("iPhone 13 Pro Max","either",None,560742,"big-hole no-disassembly"),
 ("iPhone 14","Half",None,457703,"big-hole no-disassembly"), ("iPhone 14","Complete",None,607306,"with holder"),
 ("iPhone 14","Half","Yellow",164196,"big-hole, Yellow"), ("iPhone 14","Half","Starlight",39299,"big-hole, Silver listing (=Starlight)"),
 ("iPhone 14","Half","Midnight",39274,"big-hole, Black listing (=Midnight)"), ("iPhone 14","Half","Blue",39143,"big-hole, Blue"),
 ("iPhone 14","Half","Purple",39130,"big-hole, Purple"),
 ("iPhone 14","Complete","Starlight",172759,"with holder, White listing (=Starlight)"),
 ("iPhone 14","Complete","Midnight",172752,"with holder, Black listing (=Midnight)"),
 ("iPhone 14","Complete","Purple",172745,"with holder, Purple"), ("iPhone 14","Complete","Yellow",172738,"with holder, Yellow"),
 ("iPhone 14 Plus","Half",None,458502,"big-hole no-disassembly"), ("iPhone 14 Plus","Complete",None,607322,"with holder"),
 ("iPhone 14 Plus","Half","Midnight",44746,"big-hole, Black listing (=Midnight)"),
 ("iPhone 14 Plus","Half","Starlight",44740,"big-hole, Silver listing (=Starlight)"),
 ("iPhone 14 Plus","Half","Purple",44734,"big-hole, Purple"), ("iPhone 14 Plus","Half","Blue",44728,"big-hole, Blue"),
 ("iPhone 14 Plus","Half","Red",44721,"big-hole, Red"),
 ("iPhone 14 Plus","Complete","Yellow",172828,"with holder, Yellow"), ("iPhone 14 Plus","Complete","Red",172800,"with holder, Red"),
 ("iPhone 14 Plus","Complete","Purple",172793,"with holder, Purple"), ("iPhone 14 Plus","Complete","Blue",172785,"with holder, Blue"),
 ("iPhone 14 Plus","Complete","Midnight",172773,"with holder, Black listing (=Midnight)"),
 ("iPhone 14 Plus","Complete","Starlight",172766,"with holder, White listing (=Starlight)"),
 ("iPhone 14 Pro","Half",None,609588,"big-hole no-disassembly"),
 ("iPhone 14 Pro","Half","Space Black",98712,"big-hole, Black listing (=Space Black)"),
 ("iPhone 14 Pro","Half","Deep Purple",36072,"big-hole, Purple listing (=Deep Purple)"),
 ("iPhone 14 Pro","Half","Gold",36065,"big-hole, Gold"), ("iPhone 14 Pro","Half","Silver",36058,"big-hole, Silver"),
 ("iPhone 14 Pro Max","Half",None,609569,"big-hole no-disassembly"),
 ("iPhone 14 Pro Max","Half","Space Black",100709,"big-hole, Black listing (=Space Black)"),
 ("iPhone 14 Pro Max","Half","Deep Purple",36323,"big-hole, Purple listing (=Deep Purple)"),
 ("iPhone 14 Pro Max","Half","Gold",36311,"big-hole, Gold"), ("iPhone 14 Pro Max","Half","Silver",36304,"big-hole, White listing (=Silver)"),
 ("iPhone 15","either",None,625952,"with flash bracket + wireless charging module"),
 ("iPhone 15 Plus","either",None,625940,"with flash bracket + wireless charging module"),
 ("iPhone 15 Pro","Half",None,463932,"glass panel"), ("iPhone 15 Pro","Complete",None,483290,"with flash bracket + wireless charging module"),
 ("iPhone 15 Pro Max","either",None,485395,"glass panel"),
 ("iPhone 16 Pro","Half",None,625281,"original glass + camera lens cover"), ("iPhone 16 Pro","Complete",None,625304,"original glass + lens cover + MagSafe magnet"),
 ("iPhone 16 Pro Max","Half",None,625271,"original glass + camera lens cover"), ("iPhone 16 Pro Max","Complete",None,625291,"original glass + lens cover + MagSafe magnet"),
 ("iPhone 16e","either",None,625779,"glass panel"),
 ("iPhone 17","either",None,626122,"original glass + camera lens cover"),
 ("iPhone 17 Pro","Half",None,607484,"original glass + MagSafe (shared 17 Pro Max/17 Pro listing)"),
 ("iPhone 17 Pro","Complete",None,626172,"glass + MagSafe magnet"),
 ("iPhone 17 Pro Max","either",None,607484,"original glass + MagSafe (shared 17 Pro Max/17 Pro listing)"),
]
by = {}
for model, pref, colour, mid, kind in L:
    by.setdefault((model, colour, pref), (mid, kind))

def pick(model, colour, typ):
    if model in WEB:
        img, src, note = WEB[model]
        return img, src, note + " - shared across colours/types (only source found)"
    other = "Complete" if typ == "Half" else "Half"
    for tier, key in [(1, (model, colour, typ)), (2, (model, colour, other)),
                      (3, (model, colour, "either")), (4, (model, None, typ)),
                      (5, (model, None, other)), (6, (model, None, "either"))]:
        if key in by:
            mid, kind = by[key]
            if tier <= 3:
                note = f"PhoneXperts listing {PROD[mid]} ({kind})"
            elif tier == 4:
                note = f"PhoneXperts listing {PROD[mid]} ({kind}) - shared across colours"
            else:
                note = f"PhoneXperts listing {PROD[mid]} ({kind}) - shared across colours/types (only source found)"
            return MEDIA[mid], f"{REST}/{PROD[mid]}", note
    return None, None, "no listing found"

wb = openpyxl.load_workbook(XL)
bi = wb["Backglass_iPhone"]
hdr = [c.value for c in bi[1]]
mi, ci, ti, si = hdr.index("Phone Model") + 1, hdr.index("Color") + 1, hdr.index("Type") + 1, hdr.index("Proposed SKU") + 1
rows = []
for r in range(2, bi.max_row + 1):
    model, colour, typ, sku = bi.cell(r, mi).value, bi.cell(r, ci).value, bi.cell(r, ti).value, bi.cell(r, si).value
    img, src, note = pick(model, colour, typ)
    rows.append(dict(row=r, sku=sku, model=model, colour=colour, typ=typ, img=img, src=src, note=note))
print(f"workbook rows: {len(rows)}; with image: {sum(1 for x in rows if x['img'])}")

with open(f"{BASE}/backglass-images.csv", "w", newline="", encoding="utf-8") as f:
    w = csv.writer(f); w.writerow(["sku", "phone_model", "color", "type", "image_url", "source_url", "note"])
    for x in rows:
        if x["img"]:
            w.writerow([x["sku"], x["model"], x["colour"], x["typ"], x["img"], x["src"], x["note"]])
print(f"backglass-images.csv written: {sum(1 for x in rows if x['img'])} rows")

def copy_style(s, d):
    d.font = copy(s.font); d.fill = copy(s.fill); d.alignment = copy(s.alignment); d.border = copy(s.border)

# Backglass_iPhone: add col L Image URL
hdr_l = bi.cell(1, 12, value="Image URL"); copy_style(bi.cell(1, 11), hdr_l)
bi.column_dimensions["L"].width = 50.0
for x in rows:
    if x["img"]:
        bi.cell(x["row"], 12).value = x["img"]

# Backglass split: add col O Image URL (mirror All)
bws = wb["Backglass"]; allws = wb["All_763_importable"]
hdr_o = bws.cell(1, 15, value="Image URL"); copy_style(allws.cell(1, 15), hdr_o)
bws.column_dimensions["O"].width = 50.0
img_by_sku = {x["sku"]: x["img"] for x in rows if x["img"]}
n = 0
for r in range(2, bws.max_row + 1):
    sku = bws.cell(r, 2).value
    if sku in img_by_sku:
        bws.cell(r, 15).value = img_by_sku[sku]; n += 1
bws.auto_filter.ref = f"A1:O{bws.max_row}"
print(f"Backglass split col O filled: {n}")

# All col O by SKU (backglass rows only)
na = 0
for r in range(2, allws.max_row + 1):
    sku = allws.cell(r, 2).value
    if sku in img_by_sku:
        allws.cell(r, 15).value = img_by_sku[sku]; na += 1
print(f"All col O backglass filled: {na} (expected {len(img_by_sku)})")

wb.save(XL)
print("saved")
