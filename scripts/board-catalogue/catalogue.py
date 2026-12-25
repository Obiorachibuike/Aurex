#!/usr/bin/env python3
"""AVALON board catalogue pipeline: resumable ledger, layout, review and reports.

  init                      build/refresh the ledger from the CSV (never loses progress)
  status                    progress counters
  next [N]                  next N products that still need work
  record FILE.json          store research decisions (see README)
  qc OUT.jpg REF...         reference vs generated render, side by side, before acceptance
  accept REF...             compose the AVALON layout from renders/<REF>.webp
  fail REF "reason"         mark a generation as failed
  relayout                  re-compose every accepted render (after a logo/layout change)
  approve|reject|regenerate REF [note]
  report                    write CSV reports
  serve [PORT]              administrator review page

Needs Python 3.10+ and Pillow + numpy.
"""
import csv, html, json, os, re, sys, urllib.parse
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "data/board-catalogue"
OUT = ROOT / "public/products/boards"
LEDGER = DATA / "ledger.json"
RENDERS = DATA / "renders"
DETAILS = DATA / "detail-boxes.json"
REFS = Path(os.environ.get("BOARD_REFS", "/tmp/w/refs"))  # third-party photos: never committed
CATEGORY = "Charging Boards"
SIZE = 2048
LOGO_W = 310  # ~15% of the canvas: clearly visible, still smaller than the product and clear of it
GOLD, BLACK = (212, 175, 55), (0, 0, 0)

now = lambda: datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
slug = lambda s: re.sub(r"[^A-Z0-9]+", "-", s.upper().replace("+", " PLUS ")).strip("-")


def load():
    return json.loads(LEDGER.read_text()) if LEDGER.exists() else []


def save(rows):
    tmp = LEDGER.with_suffix(".tmp")
    tmp.write_text(json.dumps(rows, indent=1, ensure_ascii=False) + "\n")
    tmp.replace(LEDGER)


def find(rows, ref):
    for r in rows:
        if r["ref"] == ref:
            return r
    sys.exit(f"Unknown reference {ref}")


MAKER = {"IP": "iPhone", "NK": "Nokia", "XM": "Xiaomi", "OP": "OPPO"}


def display_name(model, brand=""):
    """Customer-facing model: drops the trailing 'board' and expands the list's shorthand."""
    m = re.sub(r"\s*board$", "", model.strip(), flags=re.I)
    for pat, rep in ((r"^S-", "Samsung "), (r"^RMI\s*", "Redmi "), (r"^SPK\s*", "Spark "), (r"^OP ", "OPPO "),
                     (r"^HY ", "Honor "), (r"^NK ", "Nokia "), (r"PULS$", "PLUS")):
        m = re.sub(pat, rep, m, flags=re.I)
    if brand in MAKER and not re.match(r"(OPPO|Realme|Redmi|Samsung)", m, re.I):
        m = f"{MAKER[brand]} {m}"
    if brand == "HW" and re.match(r"(Y\d|P ?smart|P20|nova|GR\d)", m, re.I):
        m = f"Huawei {m}"
    return re.sub(r"^(iPhone \d+)(pro|mini|white)", r"\1 \2", m, flags=re.I).upper()


def init():
    old = {r["ref"]: r for r in load()}
    rows, seen, slugs = [], {}, set()
    with open(DATA / "Board_Price_List.csv", encoding="utf-8-sig") as fh:
        for i, src in enumerate(csv.DictReader(fh), 1):
            ref = f"BRD-{i:04d}"
            model = src["Model"].strip()
            key = (src["Brand"], slug(model), src["Network"])
            name = slug(model)
            if name in slugs and key not in seen:
                name = slug(f"{src['Brand']} {model}")
            slugs.add(name)
            row = {
                "ref": ref, "sku": f"AVL-BRD-{src['Brand']}-{slug(re.sub(r'board$', '', model, flags=re.I))}",
                "source": dict(src), "displayName": display_name(model, src["Brand"]), "category": CATEGORY,
                "file": f"{name}-AVALON.webp", "duplicateOf": seen.get(key),
                "identifiedAs": "", "sourceUrls": [], "verification": "NOT_RESEARCHED", "generation": "PENDING",
                "review": "NONE", "notes": "", "attempts": 0, "updatedAt": None,
            }
            seen.setdefault(key, ref)
            if ref in old:
                if old[ref]["source"] != row["source"]:
                    sys.exit(f"{ref}: CSV row changed under existing progress; refusing to mismatch images.")
                for k in ("identifiedAs", "sourceUrls", "verification", "generation", "review", "notes", "attempts", "updatedAt",
                          "boardMarking", "port", "portSource"):
                    row[k] = old[ref].get(k, "")
            rows.append(row)
    save(rows)
    print(f"{len(rows)} products, {sum(bool(r['duplicateOf']) for r in rows)} duplicates")


def counts(rows):
    return {
        "Total CSV products": len(rows),
        "Products researched": sum(r["verification"] != "NOT_RESEARCHED" for r in rows),
        "Reference photographs verified": sum(r["verification"] == "VERIFIED" for r in rows),
        "Images generated and saved": sum(r["generation"] == "GENERATED" for r in rows),
        "Approved by administrator": sum(r["review"] == "APPROVED" for r in rows),
        "Awaiting administrator review": sum(r["review"] == "AWAITING" for r in rows),
        "Uncertain model (manual review)": sum(r["verification"] == "UNCERTAIN" for r in rows),
        "No suitable reference (manual review)": sum(r["verification"] == "NO_REFERENCE" for r in rows),
        "Failed generations": sum(r["generation"] == "FAILED" for r in rows),
        "Pending research": sum(r["verification"] == "NOT_RESEARCHED" for r in rows),
    }


def record(path):
    rows = load()
    for ref, d in json.loads(Path(path).read_text()).items():
        r = find(rows, ref)
        r.update(verification=d["verification"], identifiedAs=d.get("identifiedAs", ""),
                 sourceUrls=d.get("sourceUrls", []), notes=d.get("notes", ""), updatedAt=now(),
                 boardMarking=d.get("boardMarking", ""), port=d.get("port", ""), portSource=d.get("portSource", ""))
        if d["verification"] == "VERIFIED" and not r["sourceUrls"]:
            sys.exit(f"{ref}: VERIFIED needs a source URL")
    save(rows)


def clean(img):
    """Whiten the near-white studio backdrop that touches the border, then trim to the part."""
    img = img.convert("RGB")
    small = img.copy()
    pad = Image.new("RGB", (img.width + 2, img.height + 2), "white")
    pad.paste(small, (1, 1))
    ImageDraw.floodfill(pad, (0, 0), (255, 0, 255), thresh=36)
    a = np.asarray(pad)[1:-1, 1:-1]
    bg = (a == (255, 0, 255)).all(2)
    px = np.asarray(img).copy()
    px[bg] = 255
    fg = np.asarray(Image.fromarray(((~bg) * 255).astype("uint8")).filter(ImageFilter.MedianFilter(5))) > 0
    ys, xs = np.where(fg)
    return Image.fromarray(px).crop((xs.min(), ys.min(), xs.max() + 1, ys.max() + 1))


def fit_font(draw, text, size, width):
    while size > 12:
        f = ImageFont.truetype(str(DATA / "assets/DejaVuSans-Bold.ttf"), size)
        if draw.textlength(text, font=f) <= width:
            return f
        size -= 1
    return f


def labels(r):
    """Heading and spec bar per docs/AVALON_MASTER_IMAGE_PROMPT.md section 2: verified facts only."""
    m = re.fullmatch(r"(.+?) \(([^)]+)\)", r["identifiedAs"])
    name, model = m.groups() if m else (r["identifiedAs"] or r["displayName"], "")
    mark = r.get("boardMarking") or ""
    if mark.upper() in f"{name} {model}".upper():
        mark = ""  # e.g. "A135F" next to SM-A135F says nothing new
    return name.upper(), " • ".join(x for x in (model, mark, r.get("port"), "CHARGING BOARD") if x).upper()


def place(im, part, cx, cy, width, height):
    """Paste a part centred on (cx, cy) inside width x height, with a soft fading floor reflection."""
    k = min(width / part.width, height / part.height)
    part = part.resize((round(part.width * k), round(part.height * k)), Image.LANCZOS)
    x, y = cx - part.width // 2, cy - part.height // 2
    cut = Image.fromarray(((np.asarray(part).min(2) < 254) * 255).astype("uint8"))
    im.paste(part, (x, y), cut)
    depth = min(132, part.height)
    fade = np.linspace(.26, 0, depth)[:, None]
    ghost = part.transpose(Image.FLIP_TOP_BOTTOM).crop((0, 0, part.width, depth))
    alpha = np.asarray(cut.transpose(Image.FLIP_TOP_BOTTOM).crop((0, 0, part.width, depth))) * fade
    im.paste(ghost, (x, y + part.height + 8), Image.fromarray(alpha.astype("uint8")))


def detail_box(img):
    """Auto-locate the charging connector: the largest near-grey metallic blob on the board.

    Returns a generous square crop box around it (never used blindly: the `details` command writes
    a contact sheet so every box is checked by eye, and detail-boxes.json can be edited by hand).
    """
    k = max(1, img.width // 256)
    a = np.asarray(img.convert("RGB").resize((img.width // k, img.height // k))).astype(int)
    mx, mn = a.max(2), a.min(2)
    mask = (mx - mn < 30) & (mn > 60) & (mx < 238)
    h, w = mask.shape
    seen = np.zeros_like(mask)
    best, best_score = [], 0
    for i in range(h):
        for j in range(w):
            if mask[i, j] and not seen[i, j]:
                stack, blob = [(i, j)], []
                seen[i, j] = True
                while stack:
                    y, x = stack.pop()
                    blob.append((y, x))
                    for ny, nx in ((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)):
                        if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and not seen[ny, nx]:
                            seen[ny, nx] = True
                            stack.append((ny, nx))
                # the charging port sits near the board's bottom edge: weight low blobs up
                score = len(blob) * (0.15 + (sum(p[0] for p in blob) / len(blob) / h) ** 2)
                if score > best_score and len(blob) >= h * w * 0.0008:
                    best, best_score = blob, score
    if not best:
        return None
    ys, xs = [p[0] for p in best], [p[1] for p in best]
    cx, cy = (min(xs) + max(xs) + 1) * k / 2, (min(ys) + max(ys) + 1) * k / 2
    side = max((max(xs) - min(xs) + 1) * k * 1.9, (max(ys) - min(ys) + 1) * k * 1.9,
               img.width * .34, img.height * .62)
    side = min(side, img.width, img.height)
    x0 = min(max(0, cx - side / 2), img.width - side)
    y0 = min(max(0, cy - side / 2), img.height - side)
    return [round(x0), round(y0), round(x0 + side), round(y0 + side)]


def details():
    """Compute connector close-up boxes for every generated board without a rear view.

    Keeps boxes already in detail-boxes.json (hand corrections), saves the rest, and writes a
    contact sheet (details-check.jpg) so each proposed crop is verified before relayout."""
    boxes = json.loads(DETAILS.read_text()) if DETAILS.exists() else {}
    rows = [r for r in load() if r["generation"] == "GENERATED" and not (RENDERS / f"{r['ref']}-rear.webp").exists()]
    W, H = 420, 430
    sheet = Image.new("RGB", (W * 6, H * ((len(rows) + 5) // 6)), "white")
    d = ImageDraw.Draw(sheet)
    for i, r in enumerate(rows):
        img = clean(Image.open(RENDERS / f"{r['ref']}.webp"))
        if r["ref"] not in boxes:
            boxes[r["ref"]] = detail_box(img)
        b = boxes[r["ref"]]
        x, y = (i % 6) * W, (i // 6) * H
        d.text((x + 6, y + 4), f"{r['ref']} {b}", fill="red")
        if b:
            cut = img.crop(b)
            k = min((W - 16) / cut.width, (H - 30) / cut.height)
            sheet.paste(cut.resize((round(cut.width * k), round(cut.height * k)), Image.LANCZOS), (x + 8, y + 24))
    DETAILS.write_text(json.dumps(boxes, indent=1))
    sheet.save("details-check.jpg", quality=86)
    print(f"{len(rows)} boxes -> {DETAILS.name}, review details-check.jpg")


def compose(r):
    """Fixed 2048px layout, measured from the owner's reference image (Samsung Galaxy A02, 2048px).

    renders/<REF>.webp is the front. If a verified renders/<REF>-rear.webp exists, the front goes left
    and the rear right. Otherwise the complete board goes left and an enlarged close-up of its charging
    connector (a crop of the same verified photo, from detail-boxes.json) goes right, per the master
    prompt's rule for products without front and rear views. A rear view is never invented.
    """
    im = Image.new("RGB", (SIZE, SIZE), "white")
    d = ImageDraw.Draw(im)
    title, pill = labels(r)
    d.text((1024, 150), title, font=fit_font(d, title, 100, 1740), fill=BLACK, anchor="mm")
    d.rectangle((280, 249, 1768, 251), fill=GOLD)
    mask = Image.new("L", (1738 * 2, 86 * 2), 0)  # supersampled so the pill edge is smooth
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, 1738 * 2 - 1, 86 * 2 - 1), 43 * 2, fill=255)
    im.paste(BLACK, (155, 270), mask.resize((1738, 86), Image.LANCZOS))
    d.text((1024, 312), pill, font=fit_font(d, pill, 42, 1620), fill=GOLD, anchor="mm")
    front, rear = RENDERS / f"{r['ref']}.webp", RENDERS / f"{r['ref']}-rear.webp"
    f = clean(Image.open(front))
    boxes = json.loads(DETAILS.read_text()) if DETAILS.exists() else {}
    if rear.exists():
        place(im, f, 553, 1100, 930, 1300)
        place(im, clean(Image.open(rear)), 1495, 1100, 930, 1300)
    elif boxes.get(r["ref"]):
        place(im, f, 553, 1100, 930, 1300)
        place(im, f.crop(boxes[r["ref"]]), 1495, 1100, 930, 1300)
    else:
        place(im, f, 1024, 1100, 1860, 1300)
    logo = Image.open(DATA / "assets/avalon-logo-gold.png")
    logo = logo.resize((LOGO_W, round(LOGO_W * logo.height / logo.width)), Image.LANCZOS)
    im.paste(logo, (SIZE - 66 - logo.width, SIZE - 56 - logo.height), logo)
    OUT.mkdir(parents=True, exist_ok=True)
    im.save(OUT / r["file"], quality=85, method=6)


def accept(refs):
    rows = load()
    for ref in refs:
        r = find(rows, ref)
        if r["verification"] != "VERIFIED":
            sys.exit(f"{ref}: not VERIFIED, refusing to publish an image")
        if r["review"] == "APPROVED":
            sys.exit(f"{ref}: already approved; run 'regenerate {ref}' first")
        compose(r)
        r.update(generation="GENERATED", review="AWAITING", attempts=r["attempts"] + 1, updatedAt=now())
    save(rows)


def qc(out, refs):
    W, H = 760, 520
    sheet = Image.new("RGB", (W * 2, (H + 22) * len(refs)), "white")
    d = ImageDraw.Draw(sheet)
    for i, ref in enumerate(refs):
        y = i * (H + 22)
        d.text((6, y + 4), f"{ref}  left=reference  right=generated", fill="red")
        for j, p in enumerate((REFS / f"{ref}.jpg", RENDERS / f"{ref}.webp")):
            a = clean(Image.open(p))
            k = min((W - 20) / a.width, (H - 10) / a.height)
            sheet.paste(a.resize((round(a.width * k), round(a.height * k)), Image.LANCZOS), (j * W + 10, y + 22))
    sheet.save(out, quality=88)


def decide(ref, action, note=""):
    rows = load()
    r = find(rows, ref)
    if r["generation"] != "GENERATED":
        raise ValueError("No generated image to review")
    r["review"] = {"approve": "APPROVED", "reject": "REJECTED", "regenerate": "REGENERATE"}[action]
    if action == "regenerate":
        r["generation"] = "PENDING"
    if note:
        r["notes"] = (r["notes"] + " | " if r["notes"] else "") + f"Admin: {note}"
    r["updatedAt"] = now()
    save(rows)


def fail(ref, why):
    rows = load()
    r = find(rows, ref)
    r.update(generation="FAILED", notes=f"{r['notes']} | {why}".strip(" |"), updatedAt=now())
    save(rows)


def outcome(r):
    if r["duplicateOf"]:
        return "DUPLICATE"
    if r["generation"] == "GENERATED":
        return "GENERATED"
    if r["generation"] == "FAILED":
        return "FAILED"
    return {"UNCERTAIN": "MANUAL_REVIEW", "NO_REFERENCE": "MANUAL_REVIEW"}.get(r["verification"], "PENDING")


def report():
    rows = load()
    cols = ["Ref", "SKU", "Original product name", "Brand", "Network", "Note", "Price (NGN)", "Source Row", "Category",
            "Identified as", "Image heading", "Image specification bar", "Charging port source", "Generated image", "Outcome", "Verification status", "Generation status", "Admin review",
            "Image source URLs", "Notes"]

    def line(r):
        s = r["source"]
        return [r["ref"], r["sku"], s["Model"], s["Brand"], s["Network"], s["Note"], s["Price (NGN)"], s["Source Row"], r["category"],
                r["identifiedAs"], *(labels(r) if r["verification"] == "VERIFIED" else ("", "")), r.get("portSource", ""), f"/products/boards/{r['file']}" if r["generation"] == "GENERATED" else "", outcome(r),
                r["verification"], r["generation"], r["review"], " ; ".join(r["sourceUrls"]), r["notes"]]

    groups = {"product-image-mapping": rows}
    for name, keep in (("processed", "GENERATED"), ("manual-review", "MANUAL_REVIEW"), ("failed", "FAILED"), ("pending", "PENDING")):
        groups[name] = [r for r in rows if outcome(r) == keep]
    for name, rs in groups.items():
        with open(DATA / f"reports/{name}.csv", "w", newline="", encoding="utf-8-sig") as fh:
            w = csv.writer(fh)
            w.writerow(cols)
            w.writerows(map(line, rs))
    status()


def status():
    for k, v in counts(load()).items():
        print(f"{k:40}{v}")


PAGE = """<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>AVALON board images – review</title><style>
body{font:15px/1.45 system-ui;margin:0;background:#f5f5f4;color:#171717}header{background:#000;color:#fff;padding:18px 20px}
h1{font-size:20px;margin:0 0 10px;color:#d4af37}.c{display:flex;flex-wrap:wrap;gap:6px 22px;font-size:13px}.c b{color:#ffe680}
progress{width:100%%;height:8px;margin-top:12px;accent-color:#d4af37}nav{padding:12px 20px;display:flex;gap:8px;flex-wrap:wrap}
nav a{padding:6px 12px;border:1px solid #bbb;border-radius:6px;color:#171717;text-decoration:none;background:#fff}nav a.on{background:#000;color:#ffd700}
main{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:14px;padding:0 20px 30px}
article{background:#fff;border:1px solid #ddd;border-radius:8px;padding:12px}img{width:100%%;aspect-ratio:1;border:1px solid #eee}
h2{font-size:15px;margin:8px 0 2px}p{margin:4px 0;font-size:13px;overflow-wrap:anywhere}form{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
button{padding:7px 10px;border:1px solid #888;border-radius:6px;background:#fff;cursor:pointer}button[value=approve]{background:#d4af37;border-color:#9a7418}
input{flex:1 1 100%%;padding:6px;border:1px solid #bbb;border-radius:6px;box-sizing:border-box}</style>
<header><h1>AVALON board image review</h1><div class=c>%s</div><progress max=%d value=%d></progress></header><nav>%s</nav><main>%s</main>"""
VIEWS = ["AWAITING", "APPROVED", "REJECTED", "REGENERATE", "MANUAL_REVIEW", "FAILED", "PENDING"]


class Review(BaseHTTPRequestHandler):
    def send(self, code, body=b"", ctype="text/html; charset=utf-8", **h):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        for k, v in h.items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        if u.path.startswith("/img/"):
            f = OUT / Path(urllib.parse.unquote(u.path)).name
            return self.send(200, f.read_bytes(), "image/webp") if f.is_file() else self.send(404)
        rows, e = load(), html.escape
        view = urllib.parse.parse_qs(u.query).get("view", ["AWAITING"])[0]
        bucket = lambda r: r["review"] if r["review"] != "NONE" else outcome(r)
        cards = []
        for r in (r for r in rows if bucket(r) == view):
            pic = f"<img loading=lazy alt='{e(r['displayName'])}' src='/img/{urllib.parse.quote(r['file'])}'>" if r["generation"] == "GENERATED" else ""
            src = " · ".join(f"<a target=_blank rel=noreferrer href='{e(x)}'>source {i}</a>" for i, x in enumerate(r["sourceUrls"], 1))
            act = (f"<form method=post action='/decide?view={view}'><input type=hidden name=ref value={r['ref']}><input name=note aria-label=Note placeholder='Note (optional)'>"
                   + "".join(f"<button name=action value={a}>{a.title()}</button>" for a in ("approve", "reject", "regenerate")) + "</form>") if pic else ""
            cards.append(f"<article>{pic}<h2>{e(r['source']['Model'])}</h2><p>{r['ref']} · {e(r['sku'])}</p>"
                         f"<p>{e(r['identifiedAs'])}</p><p>{e(r['notes'])}</p><p>{src}</p>{act}</article>")
        c = counts(rows)
        nav = "".join(f"<a class='{'on' if v == view else ''}' href='?view={v}'>{v.replace('_', ' ').title()} ({sum(bucket(r) == v for r in rows)})</a>" for v in VIEWS)
        self.send(200, (PAGE % ("".join(f"<span>{k}: <b>{v}</b></span>" for k, v in c.items()), len(rows), c["Products researched"],
                                nav, "".join(cards) or "<p>Nothing here.</p>")).encode())

    def do_POST(self):
        q = urllib.parse.parse_qs(self.rfile.read(int(self.headers.get("Content-Length", 0))).decode())
        try:
            decide(q["ref"][0], q["action"][0], q.get("note", [""])[0].strip())
        except (KeyError, ValueError) as err:
            return self.send(400, html.escape(str(err)).encode())
        view = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query).get("view", ["AWAITING"])[0]
        self.send(303, Location=f"/?view={view if view in VIEWS else 'AWAITING'}")


def main(a):
    cmd, args = (a[0], a[1:]) if a else ("", [])
    if cmd == "init": init()
    elif cmd == "status": status()
    elif cmd == "next":
        # verified products (including failed attempts) first: they only need generating
        todo = [r for r in load() if outcome(r) in ("PENDING", "FAILED")]
        todo.sort(key=lambda r: r["verification"] != "VERIFIED")
        for r in todo[: int(args[0]) if args else 10]:
            print(r["ref"], r["source"]["Brand"], r["source"]["Model"], r["verification"])
    elif cmd == "record": record(args[0])
    elif cmd == "qc": qc(args[0], args[1:])
    elif cmd == "accept": accept(args)
    elif cmd == "fail": fail(args[0], args[1])
    elif cmd == "details": details()
    elif cmd == "relayout":
        for r in load():
            if r["generation"] == "GENERATED": compose(r)
    elif cmd in ("approve", "reject", "regenerate"): decide(args[0], cmd, " ".join(args[1:]))
    elif cmd == "report": report()
    elif cmd == "serve": ThreadingHTTPServer(("0.0.0.0", int(args[0]) if args else 8090), Review).serve_forever()
    else: sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])
