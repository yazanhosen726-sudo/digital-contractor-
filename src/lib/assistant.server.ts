import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/integrations/supabase/types";
import { financialReport } from "./finance/report";
import { missingWorkflowStorage } from "./drawing-workflow";
import { missingBoqCostColumns, missingInvoiceDraftSchema } from "./boq-schema";
import { legacyClient } from "./legacy-schema";
import { MEASUREMENT_VERSION, type MeasurementExtraction } from "./measurements";
import {
  approvedMeasurements as getApprovedMeasurements,
  effectiveMeasurement,
  effectiveMeasurementType,
  reviewCandidates,
  reviewTotals as computeReviewTotals,
  type ReviewEvent,
} from "./measurement-review";
import {
  itemQuantity,
  type CatalogMeasurement,
  type TakeoffBasis,
  type TakeoffMethod,
  type TakeoffUnit,
} from "./takeoff";
import {
  AI_UNAVAILABLE_MESSAGE,
  ASSISTANT_MODEL,
  AssistantHttpError,
  buildAssistantAdvisorChecks,
  buildAssistantSystemPrompt,
  buildGeminiContents,
  extractBearerToken,
  extractProviderErrorInfo,
  MAX_CANDIDATES_PER_DOCUMENT,
  MAX_CONTEXT_BOQ_ITEMS,
  MAX_CONTEXT_BOQS,
  MAX_CONTEXT_DOCUMENTS,
  MAX_CONTEXT_ESTIMATES,
  MAX_CONTEXT_LINE_ITEMS,
  MAX_CONTEXT_LIST_ITEMS,
  MAX_CONTEXT_OTHER_DOCUMENTS,
  MAX_CONTEXT_PROCUREMENT_ITEMS,
  MAX_CONTEXT_TAKEOFF_ITEMS,
  MAX_DOC_DATA_EXCERPT_CHARS,
  MAX_DRAWING_TEXT_EXCERPT_CHARS,
  MAX_OUTPUT_TOKENS,
  selectAssistantDomains,
  type ApprovedMeasurementSummary,
  type AssistantDocumentSummary,
  type AssistantDomainSelection,
  type AssistantMessage,
  type AssistantOtherDocumentSummary,
  type DocumentMeasurementExcerpt,
  type DrawingCadSummary,
  type ModuleAvailability,
  type ProjectAssistantContext,
} from "./assistant";

export const AUTH_TIMEOUT_MS = 6_000;
export const CORE_DB_TIMEOUT_MS = 10_000;
export const OPTIONAL_DB_TIMEOUT_MS = 6_000;
export const GEMINI_TTFT_TIMEOUT_MS = 30_000;

const CORE_REST_TABLE_REGEX =
  /\/rest\/v1\/(?:projects|expenses|purchase_orders|budget_revisions|receivables|payments|exchange_rates|documents)(?:[/?#]|$)/;

function makeTimeoutError(message: string): Error {
  const error = new Error(message);
  error.name = "TimeoutError";
  return error;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && error.name === "TimeoutError";
}

function linkAbortSignal(
  parentSignal: AbortSignal | null | undefined,
  controller: AbortController,
): () => void {
  if (!parentSignal) return () => {};
  if (parentSignal.aborted) {
    controller.abort(parentSignal.reason);
    return () => {};
  }
  const onAbort = () => controller.abort(parentSignal.reason);
  parentSignal.addEventListener("abort", onAbort, { once: true });
  return () => parentSignal.removeEventListener("abort", onAbort);
}

function resolveSupabaseTimeoutMs(url: string): number {
  if (url.includes("/auth/v1/")) return AUTH_TIMEOUT_MS;
  if (CORE_REST_TABLE_REGEX.test(url)) return CORE_DB_TIMEOUT_MS;
  return OPTIONAL_DB_TIMEOUT_MS;
}

export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  timeoutMs: number,
  parentSignal?: AbortSignal | null,
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const unlinkParent = linkAbortSignal(parentSignal, controller);
  const unlinkInit = linkAbortSignal(init?.signal, controller);
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (error) {
    if (timedOut) {
      throw makeTimeoutError("Request timed out");
    }
    throw error;
  } finally {
    clearTimeout(timer);
    unlinkParent();
    unlinkInit();
  }
}

async function withTimeout<T>(
  operation: PromiseLike<T>,
  timeoutMs: number,
  parentSignal: AbortSignal | undefined,
  timeoutMessage: string,
): Promise<T> {
  if (parentSignal?.aborted) {
    throw parentSignal.reason instanceof Error
      ? parentSignal.reason
      : Object.assign(new Error("Request aborted"), { name: "AbortError" });
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let onParentAbort: (() => void) | undefined;

  const racePromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(makeTimeoutError(timeoutMessage));
    }, timeoutMs);
    if (parentSignal) {
      onParentAbort = () => {
        reject(
          parentSignal.reason instanceof Error
            ? parentSignal.reason
            : Object.assign(new Error("Request aborted"), { name: "AbortError" }),
        );
      };
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  });

  try {
    return await Promise.race([Promise.resolve(operation), racePromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (parentSignal && onParentAbort) {
      parentSignal.removeEventListener("abort", onParentAbort);
    }
  }
}

async function withOptionalTimeout<T>(
  operation: PromiseLike<{ data: T | null; error: { code?: string; message?: string; details?: string } | null }>,
  timeoutMs: number,
  parentSignal: AbortSignal | undefined,
): Promise<{ data: T | null; error: { code?: string; message?: string; details?: string } | null }> {
  try {
    return await withTimeout(operation, timeoutMs, parentSignal, "Optional project query timed out");
  } catch (error) {
    if (isTimeoutError(error)) {
      return {
        data: null,
        error: { code: "TIMEOUT", message: "Optional project query timed out." },
      };
    }
    if (isAbortError(error) && parentSignal?.aborted) {
      throw error;
    }
    return {
      data: null,
      error: {
        code: "NETWORK_ERROR",
        message: error instanceof Error ? error.message : "Optional project query failed.",
      },
    };
  }
}

function isNewSupabaseApiKey(value: string): boolean {
  return value.startsWith("sb_publishable_") || value.startsWith("sb_secret_");
}

function createSupabaseFetch(supabaseKey: string, requestSignal?: AbortSignal): typeof fetch {
  return (input, init) => {
    const headers = new Headers(
      typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined,
    );
    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => headers.set(key, value));
    }
    if (isNewSupabaseApiKey(supabaseKey) && headers.get("Authorization") === `Bearer ${supabaseKey}`) {
      headers.delete("Authorization");
    }
    headers.set("apikey", supabaseKey);
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return fetchWithTimeout(input, { ...init, headers }, resolveSupabaseTimeoutMs(url), requestSignal);
  };
}

export async function authenticateAssistantRequest(request: Request): Promise<{
  supabase: SupabaseClient<Database>;
  userId: string;
}> {
  const supabaseUrl = process.env["SUPABASE_URL"];
  const supabaseKey = process.env["SUPABASE_PUBLISHABLE_KEY"];
  if (!supabaseUrl || !supabaseKey) {
    throw new AssistantHttpError(503, "Project data connection is not configured.");
  }

  const token = extractBearerToken(request);
  if (!token) {
    throw new AssistantHttpError(401, "Sign in to use the project assistant.");
  }

  const supabase = createClient<Database>(supabaseUrl, supabaseKey, {
    global: {
      fetch: createSupabaseFetch(supabaseKey, request.signal),
      headers: { Authorization: `Bearer ${token}` },
    },
    auth: {
      storage: undefined,
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  let claimsResult: Awaited<ReturnType<typeof supabase.auth.getClaims>>;
  try {
    claimsResult = await withTimeout(
      supabase.auth.getClaims(token),
      AUTH_TIMEOUT_MS,
      request.signal,
      "Authentication timed out.",
    );
  } catch (error) {
    if (isTimeoutError(error)) {
      throw new AssistantHttpError(504, "Authentication timed out. Please try again.");
    }
    throw error;
  }

  const { data, error } = claimsResult;
  if (error || !data?.claims?.sub) {
    if (isTimeoutError(error)) {
      throw new AssistantHttpError(504, "Authentication timed out. Please try again.");
    }
    throw new AssistantHttpError(401, "Your session is invalid or expired. Sign in again.");
  }

  return { supabase, userId: data.claims.sub };
}

function asRecord(value: Json | null | undefined): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function clip(value: string | null | undefined, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

function moneyStr(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "0.00";
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) ? num.toFixed(2) : String(value);
}

function isActualExpenseRow(expense: { status: string; approval_status: string }): boolean {
  return (
    expense.status === "recorded" &&
    (expense.approval_status === "approved" || expense.approval_status === "not_required")
  );
}

function summarizeExtractedOtherDoc(value: Json | null): string | null {
  if (value === null || value === undefined) return null;
  try {
    const serialized = JSON.stringify(value);
    if (!serialized || serialized === "{}" || serialized === "[]") return null;
    return serialized.length > MAX_DOC_DATA_EXCERPT_CHARS
      ? `${serialized.slice(0, MAX_DOC_DATA_EXCERPT_CHARS)}…`
      : serialized;
  } catch {
    return null;
  }
}

function summarizeCad(inspection: Record<string, unknown>): DrawingCadSummary | null {
  const cad = asRecord(inspection["cad"] as Json | undefined);
  if (Object.keys(cad).length === 0) return null;
  const layers = Array.isArray(cad["layers"])
    ? cad["layers"].filter((l): l is string => typeof l === "string").slice(0, 20)
    : [];
  const entities = Array.isArray(cad["entities"]) ? cad["entities"] : [];
  const dimensions = Array.isArray(cad["dimensions"]) ? cad["dimensions"] : [];
  const dimensionSamples = dimensions.slice(0, 10).flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const dim = item as Record<string, unknown>;
    return [
      {
        layer: typeof dim["layer"] === "string" ? dim["layer"].slice(0, 48) : "",
        text: typeof dim["text"] === "string" ? dim["text"].slice(0, 80) : "",
        value: typeof dim["value"] === "number" && Number.isFinite(dim["value"]) ? dim["value"] : null,
      },
    ];
  });
  return {
    units: typeof cad["units"] === "string" ? cad["units"] : null,
    layers,
    entityCount: entities.length,
    dimensionCount: dimensions.length,
    truncated: cad["truncated"] === true,
    dimensionSamples,
  };
}

function summarizeDrawingTextExcerpt(inspection: Record<string, unknown>): string | null {
  const pages = Array.isArray(inspection["pages"]) ? inspection["pages"] : [];
  const parts: string[] = [];
  let length = 0;
  for (const page of pages.slice(0, 2)) {
    if (!page || typeof page !== "object" || Array.isArray(page)) continue;
    const p = page as Record<string, unknown>;
    const textItems = Array.isArray(p["textItems"]) ? p["textItems"] : [];
    const pageText = textItems
      .map((item) =>
        item && typeof item === "object" && typeof (item as Record<string, unknown>)["text"] === "string"
          ? String((item as Record<string, unknown>)["text"])
          : "",
      )
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    if (!pageText) continue;
    const prefix = `p.${typeof p["page"] === "number" ? p["page"] : "?"}: `;
    const remaining = MAX_DRAWING_TEXT_EXCERPT_CHARS - length;
    if (remaining <= prefix.length) break;
    const slice = pageText.slice(0, remaining - prefix.length);
    parts.push(`${prefix}${slice}${pageText.length > slice.length ? "…" : ""}`);
    length += prefix.length + slice.length + 3;
  }
  return parts.length > 0 ? parts.join(" | ") : null;
}

type RawDocRow = {
  id?: string;
  file_name: string;
  kind?: string;
  mime_type: string | null;
  size_bytes?: number | null;
  status: string;
  created_at?: string | null;
  extraction_model?: string | null;
  extracted_data: Json | null;
  extraction_issues: Json | null;
};

function summarizeDocument(
  doc: RawDocRow,
  docReviewEvents: ReviewEvent[],
  reviewsAvailable: boolean,
): { summary: AssistantDocumentSummary; approvedForCatalog: CatalogMeasurement[] } {
  const extracted = asRecord(doc.extracted_data);
  const inspection = asRecord(extracted["inspection"] as Json | undefined);
  const measurements = asRecord(extracted["measurements"] as Json | undefined);
  const ocr = asRecord(measurements["ocr"] as Json | undefined);
  const rawCandidates = Array.isArray(measurements["candidates"]) ? measurements["candidates"] : [];
  const rawWarnings = [
    ...(Array.isArray(doc.extraction_issues) ? doc.extraction_issues : []),
    ...(Array.isArray(inspection["warnings"]) ? inspection["warnings"] : []),
  ];
  const warnings = [...new Set(rawWarnings.filter((w): w is string => typeof w === "string").map((w) => w.slice(0, 220)))].slice(0, 3);

  const validExtraction =
    measurements["version"] === MEASUREMENT_VERSION &&
    typeof measurements["sourceChecksum"] === "string"
      ? (measurements as unknown as MeasurementExtraction)
      : null;

  let reviewTotalsSummary: { approved: number; pending: number; rejected: number } | null = null;
  const approvedList: ApprovedMeasurementSummary[] = [];
  const approvedForCatalog: CatalogMeasurement[] = [];
  const stateByCandidate = new Map<string, "pending" | "approved" | "rejected">();

  if (validExtraction && reviewsAvailable) {
    const reviewed = reviewCandidates(validExtraction, docReviewEvents);
    const totals = computeReviewTotals(reviewed);
    reviewTotalsSummary = { approved: totals.approved, pending: totals.pending, rejected: totals.rejected };
    for (const item of reviewed) {
      stateByCandidate.set(item.candidate.id, item.state);
      if (item.state === "approved") {
        const effective = effectiveMeasurement(item.candidate, item.latest);
        const mType = effectiveMeasurementType(item.candidate, item.latest);
        const corrected =
          item.latest?.corrected_value !== null && item.latest?.corrected_value !== undefined
            ? true
            : Boolean(item.latest?.note?.startsWith("dc-review:"));
        if (approvedList.length < MAX_CANDIDATES_PER_DOCUMENT) {
          approvedList.push({
            candidateId: item.candidate.id.slice(0, 48),
            page: item.candidate.page,
            value: effective.value,
            unit: effective.unit,
            measurementType: mType,
            corrected,
            text: item.candidate.text.slice(0, 160),
            reviewedAt: item.latest?.created_at ?? null,
            note: clip(item.latest?.note, 120),
          });
        }
      }
    }
    if (doc.id) {
      for (const m of getApprovedMeasurements(validExtraction, docReviewEvents)) {
        approvedForCatalog.push({ ...m, documentId: doc.id, fileName: doc.file_name });
      }
    }
  }

  const unverifiedSamples: DocumentMeasurementExcerpt[] = [];
  for (const item of rawCandidates.slice(0, MAX_CANDIDATES_PER_DOCUMENT)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const c = item as Record<string, unknown>;
    if (typeof c["value"] !== "number" || !Number.isFinite(c["value"])) continue;
    const candidateId = typeof c["id"] === "string" ? c["id"].slice(0, 48) : "candidate";
    const reviewState = stateByCandidate.get(candidateId);
    unverifiedSamples.push({
      id: candidateId,
      page: typeof c["page"] === "number" ? c["page"] : 1,
      value: c["value"],
      unit: typeof c["unit"] === "string" ? c["unit"].slice(0, 16) : null,
      suggestedType: typeof c["suggestedType"] === "string" ? c["suggestedType"].slice(0, 32) : "measurement",
      method: typeof c["method"] === "string" ? c["method"].slice(0, 40) : "extracted",
      verification: "required",
      ...(reviewState ? { reviewState } : {}),
      text: typeof c["text"] === "string" ? c["text"].slice(0, 160) : "",
    });
  }

  const checksum = typeof extracted["checksum"] === "string" ? extracted["checksum"].slice(0, 12) : null;
  const format = typeof inspection["format"] === "string"
    ? inspection["format"]
    : doc.file_name.toLowerCase().split(".").pop() ?? doc.mime_type ?? "unknown";

  return {
    summary: {
      ...(doc.id ? { id: doc.id } : {}),
      fileName: doc.file_name.slice(0, 120),
      format,
      status: doc.status,
      sizeBytes: typeof doc.size_bytes === "number" ? doc.size_bytes : null,
      createdAt: doc.created_at ?? null,
      extractionModel: doc.extraction_model ?? null,
      pageCount: typeof inspection["pageCount"] === "number" ? inspection["pageCount"] : null,
      checksumPrefix: checksum,
      warnings,
      extractedCandidateCount: rawCandidates.length,
      measurementStatus: typeof measurements["status"] === "string" ? measurements["status"] : null,
      ocrError: typeof ocr["error"] === "string" ? ocr["error"].slice(0, 200) : null,
      textExcerpt: format === "dxf" ? null : summarizeDrawingTextExcerpt(inspection),
      cadSummary: format === "dxf" ? summarizeCad(inspection) : null,
      reviewTotals: reviewTotalsSummary,
      approvedMeasurements: approvedList,
      unverifiedSamples,
    },
    approvedForCatalog,
  };
}

function summarizeOtherDoc(doc: RawDocRow): AssistantOtherDocumentSummary {
  const warnings = Array.isArray(doc.extraction_issues)
    ? doc.extraction_issues.filter((w): w is string => typeof w === "string").map((w) => w.slice(0, 220)).slice(0, 3)
    : [];
  return {
    id: doc.id ?? "",
    fileName: doc.file_name.slice(0, 120),
    kind: doc.kind ?? "other",
    mimeType: doc.mime_type,
    sizeBytes: typeof doc.size_bytes === "number" ? doc.size_bytes : null,
    status: doc.status,
    createdAt: doc.created_at ?? null,
    extractionModel: doc.extraction_model ?? null,
    warnings,
    extractedSummary: summarizeExtractedOtherDoc(doc.extracted_data),
  };
}

function unavailableModuleMessage(label: string): string {
  return `${label} storage is not provisioned in the connected database.`;
}

function moduleReason(
  label: string,
  error: { code?: string; message?: string; details?: string } | null,
  checker: (e: { code: string; message?: string; details?: string } | null) => boolean,
): string | null {
  if (!error) return null;
  if (error.code && checker({ code: error.code, ...(error.message ? { message: error.message } : {}), ...(error.details ? { details: error.details } : {}) })) {
    return unavailableModuleMessage(label);
  }
  return `${label} data could not be read due to a permission or network error.`;
}

function emptyResult<T = never>() {
  return Promise.resolve({ data: [] as T[], error: null as { code?: string; message?: string; details?: string } | null });
}

export async function loadProjectAssistantContext(
  supabase: SupabaseClient<Database>,
  projectId: string,
  options?: {
    messages?: AssistantMessage[];
    domains?: AssistantDomainSelection;
    signal?: AbortSignal | undefined;
  },
): Promise<ProjectAssistantContext> {
  const signal = options?.signal;
  const selection = options?.domains ?? selectAssistantDomains(options?.messages);
  const want = new Set(selection.domains);
  const wantFinancials = want.has("financials");
  const wantDrawings = want.has("drawings");
  const wantDocs = want.has("documents");
  const wantTakeoff = want.has("takeoff");
  const wantBoq = want.has("boq");
  const wantProcurement = want.has("procurement");
  const wantSchedule = want.has("schedule");
  const wantLabor = want.has("labor");
  const wantDocExtraction = selection.includeDocumentExtraction;
  const wantReviews = wantDrawings || wantTakeoff;
  const wantCategories = wantFinancials;
  const wantSuppliers = wantFinancials || wantProcurement;

  let projectRes: {
    data: {
      id: string;
      org_id: string;
      code: string;
      name: string;
      client_id: string | null;
      location: string | null;
      status: string;
      start_date: string | null;
      expected_completion_date: string | null;
      currency: string;
      original_budget: number | null;
      contract_value: number | null;
      notes: string | null;
    } | null;
    error: { code?: string; message?: string; details?: string } | null;
  };
  try {
    projectRes = await withTimeout(
      supabase
        .from("projects")
        .select(
          "id, org_id, code, name, client_id, location, status, start_date, expected_completion_date, currency, original_budget, contract_value, notes",
        )
        .eq("id", projectId)
        .maybeSingle(),
      CORE_DB_TIMEOUT_MS,
      signal,
      "Loading project data timed out.",
    );
  } catch (error) {
    if (isTimeoutError(error)) {
      throw new AssistantHttpError(504, "Loading project data timed out. Please try again.");
    }
    throw error;
  }

  const { data: project, error: projectError } = projectRes;
  if (projectError) {
    console.error("Assistant project lookup failed", projectError.code, projectError.message);
    throw new AssistantHttpError(502, "Could not load project context.");
  }
  if (!project) {
    throw new AssistantHttpError(404, "Project not found or not accessible.");
  }

  const legacy = legacyClient(supabase);
  const allDocsLimit = MAX_CONTEXT_DOCUMENTS + MAX_CONTEXT_OTHER_DOCUMENTS + 1;
  const docsSelect = wantDocExtraction
    ? "id, file_name, kind, mime_type, size_bytes, status, created_at, extraction_model, extracted_data, extraction_issues"
    : "id, file_name, kind, mime_type, size_bytes, status, created_at, extraction_model, extraction_issues";

  const runWave1 = () =>
    Promise.all([
      wantFinancials
        ? withTimeout(
            supabase
              .from("expenses")
              .select("id, project_id, category_id, supplier_id, purchase_order_id, invoice_number, description, currency, total_amount, transaction_date, status, approval_status, needs_review, review_reasons")
              .eq("project_id", project.id)
              .order("transaction_date", { ascending: false }),
            CORE_DB_TIMEOUT_MS,
            signal,
            "Loading project expenses timed out.",
          )
        : emptyResult<Database["public"]["Tables"]["expenses"]["Row"]>(),
      wantFinancials || wantProcurement
        ? withTimeout(
            supabase
              .from("purchase_orders")
              .select("id, project_id, supplier_id, po_number, order_date, expected_delivery_date, currency, total_amount, status, notes")
              .eq("project_id", project.id)
              .order("order_date", { ascending: false }),
            CORE_DB_TIMEOUT_MS,
            signal,
            "Loading purchase orders timed out.",
          )
        : emptyResult<Database["public"]["Tables"]["purchase_orders"]["Row"]>(),
      wantFinancials
        ? withTimeout(
            supabase
              .from("budget_revisions")
              .select("project_id, amount_delta, reason, status, decided_at, created_at")
              .eq("project_id", project.id)
              .order("created_at", { ascending: false }),
            CORE_DB_TIMEOUT_MS,
            signal,
            "Loading budget revisions timed out.",
          )
        : emptyResult<Database["public"]["Tables"]["budget_revisions"]["Row"]>(),
      wantFinancials
        ? withTimeout(
            supabase
              .from("receivables")
              .select("id, project_id, reference, issue_date, due_date, currency, total_amount, status, source_boq_id, notes")
              .eq("project_id", project.id)
              .order("issue_date", { ascending: false }),
            CORE_DB_TIMEOUT_MS,
            signal,
            "Loading project invoices timed out.",
          )
        : emptyResult<Database["public"]["Tables"]["receivables"]["Row"]>(),
      wantFinancials
        ? withTimeout(
            supabase
              .from("payments")
              .select("expense_id, receivable_id, project_id, payment_date, currency, amount, direction, method, reference")
              .eq("project_id", project.id)
              .order("payment_date", { ascending: false }),
            CORE_DB_TIMEOUT_MS,
            signal,
            "Loading project payments timed out.",
          )
        : emptyResult<Database["public"]["Tables"]["payments"]["Row"]>(),
      wantFinancials
        ? withTimeout(
            supabase.from("exchange_rates").select("*").eq("org_id", project.org_id),
            CORE_DB_TIMEOUT_MS,
            signal,
            "Loading exchange rates timed out.",
          )
        : emptyResult<Database["public"]["Tables"]["exchange_rates"]["Row"]>(),
      withTimeout(
        supabase
          .from("documents")
          .select(docsSelect)
          .eq("org_id", project.org_id)
          .eq("project_id", project.id)
          .order("created_at", { ascending: false })
          .limit(allDocsLimit),
        CORE_DB_TIMEOUT_MS,
        signal,
        "Loading project documents timed out.",
      ),
      wantSchedule
        ? withOptionalTimeout(
            supabase
              .from("milestones")
              .select("title, due_date, completed_at, verified, notes")
              .eq("org_id", project.org_id)
              .eq("project_id", project.id)
              .order("due_date", { ascending: true })
              .limit(MAX_CONTEXT_LIST_ITEMS),
            OPTIONAL_DB_TIMEOUT_MS,
            signal,
          )
        : emptyResult<{ title: string; due_date: string | null; completed_at: string | null; verified: boolean; notes: string | null }>(),
      wantFinancials
        ? withOptionalTimeout(
            supabase
              .from("project_budget_lines")
              .select("category_id, planned_amount, notes")
              .eq("org_id", project.org_id)
              .eq("project_id", project.id)
              .limit(MAX_CONTEXT_LIST_ITEMS),
            OPTIONAL_DB_TIMEOUT_MS,
            signal,
          )
        : emptyResult<{ category_id: string; planned_amount: number; notes: string | null }>(),
      wantCategories
        ? withOptionalTimeout(
            supabase.from("expense_categories").select("id, name").eq("org_id", project.org_id),
            OPTIONAL_DB_TIMEOUT_MS,
            signal,
          )
        : emptyResult<{ id: string; name: string }>(),
      wantSuppliers
        ? withOptionalTimeout(
            supabase
              .from("suppliers")
              .select("id, name, contact_name, supplies")
              .eq("org_id", project.org_id)
              .limit(MAX_CONTEXT_LIST_ITEMS),
            OPTIONAL_DB_TIMEOUT_MS,
            signal,
          )
        : emptyResult<{ id: string; name: string; contact_name: string | null; supplies: string[] | null }>(),
      wantLabor
        ? withOptionalTimeout(
            supabase.from("workers").select("id, name, trade").eq("org_id", project.org_id),
            OPTIONAL_DB_TIMEOUT_MS,
            signal,
          )
        : emptyResult<{ id: string; name: string; trade: string | null }>(),
      wantLabor
        ? withOptionalTimeout(
            supabase
              .from("labor_entries")
              .select("work_date, worker_id, quantity, unit, rate, currency, amount, status, notes")
              .eq("org_id", project.org_id)
              .eq("project_id", project.id)
              .order("work_date", { ascending: false })
              .limit(MAX_CONTEXT_LIST_ITEMS + 1),
            OPTIONAL_DB_TIMEOUT_MS,
            signal,
          )
        : emptyResult<{
            work_date: string;
            worker_id: string;
            quantity: number;
            unit: string;
            rate: number;
            currency: string;
            amount: number;
            status: string;
            notes: string | null;
          }>(),
      project.client_id && (selection.broad || wantFinancials || wantDocs)
        ? withOptionalTimeout(
            supabase
              .from("clients")
              .select("name, email, phone, address")
              .eq("org_id", project.org_id)
              .eq("id", project.client_id)
              .maybeSingle(),
            OPTIONAL_DB_TIMEOUT_MS,
            signal,
          )
        : Promise.resolve<{
            data: { name: string; email: string | null; phone: string | null; address: string | null } | null;
            error: { code?: string; message?: string; details?: string } | null;
          }>({ data: null, error: null }),
      wantTakeoff
        ? withOptionalTimeout(
            legacy
              .from("takeoff_items")
              .select("id, name, category, unit, basis, method, factor, manual_quantity, notes")
              .eq("org_id", project.org_id)
              .eq("project_id", project.id)
              .order("created_at", { ascending: true })
              .limit(MAX_CONTEXT_TAKEOFF_ITEMS + 1),
            OPTIONAL_DB_TIMEOUT_MS,
            signal,
          )
        : emptyResult<{
            id: string;
            name: string;
            category: string | null;
            unit: string;
            basis: string;
            method: string | null;
            factor: number | null;
            manual_quantity: number | null;
            notes: string | null;
          }>(),
      wantBoq
        ? withOptionalTimeout(
            legacy
              .from("boqs")
              .select("id, title, reference, revision, status, issued_at")
              .eq("org_id", project.org_id)
              .eq("project_id", project.id)
              .order("created_at", { ascending: false })
              .limit(MAX_CONTEXT_BOQS + 1),
            OPTIONAL_DB_TIMEOUT_MS,
            signal,
          )
        : emptyResult<{
            id: string;
            title: string;
            reference: string | null;
            revision: number;
            status: string;
            issued_at: string | null;
          }>(),
      wantProcurement
        ? withOptionalTimeout(
            legacy
              .from("procurement_items")
              .select("id, material_name, description, required_quantity, unit, boq_reference, phase, required_date, priority, status, notes")
              .eq("org_id", project.org_id)
              .eq("project_id", project.id)
              .order("sort_order", { ascending: true })
              .limit(MAX_CONTEXT_PROCUREMENT_ITEMS + 1),
            OPTIONAL_DB_TIMEOUT_MS,
            signal,
          )
        : emptyResult<{
            id: string;
            material_name: string;
            description: string | null;
            required_quantity: number;
            unit: string;
            boq_reference: string | null;
            phase: string | null;
            required_date: string | null;
            priority: string;
            status: string;
            notes: string | null;
          }>(),
      wantProcurement
        ? withOptionalTimeout(
            legacy
              .from("purchase_estimates")
              .select("id, document_number, revision, status, document_date, planned_delivery_date, supplier_name, currency, grand_total")
              .eq("org_id", project.org_id)
              .eq("project_id", project.id)
              .order("document_date", { ascending: false })
              .limit(MAX_CONTEXT_ESTIMATES),
            OPTIONAL_DB_TIMEOUT_MS,
            signal,
          )
        : emptyResult<{
            id: string;
            document_number: string;
            revision: number;
            status: string;
            document_date: string;
            planned_delivery_date: string | null;
            supplier_name: string | null;
            currency: string;
            grand_total: number;
          }>(),
      wantProcurement
        ? withOptionalTimeout(
            legacy
              .from("procurement_price_catalog")
              .select("material, unit, estimated_price, currency, price_date, source_ref")
              .eq("org_id", project.org_id)
              .order("price_date", { ascending: false })
              .limit(MAX_CONTEXT_LIST_ITEMS),
            OPTIONAL_DB_TIMEOUT_MS,
            signal,
          )
        : emptyResult<{
            material: string;
            unit: string;
            estimated_price: number;
            currency: string;
            price_date: string;
            source_ref: string | null;
          }>(),
    ]);
  let wave1Results: Awaited<ReturnType<typeof runWave1>>;
  try {
    wave1Results = await runWave1();
  } catch (error) {
    if (isTimeoutError(error)) {
      throw new AssistantHttpError(504, "Loading project data timed out. Please try again.");
    }
    throw error;
  }

  const [
    expensesRes,
    poRes,
    brRes,
    receivablesRes,
    paymentsRes,
    fxRes,
    docsRes,
    milestonesRes,
    budgetLinesRes,
    categoriesRes,
    suppliersRes,
    workersRes,
    laborRes,
    clientRes,
    takeoffRes,
    boqsRes,
    procurementRes,
    estimatesRes,
    priceCatalogRes,
  ] = wave1Results;

  const firstError = [expensesRes, poRes, brRes, receivablesRes, paymentsRes, fxRes, docsRes].find(
    (result) => result.error,
  )?.error;
  if (firstError) {
    console.error("Assistant context query failed", firstError.code, firstError.message);
    throw new AssistantHttpError(502, "Could not load complete project context.");
  }

  const expenses = expensesRes.data ?? [];
  const purchaseOrders = poRes.data ?? [];
  const budgetRevisions = brRes.data ?? [];
  const receivables = receivablesRes.data ?? [];
  const payments = paymentsRes.data ?? [];
  const exchangeRates = fxRes.data ?? [];
  const allDocs = (docsRes.data ?? []) as unknown as RawDocRow[];

  const drawingRowsAll = allDocs.filter((d) => !d.kind || d.kind === "drawing");
  const otherDocRowsAll = allDocs.filter((d) => d.kind && d.kind !== "drawing");
  const shownDrawingRows = drawingRowsAll.slice(0, MAX_CONTEXT_DOCUMENTS);
  const shownOtherDocRows = otherDocRowsAll.slice(0, MAX_CONTEXT_OTHER_DOCUMENTS);
  const drawingIds = shownDrawingRows.map((d) => d.id).filter((id): id is string => Boolean(id));

  const recentExpenseIds = expenses.slice(0, MAX_CONTEXT_LIST_ITEMS).map((e) => e.id);
  const receivableIds = receivables.slice(0, MAX_CONTEXT_LIST_ITEMS).map((r) => r.id);
  const takeoffRowsAll = takeoffRes.error ? [] : (takeoffRes.data ?? []);
  const takeoffRows = takeoffRowsAll.slice(0, MAX_CONTEXT_TAKEOFF_ITEMS);
  const boqRowsAll = boqsRes.error ? [] : (boqsRes.data ?? []);
  const boqRows = boqRowsAll.slice(0, MAX_CONTEXT_BOQS);
  const procRowsAll = procurementRes.error ? [] : (procurementRes.data ?? []);
  const procRows = procRowsAll.slice(0, MAX_CONTEXT_PROCUREMENT_ITEMS);
  const estimateRows = estimatesRes.error ? [] : (estimatesRes.data ?? []);

  // Second parallel wave: child lines + project-scoped review events (no duplicate probes).
  const [
    reviewsRes,
    expenseLinesRes,
    invoiceLinesRes,
    takeoffSourcesRes,
    boqItemsRes,
    deliveriesRes,
    estimateLinesRes,
  ] = await Promise.all([
    wantReviews && drawingIds.length > 0
      ? withOptionalTimeout(
          legacy
            .from("measurement_review_events")
            .select("document_id, candidate_id, source_checksum, action, corrected_value, corrected_unit, actor_id, created_at, note")
            .eq("org_id", project.org_id)
            .in("document_id", drawingIds)
            .order("created_at", { ascending: true })
            .limit(200),
          OPTIONAL_DB_TIMEOUT_MS,
          signal,
        )
      : emptyResult<ReviewEvent>(),
    recentExpenseIds.length > 0
      ? withOptionalTimeout(
          supabase
            .from("expense_lines")
            .select("expense_id, item_name, quantity, unit, unit_price, line_total, delivery_included")
            .eq("org_id", project.org_id)
            .in("expense_id", recentExpenseIds)
            .limit(MAX_CONTEXT_LINE_ITEMS + 1),
          OPTIONAL_DB_TIMEOUT_MS,
          signal,
        )
      : emptyResult<{
          expense_id: string;
          item_name: string;
          quantity: number;
          unit: string;
          unit_price: number;
          line_total: number;
          delivery_included: boolean | null;
        }>(),
    receivableIds.length > 0
      ? withOptionalTimeout(
          supabase
            .from("receivable_lines")
            .select("receivable_id, description, unit, quantity, material_unit_rate, labor_unit_rate, line_total")
            .eq("org_id", project.org_id)
            .in("receivable_id", receivableIds)
            .order("sort_order", { ascending: true })
            .limit(MAX_CONTEXT_LINE_ITEMS + 1),
          OPTIONAL_DB_TIMEOUT_MS,
          signal,
        )
      : emptyResult<{
          receivable_id: string;
          description: string;
          unit: string | null;
          quantity: number;
          material_unit_rate: number;
          labor_unit_rate: number;
          line_total: number;
        }>(),
    !takeoffRes.error && takeoffRows.length > 0
      ? withOptionalTimeout(
          legacy
            .from("takeoff_item_sources")
            .select("item_id, document_id, candidate_id, source_checksum, occurrence")
            .eq("org_id", project.org_id)
            .in("item_id", takeoffRows.map((row) => row.id))
            .limit(120),
          OPTIONAL_DB_TIMEOUT_MS,
          signal,
        )
      : Promise.resolve({ data: [], error: null }),
    !boqsRes.error && boqRows.length > 0
      ? withOptionalTimeout(
          legacy
            .from("boq_items")
            .select("boq_id, item_number, section, category, description, unit, quantity, calculated_quantity, basis, material_unit_rate, labor_unit_rate, notes")
            .eq("org_id", project.org_id)
            .in("boq_id", boqRows.map((row) => row.id))
            .order("sort_order", { ascending: true })
            .limit(MAX_CONTEXT_BOQ_ITEMS + 1),
          OPTIONAL_DB_TIMEOUT_MS,
          signal,
        )
      : Promise.resolve({ data: [], error: null }),
    !procurementRes.error && procRows.length > 0
      ? withOptionalTimeout(
          legacy
            .from("procurement_deliveries")
            .select("procurement_item_id, delivery_quantity, status")
            .eq("org_id", project.org_id)
            .in("procurement_item_id", procRows.map((row) => row.id))
            .limit(100),
          OPTIONAL_DB_TIMEOUT_MS,
          signal,
        )
      : Promise.resolve({ data: [], error: null }),
    !estimatesRes.error && estimateRows.length > 0
      ? withOptionalTimeout(
          legacy
            .from("purchase_estimate_lines")
            .select("estimate_id, material_name, quantity, unit, estimated_unit_price, line_total")
            .eq("org_id", project.org_id)
            .in("estimate_id", estimateRows.map((row) => row.id))
            .order("sort_order", { ascending: true })
            .limit(MAX_CONTEXT_LINE_ITEMS),
          OPTIONAL_DB_TIMEOUT_MS,
          signal,
        )
      : Promise.resolve({ data: [], error: null }),
  ]);

  // Fallback for BOQ items when material_unit_rate / labor_unit_rate columns are not yet provisioned.
  let boqCostRatesAvailable = !boqsRes.error;
  let boqItemRows: Array<{
    boq_id: string;
    item_number: string;
    section: string;
    category: string | null;
    description: string | null;
    unit: string | null;
    quantity: number | null;
    calculated_quantity: number | null;
    basis: string;
    material_unit_rate: number | null;
    labor_unit_rate: number | null;
    notes: string | null;
  }> = [];
  let boqItemsTruncated = false;

  if (!boqsRes.error && boqRows.length > 0) {
    if (boqItemsRes.error && missingBoqCostColumns(boqItemsRes.error)) {
      boqCostRatesAvailable = false;
      const fallback = await withOptionalTimeout(
        legacy
          .from("boq_items")
          .select("boq_id, item_number, section, category, description, unit, quantity, calculated_quantity, basis, notes")
          .eq("org_id", project.org_id)
          .in("boq_id", boqRows.map((row) => row.id))
          .order("sort_order", { ascending: true })
          .limit(MAX_CONTEXT_BOQ_ITEMS + 1),
        OPTIONAL_DB_TIMEOUT_MS,
        signal,
      );
      if (!fallback.error) {
        const list = fallback.data ?? [];
        boqItemsTruncated = list.length > MAX_CONTEXT_BOQ_ITEMS;
        boqItemRows = list.slice(0, MAX_CONTEXT_BOQ_ITEMS).map((item) => ({
          ...item,
          material_unit_rate: null,
          labor_unit_rate: null,
        }));
      }
    } else if (!boqItemsRes.error) {
      const list = boqItemsRes.data ?? [];
      boqItemsTruncated = list.length > MAX_CONTEXT_BOQ_ITEMS;
      boqItemRows = list.slice(0, MAX_CONTEXT_BOQ_ITEMS);
    } else {
      boqCostRatesAvailable = false;
    }
  }

  const categoryNameById = new Map((categoriesRes.data ?? []).map((c) => [c.id, c.name]));
  const supplierNameById = new Map((suppliersRes.data ?? []).map((s) => [s.id, s.name]));
  const workerById = new Map((workersRes.data ?? []).map((w) => [w.id, w]));
  const expenseRefById = new Map(
    expenses.map((e) => [e.id, e.invoice_number || e.description.slice(0, 40)]),
  );
  const invoiceRefById = new Map(receivables.map((r) => [r.id, r.reference]));
  const docNameById = new Map(allDocs.filter((d) => d.id).map((d) => [d.id!, d.file_name]));

  const reviewsAvailable = !reviewsRes.error;
  const allReviewEvents = reviewsAvailable ? ((reviewsRes.data ?? []) as ReviewEvent[]) : [];
  const catalogMeasurements: CatalogMeasurement[] = [];
  const shownDocs = shownDrawingRows.map((doc) => {
    const eventsForDoc = doc.id ? allReviewEvents.filter((e) => e.document_id === doc.id) : [];
    const { summary, approvedForCatalog } = summarizeDocument(doc, eventsForDoc, reviewsAvailable);
    catalogMeasurements.push(...approvedForCatalog);
    return summary;
  });
  const shownOtherDocs = shownOtherDocRows.map(summarizeOtherDoc);

  const takeoffSources = !takeoffSourcesRes.error ? (takeoffSourcesRes.data ?? []) : [];
  const sourcesByItemId = new Map<string, typeof takeoffSources>();
  for (const src of takeoffSources) {
    const existing = sourcesByItemId.get(src.item_id) ?? [];
    existing.push(src);
    sourcesByItemId.set(src.item_id, existing);
  }

  const boqById = new Map(boqRows.map((b) => [b.id, b]));
  const boqItemCounts = new Map<string, number>();
  const boqCostTotals = new Map<string, number>();
  const boqHasAnyRate = new Map<string, boolean>();
  for (const item of boqItemRows) {
    boqItemCounts.set(item.boq_id, (boqItemCounts.get(item.boq_id) ?? 0) + 1);
    const qty = item.quantity ?? item.calculated_quantity;
    if (
      qty !== null &&
      qty !== undefined &&
      (item.material_unit_rate !== null || item.labor_unit_rate !== null)
    ) {
      const lineTotal = qty * ((item.material_unit_rate ?? 0) + (item.labor_unit_rate ?? 0));
      boqCostTotals.set(item.boq_id, (boqCostTotals.get(item.boq_id) ?? 0) + lineTotal);
      boqHasAnyRate.set(item.boq_id, true);
    }
  }

  const deliveryRows = !deliveriesRes.error ? (deliveriesRes.data ?? []) : [];
  const deliveredByItem = new Map<string, number>();
  const plannedByItem = new Map<string, number>();
  for (const d of deliveryRows) {
    if (d.status === "delivered") {
      deliveredByItem.set(d.procurement_item_id, (deliveredByItem.get(d.procurement_item_id) ?? 0) + d.delivery_quantity);
    } else if (d.status === "planned") {
      plannedByItem.set(d.procurement_item_id, (plannedByItem.get(d.procurement_item_id) ?? 0) + d.delivery_quantity);
    }
  }

  const estimateLines = !estimateLinesRes.error ? (estimateLinesRes.data ?? []) : [];
  const estimateLinesById = new Map<string, typeof estimateLines>();
  for (const line of estimateLines) {
    const existing = estimateLinesById.get(line.estimate_id) ?? [];
    existing.push(line);
    estimateLinesById.set(line.estimate_id, existing);
  }

  const invoiceLinesAvailable = !invoiceLinesRes.error;
  const fullReport = wantFinancials
    ? financialReport({
        projects: [project],
        expenses,
        receivables,
        payments,
        purchase_orders: purchaseOrders,
        budget_revisions: budgetRevisions,
        exchange_rates: exchangeRates,
      })
    : null;
  const projectReport = fullReport?.projects[0] ?? null;

  const availability: ModuleAvailability = {
    takeoff: wantTakeoff ? !takeoffRes.error : false,
    boq: wantBoq ? !boqsRes.error : false,
    measurementReviews: wantReviews ? reviewsAvailable : false,
    procurementWorkflows: wantProcurement ? !procurementRes.error : false,
    invoiceDraftLines: wantFinancials ? invoiceLinesAvailable : false,
  };

  const notLoadedReason = (label: string) =>
    `${label} was not loaded for this narrow question; ask a broader project question to include it.`;

  const reasons: Record<keyof ModuleAvailability, string | null> = {
    takeoff: wantTakeoff
      ? moduleReason("Takeoff", takeoffRes.error, missingWorkflowStorage)
      : notLoadedReason("Takeoff"),
    boq: wantBoq
      ? moduleReason("BOQ", boqsRes.error, missingWorkflowStorage)
      : notLoadedReason("BOQ"),
    measurementReviews: wantReviews
      ? moduleReason("Measurement review", reviewsRes.error, missingWorkflowStorage)
      : notLoadedReason("Measurement review"),
    procurementWorkflows: wantProcurement
      ? moduleReason("Procurement workflow", procurementRes.error, missingWorkflowStorage)
      : notLoadedReason("Procurement workflow"),
    invoiceDraftLines: wantFinancials
      ? moduleReason("Invoice draft lines", invoiceLinesRes.error, missingInvoiceDraftSchema)
      : notLoadedReason("Invoice draft lines"),
  };

  const laborRowsAll = laborRes.error ? [] : (laborRes.data ?? []);
  const expenseLinesAll = expenseLinesRes.error ? [] : (expenseLinesRes.data ?? []);
  const invoiceLinesAll = invoiceLinesRes.error ? [] : (invoiceLinesRes.data ?? []);

  const context: ProjectAssistantContext = {
    loadedDomains: selection.domains,
    project: {
      id: project.id,
      code: project.code,
      name: project.name,
      location: project.location,
      status: project.status,
      currency: project.currency,
      originalBudget: project.original_budget === null ? null : String(project.original_budget),
      contractValue: project.contract_value === null ? null : String(project.contract_value),
      startDate: project.start_date ?? null,
      expectedCompletionDate: project.expected_completion_date ?? null,
      notes: clip(project.notes, 500),
      client: clientRes.data
        ? {
            name: clientRes.data.name,
            email: clientRes.data.email ?? null,
            phone: clientRes.data.phone ?? null,
            address: clip(clientRes.data.address, 200),
          }
        : null,
      milestones: (milestonesRes.data ?? []).map((m) => ({
        title: m.title.slice(0, 120),
        dueDate: m.due_date ?? null,
        completedAt: m.completed_at ?? null,
        verified: m.verified,
        notes: clip(m.notes, 200),
      })),
      budgetLines: (budgetLinesRes.data ?? []).map((b) => ({
        categoryName: categoryNameById.get(b.category_id) ?? null,
        plannedAmount: moneyStr(b.planned_amount),
        notes: clip(b.notes, 160),
      })),
    },
    financials: {
      source: "financialReport (approved/recorded records only)",
      approvedBudget: projectReport?.approvedBudget ?? null,
      actualCost: projectReport?.actualCost ?? null,
      openCommitments: projectReport?.commitments ?? null,
      remainingBudget: projectReport?.remainingBudget ?? null,
      availableAfterCommitments: projectReport?.availableAfterCommitments ?? null,
      budgetConsumptionPct: projectReport?.budgetConsumption ?? null,
      projectedMargin: projectReport?.projectedMargin ?? null,
      invoicedRevenueByCurrency: fullReport?.invoicedRevenue ?? {},
      receivablesByCurrency: fullReport?.receivables ?? {},
      payablesByCurrency: fullReport?.payables ?? {},
      cashInByCurrency: fullReport?.cashIn ?? {},
      cashOutByCurrency: fullReport?.cashOut ?? {},
      netCashByCurrency: fullReport?.netCash ?? {},
      expensesNeedingReviewCount: fullReport?.reviewCount ?? 0,
      issues: projectReport?.issues ?? [],
      recordCounts: {
        expenses: expenses.length,
        purchaseOrders: purchaseOrders.length,
        budgetRevisions: budgetRevisions.length,
        issuedInvoices: receivables.filter((r) => r.status === "issued").length,
        draftInvoices: receivables.filter((r) => r.status === "draft").length,
        payments: payments.length,
        laborEntries: laborRowsAll.length,
      },
      details: {
        truncated: {
          expenses: expenses.length > MAX_CONTEXT_LIST_ITEMS,
          purchaseOrders: purchaseOrders.length > MAX_CONTEXT_LIST_ITEMS,
          invoices: receivables.length > MAX_CONTEXT_LIST_ITEMS,
          budgetRevisions: budgetRevisions.length > 15,
          payments: payments.length > MAX_CONTEXT_LIST_ITEMS,
          laborEntries: laborRowsAll.length > MAX_CONTEXT_LIST_ITEMS,
          expenseLines: expenseLinesAll.length > MAX_CONTEXT_LINE_ITEMS,
          invoiceLines: invoiceLinesAll.length > MAX_CONTEXT_LINE_ITEMS,
        },
        expenses: expenses.slice(0, MAX_CONTEXT_LIST_ITEMS).map((e) => ({
          date: e.transaction_date,
          invoiceNumber: e.invoice_number ?? null,
          description: e.description.slice(0, 140),
          supplierName: e.supplier_id ? (supplierNameById.get(e.supplier_id) ?? null) : null,
          categoryName: e.category_id ? (categoryNameById.get(e.category_id) ?? null) : null,
          currency: e.currency,
          totalAmount: moneyStr(e.total_amount),
          status: e.status,
          approvalStatus: e.approval_status,
          needsReview: e.needs_review,
          reviewReasons: Array.isArray(e.review_reasons) ? e.review_reasons.slice(0, 5) : [],
          purchaseOrderId: e.purchase_order_id ?? null,
          isActualCost: isActualExpenseRow(e),
        })),
        expenseLines: expenseLinesAll.slice(0, MAX_CONTEXT_LINE_ITEMS).map((l) => ({
          expenseRef: expenseRefById.get(l.expense_id) ?? null,
          itemName: l.item_name.slice(0, 120),
          quantity: l.quantity,
          unit: l.unit,
          unitPrice: moneyStr(l.unit_price),
          lineTotal: moneyStr(l.line_total),
          deliveryIncluded: l.delivery_included ?? null,
        })),
        purchaseOrders: purchaseOrders.slice(0, MAX_CONTEXT_LIST_ITEMS).map((po) => ({
          poNumber: po.po_number,
          supplierName: supplierNameById.get(po.supplier_id) ?? null,
          orderDate: po.order_date,
          expectedDeliveryDate: po.expected_delivery_date ?? null,
          currency: po.currency,
          totalAmount: moneyStr(po.total_amount),
          status: po.status,
          notes: clip(po.notes, 160),
        })),
        invoices: receivables.slice(0, MAX_CONTEXT_LIST_ITEMS).map((r) => ({
          reference: r.reference,
          issueDate: r.issue_date,
          dueDate: r.due_date ?? null,
          currency: r.currency,
          totalAmount: moneyStr(r.total_amount),
          status: r.status,
          sourceBoqId: r.source_boq_id ?? null,
          notes: clip(r.notes, 160),
        })),
        invoiceLines: invoiceLinesAll.slice(0, MAX_CONTEXT_LINE_ITEMS).map((l) => ({
          invoiceReference: invoiceRefById.get(l.receivable_id) ?? null,
          description: l.description.slice(0, 140),
          unit: l.unit ?? null,
          quantity: l.quantity,
          materialUnitRate: moneyStr(l.material_unit_rate),
          laborUnitRate: moneyStr(l.labor_unit_rate),
          lineTotal: moneyStr(l.line_total),
        })),
        budgetRevisions: budgetRevisions.slice(0, 15).map((br) => ({
          amountDelta: moneyStr(br.amount_delta),
          reason: br.reason.slice(0, 180),
          status: br.status,
          decidedAt: br.decided_at ?? null,
          createdAt: br.created_at,
        })),
        payments: payments.slice(0, MAX_CONTEXT_LIST_ITEMS).map((p) => ({
          paymentDate: p.payment_date,
          direction: p.direction,
          currency: p.currency,
          amount: moneyStr(p.amount),
          method: p.method ?? null,
          reference: p.reference ?? null,
        })),
        laborEntries: laborRowsAll.slice(0, MAX_CONTEXT_LIST_ITEMS).map((l) => {
          const worker = workerById.get(l.worker_id);
          return {
            workDate: l.work_date,
            workerName: worker?.name ?? null,
            trade: worker?.trade ?? null,
            quantity: l.quantity,
            unit: l.unit,
            rate: moneyStr(l.rate),
            currency: l.currency,
            amount: moneyStr(l.amount),
            status: l.status,
            notes: clip(l.notes, 140),
          };
        }),
      },
    },
    drawings: {
      totalShown: shownDocs.length,
      truncated: drawingRowsAll.length > MAX_CONTEXT_DOCUMENTS,
      items: shownDocs,
    },
    otherDocuments: {
      totalShown: shownOtherDocs.length,
      truncated: otherDocRowsAll.length > MAX_CONTEXT_OTHER_DOCUMENTS,
      items: shownOtherDocs,
    },
    takeoff: {
      available: availability.takeoff,
      unavailableReason: reasons.takeoff,
      totalItems: takeoffRows.length,
      truncated: takeoffRowsAll.length > MAX_CONTEXT_TAKEOFF_ITEMS,
      items: takeoffRows.map((row) => {
        const srcs = sourcesByItemId.get(row.id) ?? [];
        const calc = itemQuantity(
          {
            id: row.id,
            name: row.name,
            category: row.category,
            unit: row.unit as TakeoffUnit,
            basis: row.basis as TakeoffBasis,
            method: row.method as TakeoffMethod | null,
            factor: row.factor,
            manualQuantity: row.manual_quantity,
            notes: row.notes,
            sources: srcs.map((s) => ({
              documentId: s.document_id,
              candidateId: s.candidate_id,
              occurrence: s.occurrence,
            })),
          },
          catalogMeasurements,
        );
        return {
          name: row.name.slice(0, 120),
          category: row.category ?? null,
          unit: row.unit,
          basis: row.basis,
          method: row.method ?? null,
          factor: row.factor ?? null,
          quantity: calc.ok ? calc.value : row.manual_quantity ?? null,
          quantityStatus: !calc.ok
            ? "calculation_unavailable"
            : row.basis === "manual"
              ? "manual_unverified_source"
              : "approved_derived",
          calculationError: calc.ok ? null : calc.error,
          sourceCount: srcs.length,
          sources: srcs.slice(0, 6).map((s) => ({
            fileName: docNameById.get(s.document_id) ?? s.document_id.slice(0, 8),
            candidateId: s.candidate_id,
            occurrence: s.occurrence,
          })),
          notes: clip(row.notes, 160),
        };
      }),
    },
    boq: {
      available: availability.boq,
      costRatesAvailable: boqCostRatesAvailable,
      unavailableReason: reasons.boq,
      totalDocuments: boqRows.length,
      truncatedDocuments: boqRowsAll.length > MAX_CONTEXT_BOQS,
      truncatedItems: boqItemsTruncated,
      documents: boqRows.map((b) => ({
        id: b.id,
        title: b.title.slice(0, 120),
        reference: b.reference ?? null,
        revision: b.revision,
        status: b.status,
        issuedAt: b.issued_at ?? null,
        itemCount: boqItemCounts.get(b.id) ?? 0,
        estimatedTotalCost: boqHasAnyRate.get(b.id) ? moneyStr(boqCostTotals.get(b.id) ?? 0) : null,
      })),
      items: boqItemRows.map((item) => {
        const boq = boqById.get(item.boq_id);
        const qty = item.quantity ?? item.calculated_quantity;
        const hasRate = item.material_unit_rate !== null || item.labor_unit_rate !== null;
        return {
          boqTitle: boq?.title ?? item.boq_id.slice(0, 8),
          boqStatus: boq?.status ?? "unknown",
          itemNumber: item.item_number,
          section: item.section,
          category: item.category ?? null,
          description: clip(item.description, 160),
          unit: item.unit ?? null,
          quantity: item.quantity ?? null,
          calculatedQuantity: item.calculated_quantity ?? null,
          basis: item.basis,
          materialUnitRate: item.material_unit_rate !== null ? moneyStr(item.material_unit_rate) : null,
          laborUnitRate: item.labor_unit_rate !== null ? moneyStr(item.labor_unit_rate) : null,
          estimatedLineTotal:
            qty !== null && qty !== undefined && hasRate
              ? moneyStr(qty * ((item.material_unit_rate ?? 0) + (item.labor_unit_rate ?? 0)))
              : null,
          notes: clip(item.notes, 160),
        };
      }),
    },
    procurement: {
      workflowsAvailable: availability.procurementWorkflows,
      unavailableReason: reasons.procurementWorkflows,
      suppliers: (suppliersRes.data ?? []).map((s) => ({
        name: s.name.slice(0, 120),
        supplies: Array.isArray(s.supplies) ? s.supplies.slice(0, 12) : [],
        contactName: s.contact_name ?? null,
      })),
      items: procRows.map((p) => ({
        materialName: p.material_name.slice(0, 140),
        description: clip(p.description, 160),
        requiredQuantity: p.required_quantity,
        unit: p.unit,
        boqReference: p.boq_reference ?? null,
        phase: p.phase ?? null,
        requiredDate: p.required_date ?? null,
        priority: p.priority,
        status: p.status,
        deliveredQuantity: deliveredByItem.get(p.id) ?? 0,
        plannedDeliveryQuantity: plannedByItem.get(p.id) ?? 0,
        notes: clip(p.notes, 160),
      })),
      purchaseEstimates: estimateRows.map((e) => ({
        documentNumber: e.document_number,
        revision: e.revision,
        status: e.status,
        documentDate: e.document_date,
        plannedDeliveryDate: e.planned_delivery_date ?? null,
        supplierName: e.supplier_name ?? null,
        currency: e.currency,
        grandTotal: moneyStr(e.grand_total),
        kind: "indicative_estimate_not_quotation",
        lines: (estimateLinesById.get(e.id) ?? []).slice(0, 15).map((l) => ({
          materialName: l.material_name.slice(0, 120),
          quantity: l.quantity,
          unit: l.unit,
          estimatedUnitPrice: moneyStr(l.estimated_unit_price),
          lineTotal: moneyStr(l.line_total),
        })),
      })),
      priceCatalog: (priceCatalogRes.error ? [] : (priceCatalogRes.data ?? [])).map((c) => ({
        material: c.material.slice(0, 120),
        unit: c.unit,
        estimatedPrice: moneyStr(c.estimated_price),
        currency: c.currency,
        priceDate: c.price_date,
        sourceRef: c.source_ref ?? null,
        kind: "indicative_estimate_not_quotation",
      })),
    },
    moduleAvailability: availability,
    unavailableReason: reasons,
    dataRules: {
      readOnly: true,
      approvedQuantitiesNote:
        "Approved measurements are in drawings.items[].approvedMeasurements (only when moduleAvailability.measurementReviews=true). Takeoff items with quantityStatus='approved_derived' are computed from approved measurements; manual items are unverified user-entered values.",
      extractedMeasurementsNote:
        "All drawing candidates inside drawings.items[].unverifiedSamples remain extracted evidence (verification='required') unless matched as approved in approvedMeasurements. DXF cadSummary and PDF textExcerpt are extracted evidence only.",
      estimatesAndDraftsNote:
        "BOQ unit rates/totals, project budget lines, purchaseEstimates, and priceCatalog are estimates/plans — NOT actual incurred costs or supplier quotations. Draft invoices, draft BOQs, pending revisions, and expenses with isActualCost=false must never be added to approved totals.",
      citationRule:
        "Cite exact document name, page, BOQ title/revision/itemNumber, takeoff name, PO number, invoice reference, expense invoice/date, or unavailable module for every key claim.",
    },
  };
  return {
    ...context,
    advisorChecks: buildAssistantAdvisorChecks(context),
  };
}

const GEMINI_STREAM_URL = `https://generativelanguage.googleapis.com/v1beta/models/${ASSISTANT_MODEL}:streamGenerateContent?alt=sse`;
const MAX_PROVIDER_ERROR_BYTES = 16_384;

class GeminiResponseError extends Error {
  status: number;
  headers: Headers;
  body: string;

  constructor(status: number, headers: Headers, body: string) {
    super(`Gemini API error (${status})`);
    this.name = "ApiError";
    this.status = status;
    this.headers = headers;
    this.body = body;
  }
}

function getGeminiApiKey(): string {
  const apiKey = process.env["GEMINI_API_KEY"]?.trim();
  if (!apiKey) {
    console.error("Project assistant provider failed", {
      stage: "config",
      name: "MissingApiKey",
      code: "missing_credentials",
      httpStatus: 503,
      requestId: undefined,
    });
    throw new AssistantHttpError(503, AI_UNAVAILABLE_MESSAGE);
  }
  return apiKey;
}

function logProviderFailure(stage: "request" | "stream", error: unknown) {
  const { httpStatus, code, requestId } = extractProviderErrorInfo(error);
  console.error("Project assistant provider failed", {
    stage,
    name: error instanceof Error ? error.name : typeof error,
    code,
    httpStatus,
    requestId,
  });
}

function asSseObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

type SseStreamStats = {
  emittedAnyText: boolean;
  sawThoughtPart: boolean;
  finishReason: string | undefined;
};

function extractSseText(payload: unknown): string {
  const obj = asSseObject(payload);
  if (!obj || !Array.isArray(obj["candidates"])) return "";
  const candidate = asSseObject(obj["candidates"][0]);
  const content = candidate ? asSseObject(candidate["content"]) : null;
  if (!content || !Array.isArray(content["parts"])) return "";

  let text = "";
  for (const rawPart of content["parts"]) {
    const part = asSseObject(rawPart);
    if (part && part["thought"] !== true && typeof part["text"] === "string") {
      text += part["text"];
    }
  }
  return text;
}

function processSseLine(
  rawLine: string,
  controller: ReadableStreamDefaultController<Uint8Array>,
  encoder: TextEncoder,
  stats: SseStreamStats,
): void {
  const line = rawLine.trim();
  if (!line || line[0] === ":" || !line.startsWith("data:")) return;

  const data = line.slice("data:".length).trim();
  if (!data || data === "[DONE]") return;

  const parsed: unknown = JSON.parse(data);
  const obj = asSseObject(parsed);
  const errObj = obj ? asSseObject(obj["error"]) : null;
  if (errObj) {
    const rawCode = errObj["code"];
    const status =
      typeof rawCode === "number" && Number.isInteger(rawCode) && rawCode >= 100 && rawCode <= 599
        ? rawCode
        : 502;
    throw new GeminiResponseError(status, new Headers(), data.slice(0, MAX_PROVIDER_ERROR_BYTES));
  }

  if (obj && Array.isArray(obj["candidates"])) {
    const candidate = asSseObject(obj["candidates"][0]);
    if (candidate && typeof candidate["finishReason"] === "string") {
      stats.finishReason = candidate["finishReason"];
    }
    const content = candidate ? asSseObject(candidate["content"]) : null;
    if (content && Array.isArray(content["parts"])) {
      for (const rawPart of content["parts"]) {
        const part = asSseObject(rawPart);
        if (part && part["thought"] === true) {
          stats.sawThoughtPart = true;
          break;
        }
      }
    }
  }

  const chunkText = extractSseText(parsed);
  if (chunkText) {
    stats.emittedAnyText = true;
    controller.enqueue(encoder.encode(chunkText));
  }
}

export async function createAssistantStreamResponse(params: {
  context: ProjectAssistantContext;
  messages: AssistantMessage[];
  signal: AbortSignal;
  timings?: { authMs?: number; dbMs?: number };
}): Promise<Response> {
  const apiKey = getGeminiApiKey();
  const systemInstruction = buildAssistantSystemPrompt(params.context);
  const contents = buildGeminiContents(params.messages);
  if (contents.length === 0) {
    throw new AssistantHttpError(400, "Enter a message.");
  }

  const geminiStart = performance.now();
  let upstream: Response;
  try {
    // TTFB timeout applies only to establishing the upstream response;
    // fetchWithTimeout clears the timer in finally once headers arrive so
    // valid ongoing streams are never interrupted.
    upstream = await fetchWithTimeout(
      GEMINI_STREAM_URL,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: systemInstruction }],
          },
          contents,
          generationConfig: {
            maxOutputTokens: MAX_OUTPUT_TOKENS,
            thinkingConfig: { thinkingLevel: "LOW" },
          },
        }),
      },
      GEMINI_TTFT_TIMEOUT_MS,
      params.signal,
    );
  } catch (error) {
    logProviderFailure("request", error);
    throw error;
  }
  const geminiHeadersMs = Math.round(performance.now() - geminiStart);

  if (!upstream.ok) {
    let errorBody = "";
    try {
      errorBody = (await upstream.text()).slice(0, MAX_PROVIDER_ERROR_BYTES);
    } catch {
      errorBody = "";
    }
    const providerError = new GeminiResponseError(upstream.status, upstream.headers, errorBody);
    logProviderFailure("request", providerError);
    throw providerError;
  }

  if (!upstream.body) {
    throw new AssistantHttpError(
      502,
      "The AI service could not answer right now. Please try again.",
    );
  }

  const upstreamBody = upstream.body;
  const encoder = new TextEncoder();
  let removeAbortListener: (() => void) | undefined;

  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = upstreamBody.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      const stats: SseStreamStats = {
        emittedAnyText: false,
        sawThoughtPart: false,
        finishReason: undefined,
      };

      const onParentAbort = () => {
        void upstreamBody.cancel().catch(() => {});
      };
      if (params.signal.aborted) {
        onParentAbort();
      } else {
        params.signal.addEventListener("abort", onParentAbort, { once: true });
        removeAbortListener = () => params.signal.removeEventListener("abort", onParentAbort);
      }

      try {
        while (true) {
          if (params.signal.aborted) break;
          const step = await reader.read();
          if (step.done) break;
          buffer += decoder.decode(step.value, { stream: true });
          let newlineIndex = buffer.indexOf("\n");
          while (newlineIndex !== -1) {
            const line = buffer.slice(0, newlineIndex);
            buffer = buffer.slice(newlineIndex + 1);
            processSseLine(line, controller, encoder, stats);
            newlineIndex = buffer.indexOf("\n");
          }
        }
        buffer += decoder.decode();
        if (buffer.trim() && !params.signal.aborted) {
          processSseLine(buffer, controller, encoder, stats);
        }
        if (!stats.emittedAnyText && !params.signal.aborted) {
          console.error("Project assistant provider failed", {
            stage: "stream",
            name: stats.sawThoughtPart ? "ThoughtOnlyModelResponse" : "EmptyModelResponse",
            code: stats.finishReason,
            httpStatus: 200,
            requestId: undefined,
          });
        }
        controller.close();
      } catch (error) {
        if (!params.signal.aborted) {
          logProviderFailure("stream", error);
          controller.enqueue(encoder.encode("\n\n[Stream interrupted. Please try again.]"));
        }
        controller.close();
      } finally {
        removeAbortListener?.();
        removeAbortListener = undefined;
        try {
          reader.releaseLock();
        } catch {
          // Ignore lock release errors after cancellation.
        }
      }
    },
    async cancel() {
      removeAbortListener?.();
      removeAbortListener = undefined;
      try {
        await upstreamBody.cancel();
      } catch {
        // Ignore upstream cancel errors.
      }
    },
  });

  const timingParts: string[] = [];
  if (params.timings?.authMs !== undefined) timingParts.push(`auth;dur=${Math.round(params.timings.authMs)}`);
  if (params.timings?.dbMs !== undefined) timingParts.push(`db;dur=${Math.round(params.timings.dbMs)}`);
  timingParts.push(`gemini_ttft;dur=${geminiHeadersMs}`);

  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Accel-Buffering": "no",
      "Server-Timing": timingParts.join(", "),
    },
  });
}
