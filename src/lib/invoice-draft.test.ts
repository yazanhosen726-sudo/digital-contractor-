// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  assertInvoiceDraftSchema,
  calculateLineCost,
  computeInvoiceBalanceStatus,
  summarizeLineCosts,
} from "./invoice-draft";
import { BOQ_COSTS_UNAVAILABLE } from "./boq-schema";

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

  it("blocks invoice creation when BOQ cost columns are missing", () => {
    expect(() => assertInvoiceDraftSchema({ boqCostsAvailable: false, invoiceStorageMissing: false })).toThrow(BOQ_COSTS_UNAVAILABLE);
  });

  it("blocks invoice creation before writes when invoice-line storage is missing", () => {
    expect(() => assertInvoiceDraftSchema({ boqCostsAvailable: true, invoiceStorageMissing: true })).toThrow(BOQ_COSTS_UNAVAILABLE);
  });

  it("allows invoice creation only when the required schema is available", () => {
    expect(() => assertInvoiceDraftSchema({ boqCostsAvailable: true, invoiceStorageMissing: false })).not.toThrow();
  });
});

describe("Invoice payment-backed balance status", () => {
  it("preserves draft and void statuses regardless of due date", () => {
    expect(computeInvoiceBalanceStatus({ status: "draft", total_amount: 500, due_date: "2020-01-01" }, 0n, "2026-12-22").status).toBe("draft");
    expect(computeInvoiceBalanceStatus({ status: "void", total_amount: 500, due_date: "2020-01-01" }, 0n, "2026-12-22").status).toBe("void");
  });

  it("marks issued invoices paid when payments cover the total", () => {
    const result = computeInvoiceBalanceStatus({ status: "issued", total_amount: 1000, due_date: "2026-12-01" }, 100000n, "2026-12-22");
    expect(result.status).toBe("paid");
    expect(result.remainingCents).toBe(0n);
  });

  it("marks partially paid issued invoices overdue or pending with exact remaining cents", () => {
    const overdue = computeInvoiceBalanceStatus({ status: "issued", total_amount: 1000, due_date: "2026-12-01" }, 25050n, "2026-12-22");
    expect(overdue.status).toBe("overdue");
    expect(overdue.remainingCents).toBe(74950n);

    const pending = computeInvoiceBalanceStatus({ status: "issued", total_amount: 1000, due_date: "2026-12-30" }, 25050n, "2026-12-22");
    expect(pending.status).toBe("pending");
    expect(pending.remainingCents).toBe(74950n);
  });
});

