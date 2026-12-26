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

export type DerivedInvoiceStatus = "draft" | "void" | "paid" | "overdue" | "pending";

export function computeInvoiceBalanceStatus(
  invoice: { status: string; total_amount: number | string; due_date: string | null },
  paidCents: bigint,
  today: string = new Date().toISOString().slice(0, 10),
): { status: DerivedInvoiceStatus; totalCents: bigint; paidCents: bigint; remainingCents: bigint } {
  const totalCents = toCents(invoice.total_amount);
  const remainingCents = totalCents > paidCents ? totalCents - paidCents : 0n;
  let status: DerivedInvoiceStatus;
  if (invoice.status === "draft" || invoice.status === "void") {
    status = invoice.status;
  } else if (totalCents > 0n && totalCents - paidCents <= 0n) {
    status = "paid";
  } else if (invoice.due_date && invoice.due_date < today) {
    status = "overdue";
  } else {
    status = "pending";
  }
  return { status, totalCents, paidCents, remainingCents };
}

