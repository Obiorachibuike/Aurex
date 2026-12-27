import { describe, expect, it } from "vitest";
import {
  cleanSupplierProductName,
  deriveBrandFromProductName,
  deriveCompatibleDevices,
  derivePhoneModel,
  groupAdminImportRows,
  parseCsvText,
  planBrandCorrectedRows,
  planBrandCorrectedText,
  toAdminImportRow,
} from "@/lib/brand-corrected";
import { parseMinorMoney } from "@/lib/utils";

const HEADER =
  "product,sku,barcode,category,brand,sub_brand,description,retail_price_minor,cost_price_minor,available_quantity,reserved_quantity,reorder_level,status,created_at,updated_at,supplier_price_naira,price_match_status";

describe("parseMinorMoney (kobo columns must never be multiplied again)", () => {
  it("takes minor values as-is, including comma-grouped and .0 forms", () => {
    expect(parseMinorMoney("50,000")).toBe(50000);
    expect(parseMinorMoney("50000.0")).toBe(50000);
    expect(parseMinorMoney(" 20000 ")).toBe(20000);
    expect(parseMinorMoney("₦270,000")).toBe(270000);
  });

  it("rejects blanks, text and fractional minor values", () => {
    expect(parseMinorMoney("")).toBeNull();
    expect(parseMinorMoney("abc")).toBeNull();
    expect(parseMinorMoney("50.5")).toBeNull();
    expect(parseMinorMoney("-500")).toBeNull();
    expect(parseMinorMoney(null)).toBeNull();
  });
});

describe("supplier 'Realme ' prefix brand decoding (owner-confirmed rules)", () => {
  it("decodes X+3/4-digit codes to Infinix, ITEL to Itel, 2-letters+digit to Tecno, RMI/RIM to Redmi", () => {
    expect(deriveBrandFromProductName("Realme X650 board")).toBe("Infinix");
    expect(deriveBrandFromProductName("Realme X657 power")).toBe("Infinix");
    expect(deriveBrandFromProductName("Realme X6857B-5G power")).toBe("Infinix");
    expect(deriveBrandFromProductName("Realme SMART8PLUS(X6526) power")).toBe("Infinix");
    expect(deriveBrandFromProductName("Realme ITEL A70 board")).toBe("Itel");
    expect(deriveBrandFromProductName("Realme CM5 power")).toBe("Tecno");
    expect(deriveBrandFromProductName("Realme KF6 power")).toBe("Tecno");
    expect(deriveBrandFromProductName("Realme BG6 power")).toBe("Tecno");
    expect(deriveBrandFromProductName("Realme BD3 board")).toBe("Tecno");
    expect(deriveBrandFromProductName("Realme RMI 10 board")).toBe("Redmi");
    expect(deriveBrandFromProductName("Realme RMI13 board")).toBe("Redmi");
    expect(deriveBrandFromProductName("Realme RIM NOTE10 power")).toBe("Redmi");
  });

  it("decodes POCO to Xiaomi (not Infinix, despite X3) and HW/OP/P33+/iPhone codes", () => {
    expect(deriveBrandFromProductName("Realme POCO X3 board")).toBe("Xiaomi");
    expect(deriveBrandFromProductName("Realme HW Y9 prime 2019 power")).toBe("Huawei");
    expect(deriveBrandFromProductName("Realme OP A7X board")).toBe("OPPO");
    expect(deriveBrandFromProductName("Realme P33+ board")).toBe("Itel");
    expect(deriveBrandFromProductName("Realme Iphone XR board")).toBe("iPhone");
  });

  it("returns null when no rule matches, so the file brand is kept", () => {
    expect(deriveBrandFromProductName("Realme A32 power")).toBeNull();
  });

  it("cleans the supplier prefix out of the product name", () => {
    expect(cleanSupplierProductName("Realme X670 board", "Infinix")).toBe("Infinix X670 board");
    expect(cleanSupplierProductName("Realme ITEL A70 board", "Itel")).toBe("ITEL A70 board");
    expect(cleanSupplierProductName("Realme POCO X3 board", "Xiaomi")).toBe("Xiaomi POCO X3 board");
    expect(cleanSupplierProductName("Realme A32 power", "Realme")).toBe("Realme A32 power");
    expect(cleanSupplierProductName("Infinix X670 board", "Infinix")).toBe("Infinix X670 board");
    // Stray mid-name "Realme" tokens go when the brand says otherwise…
    expect(cleanSupplierProductName("OPPO OP REALME NOTE50 board", "OPPO")).toBe("OPPO OP NOTE50 board");
    expect(cleanSupplierProductName("OPPO OP REALME GT-5G power", "OPPO")).toBe("OPPO OP GT-5G power");
    // …but a genuine Realme product keeps its name.
    expect(cleanSupplierProductName("Realme GT-5G power", "Realme")).toBe("Realme GT-5G power");
  });

  it("planner strips a stray mid-name Realme token when the brand is not Realme", () => {
    const plan = planBrandCorrectedText(
      [
        HEADER,
        'OPPO OP REALME NOTE50 board,AUR-BRD-000522,,Charging Ports & Flex,OPPO,,Source: OPPO OP REALME NOTE50 board | Brand: OPPO,"60,000",60000.0,0,0,5,DRAFT,2026-12-26T00:00:00Z,2026-12-26T00:00:00Z,600.0,matched',
      ].join("\n"),
    );
    expect(plan.errors).toEqual([]);
    expect(plan.planned[0]).toMatchObject({ brand: "OPPO", name: "OPPO OP NOTE50 board" });
    expect(plan.planned[0]!.description).toBe("Source: OPPO OP NOTE50 board | Brand: OPPO");
  });

  it("planner applies the decoded brand over the file brand and cleans name + description", () => {
    const plan = planBrandCorrectedText(
      [
        HEADER,
        'Realme POCO X3 board,AUR-BRD-000278,,Charging Ports & Flex,Realme,,Source: Realme POCO X3 board | Brand: Realme,"55,000",55000.0,0,0,5,DRAFT,2026-12-26T00:00:00Z,2026-12-26T00:00:00Z,550.0,matched',
        'Realme HW Y9 prime 2019 power,AUR-PWR-000712,,Power & Volume Flex,Redmi,,Source: Realme HW Y9 prime 2019 power | Brand: Realme,"22,000",22000.0,0,0,5,DRAFT,2026-12-26T00:00:00Z,2026-12-26T00:00:00Z,220.0,matched',
      ].join("\n"),
    );
    expect(plan.errors).toEqual([]);
    expect(plan.planned[0]).toMatchObject({ brand: "Xiaomi", name: "Xiaomi POCO X3 board" });
    expect(plan.planned[0]!.description).toBe("Source: Xiaomi POCO X3 board | Brand: Xiaomi");
    expect(plan.planned[1]).toMatchObject({ brand: "Huawei", name: "Huawei HW Y9 prime 2019 power" });
  });
});

describe("brand-corrected price-list planning", () => {
  it("converts minor to naira exactly once (supplier ₦500 = 50000 kobo, not ₦50,000)", () => {
    const plan = planBrandCorrectedText(
      [
        HEADER,
        'Huawei GR3 board,AUR-BRD-000579,,Charging Ports & Flex,Huawei,,Source: Huawei GR3 board | Brand: Huawei,"50,000",50000.0,0,0,5,DRAFT,2026-12-26T00:00:00Z,2026-12-26T00:00:00Z,500.0,matched',
      ].join("\n"),
    );
    expect(plan.errors).toEqual([]);
    expect(plan.needsPrice).toEqual([]);
    expect(plan.planned).toHaveLength(1);
    expect(plan.planned[0]).toMatchObject({ sku: "AUR-BRD-000579", brand: "Huawei", retailPriceMinor: 50000, categorySlug: "charging-ports", status: "DRAFT" });
    expect(toAdminImportRow(plan.planned[0]!)).toMatchObject({ name: "Huawei GR3 board", retailPrice: "500", stock: "0", lowStockThreshold: "5", status: "DRAFT" });
  });

  it("holds back an unmatched row that only carries a lone retail_price_minor", () => {
    // Mirrors the real Realme A32 power row: retail 18,000 present, but
    // cost/supplier empty and price_match_status = not found.
    const plan = planBrandCorrectedText(
      [
        HEADER,
        'Realme A32 power,AUR-PWR-000581,,Power & Volume Flex,Realme,,Source: Realme A32 power | Brand: Realme,"18,000",,0,0,5,DRAFT,2026-12-26T00:00:00Z,2026-12-26T00:00:00Z,,not found',
      ].join("\n"),
    );
    expect(plan.planned).toEqual([]);
    expect(plan.errors).toEqual([]);
    expect(plan.needsPrice).toEqual([expect.objectContaining({ sku: "AUR-PWR-000581", priceMatchStatus: "not found" })]);
  });

  it("rejects rows whose price columns disagree, duplicate SKUs and unknown categories", () => {
    const plan = planBrandCorrectedText(
      [
        HEADER,
        'Tecno X board,AUR-BRD-1,,Charging Ports & Flex,Tecno,,Source: Tecno X board | Brand: Tecno,"50,000",50000.0,0,0,5,DRAFT,2026-12-26T00:00:00Z,2026-12-26T00:00:00Z,999.0,matched',
        'Tecno Y board,AUR-BRD-1,,Charging Ports & Flex,Tecno,,Source: Tecno Y board | Brand: Tecno,"45,000",45000.0,0,0,5,DRAFT,2026-12-26T00:00:00Z,2026-12-26T00:00:00Z,450.0,matched',
        'Mystery board,AUR-BRD-2,,Panels,Tecno,,Source: Mystery board | Brand: Tecno,"45,000",45000.0,0,0,5,DRAFT,2026-12-26T00:00:00Z,2026-12-26T00:00:00Z,450.0,matched',
      ].join("\n"),
    );
    expect(plan.planned).toEqual([]);
    expect(plan.errors).toHaveLength(3);
    expect(plan.errors[0]!.problem).toMatch(/Price columns disagree/);
    expect(plan.errors[1]!.problem).toMatch(/duplicates row/);
    expect(plan.errors[2]!.problem).toMatch(/not Charging Ports/);
  });

  it("groups planned rows into one Admin-Import file per category×brand pair", () => {
    const plan = planBrandCorrectedRows(parseCsvText(
      [
        HEADER,
        'Huawei GR3 board,AUR-BRD-1,,Charging Ports & Flex,Huawei,,Source: Huawei GR3 board | Brand: Huawei,"50,000",50000.0,0,0,5,DRAFT,2026-12-26T00:00:00Z,2026-12-26T00:00:00Z,500.0,matched',
        'Huawei HW CX8 power,AUR-PWR-1,,Power & Volume Flex,Huawei,,Source: Huawei HW CX8 power | Brand: Huawei,"24,000",24000.0,0,0,5,DRAFT,2026-12-26T00:00:00Z,2026-12-26T00:00:00Z,240.0,matched',
        'Tecno Spark board,AUR-BRD-2,,Charging Ports & Flex,Tecno,,Source: Tecno Spark board | Brand: Tecno,"40,000",40000.0,0,0,5,DRAFT,2026-12-26T00:00:00Z,2026-12-26T00:00:00Z,400.0,matched',
      ].join("\n"),
    ));
    expect(plan.errors).toEqual([]);
    const groups = groupAdminImportRows(plan.planned);
    expect(groups.map((g) => g.fileName)).toEqual([
      "charging-ports--huawei.csv",
      "charging-ports--tecno.csv",
      "power-volume-flex--huawei.csv",
    ]);
    expect(groups[2]).toMatchObject({ category: "Power & Volume Flex", categorySlug: "button-flex", brand: "Huawei" });
    expect(toAdminImportRow(groups[2]!.rows[0]!).retailPrice).toBe("240");
  });
});

describe("compatible models column", () => {
  it("lists both models of slash-named boards, plus the owner's X650 rule", () => {
    // Owner rule: X650 green board is the same as X626; X650 blue board is
    // the same as X655. The SKU does not state its colour, so both models
    // are listed alongside the two models named on the board itself.
    expect(deriveCompatibleDevices("Infinix X625/X650 board")).toBe("X625, X650, X626, X655, X627, X652, X656");
    expect(deriveCompatibleDevices("Infinix X680/X688 board")).toBe("X680, X688, X688B");
  });

  it("lists the whole cross-brand downboard group the owner supplied (X6511 = KG5K = S17)", () => {
    // Same downboard sold under Infinix, Tecno and Itel codes: every board
    // in the group lists all three models.
    expect(deriveCompatibleDevices("Infinix X6511 board")).toBe("X6511, KG5K, S17, X6512, X665, X665B, X665C");
    expect(deriveCompatibleDevices("Tecno KG5K board")).toBe("X6511, KG5K, S17");
    expect(deriveCompatibleDevices("ITEL S17 board")).toBe("X6511, KG5K, S17");
    // Downboards only: the matching power flexes and the look-alike KG5
    // board (a different, cheaper part) get nothing.
    expect(deriveCompatibleDevices("Infinix X6511 power")).toBe("");
    // …except the S17 power flex, which the researched Itel power-flex group covers.
    expect(deriveCompatibleDevices("ITEL S17 power")).toContain("Itel S16");
    expect(deriveCompatibleDevices("Tecno KG5 board")).toBe("");
  });

  it("applies web-researched board and power groups (see COMPATIBILITY-RESEARCH.md)", () => {
    expect(deriveCompatibleDevices("Redmi RMI NOTE10S board")).toBe("Redmi Note 10, Redmi Note 10S, Poco M5s");
    expect(deriveCompatibleDevices("Infinix X656 board")).toBe("X625, X626, X627, X650, X652, X655, X656");
    expect(deriveCompatibleDevices("Tecno KG6K board")).toBe("KG6, KG6K");
    expect(deriveCompatibleDevices("Vivo VIVO Y93 board")).toBe("Vivo Y90, Vivo Y91, Vivo Y91i, Vivo Y93, Vivo Y95, Vivo V11");
    expect(deriveCompatibleDevices("iPhone ip 8G white board")).toBe("iPhone 8, iPhone SE 2020");
    expect(deriveCompatibleDevices("Redmi RMI 9A power")).toBe("Redmi 9A, Redmi 9AT, Redmi 9C, Redmi 10A, Poco C3");
    expect(deriveCompatibleDevices("Infinix X680 power")).toBe("X680, X688, X688B");
    expect(deriveCompatibleDevices("Tecno KG5 power")).toBe("Spark Go 2022, Spark 8C");
    // X6511's Indonesian extension must not leak onto the KG5K/S17 rows,
    // and board groups never apply to power flexes (or vice versa).
    expect(deriveCompatibleDevices("Tecno KG5K board")).toBe("X6511, KG5K, S17");
    expect(deriveCompatibleDevices("Tecno KG5 board")).toBe("");
    expect(deriveCompatibleDevices("Redmi RMI NOTE10P board")).toBe("");
    expect(deriveCompatibleDevices("Redmi RMI NOTE10 5G board")).toBe("");
    expect(deriveCompatibleDevices("OPPO OP A37 power")).toBe("");
    expect(deriveCompatibleDevices("OPPO OP A60 4G power")).toBe("");
    expect(deriveCompatibleDevices("Vivo VIVO Y93S board")).toBe("");
    expect(deriveCompatibleDevices("Samsung A12 board")).toBe("");
    expect(deriveCompatibleDevices("Samsung A12 power")).toBe("");
  });

  it("does not invent compatibilities for ordinary or parenthetical names", () => {
    expect(deriveCompatibleDevices("Infinix X626 power")).toBe("");
    expect(deriveCompatibleDevices("OPPO BF6(POP7) power")).toBe("");
    // The green/blue rule is specific to the X650 charging board, not the
    // X650 power flex.
    expect(deriveCompatibleDevices("Infinix X650 power")).toBe("");
  });

  it("derives compatibility from the name when the CSV column is blank and honours an explicit column", () => {
    const row = 'Infinix X625/X650 board,AUR-BRD-000225,,Charging Ports & Flex,Infinix,,Source: Infinix X625/X650 board | Brand: Infinix,"45,000",45000.0,0,0,5,DRAFT,2026-12-26T00:00:00Z,2026-12-26T00:00:00Z,450.0,matched';
    const derived = planBrandCorrectedRows(parseCsvText([HEADER, row].join("\n")));
    expect(derived.errors).toEqual([]);
    expect(derived.planned[0]!.compatibleDevices).toBe("X625, X650, X626, X655, X627, X652, X656");
    expect(toAdminImportRow(derived.planned[0]!).compatibleDevices).toBe("X625, X650, X626, X655, X627, X652, X656");

    const headerWithCompat = HEADER.replace("sub_brand,description", "sub_brand,compatibleDevices,description");
    const explicitRow = row.replace("Infinix,,Source:", 'Infinix,,"X680, X688",Source:');
    const explicit = planBrandCorrectedRows(parseCsvText([headerWithCompat, explicitRow].join("\n")));
    expect(explicit.errors).toEqual([]);
    expect(explicit.planned[0]!.compatibleDevices).toBe("X680, X688");
  });
});

describe("phone model column (marketing name behind the code)", () => {
  it("decodes supplier codes to marketing phone models", () => {
    expect(derivePhoneModel("Tecno KF6 board", "Tecno")).toBe("Tecno Spark 7");
    expect(derivePhoneModel("Infinix X6511 board", "Infinix")).toBe("Infinix Smart 6");
    expect(derivePhoneModel("Infinix X657 power", "Infinix")).toBe("Infinix Smart 5");
    expect(derivePhoneModel("Tecno BD2 power", "Tecno")).toBe("Tecno Pop 5");
    expect(derivePhoneModel("Tecno POP5(BD2) board", "Tecno")).toBe("Tecno Pop 5");
    expect(derivePhoneModel("Tecno KG5K board", "Tecno")).toBe("Tecno Spark 8C");
    expect(derivePhoneModel("Infinix X680 power", "Infinix")).toBe("Infinix Hot 9 Play");
    expect(derivePhoneModel("Infinix X625/X650 board", "Infinix")).toBe("Infinix Hot 8");
  });

  it("falls back to '<Brand> <marketing token>' when no code mapping exists", () => {
    expect(derivePhoneModel("OPPO OP A15 board", "OPPO")).toBe("OPPO A15");
    expect(derivePhoneModel("Samsung A12 board", "Samsung")).toBe("Samsung Galaxy A12");
    expect(derivePhoneModel("Samsung A01 CORE board", "Samsung")).toBe("Samsung Galaxy A01 Core");
    expect(derivePhoneModel("iPhone ip 11white board", "iPhone")).toBe("iPhone 11");
    expect(derivePhoneModel("iPhone ip 11promax white board", "iPhone")).toBe("iPhone 11 Pro Max");
    expect(derivePhoneModel("Nokia NK 3.2 board", "Nokia")).toBe("Nokia 3.2");
    // Unknown codes stay honest instead of guessing a marketing name.
    expect(derivePhoneModel("Infinix X624 board", "Infinix")).toBe("Infinix X624");
  });

  it("planner derives phoneModel, honours an explicit column, and keeps it out of Admin rows", () => {
    const row = 'Tecno KF6 board,AUR-BRD-000001,,Charging Ports & Flex,Tecno,,Source: Tecno KF6 board | Brand: Tecno,"45,000",45000.0,0,0,5,DRAFT,2026-12-26T00:00:00Z,2026-12-26T00:00:00Z,450.0,matched';
    const derived = planBrandCorrectedRows(parseCsvText([HEADER, row].join("\n")));
    expect(derived.errors).toEqual([]);
    expect(derived.planned[0]!.phoneModel).toBe("Tecno Spark 7");
    // phoneModel is a staff display column (Excel/source CSV), not an
    // Admin-Import field.
    expect(toAdminImportRow(derived.planned[0]!)).not.toHaveProperty("phoneModel");

    const headerWithModel = HEADER.replace("sub_brand,description", "sub_brand,phoneModel,description");
    const explicitRow = row.replace("Tecno,,Source:", "Tecno,,Tecno Spark 7T,Source:");
    const explicit = planBrandCorrectedRows(parseCsvText([headerWithModel, explicitRow].join("\n")));
    expect(explicit.errors).toEqual([]);
    expect(explicit.planned[0]!.phoneModel).toBe("Tecno Spark 7T");
  });

  it("groups Admin files sorted by phone model, then product name", () => {
    const mk = (product: string) =>
      `${product},AUR-BRD-000001,,Charging Ports & Flex,Tecno,,Source: x | Brand: Tecno,"45,000",45000.0,0,0,5,DRAFT,2026-12-26T00:00:00Z,2026-12-26T00:00:00Z,450.0,matched`;
    const sameSkuRow = (product: string, sku: string) => mk(product).replace("AUR-BRD-000001", sku);
    const plan = planBrandCorrectedRows(
      parseCsvText([HEADER, sameSkuRow("Tecno KF6 board", "AUR-BRD-000002"), sameSkuRow("Tecno BD2 board", "AUR-BRD-000003")].join("\n")),
    );
    expect(plan.errors).toEqual([]);
    const groups = groupAdminImportRows(plan.planned);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.rows.map((r) => r.phoneModel)).toEqual(["Tecno Pop 5", "Tecno Spark 7"]);
  });
});
