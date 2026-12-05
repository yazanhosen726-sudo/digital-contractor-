// @vitest-environment node
import { describe, expect, it } from "vitest";
import { loadLinesWithSchema } from "./boq.functions";
import { missingBoqCostColumns, missingInvoiceDraftSchema } from "./boq-schema";

const BOQ_ID = "11111111-1111-4111-8111-111111111111";
const TAKEOFF_ID = "22222222-2222-4222-8222-222222222222";
const baseRow = {
  id: "33333333-3333-4333-8333-333333333333",
  takeoff_item_id: TAKEOFF_ID,
  sort_order: 0,
  item_number: "1.1",
  section: "Masonry",
  category: "Walls",
  description: "Internal walls",
  unit: "m2",
  quantity: 42.5,
  calculated_quantity: 42.5,
  basis: "calculated",
  notes: "Approved drawing measurements",
};

type Result = { data: unknown; error: { code: string; message: string } | null };

function fakeClient(results: Result[], selectedColumns: string[]) {
  return {
    from: (table: string) => {
      expect(table).toBe("boq_items");
      return {
        select: (columns: string) => {
          selectedColumns.push(columns);
          return {
            eq: () => ({
              order: async () => {
                const result = results.shift();
                if (!result) throw new Error("Unexpected extra query");
                return result;
              },
            }),
          };
        },
      };
    },
  };
}

describe("BOQ schema compatibility", () => {
  it("loads quantities and measurement links when migration 0006 cost columns are missing", async () => {
    const selectedColumns: string[] = [];
    const client = fakeClient([
      { data: null, error: { code: "PGRST204", message: "Could not find the 'material_unit_rate' column of 'boq_items' in the schema cache" } },
      { data: [baseRow], error: null },
    ], selectedColumns);

    const result = await loadLinesWithSchema(client as never, BOQ_ID);

    expect(result.costingAvailable).toBe(false);
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]).toMatchObject({
      takeoffItemId: TAKEOFF_ID,
      quantity: 42.5,
      calculatedQuantity: 42.5,
      basis: "calculated",
      materialUnitRate: null,
      laborUnitRate: null,
    });
    expect(selectedColumns).toHaveLength(2);
    expect(selectedColumns[0]).toContain("material_unit_rate");
    expect(selectedColumns[1]).not.toContain("material_unit_rate");
    expect(selectedColumns[1]).not.toContain("labor_unit_rate");
  });

  it("preserves real rates when the cost schema is available", async () => {
    const selectedColumns: string[] = [];
    const client = fakeClient([
      { data: [{ ...baseRow, material_unit_rate: 12.5, labor_unit_rate: 3.25 }], error: null },
    ], selectedColumns);

    const result = await loadLinesWithSchema(client as never, BOQ_ID);

    expect(result.costingAvailable).toBe(true);
    expect(result.lines[0]).toMatchObject({ materialUnitRate: 12.5, laborUnitRate: 3.25 });
    expect(selectedColumns).toHaveLength(1);
  });

  it("does not hide permission errors behind the compatibility fallback", async () => {
    const selectedColumns: string[] = [];
    const client = fakeClient([
      { data: null, error: { code: "42501", message: "permission denied" } },
    ], selectedColumns);

    await expect(loadLinesWithSchema(client as never, BOQ_ID)).rejects.toThrow("permission");
    expect(selectedColumns).toHaveLength(1);
  });

  it("recognizes only the expected missing schema objects", () => {
    expect(missingBoqCostColumns({ code: "42703", message: "column labor_unit_rate does not exist" })).toBe(true);
    expect(missingBoqCostColumns({ code: "PGRST204", message: "Could not find another column" })).toBe(false);
    expect(missingInvoiceDraftSchema({ code: "PGRST205", message: "Could not find the table 'public.receivable_lines' in the schema cache" })).toBe(true);
    expect(missingInvoiceDraftSchema({ code: "PGRST205", message: "Could not find another table" })).toBe(false);
  });
});
