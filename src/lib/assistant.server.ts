import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import type { Database, Json } from "@/integrations/supabase/types";
import { financialReport } from "./finance/report";
import { missingWorkflowStorage } from "./drawing-workflow";
import { missingInvoiceDraftSchema } from "./boq-schema";
import { legacyClient } from "./legacy-schema";
import {
  AI_UNAVAILABLE_MESSAGE,
  ASSISTANT_MODEL,
  AssistantHttpError,
  buildAssistantSystemPrompt,
  buildGeminiContents,
  extractBearerToken,
  extractProviderErrorInfo,
  MAX_CANDIDATES_PER_DOCUMENT,
  MAX_CONTEXT_DOCUMENTS,
  MAX_OUTPUT_TOKENS,
  type AssistantDocumentSummary,
  type AssistantMessage,
  type DocumentMeasurementExcerpt,
  type ModuleAvailability,
  type ProjectAssistantContext,
} from "./assistant";

function isNewSupabaseApiKey(value: string): boolean {
  return value.startsWith("sb_publishable_") || value.startsWith("sb_secret_");
}

function createSupabaseFetch(supabaseKey: string): typeof fetch {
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
    return fetch(input, { ...init, headers });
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
      fetch: createSupabaseFetch(supabaseKey),
      headers: { Authorization: `Bearer ${token}` },
    },
    auth: {
      storage: undefined,
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  const { data, error } = await supabase.auth.getClaims(token);
  if (error || !data?.claims?.sub) {
    throw new AssistantHttpError(401, "Your session is invalid or expired. Sign in again.");
  }

  return { supabase, userId: data.claims.sub };
}

function asRecord(value: Json | null | undefined): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function summarizeDocument(doc: {
  file_name: string;
  mime_type: string | null;
  status: string;
  extracted_data: Json | null;
  extraction_issues: Json | null;
}): AssistantDocumentSummary {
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

  const unverifiedSamples: DocumentMeasurementExcerpt[] = [];
  for (const item of rawCandidates.slice(0, MAX_CANDIDATES_PER_DOCUMENT)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const c = item as Record<string, unknown>;
    if (typeof c["value"] !== "number" || !Number.isFinite(c["value"])) continue;
    unverifiedSamples.push({
      id: typeof c["id"] === "string" ? c["id"].slice(0, 48) : "candidate",
      page: typeof c["page"] === "number" ? c["page"] : 1,
      value: c["value"],
      unit: typeof c["unit"] === "string" ? c["unit"].slice(0, 16) : null,
      suggestedType: typeof c["suggestedType"] === "string" ? c["suggestedType"].slice(0, 32) : "measurement",
      method: typeof c["method"] === "string" ? c["method"].slice(0, 40) : "extracted",
      verification: "required",
      text: typeof c["text"] === "string" ? c["text"].slice(0, 160) : "",
    });
  }

  const checksum = typeof extracted["checksum"] === "string" ? extracted["checksum"].slice(0, 12) : null;
  const format = typeof inspection["format"] === "string"
    ? inspection["format"]
    : doc.file_name.toLowerCase().split(".").pop() ?? doc.mime_type ?? "unknown";

  return {
    fileName: doc.file_name.slice(0, 120),
    format,
    status: doc.status,
    pageCount: typeof inspection["pageCount"] === "number" ? inspection["pageCount"] : null,
    checksumPrefix: checksum,
    warnings,
    extractedCandidateCount: rawCandidates.length,
    measurementStatus: typeof measurements["status"] === "string" ? measurements["status"] : null,
    ocrError: typeof ocr["error"] === "string" ? ocr["error"].slice(0, 200) : null,
    unverifiedSamples,
  };
}

async function checkLegacyModuleAvailability(
  supabase: SupabaseClient<Database>,
  orgId: string,
  projectId: string,
): Promise<{ availability: ModuleAvailability; reasons: Record<keyof ModuleAvailability, string | null> }> {
  const legacy = legacyClient(supabase);
  const [takeoff, boq, reviews, procurement, invoiceLines] = await Promise.all([
    legacy.from("takeoff_items").select("id").eq("project_id", projectId).limit(1),
    legacy.from("boqs").select("id").eq("project_id", projectId).limit(1),
    legacy.from("measurement_review_events").select("id").eq("org_id", orgId).limit(1),
    legacy.from("procurement_items").select("id").eq("project_id", projectId).limit(1),
    supabase.from("receivable_lines").select("id").limit(1),
  ]);

  const unavailableMessage = (label: string) =>
    `${label} storage is not provisioned in the connected database.`;

  const availability: ModuleAvailability = {
    takeoff: !takeoff.error,
    boq: !boq.error,
    measurementReviews: !reviews.error,
    procurementWorkflows: !procurement.error,
    invoiceDraftLines: !invoiceLines.error,
  };

  const reasons: Record<keyof ModuleAvailability, string | null> = {
    takeoff: takeoff.error
      ? missingWorkflowStorage(takeoff.error)
        ? unavailableMessage("Takeoff")
        : "Takeoff data could not be read due to a permission or network error."
      : null,
    boq: boq.error
      ? missingWorkflowStorage(boq.error)
        ? unavailableMessage("BOQ")
        : "BOQ data could not be read due to a permission or network error."
      : null,
    measurementReviews: reviews.error
      ? missingWorkflowStorage(reviews.error)
        ? unavailableMessage("Measurement review")
        : "Measurement review data could not be read due to a permission or network error."
      : null,
    procurementWorkflows: procurement.error
      ? missingWorkflowStorage(procurement.error)
        ? unavailableMessage("Procurement workflow")
        : "Procurement workflow data could not be read due to a permission or network error."
      : null,
    invoiceDraftLines: invoiceLines.error
      ? missingInvoiceDraftSchema(invoiceLines.error)
        ? unavailableMessage("Invoice draft lines")
        : "Invoice draft line data could not be read due to a permission or network error."
      : null,
  };

  return { availability, reasons };
}

export async function loadProjectAssistantContext(
  supabase: SupabaseClient<Database>,
  projectId: string,
): Promise<ProjectAssistantContext> {
  const { data: project, error: projectError } = await supabase
    .from("projects")
    .select("id, org_id, code, name, location, status, currency, original_budget, contract_value")
    .eq("id", projectId)
    .maybeSingle();

  if (projectError) {
    console.error("Assistant project lookup failed", projectError.code, projectError.message);
    throw new AssistantHttpError(502, "Could not load project context.");
  }
  if (!project) {
    throw new AssistantHttpError(404, "Project not found or not accessible.");
  }

  const [expensesRes, poRes, brRes, receivablesRes, paymentsRes, fxRes, docsRes, modules] =
    await Promise.all([
      supabase
        .from("expenses")
        .select("id, project_id, category_id, supplier_id, purchase_order_id, currency, total_amount, transaction_date, status, approval_status, needs_review")
        .eq("project_id", project.id),
      supabase
        .from("purchase_orders")
        .select("id, project_id, currency, total_amount, status, order_date")
        .eq("project_id", project.id),
      supabase
        .from("budget_revisions")
        .select("project_id, amount_delta, status")
        .eq("project_id", project.id),
      supabase
        .from("receivables")
        .select("id, project_id, currency, total_amount, status")
        .eq("project_id", project.id),
      supabase
        .from("payments")
        .select("expense_id, receivable_id, project_id, currency, amount, direction")
        .eq("project_id", project.id),
      supabase
        .from("exchange_rates")
        .select("*")
        .eq("org_id", project.org_id),
      supabase
        .from("documents")
        .select("file_name, mime_type, status, extracted_data, extraction_issues")
        .eq("org_id", project.org_id)
        .eq("project_id", project.id)
        .eq("kind", "drawing")
        .order("created_at", { ascending: false })
        .limit(MAX_CONTEXT_DOCUMENTS + 1),
      checkLegacyModuleAvailability(supabase, project.org_id, project.id),
    ]);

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
  const rawDocs = docsRes.data ?? [];

  const fullReport = financialReport({
    projects: [project],
    expenses,
    receivables,
    payments,
    purchase_orders: purchaseOrders,
    budget_revisions: budgetRevisions,
    exchange_rates: exchangeRates,
  });
  const projectReport = fullReport.projects[0];

  const truncatedDocs = rawDocs.length > MAX_CONTEXT_DOCUMENTS;
  const shownDocs = rawDocs.slice(0, MAX_CONTEXT_DOCUMENTS).map(summarizeDocument);

  return {
    project: {
      id: project.id,
      code: project.code,
      name: project.name,
      location: project.location,
      status: project.status,
      currency: project.currency,
      originalBudget: project.original_budget === null ? null : String(project.original_budget),
      contractValue: project.contract_value === null ? null : String(project.contract_value),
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
      invoicedRevenueByCurrency: fullReport.invoicedRevenue,
      receivablesByCurrency: fullReport.receivables,
      payablesByCurrency: fullReport.payables,
      cashInByCurrency: fullReport.cashIn,
      cashOutByCurrency: fullReport.cashOut,
      netCashByCurrency: fullReport.netCash,
      expensesNeedingReviewCount: fullReport.reviewCount,
      issues: projectReport?.issues ?? [],
      recordCounts: {
        expenses: expenses.length,
        purchaseOrders: purchaseOrders.length,
        budgetRevisions: budgetRevisions.length,
        issuedInvoices: receivables.filter((r) => r.status === "issued").length,
        draftInvoices: receivables.filter((r) => r.status === "draft").length,
        payments: payments.length,
      },
    },
    drawings: {
      totalShown: shownDocs.length,
      truncated: truncatedDocs,
      items: shownDocs,
    },
    moduleAvailability: modules.availability,
    unavailableReason: modules.reasons,
    dataRules: {
      readOnly: true,
      approvedQuantitiesNote:
        "Approved quantities require measurement reviews, takeoff, and BOQ modules. Check moduleAvailability before reporting approved quantities.",
      extractedMeasurementsNote:
        "All drawing candidates inside drawings.items[].unverifiedSamples are extracted/unverified evidence (verification='required'), not approved quantities.",
    },
  };
}

let cachedGeminiClient: { apiKey: string; client: GoogleGenAI } | undefined;

function getGeminiClient(): GoogleGenAI {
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
  if (!cachedGeminiClient || cachedGeminiClient.apiKey !== apiKey) {
    cachedGeminiClient = {
      apiKey,
      client: new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { "User-Agent": "aistudio-build" } },
      }),
    };
  }
  return cachedGeminiClient.client;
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

function extractChunkText(chunk: {
  text?: string | undefined;
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string | undefined; thought?: boolean | undefined }> | undefined } | undefined;
  }> | undefined;
}): string {
  const parts = chunk.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    return parts
      .filter((part) => part.thought !== true && typeof part.text === "string")
      .map((part) => part.text ?? "")
      .join("");
  }
  return typeof chunk.text === "string" ? chunk.text : "";
}

export async function createAssistantStreamResponse(params: {
  context: ProjectAssistantContext;
  messages: AssistantMessage[];
  signal: AbortSignal;
}): Promise<Response> {
  const ai = getGeminiClient();
  const systemInstruction = buildAssistantSystemPrompt(params.context);
  const contents = buildGeminiContents(params.messages);
  if (contents.length === 0) {
    throw new AssistantHttpError(400, "Enter a message.");
  }

  let responseStream: Awaited<ReturnType<typeof ai.models.generateContentStream>>;
  try {
    responseStream = await ai.models.generateContentStream({
      model: ASSISTANT_MODEL,
      contents,
      config: {
        systemInstruction,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        abortSignal: params.signal,
      },
    });
  } catch (error) {
    logProviderFailure("request", error);
    throw error;
  }

  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const chunk of responseStream) {
          if (params.signal.aborted) break;
          const text = extractChunkText(chunk);
          if (text) {
            controller.enqueue(encoder.encode(text));
          }
        }
        controller.close();
      } catch (error) {
        if (!params.signal.aborted) {
          logProviderFailure("stream", error);
          controller.enqueue(encoder.encode("\n\n[Stream interrupted. Please try again.]"));
        }
        controller.close();
      }
    },
  });

  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
