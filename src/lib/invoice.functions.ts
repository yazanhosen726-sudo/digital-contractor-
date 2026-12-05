import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { loadBoqRow, loadLinesWithSchema } from "./boq.functions";
import { assertInvoiceDraftSchema, calculateLineCost, summarizeLineCosts } from "./invoice-draft";
import { BOQ_COSTS_UNAVAILABLE, missingInvoiceDraftSchema } from "./boq-schema";

const dateInput = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid date.");
const rateInput = z.number().finite().min(0).lt(1_000_000_000);
const notesInput = z.string().trim().max(2000).optional();

function databaseError(error: { code?: string; message: string } | null, fallback: string): never {
  if (error?.code === "42501") throw new Error("You do not have permission to change this invoice draft.");
  if (missingInvoiceDraftSchema(error)) throw new Error(BOQ_COSTS_UNAVAILABLE);
  if (error) console.error("Invoice draft operation failed", error.code, error.message);
  throw new Error(fallback);
}

export const createInvoiceDraft = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({
    boqId: z.string().uuid(),
    reference: z.string().trim().min(1, "Enter an invoice reference.").max(80),
    issueDate: dateInput,
    dueDate: dateInput.nullable().optional(),
    notes: notesInput,
  }))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const boq = await loadBoqRow(supabase, data.boqId);
    const { lines, costingAvailable } = await loadLinesWithSchema(supabase, boq.id);
    assertInvoiceDraftSchema({ boqCostsAvailable: costingAvailable, invoiceStorageMissing: false });
    const { error: lineSchemaError } = await supabase.from("receivable_lines").select("id").limit(1);
    if (lineSchemaError && !missingInvoiceDraftSchema(lineSchemaError)) databaseError(lineSchemaError, "Could not check invoice draft availability. Try again.");
    const { error: sourceSchemaError } = await supabase.from("receivables").select("source_boq_id").limit(1);
    if (sourceSchemaError && !missingInvoiceDraftSchema(sourceSchemaError)) databaseError(sourceSchemaError, "Could not check invoice draft availability. Try again.");
    assertInvoiceDraftSchema({
      boqCostsAvailable: costingAvailable,
      invoiceStorageMissing: missingInvoiceDraftSchema(lineSchemaError) || missingInvoiceDraftSchema(sourceSchemaError),
    });
    if (lines.length === 0) throw new Error("This BOQ has no lines to invoice.");
    const summary = summarizeLineCosts(lines);
    if (!summary.complete || summary.total === null) {
      throw new Error(`Enter a quantity, material rate and labour rate for every BOQ line. ${summary.missing} ${summary.missing === 1 ? "line is" : "lines are"} incomplete.`);
    }
    if (summary.totalCents === null || summary.totalCents <= 0n) throw new Error("The invoice total must be greater than zero. Enter an explicit material or labour rate.");
    const { data: project, error: projectError } = await supabase.from("projects").select("org_id, currency, client_id").eq("id", boq.project_id).maybeSingle();
    if (projectError || !project) throw new Error("This project could not be found.");
    const { data: created, error } = await supabase.from("receivables").insert({
      org_id: boq.org_id,
      project_id: boq.project_id,
      client_id: project.client_id,
      reference: data.reference,
      issue_date: data.issueDate,
      due_date: data.dueDate ?? null,
      currency: project.currency,
      total_amount: Number(summary.total),
      status: "draft",
      notes: data.notes || null,
      source_boq_id: boq.id,
      created_by: userId,
    }).select("id").single();
    if (error) {
      if (error.code === "23505") throw new Error("That invoice reference is already used, or this BOQ already has an invoice draft.");
      databaseError(error, "Could not create the invoice draft. Try again.");
    }
    const rows = lines.map((line, index) => {
      const cost = calculateLineCost(line);
      if (!cost || line.description === null || line.quantity === null || line.materialUnitRate === null || line.laborUnitRate === null) {
        throw new Error("A BOQ line is missing its description, quantity or rates.");
      }
      return {
        org_id: boq.org_id,
        receivable_id: created.id,
        boq_item_id: line.id,
        sort_order: index,
        description: line.description,
        unit: line.unit,
        quantity: line.quantity,
        material_unit_rate: line.materialUnitRate,
        labor_unit_rate: line.laborUnitRate,
        line_total: Number(cost.total),
        created_by: userId,
      };
    });
    const { error: lineError } = await supabase.from("receivable_lines").insert(rows);
    if (lineError) databaseError(lineError, "The invoice draft was created, but its lines could not be saved. Open the draft and try again.");
    return { id: created.id, total: summary.total, currency: project.currency };
  });

export const loadInvoiceDraft = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ invoiceId: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    const { data: invoice, error } = await supabase.from("receivables").select("id, org_id, project_id, reference, issue_date, due_date, currency, total_amount, status, notes, source_boq_id").eq("id", data.invoiceId).maybeSingle();
    if (error) databaseError(error, "Could not load the invoice draft. Try again.");
    if (!invoice || invoice.status !== "draft") throw new Error("This invoice draft could not be found.");
    const { data: rows, error: lineError } = await supabase.from("receivable_lines").select("id, boq_item_id, sort_order, description, unit, quantity, material_unit_rate, labor_unit_rate, line_total").eq("receivable_id", invoice.id).order("sort_order", { ascending: true });
    if (lineError) databaseError(lineError, "Could not load the invoice lines. Try again.");
    return {
      invoice,
      lines: (rows ?? []).map(line => ({
        id: line.id,
        boqItemId: line.boq_item_id,
        sortOrder: line.sort_order,
        description: line.description,
        unit: line.unit,
        quantity: line.quantity,
        materialUnitRate: line.material_unit_rate,
        laborUnitRate: line.labor_unit_rate,
        lineTotal: line.line_total,
      })),
    };
  });

export const saveInvoiceDraft = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({
    invoiceId: z.string().uuid(),
    reference: z.string().trim().min(1, "Enter an invoice reference.").max(80),
    issueDate: dateInput,
    dueDate: dateInput.nullable().optional(),
    notes: notesInput,
    lines: z.array(z.object({
      lineId: z.string().uuid(),
      description: z.string().trim().min(1, "Enter a description.").max(500),
      materialUnitRate: rateInput,
      laborUnitRate: rateInput,
    })).min(1).max(5000),
  }))
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    const { data: invoice, error } = await supabase.from("receivables").select("id, status").eq("id", data.invoiceId).maybeSingle();
    if (error) databaseError(error, "Could not load the invoice draft. Try again.");
    if (!invoice || invoice.status !== "draft") throw new Error("Only a draft invoice can be edited.");
    const { data: existing, error: existingError } = await supabase.from("receivable_lines").select("id, quantity").eq("receivable_id", invoice.id);
    if (existingError) databaseError(existingError, "Could not load the invoice lines. Try again.");
    const existingById = new Map((existing ?? []).map(line => [line.id, line]));
    if (existingById.size !== data.lines.length || data.lines.some(line => !existingById.has(line.lineId))) {
      throw new Error("The invoice lines changed since they were loaded. Reload the draft and try again.");
    }
    const costed = data.lines.map(line => {
      const quantity = existingById.get(line.lineId)!.quantity;
      const cost = calculateLineCost({ quantity, materialUnitRate: line.materialUnitRate, laborUnitRate: line.laborUnitRate });
      if (!cost) throw new Error("Every invoice line needs a quantity and both rates.");
      return { ...line, cost };
    });
    const summary = summarizeLineCosts(costed.map(line => ({ quantity: existingById.get(line.lineId)!.quantity, materialUnitRate: line.materialUnitRate, laborUnitRate: line.laborUnitRate })));
    if (summary.totalCents === null || summary.totalCents <= 0n) throw new Error("The invoice total must be greater than zero.");
    for (const line of costed) {
      const { data: updated, error: updateError } = await supabase.from("receivable_lines").update({
        description: line.description,
        material_unit_rate: line.materialUnitRate,
        labor_unit_rate: line.laborUnitRate,
        line_total: Number(line.cost.total),
      }).eq("id", line.lineId).eq("receivable_id", invoice.id).select("id").maybeSingle();
      if (updateError) databaseError(updateError, "Could not save an invoice line. Try again.");
      if (!updated) throw new Error("An invoice line no longer exists. Reload the draft and try again.");
    }
    const { data: updated, error: updateError } = await supabase.from("receivables").update({
      reference: data.reference,
      issue_date: data.issueDate,
      due_date: data.dueDate ?? null,
      notes: data.notes || null,
      total_amount: Number(summary.total),
    }).eq("id", invoice.id).eq("status", "draft").select("id").maybeSingle();
    if (updateError) {
      if (updateError.code === "23505") throw new Error("That invoice reference is already used.");
      databaseError(updateError, "Could not save the invoice draft. Try again.");
    }
    if (!updated) throw new Error("This invoice is no longer a draft.");
    return { id: updated.id, total: summary.total! };
  });
