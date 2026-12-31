import { describe, expect, it } from "vitest";
import {
  buildTemplateDescription,
  writeProductDescription,
  type ProductDescriptionFacts,
} from "@/services/ai/product-description";
import type { AiProvider } from "@/services/ai/provider";

const facts: ProductDescriptionFacts = {
  name: "Honor 10 Charging Board",
  brand: "Huawei",
  category: "Charging Ports & Flex",
  qualityGrade: "Original",
  warrantyMonths: 6,
  compatibleDevices: ["Huawei Honor 10", "Huawei Honor 10 Lite"],
  variantNames: ["Standard"],
  specs: [{ key: "Connector", value: "USB-C" }],
};

const fakeProvider = (content: string): AiProvider => ({
  key: "test",
  model: "test-model",
  chat: async () => ({
    content,
    toolCalls: [],
    usage: { promptTokens: 1, completionTokens: 2 },
  }),
});

describe("product description writer", () => {
  it("builds a factual template description from the supplied facts only", () => {
    const text = buildTemplateDescription(facts);
    expect(text).toContain("Honor 10 Charging Board");
    expect(text).toContain("Charging Ports & Flex");
    expect(text).toContain("Original quality");
    expect(text).toContain("Huawei Honor 10");
    expect(text).toContain("6-month warranty");
    expect(text).toContain("- Connector: USB-C");
    // No invented commercial facts.
    expect(text).not.toContain("₦");
    expect(text).not.toMatch(/\b\d{4,}\b/);
  });

  it("returns the AI text (cleaned) when a provider responds", async () => {
    const provider = fakeProvider("```\nA reliable Honor 10 charging board with USB-C connector, backed by warranty.\n```");
    const result = await writeProductDescription(facts, provider);
    expect(result.source).toBe("ai");
    expect(result.model).toBe("test-model");
    expect(result.description).toContain("reliable Honor 10 charging board");
    expect(result.description).not.toContain("```");
  });

  it("falls back to the template when no provider is configured", async () => {
    const result = await writeProductDescription(facts, null);
    expect(result.source).toBe("template");
    expect(result.description).toContain("Honor 10 Charging Board");
  });

  it("falls back to the template when the provider fails or returns too little", async () => {
    const failing: AiProvider = {
      key: "test",
      model: "test-model",
      chat: async () => {
        throw new Error("provider unavailable");
      },
    };
    expect((await writeProductDescription(facts, failing)).source).toBe("template");
    expect((await writeProductDescription(facts, fakeProvider("short"))).source).toBe("template");
  });
});
