import {
  MEASUREMENT_TYPES,
  REVIEW_UNITS,
  reviewUnitsForCandidate,
  type MeasurementCandidate,
  type MeasurementExtraction,
  type MeasurementType,
} from "./measurements";

export type ReviewUnit = (typeof REVIEW_UNITS)[number];
export type ReviewState = "pending" | "approved" | "rejected";
export type ReviewAction = "approve" | "reject" | "reopen";
export type ReviewEventAction = "approved" | "rejected" | "reopened";

export type ReviewEvent = {
  document_id: string;
  candidate_id: string;
  source_checksum: string;
  action: string;
  corrected_value: number | null;
  corrected_unit: string | null;
  actor_id: string;
  created_at: string;
  note?: string | null;
};

export type ReviewedCandidate = { candidate: MeasurementCandidate; state: ReviewState; latest: ReviewEvent | null };
export type ReviewTotals = { total: number; approved: number; pending: number; rejected: number };
export type ApprovedMeasurement = { candidateId: string; page: number; text: string; value: number; unit: ReviewUnit };
export type ReviewMetadata = { value?: number; unit?: ReviewUnit; measurementType?: MeasurementType };

const REVIEW_METADATA_PREFIX = "dc-review:";
const TRANSITIONS: Record<ReviewAction, { from: ReviewState[]; event: ReviewEventAction; refusal: string }> = {
  approve: { from: ["pending"], event: "approved", refusal: "Reopen this measurement before changing its decision." },
  reject: { from: ["pending"], event: "rejected", refusal: "Reopen this measurement before changing its decision." },
  reopen: { from: ["approved", "rejected"], event: "reopened", refusal: "This measurement is not reviewed yet." },
};

export function isReviewUnit(value: string | null): value is ReviewUnit {
  return REVIEW_UNITS.some(unit => unit === value);
}

function withoutMetadata(note: string | undefined) {
  const trimmed = note?.trim() ?? "";
  return trimmed.startsWith(REVIEW_METADATA_PREFIX) ? "" : trimmed;
}

/** Area/type corrections use the existing note field because legacy corrected_unit accepts lengths only. */
export function encodeReviewNote(note: string | undefined, metadata: ReviewMetadata): string | null {
  const cleanNote = withoutMetadata(note);
  if (!metadata.value && !metadata.unit && !metadata.measurementType) return cleanNote || null;
  const encoded = `${REVIEW_METADATA_PREFIX}${JSON.stringify(metadata)}`;
  return `${encoded}${cleanNote ? `\n${cleanNote}` : ""}`.slice(0, 500);
}

function reviewMetadata(event: ReviewEvent | null): ReviewMetadata {
  if (!event?.note?.startsWith(REVIEW_METADATA_PREFIX)) return {};
  try {
    const parsed: unknown = JSON.parse(event.note.slice(REVIEW_METADATA_PREFIX.length).split("\n", 1)[0] ?? "");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const value = parsed as Record<string, unknown>;
    const result: ReviewMetadata = {};
    if (typeof value["value"] === "number" && Number.isFinite(value["value"]) && value["value"] > 0 && value["value"] < 1_000_000_000) result.value = value["value"];
    if (typeof value["unit"] === "string" && isReviewUnit(value["unit"])) result.unit = value["unit"];
    if (typeof value["measurementType"] === "string" && MEASUREMENT_TYPES.some(type => type === value["measurementType"])) result.measurementType = value["measurementType"] as MeasurementType;
    return result;
  } catch {
    return {};
  }
}

export function stateOf(latest: ReviewEvent | null): ReviewState {
  if (!latest || latest.action === "reopened") return "pending";
  return latest.action === "approved" ? "approved" : "rejected";
}

export function nextEventAction(state: ReviewState, action: ReviewAction): ReviewEventAction {
  const rule = TRANSITIONS[action];
  if (!rule.from.includes(state)) throw new Error(rule.refusal);
  return rule.event;
}

function latestEventsByCandidate(extraction: MeasurementExtraction, events: ReviewEvent[]): Map<string, ReviewEvent> {
  const sorted = events
    .filter(event => event.source_checksum === extraction.sourceChecksum)
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  return new Map(sorted.map(event => [event.candidate_id, event]));
}

export function reviewCandidates(extraction: MeasurementExtraction, events: ReviewEvent[]): ReviewedCandidate[] {
  const latest = latestEventsByCandidate(extraction, events);
  return extraction.candidates.map(candidate => {
    const event = latest.get(candidate.id) ?? null;
    return { candidate, state: stateOf(event), latest: event };
  });
}

export function effectiveMeasurement(candidate: MeasurementCandidate, latest: ReviewEvent | null): { value: number; unit: ReviewUnit | null } {
  if (latest?.action === "approved" && latest.corrected_value !== null && isReviewUnit(latest.corrected_unit)) {
    return { value: latest.corrected_value, unit: latest.corrected_unit };
  }
  const metadata = latest?.action === "approved" ? reviewMetadata(latest) : {};
  if (metadata.value !== undefined && metadata.unit && reviewUnitsForCandidate(candidate).some(unit => unit === metadata.unit)) {
    return { value: metadata.value, unit: metadata.unit };
  }
  return { value: candidate.value, unit: isReviewUnit(candidate.unit) ? candidate.unit : null };
}

export function effectiveMeasurementType(candidate: MeasurementCandidate, latest: ReviewEvent | null): MeasurementType {
  const metadata = latest?.action === "approved" ? reviewMetadata(latest) : {};
  return metadata.measurementType ?? candidate.suggestedType ?? (candidate.method === "dxf_polygon_area" ? "area" : "length");
}

export function reviewTotals(reviewed: ReviewedCandidate[]): ReviewTotals {
  const totals: ReviewTotals = { total: reviewed.length, approved: 0, pending: 0, rejected: 0 };
  for (const item of reviewed) totals[item.state]++;
  return totals;
}

// Quantity calculations must consume only this list; pending and rejected candidates are excluded.
export function approvedMeasurements(extraction: MeasurementExtraction, events: ReviewEvent[]): ApprovedMeasurement[] {
  return reviewCandidates(extraction, events).flatMap(({ candidate, state, latest }) => {
    if (state !== "approved") return [];
    const { value, unit } = effectiveMeasurement(candidate, latest);
    return unit ? [{ candidateId: candidate.id, page: candidate.page, text: candidate.text, value, unit }] : [];
  });
}
