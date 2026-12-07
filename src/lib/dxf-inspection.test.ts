// @vitest-environment node
import { describe, expect, it } from "vitest";
import { inspectDxf } from "./dxf-inspection.server";
import { extractMeasurements } from "./measurements";
import { approvedMeasurements, effectiveMeasurement, effectiveMeasurementType, encodeReviewNote, type ReviewEvent } from "./measurement-review";
import { calculateQuantity, type CatalogMeasurement } from "./takeoff";
import { DWG_CONVERSION_MESSAGE, validateDrawing } from "./drawings";

const DXF = `0
SECTION
2
HEADER
9
$INSUNITS
70
4
0
ENDSEC
0
SECTION
2
ENTITIES
0
LINE
5
10
8
WALLS
10
0
20
0
30
0
11
5000
21
0
31
0
0
LWPOLYLINE
5
11
8
ROOMS
90
4
70
1
10
0
20
0
10
5000
20
0
10
5000
20
4000
10
0
20
4000
0
TEXT
5
12
8
NOTES
10
100
20
100
40
200
1
Wall 5000 mm
0
DIMENSION
5
13
8
DIMS
11
2500
21
2000
42
4000
1
<>
0
ENDSEC
0
EOF
`;

const OPEN_POLYLINES = `0
SECTION
2
HEADER
9
$INSUNITS
70
6
0
ENDSEC
0
SECTION
2
ENTITIES
0
LWPOLYLINE
5
20
8
WALLS
90
3
70
0
10
0
20
0
10
3
20
4
10
6
20
4
0
LWPOLYLINE
5
21
8
WALLS
90
3
70
0
10
6
20
4
10
3
20
4
10
0
20
0
0
ENDSEC
0
EOF
`;

function approval(candidateId: string): ReviewEvent {
  return { document_id: "doc-1", candidate_id: candidateId, source_checksum: "dxf-checksum", action: "approved", corrected_value: null, corrected_unit: null, actor_id: "user-1", created_at: "2026-01-01T00:00:01.000Z" };
}

function catalogMeasurement(candidateId: string, extraction: ReturnType<typeof extractMeasurements>): CatalogMeasurement {
  const measurement = approvedMeasurements(extraction, [approval(candidateId)]).find(item => item.candidateId === candidateId);
  if (!measurement) throw new Error("Expected an approved measurement");
  return { ...measurement, documentId: "doc-1", fileName: "plan.dxf" };
}

describe("native CAD drawing support", () => {
  it("calculates polygon area and line length while preserving the 5 m review-to-Takeoff flow", () => {
    const bytes = new TextEncoder().encode(DXF);
    expect(validateDrawing(bytes, "plan.dxf")).toBe("dxf");
    const inspection = inspectDxf(bytes);
    expect(inspection.cad?.units).toBe("mm");
    expect(inspection.cad?.layers).toEqual(["DIMS", "NOTES", "ROOMS", "WALLS"]);
    expect(inspection.cad?.entities).toHaveLength(2);
    expect(inspection.cad?.entities[1]?.closed).toBe(true);
    expect(inspection.cad?.dimensions[0]?.value).toBe(4000);
    const extraction = extractMeasurements(inspection, "dxf-checksum");
    expect(extraction.candidates.map(candidate => candidate.value).sort((a, b) => a - b)).toEqual([4000, 5000, 5000, 20000000]);
    expect(extraction.candidates.every(candidate => candidate.verification === "required")).toBe(true);
    expect(extraction.candidates.every(candidate => candidate.location.coordinateSystem === "DXF model space")).toBe(true);

    const line = extraction.candidates.find(candidate => candidate.method === "dxf_geometry_length");
    const area = extraction.candidates.find(candidate => candidate.method === "dxf_polygon_area");
    expect(line).toMatchObject({ value: 5000, unit: "mm", suggestedType: "wall_length" });
    expect(area).toMatchObject({ value: 20000000, unit: "mm2", suggestedType: "room_area" });
    expect(area?.geometry).toMatchObject({ entityId: "11", entityType: "LWPOLYLINE", layer: "ROOMS", closed: true });
    expect(calculateQuantity({ method: "individual", unit: "m", factor: null }, [catalogMeasurement(line!.id, extraction)])).toBe(5);
    expect(calculateQuantity({ method: "individual", unit: "m2", factor: null }, [catalogMeasurement(area!.id, extraction)])).toBe(20);
    expect(approvedMeasurements(extraction, [])).toEqual([]);
  });

  it("sums open polyline segments and removes only exact reversed duplicates", () => {
    const inspection = inspectDxf(new TextEncoder().encode(OPEN_POLYLINES));
    const extraction = extractMeasurements(inspection, "dxf-checksum");
    const geometry = extraction.candidates.filter(candidate => candidate.method === "dxf_geometry_length");
    expect(geometry).toHaveLength(1);
    expect(geometry[0]).toMatchObject({ value: 8, unit: "m", suggestedType: "wall_length", verification: "required" });
    expect(geometry[0]?.geometry?.entityId).toBe("20");
    expect(extraction.warnings.some(warning => warning.includes("1 exact duplicate geometry was omitted"))).toBe(true);

    const withoutUnits = inspectDxf(new TextEncoder().encode(OPEN_POLYLINES.replace("70\n6", "70\n0")));
    expect(extractMeasurements(withoutUnits, "dxf-checksum").candidates[0]?.unit).toBeNull();
  });

  it("keeps corrected area and classification separate from the original pending evidence", () => {
    const extraction = extractMeasurements(inspectDxf(new TextEncoder().encode(DXF)), "dxf-checksum");
    const area = extraction.candidates.find(candidate => candidate.method === "dxf_polygon_area")!;
    const event = { ...approval(area.id), note: encodeReviewNote(undefined, { value: 21, unit: "m2", measurementType: "opening_area" }) };
    expect(effectiveMeasurement(area, event)).toEqual({ value: 21, unit: "m2" });
    expect(effectiveMeasurementType(area, event)).toBe("opening_area");
    expect(area).toMatchObject({ value: 20000000, unit: "mm2", suggestedType: "room_area", verification: "required" });
  });

  it("accepts DWG storage validation but keeps conversion guidance explicit", () => {
    const bytes = new TextEncoder().encode("AC1032\0binary-dwg");
    expect(validateDrawing(bytes, "plan.dwg")).toBe("dwg");
    expect(DWG_CONVERSION_MESSAGE).toContain("no measurements were extracted");
  });

  it("rejects spoofed DXF content", () => {
    expect(() => validateDrawing(new TextEncoder().encode("not a drawing"), "plan.dxf")).toThrow("ASCII DXF");
  });
});
