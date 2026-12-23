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
The bar shows the model, then `boardMarking` (as printed on the board) and `port`, each only when verified.
Pass those fields, and `portSource`, to `record`; leave them out when unconfirmed.
