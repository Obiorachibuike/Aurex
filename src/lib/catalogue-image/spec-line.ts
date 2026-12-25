/**
 * Heading and specification-bar text for AVALON catalogue images.
 *
 * Client-safe (no Node imports): the product form uses it to propose a
 * specification bar from data staff have already entered. It only ever selects
 * and formats supplied values — it never adds a claim of its own.
 */
export const MAX_SPECS = 4;
export const MAX_TITLE_LENGTH = 90;
export const MAX_SPEC_LENGTH = 40;

/** Identification facts worth printing, most useful first. Other specs stay on the product page. */
const PRINTABLE_KEYS = [
  /^(exact )?model( (no|number|code))?\.?$/i,
  /^(part|board|battery)( model)? ?(no|number|code)\.?$/i,
  /^frame$|^(with|without) frame$/i,
  /^(display|screen|panel)( (type|variant))?$/i,
  /^colou?r$/i,
  /^capacity$/i,
  /^voltage$/i,
  /^(connector|port|charging port)( type)?$/i,
  /^resolution$/i,
  /^(network|region|version)$/i,
  /^dimensions?$|^size$/i,
];

const normalise = (value: string) => value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();

export const formatTitle = (title: string) => normalise(title).toUpperCase().slice(0, MAX_TITLE_LENGTH).trim();

/** Cleans, de-duplicates and caps specification entries. */
export function formatSpecs(specs: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of specs) {
    const value = normalise(raw).toUpperCase().slice(0, MAX_SPEC_LENGTH).trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out.slice(0, MAX_SPECS);
}

export const parseSpecLine = (line: string) => formatSpecs(line.split(/[•|;\n]/));

/** Suggests a specification bar from the product's own specs and variant attributes, omitting anything unknown. */
export function suggestSpecs(entries: { key: string; value: string }[]): string[] {
  const picked: string[] = [];
  for (const pattern of PRINTABLE_KEYS) {
    const match = entries.find((e) => pattern.test(e.key.trim()) && e.value.trim());
    if (match) picked.push(/^frame$/i.test(match.key.trim()) && /^(yes|no)$/i.test(match.value.trim()) ? (/^yes$/i.test(match.value.trim()) ? "With frame" : "Without frame") : match.value);
  }
  return formatSpecs(picked);
}
