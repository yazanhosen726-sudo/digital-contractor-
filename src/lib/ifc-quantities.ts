import { round, TAKEOFF_UNITS, type TakeoffItem, type TakeoffUnit } from './takeoff';

export const SUPPORTED_IFC_QUANTITY_CATEGORIES = [
  'IFCWALL',
  'IFCWALLSTANDARDCASE',
  'IFCSLAB',
  'IFCDOOR',
  'IFCWINDOW',
  'IFCCOLUMN',
  'IFCBEAM',
  'IFCSTAIR',
  'IFCSTAIRFLIGHT',
] as const;

export const IFC_CATEGORY_LABELS: Record<string, string> = {
  IFCWALL: 'Walls',
  IFCWALLSTANDARDCASE: 'Walls',
  IFCSLAB: 'Slabs',
  IFCDOOR: 'Doors',
  IFCWINDOW: 'Windows',
  IFCCOLUMN: 'Columns',
  IFCBEAM: 'Beams',
  IFCSTAIR: 'Stairs',
  IFCSTAIRFLIGHT: 'Stairs',
};

export type IfcQuantityKind = 'count' | 'length' | 'area' | 'volume';
export type IfcExtractionMethod =
  | 'element_count'
  | 'ifc_quantity_set'
  | 'ifc_property_set'
  | 'geometry_bounds';

export type IfcQuantityStatus = 'pending' | 'approved' | 'rejected';

export type IfcProjectUnits = {
  length: TakeoffUnit;
  area: TakeoffUnit;
  volume: TakeoffUnit;
  lengthKnown: boolean;
  areaKnown: boolean;
  volumeKnown: boolean;
};

export const DEFAULT_IFC_PROJECT_UNITS: IfcProjectUnits = {
  length: 'm',
  area: 'm2',
  volume: 'm3',
  lengthKnown: false,
  areaKnown: false,
  volumeKnown: false,
};

export type IfcRawPropertyItem = {
  name: string;
  value: unknown;
  unit?: string | null | undefined;
};

export type IfcRawQuantityItem = {
  name: string;
  field: 'LengthValue' | 'AreaValue' | 'VolumeValue' | 'CountValue' | 'WeightValue';
  value: number;
  unit?: string | null | undefined;
};

export type IfcRawPropertyGroup = {
  name: string;
  kind: 'properties' | 'quantities';
  properties?: IfcRawPropertyItem[] | undefined;
  quantities?: IfcRawQuantityItem[] | undefined;
};

export type IfcElementExtractionInput = {
  localId: number;
  globalId: string | null;
  category: string;
  name: string | null;
  objectType: string | null;
  tag: string | null;
  storeyName: string | null;
  boundsMeters: { width: number; depth: number; height: number } | null;
  groups: IfcRawPropertyGroup[];
};

export type IfcQuantityCandidate = {
  /** Unique deterministic key for deduplication across re-imports. */
  id: string;
  refKey: string;
  modelFingerprint: string;
  localId: number;
  globalId: string | null;
  elementName: string | null;
  elementType: string;
  category: string;
  categoryLabel: string;
  storeyName: string | null;
  kind: IfcQuantityKind;
  metricKey: string;
  metricLabel: string;
  value: number;
  unit: TakeoffUnit;
  originalValue: number;
  originalUnitLabel: string;
  sourceName: string;
  extractionMethod: IfcExtractionMethod;
  status: IfcQuantityStatus;
  editedValue: number | null;
  editedUnit: TakeoffUnit | null;
  verificationNote: string | null;
};

export type IfcUnavailableElement = {
  localId: number;
  globalId: string | null;
  elementName: string | null;
  category: string;
  categoryLabel: string;
  storeyName: string | null;
  reason: string;
};

export type IfcQuantityExtractionResult = {
  modelFingerprint: string;
  fileName: string;
  projectUnits: IfcProjectUnits;
  candidates: IfcQuantityCandidate[];
  unavailable: IfcUnavailableElement[];
  duplicatesSkipped: number;
  warnings: string[];
};

export const IFC_REF_PREFIX = 'ifc-ref:';

const METRES_PER_LINEAR: Record<'mm' | 'cm' | 'm' | 'ft' | 'in', number> = {
  mm: 0.001,
  cm: 0.01,
  m: 1,
  ft: 0.3048,
  in: 0.0254,
};

export function isSupportedQuantityCategory(category: string): boolean {
  const upper = category.toUpperCase();
  return (SUPPORTED_IFC_QUANTITY_CATEGORIES as readonly string[]).includes(upper);
}

export function quantityCategoryLabel(category: string): string {
  const upper = category.toUpperCase();
  return IFC_CATEGORY_LABELS[upper] ?? category.replace(/^IFC/i, '').replace(/([a-z])([A-Z])/g, '$1 $2');
}

export function unitDimensionOf(unit: TakeoffUnit): 0 | 1 | 2 | 3 {
  if (unit === 'ea') return 0;
  if (unit.endsWith('3')) return 3;
  if (unit.endsWith('2')) return 2;
  return 1;
}

export function unitsForKind(kind: IfcQuantityKind): readonly TakeoffUnit[] {
  switch (kind) {
    case 'count':
      return ['ea'];
    case 'length':
      return ['mm', 'cm', 'm', 'ft', 'in'];
    case 'area':
      return ['mm2', 'cm2', 'm2', 'ft2', 'in2'];
    case 'volume':
      return ['mm3', 'cm3', 'm3', 'ft3', 'in3'];
  }
}

export function isTakeoffUnit(value: string | null | undefined): value is TakeoffUnit {
  if (!value) return false;
  return (TAKEOFF_UNITS as readonly string[]).includes(value);
}

export function convertQuantityUnit(
  value: number,
  from: TakeoffUnit,
  to: TakeoffUnit,
): number {
  const dim = unitDimensionOf(from);
  if (dim !== unitDimensionOf(to)) {
    throw new Error(`Cannot convert ${from} to ${to}.`);
  }
  if (dim === 0) return round(value);
  const fromBase = from.replace(/[23]$/, '') as keyof typeof METRES_PER_LINEAR;
  const toBase = to.replace(/[23]$/, '') as keyof typeof METRES_PER_LINEAR;
  const ratio = METRES_PER_LINEAR[fromBase] / METRES_PER_LINEAR[toBase];
  return round(value * ratio ** dim);
}

/** Parses explicit IFC unit strings or SI prefixes into canonical TakeoffUnit. */
export function parseIfcUnitString(
  raw: string | null | undefined,
  expectedKind?: IfcQuantityKind,
): TakeoffUnit | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, '');
  if (!cleaned) return null;

  const aliases: Record<string, TakeoffUnit> = {
    mm: 'mm',
    millimetre: 'mm',
    millimeter: 'mm',
    millimetres: 'mm',
    millimeters: 'mm',
    cm: 'cm',
    centimetre: 'cm',
    centimeter: 'cm',
    centimetres: 'cm',
    centimeters: 'cm',
    m: 'm',
    metre: 'm',
    meter: 'm',
    metres: 'm',
    meters: 'm',
    ft: 'ft',
    foot: 'ft',
    feet: 'ft',
    in: 'in',
    inch: 'in',
    inches: 'in',
    mm2: 'mm2',
    'mm²': 'mm2',
    sqmm: 'mm2',
    squaremillimetre: 'mm2',
    squaremillimeter: 'mm2',
    cm2: 'cm2',
    'cm²': 'cm2',
    sqcm: 'cm2',
    squarecentimetre: 'cm2',
    squarecentimeter: 'cm2',
    m2: 'm2',
    'm²': 'm2',
    sqm: 'm2',
    squaremetre: 'm2',
    squaremeter: 'm2',
    ft2: 'ft2',
    'ft²': 'ft2',
    sqft: 'ft2',
    squarefoot: 'ft2',
    squarefeet: 'ft2',
    in2: 'in2',
    'in²': 'in2',
    sqin: 'in2',
    squareinch: 'in2',
    m3: 'm3',
    'm³': 'm3',
    cbm: 'm3',
    cum: 'm3',
    cubicmetre: 'm3',
    cubicmeter: 'm3',
    mm3: 'mm3',
    'mm³': 'mm3',
    cm3: 'cm3',
    'cm³': 'cm3',
    ft3: 'ft3',
    'ft³': 'ft3',
    cuft: 'ft3',
    cubicfoot: 'ft3',
    cubicfeet: 'ft3',
    in3: 'in3',
    'in³': 'in3',
    cuin: 'in3',
    ea: 'ea',
    each: 'ea',
    pcs: 'ea',
    unit: 'ea',
    count: 'ea',
  };

  const matched = aliases[cleaned] ?? null;
  if (!matched) return null;
  if (expectedKind) {
    const dim = unitDimensionOf(matched);
    const expectedDim =
      expectedKind === 'count' ? 0 : expectedKind === 'length' ? 1 : expectedKind === 'area' ? 2 : 3;
    if (dim !== expectedDim) return null;
  }
  return matched;
}

/** Resolves an IFC SI unit definition (UnitType + Prefix + Name) into a TakeoffUnit. */
export function resolveIfcUnitRecord(
  unitType: string | null | undefined,
  name: string | null | undefined,
  prefix?: string | null | undefined,
): { kind: 'length' | 'area' | 'volume'; unit: TakeoffUnit } | null {
  const type = (unitType ?? '').toUpperCase().replace(/\./g, '');
  const unitName = (name ?? '').toUpperCase().replace(/\./g, '');
  const unitPrefix = (prefix ?? '').toUpperCase().replace(/\./g, '');

  if (type === 'LENGTHUNIT') {
    if (unitName.includes('METRE') || unitName.includes('METER')) {
      if (unitPrefix === 'MILLI') return { kind: 'length', unit: 'mm' };
      if (unitPrefix === 'CENTI') return { kind: 'length', unit: 'cm' };
      return { kind: 'length', unit: 'm' };
    }
    if (unitName.includes('FOOT') || unitName.includes('FEET') || unitName === 'FT') {
      return { kind: 'length', unit: 'ft' };
    }
    if (unitName.includes('INCH') || unitName === 'IN') {
      return { kind: 'length', unit: 'in' };
    }
  }

  if (type === 'AREAUNIT') {
    if (unitName.includes('METRE') || unitName.includes('METER')) {
      if (unitPrefix === 'MILLI') return { kind: 'area', unit: 'mm2' };
      if (unitPrefix === 'CENTI') return { kind: 'area', unit: 'cm2' };
      return { kind: 'area', unit: 'm2' };
    }
    if (unitName.includes('FOOT') || unitName.includes('FEET') || unitName === 'FT2') {
      return { kind: 'area', unit: 'ft2' };
    }
    if (unitName.includes('INCH') || unitName === 'IN2') {
      return { kind: 'area', unit: 'in2' };
    }
  }

  if (type === 'VOLUMEUNIT') {
    if (unitName.includes('METRE') || unitName.includes('METER')) {
      if (unitPrefix === 'MILLI') return { kind: 'volume', unit: 'mm3' };
      if (unitPrefix === 'CENTI') return { kind: 'volume', unit: 'cm3' };
      return { kind: 'volume', unit: 'm3' };
    }
    if (unitName.includes('FOOT') || unitName.includes('FEET') || unitName === 'FT3') {
      return { kind: 'volume', unit: 'ft3' };
    }
    if (unitName.includes('INCH') || unitName === 'IN3') {
      return { kind: 'volume', unit: 'in3' };
    }
  }

  return null;
}

/** Deterministic non-crypto fingerprint (FNV-1a 64-bit hex) of an IFC file's bytes. */
export function computeIfcFingerprint(bytes: Uint8Array): string {
  let hash = BigInt('0xcbf29ce484222325');
  const prime = BigInt('0x100000001b3');
  const mask = BigInt('0xffffffffffffffff');
  // Sample full bytes for files up to 2MB, otherwise stride + ends + length for speed
  if (bytes.length <= 2_000_000) {
    for (let i = 0; i < bytes.length; i += 1) {
      hash ^= BigInt(bytes[i]!);
      hash = (hash * prime) & mask;
    }
  } else {
    const step = Math.max(1, Math.floor(bytes.length / 250_000));
    for (let i = 0; i < bytes.length; i += step) {
      hash ^= BigInt(bytes[i]!);
      hash = (hash * prime) & mask;
    }
    hash ^= BigInt(bytes.length);
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

function normalizeMetricKey(rawName: string, kind: IfcQuantityKind): string {
  const n = rawName.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (kind === 'volume') {
    if (n.includes('netvolume') || n.includes('grossvolume') || n === 'volume') return 'volume';
  }
  if (kind === 'area') {
    if (n.includes('netsidearea') || n.includes('grosssidearea') || n === 'sidearea') return 'side_area';
    if (n.includes('netarea') || n.includes('grossarea') || n === 'area') return 'area';
    if (n.includes('footprint')) return 'footprint_area';
    if (n.includes('crosssection')) return 'cross_section_area';
  }
  if (kind === 'length') {
    if (n.includes('length')) return 'length';
    if (n.includes('overallheight') || n === 'height') return 'height';
    if (n.includes('overallwidth') || n === 'width') return 'width';
    if (n.includes('depth')) return 'depth';
    if (n.includes('thickness')) return 'thickness';
    if (n.includes('perimeter')) return 'perimeter';
  }
  return `${kind}_${n || 'value'}`;
}

function isNetMetric(rawName: string): boolean {
  return rawName.toLowerCase().includes('net');
}

function metricLabelFor(metricKey: string, fallbackName: string): string {
  const labels: Record<string, string> = {
    count: 'Count',
    volume: 'Volume',
    area: 'Area',
    side_area: 'Side Area',
    footprint_area: 'Footprint Area',
    cross_section_area: 'Cross-Section Area',
    length: 'Length',
    height: 'Height',
    width: 'Width',
    depth: 'Depth',
    thickness: 'Thickness',
    perimeter: 'Perimeter',
    bounds_length: 'Length (Bounds)',
    bounds_height: 'Height (Bounds)',
    bounds_width: 'Width (Bounds)',
    bounds_area: 'Area (Bounds)',
  };
  return labels[metricKey] ?? fallbackName;
}

function canonicalUnitForKind(kind: IfcQuantityKind): TakeoffUnit {
  if (kind === 'count') return 'ea';
  if (kind === 'length') return 'm';
  if (kind === 'area') return 'm2';
  return 'm3';
}

function numericFromUnknown(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (typeof value === 'string') {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

function classifyPropertyMetric(name: string): { kind: IfcQuantityKind; metricKey: string } | null {
  const lower = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (/^(netvolume|grossvolume|volume)$/.test(lower)) return { kind: 'volume', metricKey: 'volume' };
  if (/^(netsidearea|grosssidearea|sidearea)$/.test(lower)) return { kind: 'area', metricKey: 'side_area' };
  if (/^(netarea|grossarea|area)$/.test(lower)) return { kind: 'area', metricKey: 'area' };
  if (/^(netfootprintarea|grossfootprintarea|footprintarea)$/.test(lower)) return { kind: 'area', metricKey: 'footprint_area' };
  if (/^(length|overalllength)$/.test(lower)) return { kind: 'length', metricKey: 'length' };
  if (/^(height|overallheight)$/.test(lower)) return { kind: 'length', metricKey: 'height' };
  if (/^(width|overallwidth)$/.test(lower)) return { kind: 'length', metricKey: 'width' };
  if (/^(depth|thickness)$/.test(lower)) return { kind: 'length', metricKey: lower === 'depth' ? 'depth' : 'thickness' };
  if (/^perimeter$/.test(lower)) return { kind: 'length', metricKey: 'perimeter' };
  return null;
}

/**
 * Extracts deterministic, deduplicated quantity candidates from actual IFC element data.
 * Prefers Net over Gross in IfcElementQuantity, falls back to IfcPropertySet only when
 * missing, and uses bounding-box dimensions only when no authored quantities exist.
 */
export function extractIfcQuantities(
  elements: IfcElementExtractionInput[],
  options: {
    modelFingerprint: string;
    fileName: string;
    projectUnits?: IfcProjectUnits | undefined;
  },
): IfcQuantityExtractionResult {
  const units = options.projectUnits ?? DEFAULT_IFC_PROJECT_UNITS;
  const candidates: IfcQuantityCandidate[] = [];
  const unavailable: IfcUnavailableElement[] = [];
  const seenRefKeys = new Set<string>();
  let duplicatesSkipped = 0;
  let unrecognizedUnits = 0;
  let usedBoundsFallback = 0;

  const pushCandidate = (candidate: IfcQuantityCandidate) => {
    if (seenRefKeys.has(candidate.refKey)) {
      duplicatesSkipped += 1;
      return;
    }
    seenRefKeys.add(candidate.refKey);
    candidates.push(candidate);
  };

  for (const el of elements) {
    if (!isSupportedQuantityCategory(el.category)) continue;

    const categoryLabel = quantityCategoryLabel(el.category);
    const elementKey = el.globalId?.trim() || `local-${el.localId}`;
    const elementType = el.objectType?.trim() || el.category;

    const makeRef = (metricKey: string) =>
      `${options.modelFingerprint}:${elementKey}:${metricKey}`;

    // 1. Always emit 1 element count candidate per unique element
    const countRef = makeRef('count');
    pushCandidate({
      id: countRef,
      refKey: countRef,
      modelFingerprint: options.modelFingerprint,
      localId: el.localId,
      globalId: el.globalId,
      elementName: el.name,
      elementType,
      category: el.category,
      categoryLabel,
      storeyName: el.storeyName,
      kind: 'count',
      metricKey: 'count',
      metricLabel: 'Count',
      value: 1,
      unit: 'ea',
      originalValue: 1,
      originalUnitLabel: 'ea',
      sourceName: `${el.category} (${elementKey})`,
      extractionMethod: 'element_count',
      status: 'pending',
      editedValue: null,
      editedUnit: null,
      verificationNote: null,
    });

    // 2. Collect authored IfcElementQuantity metrics (prefer Net over Gross)
    const bestQuantities = new Map<
      string,
      {
        isNet: boolean;
        kind: IfcQuantityKind;
        metricKey: string;
        metricLabel: string;
        value: number;
        unit: TakeoffUnit;
        originalValue: number;
        originalUnitLabel: string;
        sourceName: string;
        method: IfcExtractionMethod;
      }
    >();

    for (const group of el.groups) {
      if (group.kind !== 'quantities' || !group.quantities) continue;
      for (const q of group.quantities) {
        if (q.field === 'WeightValue') continue; // Takeoff units don't include kg
        if (!Number.isFinite(q.value) || q.value <= 0) continue;

        let kind: IfcQuantityKind;
        let projectUnit: TakeoffUnit;
        if (q.field === 'LengthValue') {
          kind = 'length';
          projectUnit = units.length;
        } else if (q.field === 'AreaValue') {
          kind = 'area';
          projectUnit = units.area;
        } else if (q.field === 'VolumeValue') {
          kind = 'volume';
          projectUnit = units.volume;
        } else {
          kind = 'count';
          projectUnit = 'ea';
        }

        let sourceUnit: TakeoffUnit | null = projectUnit;
        if (q.unit) {
          const parsedExplicit = parseIfcUnitString(q.unit, kind);
          if (!parsedExplicit) {
            unrecognizedUnits += 1;
            continue;
          }
          sourceUnit = parsedExplicit;
        }

        const canonicalUnit = canonicalUnitForKind(kind);
        const converted = convertQuantityUnit(q.value, sourceUnit, canonicalUnit);
        const metricKey = normalizeMetricKey(q.name, kind);
        const isNet = isNetMetric(q.name);

        const existing = bestQuantities.get(metricKey);
        if (existing) {
          // Prefer Net over Gross; otherwise count as duplicate and skip
          if (!existing.isNet && isNet) {
            duplicatesSkipped += 1;
          } else {
            duplicatesSkipped += 1;
            continue;
          }
        }

        bestQuantities.set(metricKey, {
          isNet,
          kind,
          metricKey,
          metricLabel: metricLabelFor(metricKey, q.name),
          value: converted,
          unit: canonicalUnit,
          originalValue: round(q.value),
          originalUnitLabel: sourceUnit,
          sourceName: `${group.name}.${q.name}`,
          method: 'ifc_quantity_set',
        });
      }
    }

    // 3. Supplement from IfcPropertySet only for metrics not already provided by QuantitySet
    for (const group of el.groups) {
      if (group.kind !== 'properties' || !group.properties) continue;
      for (const prop of group.properties) {
        const classified = classifyPropertyMetric(prop.name);
        if (!classified) continue;
        if (bestQuantities.has(classified.metricKey)) continue;

        const num = numericFromUnknown(prop.value);
        if (num === null) continue;

        const projectUnit =
          classified.kind === 'length'
            ? units.length
            : classified.kind === 'area'
              ? units.area
              : classified.kind === 'volume'
                ? units.volume
                : 'ea';

        let sourceUnit: TakeoffUnit | null = projectUnit;
        if (prop.unit) {
          const parsed = parseIfcUnitString(prop.unit, classified.kind);
          if (!parsed) {
            unrecognizedUnits += 1;
            continue;
          }
          sourceUnit = parsed;
        }

        const canonicalUnit = canonicalUnitForKind(classified.kind);
        const converted = convertQuantityUnit(num, sourceUnit, canonicalUnit);

        bestQuantities.set(classified.metricKey, {
          isNet: isNetMetric(prop.name),
          kind: classified.kind,
          metricKey: classified.metricKey,
          metricLabel: metricLabelFor(classified.metricKey, prop.name),
          value: converted,
          unit: canonicalUnit,
          originalValue: round(num),
          originalUnitLabel: sourceUnit,
          sourceName: `${group.name}.${prop.name}`,
          method: 'ifc_property_set',
        });
      }
    }

    // Emit authored measurements if found
    for (const item of bestQuantities.values()) {
      const refKey = makeRef(item.metricKey);
      pushCandidate({
        id: refKey,
        refKey,
        modelFingerprint: options.modelFingerprint,
        localId: el.localId,
        globalId: el.globalId,
        elementName: el.name,
        elementType,
        category: el.category,
        categoryLabel,
        storeyName: el.storeyName,
        kind: item.kind,
        metricKey: item.metricKey,
        metricLabel: item.metricLabel,
        value: item.value,
        unit: item.unit,
        originalValue: item.originalValue,
        originalUnitLabel: item.originalUnitLabel,
        sourceName: item.sourceName,
        extractionMethod: item.method,
        status: 'pending',
        editedValue: null,
        editedUnit: null,
        verificationNote: null,
      });
    }

    // 4. Conservative geometry bounds fallback ONLY when zero authored measurements exist
    if (bestQuantities.size === 0) {
      const b = el.boundsMeters;
      if (
        b &&
        Number.isFinite(b.width) &&
        Number.isFinite(b.depth) &&
        Number.isFinite(b.height) &&
        Math.max(b.width, b.depth, b.height) > 0.001
      ) {
        usedBoundsFallback += 1;
        const upper = el.category.toUpperCase();
        const planSpan = round(Math.max(b.width, b.depth));
        const height = round(b.height);

        if (upper === 'IFCSLAB') {
          const refKey = makeRef('bounds_area');
          pushCandidate({
            id: refKey,
            refKey,
            modelFingerprint: options.modelFingerprint,
            localId: el.localId,
            globalId: el.globalId,
            elementName: el.name,
            elementType,
            category: el.category,
            categoryLabel,
            storeyName: el.storeyName,
            kind: 'area',
            metricKey: 'bounds_area',
            metricLabel: 'Area (Bounds)',
            value: round(b.width * b.depth),
            unit: 'm2',
            originalValue: round(b.width * b.depth),
            originalUnitLabel: 'm2',
            sourceName: '3D bounding box (W × D)',
            extractionMethod: 'geometry_bounds',
            status: 'pending',
            editedValue: null,
            editedUnit: null,
            verificationNote: 'Derived from bounding box; verify against drawings or IFC quantities.',
          });
        } else if (upper === 'IFCWALL' || upper === 'IFCWALLSTANDARDCASE' || upper === 'IFCBEAM') {
          const refKey = makeRef('bounds_length');
          pushCandidate({
            id: refKey,
            refKey,
            modelFingerprint: options.modelFingerprint,
            localId: el.localId,
            globalId: el.globalId,
            elementName: el.name,
            elementType,
            category: el.category,
            categoryLabel,
            storeyName: el.storeyName,
            kind: 'length',
            metricKey: 'bounds_length',
            metricLabel: 'Length (Bounds)',
            value: planSpan,
            unit: 'm',
            originalValue: planSpan,
            originalUnitLabel: 'm',
            sourceName: '3D bounding box (max horizontal span)',
            extractionMethod: 'geometry_bounds',
            status: 'pending',
            editedValue: null,
            editedUnit: null,
            verificationNote: 'Derived from bounding box; verify against drawings or IFC quantities.',
          });
        } else if (upper === 'IFCCOLUMN' || upper === 'IFCSTAIR' || upper === 'IFCSTAIRFLIGHT') {
          const refKey = makeRef('bounds_height');
          pushCandidate({
            id: refKey,
            refKey,
            modelFingerprint: options.modelFingerprint,
            localId: el.localId,
            globalId: el.globalId,
            elementName: el.name,
            elementType,
            category: el.category,
            categoryLabel,
            storeyName: el.storeyName,
            kind: 'length',
            metricKey: 'bounds_height',
            metricLabel: 'Height (Bounds)',
            value: height,
            unit: 'm',
            originalValue: height,
            originalUnitLabel: 'm',
            sourceName: '3D bounding box (vertical span)',
            extractionMethod: 'geometry_bounds',
            status: 'pending',
            editedValue: null,
            editedUnit: null,
            verificationNote: 'Derived from bounding box; verify against drawings or IFC quantities.',
          });
        } else {
          // Doors & Windows: width × height from bounds (never invent thickness/volume)
          const refKey = makeRef('bounds_width');
          pushCandidate({
            id: refKey,
            refKey,
            modelFingerprint: options.modelFingerprint,
            localId: el.localId,
            globalId: el.globalId,
            elementName: el.name,
            elementType,
            category: el.category,
            categoryLabel,
            storeyName: el.storeyName,
            kind: 'length',
            metricKey: 'bounds_width',
            metricLabel: 'Width (Bounds)',
            value: planSpan,
            unit: 'm',
            originalValue: planSpan,
            originalUnitLabel: 'm',
            sourceName: '3D bounding box (max horizontal span)',
            extractionMethod: 'geometry_bounds',
            status: 'pending',
            editedValue: null,
            editedUnit: null,
            verificationNote: 'Derived from bounding box; verify against drawings or IFC quantities.',
          });
        }
      } else {
        unavailable.push({
          localId: el.localId,
          globalId: el.globalId,
          elementName: el.name,
          category: el.category,
          categoryLabel,
          storeyName: el.storeyName,
          reason: 'No authored IFC dimensions, quantities, or usable geometry bounds were found.',
        });
      }
    }
  }

  const warnings: string[] = [];
  if (!units.lengthKnown) {
    warnings.push('IFC project length unit was not explicitly declared; assumed meters (m). Verify values before approving.');
  }
  if (usedBoundsFallback > 0) {
    warnings.push(
      `${usedBoundsFallback} element${usedBoundsFallback === 1 ? '' : 's'} used 3D bounding-box fallback because no authored IFC quantities were found.`,
    );
  }
  if (duplicatesSkipped > 0) {
    warnings.push(
      `${duplicatesSkipped} duplicate or superseded (Gross vs Net) measurement${duplicatesSkipped === 1 ? '' : 's'} skipped.`,
    );
  }
  if (unrecognizedUnits > 0) {
    warnings.push(
      `${unrecognizedUnits} measurement${unrecognizedUnits === 1 ? '' : 's'} skipped due to unrecognized units.`,
    );
  }
  if (unavailable.length > 0) {
    warnings.push(
      `${unavailable.length} element${unavailable.length === 1 ? '' : 's'} had no available dimensional measurements (count only).`,
    );
  }

  return {
    modelFingerprint: options.modelFingerprint,
    fileName: options.fileName,
    projectUnits: units,
    candidates,
    unavailable,
    duplicatesSkipped,
    warnings,
  };
}

export function effectiveCandidateValue(candidate: IfcQuantityCandidate): number {
  return candidate.editedValue !== null ? candidate.editedValue : candidate.value;
}

export function effectiveCandidateUnit(candidate: IfcQuantityCandidate): TakeoffUnit {
  return candidate.editedUnit !== null ? candidate.editedUnit : candidate.unit;
}

export function isCandidateEligibleForTakeoff(candidate: IfcQuantityCandidate): boolean {
  if (candidate.status !== 'approved') return false;
  const val = effectiveCandidateValue(candidate);
  const unit = effectiveCandidateUnit(candidate);
  return Number.isFinite(val) && val > 0 && val < 1_000_000_000 && isTakeoffUnit(unit);
}

/** Builds a compact, reversible provenance tag stored in TakeoffItem.notes (max 500 chars). */
export function buildIfcTakeoffNotes(candidate: IfcQuantityCandidate, fileName: string): string {
  const parts = [
    `${IFC_REF_PREFIX}${candidate.refKey}`,
    `file=${fileName}`,
    candidate.globalId ? `guid=${candidate.globalId}` : null,
    candidate.storeyName ? `storey=${candidate.storeyName}` : null,
    `src=${candidate.extractionMethod}`,
    candidate.sourceName ? `from=${candidate.sourceName}` : null,
  ].filter(Boolean);
  const text = parts.join(' | ');
  return text.length <= 500 ? text : text.slice(0, 500);
}

/** Extracts the deterministic ifc-ref key from an existing TakeoffItem.notes string. */
export function parseIfcRefFromNotes(notes: string | null | undefined): string | null {
  if (!notes) return null;
  const idx = notes.indexOf(IFC_REF_PREFIX);
  if (idx === -1) return null;
  const after = notes.slice(idx + IFC_REF_PREFIX.length);
  const end = after.search(/[\s|]/);
  const ref = (end === -1 ? after : after.slice(0, end)).trim();
  return ref.length > 0 ? ref : null;
}

export function buildIfcTakeoffItemName(candidate: IfcQuantityCandidate): string {
  const base = candidate.elementName?.trim() || candidate.categoryLabel;
  const label = `${base} — ${candidate.metricLabel}`;
  return label.length <= 120 ? label : label.slice(0, 117) + '…';
}

export type TakeoffImportPlan = {
  toImport: Array<{
    candidate: IfcQuantityCandidate;
    payload: {
      name: string;
      category: string;
      unit: TakeoffUnit;
      basis: 'manual';
      manualQuantity: number;
      notes: string;
      sources: [];
    };
  }>;
  skippedDuplicates: IfcQuantityCandidate[];
  excludedUnapproved: number;
};

/**
 * Prepares approved IFC candidates for the existing saveTakeoffItem() workflow.
 * - Strictly excludes pending and rejected candidates (never sent to Takeoff or BOQ).
 * - Deduplicates against existing project TakeoffItem records using ifc-ref provenance tags.
 */
export function planIfcTakeoffImport(
  candidates: IfcQuantityCandidate[],
  existingItems: Pick<TakeoffItem, 'notes'>[],
  fileName: string,
): TakeoffImportPlan {
  const existingRefs = new Set<string>();
  for (const item of existingItems) {
    const ref = parseIfcRefFromNotes(item.notes);
    if (ref) existingRefs.add(ref);
  }

  const seenInBatch = new Set<string>();
  const toImport: TakeoffImportPlan['toImport'] = [];
  const skippedDuplicates: IfcQuantityCandidate[] = [];
  let excludedUnapproved = 0;

  for (const candidate of candidates) {
    if (!isCandidateEligibleForTakeoff(candidate)) {
      excludedUnapproved += 1;
      continue;
    }
    if (existingRefs.has(candidate.refKey) || seenInBatch.has(candidate.refKey)) {
      skippedDuplicates.push(candidate);
      continue;
    }
    seenInBatch.add(candidate.refKey);
    toImport.push({
      candidate,
      payload: {
        name: buildIfcTakeoffItemName(candidate),
        category: candidate.categoryLabel,
        unit: effectiveCandidateUnit(candidate),
        basis: 'manual',
        manualQuantity: round(effectiveCandidateValue(candidate)),
        notes: buildIfcTakeoffNotes(candidate, fileName),
        sources: [],
      },
    });
  }

  return { toImport, skippedDuplicates, excludedUnapproved };
}

export function reviewQuantityTotals(candidates: IfcQuantityCandidate[]) {
  let approved = 0;
  let pending = 0;
  let rejected = 0;
  for (const c of candidates) {
    if (c.status === 'approved') approved += 1;
    else if (c.status === 'rejected') rejected += 1;
    else pending += 1;
  }
  return { total: candidates.length, approved, pending, rejected };
}
