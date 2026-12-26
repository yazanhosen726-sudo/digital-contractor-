// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  buildIfcTakeoffNotes,
  computeIfcFingerprint,
  convertQuantityUnit,
  extractIfcQuantities,
  parseIfcRefFromNotes,
  planIfcTakeoffImport,
  resolveIfcUnitRecord,
  type IfcElementExtractionInput,
  type IfcProjectUnits,
} from './ifc-quantities';
import { generateBoqLines } from './boq';
import type { TakeoffItem } from './takeoff';

const mmProjectUnits: IfcProjectUnits = {
  length: 'mm',
  area: 'm2',
  volume: 'm3',
  lengthKnown: true,
  areaKnown: true,
  volumeKnown: true,
};

describe('IFC quantity unit parsing and conversion', () => {
  it('resolves SI and imperial IFC unit definitions', () => {
    expect(resolveIfcUnitRecord('LENGTHUNIT', 'METRE', 'MILLI')).toEqual({ kind: 'length', unit: 'mm' });
    expect(resolveIfcUnitRecord('LENGTHUNIT', 'METRE', 'CENTI')).toEqual({ kind: 'length', unit: 'cm' });
    expect(resolveIfcUnitRecord('LENGTHUNIT', 'FOOT', null)).toEqual({ kind: 'length', unit: 'ft' });
    expect(resolveIfcUnitRecord('AREAUNIT', 'SQUARE_METRE', null)).toEqual({ kind: 'area', unit: 'm2' });
    expect(resolveIfcUnitRecord('VOLUMEUNIT', 'CUBIC_METRE', null)).toEqual({ kind: 'volume', unit: 'm3' });
  });

  it('converts length, area, and volume units consistently', () => {
    expect(convertQuantityUnit(6000, 'mm', 'm')).toBe(6);
    expect(convertQuantityUnit(10, 'ft', 'm')).toBe(3.048);
    expect(convertQuantityUnit(10000, 'cm2', 'm2')).toBe(1);
    expect(convertQuantityUnit(2_000_000, 'cm3', 'm3')).toBe(2);
    expect(() => convertQuantityUnit(5, 'm', 'm2')).toThrow();
  });

  it('produces deterministic fingerprints for identical IFC bytes', () => {
    const bytesA = new Uint8Array([1, 2, 3, 4, 5]);
    const bytesB = new Uint8Array([1, 2, 3, 4, 5]);
    const bytesC = new Uint8Array([1, 2, 3, 4, 6]);
    expect(computeIfcFingerprint(bytesA)).toBe(computeIfcFingerprint(bytesB));
    expect(computeIfcFingerprint(bytesA)).not.toBe(computeIfcFingerprint(bytesC));
  });
});

describe('IFC quantity extraction and deduplication', () => {
  const sampleElements: IfcElementExtractionInput[] = [
    {
      localId: 60,
      globalId: '1000000000000000000008',
      category: 'IFCWALL',
      name: 'Exterior Wall W1',
      objectType: 'Basic Wall',
      tag: 'W-01',
      storeyName: 'Level 1',
      boundsMeters: { width: 6, depth: 0.3, height: 3 },
      groups: [
        {
          name: 'Qto_WallBaseQuantities',
          kind: 'quantities',
          quantities: [
            { name: 'Length', field: 'LengthValue', value: 6000 },
            { name: 'GrossVolume', field: 'VolumeValue', value: 6.1 },
            { name: 'NetVolume', field: 'VolumeValue', value: 5.4 },
            { name: 'NetSideArea', field: 'AreaValue', value: 18 },
            { name: 'GrossSideArea', field: 'AreaValue', value: 20 },
          ],
        },
        {
          name: 'Pset_WallCommon',
          kind: 'properties',
          properties: [
            { name: 'Length', value: 5999 }, // must NOT duplicate QuantitySet Length
            { name: 'Reference', value: 'EXT-200' },
          ],
        },
      ],
    },
    {
      localId: 90,
      globalId: '2000000000000000000090',
      category: 'IFCSLAB',
      name: 'Slab S2',
      objectType: null,
      tag: 'S-02',
      storeyName: 'Level 2',
      boundsMeters: { width: 6, depth: 4, height: 0.25 },
      groups: [], // no authored quantities -> should fall back to bounds area + mark warning
    },
    {
      localId: 99,
      globalId: '3000000000000000000099',
      category: 'IFCDOOR',
      name: 'Door D1',
      objectType: null,
      tag: 'D-01',
      storeyName: 'Level 1',
      boundsMeters: null, // no quantities AND no bounds -> count only + listed in unavailable
      groups: [],
    },
    {
      localId: 200,
      globalId: '4000000000000000000200',
      category: 'IFCSPACE', // unsupported category -> ignored
      name: 'Room 101',
      objectType: null,
      tag: null,
      storeyName: 'Level 1',
      boundsMeters: { width: 5, depth: 5, height: 3 },
      groups: [],
    },
  ];

  it('prefers Net over Gross quantities, converts mm project units to m, avoids duplicates, and flags unavailable dimensions', () => {
    const result = extractIfcQuantities(sampleElements, {
      modelFingerprint: 'abcdef0123456789',
      fileName: 'tower.ifc',
      projectUnits: mmProjectUnits,
    });

    // Unsupported IFCSPACE ignored
    expect(result.candidates.some((c) => c.category === 'IFCSPACE')).toBe(false);

    // Wall: count + length (6m from 6000mm) + volume (Net 5.4m3, Gross skipped) + side_area (Net 18m2, Gross skipped)
    const wallCandidates = result.candidates.filter((c) => c.localId === 60);
    expect(wallCandidates.map((c) => c.metricKey).sort()).toEqual([
      'count',
      'length',
      'side_area',
      'volume',
    ]);
    expect(wallCandidates.find((c) => c.metricKey === 'length')?.value).toBe(6);
    expect(wallCandidates.find((c) => c.metricKey === 'length')?.unit).toBe('m');
    expect(wallCandidates.find((c) => c.metricKey === 'volume')?.value).toBe(5.4);
    expect(wallCandidates.find((c) => c.metricKey === 'side_area')?.value).toBe(18);
    expect(result.duplicatesSkipped).toBe(2);

    // Slab: count + bounds_area (24m2) flagged as geometry_bounds
    const slabArea = result.candidates.find((c) => c.localId === 90 && c.kind === 'area');
    expect(slabArea?.value).toBe(24);
    expect(slabArea?.extractionMethod).toBe('geometry_bounds');

    // Door with no bounds or quantities: count only + listed in unavailable
    expect(result.candidates.filter((c) => c.localId === 99)).toHaveLength(1);
    expect(result.unavailable).toHaveLength(1);
    expect(result.unavailable[0]?.localId).toBe(99);
  });
});

describe('Approval gating, Takeoff duplicate prevention, and BOQ eligibility', () => {
  it('excludes pending and rejected candidates, skips already-imported refs, and feeds only approved items to BOQ', () => {
    const result = extractIfcQuantities(
      [
        {
          localId: 60,
          globalId: 'WALL-GUID-1',
          category: 'IFCWALL',
          name: 'Wall W1',
          objectType: null,
          tag: 'W-01',
          storeyName: 'Level 1',
          boundsMeters: { width: 6, depth: 0.3, height: 3 },
          groups: [
            {
              name: 'Qto_WallBaseQuantities',
              kind: 'quantities',
              quantities: [
                { name: 'Length', field: 'LengthValue', value: 6 },
                { name: 'NetVolume', field: 'VolumeValue', value: 5.4 },
              ],
            },
          ],
        },
      ],
      {
        modelFingerprint: 'fp1234567890abcd',
        fileName: 'building.ifc',
      },
    );

    // Mark length approved (edited to 6.5m), volume rejected, count left pending
    const reviewed = result.candidates.map((c) => {
      if (c.metricKey === 'length') return { ...c, status: 'approved' as const, editedValue: 6.5, editedUnit: 'm' as const };
      if (c.metricKey === 'volume') return { ...c, status: 'rejected' as const };
      return c;
    });

    // First import: only the approved length item is eligible
    const firstPlan = planIfcTakeoffImport(reviewed, [], 'building.ifc');
    expect(firstPlan.toImport).toHaveLength(1);
    expect(firstPlan.toImport[0]?.payload.manualQuantity).toBe(6.5);
    expect(firstPlan.toImport[0]?.payload.unit).toBe('m');
    expect(firstPlan.toImport[0]?.payload.category).toBe('Walls');
    expect(firstPlan.excludedUnapproved).toBe(2);
    expect(firstPlan.skippedDuplicates).toHaveLength(0);

    // Round-trip provenance tag extraction
    const notes = buildIfcTakeoffNotes(firstPlan.toImport[0]!.candidate, 'building.ifc');
    expect(parseIfcRefFromNotes(notes)).toBe(firstPlan.toImport[0]!.candidate.refKey);

    // Second import with existing takeoff item: skipped as duplicate!
    const existingTakeoffItems: TakeoffItem[] = [
      {
        id: 't-1',
        name: firstPlan.toImport[0]!.payload.name,
        category: firstPlan.toImport[0]!.payload.category,
        unit: firstPlan.toImport[0]!.payload.unit,
        basis: 'manual',
        method: null,
        factor: null,
        manualQuantity: firstPlan.toImport[0]!.payload.manualQuantity,
        notes,
        sources: [],
      },
    ];
    const secondPlan = planIfcTakeoffImport(reviewed, existingTakeoffItems, 'building.ifc');
    expect(secondPlan.toImport).toHaveLength(0);
    expect(secondPlan.skippedDuplicates).toHaveLength(1);

    // Existing BOQ generator consumes only the approved TakeoffItem
    const boqLines = generateBoqLines(existingTakeoffItems, []);
    expect(boqLines).toHaveLength(1);
    expect(boqLines[0]?.section).toBe('Walls');
    expect(boqLines[0]?.quantity).toBe(6.5);
    expect(boqLines[0]?.unit).toBe('m');
  });
});
