export const BOQ_COSTS_UNAVAILABLE = "Cost rates, cost totals and invoice drafts are temporarily unavailable because the database schema is not ready. BOQ quantities and measurement sources are still available.";

type SchemaError = { code?: string; message?: string; details?: string } | null;

function mentions(text: string, pattern: RegExp): boolean {
  return pattern.test(text);
}

export function missingBoqCostColumns(error: SchemaError): boolean {
  if (!error || (error.code !== "PGRST204" && error.code !== "42703")) return false;
  return mentions(`${error.message ?? ""} ${error.details ?? ""}`, /material_unit_rate|labor_unit_rate/i);
}

export function missingInvoiceDraftSchema(error: SchemaError): boolean {
  if (!error) return false;
  const text = `${error.message ?? ""} ${error.details ?? ""}`;
  if (error.code === "PGRST205" || error.code === "42P01") {
    return mentions(text, /receivable_lines/i);
  }
  if (error.code === "PGRST204" || error.code === "42703") {
    return mentions(text, /source_boq_id|material_unit_rate|labor_unit_rate|receivable_lines/i);
  }
  return false;
}
