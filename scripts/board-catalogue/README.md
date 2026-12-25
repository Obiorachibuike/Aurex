# AVALON board images

Resumable pipeline that turns `data/board-catalogue/Board_Price_List.csv` into one image per product.
`ledger.json` holds the state of every row, so work can stop and restart at any point.

```
pip install pillow numpy
python3 scripts/board-catalogue/catalogue.py status      # counters
python3 scripts/board-catalogue/catalogue.py next 10     # verified products first, then unresearched
python3 scripts/board-catalogue/catalogue.py record decisions.json
python3 scripts/board-catalogue/catalogue.py qc sheet.jpg BRD-0081
python3 scripts/board-catalogue/catalogue.py accept BRD-0081
python3 scripts/board-catalogue/catalogue.py report
python3 scripts/board-catalogue/catalogue.py serve 8090  # review page; no login, do not expose publicly
```

1. Find a photo of the exact model. Record it as below. Use `NO_REFERENCE` when there is no usable photo
   (none found, or it carries a supplier watermark) and `UNCERTAIN` when the model or board version is unclear.
2. Save the photo as `$BOARD_REFS/<REF>.jpg`. Never commit supplier photos.
3. Generate the part from that photo and save it as `data/board-catalogue/renders/<REF>.webp`.
4. Run `qc` and compare every component. Reject any render with a changed connector, marking or outline.
5. `accept` adds the AVALON layout and logo and writes `public/products/boards/<PRODUCT>-AVALON.webp`.
   It refuses unverified products and never overwrites an approved image.

```json
{"BRD-0081": {"verification": "VERIFIED", "identifiedAs": "Tecno Spark 8C (KG5K)",
              "sourceUrls": ["https://..."], "notes": ""}}
```

The logo is cut from the official artwork with `extract_logo.py ARTWORK data/board-catalogue/assets/avalon-logo-gold.png`.
Run `relayout` after replacing it.

## Heading and specification bar

The layout follows `docs/AVALON_MASTER_IMAGE_PROMPT.md`, with sizes measured from the owner's reference image, `docs/avalon-layout-reference.webp`. The heading comes from `identifiedAs`, written as `Brand Device (MODEL)`.
The bar shows the model, then `boardMarking` (as printed on the board), `port` and "CHARGING BOARD". Markings and ports appear only when verified.
Pass those fields, and `portSource`, to `record`; leave them out when unconfirmed.

## Front and rear views

`renders/<REF>.webp` is the front. When a verified `renders/<REF>-rear.webp` exists, the front goes left and the rear right. Otherwise the complete board goes left and an enlarged close-up of its charging connector goes right — a crop of the same verified photo (master prompt: products without front and rear views show the most useful angles or component details side by side). Nothing is invented.

Close-up crop boxes live in `data/board-catalogue/detail-boxes.json`. Run `details` to auto-detect a box for every generated board without a rear view; it writes `details-check.jpg` so every proposed crop is checked by eye. Hand-corrected boxes in the JSON are kept on re-runs. Run `relayout` afterwards.

- The rear photo must show the same board version as the front, without a seller watermark.
- Do not write "rear side" in the generation prompt: it makes the generator invent the opposite face. Ask for "this exact board" and compare the result with the photo.
