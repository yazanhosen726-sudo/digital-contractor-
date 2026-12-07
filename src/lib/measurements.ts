import type { CadEntity, CadPoint, PdfInspection, TextEvidence } from "./drawings";
import { dxfGeometryCandidates } from "./dxf-geometry";

export const MEASUREMENT_VERSION = 2;
export const LENGTH_REVIEW_UNITS = ["mm", "cm", "m", "ft", "in"] as const;
export const AREA_REVIEW_UNITS = ["mm2", "cm2", "m2", "ft2", "in2"] as const;
export const REVIEW_UNITS = [...LENGTH_REVIEW_UNITS, ...AREA_REVIEW_UNITS] as const;
export const MEASUREMENT_TYPES = ["length", "wall_length", "opening_length", "area", "room_area", "opening_area"] as const;
export type MeasurementType = (typeof MEASUREMENT_TYPES)[number];
export const MEASUREMENT_TYPE_LABELS: Record<MeasurementType, string> = {
  length: "Linear measurement", wall_length: "Wall length", opening_length: "Opening length",
  area: "Closed-shape area", room_area: "Room area", opening_area: "Opening area",
};
export type MeasurementStatus = "completed" | "partially_completed" | "requires_verification" | "failed";
export const measurementStatusLabels: Record<MeasurementStatus, string> = {
  completed: "Completed", partially_completed: "Partially completed", requires_verification: "Requires verification", failed: "Failed",
};
type Source = { page: number; text: string; textItemIndexes: number[]; location: { x: number; y: number; width: number; height: number; coordinateSystem: "PDF page space" | "DXF model space" | "Not located (text recognition)"; description?: string }; geometry?: { entityId: string; entityType: CadEntity["type"]; layer: string; points: CadPoint[]; closed: boolean } };
export type MeasurementCandidate = Source & {
  id: string; value: number; unit: (typeof REVIEW_UNITS)[number] | null;
  method: "explicit_text_annotation" | "labeled_unitless_annotation" | "ocr_text_recognition" | "dxf_dimension_entity" | "dxf_geometry_length" | "dxf_polygon_area";
  suggestedType: MeasurementType;
  confidence: "medium" | "low"; confidenceBasis: string;
  verification: "required"; verificationReasons: string[];
};
export function isLengthReviewUnit(unit: string | null): unit is (typeof LENGTH_REVIEW_UNITS)[number] {
  return LENGTH_REVIEW_UNITS.some(option => option === unit);
}
export function isAreaReviewUnit(unit: string | null): unit is (typeof AREA_REVIEW_UNITS)[number] {
  return AREA_REVIEW_UNITS.some(option => option === unit);
}
export function reviewUnitsForCandidate(candidate: MeasurementCandidate) {
  return candidate.method === "dxf_polygon_area" ? AREA_REVIEW_UNITS : LENGTH_REVIEW_UNITS;
}
export function measurementTypesForCandidate(candidate: MeasurementCandidate) {
  return candidate.method === "dxf_polygon_area" ? ["area", "room_area", "opening_area"] as const : ["length", "wall_length", "opening_length"] as const;
}
export type MeasurementExtraction = {
  version: 2; extractedAt: string; sourceChecksum: string; status: MeasurementStatus;
  candidates: MeasurementCandidate[];
  pages: { page: number; contentType: "image_based" | "mixed" | "text_or_vector" | "empty";
    vectorOperators: number; imageOperators: number; scaleEvidence: Source[]; unitEvidence: Source[] }[];
  warnings: string[]; error?: string; ocr?: { model: string; pages: number[]; readings: number; error?: string };
};
export type OcrReading = { page: number; text: string; value: number | null; unit: string | null; kind: string; context: string; legibility: string };
const MAX_CANDIDATES = 2000;
const numeric = "(?:\\d+(?:\\.\\d+)?|\\.\\d+)";
const amount = "(?:\\d+\\s+\\d+\\/\\d+|\\d+\\/\\d+|" + numeric + ")";
const metric = new RegExp(`(?<![\\w.,/+-])(${numeric})\\s*(mm|cm|m|ft|in)\\b(?![²³]|\\s*\\^\\s*[23])`, "gi");
const imperial = new RegExp(`(?<![\\w.,/+-])(${amount})\\s*(['′]|[\"″])(?:\\s*-?\\s*(${amount})\\s*[\"″])?`, "g");
const unitless = new RegExp(`\\b(?:length|width|height|depth|dimension|dim)\\s*[:=]\\s*(${numeric})(?![\\w.,/])`, "gi");
function parseAmount(raw: string): number {
  const parts = raw.trim().split(/\s+/); const fraction = parts.at(-1) ?? "";
  if (!fraction.includes("/")) return Number(raw);
  const [top, bottom] = fraction.split("/").map(Number);
  if (top === undefined || bottom === undefined || bottom === 0) return NaN;
  return (parts.length > 1 ? Number(parts[0]) : 0) + top / bottom;
}
function groups(items: TextEvidence[]): { text: string; indexes: number[] }[] {
  const result: { text: string; indexes: number[] }[] = [];
  items.forEach((item, index) => {
    if (!item.text.trim()) return;
    const group = result.at(-1); const lastIndex = group?.indexes.at(-1);
    const last = lastIndex === undefined ? undefined : items[lastIndex];
    const gap = last ? item.x - (last.x + last.width) : Infinity;
    const nearby = last && Math.abs(item.y - last.y) <= 2 && gap >= -2 && gap <= Math.max(12, Math.abs(last.height) * 2);
    if (group && nearby) { group.text += ` ${item.text}`; group.indexes.push(index); }
    else result.push({ text: item.text, indexes: [index] });
  });
  return result;
}
function source(page: number, text: string, indexes: number[], items: TextEvidence[], coordinateSystem: Source["location"]["coordinateSystem"] = "PDF page space"): Source {
  const selected = indexes.flatMap(i => items[i] ? [items[i]] : []);
  const x = Math.min(...selected.map(i => i.x)); const y = Math.min(...selected.map(i => i.y));
  return { page, text, textItemIndexes: indexes, location: { x, y,
    width: Math.max(...selected.map(i => i.x + Math.abs(i.width))) - x,
    height: Math.max(...selected.map(i => i.y + Math.abs(i.height))) - y, coordinateSystem } };
}
export function extractMeasurements(inspection: PdfInspection, sourceChecksum: string): MeasurementExtraction {
  const candidates: MeasurementCandidate[] = []; let capped = false;
  const pages: MeasurementExtraction["pages"] = [];
  for (const page of inspection.pages) {
    const hasText = page.textItems.some(i => i.text.trim());
    const result: MeasurementExtraction["pages"][number] = { page: page.page,
      contentType: page.imageOperators > 0 ? (hasText || page.vectorOperators > 0 ? "mixed" : "image_based") : (hasText || page.vectorOperators > 0 ? "text_or_vector" : "empty"),
      vectorOperators: page.vectorOperators, imageOperators: page.imageOperators, scaleEvidence: [], unitEvidence: [] };
    for (const group of groups(page.textItems)) {
      const evidence = (text: string) => source(page.page, text, group.indexes, page.textItems, inspection.format === "dxf" ? "DXF model space" : "PDF page space");
      for (const match of group.text.matchAll(/\bscale\s*[:=]?\s*(?:\d+(?:\.\d+)?\s*:\s*\d+(?:\.\d+)?|[^\n]{0,45}?["″]\s*=\s*[^\n]{1,20}?['′])|\bnot\s+to\s+scale\b|\bN\.?T\.?S\.?\b/gi)) result.scaleEvidence.push(evidence(match[0]));
      for (const match of group.text.matchAll(/\b(?:all\s+)?(?:dimensions|units|measurements)\s*(?:are\s*)?(?:in|[:=])\s*(?:millimet(?:er|re)s?|centimet(?:er|re)s?|met(?:er|re)s?|millimeters|mm|cm|m|feet|ft|inches|in)\b/gi)) result.unitEvidence.push(evidence(match[0]));
      const occupied: { start: number; end: number }[] = [];
      const add = (raw: string, start: number, value: number, unit: MeasurementCandidate["unit"], method: MeasurementCandidate["method"]) => {
        if (!Number.isFinite(value) || value <= 0) return;
        if (candidates.length >= MAX_CANDIDATES) { capped = true; return; }
        occupied.push({ start, end: start + raw.length });
        candidates.push({ ...evidence(raw), id: `p${page.page}-m${candidates.length + 1}`, value, unit, method, suggestedType: "length",
          confidence: unit && group.indexes.length === 1 ? "medium" : "low",
          confidenceBasis: "Text parsing confidence only; no engineering accuracy or drawing-element association established.",
          verification: "required", verificationReasons: ["Drawing scale has not been human-verified.", "Annotation meaning and associated drawing element require review.", ...(unit ? [] : ["Measurement unit is missing; page unit notes are not applied automatically."])] });
      };
      for (const m of group.text.matchAll(metric)) {
        // Reject suffixes of ambiguous grouped/decimal-comma numbers and area/volume annotations.
        const before = group.text.slice(Math.max(0, m.index - 3), m.index);
        if (/\d[, ]\s*$/.test(before) || /\d[,]/.test(m[0])) continue;
        add(m[0], m.index, Number(m[1]), m[2]?.toLowerCase() as MeasurementCandidate["unit"], "explicit_text_annotation");
      }
      for (const m of group.text.matchAll(imperial)) {
        const feet = m[2] === "'" || m[2] === "′";
        const value = parseAmount(m[1] ?? "") + (feet && m[3] ? parseAmount(m[3]) / 12 : 0);
        add(m[0], m.index, value, feet ? "ft" : "in", "explicit_text_annotation");
      }
      for (const m of group.text.matchAll(unitless)) {
        if (occupied.some(o => o.start < m.index + m[0].length && o.end > m.index)) continue;
        add(m[0], m.index, Number(m[1]), null, "labeled_unitless_annotation");
      }
    }
    pages.push(result);
  }
  let duplicateGeometry = 0;
  let curvedGeometry = 0;
  if (inspection.format === "dxf" && inspection.cad) {
    for (const dimension of inspection.cad.dimensions) {
      const explicitText = dimension.text.trim();
      if ((explicitText && explicitText !== "<>") || dimension.value === null) continue;
      if (candidates.length >= MAX_CANDIDATES) { capped = true; break; }
      const unit = inspection.cad.units;
      candidates.push({
        id: `p1-dxf-d${candidates.length + 1}`, page: 1,
        text: `DXF DIMENSION ${dimension.id}: ${dimension.value}${unit ? ` ${unit}` : " drawing units"}`,
        textItemIndexes: [], location: { x: dimension.location.x, y: dimension.location.y, width: 0, height: 0, coordinateSystem: "DXF model space", description: `Layer ${dimension.layer}` },
        value: dimension.value, unit, method: "dxf_dimension_entity", suggestedType: "length", confidence: "low",
        confidenceBasis: "Read from the DXF DIMENSION actualMeasurement field; drawing-unit interpretation and element association require review.",
        verification: "required", verificationReasons: ["Confirm the dimension against the associated DXF geometry.", ...(unit ? ["Confirm the DXF $INSUNITS declaration before approval."] : ["Measurement unit is missing; choose it during review."])],
      });
    }
    const geometry = dxfGeometryCandidates(inspection.cad, inspection.pages[0]?.textItems ?? [], candidates.length + 1, MAX_CANDIDATES - candidates.length);
    candidates.push(...geometry.candidates);
    duplicateGeometry = geometry.duplicates;
    curvedGeometry = geometry.curved;
    capped ||= geometry.capped;
  }
  const unsupported = inspection.format === "dxf"
    ? (inspection.cad?.entities.length ?? 0) > 0 && candidates.length === 0
    : pages.some(p => p.imageOperators > 0 || (p.vectorOperators > 0 && !inspection.pages.find(i => i.page === p.page)?.textItems.some(i => i.text.trim())));
  const warnings = inspection.format === "dxf" ? [
    "All DXF candidates are unverified. Check text, DIMENSION values and geometry against the drawing before approval.",
    "LINE and open polyline lengths and closed straight-segment polygon areas are calculated in declared DXF units. Measurement types are suggestions only.",
    ...(duplicateGeometry ? [`${duplicateGeometry} exact duplicate geometr${duplicateGeometry === 1 ? "y was" : "ies were"} omitted; overlapping non-identical geometry was retained.`] : []),
    ...(curvedGeometry ? [`${curvedGeometry} curved geometr${curvedGeometry === 1 ? "y was" : "ies were"} not measured; curved segments require separate verification.`] : []),
    ...(inspection.cad?.truncated ? ["DXF extraction reached its limits; results are partial."] : []),
    ...(capped ? ["Candidate limit reached; only the first 2000 candidates were retained."] : []),
    ...(!candidates.length ? ["No supported written dimensions, DIMENSION values or measurable straight-segment geometry found."] : []),
  ] : ["All candidates are unverified; no geometry-derived construction lengths were calculated.", "Locations bound contributing text items in PDF page space, not construction coordinates; rotated text needs visual review.",
    ...(unsupported ? ["Image content or geometry without text remains unmeasured. OCR and geometric measurement are not included."] : []),
    ...(capped ? ["Candidate limit reached; only the first 2000 candidates were retained."] : []),
    ...(!candidates.length ? ["No supported written measurements found. This does not establish that the drawing has no dimensions."] : [])];
  return { version: MEASUREMENT_VERSION, extractedAt: new Date().toISOString(), sourceChecksum,
    status: candidates.length ? (unsupported || capped || inspection.cad?.truncated ? "partially_completed" : "requires_verification") : (unsupported ? "requires_verification" : "completed"), candidates, pages, warnings };
}
const LENGTH_UNITS = new Set<string>(REVIEW_UNITS);
/** Adds text-recognition readings from image-based pages as unverified, low-confidence candidates. */
export function withOcrReadings(extraction: MeasurementExtraction, ocr: { model: string; pages: number[]; readings: OcrReading[] } | { pages: number[]; error: string }): MeasurementExtraction {
  if ("error" in ocr) {
    return { ...extraction, status: extraction.candidates.length ? "partially_completed" : "failed", error: ocr.error,
      ocr: { model: "", pages: ocr.pages, readings: 0, error: ocr.error }, warnings: [...extraction.warnings, ocr.error] };
  }
  const candidates = [...extraction.candidates];
  const pages = extraction.pages.map(p => ({ ...p, scaleEvidence: [...p.scaleEvidence], unitEvidence: [...p.unitEvidence] }));
  let used = 0;
  for (const r of ocr.readings) {
    const page = pages.find(p => p.page === r.page);
    const text = typeof r.text === "string" ? r.text.trim().slice(0, 200) : "";
    if (!page || !ocr.pages.includes(r.page) || !text) continue;
    const src: Source = { page: r.page, text, textItemIndexes: [], location: { x: 0, y: 0, width: 0, height: 0, coordinateSystem: "Not located (text recognition)", description: String(r.context ?? "").slice(0, 200) } };
    if (r.kind === "scale") { page.scaleEvidence.push(src); used++; continue; }
    if (r.kind === "unit_note") { page.unitEvidence.push(src); used++; continue; }
    if (typeof r.value !== "number" || !Number.isFinite(r.value) || r.value <= 0 || candidates.length >= MAX_CANDIDATES) continue;
    const unit = r.unit && LENGTH_UNITS.has(r.unit) ? r.unit as MeasurementCandidate["unit"] : null;
    candidates.push({ ...src, id: `p${r.page}-ocr${candidates.length + 1}`, value: r.value, unit, method: "ocr_text_recognition", suggestedType: r.kind === "area" ? "area" : "length", confidence: "low",
      confidenceBasis: `Read by AI text recognition (${ocr.model}) from a scanned page; legibility reported as ${r.legibility}. Check against the drawing.`,
      verification: "required", verificationReasons: ["Read from an image by text recognition; the value may be misread.", "Drawing scale has not been human-verified.", "Annotation meaning and associated drawing element require review.",
        ...(r.kind === "area" ? ["Printed as an area; confirm how it should be used before approval."] : []),
        ...(r.kind === "room_dimensions" ? ["Room dimension string; only the first number was taken as the value."] : []),
        ...(unit ? [] : ["Measurement unit is missing; choose it during review."])] });
    used++;
  }
  const added = candidates.length - extraction.candidates.length;
  const warnings = [...extraction.warnings.filter(w => !w.startsWith("Image content") && !(added && w.startsWith("No supported written"))),
    `Scanned pages ${ocr.pages.join(", ")} were read by AI text recognition: ${added} candidate(s) from ${ocr.readings.length} reading(s). Recognised text has no page coordinates and must be checked against the drawing.`];
  return { ...extraction, candidates, pages, warnings, ocr: { model: ocr.model, pages: ocr.pages, readings: used },
    status: "requires_verification" };
}
