import { legacyClient } from "@/lib/legacy-schema";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { loadWritableDrawing } from "./drawings.functions";
import {
  MEASUREMENT_TYPES,
  MEASUREMENT_VERSION,
  REVIEW_UNITS,
  isAreaReviewUnit,
  isLengthReviewUnit,
  measurementTypesForCandidate,
  reviewUnitsForCandidate,
  type MeasurementExtraction,
} from "./measurements";
import { encodeReviewNote, nextEventAction, stateOf, type ReviewEvent, type ReviewMetadata } from "./measurement-review";

const reviewInput = z.object({
  documentId: z.string().uuid(),
  projectId: z.string().uuid(),
  candidateId: z.string().min(1).max(64),
  action: z.enum(["approve", "reject", "reopen"]),
  correctedValue: z.number().positive().lt(1_000_000_000).optional(),
  correctedUnit: z.enum(REVIEW_UNITS).optional(),
  correctedType: z.enum(MEASUREMENT_TYPES).optional(),
  note: z.string().trim().max(500).optional(),
}).refine(input => input.action === "approve" || (input.correctedValue === undefined && input.correctedUnit === undefined && input.correctedType === undefined), "Only approval can change a value, unit or measurement type.")
  .refine(input => (input.correctedValue === undefined) === (input.correctedUnit === undefined), "Enter both a value and a unit.");

export const reviewMeasurement = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(reviewInput)
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    const { document, previous } = await loadWritableDrawing(supabase, data);
    const stored = previous["measurements"];
    if (!stored || typeof stored !== "object" || Array.isArray(stored) || stored["version"] !== MEASUREMENT_VERSION) throw new Error("Extract measurements before reviewing them.");
    const extraction = stored as unknown as MeasurementExtraction;
    const candidate = extraction.candidates.find(item => item.id === data.candidateId);
    if (!candidate) throw new Error("That measurement is no longer in this drawing's extraction.");
    const { data: history, error: historyError } = await legacyClient(supabase).from("measurement_review_events").select("document_id, candidate_id, source_checksum, action, corrected_value, corrected_unit, actor_id, created_at, note").eq("document_id", document.id).eq("candidate_id", candidate.id).eq("source_checksum", extraction.sourceChecksum).order("created_at", { ascending: true });
    if (historyError) throw new Error("Could not load the review history. Try again.");
    const latest: ReviewEvent | null = history.at(-1) ?? null;
    const action = nextEventAction(stateOf(latest), data.action);
    const finalUnit = data.correctedUnit ?? candidate.unit;
    if (action === "approved" && !finalUnit) throw new Error("Choose a unit before approving this measurement.");
    if (action === "approved" && finalUnit && !reviewUnitsForCandidate(candidate).some(unit => unit === finalUnit)) throw new Error("Choose a unit that matches the extracted length or area.");
    if (data.correctedType && !measurementTypesForCandidate(candidate).some(type => type === data.correctedType)) throw new Error("Choose a measurement type that matches the extracted length or area.");

    const metadata: ReviewMetadata = {};
    if (data.correctedValue !== undefined && data.correctedUnit && isAreaReviewUnit(data.correctedUnit)) {
      metadata.value = data.correctedValue;
      metadata.unit = data.correctedUnit;
    }
    if (data.correctedType) metadata.measurementType = data.correctedType;
    const storedCorrection = data.correctedValue !== undefined && data.correctedUnit && isLengthReviewUnit(data.correctedUnit)
      ? { corrected_value: data.correctedValue, corrected_unit: data.correctedUnit }
      : { corrected_value: null, corrected_unit: null };
    const { error: insertError } = await legacyClient(supabase).from("measurement_review_events").insert({
      org_id: document.org_id,
      document_id: document.id,
      candidate_id: candidate.id,
      source_checksum: extraction.sourceChecksum,
      action,
      ...storedCorrection,
      note: encodeReviewNote(data.note, metadata),
    });
    if (insertError) {
      console.error("Measurement review insert failed", insertError.code, insertError.message);
      throw new Error("Could not save the decision. Try again.");
    }
    return { candidateId: candidate.id, action };
  });
