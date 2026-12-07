import type { CadEntity, CadInspection, CadPoint, TextEvidence } from "./drawings";
import type { MeasurementCandidate } from "./measurements";

const OPENING = /\b(?:doors?|windows?|openings?|glazing)\b/i;
const WALL = /\b(?:walls?|partitions?)\b/i;
const ROOM = /\b(?:rooms?|bedrooms?|kitchens?|bathrooms?|baths?|living|offices?|halls?|lobbies)\b/i;

function round(value: number) {
  return Math.round(value * 1e6) / 1e6;
}

export function polygonArea(points: CadPoint[]): number {
  if (points.length < 3) return 0;
  let twiceArea = 0;
  for (let index = 0; index < points.length; index++) {
    const current = points[index]!;
    const next = points[(index + 1) % points.length]!;
    twiceArea += current.x * next.y - next.x * current.y;
  }
  return Math.abs(twiceArea) / 2;
}

export function polylineLength(points: CadPoint[]): number {
  let length = 0;
  for (let index = 1; index < points.length; index++) {
    const previous = points[index - 1]!;
    const current = points[index]!;
    length += Math.hypot(current.x - previous.x, current.y - previous.y);
  }
  return length;
}

function withoutRepeatedClosure(points: CadPoint[], closed: boolean) {
  if (!closed || points.length < 2) return points;
  const first = points[0]!;
  const last = points.at(-1)!;
  return first.x === last.x && first.y === last.y ? points.slice(0, -1) : points;
}

function pointKey(point: CadPoint) {
  return `${Object.is(point.x, -0) ? 0 : point.x},${Object.is(point.y, -0) ? 0 : point.y}`;
}

function canonicalGeometry(entity: CadEntity) {
  const points = withoutRepeatedClosure(entity.points, entity.closed);
  const forward = points.map(pointKey);
  const backward = [...forward].reverse();
  if (!entity.closed) return forward.join(";") < backward.join(";") ? forward.join(";") : backward.join(";");
  const sequences = [forward, backward].flatMap(sequence => sequence.map((_, index) => [...sequence.slice(index), ...sequence.slice(0, index)].join(";")));
  return sequences.sort()[0] ?? "";
}

function pointInPolygon(point: CadPoint, polygon: CadPoint[]) {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
    const a = polygon[index]!;
    const b = polygon[previous]!;
    if ((a.y > point.y) !== (b.y > point.y) && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function classificationEvidence(entity: CadEntity, textItems: TextEvidence[]) {
  const points = withoutRepeatedClosure(entity.points, entity.closed);
  const xs = points.map(item => item.x);
  const ys = points.map(item => item.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  return textItems.filter(item => {
    if (!OPENING.test(item.text) && !WALL.test(item.text) && !ROOM.test(item.text)) return false;
    if (entity.closed) return pointInPolygon(item, points);
    const margin = Math.max(item.height * 2, 1);
    return item.x >= minX - margin && item.x <= maxX + margin && item.y >= minY - margin && item.y <= maxY + margin;
  }).slice(0, 3);
}

function suggestedType(entity: CadEntity, annotations: TextEvidence[]): MeasurementCandidate["suggestedType"] {
  const evidence = [entity.layer, ...annotations.map(item => item.text)].join(" ");
  if (entity.closed) return OPENING.test(evidence) ? "opening_area" : ROOM.test(evidence) ? "room_area" : "area";
  return OPENING.test(evidence) ? "opening_length" : WALL.test(evidence) ? "wall_length" : "length";
}

function bounds(points: CadPoint[]) {
  const xs = points.map(item => item.x);
  const ys = points.map(item => item.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

export function dxfGeometryCandidates(cad: CadInspection, textItems: TextEvidence[], firstIndex: number, limit: number) {
  const candidates: MeasurementCandidate[] = [];
  const seen = new Set<string>();
  let duplicates = 0;
  let curved = 0;
  let capped = false;

  for (const entity of cad.entities) {
    if (entity.curved) { curved++; continue; }
    const points = withoutRepeatedClosure(entity.points, entity.closed);
    const rawValue = entity.closed ? polygonArea(points) : polylineLength(points);
    if (!Number.isFinite(rawValue) || rawValue <= 0 || (entity.closed && points.length < 3) || (!entity.closed && points.length < 2)) continue;
    const key = `${entity.closed ? "area" : "length"}|${entity.layer}|${canonicalGeometry(entity)}`;
    if (seen.has(key)) { duplicates++; continue; }
    seen.add(key);
    if (candidates.length >= limit) { capped = true; break; }

    const annotations = classificationEvidence(entity, textItems);
    const type = suggestedType(entity, annotations);
    const value = round(rawValue);
    const unit = entity.closed ? (cad.units ? `${cad.units}2` as MeasurementCandidate["unit"] : null) : cad.units;
    const entityEvidence = `Entity ${entity.id} (${entity.type}) · Layer ${entity.layer}`;
    const annotationEvidence = annotations.length ? ` · Classification text: ${annotations.map(item => item.text).join(" | ")}` : "";
    candidates.push({
      id: `p1-dxf-g${firstIndex + candidates.length}`,
      page: 1,
      text: `DXF ${entity.type} ${entity.id} on ${entity.layer}: ${value}${unit ? ` ${unit}` : " drawing units"}`,
      textItemIndexes: [],
      location: { ...bounds(points), coordinateSystem: "DXF model space", description: `${entityEvidence}${annotationEvidence}` },
      geometry: { entityId: entity.id, entityType: entity.type, layer: entity.layer, points: entity.points, closed: entity.closed },
      value,
      unit,
      method: entity.closed ? "dxf_polygon_area" : "dxf_geometry_length",
      suggestedType: type,
      confidence: "low",
      confidenceBasis: `Calculated from exact straight-segment ${entity.closed ? "polygon area" : "geometry length"}; declared units, classification and construction meaning require review.`,
      verification: "required",
      verificationReasons: [
        "Confirm the extracted geometry and suggested measurement type against the drawing.",
        ...(unit ? ["Confirm the DXF $INSUNITS declaration before approval."] : ["Measurement unit is missing; choose it during review."]),
      ],
    });
  }
  return { candidates, duplicates, curved, capped };
}
