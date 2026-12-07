import DxfParser, { type IEntity, type IPoint } from "dxf-parser";
import { annotationCandidates, type CadDimension, type CadEntity, type CadInspection, type CadPoint, type PdfInspection, type TextEvidence } from "./drawings";

const MAX_GEOMETRY_ENTITIES = 5000;
const MAX_GEOMETRY_POINTS = 50_000;
const MAX_TEXT_ITEMS = 2000;
const MAX_DIMENSIONS = 2000;
const INSUNITS: Record<number, CadInspection["units"]> = { 1: "in", 2: "ft", 4: "mm", 5: "cm", 6: "m" };
const UNIT_LABELS: Record<number, string> = { 1: "inches", 2: "feet", 4: "millimeters", 5: "centimeters", 6: "meters" };

type Entity = IEntity & {
  vertices?: (IPoint & { bulge?: number })[];
  shape?: boolean;
  startPoint?: IPoint;
  position?: IPoint;
  textHeight?: number;
  height?: number;
  text?: string;
  middleOfText?: IPoint;
  anchorPoint?: IPoint;
  actualMeasurement?: number;
};

function point(value: IPoint | undefined): CadPoint | null {
  return value && Number.isFinite(value.x) && Number.isFinite(value.y) ? { x: value.x, y: value.y } : null;
}

function cleanText(value: unknown): string {
  return typeof value === "string" ? value.replace(/\\P/g, " ").replace(/[{}]/g, "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "").trim().slice(0, 2000) : "";
}

export function inspectDxf(bytes: Uint8Array): PdfInspection {
  const source = new TextDecoder().decode(bytes);
  const parsed = new DxfParser().parseSync(source);
  if (!parsed) throw new Error("DXF inspection could not parse this drawing. Export a new ASCII DXF and try again.");

  const unitCode = typeof parsed.header?.["$INSUNITS"] === "number" ? parsed.header["$INSUNITS"] : null;
  const units = unitCode === null ? null : INSUNITS[unitCode] ?? null;
  const sourceEntities = (parsed.entities ?? []) as Entity[];
  const entities: CadEntity[] = [];
  const dimensions: CadDimension[] = [];
  const textItems: TextEvidence[] = [];
  const unsupported = new Set<string>();
  let pointsRetained = 0;
  let truncated = false;
  let supportedGeometryCount = 0;

  for (const entity of sourceEntities) {
    const layer = entity.layer || "0";
    if (entity.type === "LINE" || entity.type === "LWPOLYLINE" || entity.type === "POLYLINE") {
      supportedGeometryCount++;
      const sourcePoints = (entity.vertices ?? []).map(point).filter((item): item is CadPoint => item !== null);
      if (entities.length >= MAX_GEOMETRY_ENTITIES || pointsRetained >= MAX_GEOMETRY_POINTS) { truncated = true; continue; }
      const remaining = MAX_GEOMETRY_POINTS - pointsRetained;
      if (sourcePoints.length > remaining) truncated = true;
      const points = sourcePoints.slice(0, remaining);
      if (!points.length) continue;
      entities.push({ id: String(entity.handle ?? entities.length + 1), type: entity.type, layer, points, closed: entity.type !== "LINE" && entity.shape === true, curved: (entity.vertices ?? []).some(vertex => typeof vertex.bulge === "number" && vertex.bulge !== 0) });
      pointsRetained += points.length;
      continue;
    }

    if (entity.type === "DIMENSION") {
      if (dimensions.length >= MAX_DIMENSIONS) { truncated = true; continue; }
      const location = point(entity.middleOfText) ?? point(entity.anchorPoint) ?? { x: 0, y: 0 };
      const value = typeof entity.actualMeasurement === "number" && Number.isFinite(entity.actualMeasurement) && entity.actualMeasurement > 0 ? entity.actualMeasurement : null;
      const text = cleanText(entity.text);
      dimensions.push({ id: String(entity.handle ?? dimensions.length + 1), layer, text, value, location });
      if (text && text !== "<>" && textItems.length < MAX_TEXT_ITEMS) {
        const height = entity.textHeight ?? 1;
        textItems.push({ text, x: location.x, y: location.y, width: Math.max(height, text.length * height * 0.6), height });
      } else if (text && text !== "<>") truncated = true;
      continue;
    }

    if (entity.type === "TEXT" || entity.type === "MTEXT") {
      const text = cleanText(entity.text);
      const location = point(entity.startPoint) ?? point(entity.position);
      if (text && location && textItems.length < MAX_TEXT_ITEMS) {
        const height = entity.textHeight ?? entity.height ?? 1;
        textItems.push({ text, x: location.x, y: location.y, width: Math.max(height, text.length * height * 0.6), height });
      } else if (text) truncated = true;
      continue;
    }
    unsupported.add(entity.type);
  }

  const allPoints = [...entities.flatMap(entity => entity.points), ...dimensions.map(dimension => dimension.location)];
  const bounds = allPoints.length ? allPoints.reduce((result, item) => ({
    minX: Math.min(result.minX, item.x), minY: Math.min(result.minY, item.y),
    maxX: Math.max(result.maxX, item.x), maxY: Math.max(result.maxY, item.y),
  }), { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }) : null;
  const layers = [...new Set([...Object.keys(parsed.tables?.layer?.layers ?? {}), ...sourceEntities.map(entity => entity.layer || "0")])].sort();
  const cad: CadInspection = { units, unitCode, layers, entities, dimensions, unsupportedEntityTypes: [...unsupported].sort(), bounds, truncated };
  const warnings = [
    "DXF model-space geometry and written dimensions are evidence only; every measurement requires human review.",
    ...(units ? [`DXF $INSUNITS declares ${UNIT_LABELS[unitCode ?? 0] ?? units}. Confirm this unit before approving measurements.`] : ["DXF units are missing or unsupported. Add the unit manually during measurement review."]),
    ...(unsupported.size ? [`Preview supports LINE, LWPOLYLINE and POLYLINE. Not rendered: ${[...unsupported].sort().join(", ")}. Blocks are not expanded and curved polyline segments are shown as straight chords.`] : ["Blocks are not expanded and curved polyline segments are shown as straight chords."]),
    ...(truncated ? ["DXF inspection limits were reached; some preview geometry or text was omitted. Split the drawing and inspect the omitted content separately."] : []),
  ];
  return {
    version: 1, format: "dxf", inspectedAt: new Date().toISOString(), pageCount: 1, measurementStatus: "unverified", cad, warnings,
    pages: [{ page: 1, textItems, vectorOperators: supportedGeometryCount, imageOperators: 0, annotationCandidates: annotationCandidates(textItems.map(item => item.text).join(" ")) }],
  };
}
