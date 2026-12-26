export const MAX_PDF_BYTES = 20 * 1024 * 1024;
export const MAX_DRAWING_BYTES = MAX_PDF_BYTES;
export const MAX_IFC_BYTES = 20 * 1024 * 1024;
export const MAX_PDF_PAGES = 50;
export const DWG_CONVERSION_MESSAGE = "DWG inspection is not available in this app. Convert the drawing to ASCII DXF in AutoCAD or another CAD editor, then upload the DXF. The original DWG remains stored; no measurements were extracted.";
export const IFC_VIEWER_MESSAGE = "IFC models open in the 3D Viewer. Use Open in 3D to inspect geometry, elements, and quantities.";
export type DrawingFormat = "pdf" | "dxf" | "dwg" | "ifc";
export type TextEvidence = { text: string; x: number; y: number; width: number; height: number };
export type PageInspection = { page: number; textItems: TextEvidence[]; vectorOperators: number; imageOperators: number; annotationCandidates: string[] };
export type CadPoint = { x: number; y: number };
export type CadEntity = { id: string; type: "LINE" | "LWPOLYLINE" | "POLYLINE"; layer: string; points: CadPoint[]; closed: boolean; curved: boolean };
export type CadDimension = { id: string; layer: string; text: string; value: number | null; location: CadPoint };
export type CadInspection = {
  units: "mm" | "cm" | "m" | "ft" | "in" | null;
  unitCode: number | null;
  layers: string[];
  entities: CadEntity[];
  dimensions: CadDimension[];
  unsupportedEntityTypes: string[];
  bounds: { minX: number; minY: number; maxX: number; maxY: number } | null;
  truncated: boolean;
};
export type PdfInspection = { version: 1; inspectedAt: string; pageCount: number; pages: PageInspection[]; measurementStatus: "unverified"; warnings: string[]; format?: "pdf" | "dxf"; cad?: CadInspection };

export function isIfcFileName(name: string): boolean {
  return name.toLowerCase().endsWith(".ifc");
}

export function drawingFormat(name: string): DrawingFormat {
  const extension = name.toLowerCase().match(/\.([^.]+)$/)?.[1];
  if (extension === "pdf" || extension === "dxf" || extension === "dwg" || extension === "ifc") return extension;
  throw new Error("Select a PDF, DXF, DWG or IFC drawing.");
}

export function validatePdf(bytes: Uint8Array, name: string) {
  if (!name.toLowerCase().endsWith(".pdf")) throw new Error("Only PDF drawings are supported by this PDF validator.");
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_PDF_BYTES) throw new Error("PDF files must be nonempty and no larger than 20 MiB.");
  if (new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") throw new Error("The file does not have a valid PDF signature.");
}

export function validateDrawing(bytes: Uint8Array, name: string): DrawingFormat {
  const format = drawingFormat(name);
  if (format === "pdf") { validatePdf(bytes, name); return format; }
  if (format === "ifc") {
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_IFC_BYTES) throw new Error("IFC files must be nonempty and no larger than 20 MiB.");
    const header = new TextDecoder().decode(bytes.subarray(0, 1024)).replace(/^\uFEFF/, "");
    if (!/^\s*ISO-10303-21\s*;/i.test(header)) throw new Error("The file does not have a valid IFC header.");
    return format;
  }
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_DRAWING_BYTES) throw new Error(`${format.toUpperCase()} files must be nonempty and no larger than 20 MiB.`);
  if (format === "dwg") {
    if (!/^AC10\d\d$/.test(new TextDecoder().decode(bytes.subarray(0, 6)))) throw new Error("The file does not have a valid DWG signature.");
    return format;
  }
  const text = new TextDecoder().decode(bytes);
  if (text.includes("\0") || !/\bENTITIES\b/.test(text) || !/\bEOF\b/.test(text)) throw new Error("The file is not a readable ASCII DXF drawing. Export it as ASCII DXF and try again.");
  return format;
}

export function annotationCandidates(text: string): string[] {
  // Printed annotations are evidence only, not interpreted dimensions or scale.
  return [...new Set(text.match(/\b(?:scale\s*[:=]?\s*\d+\s*:\s*\d+|\d+(?:\.\d+)?\s*(?:mm|cm|m|ft|in)\b|\d+\s*['′]\s*(?:\d+\s*["″])?)/gi) ?? [])].slice(0, 100);
}

export function assertDrawingAccess(document: { org_id: string; project_id: string | null; storage_path: string; kind: string }, project: { id: string; org_id: string }) {
  if (document.org_id !== project.org_id || document.project_id !== project.id || document.kind !== "drawing" || !document.storage_path.startsWith(`${project.org_id}/${project.id}/`)) throw new Error("Drawing is not accessible in this project.");
}
