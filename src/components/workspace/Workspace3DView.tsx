import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createClientOnlyFn, useServerFn } from '@tanstack/react-start';
import {
  AlertCircle,
  Box,
  Building2,
  Cloud,
  Eye,
  EyeOff,
  FileUp,
  HardDrive,
  Info,
  Layers,
  Loader2,
  Maximize2,
  Minus,
  MousePointerClick,
  Move,
  Orbit,
  Plus,
  RotateCcw,
  Trash2,
  X,
  ZoomIn,
} from 'lucide-react';
import { useLanguage } from '@/lib/language';
import { DcDarkCard } from '@/components/dc/DcUi';
import { supabase } from '@/integrations/supabase/client';
import { assertDrawingAccess, isIfcFileName } from '@/lib/drawings';
import { loadTakeoff, saveTakeoffItem } from '@/lib/takeoff.functions';
import {
  planIfcTakeoffImport,
  type IfcQuantityCandidate,
  type IfcQuantityExtractionResult,
} from '@/lib/ifc-quantities';
import { IfcQuantityReviewPanel } from './IfcQuantityReviewPanel';
import type {
  IfcElementProperties,
  IfcLoadStage,
  IfcMaterialMode,
  IfcViewerController,
  LoadedIfcInfo,
} from './ifc-viewer.client';

const initIfcViewerClient = createClientOnlyFn(
  async (
    container: HTMLElement,
    onSelectionChange: (selection: IfcElementProperties | null, loading: boolean) => void,
  ) => {
    const { createIfcViewer } = await import('./ifc-viewer.client');
    return createIfcViewer(container, { onSelectionChange });
  },
);

type ViewerStatus = 'empty' | 'loading' | 'ready' | 'error';
type SidebarTab = 'model' | 'floors' | 'categories' | 'quantities' | 'properties';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
}

function formatIfcType(raw: string): string {
  return raw.replace(/^IFC/i, '').replace(/([a-z])([A-Z])/g, '$1 $2');
}

function formatElevation(elevation: number): string {
  const rounded = Number(elevation.toFixed(2));
  const prefix = rounded > 0 ? '+' : '';
  return `${prefix}${rounded} m`;
}

type SavedIfcDocument = {
  id: string;
  org_id: string;
  project_id: string | null;
  kind: string;
  file_name: string;
  storage_path: string;
  size_bytes: number | null;
  created_at: string;
};

export function Workspace3DView({
  projectId,
  orgId,
  projectName,
  canWrite = false,
  initialDocumentId = null,
  onDocumentSelected,
}: {
  projectId?: string;
  orgId?: string;
  projectName: string;
  canWrite?: boolean;
  initialDocumentId?: string | null;
  onDocumentSelected?: (documentId: string | null) => void;
}) {
  const { t } = useLanguage();
  const qc = useQueryClient();
  const loadTakeoffFn = useServerFn(loadTakeoff);
  const saveTakeoffItemFn = useServerFn(saveTakeoffItem);
  const sendingRef = useRef(false);
  const mountRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const engineRef = useRef<IfcViewerController | null>(null);
  const enginePromiseRef = useRef<Promise<IfcViewerController> | null>(null);
  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const suppressAutoTabRef = useRef(false);

  const [status, setStatus] = useState<ViewerStatus>('empty');
  const [stage, setStage] = useState<IfcLoadStage>('initializing');
  const [downloadingSaved, setDownloadingSaved] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [modelInfo, setModelInfo] = useState<LoadedIfcInfo | null>(null);
  const [activeDocument, setActiveDocument] = useState<SavedIfcDocument | null>(null);
  const [failedDocument, setFailedDocument] = useState<SavedIfcDocument | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const autoLoadSuppressedRef = useRef(false);
  const lastAttemptedDocIdRef = useRef<string | null>(null);
  const hasLoadedModelRef = useRef(false);
  const modelInfoRef = useRef<LoadedIfcInfo | null>(null);
  modelInfoRef.current = modelInfo;

  const hasSavedStorageContext = Boolean(projectId && orgId);
  const {
    data: savedDrawings = [],
    isPending: loadingSavedList,
    error: savedListError,
    refetch: refetchSavedDrawings,
  } = useQuery({
    queryKey: ['drawings', orgId, projectId],
    enabled: hasSavedStorageContext,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('documents')
        .select('id, org_id, project_id, kind, file_name, storage_path, size_bytes, created_at')
        .eq('org_id', orgId!)
        .eq('project_id', projectId!)
        .eq('kind', 'drawing')
        .order('created_at', { ascending: false });
      if (error) throw error;
      return data as SavedIfcDocument[];
    },
  });

  const savedIfcDocs = useMemo(
    () => savedDrawings.filter((doc) => isIfcFileName(doc.file_name)),
    [savedDrawings],
  );

  // Phase 2 BIM state
  const [activeTab, setActiveTab] = useState<SidebarTab>('model');
  const [hiddenStoreys, setHiddenStoreys] = useState<Set<string>>(() => new Set());
  const [hiddenCategories, setHiddenCategories] = useState<Set<string>>(() => new Set());
  const [materialMode, setMaterialMode] = useState<IfcMaterialMode>('original');
  const [changingMaterialMode, setChangingMaterialMode] = useState(false);
  const [selectedElement, setSelectedElement] = useState<IfcElementProperties | null>(null);
  const [selectionLoading, setSelectionLoading] = useState(false);

  // Phase 3 Quantity extraction & review state
  const [extraction, setExtraction] = useState<IfcQuantityExtractionResult | null>(null);
  const [candidates, setCandidates] = useState<IfcQuantityCandidate[]>([]);
  const [extractingQuantities, setExtractingQuantities] = useState(false);
  const [sendingToTakeoff, setSendingToTakeoff] = useState(false);
  const [takeoffFeedback, setTakeoffFeedback] = useState<{
    kind: 'success' | 'warning' | 'error';
    message: string;
  } | null>(null);

  const hasHiddenItems = hiddenStoreys.size > 0 || hiddenCategories.size > 0;

  const selectedQuantityCount = selectedElement
    ? candidates.filter((c) => c.localId === selectedElement.localId).length
    : 0;

  const handleSelectionChange = useCallback(
    (selection: IfcElementProperties | null, loading: boolean) => {
      if (!mountedRef.current) return;
      setSelectionLoading(loading);
      setSelectedElement(selection);
      if ((selection || loading) && !suppressAutoTabRef.current) {
        setActiveTab('properties');
      }
    },
    [],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadSeqRef.current += 1;
      enginePromiseRef.current = null;
      if (engineRef.current) {
        engineRef.current.dispose();
        engineRef.current = null;
      }
    };
  }, []);

  const ensureEngine = useCallback(async (): Promise<IfcViewerController> => {
    if (engineRef.current) return engineRef.current;
    if (enginePromiseRef.current) return enginePromiseRef.current;

    const container = mountRef.current;
    if (!container) {
      throw new Error('3D viewport container is not ready.');
    }

    const initPromise = initIfcViewerClient(container, handleSelectionChange)
      .then((controller) => {
        if (!controller) {
          throw new Error('IFC viewer is only available in the browser.');
        }
        if (!mountedRef.current) {
          controller.dispose();
          throw new Error('Viewer closed during initialization.');
        }
        engineRef.current = controller;
        return controller;
      })
      .catch((err) => {
        enginePromiseRef.current = null;
        throw err;
      });

    enginePromiseRef.current = initPromise;
    return initPromise;
  }, [handleSelectionChange]);

  const loadSavedDocument = useCallback(
    async (doc: SavedIfcDocument) => {
      if (!projectId || !orgId) return;

      const seq = ++loadSeqRef.current;
      lastAttemptedDocIdRef.current = doc.id;
      autoLoadSuppressedRef.current = false;
      setFailedDocument(null);
      setErrorMessage(null);
      setStatus('loading');
      setDownloadingSaved(true);
      setStage('reading');

      try {
        assertDrawingAccess(doc, { id: projectId, org_id: orgId });
        const { data, error } = await supabase.storage
          .from('documents')
          .download(doc.storage_path);
        if (!mountedRef.current || seq !== loadSeqRef.current) return;
        if (error || !data) {
          throw new Error(
            error?.message?.trim()
              ? error.message
              : t('Saved IFC file is unavailable in project storage.'),
          );
        }

        const file = new File([data], doc.file_name, { type: 'application/x-step' });
        setDownloadingSaved(false);
        setStage('initializing');

        const controller = await ensureEngine();
        if (!mountedRef.current || seq !== loadSeqRef.current) return;

        const info = await controller.loadFile(file, (nextStage) => {
          if (mountedRef.current && seq === loadSeqRef.current) {
            setStage(nextStage);
          }
        });

        if (!mountedRef.current || seq !== loadSeqRef.current) return;
        hasLoadedModelRef.current = true;
        setModelInfo(info);
        setActiveDocument(doc);
        setFailedDocument(null);
        setMaterialMode(info.styleDiagnostics.initialMode);
        setHiddenStoreys(new Set());
        setHiddenCategories(new Set());
        setSelectedElement(null);
        setSelectionLoading(false);
        setExtraction(null);
        setCandidates([]);
        setTakeoffFeedback(null);
        setActiveTab(info.storeys.length > 0 ? 'floors' : info.categoryItems.length > 0 ? 'categories' : 'model');
        setStatus('ready');
        onDocumentSelected?.(doc.id);
      } catch (err) {
        if (!mountedRef.current || seq !== loadSeqRef.current) return;
        const message =
          err instanceof Error && err.message.trim()
            ? err.message
            : t('Could not load this saved IFC file.');
        setDownloadingSaved(false);
        setFailedDocument(doc);
        setErrorMessage(message);
        setStatus(modelInfoRef.current ? 'ready' : 'error');
      }
    },
    [ensureEngine, onDocumentSelected, orgId, projectId, t],
  );

  // Auto-load saved IFC document on open/refresh (honoring ?doc=<id> first)
  useEffect(() => {
    if (!hasSavedStorageContext || loadingSavedList || savedListError) return;

    if (initialDocumentId) {
      if (activeDocument?.id === initialDocumentId) return;
      if (lastAttemptedDocIdRef.current === initialDocumentId) return;
      const target = savedIfcDocs.find((doc) => doc.id === initialDocumentId);
      if (!target) {
        lastAttemptedDocIdRef.current = initialDocumentId;
        setFailedDocument(null);
        setErrorMessage(t('Saved IFC drawing was not found or is not accessible in this project.'));
        setStatus(modelInfoRef.current ? 'ready' : 'error');
        return;
      }
      void loadSavedDocument(target);
      return;
    }

    if (
      autoLoadSuppressedRef.current ||
      hasLoadedModelRef.current ||
      savedIfcDocs.length === 0
    ) {
      return;
    }
    const latest = savedIfcDocs[0];
    if (!latest || lastAttemptedDocIdRef.current === latest.id) return;
    void loadSavedDocument(latest);
  }, [
    activeDocument?.id,
    hasSavedStorageContext,
    initialDocumentId,
    loadSavedDocument,
    loadingSavedList,
    savedIfcDocs,
    savedListError,
    t,
  ]);

  const handleFile = useCallback(
    async (file: File | null | undefined) => {
      if (!file) return;

      if (!file.name.toLowerCase().endsWith('.ifc')) {
        setErrorMessage(t('Please select a valid .ifc file.'));
        setStatus(modelInfo ? 'ready' : 'error');
        return;
      }

      const seq = ++loadSeqRef.current;
      autoLoadSuppressedRef.current = true;
      lastAttemptedDocIdRef.current = null;
      setDownloadingSaved(false);
      setFailedDocument(null);
      setErrorMessage(null);
      setStatus('loading');
      setStage('initializing');

      try {
        const controller = await ensureEngine();
        if (!mountedRef.current || seq !== loadSeqRef.current) return;

        const info = await controller.loadFile(file, (nextStage) => {
          if (mountedRef.current && seq === loadSeqRef.current) {
            setStage(nextStage);
          }
        });

        if (!mountedRef.current || seq !== loadSeqRef.current) return;
        hasLoadedModelRef.current = true;
        setModelInfo(info);
        setActiveDocument(null);
        setMaterialMode(info.styleDiagnostics.initialMode);
        setHiddenStoreys(new Set());
        setHiddenCategories(new Set());
        setSelectedElement(null);
        setSelectionLoading(false);
        setExtraction(null);
        setCandidates([]);
        setTakeoffFeedback(null);
        setActiveTab(info.storeys.length > 0 ? 'floors' : info.categoryItems.length > 0 ? 'categories' : 'model');
        setStatus('ready');
        onDocumentSelected?.(null);
      } catch (err) {
        if (!mountedRef.current || seq !== loadSeqRef.current) return;
        const message =
          err instanceof Error && err.message.trim()
            ? err.message
            : t('Could not load this IFC file. Make sure it is a valid IFC2X3 or IFC4 model.');
        setErrorMessage(message);
        setStatus(modelInfo ? 'ready' : 'error');
      } finally {
        if (fileInputRef.current) {
          fileInputRef.current.value = '';
        }
      }
    },
    [ensureEngine, modelInfo, onDocumentSelected, t],
  );

  const openFilePicker = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleClear = useCallback(async () => {
    loadSeqRef.current += 1;
    autoLoadSuppressedRef.current = true;
    lastAttemptedDocIdRef.current = null;
    hasLoadedModelRef.current = false;
    setDownloadingSaved(false);
    setFailedDocument(null);
    setErrorMessage(null);
    setModelInfo(null);
    setActiveDocument(null);
    setMaterialMode('original');
    setHiddenStoreys(new Set());
    setHiddenCategories(new Set());
    setSelectedElement(null);
    setSelectionLoading(false);
    setExtraction(null);
    setCandidates([]);
    setTakeoffFeedback(null);
    setActiveTab('model');
    setStatus('empty');
    onDocumentSelected?.(null);
    if (engineRef.current) {
      await engineRef.current.clearModel();
    }
  }, [onDocumentSelected]);

  const handleToggleStorey = useCallback(async (storeyId: string) => {
    if (!engineRef.current) return;
    let nextVisible = false;
    setHiddenStoreys((prev) => {
      const next = new Set(prev);
      if (next.has(storeyId)) {
        next.delete(storeyId);
        nextVisible = true;
      } else {
        next.add(storeyId);
        nextVisible = false;
      }
      return next;
    });
    await engineRef.current.setStoreyVisibility(storeyId, nextVisible);
  }, []);

  const handleToggleCategory = useCallback(async (categoryId: string) => {
    if (!engineRef.current) return;
    let nextVisible = false;
    setHiddenCategories((prev) => {
      const next = new Set(prev);
      if (next.has(categoryId)) {
        next.delete(categoryId);
        nextVisible = true;
      } else {
        next.add(categoryId);
        nextVisible = false;
      }
      return next;
    });
    await engineRef.current.setCategoryVisibility(categoryId, nextVisible);
  }, []);

  const handleRestoreVisibility = useCallback(async () => {
    if (!engineRef.current) return;
    setHiddenStoreys(new Set());
    setHiddenCategories(new Set());
    await engineRef.current.restoreAllVisibility();
  }, []);

  const handleMaterialModeChange = useCallback(
    async (nextMode: IfcMaterialMode) => {
      if (!engineRef.current || !modelInfo || nextMode === materialMode || changingMaterialMode) {
        return;
      }
      setChangingMaterialMode(true);
      setMaterialMode(nextMode);
      try {
        await engineRef.current.setMaterialMode(nextMode);
      } catch {
        // Restore previous mode on failure
        setMaterialMode(engineRef.current.getMaterialMode());
      } finally {
        if (mountedRef.current) setChangingMaterialMode(false);
      }
    },
    [changingMaterialMode, materialMode, modelInfo],
  );

  const handleClearSelection = useCallback(async () => {
    setSelectionLoading(false);
    setSelectedElement(null);
    if (engineRef.current) {
      await engineRef.current.clearSelection();
    }
  }, []);

  const handleExtractQuantities = useCallback(async () => {
    if (!engineRef.current || extractingQuantities) return;
    setExtractingQuantities(true);
    setTakeoffFeedback(null);
    try {
      const result = await engineRef.current.extractQuantities();
      if (!mountedRef.current) return;
      setExtraction(result);
      setCandidates(result.candidates);
    } catch (err) {
      if (!mountedRef.current) return;
      setTakeoffFeedback({
        kind: 'error',
        message:
          err instanceof Error && err.message.trim()
            ? err.message
            : t('Could not extract quantities from this IFC model.'),
      });
    } finally {
      if (mountedRef.current) setExtractingQuantities(false);
    }
  }, [extractingQuantities, t]);

  const handleUpdateCandidate = useCallback(
    (id: string, patch: Partial<IfcQuantityCandidate>) => {
      setCandidates((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
      setTakeoffFeedback(null);
    },
    [],
  );

  const handleLocateElement = useCallback(
    async (localId: number) => {
      if (!engineRef.current) return;
      suppressAutoTabRef.current = true;
      try {
        const result = await engineRef.current.selectElementByLocalId(localId);
        if (result.hidden) {
          setTakeoffFeedback({
            kind: 'warning',
            message: t(
              'This element is currently hidden by a floor or category filter. Restore visibility to view it.',
            ),
          });
        }
      } finally {
        suppressAutoTabRef.current = false;
      }
    },
    [t],
  );

  const handleSendApprovedToTakeoff = useCallback(async () => {
    if (!projectId || !canWrite || sendingRef.current) return;
    sendingRef.current = true;
    setSendingToTakeoff(true);
    setTakeoffFeedback(null);

    try {
      const snapshot = await loadTakeoffFn({ data: { projectId } });
      if (!snapshot.available) {
        if (!mountedRef.current) return;
        setTakeoffFeedback({
          kind: 'warning',
          message: t(
            'Legacy Takeoff database tables are not provisioned in the connected database. Approved quantities stay ready for review locally, and no rows were written.',
          ),
        });
        return;
      }

      const plan = planIfcTakeoffImport(
        candidates,
        snapshot.items,
        modelInfo?.fileName ?? 'model.ifc',
      );

      if (plan.toImport.length === 0) {
        if (!mountedRef.current) return;
        setTakeoffFeedback({
          kind: 'warning',
          message:
            plan.skippedDuplicates.length > 0
              ? t('All approved quantities from this model are already in Takeoff.')
              : t(
                  'Only approved quantities are sent to Takeoff and BOQ. Pending and rejected items are excluded.',
                ),
        });
        return;
      }

      let imported = 0;
      try {
        for (const item of plan.toImport) {
          await saveTakeoffItemFn({
            data: {
              projectId,
              name: item.payload.name,
              category: item.payload.category,
              unit: item.payload.unit,
              basis: item.payload.basis,
              manualQuantity: item.payload.manualQuantity,
              notes: item.payload.notes,
              sources: [],
            },
          });
          imported += 1;
        }
      } finally {
        if (imported > 0) {
          await qc.invalidateQueries({
            queryKey: orgId ? ['takeoff', orgId, projectId] : ['takeoff'],
          });
        }
      }

      if (!mountedRef.current) return;
      const parts = [`${imported} imported to Takeoff`];
      if (plan.skippedDuplicates.length > 0) {
        parts.push(`${plan.skippedDuplicates.length} duplicate(s) skipped`);
      }
      if (plan.excludedUnapproved > 0) {
        parts.push(`${plan.excludedUnapproved} unapproved excluded`);
      }
      setTakeoffFeedback({
        kind: 'success',
        message: parts.join(' · '),
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setTakeoffFeedback({
        kind: 'error',
        message:
          err instanceof Error && err.message.trim()
            ? err.message
            : 'Could not send approved quantities to Takeoff. Try again.',
      });
    } finally {
      sendingRef.current = false;
      if (mountedRef.current) setSendingToTakeoff(false);
    }
  }, [
    canWrite,
    candidates,
    loadTakeoffFn,
    modelInfo?.fileName,
    orgId,
    projectId,
    qc,
    saveTakeoffItemFn,
    t,
  ]);

  const handleFitModel = useCallback(async () => {
    if (!engineRef.current) return;
    await engineRef.current.fitModel();
  }, []);

  const handleResetCamera = useCallback(async () => {
    if (!engineRef.current) return;
    await engineRef.current.resetCamera();
  }, []);

  const handleZoomIn = useCallback(async () => {
    if (!engineRef.current) return;
    await engineRef.current.zoomBy(0.75);
  }, []);

  const handleZoomOut = useCallback(async () => {
    if (!engineRef.current) return;
    await engineRef.current.zoomBy(1.33);
  }, []);

  const onDragOver = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      if (!isDragging) setIsDragging(true);
    },
    [isDragging],
  );

  const onDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setIsDragging(false);
  }, []);

  const onDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      setIsDragging(false);
      const file = event.dataTransfer.files?.[0];
      void handleFile(file);
    },
    [handleFile],
  );

  const stageLabel: Record<IfcLoadStage, string> = {
    initializing: t('Initializing 3D engine…'),
    reading: t('Reading IFC file…'),
    parsing: t('Building 3D geometry…'),
    framing: t('Framing model…'),
  };

  const tabs: Array<{ id: SidebarTab; label: string; badge?: number | undefined }> = [
    { id: 'floors', label: t('Floors'), badge: modelInfo?.storeys.length },
    { id: 'categories', label: t('Categories'), badge: modelInfo?.categoryItems.length },
    { id: 'quantities', label: t('Quantities'), badge: candidates.length || undefined },
    { id: 'properties', label: t('Properties') },
    { id: 'model', label: t('Model') },
  ];

  return (
    <div className="space-y-4">
      <input
        ref={fileInputRef}
        type="file"
        accept=".ifc"
        aria-label={t('Select IFC file')}
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          void handleFile(file);
        }}
      />

      <DcDarkCard className="overflow-hidden p-0 sm:p-0">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-dc-surface/10 px-5 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-lg font-bold text-dc-surface">{t('3D Model Viewer')}</h2>
            <p className="flex flex-wrap items-center gap-1.5 truncate text-xs text-dc-surface/65">
              <bdi>{projectName}</bdi>
              {modelInfo ? (
                <>
                  <span>{' · '}</span>
                  <bdi className="text-dc-bronze-light">{modelInfo.fileName}</bdi>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                      activeDocument
                        ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
                        : 'border-dc-surface/15 bg-dc-graphite text-dc-surface/75'
                    }`}
                  >
                    {activeDocument ? (
                      <>
                        <Cloud className="size-2.5" aria-hidden="true" />
                        <span>{t('Saved project file')}</span>
                      </>
                    ) : (
                      <>
                        <HardDrive className="size-2.5" aria-hidden="true" />
                        <span>{t('Local file')}</span>
                      </>
                    )}
                  </span>
                </>
              ) : null}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {modelInfo ? (
              <div
                role="group"
                aria-label={t('Material display mode')}
                className="inline-flex h-9 items-center rounded-full border border-dc-surface/15 bg-dc-graphite p-0.5 text-[11px] font-semibold"
              >
                <button
                  type="button"
                  onClick={() => void handleMaterialModeChange('original')}
                  disabled={status === 'loading' || changingMaterialMode}
                  aria-pressed={materialMode === 'original'}
                  className={`h-8 rounded-full px-3 transition disabled:opacity-50 ${
                    materialMode === 'original'
                      ? 'bg-dc-bronze text-dc-surface'
                      : 'text-dc-surface/75 hover:text-dc-surface'
                  }`}
                >
                  {t('Original IFC')}
                </button>
                <button
                  type="button"
                  onClick={() => void handleMaterialModeChange('category')}
                  disabled={status === 'loading' || changingMaterialMode}
                  aria-pressed={materialMode === 'category'}
                  className={`h-8 rounded-full px-3 transition disabled:opacity-50 ${
                    materialMode === 'category'
                      ? 'bg-dc-bronze text-dc-surface'
                      : 'text-dc-surface/75 hover:text-dc-surface'
                  }`}
                >
                  {t('Category Colors')}
                </button>
              </div>
            ) : null}

            {modelInfo && hasHiddenItems ? (
              <button
                type="button"
                onClick={() => void handleRestoreVisibility()}
                disabled={status === 'loading'}
                className="inline-flex h-9 items-center gap-1.5 rounded-full border border-dc-bronze/45 bg-dc-graphite px-3 text-xs font-semibold text-dc-bronze-light transition hover:bg-dc-bronze hover:text-dc-surface disabled:opacity-50"
              >
                <Eye className="size-3.5" aria-hidden="true" />
                <span>{t('Restore visibility')}</span>
              </button>
            ) : null}

            {modelInfo ? (
              <button
                type="button"
                onClick={handleClear}
                disabled={status === 'loading'}
                className="inline-flex h-9 items-center gap-1.5 rounded-full border border-dc-surface/15 px-3 text-xs font-semibold text-dc-surface/80 transition hover:bg-dc-surface/10 hover:text-dc-surface disabled:opacity-50"
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                <span>{t('Clear')}</span>
              </button>
            ) : null}

            <button
              type="button"
              onClick={openFilePicker}
              disabled={status === 'loading'}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-dc-bronze px-3.5 text-xs font-semibold text-dc-surface transition hover:bg-dc-bronze-light hover:text-dc-obsidian disabled:opacity-60"
            >
              <FileUp className="size-3.5" aria-hidden="true" />
              <span>{t('Open local .ifc')}</span>
            </button>
          </div>
        </div>

        {/* Saved project IFC drawings selector bar */}
        {hasSavedStorageContext ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-dc-surface/10 bg-dc-charcoal/80 px-5 py-2.5 text-xs">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 font-semibold text-dc-surface/80">
                <Cloud className="size-3.5 text-dc-bronze-light" aria-hidden="true" />
                <span>{t('Saved IFC drawings')}</span>
              </span>
              {loadingSavedList ? (
                <span className="inline-flex items-center gap-1.5 text-dc-surface/60">
                  <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                  <span>{t('Loading saved drawings…')}</span>
                </span>
              ) : savedListError ? (
                <span className="inline-flex items-center gap-2 text-red-300">
                  <span>{t('Could not load saved IFC drawings.')}</span>
                  <button
                    type="button"
                    onClick={() => void refetchSavedDrawings()}
                    className="font-semibold underline underline-offset-2 hover:text-red-200"
                  >
                    {t('Retry')}
                  </button>
                </span>
              ) : savedIfcDocs.length === 0 ? (
                <span className="text-dc-surface/55">
                  {t('No saved IFC drawings yet. Upload an .ifc file from Drawings.')}
                </span>
              ) : (
                <select
                  aria-label={t('Saved IFC drawings')}
                  value={activeDocument?.id ?? ''}
                  disabled={status === 'loading'}
                  onChange={(event) => {
                    const selected = savedIfcDocs.find((doc) => doc.id === event.target.value);
                    if (selected) void loadSavedDocument(selected);
                  }}
                  className="h-8 max-w-[280px] rounded-full border border-dc-surface/15 bg-dc-graphite px-3 text-xs font-medium text-dc-surface focus:border-dc-bronze-light focus:outline-none disabled:opacity-60"
                >
                  {!activeDocument ? (
                    <option value="">{t('Select a saved IFC…')}</option>
                  ) : null}
                  {savedIfcDocs.map((doc) => (
                    <option key={doc.id} value={doc.id}>
                      {`${doc.file_name} (${formatBytes(doc.size_bytes ?? 0)})`}
                    </option>
                  ))}
                </select>
              )}
            </div>
            {savedIfcDocs.length > 0 && activeDocument ? (
              <span className="text-[11px] tabular-nums text-dc-surface/55">
                {new Date(activeDocument.created_at).toLocaleDateString()} ·{' '}
                {formatBytes(activeDocument.size_bytes ?? 0)}
              </span>
            ) : null}
          </div>
        ) : null}

        <div className="grid lg:grid-cols-[1fr_320px]">
          <div
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
            className={`relative min-h-[380px] overflow-hidden bg-[#191816] sm:min-h-[480px] lg:min-h-[560px] ${
              isDragging ? 'ring-2 ring-inset ring-dc-bronze-light' : ''
            }`}
          >
            {/* Dedicated WebGL mount node — kept isolated from React UI overlays */}
            <div ref={mountRef} className="absolute inset-0" />

            {/* Compact active selection badge — solid surface, zero backdrop-blur over WebGL */}
            {status === 'ready' && (selectedElement || selectionLoading) ? (
              <div className="absolute start-3 top-3 z-20 flex max-w-[calc(100%-1.5rem)] items-center gap-2 rounded-full border border-dc-bronze/40 bg-dc-graphite/95 py-1.5 pe-2 ps-3 text-xs shadow-dc-float">
                {selectionLoading ? (
                  <>
                    <Loader2 className="size-3.5 shrink-0 animate-spin text-dc-bronze-light" aria-hidden="true" />
                    <span className="truncate text-dc-surface/85">{t('Loading properties…')}</span>
                  </>
                ) : selectedElement ? (
                  <>
                    <span className="truncate font-semibold text-dc-bronze-light">
                      <bdi>{selectedElement.name ?? formatIfcType(selectedElement.ifcType)}</bdi>
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleClearSelection()}
                      aria-label={t('Clear selection')}
                      title={t('Clear selection')}
                      className="grid size-6 shrink-0 place-items-center rounded-full text-dc-surface/70 transition hover:bg-dc-surface/15 hover:text-dc-surface"
                    >
                      <X className="size-3.5" aria-hidden="true" />
                    </button>
                  </>
                ) : null}
              </div>
            ) : null}

            {/* Inline error banner when replacing an already loaded model */}
            {errorMessage && modelInfo && status !== 'loading' ? (
              <div
                role="alert"
                className="absolute inset-x-3 top-3 z-30 flex items-start gap-2.5 rounded-[14px] border border-red-400/35 bg-[#2a1a1a] px-3.5 py-2.5 text-xs text-red-100 shadow-dc-float"
              >
                <AlertCircle className="mt-0.5 size-4 shrink-0 text-red-300" aria-hidden="true" />
                <p className="min-w-0 flex-1 leading-relaxed">{errorMessage}</p>
                <button
                  type="button"
                  onClick={() => setErrorMessage(null)}
                  className="shrink-0 font-semibold text-red-200 underline-offset-2 hover:underline"
                >
                  {t('Close')}
                </button>
              </div>
            ) : null}

            {/* Empty state */}
            {status === 'empty' ? (
              <div className="absolute inset-0 z-10 flex flex-col items-center justify-center px-6 py-10 text-center">
                <div className="mb-4 grid size-14 place-items-center rounded-[18px] border border-dc-bronze/35 bg-dc-graphite text-dc-bronze-light">
                  <Box className="size-7" aria-hidden="true" />
                </div>
                <h3 className="text-base font-semibold text-dc-surface">
                  {savedIfcDocs.length > 0
                    ? t('Select a saved IFC model')
                    : t('Load an IFC model')}
                </h3>
                <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-dc-surface/65">
                  {savedIfcDocs.length > 0
                    ? t(
                        'Choose a saved project IFC model above, or open a local .ifc file from your device.',
                      )
                    : t(
                        'Upload an .ifc file from Project Drawings to save it with the project, or open a local .ifc file directly in the browser.',
                      )}
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                  {savedIfcDocs.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => void loadSavedDocument(savedIfcDocs[0]!)}
                      className="inline-flex h-10 items-center gap-2 rounded-full bg-dc-bronze px-5 text-sm font-semibold text-dc-surface transition hover:bg-dc-bronze-light hover:text-dc-obsidian"
                    >
                      <Cloud className="size-4" aria-hidden="true" />
                      <span>{t('Open latest saved IFC')}</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={openFilePicker}
                    className={`inline-flex h-10 items-center gap-2 rounded-full px-5 text-sm font-semibold transition ${
                      savedIfcDocs.length > 0
                        ? 'border border-dc-bronze-light/45 bg-dc-graphite text-dc-surface hover:bg-dc-bronze hover:text-dc-surface'
                        : 'bg-dc-bronze text-dc-surface hover:bg-dc-bronze-light hover:text-dc-obsidian'
                    }`}
                  >
                    <FileUp className="size-4" aria-hidden="true" />
                    <span>{t('Open local .ifc')}</span>
                  </button>
                </div>
              </div>
            ) : null}

            {/* Error state when no model is loaded */}
            {status === 'error' && !modelInfo ? (
              <div
                role="alert"
                className="absolute inset-0 z-10 flex flex-col items-center justify-center px-6 py-10 text-center"
              >
                <div className="mb-4 grid size-14 place-items-center rounded-[18px] border border-red-400/35 bg-[#2a1a1a] text-red-300">
                  <AlertCircle className="size-7" aria-hidden="true" />
                </div>
                <h3 className="text-base font-semibold text-dc-surface">
                  {t('Could not load IFC model')}
                </h3>
                <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-dc-surface/75">
                  {errorMessage}
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                  {failedDocument ? (
                    <button
                      type="button"
                      onClick={() => void loadSavedDocument(failedDocument)}
                      className="inline-flex h-10 items-center gap-2 rounded-full bg-dc-bronze px-5 text-sm font-semibold text-dc-surface transition hover:bg-dc-bronze-light hover:text-dc-obsidian"
                    >
                      <Cloud className="size-4" aria-hidden="true" />
                      <span>{t('Retry')}</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={openFilePicker}
                    className="inline-flex h-10 items-center gap-2 rounded-full border border-dc-bronze-light/50 bg-dc-graphite px-5 text-sm font-semibold text-dc-surface transition hover:bg-dc-bronze hover:text-dc-surface"
                  >
                    <FileUp className="size-4" aria-hidden="true" />
                    <span>{t('Open local .ifc')}</span>
                  </button>
                </div>
              </div>
            ) : null}

            {/* Loading state — solid surface, zero backdrop-blur over WebGL */}
            {status === 'loading' ? (
              <div
                role="status"
                aria-live="polite"
                className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-[#191816]/90 px-6 text-center"
              >
                <Loader2 className="mb-3 size-8 animate-spin text-dc-bronze-light" aria-hidden="true" />
                <p className="text-sm font-semibold text-dc-surface">
                  {downloadingSaved ? t('Downloading saved IFC…') : stageLabel[stage]}
                </p>
                <p className="mt-1 text-xs text-dc-surface/60">
                  {downloadingSaved
                    ? t('Fetching file securely from project storage.')
                    : t('Large IFC models may take a moment to parse locally.')}
                </p>
              </div>
            ) : null}

            {/* Drag overlay */}
            {isDragging ? (
              <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-[#191816]/85 px-6 text-center">
                <div className="rounded-[18px] border border-dashed border-dc-bronze-light px-6 py-5">
                  <p className="text-sm font-semibold text-dc-bronze-light">
                    {t('Drop .ifc file to load')}
                  </p>
                </div>
              </div>
            ) : null}

            {/* Camera toolbar when a real model is loaded */}
            {modelInfo && status === 'ready' ? (
              <div
                role="toolbar"
                aria-label={t('Camera controls')}
                className="absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-full border border-dc-surface/15 bg-dc-graphite/95 p-1.5 shadow-dc-float"
              >
                <button
                  type="button"
                  title={t('Fit model')}
                  aria-label={t('Fit model')}
                  onClick={() => void handleFitModel()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-xs font-semibold text-dc-surface/90 transition hover:bg-dc-surface/15 hover:text-dc-bronze-light"
                >
                  <Maximize2 className="size-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">{t('Fit model')}</span>
                </button>
                <button
                  type="button"
                  title={t('Reset camera')}
                  aria-label={t('Reset camera')}
                  onClick={() => void handleResetCamera()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-xs font-semibold text-dc-surface/90 transition hover:bg-dc-surface/15 hover:text-dc-bronze-light"
                >
                  <RotateCcw className="size-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">{t('Reset camera')}</span>
                </button>
                <span className="mx-0.5 h-5 w-px bg-dc-surface/15" aria-hidden="true" />
                <button
                  type="button"
                  title={t('Zoom in')}
                  aria-label={t('Zoom in')}
                  onClick={() => void handleZoomIn()}
                  className="grid size-9 place-items-center rounded-full text-dc-surface/90 transition hover:bg-dc-surface/15 hover:text-dc-bronze-light"
                >
                  <Plus className="size-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  title={t('Zoom out')}
                  aria-label={t('Zoom out')}
                  onClick={() => void handleZoomOut()}
                  className="grid size-9 place-items-center rounded-full text-dc-surface/90 transition hover:bg-dc-surface/15 hover:text-dc-bronze-light"
                >
                  <Minus className="size-4" aria-hidden="true" />
                </button>
              </div>
            ) : null}
          </div>

          <aside className="flex max-h-[560px] flex-col border-t border-dc-surface/10 bg-dc-charcoal/95 lg:border-s lg:border-t-0">
            {modelInfo ? (
              <>
                <div
                  role="tablist"
                  aria-label={t('Model inspector')}
                  className="grid grid-cols-5 gap-1 border-b border-dc-surface/10 p-1.5"
                >
                  {tabs.map((tab) => {
                    const isActive = activeTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        onClick={() => setActiveTab(tab.id)}
                        className={`flex flex-col items-center justify-center rounded-[10px] px-1.5 py-2 text-[11px] font-semibold transition ${
                          isActive
                            ? 'bg-dc-bronze text-dc-surface'
                            : 'text-dc-surface/65 hover:bg-dc-surface/10 hover:text-dc-surface'
                        }`}
                      >
                        <span className="truncate">{tab.label}</span>
                        {typeof tab.badge === 'number' && tab.badge > 0 ? (
                          <span
                            className={`mt-0.5 text-[10px] tabular-nums leading-none ${
                              isActive ? 'text-dc-surface/85' : 'text-dc-surface/45'
                            }`}
                          >
                            {tab.badge}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>

                <div className="flex-1 overflow-y-auto p-4">
                  {activeTab === 'floors' ? (
                    <section className="space-y-3" aria-label={t('Floor tree')}>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-sm font-semibold text-dc-surface">
                          <Building2 className="size-4 text-dc-bronze-light" aria-hidden="true" />
                          <span>{t('Floor tree')}</span>
                        </div>
                        {hiddenStoreys.size > 0 ? (
                          <button
                            type="button"
                            onClick={() => void handleRestoreVisibility()}
                            className="text-[11px] font-semibold text-dc-bronze-light hover:underline"
                          >
                            {t('Show all')}
                          </button>
                        ) : null}
                      </div>

                      {modelInfo.storeys.length > 0 ? (
                        <ul className="space-y-1.5">
                          {modelInfo.storeys.map((storey) => {
                            const isHidden = hiddenStoreys.has(storey.id);
                            return (
                              <li key={storey.id}>
                                <button
                                  type="button"
                                  aria-pressed={!isHidden}
                                  onClick={() => void handleToggleStorey(storey.id)}
                                  className={`flex w-full items-center justify-between gap-2.5 rounded-[12px] border px-3 py-2.5 text-start text-xs transition ${
                                    isHidden
                                      ? 'border-dc-surface/5 bg-dc-graphite/30 text-dc-surface/45'
                                      : 'border-dc-surface/10 bg-dc-graphite/70 text-dc-surface hover:border-dc-bronze/45'
                                  }`}
                                >
                                  <span className="min-w-0 flex-1">
                                    <span className="block truncate font-semibold">
                                      <bdi>{storey.name}</bdi>
                                    </span>
                                    <span className="mt-0.5 flex items-center gap-2 text-[10px] tabular-nums text-dc-surface/55">
                                      <span>
                                        {storey.elementCount.toLocaleString()} {t('elements')}
                                      </span>
                                      {storey.elevation !== null ? (
                                        <span>{formatElevation(storey.elevation)}</span>
                                      ) : null}
                                    </span>
                                  </span>
                                  {isHidden ? (
                                    <EyeOff className="size-4 shrink-0 text-dc-surface/40" aria-hidden="true" />
                                  ) : (
                                    <Eye className="size-4 shrink-0 text-dc-bronze-light" aria-hidden="true" />
                                  )}
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      ) : (
                        <p className="rounded-[12px] bg-dc-graphite/45 p-3.5 text-xs leading-relaxed text-dc-surface/60">
                          {t('No building storeys found in this IFC model.')}
                        </p>
                      )}
                    </section>
                  ) : null}

                  {activeTab === 'categories' ? (
                    <section className="space-y-3" aria-label={t('Categories')}>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-sm font-semibold text-dc-surface">
                          <Layers className="size-4 text-dc-bronze-light" aria-hidden="true" />
                          <span>{t('IFC categories')}</span>
                        </div>
                        {hiddenCategories.size > 0 ? (
                          <button
                            type="button"
                            onClick={() => void handleRestoreVisibility()}
                            className="text-[11px] font-semibold text-dc-bronze-light hover:underline"
                          >
                            {t('Show all')}
                          </button>
                        ) : null}
                      </div>

                      {modelInfo.categoryItems.length > 0 ? (
                        <ul className="space-y-1.5">
                          {modelInfo.categoryItems.map((cat) => {
                            const isHidden = hiddenCategories.has(cat.id);
                            return (
                              <li key={cat.id}>
                                <button
                                  type="button"
                                  aria-pressed={!isHidden}
                                  onClick={() => void handleToggleCategory(cat.id)}
                                  className={`flex w-full items-center justify-between gap-2.5 rounded-[12px] border px-3 py-2 text-start text-xs transition ${
                                    isHidden
                                      ? 'border-dc-surface/5 bg-dc-graphite/30 text-dc-surface/45'
                                      : 'border-dc-surface/10 bg-dc-graphite/70 text-dc-surface hover:border-dc-bronze/45'
                                  }`}
                                >
                                  <span className="min-w-0 flex-1">
                                    <span className="block truncate font-semibold">
                                      <bdi>{t(cat.label)}</bdi>
                                    </span>
                                    <span className="text-[10px] tabular-nums text-dc-surface/55">
                                      {cat.elementCount.toLocaleString()}
                                    </span>
                                  </span>
                                  {isHidden ? (
                                    <EyeOff className="size-4 shrink-0 text-dc-surface/40" aria-hidden="true" />
                                  ) : (
                                    <Eye className="size-4 shrink-0 text-dc-bronze-light" aria-hidden="true" />
                                  )}
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      ) : (
                        <p className="rounded-[12px] bg-dc-graphite/45 p-3.5 text-xs leading-relaxed text-dc-surface/60">
                          {t('No element categories found in this IFC model.')}
                        </p>
                      )}
                    </section>
                  ) : null}

                  {activeTab === 'quantities' ? (
                    <IfcQuantityReviewPanel
                      extraction={extraction}
                      candidates={candidates}
                      extracting={extractingQuantities}
                      sending={sendingToTakeoff}
                      canWrite={canWrite}
                      hasProjectContext={Boolean(projectId)}
                      selectedLocalId={selectedElement?.localId ?? null}
                      feedback={takeoffFeedback}
                      onExtract={() => void handleExtractQuantities()}
                      onUpdateCandidate={handleUpdateCandidate}
                      onLocateElement={(localId) => void handleLocateElement(localId)}
                      onSendApproved={() => void handleSendApprovedToTakeoff()}
                    />
                  ) : null}

                  {activeTab === 'properties' ? (
                    <section className="space-y-3" aria-label={t('Properties')}>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-sm font-semibold text-dc-surface">
                          <Info className="size-4 text-dc-bronze-light" aria-hidden="true" />
                          <span>{t('Properties')}</span>
                        </div>
                        {selectedElement ? (
                          <button
                            type="button"
                            onClick={() => void handleClearSelection()}
                            className="text-[11px] font-semibold text-dc-bronze-light hover:underline"
                          >
                            {t('Clear selection')}
                          </button>
                        ) : null}
                      </div>

                      {selectionLoading ? (
                        <div className="flex items-center gap-2 rounded-[12px] bg-dc-graphite/50 p-4 text-xs text-dc-surface/70">
                          <Loader2 className="size-4 animate-spin text-dc-bronze-light" aria-hidden="true" />
                          <span>{t('Loading properties…')}</span>
                        </div>
                      ) : selectedElement ? (
                        <div className="space-y-3">
                          {selectedQuantityCount > 0 ? (
                            <button
                              type="button"
                              onClick={() => setActiveTab('quantities')}
                              className="inline-flex h-8 w-full items-center justify-center rounded-full border border-dc-bronze/45 bg-dc-bronze/15 px-3 text-[11px] font-semibold text-dc-bronze-light transition hover:bg-dc-bronze hover:text-dc-surface"
                            >
                              {`${t('View quantities')} (${selectedQuantityCount})`}
                            </button>
                          ) : null}
                          <dl className="space-y-2 rounded-[14px] bg-dc-graphite/60 p-3.5 text-xs">
                            <div>
                              <dt className="text-[10px] font-semibold uppercase tracking-wide text-dc-surface/50">
                                {t('Name')}
                              </dt>
                              <dd className="mt-0.5 break-words font-semibold text-dc-surface">
                                <bdi>{selectedElement.name ?? '—'}</bdi>
                              </dd>
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                              <div>
                                <dt className="text-[10px] font-semibold uppercase tracking-wide text-dc-surface/50">
                                  {t('IFC type')}
                                </dt>
                                <dd className="mt-0.5 break-words font-medium text-dc-bronze-light">
                                  <bdi>{formatIfcType(selectedElement.ifcType)}</bdi>
                                </dd>
                              </div>
                              <div>
                                <dt className="text-[10px] font-semibold uppercase tracking-wide text-dc-surface/50">
                                  {t('Storey')}
                                </dt>
                                <dd className="mt-0.5 break-words font-medium text-dc-surface">
                                  <bdi>{selectedElement.storeyName ?? '—'}</bdi>
                                </dd>
                              </div>
                            </div>
                            <div>
                              <dt className="text-[10px] font-semibold uppercase tracking-wide text-dc-surface/50">
                                {t('GlobalId')}
                              </dt>
                              <dd className="mt-0.5 break-all font-mono text-[11px] text-dc-surface/80">
                                <bdi>{selectedElement.globalId ?? '—'}</bdi>
                              </dd>
                            </div>
                            {selectedElement.objectType ? (
                              <div>
                                <dt className="text-[10px] font-semibold uppercase tracking-wide text-dc-surface/50">
                                  {t('Object type')}
                                </dt>
                                <dd className="mt-0.5 break-words text-dc-surface/85">
                                  <bdi>{selectedElement.objectType}</bdi>
                                </dd>
                              </div>
                            ) : null}
                            {selectedElement.tag ? (
                              <div>
                                <dt className="text-[10px] font-semibold uppercase tracking-wide text-dc-surface/50">
                                  {t('Tag')}
                                </dt>
                                <dd className="mt-0.5 break-words font-mono text-[11px] text-dc-surface/85">
                                  <bdi>{selectedElement.tag}</bdi>
                                </dd>
                              </div>
                            ) : null}
                            {selectedElement.bounds ? (
                              <div>
                                <dt className="text-[10px] font-semibold uppercase tracking-wide text-dc-surface/50">
                                  {t('Bounds')}
                                </dt>
                                <dd className="mt-0.5 tabular-nums text-dc-surface/90">
                                  {`${selectedElement.bounds.width} × ${selectedElement.bounds.depth} × ${selectedElement.bounds.height} m`}
                                </dd>
                              </div>
                            ) : null}
                          </dl>

                          {selectedElement.groups.length > 0 ? (
                            selectedElement.groups.map((group) => (
                              <div
                                key={`${group.kind}-${group.name}`}
                                className="space-y-1.5 rounded-[14px] border border-dc-surface/10 bg-dc-graphite/45 p-3"
                              >
                                <h4 className="truncate text-[11px] font-semibold text-dc-bronze-light">
                                  <bdi>{group.name}</bdi>
                                </h4>
                                <dl className="space-y-1.5 text-xs">
                                  {group.entries.map((entry, idx) => (
                                    <div
                                      key={`${entry.name}-${idx}`}
                                      className="flex items-start justify-between gap-2"
                                    >
                                      <dt className="min-w-0 break-words text-dc-surface/60">
                                        <bdi>{entry.name}</bdi>
                                      </dt>
                                      <dd className="shrink-0 max-w-[55%] break-words text-end font-medium tabular-nums text-dc-surface">
                                        <bdi>{entry.value}</bdi>
                                      </dd>
                                    </div>
                                  ))}
                                </dl>
                              </div>
                            ))
                          ) : (
                            <p className="rounded-[12px] bg-dc-graphite/45 p-3 text-xs text-dc-surface/55">
                              {t('No additional IFC property sets or quantities found for this element.')}
                            </p>
                          )}
                        </div>
                      ) : (
                        <div className="rounded-[14px] bg-dc-graphite/45 p-4 text-center text-xs text-dc-surface/60">
                          <MousePointerClick
                            className="mx-auto mb-2 size-5 text-dc-bronze-light/80"
                            aria-hidden="true"
                          />
                          <p className="leading-relaxed">
                            {t('Tap or click any element in the 3D model to inspect its IFC properties.')}
                          </p>
                        </div>
                      )}
                    </section>
                  ) : null}

                  {activeTab === 'model' ? (
                    <div className="space-y-5">
                      <section className="space-y-2.5">
                        <div className="flex items-center gap-2 text-sm font-semibold text-dc-surface">
                          <Box className="size-4 text-dc-bronze-light" aria-hidden="true" />
                          <span>{t('Model details')}</span>
                        </div>

                        <dl className="space-y-2 rounded-[14px] bg-dc-graphite/60 p-3.5 text-xs">
                          <div className="flex items-start justify-between gap-2">
                            <dt className="text-dc-surface/60">{t('File')}</dt>
                            <dd className="max-w-[165px] truncate text-end font-medium text-dc-surface">
                              <bdi>{modelInfo.fileName}</bdi>
                            </dd>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <dt className="text-dc-surface/60">{t('Size')}</dt>
                            <dd className="tabular-nums font-medium text-dc-surface">
                              {formatBytes(modelInfo.fileSizeBytes)}
                            </dd>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <dt className="text-dc-surface/60">{t('Elements')}</dt>
                            <dd className="tabular-nums font-medium text-dc-surface">
                              {modelInfo.geometryItems > 0
                                ? modelInfo.geometryItems.toLocaleString()
                                : '—'}
                            </dd>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <dt className="text-dc-surface/60">{t('Floors')}</dt>
                            <dd className="tabular-nums font-medium text-dc-surface">
                              {modelInfo.storeys.length}
                            </dd>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <dt className="text-dc-surface/60">{t('Categories')}</dt>
                            <dd className="tabular-nums font-medium text-dc-surface">
                              {modelInfo.categoryItems.length}
                            </dd>
                          </div>
                          {modelInfo.dimensions ? (
                            <div className="flex items-center justify-between gap-2">
                              <dt className="text-dc-surface/60">{t('Bounds')}</dt>
                              <dd className="tabular-nums font-medium text-dc-surface">
                                {`${modelInfo.dimensions.width} × ${modelInfo.dimensions.depth} × ${modelInfo.dimensions.height} m`}
                              </dd>
                            </div>
                          ) : null}
                          <div className="flex items-center justify-between gap-2 border-t border-dc-surface/10 pt-2">
                            <dt className="text-dc-surface/60">{t('Colors')}</dt>
                            <dd className="text-end font-medium text-dc-bronze-light">
                              {materialMode === 'original'
                                ? t('Original IFC')
                                : t('Category Colors')}
                            </dd>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <dt className="text-dc-surface/60">{t('IFC styles')}</dt>
                            <dd className="tabular-nums font-medium text-dc-surface">
                              {`${modelInfo.styleDiagnostics.ifcSurfaceStyleCount} · ${modelInfo.styleDiagnostics.distinctNonWhiteColors} ${t('distinct')}`}
                            </dd>
                          </div>
                        </dl>
                      </section>

                      <section className="space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 text-sm font-semibold text-dc-surface">
                            <Layers className="size-4 text-dc-bronze-light" aria-hidden="true" />
                            <span>{t('Import coverage')}</span>
                          </div>
                          {(modelInfo.importReport.visiblePercent ??
                            modelInfo.importReport.coveragePercent) !== null ? (
                            <span
                              className={`text-xs font-semibold tabular-nums ${
                                (modelInfo.importReport.visiblePercent ??
                                  modelInfo.importReport.coveragePercent ??
                                  0) >= 99.5
                                  ? 'text-emerald-300'
                                  : 'text-dc-bronze-light'
                              }`}
                            >
                              {`${
                                modelInfo.importReport.visiblePercent ??
                                modelInfo.importReport.coveragePercent
                              }%`}
                            </span>
                          ) : null}
                        </div>

                        <dl className="space-y-2 rounded-[14px] bg-dc-graphite/60 p-3.5 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <dt className="text-dc-surface/60">{t('Source (with geometry)')}</dt>
                            <dd className="tabular-nums font-medium text-dc-surface">
                              {modelInfo.importReport.hasSourceCounts
                                ? modelInfo.importReport.sourcePhysicalCount.toLocaleString()
                                : '—'}
                            </dd>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <dt className="text-dc-surface/60">{t('Imported (Fragments)')}</dt>
                            <dd className="tabular-nums font-medium text-dc-surface">
                              {modelInfo.importReport.hasSourceCounts
                                ? `${modelInfo.importReport.importedPhysicalCount.toLocaleString()} / ${modelInfo.importReport.sourcePhysicalCount.toLocaleString()}`
                                : modelInfo.importReport.importedPhysicalCount.toLocaleString()}
                            </dd>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <dt className="text-dc-surface/60">{t('Visible (rendered tiles)')}</dt>
                            <dd
                              className={`tabular-nums font-medium ${
                                modelInfo.importReport.missingStage2To3Count > 0
                                  ? 'text-amber-300'
                                  : 'text-emerald-300'
                              }`}
                            >
                              {modelInfo.importReport.hasThreeStageAudit
                                ? `${modelInfo.importReport.visibleSolidCount.toLocaleString()} / ${modelInfo.importReport.sourcePhysicalCount.toLocaleString()}`
                                : `${modelInfo.importReport.visibleSolidCount.toLocaleString()} / ${modelInfo.importReport.importedTotalCount.toLocaleString()}`}
                            </dd>
                          </div>
                          {modelInfo.importReport.missingPhysicalCount > 0 ? (
                            <div className="flex items-center justify-between gap-2 border-t border-dc-surface/10 pt-2">
                              <dt className="text-dc-surface/60">{t('Missing during import')}</dt>
                              <dd className="tabular-nums font-semibold text-amber-300">
                                {modelInfo.importReport.missingPhysicalCount.toLocaleString()}
                              </dd>
                            </div>
                          ) : null}
                          {modelInfo.importReport.missingStage2To3Count > 0 ? (
                            <div className="flex items-center justify-between gap-2">
                              <dt className="text-dc-surface/60">{t('Not rendered as solid')}</dt>
                              <dd className="tabular-nums font-semibold text-amber-300">
                                {modelInfo.importReport.missingStage2To3Count.toLocaleString()}
                              </dd>
                            </div>
                          ) : null}
                          {modelInfo.importReport.wireOnlyCount > 0 ? (
                            <div className="flex items-center justify-between gap-2">
                              <dt className="text-dc-surface/60">{t('Wireframe LOD only')}</dt>
                              <dd className="tabular-nums font-semibold text-amber-300">
                                {modelInfo.importReport.wireOnlyCount.toLocaleString()}
                              </dd>
                            </div>
                          ) : null}
                          {modelInfo.importReport.openingVoidCount > 0 ? (
                            <div className="flex items-center justify-between gap-2 border-t border-dc-surface/10 pt-2">
                              <dt className="text-dc-surface/60">{t('Opening voids applied')}</dt>
                              <dd className="tabular-nums font-medium text-dc-surface/80">
                                {modelInfo.importReport.openingVoidCount.toLocaleString()}
                              </dd>
                            </div>
                          ) : null}
                          {modelInfo.importReport.addedClassFilterCount > 0 ? (
                            <div className="flex items-center justify-between gap-2">
                              <dt className="text-dc-surface/60">{t('Extra IFC classes included')}</dt>
                              <dd className="tabular-nums font-medium text-emerald-300">
                                {`+${modelInfo.importReport.addedClassFilterCount.toLocaleString()}`}
                              </dd>
                            </div>
                          ) : null}
                          {modelInfo.importReport.rawShellFallbackUsed ? (
                            <div className="flex items-center justify-between gap-2">
                              <dt className="text-dc-surface/60">{t('Raw shell recovery')}</dt>
                              <dd className="tabular-nums font-medium text-emerald-300">
                                {modelInfo.importReport.recoveredElementCount > 0
                                  ? `+${modelInfo.importReport.recoveredElementCount.toLocaleString()}`
                                  : t('Active')}
                              </dd>
                            </div>
                          ) : null}
                          {modelInfo.importReport.problematicGeometryCount > 0 ? (
                            <div className="flex items-center justify-between gap-2">
                              <dt className="text-dc-surface/60">{t('Failed geometries')}</dt>
                              <dd className="tabular-nums font-semibold text-amber-300">
                                {modelInfo.importReport.problematicGeometryCount.toLocaleString()}
                              </dd>
                            </div>
                          ) : null}
                        </dl>

                        {modelInfo.importReport.missingByType.length > 0 ? (
                          <div className="space-y-1.5 rounded-[14px] border border-amber-400/25 bg-[#2a2117] p-3 text-xs">
                            <p className="font-semibold text-amber-200">
                              {t('Missing by IFC type')}
                            </p>
                            <ul className="space-y-1">
                              {modelInfo.importReport.missingByType.slice(0, 8).map((entry) => (
                                <li
                                  key={entry.ifcType}
                                  className="flex items-center justify-between gap-2 text-amber-100/85"
                                >
                                  <span className="min-w-0 truncate">
                                    <bdi>{entry.label}</bdi>
                                  </span>
                                  <span className="shrink-0 tabular-nums font-medium text-amber-200">
                                    {`${entry.missingCount} / ${entry.sourceCount}`}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        ) : null}

                        {modelInfo.importReport.sourceGeometryTypes.length > 0 ? (
                          <div className="space-y-1.5 rounded-[14px] bg-dc-graphite/45 p-3 text-xs">
                            <p className="text-[11px] font-semibold uppercase tracking-wide text-dc-surface/55">
                              {t('Source geometry types')}
                            </p>
                            <ul className="space-y-1">
                              {modelInfo.importReport.sourceGeometryTypes.map((entry) => (
                                <li
                                  key={entry.ifcType}
                                  className="flex items-center justify-between gap-2 text-dc-surface/75"
                                >
                                  <span className="min-w-0 truncate">
                                    <bdi>{formatIfcType(entry.ifcType)}</bdi>
                                  </span>
                                  <span className="shrink-0 tabular-nums text-dc-surface/90">
                                    {entry.count.toLocaleString()}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        ) : null}
                      </section>

                      {hasHiddenItems ? (
                        <button
                          type="button"
                          onClick={() => void handleRestoreVisibility()}
                          className="inline-flex h-9 w-full items-center justify-center gap-2 rounded-full border border-dc-bronze/45 bg-dc-graphite text-xs font-semibold text-dc-bronze-light transition hover:bg-dc-bronze hover:text-dc-surface"
                        >
                          <Eye className="size-3.5" aria-hidden="true" />
                          <span>{t('Restore visibility')}</span>
                        </button>
                      ) : null}

                      <section className="space-y-2.5 border-t border-dc-surface/10 pt-4">
                        <h3 className="text-xs font-semibold uppercase tracking-wide text-dc-surface/55">
                          {t('Navigation')}
                        </h3>
                        <ul className="space-y-2 text-xs text-dc-surface/75">
                          <li className="flex items-center gap-2.5">
                            <Orbit className="size-3.5 shrink-0 text-dc-bronze-light" aria-hidden="true" />
                            <span>{t('Orbit: Left-drag or 1 finger')}</span>
                          </li>
                          <li className="flex items-center gap-2.5">
                            <Move className="size-3.5 shrink-0 text-dc-bronze-light" aria-hidden="true" />
                            <span>{t('Pan: Right-drag or 2 fingers')}</span>
                          </li>
                          <li className="flex items-center gap-2.5">
                            <ZoomIn className="size-3.5 shrink-0 text-dc-bronze-light" aria-hidden="true" />
                            <span>{t('Zoom: Scroll or pinch')}</span>
                          </li>
                          <li className="flex items-center gap-2.5">
                            <MousePointerClick className="size-3.5 shrink-0 text-dc-bronze-light" aria-hidden="true" />
                            <span>{t('Select: Click or tap an element')}</span>
                          </li>
                        </ul>
                      </section>
                    </div>
                  ) : null}
                </div>
              </>
            ) : (
              <div className="flex flex-col gap-5 p-5">
                <section className="space-y-2.5">
                  <div className="flex items-center gap-2 text-sm font-semibold text-dc-surface">
                    <Box className="size-4 text-dc-bronze-light" aria-hidden="true" />
                    <span>{t('Model details')}</span>
                  </div>
                  <p className="text-xs leading-relaxed text-dc-surface/60">
                    {t('Select a saved project IFC model or open a local .ifc file to inspect geometry and quantities.')}
                  </p>
                </section>

                <section className="space-y-2.5 border-t border-dc-surface/10 pt-4">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-dc-surface/55">
                    {t('Navigation')}
                  </h3>
                  <ul className="space-y-2 text-xs text-dc-surface/75">
                    <li className="flex items-center gap-2.5">
                      <Orbit className="size-3.5 shrink-0 text-dc-bronze-light" aria-hidden="true" />
                      <span>{t('Orbit: Left-drag or 1 finger')}</span>
                    </li>
                    <li className="flex items-center gap-2.5">
                      <Move className="size-3.5 shrink-0 text-dc-bronze-light" aria-hidden="true" />
                      <span>{t('Pan: Right-drag or 2 fingers')}</span>
                    </li>
                    <li className="flex items-center gap-2.5">
                      <ZoomIn className="size-3.5 shrink-0 text-dc-bronze-light" aria-hidden="true" />
                      <span>{t('Zoom: Scroll or pinch')}</span>
                    </li>
                    <li className="flex items-center gap-2.5">
                      <MousePointerClick className="size-3.5 shrink-0 text-dc-bronze-light" aria-hidden="true" />
                      <span>{t('Select: Click or tap an element')}</span>
                    </li>
                  </ul>
                </section>
              </div>
            )}
          </aside>
        </div>
      </DcDarkCard>
    </div>
  );
}
