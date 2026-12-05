import { centsToString, multiplyCents, toCents } from "./finance/money";
import { BOQ_COSTS_UNAVAILABLE } from "./boq-schema";

export function assertInvoiceDraftSchema({ boqCostsAvailable, invoiceStorageMissing }: {
  boqCostsAvailable: boolean;
  invoiceStorageMissing: boolean;
}): void {
  if (!boqCostsAvailable || invoiceStorageMissing) throw new Error(BOQ_COSTS_UNAVAILABLE);
}

export type CostLine = {
  quantity: number | null;
  materialUnitRate: number | null;
  laborUnitRate: number | null;
};

export type LineCost = { material: string; labor: string; total: string; totalCents: bigint };

export function calculateLineCost(line: CostLine): LineCost | null {
  if (line.quantity === null || line.materialUnitRate === null || line.laborUnitRate === null) return null;
  const material = multiplyCents(toCents(line.materialUnitRate), line.quantity);
  const labor = multiplyCents(toCents(line.laborUnitRate), line.quantity);
  const totalCents = material + labor;
  return { material: centsToString(material), labor: centsToString(labor), total: centsToString(totalCents), totalCents };
}

export function summarizeLineCosts(lines: CostLine[]) {
  let cents = 0n;
  let missing = 0;
  for (const line of lines) {
    const cost = calculateLineCost(line);
    if (cost === null) missing += 1;
    else cents += cost.totalCents;
  }
  return {
    missing,
    complete: lines.length > 0 && missing === 0,
    total: missing === 0 && lines.length > 0 ? centsToString(cents) : null,
    totalCents: missing === 0 && lines.length > 0 ? cents : null,
  };
}
