/**
 * AVALON catalogue images (docs/PRODUCT_IMAGE_STANDARD.md).
 *
 *   Create one image from a product photo:
 *     npm run catalogue:image -- create --photo photo.jpg --title "Samsung Galaxy A03s LCD" \
 *       --specs "A037F • With frame • Black" --out public/products/SKU/view-1-full-front.png
 *
 *   Point existing products at their reviewed images (touches product_images only;
 *   prints the plan unless --apply is given):
 *     npm run catalogue:image -- sync [--apply]
 *
 *   Turn the researched photos (data/catalogue-research/picks.tsv) into images for approval.
 *   Safe to stop and run again: finished rows are skipped unless their photo or text changed.
 *     npm run catalogue:image -- batch [--sku AVL-PWR-CY-BA2] [--redo]
 */
import "./load-env";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

async function create(values: { photo?: string; title?: string; specs?: string; out?: string }) {
  if (!values.photo || !values.title || !values.out) throw new Error("create needs --photo, --title and --out (and usually --specs).");
  const format = ({ ".png": "png", ".webp": "webp", ".jpg": "jpeg", ".jpeg": "jpeg" } as const)[path.extname(values.out).toLowerCase() as ".png"];
  if (!format) throw new Error("--out must end in .png, .webp or .jpg.");
  const { createCatalogueImage } = await import("../src/lib/catalogue-image/compose");
  const { parseSpecLine } = await import("../src/lib/catalogue-image/spec-line");
  const image = await createCatalogueImage({ photo: fs.readFileSync(values.photo), title: values.title, specs: parseSpecLine(values.specs ?? ""), format });
  fs.mkdirSync(path.dirname(path.resolve(values.out)), { recursive: true });
  fs.writeFileSync(values.out, image);
  console.log(`Created ${values.out}`);
}

async function sync(apply: boolean) {
  const { asc, eq } = await import("drizzle-orm");
  const { closeDb, db } = await import("../src/db");
  const { productImages, productVariants, products } = await import("../src/db/schema");
  const { publishedImageUrls, readPublishedImages } = await import("../src/lib/catalogue-image/published-views");
  const reviewed = readPublishedImages();
  let changed = 0;
  try {
    for (const sku of Object.keys(reviewed)) {
      const [product] = await db.select({ id: products.id, name: products.name }).from(productVariants).innerJoin(products, eq(products.id, productVariants.productId)).where(eq(productVariants.sku, sku)).limit(1);
      if (!product) continue;
      const current = await db.select().from(productImages).where(eq(productImages.productId, product.id)).orderBy(asc(productImages.sortOrder));
      const urls = publishedImageUrls(sku, reviewed);
      if (!urls.length) continue;
      // Only this SKU's bundled files are managed here; anything staff uploaded themselves is kept.
      const own = current.filter((i) => !i.url.startsWith(`/products/${sku}/`));
      const before = current.map((i) => i.url).join("\n");
      const next = [...urls.map((url, i) => ({ url, alt: i ? `${product.name} - View ${i + 1}` : product.name, publicId: null as string | null })), ...own.map((i) => ({ url: i.url, alt: i.alt, publicId: i.publicId }))];
      if (before === next.map((i) => i.url).join("\n")) continue;
      changed++;
      console.log(`${sku}: ${current.length} image(s) -> ${next.length}`);
      if (!apply) continue;
      await db.transaction(async (tx) => {
        await tx.delete(productImages).where(eq(productImages.productId, product.id));
        await tx.insert(productImages).values(next.map((i, sortOrder) => ({ ...i, productId: product.id, sortOrder })));
      });
    }
  } finally {
    await closeDb();
  }
  console.log(changed ? `${changed} product(s) ${apply ? "updated" : "would change. Run again with --apply to update them"}.` : "Every product already shows its reviewed images.");
}

const PRICE_LIST = "data/avalon-powerflex-import.csv";
const REPORT_DIR = "data/catalogue-research";

async function batch(only: string | undefined, redo: boolean) {
  const research = await import("../src/lib/catalogue-image/research");
  type Row = import("../src/lib/catalogue-image/research").ProgressRow;
  const products = research.csvRecords(fs.readFileSync(PRICE_LIST, "utf8"));
  const picks = new Map(research.readPicks().map((p) => [p.sku, p]));
  const missing = research.readMissingNotes();
  const previous = new Map(research.readProgress().map((r) => [r.sku, r]));
  const skus = new Set(products.map((p) => p.sku!));
  for (const sku of [...picks.keys(), ...missing.keys(), ...(only ? [only] : [])]) if (!skus.has(sku)) throw new Error(`${sku} is not in ${PRICE_LIST}.`);

  const names = new Set<string>();
  const rows = products.map((p, i): Row => {
    const sku = p.sku!;
    const pick = picks.get(sku);
    const base = { reference: `IMG-${String(i + 1).padStart(3, "0")}`, sku, name: p.name!, category: p.category!, title: pick?.title ?? "", specs: pick?.specs ?? "", fingerprint: "" };
    if (p.imageUrl) return { ...base, searchQuery: "", sourceUrl: "", sourceFile: "", outputFile: p.imageUrl, generation: "existing", verification: "existing", notes: "Already had an image; not changed." };
    if (!pick) return { ...base, searchQuery: `${p.compatibleDevices || p.name} power button volume flex cable`, sourceUrl: "", sourceFile: "", outputFile: "", generation: "no_photo", verification: "no_photo", notes: missing.get(sku) ?? "No photo of this exact part was found." };
    const file = research.outputFileName(p.name!);
    if (names.has(file)) throw new Error(`Two products would both be saved as ${file}.`);
    names.add(file);
    // Photos were saved under the (shortened) search that found them.
    const query = pick.photo.replace(/(-\d+)?\.\w+$/, "").replaceAll("-", " ").trim();
    return { ...base, searchQuery: query, sourceUrl: pick.url, sourceFile: pick.photo, outputFile: `/products/${sku}/${file}`, generation: "pending", verification: pick.verdict, notes: pick.note };
  });

  const save = () => {
    fs.writeFileSync(`${research.RESEARCH_FILES.progress}.tmp`, research.toCsv(research.PROGRESS_COLUMNS, rows));
    fs.renameSync(`${research.RESEARCH_FILES.progress}.tmp`, research.RESEARCH_FILES.progress);
  };
  const todo: Row[] = [];
  for (const row of rows) {
    if (row.generation !== "pending") continue;
    const pick = picks.get(row.sku)!;
    const photo = research.readSourcePhoto(pick.photo);
    row.fingerprint = createHash("sha256").update(photo ?? "").update([pick.title, pick.specs, pick.regions].join("\n")).digest("hex").slice(0, 16);
    const before = previous.get(row.sku);
    const done = before?.fingerprint === row.fingerprint && before.outputFile === row.outputFile && fs.existsSync(path.join("public", row.outputFile));
    const selected = only ? row.sku === only : true;
    if (done && !(redo && selected)) row.generation = "generated";
    else if (selected) todo.push(row);
  }
  save();
  let next = 0;
  let finished = 0;
  await Promise.all([...Array(4)].map(async () => {
    while (next < todo.length) {
      const row = todo[next++]!;
      const pick = picks.get(row.sku)!;
      const out = path.join("public", row.outputFile);
      try {
        const photo = research.readSourcePhoto(pick.photo);
        if (!photo) throw new Error(`The photo ${pick.photo} is missing.`);
        const image = await research.renderPhoto(photo, pick);
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, image);
        row.generation = "generated";
      } catch (e) {
        row.generation = "failed";
        row.notes = e instanceof Error ? e.message : String(e);
      }
      finished++;
      save();
      if (finished % 25 === 0 || finished === todo.length) console.log(`${finished} of ${todo.length}`);
    }
  }));

  const report = (file: string, list: Row[], columns: readonly string[]) => fs.writeFileSync(path.join(REPORT_DIR, file), research.toCsv(columns, list));
  const count = (g: Row["generation"]) => rows.filter((r) => r.generation === g).length;
  const generated = rows.filter((r) => r.generation === "generated");
  const manual = rows.filter((r) => r.generation === "no_photo" || (r.generation === "generated" && r.verification === "uncertain"));
  report("image-mapping.csv", rows.filter((r) => r.outputFile && r.generation !== "failed"), ["sku", "name", "outputFile", "verification", "sourceUrl"]);
  report("report-processed.csv", generated, ["reference", "sku", "name", "outputFile", "verification", "sourceUrl", "notes"]);
  report("report-manual-review.csv", manual, ["reference", "sku", "name", "verification", "searchQuery", "sourceUrl", "outputFile", "notes"]);
  report("report-failed.csv", rows.filter((r) => r.generation === "failed"), ["reference", "sku", "name", "sourceUrl", "sourceFile", "notes"]);
  console.log(`${rows.length} products: ${count("generated")} images made (${generated.filter((r) => r.verification === "uncertain").length} of them unconfirmed), ${count("no_photo")} without a photo, ${count("failed")} failed, ${count("pending")} not run, ${count("existing")} already had images.`);
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { photo: { type: "string" }, title: { type: "string" }, specs: { type: "string" }, out: { type: "string" }, apply: { type: "boolean", default: false }, sku: { type: "string" }, redo: { type: "boolean", default: false } },
});

const run = positionals[0] === "create" ? create(values) : positionals[0] === "sync" ? sync(values.apply) : positionals[0] === "batch" ? batch(values.sku, values.redo) : Promise.reject(new Error("Use `create`, `sync` or `batch`. See the top of scripts/catalogue-images.ts."));
run.catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
