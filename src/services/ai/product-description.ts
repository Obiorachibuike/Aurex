import { getAllSettings } from "../settings";
import { resolveAiProvider, type AiProvider } from "./provider";

/** Structured product facts the description writer may use. Everything
 *  rendered (by the LLM prompt or the template fallback) must come from
 *  here — never invented prices, specs or compatibility claims. */
export type ProductDescriptionFacts = {
  name: string;
  brand?: string | null;
  subBrand?: string | null;
  category?: string | null;
  qualityGrade?: string | null;
  warrantyMonths?: number | null;
  warrantyInfo?: string | null;
  universal?: boolean;
  compatibleDevices?: string[];
  variantNames?: string[];
  specs?: { key: string; value: string }[];
  currentDescription?: string | null;
};

export type ProductDescriptionResult = {
  description: string;
  source: "ai" | "template";
  model?: string;
};

const cleanList = (values?: string[]): string[] =>
  [...new Set((values ?? []).map((x) => x.trim()).filter(Boolean))].slice(0, 50);

/** Deterministic fallback writer used when no LLM provider is configured
 *  (or the provider call fails): composes a description purely from the
 *  supplied facts. */
export function buildTemplateDescription(facts: ProductDescriptionFacts): string {
  const name = facts.name.trim();
  const brand = facts.brand?.trim();
  const category = facts.category?.trim();
  const devices = cleanList(facts.compatibleDevices);
  const variants = cleanList(facts.variantNames);
  const specs = (facts.specs ?? []).filter((s) => s.key.trim() && s.value.trim());

  const title = category && !name.toLowerCase().includes(category.toLowerCase()) ? `${name} (${category})` : name;
  const intro = `${title} — a dependable replacement part${brand && !name.toLowerCase().includes(brand.toLowerCase()) ? ` for ${brand}` : ""}${facts.qualityGrade?.trim() ? `, supplied in ${facts.qualityGrade.trim()} quality` : ""}.`;

  const paragraphs: string[] = [intro];
  if (facts.universal) {
    paragraphs.push("Universal fit — suitable for use across compatible models. Please confirm your device model before ordering.");
  } else if (devices.length > 0) {
    const shown = devices.slice(0, 10).join(", ");
    const more = devices.length > 10 ? `, and ${devices.length - 10} more` : "";
    paragraphs.push(`Compatible with: ${shown}${more}. Please confirm your device model before ordering.`);
  }
  if (variants.length > 0) {
    paragraphs.push(`Available variants: ${variants.slice(0, 8).join(", ")}.`);
  }
  if (specs.length > 0) {
    paragraphs.push(["Specifications:", ...specs.map((s) => `- ${s.key.trim()}: ${s.value.trim()}`)].join("\n"));
  }
  const warrantyBits: string[] = [];
  if (facts.warrantyMonths && facts.warrantyMonths > 0) warrantyBits.push(`${facts.warrantyMonths}-month warranty`);
  if (facts.warrantyInfo?.trim()) warrantyBits.push(facts.warrantyInfo.trim());
  if (warrantyBits.length > 0) {
    paragraphs.push(`Warranty: ${warrantyBits.join(" — ")}.`);
  }
  paragraphs.push("Fitting by a qualified technician is recommended.");
  return paragraphs.join("\n\n").slice(0, 8000);
}

function cleanupAiText(text: string): string {
  return text
    .replace(/```[a-zA-Z]*\n?/g, "")
    .replace(/```/g, "")
    .trim()
    .slice(0, 8000);
}

const SYSTEM_PROMPT =
  "You write short, factual e-commerce product descriptions for a phone repair parts shop in Nigeria. " +
  "Use ONLY the facts provided in the user message; never invent prices, specifications, compatibility, certifications or delivery promises. " +
  "Write plain text only (no markdown headings, no code fences), 2-3 short paragraphs of about 60-120 words in friendly Nigerian retail English. " +
  "Mention compatibility, quality grade and warranty only when they are provided. " +
  "End with a short note advising the buyer to confirm their device model before ordering.";

/** Writes a description with the given provider, falling back to the
 *  template writer when no provider is configured or the call fails. */
export async function writeProductDescription(
  facts: ProductDescriptionFacts,
  provider: AiProvider | null,
): Promise<ProductDescriptionResult> {
  if (provider) {
    try {
      const res = await provider.chat({
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: `Write a product description from these facts:\n${JSON.stringify(facts, null, 2)}` },
        ],
        tools: [],
        temperature: 0.6,
        maxTokens: 700,
      });
      const cleaned = cleanupAiText(res.content);
      if (cleaned.length >= 40) {
        return { description: cleaned, source: "ai", model: provider.model };
      }
    } catch {
      // Fall through to the template writer — the feature must keep
      // working when the provider is down or misconfigured.
    }
  }
  return { description: buildTemplateDescription(facts), source: "template" };
}

/** Resolves the configured AI provider from settings and writes the description. */
export async function generateProductDescription(facts: ProductDescriptionFacts): Promise<ProductDescriptionResult> {
  const settings = await getAllSettings();
  const provider = resolveAiProvider(settings.ai);
  return writeProductDescription(facts, provider);
}
