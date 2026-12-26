import { legacyClient } from "@/lib/legacy-schema";
import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Box, Download, Trash2, Upload, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { authUserQuery, membershipQuery } from "@/lib/org";
import { uploadDrawing, inspectDrawing, extractDrawingMeasurements, deleteDrawing } from "@/lib/drawings.functions";
import { isIfcFileName, MAX_DRAWING_BYTES, MAX_IFC_BYTES, type PdfInspection } from "@/lib/drawings";
import { MEASUREMENT_VERSION, type MeasurementExtraction } from "@/lib/measurements";
import type { ReviewEvent } from "@/lib/measurement-review";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { DrawingMeasurements } from "@/components/DrawingMeasurements";
import { DxfDrawingPreview } from "@/components/DxfDrawingPreview";
import { missingWorkflowStorage, SCANNED_PDF_PENDING } from "@/lib/drawing-workflow";

export function ProjectDrawings({ projectId, orgId, canWrite, onOpenIn3D }: { projectId: string; orgId: string; canWrite: boolean; onOpenIn3D?: (documentId: string) => void }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [measuring, setMeasuring] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; fileName: string } | null>(null);
  const upload = useServerFn(uploadDrawing);
  const inspect = useServerFn(inspectDrawing);
  const extract = useServerFn(extractDrawingMeasurements);
  const remove = useServerFn(deleteDrawing);
  const key = ["drawings", orgId, projectId];
  const eventsKey = ["measurement-events", orgId, projectId];
  const { data: drawings = [], error, isPending } = useQuery({
    queryKey: key,
    queryFn: async () => {
      const { data, error } = await supabase.from("documents").select("*").eq("org_id", orgId).eq("project_id", projectId).eq("kind", "drawing").order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
    refetchInterval: (query) => {
      if (busy) return 2000;
      const rows = query.state.data ?? [];
      return rows.some((drawing) => drawing.status === "extracting") ? 3000 : false;
    },
  });
  const { data: reviewData, error: reviewError } = useQuery({
    queryKey: eventsKey,
    enabled: drawings.length > 0,
    queryFn: async () => {
      const { data, error } = await legacyClient(supabase).from("measurement_review_events").select("document_id, candidate_id, source_checksum, action, corrected_value, corrected_unit, actor_id, created_at, note").eq("org_id", orgId).in("document_id", drawings.map(drawing => drawing.id)).order("created_at", { ascending: true });
      if (missingWorkflowStorage(error)) return { events: [] as ReviewEvent[], available: false };
      if (error) throw error;
      return { events: data, available: true };
    },
  });
  const reviewEvents = reviewData?.events ?? [];
  const { data: authUser } = useQuery(authUserQuery);
  const { data: membership } = useQuery(membershipQuery);
  const currentUserId = authUser?.id ?? null;
  const canDelete = canWrite && (membership?.role === "owner" || membership?.role === "admin");
  const isBusy = busy !== null || measuring || deletingId !== null;
  async function runInspection(id: string) {
    setBusy(id);
    try { await inspect({ data: { documentId: id, projectId } }); }
    catch (error) { toast.error(error instanceof Error ? error.message : "Inspection failed."); }
    finally { setBusy(null); await qc.invalidateQueries({ queryKey: key }); }
  }
  async function runMeasurements(id: string) {
    setMeasuring(true);
    try { await extract({ data: { documentId: id, projectId } }); }
    catch (error) { toast.error(error instanceof Error ? error.message : "Measurement extraction failed."); }
    finally { setMeasuring(false); await qc.invalidateQueries({ queryKey: key }); await qc.invalidateQueries({ queryKey: ["takeoff", orgId, projectId] }); }
  }
  async function selectFile(file: File | undefined) {
    if (!file) return;
    const isIfc = isIfcFileName(file.name);
    if (!/\.(pdf|dxf|dwg|ifc)$/i.test(file.name)) { toast.error("Select a PDF, DXF, DWG or IFC drawing."); return; }
    if (isIfc && file.size > MAX_IFC_BYTES) { toast.error("IFC files must be no larger than 20 MiB."); return; }
    if (!isIfc && file.size > MAX_DRAWING_BYTES) { toast.error("Select a PDF, DXF or DWG no larger than 20 MiB."); return; }
    setBusy("upload");
    try {
      const form = new FormData(); form.set("projectId", projectId); form.set("file", file);
      const { id } = await upload({ data: form });
      await qc.invalidateQueries({ queryKey: key });
      if (isIfc) {
        toast.success("IFC model uploaded. Click Open in 3D to view it.");
      } else {
        await runInspection(id);
      }
    } catch (error) { toast.error(error instanceof Error ? error.message : "Upload failed."); }
    finally { setBusy(null); await qc.invalidateQueries({ queryKey: key }); if (input.current) input.current.value = ""; }
  }
  async function download(path: string, name: string) {
    const { data, error } = await supabase.storage.from("documents").download(path);
    if (error || !data) { toast.error("Source file is unavailable."); return; }
    const url = URL.createObjectURL(data); const a = document.createElement("a"); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function confirmDelete() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeletingId(target.id);
    try {
      const result = await remove({ data: { documentId: target.id, projectId } });
      if ("warning" in result && result.warning) {
        toast.warning(result.warning);
      } else {
        toast.success(`Deleted "${target.fileName}".`);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not delete drawing.");
    } finally {
      setDeletingId(null);
      setDeleteTarget(null);
      await Promise.all([
        qc.invalidateQueries({ queryKey: key }),
        qc.invalidateQueries({ queryKey: eventsKey }),
        qc.invalidateQueries({ queryKey: ["takeoff", orgId, projectId] }),
      ]);
    }
  }
  return (
    <section aria-label="Project drawings">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">Drawings</h2>
        {canWrite && <><input ref={input} type="file" accept="application/pdf,image/vnd.dxf,image/vnd.dwg,application/x-step,.pdf,.dxf,.dwg,.ifc" className="hidden" aria-label="Drawing file" onChange={e => void selectFile(e.target.files?.[0])} /><Button disabled={isBusy} onClick={() => input.current?.click()}><Upload className="mr-2 size-4" />{busy === "upload" ? "Uploading…" : "Upload drawing"}</Button></>}
      </div>
      {isPending && <p className="mt-4 text-sm text-muted-foreground">Loading drawings…</p>}
      {error && <p role="alert" className="mt-4 text-sm text-destructive">Could not load drawings: {error.message}</p>}
      {reviewError && <p role="alert" className="mt-4 text-sm text-destructive">Could not load measurement decisions: {reviewError.message}</p>}
      {reviewData && !reviewData.available && <p className="mt-4 text-sm text-muted-foreground">Measurement approval is not enabled for this business yet. Extracted candidates remain unverified.</p>}
      {!isPending && !error && drawings.length === 0 && <p className="mt-4 text-sm text-muted-foreground">No drawings uploaded.</p>}
      <ul className="mt-4 divide-y">
        {drawings.map(drawing => {
          const metadata = drawing.extracted_data && typeof drawing.extracted_data === "object" && !Array.isArray(drawing.extracted_data) ? drawing.extracted_data : {};
          const inspection = metadata["inspection"] as unknown as PdfInspection | undefined;
          const storedMeasurements = metadata["measurements"] as unknown as MeasurementExtraction | undefined;
          const measurements = storedMeasurements?.version === MEASUREMENT_VERSION ? storedMeasurements : null;
          const issues = Array.isArray(drawing.extraction_issues) ? drawing.extraction_issues.filter((i): i is string => typeof i === "string") : [];
          const isDwg = drawing.file_name.toLowerCase().endsWith(".dwg");
          const isIfc = isIfcFileName(drawing.file_name);
          const status = deletingId === drawing.id ? "Deleting…" : isDwg && drawing.status === "failed" ? "DXF conversion required" : isIfc && drawing.status === "uploaded" ? "Ready for 3D" : busy === drawing.id ? "Inspecting…" : ({ uploaded: "Uploaded", extracting: "Inspecting / interrupted", needs_review: "Inspected · unverified", verified: "Reviewed", failed: "Failed" })[drawing.status];
          return <li key={drawing.id} className="py-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0"><p className="break-all font-medium">{drawing.file_name}</p><p className="text-xs text-muted-foreground">{new Date(drawing.created_at).toLocaleString()} · {((drawing.size_bytes ?? 0) / 1024).toFixed(0)} KiB</p></div>
              <div className="flex flex-wrap items-center gap-2"><Badge variant={drawing.status === "failed" ? "destructive" : "secondary"}>{status}</Badge>{isIfc && onOpenIn3D && <Button variant="default" size="sm" disabled={isBusy} onClick={() => onOpenIn3D(drawing.id)}><Box className="mr-2 size-4" />Open in 3D</Button>}<Button variant="ghost" size="icon" title="Download original drawing" aria-label={`Download ${drawing.file_name}`} disabled={deletingId === drawing.id} onClick={() => void download(drawing.storage_path, drawing.file_name)}><Download className="size-4" /></Button>{canWrite && !inspection && !isDwg && !isIfc && <Button variant="outline" size="sm" disabled={isBusy} onClick={() => void runInspection(drawing.id)}><RefreshCw className="mr-2 size-4" />{drawing.status === "uploaded" ? "Inspect" : "Retry inspection"}</Button>}{canDelete && <Button variant="ghost" size="icon" className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive" title="Delete drawing" aria-label={`Delete ${drawing.file_name}`} disabled={isBusy} onClick={() => setDeleteTarget({ id: drawing.id, fileName: drawing.file_name })}><Trash2 className="size-4" /></Button>}</div>
            </div>
            {issues.length > 0 && <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted-foreground">{issues.map(issue => <li key={issue}>{issue}</li>)}</ul>}
            {!isIfc && inspection?.pages.some(page => page.imageOperators > 0 && !page.textItems.some(item => item.text.trim())) && <p className="mt-3 text-sm text-muted-foreground">{SCANNED_PDF_PENDING}</p>}
            {!isIfc && <DrawingMeasurements extraction={measurements} events={reviewEvents.filter((event: ReviewEvent) => event.document_id === drawing.id)} canExtract={canWrite && inspection !== undefined} canWrite={canWrite && reviewData?.available === true && !reviewError} busy={isBusy} projectId={projectId} documentId={drawing.id} fileName={drawing.file_name} currentUserId={currentUserId} onExtract={() => void runMeasurements(drawing.id)} onChanged={() => { void qc.invalidateQueries({ queryKey: eventsKey }); void qc.invalidateQueries({ queryKey: ["takeoff", orgId, projectId] }); }} />}
            {!isIfc && inspection?.format === "dxf" && inspection.cad && <details className="mt-3 text-sm"><summary className="cursor-pointer font-medium">DXF geometry · {inspection.cad.entities.length} entities · {inspection.cad.dimensions.length} dimensions</summary><div className="mt-3 space-y-3"><p className="text-muted-foreground">Declared units: {inspection.cad.units ?? "not available"} · Layers: {inspection.cad.layers.join(", ") || "none"}</p><DxfDrawingPreview cad={inspection.cad} />{inspection.pages[0]?.annotationCandidates.length ? <p>Written annotation candidates: {inspection.pages[0].annotationCandidates.join(" · ")}</p> : null}<p className="break-all text-xs text-muted-foreground">SHA-256: {String(metadata["checksum"] ?? "Unavailable")}</p></div></details>}
            {!isIfc && inspection && inspection.format !== "dxf" && <details className="mt-3 text-sm"><summary className="cursor-pointer font-medium">PDF evidence · {inspection.pageCount} pages</summary><div className="mt-3 space-y-4">{inspection.pages.map(page => <div key={page.page}><h3 className="font-medium">Page {page.page}</h3><p className="text-muted-foreground">Text: {page.textItems.some(t => t.text.trim()) ? "extractable" : "none found"} · Vector operators: {page.vectorOperators} · Image operators: {page.imageOperators}</p>{page.annotationCandidates.length > 0 && <p className="mt-1">Unverified annotation candidates: {page.annotationCandidates.join(" · ")}</p>}<pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded border bg-muted/30 p-3 font-mono text-xs">{page.textItems.map(i => i.text).join(" ") || "No extractable text."}</pre></div>)}<p className="break-all text-xs text-muted-foreground">SHA-256: {String(metadata["checksum"] ?? "Unavailable")}</p></div></details>}
            {isIfc && <p className="mt-2 break-all text-xs text-muted-foreground">SHA-256: {String(metadata["checksum"] ?? "Unavailable")}</p>}
          </li>;
        })}
      </ul>
      <AlertDialog open={deleteTarget !== null} onOpenChange={(open) => { if (!open && deletingId === null) setDeleteTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete drawing?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete <span className="break-all font-medium text-foreground">{deleteTarget?.fileName}</span> and its stored file. The project and other documents will not be affected.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deletingId !== null}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={deletingId !== null}
              onClick={(e) => {
                e.preventDefault();
                void confirmDelete();
              }}
            >
              {deletingId !== null ? "Deleting…" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}