import * as WEBIFC from 'web-ifc';

export const SPATIAL_AND_NON_PHYSICAL_TYPES = new Set([
  'IFCPROJECT',
  'IFCSITE',
  'IFCBUILDING',
  'IFCBUILDINGSTOREY',
  'IFCSPACE',
  'IFCANNOTATION',
  'IFCGRID',
  'IFCVIRTUALELEMENT',
  'IFCREFERENT',
  'IFCALIGNMENT',
  'IFCALIGNMENTHORIZONTAL',
  'IFCALIGNMENTVERTICAL',
  'IFCALIGNMENTCANT',
  'IFCALIGNMENTSEGMENT',
  'IFCROAD',
  'IFCROADPART',
  'IFCBRIDGE',
  'IFCBRIDGEPART',
  'IFCRAILWAY',
  'IFCRAILWAYPART',
  'IFCFACILITY',
  'IFCFACILITYPARTCOMMON',
  'IFCMARINEFACILITY',
  'IFCMARINEPART',
]);

export const OPENING_VOID_TYPES = new Set([
  'IFCOPENINGELEMENT',
  'IFCOPENINGSTANDARDCASE',
]);

export type IfcSourceElementInfo = {
  expressId: number;
  typeId: number;
  ifcType: string;
  triangleCount: number;
  isOpeningVoid: boolean;
  isSpatial: boolean;
};

export type IfcSourceAudit = {
  /** Non-opening, non-spatial physical elements that actually contain >= 1 triangle in web-ifc. */
  sourcePhysicalIds: number[];
  /** Spatial elements (e.g., IfcSite, IfcSpace) that carry geometry in web-ifc. */
  sourceSpatialWithGeomIds: number[];
  /** Opening voids (IfcOpeningElement) with geometry, excluded from solid element counts. */
  openingVoidIds: number[];
  /** All distinct web-ifc typeIDs carrying non-empty geometry (excluding opening voids). */
  sourceTypeIds: number[];
  /** Per-element map for physical elements (expressID -> info). */
  physicalById: Map<number, IfcSourceElementInfo>;
  /** Count of physical elements per uppercase IFC type name. */
  physicalCountByType: Map<string, number>;
  /** Count of opening voids with geometry. */
  openingVoidCount: number;
  /** Count of spatial elements with geometry. */
  spatialWithGeomCount: number;
  /** Geometry elements returned by StreamAllMeshes with zero vertices or zero indices. */
  emptyGeometryElementCount: number;
};

export type IfcTileVisibilitySnapshot = {
  /** Local IDs present in live solid shell meshes (not LOD wireframe placeholders). */
  solidLocalIds: Set<number>;
  /** Local IDs present in live LOD wireframe meshes. */
  wireLocalIds: Set<number>;
  /** Total live tile count. */
  totalTileCount: number;
  /** Live solid shell tile count. */
  solidTileCount: number;
  /** Live wireframe LOD tile count. */
  wireTileCount: number;
  /** Size of model.visibleItems reported by Fragments. */
  visibleItemsSetSize: number;
};

export type IfcMissingTypeBreakdown = {
  ifcType: string;
  sourceCount: number;
  importedCount: number;
  missingCount: number;
  reason: 'problematic_geometry' | 'no_geometry' | 'unsupported_class';
};

export type IfcThreeStageCompleteness = {
  /** Stage 1: unique physical elements with valid geometry in the source IFC file. */
  sourcePhysicalCount: number;
  /** Stage 2: those Stage 1 elements that survived conversion into Fragments. */
  importedPhysicalCount: number;
  /** Total geometry-bearing items in Fragments (including any spatial geometry like IfcSite/IfcSpace). */
  importedTotalCount: number;
  /** Stage 3: those elements present in live solid (non-wireframe) rendered tiles. */
  visibleSolidCount: number;
  /** Stage 3 (any tile): elements present in either a solid tile or a wireframe LOD tile. */
  visibleAnyTileCount: number;
  /** Elements downgraded strictly to wireframe LOD bounding boxes (no solid tile). */
  wireOnlyCount: number;
  /** Stage 1 -> Stage 2 delta. */
  missingStage1To2Count: number;
  /** Stage 2 -> Stage 3 delta (imported elements missing from solid rendered tiles). */
  missingStage2To3Count: number;
  /** Express/local IDs dropped between Stage 1 and Stage 2. */
  missingStage1To2Ids: number[];
  /** Express/local IDs imported in Stage 2 but absent from Stage 3 solid tiles. */
  missingStage2To3Ids: number[];
  /** Stage 2 / Stage 1 percentage (null if source count unavailable or 0). */
  importedPercent: number | null;
  /** Stage 3 solid / Stage 1 percentage (null if source count unavailable or 0). */
  visiblePercent: number | null;
  /** Breakdown of Stage 1 -> Stage 2 missing physical elements by uppercase IFC type. */
  missingByType: IfcMissingTypeBreakdown[];
};

export type AuditSourceIfcOptions = {
  wasmPath: string;
  absoluteWasmPath?: boolean;
};

function toPercent(numerator: number, denominator: number): number | null {
  if (!Number.isFinite(denominator) || denominator <= 0) return null;
  return Number(((numerator / denominator) * 100).toFixed(1));
}

function getSafeTypeName(ifcApi: WEBIFC.IfcAPI, typeId: number): string {
  try {
    const raw = ifcApi.GetNameFromTypeCode(typeId);
    if (typeof raw === 'string' && raw.trim().length > 0) {
      return raw.trim().toUpperCase();
    }
  } catch {
    // Fallback below
  }
  return `TYPE_${typeId}`;
}

/**
 * Performs an independent Stage 1 audit directly against web-ifc before Fragments conversion.
 * Counts unique elements that actually carry non-empty triangle geometry, separates opening voids
 * and spatial containers, and collects every concrete typeID so the importer never drops valid
 * classes missing from its default allowlist.
 */
export async function auditSourceIfcElements(
  bytes: Uint8Array,
  options: AuditSourceIfcOptions,
): Promise<IfcSourceAudit> {
  const ifcApi = new WEBIFC.IfcAPI();
  ifcApi.SetWasmPath(options.wasmPath, options.absoluteWasmPath ?? true);
  await ifcApi.Init();

  const modelId = ifcApi.OpenModel(bytes, {
    COORDINATE_TO_ORIGIN: false,
  });

  const physicalById = new Map<number, IfcSourceElementInfo>();
  const physicalCountByType = new Map<string, number>();
  const sourcePhysicalIds: number[] = [];
  const sourceSpatialWithGeomIds: number[] = [];
  const openingVoidIds: number[] = [];
  const sourceTypeIdSet = new Set<number>();
  const seenExpressIds = new Set<number>();
  const typeNameCache = new Map<number, string>();
  let emptyGeometryElementCount = 0;

  try {
    // Build expressID -> typeID lookup across all entity types present in this model.
    // Also record IFCOPENINGELEMENT voids directly because web-ifc consumes them during boolean
    // subtraction and does not emit them via StreamAllMeshes.
    const expressIdToTypeId = new Map<number, number>();
    const openingVoidIdSet = new Set<number>();
    const entityTypes = ifcApi.GetIfcEntityList(modelId);
    for (let i = 0; i < entityTypes.length; i += 1) {
      const typeId = entityTypes[i];
      if (typeof typeId !== 'number') continue;
      let typeName = typeNameCache.get(typeId);
      if (!typeName) {
        typeName = getSafeTypeName(ifcApi, typeId);
        typeNameCache.set(typeId, typeName);
      }
      const isOpeningType = OPENING_VOID_TYPES.has(typeName);
      let ids: WEBIFC.Vector<number> | null = null;
      try {
        ids = ifcApi.GetLineIDsWithType(modelId, typeId, false);
        const count = ids.size();
        for (let j = 0; j < count; j += 1) {
          const eid = ids.get(j);
          expressIdToTypeId.set(eid, typeId);
          if (isOpeningType && !openingVoidIdSet.has(eid)) {
            openingVoidIdSet.add(eid);
            openingVoidIds.push(eid);
          }
        }
      } catch {
        // Ignore non-instantiable/abstract type codes
      } finally {
        const deletable = ids as unknown as { delete?: () => void } | null;
        if (deletable && typeof deletable.delete === 'function') {
          deletable.delete();
        }
      }
    }

    ifcApi.StreamAllMeshes(modelId, (flatMesh) => {
      const expressId = flatMesh.expressID;
      if (seenExpressIds.has(expressId)) return;
      seenExpressIds.add(expressId);

      const geomCount = flatMesh.geometries.size();
      let totalTriangles = 0;
      for (let i = 0; i < geomCount; i += 1) {
        const placed = flatMesh.geometries.get(i);
        const geom = ifcApi.GetGeometry(modelId, placed.geometryExpressID);
        try {
          const vertSize = geom.GetVertexDataSize();
          const idxSize = geom.GetIndexDataSize();
          if (vertSize > 0 && idxSize >= 3) {
            totalTriangles += Math.floor(idxSize / 3);
          }
        } finally {
          geom.delete();
        }
      }

      if (totalTriangles === 0) {
        emptyGeometryElementCount += 1;
        return;
      }

      const typeId = expressIdToTypeId.get(expressId) ?? -1;
      let ifcType = typeNameCache.get(typeId);
      if (!ifcType) {
        ifcType = typeId >= 0 ? getSafeTypeName(ifcApi, typeId) : 'UNKNOWN';
        typeNameCache.set(typeId, ifcType);
      }

      const isOpeningVoid = OPENING_VOID_TYPES.has(ifcType);
      const isSpatial = !isOpeningVoid && SPATIAL_AND_NON_PHYSICAL_TYPES.has(ifcType);

      if (isOpeningVoid) {
        if (!openingVoidIdSet.has(expressId)) {
          openingVoidIdSet.add(expressId);
          openingVoidIds.push(expressId);
        }
        return;
      }

      if (typeId >= 0) {
        sourceTypeIdSet.add(typeId);
      }

      if (isSpatial) {
        sourceSpatialWithGeomIds.push(expressId);
        return;
      }

      const info: IfcSourceElementInfo = {
        expressId,
        typeId,
        ifcType,
        triangleCount: totalTriangles,
        isOpeningVoid: false,
        isSpatial: false,
      };
      physicalById.set(expressId, info);
      sourcePhysicalIds.push(expressId);
      physicalCountByType.set(ifcType, (physicalCountByType.get(ifcType) ?? 0) + 1);
    });
  } finally {
    ifcApi.CloseModel(modelId);
  }

  return {
    sourcePhysicalIds,
    sourceSpatialWithGeomIds,
    openingVoidIds,
    sourceTypeIds: [...sourceTypeIdSet],
    physicalById,
    physicalCountByType,
    openingVoidCount: openingVoidIds.length,
    spatialWithGeomCount: sourceSpatialWithGeomIds.length,
    emptyGeometryElementCount,
  };
}

/**
 * Registers every geometry-bearing non-opening IFC typeID from the Stage 1 audit
 * onto an IfcImporter's `classes.elements` set, returning how many new classes were added.
 */
export function registerMissingSourceClasses(
  elementClasses: Set<number>,
  sourceAudit: IfcSourceAudit,
): number {
  let addedCount = 0;
  for (const typeId of sourceAudit.sourceTypeIds) {
    if (!elementClasses.has(typeId)) {
      elementClasses.add(typeId);
      addedCount += 1;
    }
  }
  return addedCount;
}

/**
 * Discriminates a live Fragments tile into solid shell mesh vs. LOD bounding-box wireframe.
 * `@thatopen/fragments` LODMesh extends THREE.Mesh, so `isLODGeometry` / `isLodMaterial` are
 * the authoritative markers.
 */
export function isLodWireframeTile(tile: unknown): boolean {
  if (!tile || typeof tile !== 'object') return false;
  const candidate = tile as {
    geometry?: { isLODGeometry?: boolean };
    material?: unknown;
  };
  if (candidate.geometry?.isLODGeometry) return true;
  const mats = Array.isArray(candidate.material)
    ? candidate.material
    : candidate.material
      ? [candidate.material]
      : [];
  return mats.some((m) =>
    Boolean(m && typeof m === 'object' && (m as { isLodMaterial?: boolean }).isLodMaterial),
  );
}

/**
 * Measures Stage 3 visibility directly from a FragmentsModel's live `tiles` map.
 * Separates solid shell tiles from wireframe LOD tiles so screen-size culling / downgrade
 * is never mistaken for full solid rendering.
 */
export function inspectModelTileVisibility(
  tiles: Iterable<unknown>,
  visibleItemsSetSize: number,
): IfcTileVisibilitySnapshot {
  const solidLocalIds = new Set<number>();
  const wireLocalIds = new Set<number>();
  let totalTileCount = 0;
  let solidTileCount = 0;
  let wireTileCount = 0;

  for (const tile of tiles) {
    if (!tile || typeof tile !== 'object') continue;
    totalTileCount += 1;
    const obj = tile as {
      visible?: boolean;
      userData?: { itemIds?: ArrayLike<number> };
      geometry?: {
        attributes?: { position?: { count?: number } };
        drawRange?: { count?: number };
      };
    };
    if (obj.visible === false) continue;
    const itemIds = obj.userData?.itemIds;
    if (!itemIds || typeof itemIds.length !== 'number') continue;

    if (isLodWireframeTile(obj)) {
      wireTileCount += 1;
      for (let i = 0; i < itemIds.length; i += 1) {
        const id = itemIds[i];
        if (typeof id === 'number') wireLocalIds.add(id);
      }
    } else {
      const posCount = obj.geometry?.attributes?.position?.count ?? 0;
      const drawCount = obj.geometry?.drawRange?.count;
      if (posCount <= 0 || drawCount === 0) continue;
      solidTileCount += 1;
      for (let i = 0; i < itemIds.length; i += 1) {
        const id = itemIds[i];
        if (typeof id === 'number') solidLocalIds.add(id);
      }
    }
  }

  return {
    solidLocalIds,
    wireLocalIds,
    totalTileCount,
    solidTileCount,
    wireTileCount,
    visibleItemsSetSize,
  };
}

/**
 * Computes independent completeness metrics at all three pipeline stages using exact expressID/localId
 * set membership so no loss between Stage 1 -> Stage 2 or Stage 2 -> Stage 3 can be masked.
 */
export function computeThreeStageCompleteness(params: {
  sourceAudit: IfcSourceAudit;
  importedGeometryIds: number[];
  tileVisibility: IfcTileVisibilitySnapshot;
  defaultElementClasses: Set<number>;
  problematicGeometryCount: number;
}): IfcThreeStageCompleteness {
  const {
    sourceAudit,
    importedGeometryIds,
    tileVisibility,
    defaultElementClasses,
    problematicGeometryCount,
  } = params;

  const importedSet = new Set(importedGeometryIds);
  const importedPhysicalIds: number[] = [];
  const missingStage1To2Ids: number[] = [];
  const importedCountByType = new Map<string, number>();
  const missingInfoByType = new Map<
    string,
    { missingCount: number; unsupportedClass: boolean }
  >();

  for (const expressId of sourceAudit.sourcePhysicalIds) {
    const info = sourceAudit.physicalById.get(expressId);
    const ifcType = info?.ifcType ?? 'UNKNOWN';
    if (importedSet.has(expressId)) {
      importedPhysicalIds.push(expressId);
      importedCountByType.set(ifcType, (importedCountByType.get(ifcType) ?? 0) + 1);
    } else {
      missingStage1To2Ids.push(expressId);
      const prev = missingInfoByType.get(ifcType) ?? {
        missingCount: 0,
        unsupportedClass: info ? info.typeId >= 0 && !defaultElementClasses.has(info.typeId) : false,
      };
      prev.missingCount += 1;
      missingInfoByType.set(ifcType, prev);
    }
  }

  const missingByType: IfcMissingTypeBreakdown[] = [];
  for (const [ifcType, info] of missingInfoByType) {
    const sourceCount = sourceAudit.physicalCountByType.get(ifcType) ?? info.missingCount;
    const importedCount = importedCountByType.get(ifcType) ?? 0;
    missingByType.push({
      ifcType,
      sourceCount,
      importedCount,
      missingCount: info.missingCount,
      reason: info.unsupportedClass
        ? 'unsupported_class'
        : problematicGeometryCount > 0
          ? 'problematic_geometry'
          : 'no_geometry',
    });
  }
  missingByType.sort((a, b) => b.missingCount - a.missingCount || a.ifcType.localeCompare(b.ifcType));

  let visibleSolidCount = 0;
  let visibleAnyTileCount = 0;
  let wireOnlyCount = 0;
  const missingStage2To3Ids: number[] = [];

  for (const localId of importedPhysicalIds) {
    const inSolid = tileVisibility.solidLocalIds.has(localId);
    const inWire = tileVisibility.wireLocalIds.has(localId);
    if (inSolid) {
      visibleSolidCount += 1;
      visibleAnyTileCount += 1;
    } else if (inWire) {
      visibleAnyTileCount += 1;
      wireOnlyCount += 1;
      missingStage2To3Ids.push(localId);
    } else {
      missingStage2To3Ids.push(localId);
    }
  }

  const sourcePhysicalCount = sourceAudit.sourcePhysicalIds.length;
  const importedPhysicalCount = importedPhysicalIds.length;

  return {
    sourcePhysicalCount,
    importedPhysicalCount,
    importedTotalCount: importedGeometryIds.length,
    visibleSolidCount,
    visibleAnyTileCount,
    wireOnlyCount,
    missingStage1To2Count: missingStage1To2Ids.length,
    missingStage2To3Count: missingStage2To3Ids.length,
    missingStage1To2Ids,
    missingStage2To3Ids,
    importedPercent: toPercent(importedPhysicalCount, sourcePhysicalCount),
    visiblePercent: toPercent(visibleSolidCount, sourcePhysicalCount),
    missingByType,
  };
}
