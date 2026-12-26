import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Database, Json } from "@/integrations/supabase/types";
import {
  assertDrawingAccess,
  DWG_CONVERSION_MESSAGE,
  IFC_VIEWER_MESSAGE,
  isIfcFileName,
  MAX_DRAWING_BYTES,
  MAX_IFC_BYTES,
  validateDrawing,
  type PdfInspection,
} from "./drawings";
import { MEASUREMENT_VERSION } from "./measurements";

const drawingInput = z.object({ documentId: z.string().uuid(), projectId: z.string().uuid() });

function metadataOf(value: Json | null): Record<string, Json | undefined> {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

export async function loadWritableDrawing(supabase: SupabaseClient<Database>, data: z.infer<typeof drawingInput>) {
  const [{ data: document }, { data: project }] = await Promise.all([
    supabase.from("documents").select("*").eq("id", data.documentId).single(),
    supabase.from("projects").select("id,org_id").eq("id", data.projectId).single(),
  ]);
  if (!document || !project) throw new Error("Drawing is not accessible.");
  assertDrawingAccess(document, project);
  const { data: writer, error: roleError } = await supabase.rpc("can_write_org", { _org: project.org_id });
  if (roleError || !writer) throw new Error("You do not have permission to change drawings.");
  return { document, previous: metadataOf(document.extracted_data) };
}

export const uploadDrawing = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: FormData) => {
    if (!(input instanceof FormData)) throw new Error("Invalid upload.");
    return input;
  })
  .handler(async ({ data, context }) => {
    const projectId = z.string().uuid().parse(data.get("projectId"));
    const file = data.get("file");
    if (!(file instanceof File)) throw new Error("Select a PDF, DXF, DWG or IFC drawing.");
    const { supabase, userId } = context;
    const { data: project, error: projectError } = await supabase.from("projects").select("id,org_id").eq("id", projectId).single();
    if (projectError || !project) throw new Error("Project is not accessible.");
    const { data: writer, error: roleError } = await supabase.rpc("can_write_org", { _org: project.org_id });
    if (roleError || !writer) throw new Error("You do not have permission to upload drawings.");
    const isIfc = isIfcFileName(file.name);
    if (isIfc && file.size > MAX_IFC_BYTES) throw new Error("IFC files must be no larger than 20 MiB.");
    if (!isIfc && file.size > MAX_DRAWING_BYTES) throw new Error("Drawing files must be no larger than 20 MiB.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const format = validateDrawing(bytes, file.name);
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    const checksum = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
    const id = crypto.randomUUID();
    const path = `${project.org_id}/${project.id}/${id}.${format}`;
    const mimeType = { pdf: "application/pdf", dxf: "image/vnd.dxf", dwg: "image/vnd.dwg", ifc: "application/x-step" }[format];
    const pipeline = format === "ifc" ? "ifc-viewer-v1" : `${format}-inspection-v1`;
    const { error: insertError } = await supabase.from("documents").insert({ id, org_id: project.org_id, project_id: project.id, storage_path: path, file_name: file.name.replace(/[\x00-\x1f]/g, "").slice(0, 200), kind: "drawing", mime_type: mimeType, size_bytes: bytes.byteLength, uploaded_by: userId, status: "uploaded", extracted_data: { checksum, pipeline, attempts: [] } });
    if (insertError) { console.error("Drawing record insert failed", insertError.code, insertError.message); throw new Error("Could not record the drawing."); }
    const { error: uploadError } = await supabase.storage.from("documents").upload(path, bytes, { contentType: mimeType, upsert: false });
    if (uploadError) {
      await supabase.from("documents").update({ status: "failed", extraction_issues: ["Upload failed. Select the file and upload again."] }).eq("id", id);
      throw new Error("Upload failed. Select the file and upload again.");
    }
    return { id };
  });

export const inspectDrawing = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(drawingInput)
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    const { document, previous } = await loadWritableDrawing(supabase, data);
    if (isIfcFileName(document.file_name)) throw new Error(IFC_VIEWER_MESSAGE);
    if (previous["inspection"] && document.status === "needs_review") return { id: document.id, status: "needs_review" };
    if (document.status === "extracting" && Date.now() - Date.parse(document.updated_at) < 120_000) throw new Error("Inspection is already running. Try again in two minutes if it remains interrupted.");
    const now = new Date().toISOString();
    const { data: claimed, error: claimError } = await supabase.from("documents").update({ status: "extracting", updated_at: now }).eq("id", document.id).eq("updated_at", document.updated_at).select("id").maybeSingle();
    if (claimError || !claimed) throw new Error("Drawing changed. Refresh and try again.");
    const attempts: Json[] = Array.isArray(previous["attempts"]) ? previous["attempts"] : [];
    try {
      const { data: blob, error: downloadError } = await supabase.storage.from("documents").download(document.storage_path);
      if (downloadError || !blob) throw new Error("Source file is unavailable. Upload it again.");
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const format = validateDrawing(bytes, document.file_name);
      if (format === "dwg") throw new Error(DWG_CONVERSION_MESSAGE);
      const hash = await crypto.subtle.digest("SHA-256", bytes);
      const checksum = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
      if (checksum !== previous["checksum"]) throw new Error("Source checksum changed. Upload a new revision instead.");
      const inspection = format === "dxf"
        ? (await import("./dxf-inspection.server")).inspectDxf(bytes)
        : await (await import("./pdf-inspection.server")).inspectPdf(bytes);
      const { extractDrawing } = await import("./drawing-ocr.server");
      const measurements = await extractDrawing(bytes, document.file_name, inspection, checksum);
      const extractionModel = format === "dxf" ? "dxf-parser-1.1.2" : measurements.ocr?.model ? `unpdf-1.4.0+${measurements.ocr.model}` : "unpdf-1.4.0";
      const { error } = await supabase.from("documents").update({ status: "needs_review", extraction_model: extractionModel, extracted_data: { ...previous, inspection: inspection as unknown as Json, measurements: measurements as unknown as Json, attempts: [...attempts, { startedAt: now, finishedAt: new Date().toISOString(), status: "needs_review" }] }, extraction_issues: inspection.warnings }).eq("id", document.id);
      if (error) throw new Error("Could not save inspection. Retry inspection.");
      return { id: document.id, status: "needs_review" };
    } catch (error) {
      const message = error instanceof Error && /^(PDF |DXF |DWG |Source |Inspection |Could not)/.test(error.message) ? error.message : "Drawing inspection failed. The file may be corrupt or unsupported. Upload a valid PDF or ASCII DXF, or retry.";
      const { error: saveError } = await supabase.from("documents").update({ status: "failed", extraction_issues: [message], extracted_data: { ...previous, attempts: [...attempts, { startedAt: now, finishedAt: new Date().toISOString(), status: "failed", error: message }] } }).eq("id", document.id);
      if (saveError) throw new Error("Inspection failed and its status could not be saved. Refresh and retry after two minutes.");
      return { id: document.id, status: "failed" };
    }
  });

export const extractDrawingMeasurements = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(drawingInput)
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    const { document, previous } = await loadWritableDrawing(supabase, data);
    if (isIfcFileName(document.file_name)) throw new Error(IFC_VIEWER_MESSAGE);
    const inspection = previous["inspection"];
    const checksum = previous["checksum"];
    if (!inspection || typeof inspection !== "object" || typeof checksum !== "string") throw new Error("Inspect this drawing before extracting measurements.");
    const existing = previous["measurements"];
    if (existing && typeof existing === "object" && !Array.isArray(existing) && existing["version"] === MEASUREMENT_VERSION && !existing["error"]) return { id: document.id, status: existing["status"] };
    const { data: blob, error: downloadError } = await supabase.storage.from("documents").download(document.storage_path);
    if (downloadError || !blob) throw new Error("Source file is unavailable. Upload it again.");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const format = validateDrawing(bytes, document.file_name);
    if (format === "dwg") throw new Error(DWG_CONVERSION_MESSAGE);
    const { extractDrawing } = await import("./drawing-ocr.server");
    const measurements = await extractDrawing(bytes, document.file_name, inspection as unknown as PdfInspection, checksum);
    const { error } = await supabase.from("documents").update({ extracted_data: { ...previous, measurements: measurements as unknown as Json } }).eq("id", document.id);
    if (error) throw new Error("Could not save measurements. Try again.");
    return { id: document.id, status: measurements.status };
  });

export const deleteDrawing = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(drawingInput)
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    const { document } = await loadWritableDrawing(supabase, data);
    const { data: isAdmin, error: roleError } = await supabase.rpc("is_org_admin", { _org: document.org_id });
    if (roleError || !isAdmin) throw new Error("Only organization owners and admins can delete drawings.");
    const { data: removed, error: deleteError } = await supabase
      .from("documents")
      .delete()
      .eq("id", document.id)
      .eq("org_id", document.org_id)
      .eq("project_id", data.projectId)
      .eq("kind", "drawing")
      .select("id, storage_path")
      .maybeSingle();
    if (deleteError) {
      if (deleteError.code === "23503") {
        throw new Error("This drawing cannot be deleted because it has recorded measurement review decisions.");
      }
      if (deleteError.code === "42501") {
        throw new Error("You do not have permission to delete this drawing.");
      }
      console.error("Drawing record delete failed", deleteError.code, deleteError.message);
      throw new Error("Could not delete drawing. Try again.");
    }
    if (!removed) throw new Error("Drawing could not be deleted or no longer exists.");
    if (removed.storage_path !== document.storage_path || removed.storage_path.includes("..")) {
      return { id: removed.id, storageRemoved: false, warning: "Drawing record deleted, but the stored file path could not be verified for cleanup." };
    }
    const { error: storageError } = await supabase.storage.from("documents").remove([removed.storage_path]);
    if (storageError) {
      console.error("Drawing file cleanup failed", storageError.message);
      return { id: removed.id, storageRemoved: false, warning: "Drawing record deleted, but the stored file could not be removed." };
    }
    return { id: removed.id, storageRemoved: true };
  });

