// @vitest-environment node
import { describe, expect, it } from "vitest";
import { inspectDxf } from "./dxf-inspection.server";
import { extractMeasurements } from "./measurements";
import { approvedMeasurements } from "./measurement-review";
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

describe("native CAD drawing support", () => {
  it("parses DXF lines, closed shapes, layers, units and pending dimension evidence", () => {
    const bytes = new TextEncoder().encode(DXF);
    expect(validateDrawing(bytes, "plan.dxf")).toBe("dxf");
    const inspection = inspectDxf(bytes);
    expect(inspection.cad?.units).toBe("mm");
    expect(inspection.cad?.layers).toEqual(["DIMS", "NOTES", "ROOMS", "WALLS"]);
    expect(inspection.cad?.entities).toHaveLength(2);
    expect(inspection.cad?.entities[1]?.closed).toBe(true);
    expect(inspection.cad?.dimensions[0]?.value).toBe(4000);
    const extraction = extractMeasurements(inspection, "dxf-checksum");
    expect(extraction.candidates.map(candidate => candidate.value).sort((a, b) => a - b)).toEqual([4000, 5000]);
    expect(extraction.candidates.every(candidate => candidate.verification === "required")).toBe(true);
    expect(extraction.candidates.every(candidate => candidate.unit === "mm")).toBe(true);
    expect(extraction.candidates.every(candidate => candidate.location.coordinateSystem === "DXF model space")).toBe(true);
    expect(approvedMeasurements(extraction, [])).toEqual([]);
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
