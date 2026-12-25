# AVALON product image standard

Every product image is one square (1600 × 1600) image in a single fixed layout. Only the product, its name and its verified details change.

| Element | Rule |
| --- | --- |
| Background | Pure white `#FFFFFF` |
| Heading | Large, bold, uppercase, black, centred |
| Separator | Thin metallic-gold line |
| Specification bar | Black rounded bar, metallic-gold text, up to 4 details |
| Product | Centred, complete, original proportions, soft shadow |
| Watermark | Gold AVALON logo, bottom-right, on every image |

The layout lives in `src/lib/catalogue-image/compose.ts` (`LAYOUT`).

## Accuracy

- The product is cut out of its real photo and placed in the layout. It is never redrawn by an image generator, so markings, connectors and components stay as photographed.
- The bar only shows supplied details. Leave out anything unverified.
- Photos whose background is dark or cluttered are rejected instead of guessed at. Retake them on plain white paper, or light grey paper for white and silver parts.
- Add extra views only when they are real photos of the same part and help identify it.

## Creating images

**Admin:** Products → edit → Images → *Create a catalogue image*. Compare the result with the photo, then add it.

**Command line:**

```bash
npm run catalogue:image -- create --photo photo.jpg --title "Samsung Galaxy A03s LCD" \
  --specs "A037F • With frame • Black" --out public/products/SKU/view-1-full-front.png
```

## Price-list images

`npm run catalogue:image -- batch` turns the photos chosen in `data/catalogue-research/picks.tsv` into `public/products/SKU/PRODUCT-NAME-AVALON.webp`. It can be stopped and run again: finished rows are skipped unless their photo or text changed. Use `--sku` for one product and `--redo` to make images again.

| File in `data/catalogue-research` | Contents |
| --- | --- |
| `progress.csv` | Every product: search, source, output file, status, notes |
| `image-mapping.csv` | Product to image |
| `report-processed.csv` | Images made |
| `report-manual-review.csv` | No photo found, or the exact part is not confirmed |
| `report-failed.csv` | Photos that could not be cut out |

These images are not shown to customers until staff approve them in **Admin → Image Review**. Approving adds the image after any the product already has. Making a new version there needs the Cloudinary keys.

The photos come from other sellers' listings (see `sourceUrl`). Get permission or replace them with photos of your own stock before publishing.

## Bundled product images

`data/catalogue-images.json` lists the approved views of each SKU in `public/products`. Files not listed there are older images that were withheld (they contradict the main view, show another label, or duplicate it) and are not published by the seed script.

After deploying, point an existing database at the approved views:

```bash
npm run catalogue:image -- sync          # shows what would change
npm run catalogue:image -- sync --apply
```

Images staff uploaded themselves are kept.

`public/demo` holds generic samples for the demo catalogue only. They are marked "Sample image" and must not be used for real stock.
