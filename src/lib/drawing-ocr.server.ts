import { GatewayError, streamResponse } from "@lovable.dev/ai-gateway";
import { extractMeasurements, withOcrReadings, type MeasurementExtraction, type OcrReading } from "./measurements";
import type { PdfInspection } from "./drawings";

export const OCR_MODEL = "openai/gpt-6.1-sol";

const schema = {
  type: "object", additionalProperties: false, required: ["readings"],
  properties: { readings: { type: "array", items: { type: "object", additionalProperties: false,
    required: ["page", "text", "value", "unit", "kind", "context", "legibility"],
    properties: {
      page: { type: "integer" },
      text: { type: "string" },
      value: { type: ["number", "null"] },
      unit: { type: ["string", "null"], enum: ["mm", "cm", "m", "ft", "in", "m2", "ft2", null] },
      kind: { type: "string", enum: ["length", "area", "room_dimensions", "level", "scale", "unit_note", "other"] },
      context: { type: "string" },
      legibility: { type: "string", enum: ["clear", "partial", "unclear"] },
    } } } },
} as const;

const instructions = "You transcribe printed text from construction drawings. Report ONLY text that is visibly printed on the page: dimension strings, room dimensions (e.g. 4.20 x 3.60), lengths, areas, levels, scale notes and unit notes. Copy each text exactly as printed in `text`. Set `value` to the number written (for room dimensions, the first number) and `unit` only if the unit is printed next to it or in a printed unit note; otherwise null. Never estimate, measure, scale or infer a dimension that is not written. `context` is a short description of where it appears (e.g. 'bedroom 2, top wall'). `page` is the 1-based PDF page number. Return an empty list if no such text is legible.";

export type OcrResult = { readings: OcrReading[]; model: string } | { error: string };

export async function ocrDrawingPdf(bytes: Uint8Array, fileName: string): Promise<OcrResult> {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  try {
    const stream = await streamResponse({
      model: OCR_MODEL,
      instructions,
      input: [{ role: "user", content: [
        { type: "input_file", filename: fileName.endsWith(".pdf") ? fileName : "drawing.pdf", file_data: `data:application/pdf;base64,${btoa(binary)}` },
        { type: "input_text", text: "Transcribe every printed dimension, area, level, scale and unit note on every page of this drawing." },
      ] }],
      text: { format: { type: "json_schema", name: "drawing_text_readings", schema, strict: true } },
    });
    let text = "";
    for await (const event of stream) {
      if (event.type === "response.output_text.delta") text += event.delta;
    }
    const parsed = JSON.parse(text) as { readings?: unknown };
    if (!Array.isArray(parsed.readings)) return { error: "Text recognition returned an unreadable result. Retry extraction." };
    return { readings: parsed.readings as OcrReading[], model: OCR_MODEL };
  } catch (error) {
    if (error instanceof GatewayError) {
      console.error("Drawing OCR failed", error.code, error.httpStatus, error.ids);
      if (error.httpStatus === 402) return { error: "Text recognition is paused: AI credits are exhausted. Add credits, then retry extraction." };
      if (error.httpStatus === 429) return { error: "Text recognition is busy. Wait a minute, then retry extraction." };
      return { error: "Text recognition failed for this drawing. Retry extraction." };
    }
    console.error("Drawing OCR parse failed", error);
    return { error: "Text recognition returned an unreadable result. Retry extraction." };
  }
}

/** Text-layer extraction plus AI text recognition for image-only pages. Never fabricates: OCR failures are recorded as errors. */
export async function extractDrawing(bytes: Uint8Array, fileName: string, inspection: PdfInspection, checksum: string): Promise<MeasurementExtraction> {
  const base = extractMeasurements(inspection, checksum);
  const scanned = base.pages.filter(p => p.imageOperators > 0 && !inspection.pages.find(i => i.page === p.page)?.textItems.some(t => t.text.trim())).map(p => p.page);
  if (!scanned.length) return base;
  const result = await ocrDrawingPdf(bytes, fileName);
  return withOcrReadings(base, "error" in result ? { pages: scanned, error: result.error } : { model: result.model, pages: scanned, readings: result.readings });
}
