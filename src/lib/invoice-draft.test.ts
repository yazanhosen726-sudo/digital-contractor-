// @vitest-environment node
import { describe, expect, it } from "vitest";
import { calculateLineCost, summarizeLineCosts } from "./invoice-draft";

describe("BOQ and invoice draft costs", () => {
  it("calculates material, labour and total with deterministic cent rounding", () => {
    expect(calculateLineCost({ quantity: 2.5, materialUnitRate: 10.25, laborUnitRate: 3.5 })).toEqual({
      material: "25.63", labor: "8.75", total: "34.38", totalCents: 3438n,
    });
  });

  it("accepts explicit zero rates without inventing a price", () => {
    expect(calculateLineCost({ quantity: 4, materialUnitRate: 0, laborUnitRate: 2 })?.total).toBe("8.00");
  });

  it("marks missing quantities or rates instead of treating them as zero", () => {
    expect(calculateLineCost({ quantity: null, materialUnitRate: 10, laborUnitRate: 2 })).toBeNull();
    expect(calculateLineCost({ quantity: 2, materialUnitRate: null, laborUnitRate: 2 })).toBeNull();
    expect(calculateLineCost({ quantity: 2, materialUnitRate: 10, laborUnitRate: null })).toBeNull();
  });

  it("withholds a grand total until every line is costed", () => {
    const lines = [
      { quantity: 2, materialUnitRate: 10, laborUnitRate: 2 },
      { quantity: 1, materialUnitRate: null, laborUnitRate: 3 },
    ];
    expect(summarizeLineCosts(lines)).toEqual({ missing: 1, complete: false, total: null, totalCents: null });
    expect(summarizeLineCosts([lines[0]!])).toEqual({ missing: 0, complete: true, total: "24.00", totalCents: 2400n });
  });
});
