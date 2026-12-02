// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";

const { streamResponse, GatewayError } = vi.hoisted(() => ({ streamResponse: vi.fn(), GatewayError: class GatewayError extends Error { httpStatus = 402; code = "payment_required"; ids = {}; } }));
vi.mock("@lovable.dev/ai-gateway", () => ({ streamResponse, GatewayError }));
const { extractDrawing } = await import("./drawing-ocr.server");
const { inspectPdf } = await import("./pdf-inspection.server");
const { approvedMeasurements } = await import("./measurement-review");

function stream(text: string) {
  return (async function* () { yield { type: "response.output_text.delta", delta: text }; })();
}
function textPdf(content: string) {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [5 0 R] /Count 1 >>", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", `<< /Length ${content.length} >>\nstream\n${content}\nendstream`, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 4 0 R >>"];
  let out = "%PDF-1.4\n"; const offsets: number[] = [];
  objects.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${offsets.map(n => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(out);
}
const scanned = async () => new Uint8Array(await readFile(new URL("./__fixtures__/scanned-dimensions.pdf", import.meta.url)));

describe("drawing measurement extraction", () => {
  beforeEach(() => streamResponse.mockReset());

  it("reads selectable-text dimensions without text recognition", async () => {
    const bytes = textPdf("BT /F1 12 Tf 50 700 Td (Bedroom 4200 mm) Tj ET");
    const result = await extractDrawing(bytes, "plan.pdf", await inspectPdf(bytes), "c1");
    expect(streamResponse).not.toHaveBeenCalled();
    expect(result.candidates.map(c => [c.value, c.unit, c.page])).toEqual([[4200, "mm", 1]]);
    expect(result.candidates[0]?.verification).toBe("required");
  });

  it("turns scanned-page readings into pending low-confidence candidates with page evidence", async () => {
    streamResponse.mockResolvedValue(stream(JSON.stringify({ readings: [
      { page: 1, text: "5000 mm", value: 5000, unit: "mm", kind: "length", context: "top wall", legibility: "clear" },
      { page: 1, text: "Scale 1:100", value: null, unit: null, kind: "scale", context: "title block", legibility: "clear" },
      { page: 9, text: "7 m", value: 7, unit: "m", kind: "length", context: "no such page", legibility: "clear" },
    ] })));
    const bytes = await scanned();
    const result = await extractDrawing(bytes, "scan.pdf", await inspectPdf(bytes), "c2");
    expect(streamResponse).toHaveBeenCalledTimes(1);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({ page: 1, text: "5000 mm", value: 5000, unit: "mm", method: "ocr_text_recognition", confidence: "low", verification: "required" });
    expect(result.candidates[0]?.location.description).toBe("top wall");
    expect(result.pages[0]?.scaleEvidence.map(s => s.text)).toEqual(["Scale 1:100"]);
    expect(result.status).toBe("requires_verification");
    expect(approvedMeasurements(result, [])).toEqual([]);
  });

  it("reports an empty recognition result without inventing candidates", async () => {
    streamResponse.mockResolvedValue(stream(JSON.stringify({ readings: [] })));
    const bytes = await scanned();
    const result = await extractDrawing(bytes, "scan.pdf", await inspectPdf(bytes), "c3");
    expect(result.candidates).toEqual([]);
    expect(result.warnings.some(w => w.startsWith("No supported written"))).toBe(true);
    expect(result.error).toBeUndefined();
  });

  it("records a clear failure instead of silently returning zero candidates", async () => {
    streamResponse.mockImplementation(async () => { throw new GatewayError("no credits"); });
    const bytes = await scanned();
    const result = await extractDrawing(bytes, "scan.pdf", await inspectPdf(bytes), "c4");
    expect(result.status).toBe("failed");
    expect(result.error).toMatch(/AI credits/);
    expect(result.candidates).toEqual([]);
  });
});
