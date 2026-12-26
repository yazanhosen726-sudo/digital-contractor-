import path from 'node:path';
import * as THREE from 'three';
import {
  IfcImporter,
  LodMode,
  ObjectClass,
  SingleThreadedFragmentsModel,
  TileRequestClass,
} from '@thatopen/fragments';
import * as WEBIFC from 'web-ifc';
import { describe, expect, it } from 'vitest';
import {
  auditSourceIfcElements,
  computeThreeStageCompleteness,
  inspectModelTileVisibility,
  isLodWireframeTile,
  registerMissingSourceClasses,
} from './ifc-completeness';

const NODE_WEB_IFC_WASM_PATH = `${path.resolve('node_modules/web-ifc')}${path.sep}`;

/**
 * Generates a deterministic IFC4X3 STEP model exercising:
 * - Multiple architectural/structural/MEP classes (walls, slabs, columns, beams, doors, windows,
 *   stair flights, railings, roofs, footings, plates, members, coverings, furniture, proxies,
 *   flow segments, flow terminals)
 * - A concrete IFC4X3 class excluded from IfcImporter's default allowlist (IFCKERB)
 * - Opening voids (IFCOPENINGELEMENT + IFCRELVOIDSELEMENT + IFCRELFILLSELEMENT)
 * - Multiple geometry representations: IfcExtrudedAreaSolid, IfcMappedItem (mirrored + shared),
 *   IfcBooleanClippingResult, IfcFacetedBrep, IfcTriangulatedFaceSet, IfcSweptDiskSolid,
 *   IfcRevolvedAreaSolid, and a non-manifold bowtie TriangulatedFaceSet
 * - A far-from-origin element (>100km away, dropped by default distanceThreshold=100000)
 * - A zero-alpha surface style (Transparency=1.0)
 */
function buildSyntheticMultiClassIfc4x3(): Uint8Array {
  let nextId = 1;
  const lines: string[] = [];
  const add = (expr: string): string => {
    const id = nextId++;
    lines.push(`#${id}=${expr};`);
    return `#${id}`;
  };

  let guidSeq = 1;
  const guid = (): string => {
    const hex = (guidSeq++).toString(16).padStart(8, '0');
    return `0TestIFC4X3_${hex}AA`.slice(0, 22);
  };

  const pt3 = (x: number, y: number, z: number) => add(`IFCCARTESIANPOINT((${x},${y},${z}))`);
  const pt2 = (x: number, y: number) => add(`IFCCARTESIANPOINT((${x},${y}))`);
  const dir3 = (x: number, y: number, z: number) => add(`IFCDIRECTION((${x},${y},${z}))`);
  const dir2 = (x: number, y: number) => add(`IFCDIRECTION((${x},${y}))`);
  const place3 = (x: number, y: number, z: number, axis?: string, ref?: string) =>
    add(`IFCAXIS2PLACEMENT3D(${pt3(x, y, z)},${axis ?? '$'},${ref ?? '$'})`);
  const place2 = (x: number, y: number) => add(`IFCAXIS2PLACEMENT2D(${pt2(x, y)},$)`);

  const origin = pt3(0, 0, 0);
  const zUp = dir3(0, 0, 1);
  const xRight = dir3(1, 0, 0);
  const wcs = add(`IFCAXIS2PLACEMENT3D(${origin},${zUp},${xRight})`);

  const lenUnit = add('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)');
  const areaUnit = add('IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.)');
  const volUnit = add('IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.)');
  const units = add(`IFCUNITASSIGNMENT((${lenUnit},${areaUnit},${volUnit}))`);

  const ctx3d = add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,${wcs},$)`);
  const bodySubCtx = add(
    `IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,${ctx3d},$,.MODEL_VIEW.,$)`,
  );

  const project = add(
    `IFCPROJECT('${guid()}',$,'Completeness Audit Project',$,$,$,$,(${ctx3d}),${units})`,
  );
  const sitePlace = add(`IFCLOCALPLACEMENT($,${place3(0, 0, 0)})`);
  const site = add(`IFCSITE('${guid()}',$,'Site',$,$,${sitePlace},$,$,.ELEMENT.,$,$,$,$,$)`);
  const bldgPlace = add(`IFCLOCALPLACEMENT(${sitePlace},${place3(0, 0, 0)})`);
  const building = add(`IFCBUILDING('${guid()}',$,'Building',$,$,${bldgPlace},$,$,.ELEMENT.,$,$,$)`);
  const storeyPlace = add(`IFCLOCALPLACEMENT(${bldgPlace},${place3(0, 0, 0)})`);
  const storey = add(
    `IFCBUILDINGSTOREY('${guid()}',$,'Level 0',$,$,${storeyPlace},$,$,.ELEMENT.,0.)`,
  );

  add(`IFCRELAGGREGATES('${guid()}',$,$,$,${project},(${site}))`);
  add(`IFCRELAGGREGATES('${guid()}',$,$,$,${site},(${building}))`);
  add(`IFCRELAGGREGATES('${guid()}',$,$,$,${building},(${storey}))`);

  // Reusable shapes
  const makeExtrudedBox = (w: number, d: number, h: number) => {
    const prof = add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,${place2(0, 0)},${w},${d})`);
    const solid = add(`IFCEXTRUDEDAREASOLID(${prof},${place3(0, 0, 0)},${zUp},${h})`);
    return add(`IFCSHAPEREPRESENTATION(${bodySubCtx},'Body','SweptSolid',(${solid}))`);
  };

  const makeBoxProdDef = (rep: string) => add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${rep}))`);
  const localPlace = (x: number, y: number, z: number) =>
    add(`IFCLOCALPLACEMENT(${storeyPlace},${place3(x, y, z)})`);

  // Surface styles including one with Transparency=1.0 (emits alpha=0 in Fragments)
  const makeStyledShape = (repItem: string, r: number, g: number, b: number, transparency = 0) => {
    const colour = add(`IFCCOLOURRGB($,${r.toFixed(2)},${g.toFixed(2)},${b.toFixed(2)})`);
    const render = add(
      `IFCSURFACESTYLERENDERING(${colour},${transparency.toFixed(2)},$,$,$,$,$,$,.NOTDEFINED.)`,
    );
    const surf = add(`IFCSURFACESTYLE($,.BOTH.,(${render}))`);
    add(`IFCSTYLEDITEM(${repItem},(${surf}),$)`);
  };

  const contained: string[] = [];
  const expectedPhysicalEntities: Array<{ type: string; name: string }> = [];
  const register = (type: string, name: string, ref: string) => {
    contained.push(ref);
    expectedPhysicalEntities.push({ type, name });
    return ref;
  };

  // 1. Standard architectural & structural extruded elements
  const standardSpecs: Array<[string, string, number, number, number, number, number, number]> = [
    ['IFCWALL', 'Wall-1', 0, 0, 0, 6, 0.25, 3],
    ['IFCWALL', 'Wall-2', 0, 6, 0, 6, 0.25, 3],
    ['IFCSLAB', 'Slab-Ground', 0, 3, -0.25, 8, 8, 0.25],
    ['IFCCOLUMN', 'Col-1', -3, 0, 0, 0.4, 0.4, 3],
    ['IFCCOLUMN', 'Col-2', 3, 0, 0, 0.4, 0.4, 3],
    ['IFCBEAM', 'Beam-1', 0, 0, 3, 6, 0.3, 0.4],
    ['IFCDOOR', 'Door-1', -1.5, 0, 0, 1.0, 0.1, 2.1],
    ['IFCSTAIRFLIGHT', 'Stair-1', 4, 2, 0, 1.2, 3.0, 1.8],
    ['IFCRAILING', 'Rail-1', 4.6, 2, 1.8, 0.08, 3.0, 1.0],
    ['IFCROOF', 'Roof-1', 0, 3, 3.4, 8.5, 8.5, 0.3],
    ['IFCFOOTING', 'Footing-1', -3, 0, -0.8, 1.2, 1.2, 0.5],
    ['IFCPLATE', 'Plate-1', 2, 6, 0.5, 1.5, 0.05, 1.5],
    ['IFCMEMBER', 'Member-1', 2, 6, 2.2, 1.5, 0.08, 0.08],
    ['IFCCOVERING', 'Ceiling-1', 0, 3, 2.9, 5.5, 5.5, 0.04],
    ['IFCFURNISHINGELEMENT', 'Table-1', 0, 3, 0, 1.6, 0.9, 0.75],
    ['IFCFLOWSEGMENT', 'Pipe-1', -2, 3, 2.6, 4.0, 0.15, 0.15],
    ['IFCFLOWTERMINAL', 'Diffuser-1', 0, 3, 2.8, 0.5, 0.5, 0.12],
  ];

  for (const [ifcType, name, x, y, z, w, d, h] of standardSpecs) {
    const rep = makeExtrudedBox(w, d, h);
    const ref = add(
      `${ifcType}('${guid()}',$,'${name}',$,$,${localPlace(x, y, z)},${makeBoxProdDef(rep)},'${name}'${ifcType === 'IFCDOOR' ? ',2.1,1.0' : ''})`,
    );
    register(ifcType, name, ref);
  }

  // 2. Window with Transparency = 1.0 (emits alpha=0 material in Fragments)
  {
    const prof = add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,${place2(0, 0)},1.4,0.08)`);
    const solid = add(`IFCEXTRUDEDAREASOLID(${prof},${place3(0, 0, 0)},${zUp},1.2)`);
    makeStyledShape(solid, 0.7, 0.85, 1.0, 1.0);
    const rep = add(`IFCSHAPEREPRESENTATION(${bodySubCtx},'Body','SweptSolid',(${solid}))`);
    const winPlace = localPlace(1.2, 0, 1.0);
    const win = add(
      `IFCWINDOW('${guid()}',$,'GlassWin-ZeroAlpha',$,$,${winPlace},${makeBoxProdDef(rep)},'W1',1.2,1.4)`,
    );
    register('IFCWINDOW', 'GlassWin-ZeroAlpha', win);

    // Wall with Opening Void + Fill Window relationship
    const hostWallRep = makeExtrudedBox(4, 0.25, 3);
    const hostWallPlace = localPlace(0, -4, 0);
    const hostWall = add(
      `IFCWALL('${guid()}',$,'Wall-WithOpening',$,$,${hostWallPlace},${makeBoxProdDef(hostWallRep)},'WO1')`,
    );
    register('IFCWALL', 'Wall-WithOpening', hostWall);

    const openRep = makeExtrudedBox(1.4, 0.4, 1.2);
    const openPlace = add(`IFCLOCALPLACEMENT(${hostWallPlace},${place3(0, 0, 1.0)})`);
    const opening = add(
      `IFCOPENINGELEMENT('${guid()}',$,'Void-1',$,$,${openPlace},${makeBoxProdDef(openRep)},'O1',.OPENING.)`,
    );
    add(`IFCRELVOIDSELEMENT('${guid()}',$,$,$,${hostWall},${opening})`);
    add(`IFCRELFILLSELEMENT('${guid()}',$,$,$,${opening},${win})`);
  }

  // 3. IFCKERB — valid IFC4X3 physical element EXCLUDED by default IfcImporter.classes.elements
  {
    const rep = makeExtrudedBox(5.0, 0.2, 0.18);
    const kerb = add(
      `IFCKERB('${guid()}',$,'Kerb-1',$,$,${localPlace(0, -6.5, 0)},${makeBoxProdDef(rep)},'K1')`,
    );
    register('IFCKERB', 'Kerb-1', kerb);
  }

  // 4. Far-from-origin element (>100km -> skipped when distanceThreshold is default 100000)
  {
    const rep = makeExtrudedBox(2.0, 2.0, 2.0);
    const farPlace = localPlace(150000, 0, 0);
    const farProxy = add(
      `IFCBUILDINGELEMENTPROXY('${guid()}',$,'FarProxy-150km',$,$,${farPlace},${makeBoxProdDef(rep)},'FAR',.ELEMENT.)`,
    );
    register('IFCBUILDINGELEMENTPROXY', 'FarProxy-150km', farProxy);
  }

  // 5. MappedItem (shared + mirrored)
  {
    const prof = add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,${place2(0, 0)},0.6,0.6)`);
    const solid = add(`IFCEXTRUDEDAREASOLID(${prof},${place3(0, 0, 0)},${zUp},1.5)`);
    const srcRep = add(`IFCSHAPEREPRESENTATION(${bodySubCtx},'Body','SweptSolid',(${solid}))`);
    const map = add(`IFCREPRESENTATIONMAP(${place3(0, 0, 0)},${srcRep})`);
    const opNormal = add(
      `IFCCARTESIANTRANSFORMATIONOPERATOR3D(${dir3(1, 0, 0)},${dir3(0, 1, 0)},${pt3(0, 0, 0)},1.,${dir3(0, 0, 1)})`,
    );
    const opMirror = add(
      `IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM(${dir3(1, 0, 0)},${dir3(0, 1, 0)},${pt3(0, 0, 0)},-1.,${dir3(0, 0, 1)},1.,1.)`,
    );
    for (const [label, x, op] of [
      ['Mapped-Normal', -5, opNormal],
      ['Mapped-Mirror', -6.5, opMirror],
    ] as const) {
      const mItem = add(`IFCMAPPEDITEM(${map},${op})`);
      const mRep = add(`IFCSHAPEREPRESENTATION(${bodySubCtx},'Body','MappedRepresentation',(${mItem}))`);
      const ref = add(
        `IFCCOLUMN('${guid()}',$,'${label}',$,$,${localPlace(x, 4, 0)},${makeBoxProdDef(mRep)},'${label}')`,
      );
      register('IFCCOLUMN', label, ref);
    }
  }

  // 6. Boolean clipping result wall
  {
    const prof = add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,${place2(0, 0)},3.0,0.3)`);
    const solid = add(`IFCEXTRUDEDAREASOLID(${prof},${place3(0, 0, 0)},${zUp},3.2)`);
    const plane = add(`IFCPLANE(${place3(0, 0, 2.5, dir3(0, 0, 1), dir3(1, 0, 0))})`);
    const half = add(`IFCHALFSPACESOLID(${plane},.F.)`);
    const clipped = add(`IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,${solid},${half})`);
    const rep = add(`IFCSHAPEREPRESENTATION(${bodySubCtx},'Body','Clipping',(${clipped}))`);
    const ref = add(
      `IFCWALL('${guid()}',$,'Wall-Clipped',$,$,${localPlace(-5, -2, 0)},${makeBoxProdDef(rep)},'CLIP')`,
    );
    register('IFCWALL', 'Wall-Clipped', ref);
  }

  // 7. Faceted BRep solid
  {
    const p = [
      pt3(0, 0, 0),
      pt3(1, 0, 0),
      pt3(1, 1, 0),
      pt3(0, 1, 0),
      pt3(0, 0, 1),
      pt3(1, 0, 1),
      pt3(1, 1, 1),
      pt3(0, 1, 1),
    ];
    const faceIndices = [
      [0, 3, 2, 1],
      [4, 5, 6, 7],
      [0, 1, 5, 4],
      [1, 2, 6, 5],
      [2, 3, 7, 6],
      [3, 0, 4, 7],
    ];
    const faces = faceIndices.map((idxs) => {
      const loop = add(`IFCPOLYLOOP((${idxs.map((i) => p[i]).join(',')}))`);
      const bound = add(`IFCFACEOUTERBOUND(${loop},.T.)`);
      return add(`IFCFACE((${bound}))`);
    });
    const shell = add(`IFCCLOSEDSHELL((${faces.join(',')}))`);
    const brep = add(`IFCFACETEDBREP(${shell})`);
    const rep = add(`IFCSHAPEREPRESENTATION(${bodySubCtx},'Body','Brep',(${brep}))`);
    const ref = add(
      `IFCBUILDINGELEMENTPROXY('${guid()}',$,'FacetedBrep-1',$,$,${localPlace(6, -2, 0)},${makeBoxProdDef(rep)},'BREP',.ELEMENT.)`,
    );
    register('IFCBUILDINGELEMENTPROXY', 'FacetedBrep-1', ref);
  }

  // 8. TriangulatedFaceSet (clean box + bowtie/non-manifold)
  {
    const coords = add(
      'IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(1.,1.,0.),(0.,1.,0.),(0.,0.,1.),(1.,0.,1.),(1.,1.,1.),(0.,1.,1.)))',
    );
    const tfs = add(
      `IFCTRIANGULATEDFACESET(${coords},$,.T.,((1,3,2),(1,4,3),(5,6,7),(5,7,8),(1,2,6),(1,6,5),(2,3,7),(2,7,6),(3,4,8),(3,8,7),(4,1,5),(4,5,8)),$)`,
    );
    const rep = add(`IFCSHAPEREPRESENTATION(${bodySubCtx},'Body','Tessellation',(${tfs}))`);
    const ref = add(
      `IFCBUILDINGELEMENTPROXY('${guid()}',$,'TFS-1',$,$,${localPlace(8, -2, 0)},${makeBoxProdDef(rep)},'TFS',.ELEMENT.)`,
    );
    register('IFCBUILDINGELEMENTPROXY', 'TFS-1', ref);
  }

  // 9. SweptDiskSolid (pipe)
  {
    const curve = add(`IFCPOLYLINE((${pt3(0, 0, 0)},${pt3(2, 0, 0)},${pt3(2, 1.5, 0)}))`);
    const disk = add(`IFCSWEPTDISKSOLID(${curve},0.08,0.02,0.,1.)`);
    const rep = add(`IFCSHAPEREPRESENTATION(${bodySubCtx},'Body','SweptSolid',(${disk}))`);
    const ref = add(
      `IFCFLOWSEGMENT('${guid()}',$,'SweptPipe-1',$,$,${localPlace(8, 2, 1)},${makeBoxProdDef(rep)},'SWEEP')`,
    );
    register('IFCFLOWSEGMENT', 'SweptPipe-1', ref);
  }

  // 10. RevolvedAreaSolid (column cap / tank)
  {
    const prof = add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,${place2(0.5, 0.2)},0.4,0.4)`);
    const revAxis = add(`IFCAXIS1PLACEMENT(${pt3(0, 0, 0)},${dir3(0, 1, 0)})`);
    const rev = add(`IFCREVOLVEDAREASOLID(${prof},${place3(0, 0, 0, zUp, dir2(1, 0))},${revAxis},6.283185)`);
    const rep = add(`IFCSHAPEREPRESENTATION(${bodySubCtx},'Body','SweptSolid',(${rev}))`);
    const ref = add(
      `IFCFLOWTERMINAL('${guid()}',$,'Revolved-1',$,$,${localPlace(-8, -2, 0)},${makeBoxProdDef(rep)},'REV')`,
    );
    register('IFCFLOWTERMINAL', 'Revolved-1', ref);
  }

  // 11. Small fittings (stress-test Stage 3 LOD screen-size culling)
  for (let i = 0; i < 40; i += 1) {
    const rep = makeExtrudedBox(0.08, 0.08, 0.08);
    const x = -8 + (i % 10) * 1.6;
    const y = -4 + Math.floor(i / 10) * 1.6;
    const ref = add(
      `IFCFLOWFITTING('${guid()}',$,'Fitting-${i}',$,$,${localPlace(x, y, 2.7)},${makeBoxProdDef(rep)},'FIT-${i}')`,
    );
    register('IFCFLOWFITTING', `Fitting-${i}`, ref);
  }

  add(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid()}',$,$,$,(${contained.join(',')}),${storey})`);

  const ifc = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');",
    "FILE_NAME('completeness_audit.ifc','2026-12-24T00:00:00',('Audit'),('AI Digital Contractor'),'Test','Test','');",
    "FILE_SCHEMA(('IFC4X3_ADD2'));",
    'ENDSEC;',
    'DATA;',
    ...lines,
    'ENDSEC;',
    'END-ISO-10303-21;',
  ].join('\n');

  return new TextEncoder().encode(ifc);
}

/**
 * Generates a high-poly IFC4 model with 36 spheres sharing one spatial tile bucket
 * to verify tile splitting never overwrites IDs or overflows 16-bit indices.
 */
function buildHighPolyTileSplitIfc(): Uint8Array {
  let nextId = 1;
  const lines: string[] = [];
  const add = (expr: string): string => {
    const id = nextId++;
    lines.push(`#${id}=${expr};`);
    return `#${id}`;
  };
  let g = 1;
  const guid = () => `0TileSplit_${(g++).toString(16).padStart(8, '0')}ZZ`.slice(0, 22);

  const origin = add('IFCCARTESIANPOINT((0.,0.,0.))');
  const zUp = add('IFCDIRECTION((0.,0.,1.))');
  const xRight = add('IFCDIRECTION((1.,0.,0.))');
  const wcs = add(`IFCAXIS2PLACEMENT3D(${origin},${zUp},${xRight})`);
  const lenUnit = add('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)');
  const units = add(`IFCUNITASSIGNMENT((${lenUnit}))`);
  const ctx3d = add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,${wcs},$)`);
  const body = add(
    `IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,${ctx3d},$,.MODEL_VIEW.,$)`,
  );
  const project = add(`IFCPROJECT('${guid()}',$,'TileSplit',$,$,$,$,(${ctx3d}),${units})`);
  const sitePlace = add(`IFCLOCALPLACEMENT($,${add(`IFCAXIS2PLACEMENT3D(${origin},$,$)`)})`);
  const site = add(`IFCSITE('${guid()}',$,'Site',$,$,${sitePlace},$,$,.ELEMENT.,$,$,$,$,$)`);
  const bldgPlace = add(
    `IFCLOCALPLACEMENT(${sitePlace},${add(`IFCAXIS2PLACEMENT3D(${origin},$,$)`)})`,
  );
  const bldg = add(`IFCBUILDING('${guid()}',$,'Bldg',$,$,${bldgPlace},$,$,.ELEMENT.,$,$,$)`);
  const stPlace = add(
    `IFCLOCALPLACEMENT(${bldgPlace},${add(`IFCAXIS2PLACEMENT3D(${origin},$,$)`)})`,
  );
  const storey = add(`IFCBUILDINGSTOREY('${guid()}',$,'L0',$,$,${stPlace},$,$,.ELEMENT.,0.)`);
  add(`IFCRELAGGREGATES('${guid()}',$,$,$,${project},(${site}))`);
  add(`IFCRELAGGREGATES('${guid()}',$,$,$,${site},(${bldg}))`);
  add(`IFCRELAGGREGATES('${guid()}',$,$,$,${bldg},(${storey}))`);

  // Build one high-poly UV sphere (32x24 -> ~768 verts / ~1472 tris) and instance 36 times
  const stacks = 24;
  const slices = 32;
  const verts: string[] = [];
  for (let i = 0; i <= stacks; i += 1) {
    const phi = (Math.PI * i) / stacks;
    for (let j = 0; j < slices; j += 1) {
      const theta = (2 * Math.PI * j) / slices;
      const x = Number((Math.sin(phi) * Math.cos(theta) * 0.4).toFixed(4));
      const y = Number((Math.sin(phi) * Math.sin(theta) * 0.4).toFixed(4));
      const z = Number((Math.cos(phi) * 0.4).toFixed(4));
      verts.push(`(${x},${y},${z})`);
    }
  }
  const faces: string[] = [];
  for (let i = 0; i < stacks; i += 1) {
    for (let j = 0; j < slices; j += 1) {
      const a = i * slices + j + 1;
      const b = i * slices + ((j + 1) % slices) + 1;
      const c = (i + 1) * slices + ((j + 1) % slices) + 1;
      const d = (i + 1) * slices + j + 1;
      if (i !== 0) faces.push(`(${a},${d},${b})`);
      if (i !== stacks - 1) faces.push(`(${b},${d},${c})`);
    }
  }
  const coordList = add(`IFCCARTESIANPOINTLIST3D((${verts.join(',')}))`);
  const tfs = add(`IFCTRIANGULATEDFACESET(${coordList},$,.T.,(${faces.join(',')}),$)`);

  const contained: string[] = [];
  for (let idx = 0; idx < 36; idx += 1) {
    const rep = add(`IFCSHAPEREPRESENTATION(${body},'Body','Tessellation',(${tfs}))`);
    const shape = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${rep}))`);
    const x = (idx % 6) * 1.1;
    const y = Math.floor(idx / 6) * 1.1;
    const place = add(
      `IFCLOCALPLACEMENT(${stPlace},${add(`IFCAXIS2PLACEMENT3D(${add(`IFCCARTESIANPOINT((${x},${y},0.))`)},$,$)`)})`,
    );
    contained.push(
      add(`IFCBUILDINGELEMENTPROXY('${guid()}',$,'Sphere-${idx}',$,$,${place},${shape},'SP-${idx}',.ELEMENT.)`),
    );
  }
  add(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid()}',$,$,$,(${contained.join(',')}),${storey})`);

  const ifc = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');",
    "FILE_NAME('tilesplit.ifc','2026-12-24T00:00:00',('Audit'),('AI Digital Contractor'),'Test','Test','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    ...lines,
    'ENDSEC;',
    'END-ISO-10303-21;',
  ].join('\n');

  return new TextEncoder().encode(ifc);
}

/**
 * Drives the real VirtualTilesController inside SingleThreadedFragmentsModel to measure
 * Stage 3 rendered tiles (solid shell vs wireframe LOD) without requiring a browser WebGL context.
 */
async function collectStage3TilesFromFragments(
  rawBytes: Uint8Array,
  modelId: string,
  lodMode: LodMode,
  graphicQuality: number,
  cameraSetup?: { position: [number, number, number]; target: [number, number, number] },
) {
  const model = new SingleThreadedFragmentsModel(modelId, rawBytes, true);
  await model.ready;

  const vfm = (
    model as unknown as {
      _virtualModel: {
        _tiles?: unknown;
        tiles: {
          _meshConnection: {
            process: (req: Record<string, unknown>) => void;
            clean: () => void;
            dispose: () => void;
            fetch: (req: Record<string, unknown>) => void;
            fetchMeshCompute: (mid: string, reqs: Array<Record<string, unknown>>) => void;
          };
          setLodMode: (mode: LodMode) => void;
          setupView: (view: {
            cameraPosition: THREE.Vector3;
            cameraFrustum: THREE.Frustum;
            clippingPlanes?: THREE.Plane[];
            fov: number;
            orthogonalDimension: number;
            viewSize: number;
            graphicQuality: number;
            meshThreshold: number;
          }) => void;
          update: (time: number) => Promise<void>;
        };
      };
    }
  )._virtualModel;

  const liveTiles = new Map<
    number,
    {
      visible: boolean;
      userData: { itemIds: Uint32Array };
      geometry: {
        isLODGeometry?: boolean;
        attributes: { position: { count: number } };
        drawRange: { count: number };
      };
      material: Array<{ isLodMaterial?: boolean }>;
    }
  >();

  let tileOverwrites = 0;
  let indexOverflows = 0;
  let createCalls = 0;

  const handleTileRequest = (req: Record<string, unknown>) => {
    const reqClass = req['tileRequestClass'] as number | undefined;
    const tileId = req['tileId'] as number | undefined;
    if (reqClass === TileRequestClass.CREATE && typeof tileId === 'number') {
      createCalls += 1;
      if (liveTiles.has(tileId)) tileOverwrites += 1;
      const isLine = req['objectClass'] === ObjectClass.LINE;
      const positions = req['positions'] as Float32Array | undefined;
      const indices = req['indices'] as Uint32Array | Uint16Array | undefined;
      const posCount = positions ? Math.floor(positions.length / 3) : 0;
      if (!isLine && indices && posCount > 0) {
        let maxIdx = 0;
        for (let i = 0; i < indices.length; i += 1) {
          if (indices[i]! > maxIdx) maxIdx = indices[i]!;
        }
        if (maxIdx >= posCount) indexOverflows += 1;
      }
      const rawIds = req['localIds'] as Uint32Array | number[] | undefined;
      const localIds =
        rawIds instanceof Uint32Array ? rawIds : Uint32Array.from(rawIds ?? []);
      liveTiles.set(tileId, {
        visible: true,
        userData: { itemIds: localIds },
        geometry: {
          isLODGeometry: isLine,
          attributes: { position: { count: posCount } },
          drawRange: { count: isLine ? posCount : (indices?.length ?? 0) },
        },
        material: [{ isLodMaterial: isLine }],
      });
    } else if (reqClass === TileRequestClass.DELETE && typeof tileId === 'number') {
      liveTiles.delete(tileId);
    }
  };

  const mockConn = {
    process: (req: Record<string, unknown>) => handleTileRequest(req),
    clean: () => liveTiles.clear(),
    dispose: () => {},
    fetch: (data: Record<string, unknown>) => {
      if ('tileRequestClass' in data) {
        handleTileRequest(data);
      } else if (Array.isArray(data['requests'])) {
        for (const item of data['requests']) handleTileRequest(item as Record<string, unknown>);
      }
    },
    fetchMeshCompute: (_mid: string, reqs: Array<Record<string, unknown>>) => {
      for (const item of reqs) handleTileRequest(item);
    },
  };

  const tiles = vfm.tiles;
  // Attach mock connection so VirtualTilesController emits real tile CREATE/UPDATE/DELETE requests
  tiles._meshConnection = mockConn;
  tiles.setLodMode(lodMode);

  // Use a wide frustum covering the whole scene (including far-from-origin element) so Stage 3
  // isolates LOD culling vs tile generation failures accurately.
  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.05, 500000);
  const [px, py, pz] = cameraSetup?.position ?? [25, 22, 25];
  const [tx, ty, tz] = cameraSetup?.target ?? [0, 1, 0];
  cam.position.set(px, py, pz);
  cam.lookAt(tx, ty, tz);
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();

  // Construct an all-encompassing frustum for completeness audit of ALL imported elements
  const hugePlane = (nx: number, ny: number, nz: number, constant: number) =>
    new THREE.Plane(new THREE.Vector3(nx, ny, nz), constant);
  const allInsideFrustum = new THREE.Frustum(
    hugePlane(1, 0, 0, 1e9),
    hugePlane(-1, 0, 0, 1e9),
    hugePlane(0, 1, 0, 1e9),
    hugePlane(0, -1, 0, 1e9),
    hugePlane(0, 0, 1, 1e9),
    hugePlane(0, 0, -1, 1e9),
  );

  const importedIds = await model.getItemsIdsWithGeometry();
  const materials = await model.getMaterials();

  tiles.setupView({
    cameraPosition: cam.position.clone(),
    cameraFrustum: allInsideFrustum,
    fov: 60,
    orthogonalDimension: 0,
    // ViewManager passes Math.max(window.innerWidth, window.innerHeight) as a scalar
    viewSize: 1280,
    graphicQuality,
    meshThreshold: 200000,
  });

  // Drain all batches emitted by VirtualTilesController
  for (let i = 0; i < 40; i += 1) {
    await tiles.update(Infinity);
  }

  const visibleItemsSet = new Set<number>();
  for (const tile of liveTiles.values()) {
    for (let i = 0; i < tile.userData.itemIds.length; i += 1) {
      visibleItemsSet.add(tile.userData.itemIds[i]!);
    }
  }

  const tileVisibility = inspectModelTileVisibility(liveTiles.values(), visibleItemsSet.size);
  model.dispose();

  return {
    importedIds,
    materials,
    tileVisibility,
    tileStats: { createCalls, tileOverwrites, indexOverflows },
  };
}

describe('IFC 3-stage system-level completeness', () => {
  it('discriminates solid shell tiles from LOD wireframe tiles accurately', () => {
    const solidTile = {
      visible: true,
      userData: { itemIds: new Uint32Array([1, 2]) },
      geometry: { isLODGeometry: false, attributes: { position: { count: 24 } }, drawRange: { count: 36 } },
      material: [{ isLodMaterial: false }],
    };
    const wireTile = {
      visible: true,
      userData: { itemIds: new Uint32Array([2, 3]) },
      geometry: { isLODGeometry: true, attributes: { position: { count: 24 } }, drawRange: { count: 24 } },
      material: [{ isLodMaterial: true }],
    };
    const emptySolidTile = {
      visible: true,
      userData: { itemIds: new Uint32Array([4]) },
      geometry: { isLODGeometry: false, attributes: { position: { count: 0 } }, drawRange: { count: 0 } },
      material: [{ isLodMaterial: false }],
    };

    expect(isLodWireframeTile(solidTile)).toBe(false);
    expect(isLodWireframeTile(wireTile)).toBe(true);

    const snapshot = inspectModelTileVisibility([solidTile, wireTile, emptySolidTile], 3);
    expect([...snapshot.solidLocalIds].sort()).toEqual([1, 2]);
    expect([...snapshot.wireLocalIds].sort()).toEqual([2, 3]);
    expect(snapshot.solidTileCount).toBe(1);
    expect(snapshot.wireTileCount).toBe(1);
    expect(snapshot.visibleItemsSetSize).toBe(3);
  });

  it('proves baseline drops classes, distance elements, and LOD solids while the fixed pipeline preserves all 3 stages', async () => {
    const ifcBytes = buildSyntheticMultiClassIfc4x3();

    // Stage 1: independent direct web-ifc audit
    const sourceAudit = await auditSourceIfcElements(ifcBytes, {
      wasmPath: NODE_WEB_IFC_WASM_PATH,
      absoluteWasmPath: true,
    });

    // Opening void must be tracked separately and never counted as a missing solid physical element
    expect(sourceAudit.openingVoidCount).toBe(1);
    expect(sourceAudit.physicalCountByType.get('IFCKERB')).toBe(1);
    expect(sourceAudit.sourcePhysicalIds.length).toBeGreaterThanOrEqual(60);

    // Baseline: default IfcImporter + default LodMode.DEFAULT (graphicsQuality=0)
    const defaultImporter = new IfcImporter();
    defaultImporter.wasm = { path: NODE_WEB_IFC_WASM_PATH, absolute: true };
    const defaultClassSnapshot = new Set(defaultImporter.classes.elements);
    const defaultFragBytes = await defaultImporter.process({
      bytes: ifcBytes,
      raw: true,
    });

    // Baseline: default IfcImporter + default LodMode.DEFAULT (model.graphicsQuality=0 -> view.graphicQuality=2.0)
    const baselineStage3 = await collectStage3TilesFromFragments(
      defaultFragBytes,
      'baseline',
      LodMode.DEFAULT,
      2.0,
    );

    const baselineCheck = computeThreeStageCompleteness({
      sourceAudit,
      importedGeometryIds: baselineStage3.importedIds,
      tileVisibility: baselineStage3.tileVisibility,
      defaultElementClasses: defaultClassSnapshot,
      problematicGeometryCount: 0,
    });

    // Real Stage 3 tiles must actually be emitted (never silently skipped)
    expect(baselineStage3.tileVisibility.totalTileCount).toBeGreaterThan(0);

    // Baseline must demonstrate real systemic loss:
    // - Stage 1 -> 2: IFCKERB excluded by default class filter + far proxy dropped by distanceThreshold
    expect(baselineCheck.missingStage1To2Count).toBeGreaterThanOrEqual(2);
    expect(
      baselineCheck.missingByType.some(
        (m) => m.ifcType === 'IFCKERB' && m.reason === 'unsupported_class',
      ),
    ).toBe(true);
    expect(
      baselineCheck.missingByType.some((m) => m.ifcType === 'IFCBUILDINGELEMENTPROXY'),
    ).toBe(true);
    // - Stage 2 -> 3: LodMode.DEFAULT downgrades or culls small fittings from solid geometry
    expect(baselineCheck.missingStage2To3Count).toBeGreaterThan(0);
    expect(baselineCheck.visibleSolidCount).toBeLessThan(baselineCheck.importedPhysicalCount);

    // Verify Transparency=1.0 material actually produces alpha === 0 in Fragments output
    expect([...baselineStage3.materials.values()].some((m) => m.a === 0)).toBe(true);

    // Fixed pipeline: dynamic source classes + distanceThreshold=null + doubleSided + parseOnce + raw-shell fallback + LodMode.ALL_VISIBLE
    const fixedImporter = new IfcImporter();
    fixedImporter.wasm = { path: NODE_WEB_IFC_WASM_PATH, absolute: true };
    fixedImporter.doubleSidedMaterials = true;
    fixedImporter.distanceThreshold = null;
    fixedImporter.includeImportSettings = true;
    fixedImporter.parseOnce = true;

    const addedClasses = registerMissingSourceClasses(fixedImporter.classes.elements, sourceAudit);
    expect(addedClasses).toBeGreaterThanOrEqual(1);
    expect(fixedImporter.classes.elements.has(WEBIFC.IFCOPENINGELEMENT)).toBe(false);

    let fixedFragBytes = await fixedImporter.process({
      bytes: ifcBytes,
      raw: true,
    });

    const fixedStage2 = await collectStage3TilesFromFragments(
      fixedFragBytes,
      'fixed-first',
      LodMode.ALL_VISIBLE,
      0.5,
    );

    const firstSurviving = new Set(fixedStage2.importedIds);
    const hasMissing = sourceAudit.sourcePhysicalIds.some((id) => !firstSurviving.has(id));
    if (hasMissing) {
      const retryImporter = new IfcImporter();
      retryImporter.wasm = { path: NODE_WEB_IFC_WASM_PATH, absolute: true };
      retryImporter.doubleSidedMaterials = true;
      retryImporter.distanceThreshold = null;
      retryImporter.includeImportSettings = true;
      retryImporter.parseOnce = true;
      registerMissingSourceClasses(retryImporter.classes.elements, sourceAudit);
      retryImporter.geometryProcessSettings.threshold = 0;
      fixedFragBytes = await retryImporter.process({ bytes: ifcBytes, raw: true });
    }

    const fixedFinal = hasMissing
      ? await collectStage3TilesFromFragments(fixedFragBytes, 'fixed-raw', LodMode.ALL_VISIBLE, 0.5)
      : fixedStage2;

    const fixedReport = computeThreeStageCompleteness({
      sourceAudit,
      importedGeometryIds: fixedFinal.importedIds,
      tileVisibility: fixedFinal.tileVisibility,
      defaultElementClasses: defaultClassSnapshot,
      problematicGeometryCount: 0,
    });

    console.info(
      `[IFC 3-stage audit] Baseline: S1=${baselineCheck.sourcePhysicalCount} S2=${baselineCheck.importedPhysicalCount} S3_solid=${baselineCheck.visibleSolidCount} S3_any=${baselineCheck.visibleAnyTileCount} wireOnly=${baselineCheck.wireOnlyCount} voids=${sourceAudit.openingVoidCount}`,
    );
    console.info(
      `[IFC 3-stage audit] Fixed: S1=${fixedReport.sourcePhysicalCount} S2=${fixedReport.importedPhysicalCount} S3_solid=${fixedReport.visibleSolidCount} S3_any=${fixedReport.visibleAnyTileCount} wireOnly=${fixedReport.wireOnlyCount} addedClasses=${addedClasses} rawRetry=${hasMissing}`,
    );

    // Independent assertions across ALL THREE pipeline stages (real tile emission required)
    expect(fixedFinal.tileVisibility.totalTileCount).toBeGreaterThan(0);
    expect(fixedReport.sourcePhysicalCount).toBe(sourceAudit.sourcePhysicalIds.length);
    expect(fixedReport.importedPhysicalCount).toBe(fixedReport.sourcePhysicalCount);
    expect(fixedReport.missingStage1To2Count).toBe(0);
    expect(fixedReport.missingByType).toEqual([]);
    expect(fixedReport.visibleSolidCount).toBe(fixedReport.sourcePhysicalCount);
    expect(fixedReport.wireOnlyCount).toBe(0);
    expect(fixedReport.missingStage2To3Count).toBe(0);
    expect(fixedFinal.tileStats.tileOverwrites).toBe(0);
    expect(fixedFinal.tileStats.indexOverflows).toBe(0);
  }, 30000);

  it('splits 36 high-poly spheres across tiles with zero missing elements or index overflows', async () => {
    const ifcBytes = buildHighPolyTileSplitIfc();
    const sourceAudit = await auditSourceIfcElements(ifcBytes, {
      wasmPath: NODE_WEB_IFC_WASM_PATH,
      absoluteWasmPath: true,
    });
    expect(sourceAudit.sourcePhysicalIds.length).toBe(36);

    const importer = new IfcImporter();
    importer.wasm = { path: NODE_WEB_IFC_WASM_PATH, absolute: true };
    importer.doubleSidedMaterials = true;
    importer.distanceThreshold = null;
    importer.parseOnce = true;
    registerMissingSourceClasses(importer.classes.elements, sourceAudit);

    const fragBytes = await importer.process({ bytes: ifcBytes, raw: true });
    const result = await collectStage3TilesFromFragments(
      fragBytes,
      'tile-split',
      LodMode.ALL_VISIBLE,
      0.5,
    );

    expect(result.importedIds.length).toBe(36);
    expect(result.tileVisibility.solidTileCount).toBeGreaterThan(1);
    expect(result.tileVisibility.solidLocalIds.size).toBe(36);
    expect(result.tileStats.tileOverwrites).toBe(0);
    expect(result.tileStats.indexOverflows).toBe(0);
  }, 30000);
});
