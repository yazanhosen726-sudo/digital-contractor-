import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import * as OBC from '@thatopen/components';
import {
  LodMode,
  RenderedFaces,
  ifcCategoryMap,
  ifcClasses,
  type FragmentsModel,
  type ItemAttribute,
  type ItemData,
  type SpatialTreeItem,
} from '@thatopen/fragments';
import {
  computeIfcFingerprint,
  DEFAULT_IFC_PROJECT_UNITS,
  extractIfcQuantities,
  isSupportedQuantityCategory,
  resolveIfcUnitRecord,
  type IfcElementExtractionInput,
  type IfcProjectUnits,
  type IfcQuantityExtractionResult,
  type IfcRawPropertyGroup,
} from '@/lib/ifc-quantities';
import {
  auditSourceIfcElements,
  computeThreeStageCompleteness,
  inspectModelTileVisibility,
  isLodWireframeTile,
  OPENING_VOID_TYPES,
  registerMissingSourceClasses,
  SPATIAL_AND_NON_PHYSICAL_TYPES,
  type IfcSourceAudit,
  type IfcTileVisibilitySnapshot,
} from '@/lib/ifc-completeness';

export type IfcStoreyInfo = {
  id: string;
  localId: number;
  name: string;
  elevation: number | null;
  elementCount: number;
};

export type IfcCategoryInfo = {
  id: string;
  label: string;
  elementCount: number;
};

export type IfcPropertyEntry = {
  name: string;
  value: string;
};

export type IfcPropertyGroup = {
  name: string;
  kind: 'properties' | 'quantities';
  entries: IfcPropertyEntry[];
};

export type IfcElementProperties = {
  localId: number;
  globalId: string | null;
  name: string | null;
  ifcType: string;
  storeyName: string | null;
  objectType: string | null;
  tag: string | null;
  bounds: { width: number; depth: number; height: number } | null;
  groups: IfcPropertyGroup[];
};

export type IfcMaterialMode = 'original' | 'category';

export type IfcStyleDiagnostics = {
  ifcSurfaceStyleCount: number;
  ifcColourRgbCount: number;
  ifcStyledItemCount: number;
  fragmentsMaterialCount: number;
  distinctNonWhiteColors: number;
  transparentMaterialCount: number;
  hasMeaningfulOriginalColors: boolean;
  initialMode: IfcMaterialMode;
};

export type IfcImportMissingType = {
  ifcType: string;
  label: string;
  sourceCount: number;
  importedCount: number;
  missingCount: number;
  reason: 'no_geometry' | 'problematic_geometry' | 'unsupported_class';
};

export type IfcGeometryTypeCount = {
  ifcType: string;
  count: number;
};

export type IfcImportReport = {
  hasSourceCounts: boolean;
  hasThreeStageAudit: boolean;
  sourcePhysicalCount: number;
  importedPhysicalCount: number;
  importedTotalCount: number;
  visibleSolidCount: number;
  visibleAnyTileCount: number;
  wireOnlyCount: number;
  missingPhysicalCount: number;
  missingStage2To3Count: number;
  coveragePercent: number | null;
  visiblePercent: number | null;
  openingVoidCount: number;
  spatialElementCount: number;
  emptySourceGeometryCount: number;
  addedClassFilterCount: number;
  visibleTileCount: number;
  wireTileCount: number;
  visibleItemsSetSize: number;
  lodMode: 'ALL_VISIBLE';
  rawShellFallbackUsed: boolean;
  recoveredElementCount: number;
  problematicGeometryCount: number;
  distanceSkippedCount: number;
  missingByType: IfcImportMissingType[];
  sourceGeometryTypes: IfcGeometryTypeCount[];
};

export type LoadedIfcInfo = {
  fileName: string;
  fileSizeBytes: number;
  geometryItems: number;
  categories: string[];
  categoryItems: IfcCategoryInfo[];
  storeys: IfcStoreyInfo[];
  dimensions: { width: number; height: number; depth: number } | null;
  styleDiagnostics: IfcStyleDiagnostics;
  importReport: IfcImportReport;
};

export type IfcLoadStage = 'initializing' | 'reading' | 'parsing' | 'framing';

export interface IfcViewerCallbacks {
  onSelectionChange?: (selection: IfcElementProperties | null, loading: boolean) => void;
}

export interface IfcViewerController {
  loadFile(file: File, onStage?: (stage: IfcLoadStage) => void): Promise<LoadedIfcInfo>;
  clearModel(): Promise<void>;
  fitModel(): Promise<void>;
  resetCamera(): Promise<void>;
  zoomBy(factor: number): Promise<void>;
  setStoreyVisibility(storeyId: string, visible: boolean): Promise<void>;
  setCategoryVisibility(categoryId: string, visible: boolean): Promise<void>;
  restoreAllVisibility(): Promise<void>;
  setMaterialMode(mode: IfcMaterialMode): Promise<void>;
  getMaterialMode(): IfcMaterialMode;
  clearSelection(): Promise<void>;
  selectElementByLocalId(localId: number): Promise<{ found: boolean; hidden: boolean }>;
  extractQuantities(): Promise<IfcQuantityExtractionResult>;
  resize(): void;
  dispose(): void;
}

const DEFAULT_CAMERA_POSITION = new THREE.Vector3(18, 14, 18);
const DEFAULT_CAMERA_TARGET = new THREE.Vector3(0, 2, 0);
const BACKGROUND_HEX = '#191816';
const HIGHLIGHT_COLOR = '#c89f65';
const WASM_PATH = '/wasm/';
const FRAGMENTS_WORKER_URL = '/wasm/fragments-worker.mjs';

type CategoryMaterialSpec = {
  hex: string;
  opacity: number;
  transparent: boolean;
  depthWrite: boolean;
};

// Balanced architectural fallback palette calibrated for ACESFilmic on dark obsidian backdrop
const CATEGORY_FALLBACK_SPECS: Record<string, CategoryMaterialSpec> = {
  IFCWALL: { hex: '#c7bca9', opacity: 1, transparent: false, depthWrite: true },
  IFCWALLSTANDARDCASE: { hex: '#c7bca9', opacity: 1, transparent: false, depthWrite: true },
  IFCSLAB: { hex: '#a3a8ad', opacity: 1, transparent: false, depthWrite: true },
  IFCSLABSTANDARDCASE: { hex: '#a3a8ad', opacity: 1, transparent: false, depthWrite: true },
  IFCFOOTING: { hex: '#6d7175', opacity: 1, transparent: false, depthWrite: true },
  IFCPILE: { hex: '#64686d', opacity: 1, transparent: false, depthWrite: true },
  IFCROOF: { hex: '#787570', opacity: 1, transparent: false, depthWrite: true },
  IFCCOLUMN: { hex: '#616870', opacity: 1, transparent: false, depthWrite: true },
  IFCBEAM: { hex: '#545c66', opacity: 1, transparent: false, depthWrite: true },
  IFCMEMBER: { hex: '#5b636c', opacity: 1, transparent: false, depthWrite: true },
  IFCDOOR: { hex: '#8f5e39', opacity: 1, transparent: false, depthWrite: true },
  IFCWINDOW: { hex: '#6ba4cf', opacity: 0.44, transparent: true, depthWrite: false },
  IFCCURTAINWALL: { hex: '#739bb8', opacity: 0.52, transparent: true, depthWrite: false },
  IFCSTAIR: { hex: '#8e8980', opacity: 1, transparent: false, depthWrite: true },
  IFCSTAIRFLIGHT: { hex: '#8e8980', opacity: 1, transparent: false, depthWrite: true },
  IFCRAMP: { hex: '#8e8980', opacity: 1, transparent: false, depthWrite: true },
  IFCRAMPFLIGHT: { hex: '#8e8980', opacity: 1, transparent: false, depthWrite: true },
  IFCRAILING: { hex: '#50555c', opacity: 1, transparent: false, depthWrite: true },
  IFCPLATE: { hex: '#b5afa4', opacity: 1, transparent: false, depthWrite: true },
  IFCCOVERING: { hex: '#b5afa4', opacity: 1, transparent: false, depthWrite: true },
  IFCFURNISHINGELEMENT: { hex: '#9b7e5c', opacity: 1, transparent: false, depthWrite: true },
  IFCFURNITURE: { hex: '#9b7e5c', opacity: 1, transparent: false, depthWrite: true },
  IFCSITE: { hex: '#7b8473', opacity: 1, transparent: false, depthWrite: true },
  IFCSPACE: { hex: '#7ea4c4', opacity: 0.18, transparent: true, depthWrite: false },
  IFCBUILDINGELEMENTPROXY: { hex: '#8c9197', opacity: 1, transparent: false, depthWrite: true },
};

const DEFAULT_FALLBACK_SPEC: CategoryMaterialSpec = {
  hex: '#9da1a6',
  opacity: 1,
  transparent: false,
  depthWrite: true,
};

function getCategoryFallbackDefinition(category: string | undefined) {
  const spec =
    (category ? CATEGORY_FALLBACK_SPECS[category.toUpperCase()] : undefined) ??
    DEFAULT_FALLBACK_SPEC;
  return {
    color: new THREE.Color(spec.hex),
    renderedFaces: RenderedFaces.TWO,
    opacity: spec.opacity,
    transparent: spec.transparent,
    depthTest: true,
    depthWrite: spec.depthWrite,
  };
}

function scanIfcStyleEntities(bytes: Uint8Array): {
  ifcSurfaceStyleCount: number;
  ifcColourRgbCount: number;
  ifcStyledItemCount: number;
} {
  const decoder = new TextDecoder('latin1');
  const chunkSize = 1024 * 1024;
  const overlap = 64;
  let ifcSurfaceStyleCount = 0;
  let ifcColourRgbCount = 0;
  let ifcStyledItemCount = 0;
  let offset = 0;

  while (offset < bytes.byteLength) {
    const end = Math.min(offset + chunkSize, bytes.byteLength);
    const slice = bytes.subarray(offset, end);
    const text = decoder.decode(slice);
    const surfaceMatches = text.match(/IFCSURFACESTYLE\s*\(/gi);
    const colourMatches = text.match(/IFCCOLOURRGB\s*\(/gi);
    const styledMatches = text.match(/IFCSTYLEDITEM\s*\(/gi);
    if (surfaceMatches) ifcSurfaceStyleCount += surfaceMatches.length;
    if (colourMatches) ifcColourRgbCount += colourMatches.length;
    if (styledMatches) ifcStyledItemCount += styledMatches.length;
    if (end >= bytes.byteLength) break;
    offset = end - overlap;
  }

  return { ifcSurfaceStyleCount, ifcColourRgbCount, ifcStyledItemCount };
}

function evaluateModelMaterials(
  sourceCounts: {
    ifcSurfaceStyleCount: number;
    ifcColourRgbCount: number;
    ifcStyledItemCount: number;
  },
  rawMaterials: Iterable<{ r: number; g: number; b: number; a: number }>,
): IfcStyleDiagnostics {
  let fragmentsMaterialCount = 0;
  let transparentMaterialCount = 0;
  const nonWhiteBuckets = new Set<string>();

  for (const m of rawMaterials) {
    fragmentsMaterialCount += 1;
    const isTransparent = m.a < 245;
    if (isTransparent) {
      transparentMaterialCount += 1;
      continue;
    }
    const isNearWhite = m.r >= 235 && m.g >= 235 && m.b >= 235;
    if (!isNearWhite) {
      const rq = Math.round(m.r / 16);
      const gq = Math.round(m.g / 16);
      const bq = Math.round(m.b / 16);
      nonWhiteBuckets.add(`${rq}-${gq}-${bq}`);
    }
  }

  const distinctNonWhiteColors = nonWhiteBuckets.size;
  const hasMeaningfulOriginalColors =
    distinctNonWhiteColors >= 2 ||
    (distinctNonWhiteColors >= 1 && transparentMaterialCount >= 1 && fragmentsMaterialCount >= 3);

  return {
    ...sourceCounts,
    fragmentsMaterialCount,
    distinctNonWhiteColors,
    transparentMaterialCount,
    hasMeaningfulOriginalColors,
    initialMode: hasMeaningfulOriginalColors ? 'original' : 'category',
  };
}

const TRACKED_GEOMETRY_REP_TYPES = [
  'IFCMAPPEDITEM',
  'IFCEXTRUDEDAREASOLID',
  'IFCBOOLEANRESULT',
  'IFCBOOLEANCLIPPINGRESULT',
  'IFCFACETEDBREP',
  'IFCADVANCEDBREP',
  'IFCTRIANGULATEDFACESET',
  'IFCPOLYGONALFACESET',
  'IFCSWEPTDISKSOLID',
  'IFCSURFACECURVESWEPTAREASOLID',
  'IFCREVOLVEDAREASOLID',
];

const DEFAULT_ELEMENT_CLASSES: Set<number> = new Set(ifcClasses.elements);

const SUPPORTED_PHYSICAL_ELEMENT_TYPES: Set<string> = (() => {
  const set = new Set<string>();
  for (const typeId of ifcClasses.elements) {
    const name = ifcCategoryMap[typeId]?.toUpperCase();
    if (!name) continue;
    if (SPATIAL_AND_NON_PHYSICAL_TYPES.has(name) || OPENING_VOID_TYPES.has(name)) {
      continue;
    }
    set.add(name);
  }
  return set;
})();

type RawImportMetadata = {
  importSettings?: {
    sourceCounts?: Record<string, number>;
    retainedCounts?: Record<string, number>;
  };
};

function extractSourceGeometryTypes(metadata: unknown): IfcGeometryTypeCount[] {
  const rawSourceCounts = (metadata as RawImportMetadata | null)?.importSettings?.sourceCounts;
  if (!rawSourceCounts || typeof rawSourceCounts !== 'object') return [];
  const sourceCountsUpper = new Map<string, number>();
  for (const [key, val] of Object.entries(rawSourceCounts)) {
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      const upper = key.toUpperCase();
      sourceCountsUpper.set(upper, (sourceCountsUpper.get(upper) ?? 0) + val);
    }
  }
  const sourceGeometryTypes: IfcGeometryTypeCount[] = [];
  for (const repType of TRACKED_GEOMETRY_REP_TYPES) {
    const count = sourceCountsUpper.get(repType);
    if (count && count > 0) {
      sourceGeometryTypes.push({ ifcType: repType, count });
    }
  }
  return sourceGeometryTypes;
}

function buildImportReport(params: {
  metadata: unknown;
  sourceAudit: IfcSourceAudit | null;
  tileVisibility: IfcTileVisibilitySnapshot;
  geometryIds: number[];
  categoryItems: IfcCategoryInfo[];
  addedClassFilterCount: number;
  rawShellFallbackUsed: boolean;
  recoveredElementCount: number;
  problematicGeometryCount: number;
  distanceSkippedCount: number;
}): IfcImportReport {
  const {
    metadata,
    sourceAudit,
    tileVisibility,
    geometryIds,
    categoryItems,
    addedClassFilterCount,
    rawShellFallbackUsed,
    recoveredElementCount,
    problematicGeometryCount,
    distanceSkippedCount,
  } = params;

  const sourceGeometryTypes = extractSourceGeometryTypes(metadata);

  if (sourceAudit) {
    const threeStage = computeThreeStageCompleteness({
      sourceAudit,
      importedGeometryIds: geometryIds,
      tileVisibility,
      defaultElementClasses: DEFAULT_ELEMENT_CLASSES,
      problematicGeometryCount,
    });

    return {
      hasSourceCounts: true,
      hasThreeStageAudit: true,
      sourcePhysicalCount: threeStage.sourcePhysicalCount,
      importedPhysicalCount: threeStage.importedPhysicalCount,
      importedTotalCount: threeStage.importedTotalCount,
      visibleSolidCount: threeStage.visibleSolidCount,
      visibleAnyTileCount: threeStage.visibleAnyTileCount,
      wireOnlyCount: threeStage.wireOnlyCount,
      missingPhysicalCount: threeStage.missingStage1To2Count,
      missingStage2To3Count: threeStage.missingStage2To3Count,
      coveragePercent: threeStage.importedPercent,
      visiblePercent: threeStage.visiblePercent,
      openingVoidCount: sourceAudit.openingVoidCount,
      spatialElementCount: sourceAudit.spatialWithGeomCount,
      emptySourceGeometryCount: sourceAudit.emptyGeometryElementCount,
      addedClassFilterCount,
      visibleTileCount: tileVisibility.solidTileCount,
      wireTileCount: tileVisibility.wireTileCount,
      visibleItemsSetSize: tileVisibility.visibleItemsSetSize,
      lodMode: 'ALL_VISIBLE',
      rawShellFallbackUsed,
      recoveredElementCount,
      problematicGeometryCount,
      distanceSkippedCount,
      missingByType: threeStage.missingByType.map((entry) => ({
        ...entry,
        label: formatCategoryLabel(entry.ifcType),
      })),
      sourceGeometryTypes,
    };
  }

  // Fallback when direct web-ifc Stage 1 audit is unavailable: derive Stage 2/3 from live model data
  const importedPhysicalIds: number[] = [];
  const importedByType = new Map<string, number>();
  let importedPhysicalFallback = 0;
  for (const item of categoryItems) {
    const upper = item.id.toUpperCase();
    importedByType.set(upper, (importedByType.get(upper) ?? 0) + item.elementCount);
    if (!SPATIAL_AND_NON_PHYSICAL_TYPES.has(upper) && !OPENING_VOID_TYPES.has(upper)) {
      importedPhysicalFallback += item.elementCount;
    }
  }
  for (const id of geometryIds) {
    importedPhysicalIds.push(id);
  }
  let visibleSolidCount = 0;
  let visibleAnyTileCount = 0;
  let wireOnlyCount = 0;
  for (const id of importedPhysicalIds) {
    const inSolid = tileVisibility.solidLocalIds.has(id);
    const inWire = tileVisibility.wireLocalIds.has(id);
    if (inSolid) {
      visibleSolidCount += 1;
      visibleAnyTileCount += 1;
    } else if (inWire) {
      visibleAnyTileCount += 1;
      wireOnlyCount += 1;
    }
  }
  const missingStage2To3Count = Math.max(0, importedPhysicalIds.length - visibleSolidCount);

  const rawSourceCounts = (metadata as RawImportMetadata | null)?.importSettings?.sourceCounts;
  const hasSourceCounts = Boolean(
    rawSourceCounts && typeof rawSourceCounts === 'object' && Object.keys(rawSourceCounts).length > 0,
  );

  if (!hasSourceCounts || !rawSourceCounts) {
    return {
      hasSourceCounts: false,
      hasThreeStageAudit: false,
      sourcePhysicalCount: 0,
      importedPhysicalCount: importedPhysicalFallback || geometryIds.length,
      importedTotalCount: geometryIds.length,
      visibleSolidCount,
      visibleAnyTileCount,
      wireOnlyCount,
      missingPhysicalCount: 0,
      missingStage2To3Count,
      coveragePercent: null,
      visiblePercent: null,
      openingVoidCount: 0,
      spatialElementCount: 0,
      emptySourceGeometryCount: 0,
      addedClassFilterCount,
      visibleTileCount: tileVisibility.solidTileCount,
      wireTileCount: tileVisibility.wireTileCount,
      visibleItemsSetSize: tileVisibility.visibleItemsSetSize,
      lodMode: 'ALL_VISIBLE',
      rawShellFallbackUsed,
      recoveredElementCount,
      problematicGeometryCount,
      distanceSkippedCount,
      missingByType: [],
      sourceGeometryTypes,
    };
  }

  const sourceCountsUpper = new Map<string, number>();
  for (const [key, val] of Object.entries(rawSourceCounts)) {
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      const upper = key.toUpperCase();
      sourceCountsUpper.set(upper, (sourceCountsUpper.get(upper) ?? 0) + val);
    }
  }

  let sourcePhysicalCount = 0;
  let importedPhysicalCount = 0;
  let openingVoidCount = 0;
  let spatialElementCount = 0;
  const missingByType: IfcImportMissingType[] = [];

  for (const [upper, count] of sourceCountsUpper) {
    if (OPENING_VOID_TYPES.has(upper)) {
      openingVoidCount += count;
      continue;
    }
    if (SPATIAL_AND_NON_PHYSICAL_TYPES.has(upper)) {
      spatialElementCount += count;
      continue;
    }
    if (!SUPPORTED_PHYSICAL_ELEMENT_TYPES.has(upper)) {
      continue;
    }
    const importedCount = Math.min(count, importedByType.get(upper) ?? 0);
    const missingCount = count - importedCount;
    sourcePhysicalCount += count;
    importedPhysicalCount += importedCount;
    if (missingCount > 0) {
      missingByType.push({
        ifcType: upper,
        label: formatCategoryLabel(upper),
        sourceCount: count,
        importedCount,
        missingCount,
        reason: problematicGeometryCount > 0 ? 'problematic_geometry' : 'no_geometry',
      });
    }
  }

  missingByType.sort((a, b) => b.missingCount - a.missingCount || a.label.localeCompare(b.label));

  const missingPhysicalCount = Math.max(0, sourcePhysicalCount - importedPhysicalCount);
  const coveragePercent =
    sourcePhysicalCount > 0
      ? Number(((importedPhysicalCount / sourcePhysicalCount) * 100).toFixed(1))
      : null;

  return {
    hasSourceCounts: true,
    hasThreeStageAudit: false,
    sourcePhysicalCount,
    importedPhysicalCount,
    importedTotalCount: geometryIds.length,
    visibleSolidCount,
    visibleAnyTileCount,
    wireOnlyCount,
    missingPhysicalCount,
    missingStage2To3Count,
    coveragePercent,
    visiblePercent: null,
    openingVoidCount,
    spatialElementCount,
    emptySourceGeometryCount: 0,
    addedClassFilterCount,
    visibleTileCount: tileVisibility.solidTileCount,
    wireTileCount: tileVisibility.wireTileCount,
    visibleItemsSetSize: tileVisibility.visibleItemsSetSize,
    lodMode: 'ALL_VISIBLE',
    rawShellFallbackUsed,
    recoveredElementCount,
    problematicGeometryCount,
    distanceSkippedCount,
    missingByType,
    sourceGeometryTypes,
  };
}

const PRIORITY_CATEGORIES = [
  'IFCWALL',
  'IFCWALLSTANDARDCASE',
  'IFCSLAB',
  'IFCDOOR',
  'IFCWINDOW',
  'IFCCOLUMN',
  'IFCBEAM',
  'IFCSTAIR',
  'IFCSTAIRFLIGHT',
  'IFCROOF',
  'IFCRAILING',
  'IFCCURTAINWALL',
  'IFCFOOTING',
  'IFCMEMBER',
  'IFCPLATE',
  'IFCFURNISHINGELEMENT',
  'IFCFURNITURE',
];

const CATEGORY_LABELS: Record<string, string> = {
  IFCWALL: 'Walls',
  IFCWALLSTANDARDCASE: 'Walls (Standard)',
  IFCSLAB: 'Slabs',
  IFCDOOR: 'Doors',
  IFCWINDOW: 'Windows',
  IFCCOLUMN: 'Columns',
  IFCBEAM: 'Beams',
  IFCSTAIR: 'Stairs',
  IFCSTAIRFLIGHT: 'Stair Flights',
  IFCROOF: 'Roofs',
  IFCRAILING: 'Railings',
  IFCCURTAINWALL: 'Curtain Walls',
  IFCFOOTING: 'Footings',
  IFCPILE: 'Piles',
  IFCMEMBER: 'Members',
  IFCPLATE: 'Plates',
  IFCRAMP: 'Ramps',
  IFCRAMPFLIGHT: 'Ramp Flights',
  IFCCOVERING: 'Coverings',
  IFCFURNISHINGELEMENT: 'Furniture',
  IFCFURNITURE: 'Furniture',
  IFCBUILDINGELEMENTPROXY: 'Generic Elements',
  IFCFLOWSEGMENT: 'Flow Segments',
  IFCFLOWTERMINAL: 'Flow Terminals',
  IFCFLOWFITTING: 'Flow Fittings',
  IFCSPACE: 'Spaces',
  IFCSITE: 'Site',
};

function formatCategoryLabel(category: string): string {
  const upper = category.toUpperCase();
  if (CATEGORY_LABELS[upper]) return CATEGORY_LABELS[upper];
  return category.replace(/^IFC/i, '').replace(/([a-z])([A-Z])/g, '$1 $2');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isItemAttribute(value: unknown): value is ItemAttribute {
  return Boolean(
    value && typeof value === 'object' && !Array.isArray(value) && 'value' in value,
  );
}

function readAttrValue(item: ItemData | undefined, key: string): unknown {
  if (!item) return null;
  const entry = item[key];
  if (isItemAttribute(entry)) {
    return entry.value ?? null;
  }
  return null;
}

function readAttrString(item: ItemData | undefined, key: string): string | null {
  const val = readAttrValue(item, key);
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    return String(val);
  }
  return null;
}

function readAttrNumber(item: ItemData | undefined, key: string): number | null {
  const val = readAttrValue(item, key);
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function formatIfcScalar(value: unknown, unit?: string | null): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    const formatted = Number.isInteger(value)
      ? value.toString()
      : Number(value.toFixed(4)).toString();
    return unit ? `${formatted} ${unit}` : formatted;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    return unit ? `${trimmed} ${unit}` : trimmed;
  }
  if (Array.isArray(value)) {
    const parts = value
      .map((entry) => {
        if (isItemAttribute(entry)) return formatIfcScalar(entry.value);
        return formatIfcScalar(entry);
      })
      .filter((v): v is string => v !== null);
    return parts.length > 0 ? parts.join(', ') : null;
  }
  return null;
}

function extractPropertyGroups(item: ItemData | undefined): IfcPropertyGroup[] {
  if (!item) return [];
  const groups: IfcPropertyGroup[] = [];
  const seenGroupKeys = new Set<string>();

  const processRelationNode = (node: ItemData) => {
    const rawCategory = readAttrString(node, '_category')?.toUpperCase() ?? '';
    const groupName = readAttrString(node, 'Name') ?? '';

    const hasProperties = Array.isArray(node['HasProperties']) ? node['HasProperties'] : null;
    if (hasProperties && hasProperties.length > 0) {
      const entries: IfcPropertyEntry[] = [];
      for (const prop of hasProperties) {
        const propName = readAttrString(prop, 'Name');
        if (!propName) continue;
        const unit = readAttrString(prop, 'Unit');
        const valueRaw =
          readAttrValue(prop, 'NominalValue') ??
          readAttrValue(prop, 'EnumerationValues') ??
          readAttrValue(prop, 'ListValues') ??
          readAttrValue(prop, 'LowerBoundValue');
        const formatted = formatIfcScalar(valueRaw, unit);
        if (formatted !== null) {
          entries.push({ name: propName, value: formatted });
        }
      }
      if (entries.length > 0) {
        const label = groupName || 'Properties';
        const key = `p:${label}:${entries.length}`;
        if (!seenGroupKeys.has(key)) {
          seenGroupKeys.add(key);
          groups.push({ name: label, kind: 'properties', entries });
        }
      }
    }

    const quantities = Array.isArray(node['Quantities']) ? node['Quantities'] : null;
    if (quantities && quantities.length > 0) {
      const entries: IfcPropertyEntry[] = [];
      const qtyFields: Array<{ field: string; fallbackUnit?: string }> = [
        { field: 'LengthValue', fallbackUnit: 'm' },
        { field: 'AreaValue', fallbackUnit: 'm²' },
        { field: 'VolumeValue', fallbackUnit: 'm³' },
        { field: 'WeightValue', fallbackUnit: 'kg' },
        { field: 'CountValue' },
        { field: 'TimeValue', fallbackUnit: 's' },
      ];
      for (const qty of quantities) {
        const qtyName = readAttrString(qty, 'Name');
        if (!qtyName) continue;
        const explicitUnit = readAttrString(qty, 'Unit');
        for (const { field, fallbackUnit } of qtyFields) {
          const val = readAttrValue(qty, field);
          if (val !== null && val !== undefined) {
            const unit = explicitUnit ?? (typeof val === 'number' ? fallbackUnit : undefined);
            const formatted = formatIfcScalar(val, unit);
            if (formatted !== null) {
              entries.push({ name: qtyName, value: formatted });
              break;
            }
          }
        }
      }
      if (entries.length > 0) {
        const label = groupName || 'Quantities';
        const key = `q:${label}:${entries.length}`;
        if (!seenGroupKeys.has(key)) {
          seenGroupKeys.add(key);
          groups.push({ name: label, kind: 'quantities', entries });
        }
      }
    }

    // Some IFC type relations nest HasPropertySets inside IsDefinedBy
    const hasPropertySets = node['HasPropertySets'];
    if (rawCategory.includes('TYPE') && Array.isArray(hasPropertySets)) {
      for (const pset of hasPropertySets) {
        processRelationNode(pset);
      }
    }
  };

  const definedBy = Array.isArray(item['IsDefinedBy']) ? item['IsDefinedBy'] : [];
  for (const rel of definedBy) {
    processRelationNode(rel);
  }

  return groups;
}

function extractRawPropertyGroupsForQuantities(item: ItemData | undefined): IfcRawPropertyGroup[] {
  if (!item) return [];
  const groups: IfcRawPropertyGroup[] = [];

  const processNode = (node: ItemData) => {
    const rawCategory = readAttrString(node, '_category')?.toUpperCase() ?? '';
    const groupName = readAttrString(node, 'Name') ?? '';

    const hasProperties = node['HasProperties'];
    if (Array.isArray(hasProperties) && hasProperties.length > 0) {
      const properties: NonNullable<IfcRawPropertyGroup['properties']> = [];
      for (const prop of hasProperties) {
        const name = readAttrString(prop, 'Name');
        if (!name) continue;
        const unit = readAttrString(prop, 'Unit');
        const value = readAttrValue(prop, 'NominalValue');
        if (value !== null && value !== undefined) {
          properties.push({ name, value, unit });
        }
      }
      if (properties.length > 0) {
        groups.push({ name: groupName || 'PropertySet', kind: 'properties', properties });
      }
    }

    const quantitiesRaw = node['Quantities'];
    if (Array.isArray(quantitiesRaw) && quantitiesRaw.length > 0) {
      const quantities: NonNullable<IfcRawPropertyGroup['quantities']> = [];
      const fields = [
        'LengthValue',
        'AreaValue',
        'VolumeValue',
        'CountValue',
        'WeightValue',
      ] as const;
      for (const qty of quantitiesRaw) {
        const name = readAttrString(qty, 'Name');
        if (!name) continue;
        const unit = readAttrString(qty, 'Unit');
        for (const field of fields) {
          const val = readAttrNumber(qty, field);
          if (val !== null) {
            quantities.push({ name, field, value: val, unit });
            break;
          }
        }
      }
      if (quantities.length > 0) {
        groups.push({ name: groupName || 'QuantitySet', kind: 'quantities', quantities });
      }
    }

    const hasPropertySets = node['HasPropertySets'];
    if (rawCategory.includes('TYPE') && Array.isArray(hasPropertySets)) {
      for (const pset of hasPropertySets) {
        processNode(pset);
      }
    }
  };

  const definedBy = item['IsDefinedBy'];
  if (Array.isArray(definedBy)) {
    for (const rel of definedBy) {
      processNode(rel);
    }
  }

  return groups;
}

async function detectIfcProjectUnits(model: FragmentsModel): Promise<IfcProjectUnits> {
  const units: IfcProjectUnits = { ...DEFAULT_IFC_PROJECT_UNITS };
  try {
    const byCat = await model.getItemsOfCategories([/^IFCSIUNIT$/i, /^IFCCONVERSIONBASEDUNIT$/i]);
    const siIds = byCat['IFCSIUNIT'] ?? [];
    const convIds = byCat['IFCCONVERSIONBASEDUNIT'] ?? [];
    const allUnitIds = [...siIds, ...convIds];
    if (allUnitIds.length === 0) return units;

    const items = await model.getItemsData(allUnitIds, {
      attributesDefault: true,
      relationsDefault: { attributes: false, relations: false },
    });
    for (const item of items) {
      const unitType = readAttrString(item, 'UnitType');
      const name = readAttrString(item, 'Name');
      const prefix = readAttrString(item, 'Prefix');
      const resolved = resolveIfcUnitRecord(unitType, name, prefix);
      if (!resolved) continue;
      if (resolved.kind === 'length' && !units.lengthKnown) {
        units.length = resolved.unit;
        units.lengthKnown = true;
      } else if (resolved.kind === 'area' && !units.areaKnown) {
        units.area = resolved.unit;
        units.areaKnown = true;
      } else if (resolved.kind === 'volume' && !units.volumeKnown) {
        units.volume = resolved.unit;
        units.volumeKnown = true;
      }
    }
  } catch {
    // Graceful fallback: assumes meters with explicit warning flag
  }
  return units;
}

function collectDescendantLocalIds(node: SpatialTreeItem, out: Set<number>): void {
  if (typeof node.localId === 'number' && Number.isFinite(node.localId)) {
    out.add(node.localId);
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      collectDescendantLocalIds(child, out);
    }
  }
}

function collectStoreyNodes(node: SpatialTreeItem, out: SpatialTreeItem[]): void {
  if (node.category?.toUpperCase() === 'IFCBUILDINGSTOREY') {
    if (typeof node.localId === 'number') {
      out.push(node);
      return;
    }
    // Fragments groups sibling entities under a category wrapper node with localId: null
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        if (typeof child.localId === 'number') {
          out.push(child);
        } else {
          collectStoreyNodes(child, out);
        }
      }
      return;
    }
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      collectStoreyNodes(child, out);
    }
  }
}

function detectSoftwareGl(): boolean {
  try {
    const probe = document.createElement('canvas');
    const gl =
      (probe.getContext('webgl2') as WebGL2RenderingContext | null) ??
      (probe.getContext('webgl') as WebGLRenderingContext | null);
    if (!gl) return false;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (!ext) return false;
    const renderer = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? '');
    return /swiftshader|llvmpipe|software|mesa/i.test(renderer);
  } catch {
    return false;
  }
}

export function isWebGlAvailable(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    return Boolean(
      window.WebGLRenderingContext &&
        (canvas.getContext('webgl2') || canvas.getContext('webgl')),
    );
  } catch {
    return false;
  }
}

function humanizeIfcError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  if (/webgl/i.test(raw)) {
    return 'WebGL is unavailable or blocked in this browser. Enable hardware acceleration or try a modern browser.';
  }
  if (/wasm|web-ifc|instantiate|compile/i.test(raw)) {
    return 'The IFC parser engine (WebAssembly) failed to load. Refresh the page and try again.';
  }
  if (/worker/i.test(raw)) {
    return 'The 3D geometry worker failed to start. Refresh the page and try again.';
  }
  if (/empty|no geometry|no meshes|0 bytes/i.test(raw)) {
    return 'This IFC file did not contain renderable 3D geometry.';
  }
  if (/abort/i.test(raw)) {
    return 'Model loading was cancelled.';
  }
  if (raw.trim().length > 0 && raw.length < 220) {
    return raw;
  }
  return 'Could not parse this IFC file. Make sure it is a valid IFC2X3 or IFC4 model.';
}

function isBoxUsable(box: THREE.Box3): boolean {
  if (box.isEmpty()) return false;
  const size = box.getSize(new THREE.Vector3());
  return (
    Number.isFinite(size.x) &&
    Number.isFinite(size.y) &&
    Number.isFinite(size.z) &&
    size.length() > 0.001
  );
}

function buildReferenceGrid(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'ifc-reference-grid';

  const grid = new THREE.GridHelper(60, 30, 0x7c6443, 0x35312c);
  const mats = Array.isArray(grid.material) ? grid.material : [grid.material];
  for (const mat of mats) {
    mat.transparent = true;
    mat.opacity = 0.5;
    mat.depthWrite = false;
    mat.polygonOffset = true;
    mat.polygonOffsetFactor = 1;
    mat.polygonOffsetUnits = 1;
  }
  grid.position.y = -0.02;
  group.add(grid);

  return group;
}

export async function createIfcViewer(
  container: HTMLElement,
  callbacks?: IfcViewerCallbacks,
): Promise<IfcViewerController> {
  if (typeof window === 'undefined') {
    throw new Error('IFC viewer can only run in the browser.');
  }
  if (!isWebGlAvailable()) {
    throw new Error(
      'WebGL is unavailable in this browser. Please use a browser with WebGL enabled.',
    );
  }

  const isSoftwareGl = detectSoftwareGl();
  const components = new OBC.Components();

  const worlds = components.get(OBC.Worlds);
  const world = worlds.create<OBC.SimpleScene, OBC.OrthoPerspectiveCamera, OBC.SimpleRenderer>();

  const sceneComponent = new OBC.SimpleScene(components);
  sceneComponent.setup({
    backgroundColor: new THREE.Color(BACKGROUND_HEX),
    directionalLight: {
      color: new THREE.Color('#fff2dc'),
      intensity: 1.35,
      position: new THREE.Vector3(24, 36, 18),
    },
    ambientLight: {
      color: new THREE.Color('#d4deeb'),
      intensity: 0.14,
    },
  });
  world.scene = sceneComponent;

  const rendererComponent = new OBC.SimpleRenderer(components, container, {
    antialias: !isSoftwareGl,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: false,
  });
  rendererComponent.three.setPixelRatio(
    isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2),
  );
  rendererComponent.three.toneMapping = THREE.ACESFilmicToneMapping;
  rendererComponent.three.toneMappingExposure = 0.92;
  rendererComponent.three.outputColorSpace = THREE.SRGBColorSpace;
  rendererComponent.three.shadowMap.enabled = !isSoftwareGl;
  rendererComponent.three.shadowMap.type = THREE.PCFSoftShadowMap;
  world.renderer = rendererComponent;

  const cameraComponent = new OBC.OrthoPerspectiveCamera(components);
  cameraComponent.orbitMinDistance = 0.25;
  cameraComponent.orbitMaxDistance = 5000;
  world.camera = cameraComponent;

  const scene = world.scene.three;
  scene.background = new THREE.Color(BACKGROUND_HEX);

  const keyLight = sceneComponent.directionalLights.values().next().value ?? null;
  if (keyLight) {
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(2048, 2048);
    keyLight.shadow.bias = -0.0004;
    keyLight.shadow.normalBias = 0.03;
    keyLight.shadow.radius = 2.5;
    scene.add(keyLight.target);
  }

  // Balanced cool/warm sky-ground fill for readable shaded facades without washing colors out
  const hemiLight = new THREE.HemisphereLight('#bfd0e6', '#3d3428', 0.45);
  scene.add(hemiLight);

  // Subtle rim light keeps rear facades legible against the dark backdrop
  const rimLight = new THREE.DirectionalLight('#b9c6d6', 0.32);
  rimLight.position.set(-22, 16, -24);
  scene.add(rimLight);

  let pmremGenerator: THREE.PMREMGenerator | null = null;
  let envRenderTarget: THREE.WebGLRenderTarget | null = null;
  try {
    pmremGenerator = new THREE.PMREMGenerator(rendererComponent.three);
    const roomEnv = new RoomEnvironment();
    envRenderTarget = pmremGenerator.fromScene(roomEnv, 0.04);
    scene.environment = envRenderTarget.texture;
    // Keep diffuse IBL restrained so MeshLambertMaterial colors and shading stay rich
    scene.environmentIntensity = 0.22;
    roomEnv.dispose();
  } catch {
    // Non-fatal: direct + hemisphere lights still illuminate the IFC model
  }

  const grid = buildReferenceGrid();
  scene.add(grid);

  const shadowGround = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.ShadowMaterial({ opacity: 0.36, depthWrite: false }),
  );
  shadowGround.rotation.x = -Math.PI / 2;
  shadowGround.position.y = -0.01;
  shadowGround.receiveShadow = true;
  shadowGround.visible = false;
  scene.add(shadowGround);

  const canvas = rendererComponent.three.domElement;
  canvas.style.display = 'block';
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.touchAction = 'none';
  canvas.style.cursor = 'grab';

  components.init();

  await cameraComponent.controls.setLookAt(
    DEFAULT_CAMERA_POSITION.x,
    DEFAULT_CAMERA_POSITION.y,
    DEFAULT_CAMERA_POSITION.z,
    DEFAULT_CAMERA_TARGET.x,
    DEFAULT_CAMERA_TARGET.y,
    DEFAULT_CAMERA_TARGET.z,
    false,
  );

  const fragments = components.get(OBC.FragmentsManager);
  fragments.init(FRAGMENTS_WORKER_URL);
  // Maximize LOD fidelity so small architectural elements aren't culled when framing the whole building
  fragments.core.settings.graphicsQuality = 1;

  const ifcLoader = components.get(OBC.IfcLoader);
  // Render both faces on thin slabs, glass panes, and single-shell IFC geometry
  ifcLoader.onIfcImporterInitialized.add((serializer) => {
    serializer.doubleSidedMaterials = true;
    serializer.distanceThreshold = null;
    serializer.includeImportSettings = true;
    serializer.parseOnce = true;
  });
  await ifcLoader.setup({
    autoSetWasm: false,
    wasm: {
      path: WASM_PATH,
      absolute: true,
    },
    webIfc: {
      COORDINATE_TO_ORIGIN: true,
    },
  });

  const highlightMaterial = {
    color: new THREE.Color(HIGHLIGHT_COLOR),
    renderedFaces: RenderedFaces.TWO,
    opacity: 0.92,
    transparent: true,
    depthTest: true,
    depthWrite: true,
  };

  // Active model & BIM index state
  let activeModel: FragmentsModel | null = null;
  let activeModelId: string | null = null;
  let activeModelFingerprint = '';
  let activeFileName = '';
  let homePosition = DEFAULT_CAMERA_POSITION.clone();
  let homeTarget = DEFAULT_CAMERA_TARGET.clone();
  let disposed = false;

  let allGeometryIds: number[] = [];
  let itemToStoreyId = new Map<number, string>();
  let itemToStoreyName = new Map<number, string>();
  let itemToCategory = new Map<number, string>();
  let hiddenStoreyIds = new Set<string>();
  let hiddenCategories = new Set<string>();
  let currentlyHiddenIds = new Set<number>();
  let selectedLocalId: number | null = null;
  let selectionSeq = 0;
  let currentMaterialMode: IfcMaterialMode = 'original';
  let tileListenerCleanup: (() => void) | null = null;

  const configureTileMesh = (mesh: THREE.Object3D) => {
    if (!(mesh instanceof THREE.Mesh)) return;
    // Leave Fragments' instanced LOD wireframe tiles untouched so box culling lines aren't corrupted
    if (isLodWireframeTile(mesh)) {
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      return;
    }
    const rawMats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    let hasOpaqueMat = false;
    for (const mat of rawMats) {
      if (!mat) continue;
      const isTransparent = mat.transparent || mat.opacity < 0.99;
      if (isTransparent) {
        if (!mat.transparent) {
          mat.transparent = true;
          mat.needsUpdate = true;
        }
        // Keep transparent glazing visible from both sides without blocking depth behind it
        if (mat.depthWrite) {
          mat.depthWrite = false;
          mat.needsUpdate = true;
        }
        if (mat.side !== THREE.DoubleSide) {
          mat.side = THREE.DoubleSide;
          mat.needsUpdate = true;
        }
        // Prevent zero-alpha (Transparency=1.0) or ultra-faint IFC glazing from vanishing completely
        if (currentMaterialMode === 'original' && mat.opacity < 0.25) {
          mat.opacity = 0.34;
          mat.needsUpdate = true;
        }
      } else {
        hasOpaqueMat = true;
      }
    }
    if (!isSoftwareGl) {
      mesh.castShadow = hasOpaqueMat;
      mesh.receiveShadow = hasOpaqueMat;
    }
  };

  const configureModelTiles = (model: FragmentsModel) => {
    for (const tile of model.tiles.values()) {
      configureTileMesh(tile);
    }
  };

  const applyCategoryColorsToModel = async (
    model: FragmentsModel,
    idsFilter?: number[],
  ): Promise<void> => {
    const groups = new Map<string, number[]>();
    const ids = idsFilter ?? allGeometryIds;
    for (const localId of ids) {
      const cat = itemToCategory.get(localId)?.toUpperCase() ?? 'DEFAULT';
      const bucket = groups.get(cat);
      if (bucket) {
        bucket.push(localId);
      } else {
        groups.set(cat, [localId]);
      }
    }
    for (const [cat, localIds] of groups) {
      if (localIds.length === 0) continue;
      await model.highlight(localIds, getCategoryFallbackDefinition(cat));
    }
  };

  const restoreElementBaseAppearance = async (
    model: FragmentsModel,
    localId: number,
  ): Promise<void> => {
    await model.resetHighlight([localId]);
    if (currentMaterialMode === 'category') {
      const cat = itemToCategory.get(localId)?.toUpperCase() ?? 'DEFAULT';
      await model.highlight([localId], getCategoryFallbackDefinition(cat));
    }
  };

  const applyMaterialMode = async (mode: IfcMaterialMode): Promise<void> => {
    currentMaterialMode = mode;
    if (!activeModel || disposed) return;
    const model = activeModel;
    await model.resetHighlight();
    if (mode === 'category') {
      await applyCategoryColorsToModel(model);
    }
    if (selectedLocalId !== null && !currentlyHiddenIds.has(selectedLocalId)) {
      await model.resetHighlight([selectedLocalId]);
      await model.highlight([selectedLocalId], highlightMaterial);
    }
    await fragments.core.update(true);
    configureModelTiles(model);
  };

  const detachTileListener = () => {
    if (tileListenerCleanup) {
      tileListenerCleanup();
      tileListenerCleanup = null;
    }
  };

  const resetBimIndex = () => {
    detachTileListener();
    allGeometryIds = [];
    itemToStoreyId = new Map();
    itemToStoreyName = new Map();
    itemToCategory = new Map();
    hiddenStoreyIds = new Set();
    hiddenCategories = new Set();
    currentlyHiddenIds = new Set();
    selectedLocalId = null;
    selectionSeq += 1;
    currentMaterialMode = 'original';
  };

  const scheduleFragmentsUpdate = (force = false) => {
    if (disposed || !fragments.initialized) return;
    try {
      void fragments.core.update(force);
    } catch {
      // Ignore update ticks during disposal
    }
  };

  const onCameraRest = () => scheduleFragmentsUpdate(true);
  const onCameraUpdate = () => scheduleFragmentsUpdate(false);
  cameraComponent.controls.addEventListener('rest', onCameraRest);
  cameraComponent.controls.addEventListener('update', onCameraUpdate);

  const handleResize = () => {
    if (disposed) return;
    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);
    rendererComponent.three.setSize(width, height, false);
    cameraComponent.updateAspect();
    scheduleFragmentsUpdate(true);
  };

  const resizeObserver = new ResizeObserver(() => handleResize());
  resizeObserver.observe(container);
  handleResize();

  async function applyVisibilityState(): Promise<void> {
    if (!activeModel || disposed) return;

    const desiredHidden = new Set<number>();
    if (hiddenStoreyIds.size > 0 || hiddenCategories.size > 0) {
      for (const localId of allGeometryIds) {
        const storeyId = itemToStoreyId.get(localId);
        const category = itemToCategory.get(localId);
        if (
          (storeyId && hiddenStoreyIds.has(storeyId)) ||
          (category && hiddenCategories.has(category))
        ) {
          desiredHidden.add(localId);
        }
      }
    }

    if (desiredHidden.size === 0 && currentlyHiddenIds.size === 0) {
      return;
    }

    if (desiredHidden.size === 0) {
      currentlyHiddenIds.clear();
      await activeModel.resetVisible();
      await fragments.core.update(true);
      return;
    }

    const toHide: number[] = [];
    const toShow: number[] = [];

    for (const id of desiredHidden) {
      if (!currentlyHiddenIds.has(id)) toHide.push(id);
    }
    for (const id of currentlyHiddenIds) {
      if (!desiredHidden.has(id)) toShow.push(id);
    }

    currentlyHiddenIds = desiredHidden;

    if (toShow.length > 0) {
      await activeModel.setVisible(toShow, true);
    }
    if (toHide.length > 0) {
      await activeModel.setVisible(toHide, false);
    }
    await fragments.core.update(true);
  }

  async function clearSelection(): Promise<void> {
    selectionSeq += 1;
    const prevId = selectedLocalId;
    selectedLocalId = null;
    if (activeModel && !disposed) {
      try {
        if (prevId !== null) {
          await restoreElementBaseAppearance(activeModel, prevId);
        } else if (currentMaterialMode === 'original') {
          await activeModel.resetHighlight();
        }
        await fragments.core.update(true);
        configureModelTiles(activeModel);
      } catch {
        // Ignore highlight reset errors
      }
    }
    callbacks?.onSelectionChange?.(null, false);
  }

  async function readElementProperties(
    model: FragmentsModel,
    localId: number,
  ): Promise<IfcElementProperties> {
    const category = itemToCategory.get(localId) ?? 'IFC Element';
    let globalId: string | null = null;
    try {
      const guids = await model.getGuidsByLocalIds([localId]);
      globalId = guids[0] ?? null;
    } catch {
      globalId = null;
    }

    let itemData: ItemData | undefined;
    try {
      const items = await model.getItemsData([localId], {
        attributesDefault: true,
        relations: {
          IsDefinedBy: { attributes: true, relations: true },
        },
        relationsDefault: { attributes: false, relations: false },
      });
      itemData = items[0];
    } catch {
      itemData = undefined;
    }

    const name = readAttrString(itemData, 'Name');
    const resolvedGlobalId = globalId ?? readAttrString(itemData, 'GlobalId');
    const ifcType = readAttrString(itemData, '_category') ?? category;
    const objectType = readAttrString(itemData, 'ObjectType');
    const tag = readAttrString(itemData, 'Tag');
    const storeyName = itemToStoreyName.get(localId) ?? null;

    let bounds: IfcElementProperties['bounds'] = null;
    try {
      const box = await model.getMergedBox([localId]);
      if (isBoxUsable(box)) {
        const size = box.getSize(new THREE.Vector3());
        bounds = {
          width: Number(size.x.toFixed(2)),
          depth: Number(size.z.toFixed(2)),
          height: Number(size.y.toFixed(2)),
        };
      }
    } catch {
      bounds = null;
    }

    const groups = extractPropertyGroups(itemData);

    return {
      localId,
      globalId: resolvedGlobalId,
      name,
      ifcType,
      storeyName,
      objectType,
      tag,
      bounds,
      groups,
    };
  }

  async function selectElementAtPoint(clientX: number, clientY: number): Promise<void> {
    if (!activeModel || disposed) return;
    const model = activeModel;

    let hitLocalId: number | null = null;
    try {
      const result = await model.raycast({
        camera: cameraComponent.three,
        mouse: new THREE.Vector2(clientX, clientY),
        dom: canvas,
      });
      if (result && typeof result.localId === 'number' && !currentlyHiddenIds.has(result.localId)) {
        hitLocalId = result.localId;
      }
    } catch {
      hitLocalId = null;
    }

    if (disposed || model !== activeModel) return;

    if (hitLocalId === null) {
      await clearSelection();
      return;
    }

    const seq = ++selectionSeq;
    const previousId = selectedLocalId;
    selectedLocalId = hitLocalId;

    callbacks?.onSelectionChange?.(null, true);

    try {
      if (previousId !== null && previousId !== hitLocalId) {
        await restoreElementBaseAppearance(model, previousId);
      }
      if (currentMaterialMode === 'category') {
        await model.resetHighlight([hitLocalId]);
      }
      await model.highlight([hitLocalId], highlightMaterial);
      await fragments.core.update(true);
      configureModelTiles(model);
    } catch {
      // Non-fatal: still display properties even if highlight fails
    }

    const props = await readElementProperties(model, hitLocalId);
    if (disposed || seq !== selectionSeq || model !== activeModel) return;
    callbacks?.onSelectionChange?.(props, false);
  }

  // Pointer tracking distinguishes genuine clicks/taps from orbits, pans, and multi-touch pinch
  const activePointers = new Map<
    number,
    { x: number; y: number; button: number; pointerType: string }
  >();
  let multiTouchActive = false;

  const onPointerDown = (event: PointerEvent) => {
    activePointers.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
      button: event.button,
      pointerType: event.pointerType,
    });
    if (activePointers.size > 1) {
      multiTouchActive = true;
    }
    if (event.pointerType === 'mouse' && event.button === 0) {
      canvas.style.cursor = 'grabbing';
    }
  };

  const onPointerUp = (event: PointerEvent) => {
    const start = activePointers.get(event.pointerId);
    activePointers.delete(event.pointerId);

    if (event.pointerType === 'mouse') {
      canvas.style.cursor = 'grab';
    }

    const wasMultiTouch = multiTouchActive;
    if (activePointers.size === 0) {
      multiTouchActive = false;
    }

    if (!start || wasMultiTouch || activePointers.size > 0 || !activeModel) {
      return;
    }
    if (event.pointerType === 'mouse' && start.button !== 0) {
      return;
    }

    const travel = Math.hypot(event.clientX - start.x, event.clientY - start.y);
    const maxTravel = event.pointerType === 'touch' ? 10 : 6;
    if (travel <= maxTravel) {
      void selectElementAtPoint(event.clientX, event.clientY);
    }
  };

  const onPointerCancel = (event: PointerEvent) => {
    activePointers.delete(event.pointerId);
    if (activePointers.size === 0) {
      multiTouchActive = false;
      canvas.style.cursor = 'grab';
    }
  };

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerCancel);

  async function computeModelBox(model: FragmentsModel): Promise<THREE.Box3> {
    const directBox = model.box?.clone();
    if (directBox && isBoxUsable(directBox)) return directBox;

    model.object.updateWorldMatrix(true, true);
    const objectBox = new THREE.Box3().setFromObject(model.object);
    if (isBoxUsable(objectBox)) return objectBox;

    const boxer = components.get(OBC.BoundingBoxer);
    boxer.list.clear();
    boxer.addFromModels();
    const combined = boxer.get();
    boxer.list.clear();
    return combined;
  }

  async function frameBox(box: THREE.Box3, transition = true): Promise<void> {
    if (!isBoxUsable(box)) {
      await cameraComponent.controls.setLookAt(
        DEFAULT_CAMERA_POSITION.x,
        DEFAULT_CAMERA_POSITION.y,
        DEFAULT_CAMERA_POSITION.z,
        DEFAULT_CAMERA_TARGET.x,
        DEFAULT_CAMERA_TARGET.y,
        DEFAULT_CAMERA_TARGET.z,
        transition,
      );
      scheduleFragmentsUpdate(true);
      return;
    }

    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 1);

    const cam = cameraComponent.three;
    if (cam instanceof THREE.PerspectiveCamera) {
      cam.near = Math.max(maxDim * 0.002, 0.05);
      cam.far = Math.max(maxDim * 50, 1000);
      cam.updateProjectionMatrix();
    }
    cameraComponent.orbitMaxDistance = Math.max(maxDim * 25, 500);
    cameraComponent.orbitMinDistance = Math.max(maxDim * 0.02, 0.1);

    grid.position.y = box.min.y - Math.max(maxDim * 0.002, 0.01);
    const gridScale = Math.max(1, maxDim / 24);
    grid.scale.set(gridScale, 1, gridScale);
    grid.position.x = center.x;
    grid.position.z = center.z;

    if (keyLight) {
      keyLight.position.set(
        center.x + maxDim * 1.15,
        center.y + maxDim * 1.65,
        center.z + maxDim * 0.9,
      );
      keyLight.target.position.copy(center);
      keyLight.target.updateMatrixWorld();
      const shadowHalf = Math.max(maxDim * 1.05, 8);
      keyLight.shadow.camera.left = -shadowHalf;
      keyLight.shadow.camera.right = shadowHalf;
      keyLight.shadow.camera.top = shadowHalf;
      keyLight.shadow.camera.bottom = -shadowHalf;
      keyLight.shadow.camera.near = Math.max(maxDim * 0.05, 0.5);
      keyLight.shadow.camera.far = Math.max(maxDim * 6, 80);
      keyLight.shadow.camera.updateProjectionMatrix();
    }

    rimLight.position.set(
      center.x - maxDim * 1.0,
      center.y + maxDim * 0.85,
      center.z - maxDim * 1.1,
    );

    shadowGround.visible = !isSoftwareGl;
    shadowGround.position.set(center.x, box.min.y - Math.max(maxDim * 0.001, 0.005), center.z);
    shadowGround.scale.set(maxDim * 4, maxDim * 4, 1);

    const fovRad =
      cam instanceof THREE.PerspectiveCamera ? THREE.MathUtils.degToRad(cam.fov) : Math.PI / 4;
    const sphereRadius = size.length() * 0.5;
    const distance = Math.max((sphereRadius / Math.sin(fovRad / 2)) * 1.15, maxDim * 1.35);
    const direction = new THREE.Vector3(1, 0.72, 1).normalize();
    const pos = center.clone().addScaledVector(direction, distance);

    homePosition = pos.clone();
    homeTarget = center.clone();

    await cameraComponent.controls.setLookAt(
      pos.x,
      pos.y,
      pos.z,
      center.x,
      center.y,
      center.z,
      transition,
    );
    scheduleFragmentsUpdate(true);
  }

  async function buildBimIndex(
    model: FragmentsModel,
    geometryIds: number[],
    rawCategories: string[],
  ): Promise<{ storeys: IfcStoreyInfo[]; categoryItems: IfcCategoryInfo[] }> {
    const geomSet = new Set(geometryIds);
    const nextItemToStoreyId = new Map<number, string>();
    const nextItemToStoreyName = new Map<number, string>();
    const nextItemToCategory = new Map<number, string>();

    // 1. Floor Tree from actual IFC spatial structure
    const storeys: IfcStoreyInfo[] = [];
    try {
      const tree = await model.getSpatialStructure();
      const storeyNodes: SpatialTreeItem[] = [];
      collectStoreyNodes(tree, storeyNodes);

      const storeyLocalIds = storeyNodes
        .map((n) => n.localId)
        .filter((id): id is number => typeof id === 'number');

      let storeyDataMap = new Map<number, ItemData | undefined>();
      if (storeyLocalIds.length > 0) {
        try {
          const dataList = await model.getItemsData(storeyLocalIds, {
            attributesDefault: true,
            relationsDefault: { attributes: false, relations: false },
          });
          storeyDataMap = new Map(
            storeyLocalIds.map((id, idx) => [id, dataList[idx]]),
          );
        } catch {
          // Graceful fallback to generic storey label if attributes fail
        }
      }

      storeyNodes.forEach((node, index) => {
        if (typeof node.localId !== 'number') return;
        const storeyId = `storey-${node.localId}`;
        const data = storeyDataMap.get(node.localId);
        const rawName =
          readAttrString(data, 'Name') ??
          readAttrString(data, 'LongName') ??
          `Storey ${index + 1}`;
        const elevation = readAttrNumber(data, 'Elevation');

        const descendants = new Set<number>();
        collectDescendantLocalIds(node, descendants);

        let elementCount = 0;
        for (const id of descendants) {
          if (geomSet.has(id)) {
            elementCount += 1;
            nextItemToStoreyId.set(id, storeyId);
            nextItemToStoreyName.set(id, rawName);
          }
        }

        storeys.push({
          id: storeyId,
          localId: node.localId,
          name: rawName,
          elevation,
          elementCount,
        });
      });

      // Sort storeys by elevation ascending when elevation values exist
      const hasAnyElevation = storeys.some((s) => s.elevation !== null);
      if (hasAnyElevation) {
        storeys.sort((a, b) => {
          if (a.elevation === null && b.elevation === null) return 0;
          if (a.elevation === null) return 1;
          if (b.elevation === null) return -1;
          return a.elevation - b.elevation;
        });
      }
    } catch {
      // Missing or unsupported spatial structure handled gracefully with empty storeys list
    }

    // 2. Category Controls containing only categories with real 3D geometry
    const categoryItems: IfcCategoryInfo[] = [];
    if (rawCategories.length > 0) {
      try {
        const regexes = rawCategories.map((cat) => new RegExp(`^${escapeRegExp(cat)}$`, 'i'));
        const byCategory = await model.getItemsOfCategories(regexes);

        for (const [catName, ids] of Object.entries(byCategory)) {
          if (!Array.isArray(ids) || ids.length === 0) continue;
          const geomIds = ids.filter((id) => geomSet.has(id));
          if (geomIds.length === 0) continue;

          for (const id of geomIds) {
            nextItemToCategory.set(id, catName);
          }

          categoryItems.push({
            id: catName,
            label: formatCategoryLabel(catName),
            elementCount: geomIds.length,
          });
        }

        categoryItems.sort((a, b) => {
          const ai = PRIORITY_CATEGORIES.indexOf(a.id.toUpperCase());
          const bi = PRIORITY_CATEGORIES.indexOf(b.id.toUpperCase());
          if (ai !== -1 && bi !== -1) return ai - bi;
          if (ai !== -1) return -1;
          if (bi !== -1) return 1;
          return a.label.localeCompare(b.label);
        });
      } catch {
        // Fallback: categories remain empty if lookup fails
      }
    }

    allGeometryIds = geometryIds;
    itemToStoreyId = nextItemToStoreyId;
    itemToStoreyName = nextItemToStoreyName;
    itemToCategory = nextItemToCategory;
    hiddenStoreyIds = new Set();
    hiddenCategories = new Set();
    currentlyHiddenIds = new Set();

    return { storeys, categoryItems };
  }

  async function clearModel(): Promise<void> {
    resetBimIndex();
    callbacks?.onSelectionChange?.(null, false);

    if (activeModel) {
      scene.remove(activeModel.object);
      activeModel = null;
    }
    if (activeModelId && fragments.initialized) {
      const idToDispose = activeModelId;
      activeModelId = null;
      try {
        await fragments.core.disposeModel(idToDispose);
      } catch {
        // Ignore if model was already cleaned up
      }
    }
    grid.position.set(0, -0.02, 0);
    grid.scale.set(1, 1, 1);
    shadowGround.visible = false;
    homePosition = DEFAULT_CAMERA_POSITION.clone();
    homeTarget = DEFAULT_CAMERA_TARGET.clone();
    await cameraComponent.controls.setLookAt(
      DEFAULT_CAMERA_POSITION.x,
      DEFAULT_CAMERA_POSITION.y,
      DEFAULT_CAMERA_POSITION.z,
      DEFAULT_CAMERA_TARGET.x,
      DEFAULT_CAMERA_TARGET.y,
      DEFAULT_CAMERA_TARGET.z,
      true,
    );
    scheduleFragmentsUpdate(true);
  }

  async function loadFile(
    file: File,
    onStage?: (stage: IfcLoadStage) => void,
  ): Promise<LoadedIfcInfo> {
    if (disposed) {
      throw new Error('Viewer has been closed.');
    }
    if (!file.name.toLowerCase().endsWith('.ifc')) {
      throw new Error('Please select a valid .ifc file.');
    }
    if (file.size === 0) {
      throw new Error('The selected .ifc file is empty.');
    }

    onStage?.('reading');
    const buffer = await file.arrayBuffer();
    if (buffer.byteLength === 0) {
      throw new Error('The selected .ifc file is empty.');
    }
    const bytes = new Uint8Array(buffer);
    const fingerprint = computeIfcFingerprint(bytes);
    const sourceStyleCounts = scanIfcStyleEntities(bytes);

    onStage?.('parsing');
    const safeName = file.name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48) || 'model';
    const modelId = `${safeName}-${Date.now()}`;

    // Independent Stage 1 audit directly via web-ifc before Fragments conversion
    let sourceAudit: IfcSourceAudit | null = null;
    try {
      sourceAudit = await auditSourceIfcElements(bytes, {
        wasmPath: WASM_PATH,
        absoluteWasmPath: true,
      });
    } catch {
      sourceAudit = null;
    }

    let addedClassFilterCount = 0;

    const countSurvivingSourcePhysical = (geomIds: number[]): number => {
      if (!sourceAudit) return geomIds.length;
      const set = new Set(geomIds);
      let count = 0;
      for (const id of sourceAudit.sourcePhysicalIds) {
        if (set.has(id)) count += 1;
      }
      return count;
    };

    const runImportAttempt = async (
      attemptModelId: string,
      useRawShells: boolean,
    ): Promise<{
      loadedModel: FragmentsModel;
      geomIds: number[];
      problematicCount: number;
      distanceSkippedCount: number;
    }> => {
      let problematicCount = 0;
      let distanceSkippedCount = 0;
      const originalLog = console.log;
      console.log = (...args: unknown[]) => {
        const msg = typeof args[0] === 'string' ? args[0] : '';
        if (msg.startsWith('Fragments: Problematic geometry:')) {
          problematicCount += 1;
        } else if (msg.includes('meters away from the origin and will be skipped')) {
          distanceSkippedCount += 1;
        }
        originalLog.apply(console, args);
      };
      let loadedModel: FragmentsModel;
      try {
        loadedModel = await ifcLoader.load(bytes, true, attemptModelId, {
          instanceCallback: (serializer) => {
            serializer.doubleSidedMaterials = true;
            serializer.distanceThreshold = null;
            serializer.includeImportSettings = true;
            serializer.parseOnce = true;
            // Ensure every geometry-bearing non-opening IFC class in the source file is imported
            if (sourceAudit) {
              const added = registerMissingSourceClasses(serializer.classes.elements, sourceAudit);
              if (added > addedClassFilterCount) {
                addedClassFilterCount = added;
              }
            }
            if (useRawShells) {
              // Bypass coplanar profile merging so non-manifold/T-junction meshes never throw or drop silently
              serializer.geometryProcessSettings.threshold = 0;
            }
          },
        });
      } finally {
        console.log = originalLog;
      }
      let geomIds: number[] = [];
      try {
        geomIds = await loadedModel.getItemsIdsWithGeometry();
      } catch {
        geomIds = [];
      }
      return { loadedModel, geomIds, problematicCount, distanceSkippedCount };
    };

    const disposeQuietly = async (id: string) => {
      try {
        await fragments.core.disposeModel(id);
      } catch {
        // Ignore cleanup failure
      }
    };

    let selectedModelId = modelId;
    let model: FragmentsModel;
    let geometryIds: number[] = [];
    let rawShellFallbackUsed = false;
    let recoveredElementCount = 0;
    let problematicGeometryCount = 0;
    let distanceSkippedCount = 0;

    try {
      const firstAttempt = await runImportAttempt(modelId, false);
      model = firstAttempt.loadedModel;
      geometryIds = firstAttempt.geomIds;
      problematicGeometryCount = firstAttempt.problematicCount;
      distanceSkippedCount = firstAttempt.distanceSkippedCount;

      const firstSurvivingCount = countSurvivingSourcePhysical(firstAttempt.geomIds);
      const hasSilentSourceDrop = Boolean(
        sourceAudit && firstSurvivingCount < sourceAudit.sourcePhysicalIds.length,
      );

      // Retry with exact raw triangle shells whenever profile simplification logged errors OR silently dropped source elements
      if (
        firstAttempt.problematicCount > 0 ||
        firstAttempt.distanceSkippedCount > 0 ||
        hasSilentSourceDrop
      ) {
        const retryModelId = `${modelId}-raw`;
        try {
          const retryAttempt = await runImportAttempt(retryModelId, true);
          const retrySurvivingCount = countSurvivingSourcePhysical(retryAttempt.geomIds);
          if (
            retrySurvivingCount > firstSurvivingCount ||
            (retrySurvivingCount === firstSurvivingCount &&
              retryAttempt.geomIds.length > firstAttempt.geomIds.length)
          ) {
            await disposeQuietly(modelId);
            selectedModelId = retryModelId;
            model = retryAttempt.loadedModel;
            recoveredElementCount = Math.max(0, retrySurvivingCount - firstSurvivingCount);
            geometryIds = retryAttempt.geomIds;
            rawShellFallbackUsed = true;
            problematicGeometryCount = retryAttempt.problematicCount;
            distanceSkippedCount = retryAttempt.distanceSkippedCount;
          } else {
            await disposeQuietly(retryModelId);
          }
        } catch {
          await disposeQuietly(retryModelId);
        }
      }
    } catch (error) {
      throw new Error(humanizeIfcError(error));
    }

    if (disposed) {
      await disposeQuietly(selectedModelId);
      throw new Error('Viewer was closed while loading.');
    }

    let categories: string[] = [];
    try {
      const rawCategories = await model.getCategories();
      categories = rawCategories.filter(Boolean);
    } catch {
      categories = [];
    }

    if (geometryIds.length === 0 && !isBoxUsable(model.box)) {
      await disposeQuietly(selectedModelId);
      throw new Error('This IFC file did not contain renderable 3D geometry.');
    }

    let rawMaterials: Array<{ r: number; g: number; b: number; a: number }> = [];
    try {
      const matMap = await model.getMaterials();
      rawMaterials = [...matMap.values()];
    } catch {
      rawMaterials = [];
    }
    const styleDiagnostics = evaluateModelMaterials(sourceStyleCounts, rawMaterials);

    let rawMetadata: unknown = null;
    try {
      rawMetadata = await model.getMetadata();
    } catch {
      rawMetadata = null;
    }

    // Clear previous model & selection cleanly
    resetBimIndex();
    callbacks?.onSelectionChange?.(null, false);

    if (activeModel) {
      scene.remove(activeModel.object);
      activeModel = null;
    }
    if (activeModelId && fragments.initialized) {
      await disposeQuietly(activeModelId);
    }

    activeModel = model;
    activeModelId = selectedModelId;
    activeModelFingerprint = fingerprint;
    activeFileName = file.name;
    model.useCamera(cameraComponent.three);
    try {
      // Render every visible element at full geometry LOD instead of screen-size culling small parts
      await model.setLodMode(LodMode.ALL_VISIBLE);
    } catch {
      // Fallback safely if worker doesn't support LOD mode switching
    }

    const onTileSet = ({ value: mesh }: { value: THREE.Object3D }) => {
      configureTileMesh(mesh);
    };
    model.tiles.onItemSet.add(onTileSet);
    tileListenerCleanup = () => {
      model.tiles.onItemSet.remove(onTileSet);
    };

    scene.add(model.object);

    onStage?.('framing');
    await fragments.core.update(true);
    configureModelTiles(model);
    const box = await computeModelBox(model);
    await frameBox(box, false);
    await fragments.core.update(true);
    configureModelTiles(model);

    const { storeys, categoryItems } = await buildBimIndex(model, geometryIds, categories);

    // Preserve original IFC colors when present; otherwise apply readable category fallback palette
    await applyMaterialMode(styleDiagnostics.initialMode);

    // Measure Stage 3 visibility after framing and final tile flush
    const tileVisibility = inspectModelTileVisibility(
      model.tiles.values(),
      model.visibleItems.size,
    );

    const importReport = buildImportReport({
      metadata: rawMetadata,
      sourceAudit,
      tileVisibility,
      geometryIds,
      categoryItems,
      addedClassFilterCount,
      rawShellFallbackUsed,
      recoveredElementCount,
      problematicGeometryCount,
      distanceSkippedCount,
    });

    let dimensions: LoadedIfcInfo['dimensions'] = null;
    if (isBoxUsable(box)) {
      const size = box.getSize(new THREE.Vector3());
      dimensions = {
        width: Number(size.x.toFixed(2)),
        height: Number(size.y.toFixed(2)),
        depth: Number(size.z.toFixed(2)),
      };
    }

    return {
      fileName: file.name,
      fileSizeBytes: file.size,
      geometryItems: geometryIds.length,
      categories: categoryItems.map((c) => c.id),
      categoryItems,
      storeys,
      dimensions,
      styleDiagnostics,
      importReport,
    };
  }

  async function setStoreyVisibility(storeyId: string, visible: boolean): Promise<void> {
    if (!activeModel || disposed) return;
    if (visible) {
      hiddenStoreyIds.delete(storeyId);
    } else {
      hiddenStoreyIds.add(storeyId);
    }
    await applyVisibilityState();
  }

  async function setCategoryVisibility(categoryId: string, visible: boolean): Promise<void> {
    if (!activeModel || disposed) return;
    if (visible) {
      hiddenCategories.delete(categoryId);
    } else {
      hiddenCategories.add(categoryId);
    }
    await applyVisibilityState();
  }

  async function restoreAllVisibility(): Promise<void> {
    if (!activeModel || disposed) return;
    hiddenStoreyIds.clear();
    hiddenCategories.clear();
    currentlyHiddenIds.clear();
    await activeModel.resetVisible();
    await fragments.core.update(true);
  }

  async function fitModel(): Promise<void> {
    if (!activeModel) {
      await resetCamera();
      return;
    }
    const box = await computeModelBox(activeModel);
    await frameBox(box, true);
  }

  async function resetCamera(): Promise<void> {
    await cameraComponent.controls.setLookAt(
      homePosition.x,
      homePosition.y,
      homePosition.z,
      homeTarget.x,
      homeTarget.y,
      homeTarget.z,
      true,
    );
    scheduleFragmentsUpdate(true);
  }

  async function zoomBy(factor: number): Promise<void> {
    const controls = cameraComponent.controls;
    const distance = controls.distance;
    const target = Math.max(
      cameraComponent.orbitMinDistance,
      Math.min(cameraComponent.orbitMaxDistance, distance * factor),
    );
    await controls.dollyTo(target, true);
    scheduleFragmentsUpdate(true);
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    resizeObserver.disconnect();
    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('pointerup', onPointerUp);
    canvas.removeEventListener('pointercancel', onPointerCancel);
    cameraComponent.controls.removeEventListener('rest', onCameraRest);
    cameraComponent.controls.removeEventListener('update', onCameraUpdate);
    resetBimIndex();

    if (activeModel) {
      scene.remove(activeModel.object);
      activeModel = null;
    }
    activeModelId = null;

    grid.traverse((child) => {
      if (child instanceof THREE.LineSegments || child instanceof THREE.Mesh) {
        child.geometry.dispose();
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        for (const m of mats) m.dispose();
      }
    });
    scene.remove(grid);

    shadowGround.geometry.dispose();
    (shadowGround.material as THREE.Material).dispose();
    scene.remove(shadowGround);

    if (scene.environment) {
      scene.environment = null;
    }
    envRenderTarget?.dispose();
    envRenderTarget = null;
    pmremGenerator?.dispose();
    pmremGenerator = null;

    try {
      components.dispose();
    } catch {
      // Ignore disposal race in dev strict mode
    }
  }

  async function selectElementByLocalId(
    localId: number,
  ): Promise<{ found: boolean; hidden: boolean }> {
    if (!activeModel || disposed) return { found: false, hidden: false };
    if (!allGeometryIds.includes(localId)) return { found: false, hidden: false };

    const model = activeModel;
    const isHidden = currentlyHiddenIds.has(localId);
    const seq = ++selectionSeq;
    const previousId = selectedLocalId;
    selectedLocalId = localId;

    callbacks?.onSelectionChange?.(null, true);

    try {
      if (previousId !== null && previousId !== localId) {
        await restoreElementBaseAppearance(model, previousId);
      }
      if (currentMaterialMode === 'category') {
        await model.resetHighlight([localId]);
      }
      await model.highlight([localId], highlightMaterial);
      await fragments.core.update(true);
      configureModelTiles(model);
    } catch {
      // Non-fatal: still load properties
    }

    const props = await readElementProperties(model, localId);
    if (!disposed && seq === selectionSeq && model === activeModel) {
      callbacks?.onSelectionChange?.(props, false);
    }
    return { found: true, hidden: isHidden };
  }

  async function extractQuantities(): Promise<IfcQuantityExtractionResult> {
    if (!activeModel || disposed) {
      throw new Error('Load an IFC model before extracting quantities.');
    }
    const model = activeModel;
    const targetIds = allGeometryIds.filter((id) => {
      const cat = itemToCategory.get(id);
      return cat ? isSupportedQuantityCategory(cat) : false;
    });

    const projectUnits = await detectIfcProjectUnits(model);
    if (targetIds.length === 0) {
      return extractIfcQuantities([], {
        modelFingerprint: activeModelFingerprint,
        fileName: activeFileName,
        projectUnits,
      });
    }

    const guids = await model.getGuidsByLocalIds(targetIds).catch(() => targetIds.map(() => null));
    const inputs: IfcElementExtractionInput[] = [];
    const BATCH_SIZE = 100;

    for (let start = 0; start < targetIds.length; start += BATCH_SIZE) {
      const sliceIds = targetIds.slice(start, start + BATCH_SIZE);
      let sliceData: ItemData[] = [];
      try {
        sliceData = await model.getItemsData(sliceIds, {
          attributesDefault: true,
          relations: { IsDefinedBy: { attributes: true, relations: true } },
          relationsDefault: { attributes: false, relations: false },
        });
      } catch {
        sliceData = [];
      }

      for (let i = 0; i < sliceIds.length; i += 1) {
        const localId = sliceIds[i]!;
        const data = sliceData[i];
        const category = itemToCategory.get(localId) ?? readAttrString(data, '_category') ?? '';
        const groups = extractRawPropertyGroupsForQuantities(data);
        const hasAuthoredMetric = groups.some(
          (g) =>
            (g.kind === 'quantities' && (g.quantities?.length ?? 0) > 0) ||
            (g.kind === 'properties' &&
              (g.properties?.some((p) =>
                /volume|area|length|height|width|depth|thickness|perimeter/i.test(p.name),
              ) ??
                false)),
        );

        let boundsMeters: IfcElementExtractionInput['boundsMeters'] = null;
        if (!hasAuthoredMetric) {
          try {
            const box = await model.getMergedBox([localId]);
            if (isBoxUsable(box)) {
              const size = box.getSize(new THREE.Vector3());
              boundsMeters = {
                width: Number(size.x.toFixed(4)),
                depth: Number(size.z.toFixed(4)),
                height: Number(size.y.toFixed(4)),
              };
            }
          } catch {
            boundsMeters = null;
          }
        }

        inputs.push({
          localId,
          globalId: guids[start + i] ?? readAttrString(data, 'GlobalId'),
          category,
          name: readAttrString(data, 'Name'),
          objectType: readAttrString(data, 'ObjectType'),
          tag: readAttrString(data, 'Tag'),
          storeyName: itemToStoreyName.get(localId) ?? null,
          boundsMeters,
          groups,
        });
      }
    }

    return extractIfcQuantities(inputs, {
      modelFingerprint: activeModelFingerprint,
      fileName: activeFileName,
      projectUnits,
    });
  }

  return {
    loadFile,
    clearModel,
    fitModel,
    resetCamera,
    zoomBy,
    setStoreyVisibility,
    setCategoryVisibility,
    restoreAllVisibility,
    setMaterialMode: applyMaterialMode,
    getMaterialMode: () => currentMaterialMode,
    clearSelection,
    selectElementByLocalId,
    extractQuantities,
    resize: handleResize,
    dispose,
  };
}
