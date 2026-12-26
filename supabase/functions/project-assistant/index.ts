import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

const ASSISTANT_MODEL = "gemini-helium" as const;
const GEMINI_API_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/models";
const MAX_HISTORY_MESSAGES = 8;
const MAX_REQUEST_MESSAGES = 10;
const MAX_MESSAGE_CHARS = 2_000;
const MAX_REQUEST_BODY_BYTES = 32_768;
const MAX_OUTPUT_TOKENS = 900;
const MAX_CONTEXT_DOCUMENTS = 12;
const MAX_CANDIDATES_PER_DOCUMENT = 10;
const MAX_PROVIDER_ERROR_BODY_BYTES = 16_384;

const AI_UNAVAILABLE_MESSAGE =
  "AI assistant service is not available right now. Check workspace AI configuration.";

const DEFAULT_ALLOWED_ORIGINS = [
  "https://ais-dev-jmg6ovvl2piwkr47e5dfsf-807899333045.europe-west2.run.app",
  "https://ais-pre-jmg6ovvl2piwkr47e5dfsf-807899333045.europe-west2.run.app",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
] as const;

const CORS_ALLOWED_HEADERS = "authorization, x-client-info, apikey, content-type";
const CORS_ALLOWED_METHODS = "POST, OPTIONS";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

type AssistantMessage = {
  role: "user" | "assistant";
  content: string;
};

type AssistantRequest = {
  projectId: string;
  messages: AssistantMessage[];
};

type ModuleAvailability = {
  takeoff: boolean;
  boq: boolean;
  measurementReviews: boolean;
  procurementWorkflows: boolean;
  invoiceDraftLines: boolean;
};

type DocumentMeasurementExcerpt = {
  id: string;
  page: number;
  value: number;
  unit: string | null;
  suggestedType: string;
  method: string;
  verification: "required";
  text: string;
};

type AssistantDocumentSummary = {
  fileName: string;
  format: string;
  status: string;
  pageCount: number | null;
  checksumPrefix: string | null;
  warnings: string[];
  extractedCandidateCount: number;
  measurementStatus: string | null;
  ocrError: string | null;
  unverifiedSamples: DocumentMeasurementExcerpt[];
};

type ProjectAssistantContext = {
  project: {
    id: string;
    code: string;
    name: string;
    location: string | null;
    status: string;
    currency: string;
    originalBudget: string | null;
    contractValue: string | null;
  };
  financials: {
    source: "financialReport (approved/recorded records only)";
    approvedBudget: string | null;
    actualCost: string | null;
    openCommitments: string | null;
    remainingBudget: string | null;
    availableAfterCommitments: string | null;
    budgetConsumptionPct: number | null;
    projectedMargin: string | null;
    invoicedRevenueByCurrency: Record<string, string>;
    receivablesByCurrency: Record<string, string>;
    payablesByCurrency: Record<string, string>;
    cashInByCurrency: Record<string, string>;
    cashOutByCurrency: Record<string, string>;
    netCashByCurrency: Record<string, string>;
    expensesNeedingReviewCount: number;
    issues: string[];
    recordCounts: {
      expenses: number;
      purchaseOrders: number;
      budgetRevisions: number;
      issuedInvoices: number;
      draftInvoices: number;
      payments: number;
    };
  };
  drawings: {
    totalShown: number;
    truncated: boolean;
    items: AssistantDocumentSummary[];
  };
  moduleAvailability: ModuleAvailability;
  unavailableReason: Record<keyof ModuleAvailability, string | null>;
  dataRules: {
    readOnly: true;
    approvedQuantitiesNote: string;
    extractedMeasurementsNote: string;
  };
};

type GeminiContentTurn = {
  role: "user" | "model";
  parts: Array<{ text: string }>;
};

type CurrencyCode = string;

interface Money {
  cents: bigint;
  currency: CurrencyCode;
}

interface ExchangeRateRow {
  from_currency: string;
  to_currency: string;
  rate: number | string;
  rate_date: string;
}

interface ConversionResult {
  converted: Money | null;
  rateUsed: { rate: string; rateDate: string; inverse: boolean } | null;
  reason?: string;
}

type Amount = number | string;

interface Cost {
  id: string;
  project_id: string | null;
  category_id: string | null;
  supplier_id: string | null;
  purchase_order_id: string | null;
  currency: string;
  total_amount: Amount;
  transaction_date: string;
  status: string;
  approval_status: string;
  needs_review: boolean;
}

interface Invoice {
  id: string;
  project_id: string | null;
  currency: string;
  total_amount: Amount;
  status: string;
}

interface Cash {
  expense_id: string | null;
  receivable_id: string | null;
  project_id: string | null;
  currency: string;
  amount: Amount;
  direction: string;
}

interface ProjectRow {
  id: string;
  org_id: string;
  code: string;
  name: string;
  location: string | null;
  status: string;
  currency: string;
  original_budget: Amount | null;
  contract_value: Amount | null;
}

interface Commitment {
  id: string;
  project_id: string | null;
  currency: string;
  total_amount: Amount;
  status: string;
  order_date: string;
}

interface Revision {
  project_id: string;
  amount_delta: Amount;
  status: string;
}

interface DocumentRow {
  file_name: string;
  mime_type: string | null;
  status: string;
  extracted_data: Json | null;
  extraction_issues: Json | null;
}

type SchemaError = { code?: string; message?: string; details?: string } | null;

// ===== Decimal-safe money & FX calculations (ported from src/lib/finance/) =====

const SCALE = 100n;

function toCents(value: number | string | null | undefined): bigint {
  if (value === null || value === undefined || value === "") return 0n;
  const str = typeof value === "number" ? value.toFixed(6) : String(value).trim();
  if (!/^-?\d+(\.\d+)?$/.test(str)) throw new Error(`Invalid monetary value: ${value}`);
  const negative = str.startsWith("-");
  const [intPart, fracRaw = ""] = str.replace("-", "").split(".");
  const frac = (fracRaw + "000").slice(0, 3);
  let cents = BigInt(intPart ?? "0") * SCALE + BigInt(frac.slice(0, 2));
  if (Number(frac[2]) >= 5) cents += 1n;
  return negative ? -cents : cents;
}

function centsToString(cents: bigint): string {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const s = `${abs / SCALE}.${(abs % SCALE).toString().padStart(2, "0")}`;
  return neg ? `-${s}` : s;
}

function multiplyCents(cents: bigint, rate: number | string): bigint {
  const str = typeof rate === "number" ? rate.toFixed(10) : String(rate);
  if (!/^\d+(\.\d+)?$/.test(str)) throw new Error(`Invalid rate: ${rate}`);
  const [i, f = ""] = str.split(".");
  const frac = (f + "0000000000").slice(0, 10);
  const scaled = BigInt(i + frac);
  const product = cents * scaled;
  const divisor = 10_000_000_000n;
  const q = product / divisor;
  const r = product % divisor;
  const absR = r < 0n ? -r : r;
  if (absR * 2n >= divisor) return product < 0n ? q - 1n : q + 1n;
  return q;
}

function percent(part: bigint, whole: bigint): number | null {
  if (whole === 0n) return null;
  return Number((part * 1000n) / whole) / 10;
}

function convert(
  m: Money,
  toCurrency: string,
  onDate: string,
  rates: ExchangeRateRow[],
): ConversionResult {
  const target = toCurrency.toUpperCase();
  if (m.currency === target) return { converted: m, rateUsed: null };
  const eligible = rates
    .filter((r) => r.rate_date <= onDate)
    .filter(
      (r) =>
        (r.from_currency === m.currency && r.to_currency === target) ||
        (r.from_currency === target && r.to_currency === m.currency),
    )
    .sort((a, b) => (a.rate_date < b.rate_date ? 1 : a.rate_date > b.rate_date ? -1 : 0));
  const newest = eligible[0];
  const best =
    eligible.find((r) => r.rate_date === newest?.rate_date && r.from_currency === m.currency) ??
    newest;
  if (!best) {
    return {
      converted: null,
      rateUsed: null,
      reason: `No ${m.currency}→${target} exchange rate recorded on or before ${onDate}`,
    };
  }
  if (best.from_currency === m.currency) {
    return {
      converted: { cents: multiplyCents(m.cents, best.rate), currency: target },
      rateUsed: { rate: String(best.rate), rateDate: best.rate_date, inverse: false },
    };
  }
  const inv = (1 / Number(best.rate)).toFixed(10);
  return {
    converted: { cents: multiplyCents(m.cents, inv), currency: target },
    rateUsed: { rate: inv, rateDate: best.rate_date, inverse: true },
  };
}

function isActual(e: Cost): boolean {
  return (
    e.status === "recorded" &&
    (e.approval_status === "approved" || e.approval_status === "not_required")
  );
}

function grouped<T>(rows: T[], currency: (row: T) => string, amount: (row: T) => bigint) {
  const totals: Record<string, bigint> = {};
  for (const row of rows) {
    const code = currency(row);
    totals[code] = (totals[code] ?? 0n) + amount(row);
  }
  return Object.fromEntries(Object.entries(totals).map(([c, n]) => [c, centsToString(n)]));
}

function financialReport(data: {
  projects: ProjectRow[];
  expenses: Cost[];
  receivables: Invoice[];
  payments: Cash[];
  purchase_orders: Commitment[];
  budget_revisions: Revision[];
  exchange_rates: ExchangeRateRow[];
}) {
  const actual = data.expenses.filter(isActual);
  const issued = data.receivables.filter((r) => r.status === "issued");
  const paid = (id: string, kind: "expense_id" | "receivable_id") =>
    data.payments
      .filter((p) => p[kind] === id)
      .reduce((sum, p) => sum + toCents(p.amount), 0n);

  const projectReports = data.projects.map((project) => {
    const issues: string[] = [];
    let costs = 0n;
    for (const expense of actual.filter((e) => e.project_id === project.id)) {
      const result = convert(
        { cents: toCents(expense.total_amount), currency: expense.currency },
        project.currency,
        expense.transaction_date,
        data.exchange_rates,
      );
      if (result.converted) costs += result.converted.cents;
      else issues.push(result.reason ?? "Exchange rate missing");
    }

    let commitments = 0n;
    for (const po of data.purchase_orders.filter(
      (p) => p.project_id === project.id && ["issued", "partially_invoiced"].includes(p.status),
    )) {
      const invoiced = actual
        .filter((e) => e.purchase_order_id === po.id && e.currency === po.currency)
        .reduce((sum, e) => sum + toCents(e.total_amount), 0n);
      if (actual.some((e) => e.purchase_order_id === po.id && e.currency !== po.currency)) {
        issues.push("Purchase order and invoice currencies differ; commitment cannot be reconciled");
        continue;
      }
      const remaining = toCents(po.total_amount) - invoiced;
      const converted = convert(
        { cents: remaining > 0n ? remaining : 0n, currency: po.currency },
        project.currency,
        po.order_date,
        data.exchange_rates,
      );
      if (converted.converted) commitments += converted.converted.cents;
      else issues.push(converted.reason ?? "Exchange rate missing");
    }

    const approvedBudget =
      project.original_budget === null
        ? null
        : toCents(project.original_budget) +
          data.budget_revisions
            .filter((r) => r.project_id === project.id && r.status === "approved")
            .reduce((sum, r) => sum + toCents(r.amount_delta), 0n);
    const complete = issues.length === 0;

    return {
      id: project.id,
      name: project.name,
      currency: project.currency,
      originalBudget:
        project.original_budget === null ? null : centsToString(toCents(project.original_budget)),
      approvedBudget: approvedBudget === null ? null : centsToString(approvedBudget),
      actualCost: complete ? centsToString(costs) : null,
      commitments: complete ? centsToString(commitments) : null,
      remainingBudget:
        complete && approvedBudget !== null ? centsToString(approvedBudget - costs) : null,
      availableAfterCommitments:
        complete && approvedBudget !== null
          ? centsToString(approvedBudget - costs - commitments)
          : null,
      budgetConsumption:
        complete && approvedBudget !== null ? percent(costs, approvedBudget) : null,
      projectedMargin:
        complete && project.contract_value !== null
          ? centsToString(toCents(project.contract_value) - costs - commitments)
          : null,
      issues,
    };
  });

  return {
    actualCosts: grouped(actual, (e) => e.currency, (e) => toCents(e.total_amount)),
    payables: grouped(
      data.expenses.filter((e) => e.status === "recorded"),
      (e) => e.currency,
      (e) => toCents(e.total_amount) - paid(e.id, "expense_id"),
    ),
    receivables: grouped(
      issued,
      (e) => e.currency,
      (e) => toCents(e.total_amount) - paid(e.id, "receivable_id"),
    ),
    invoicedRevenue: grouped(issued, (e) => e.currency, (e) => toCents(e.total_amount)),
    cashIn: grouped(
      data.payments.filter((p) => p.direction === "incoming"),
      (p) => p.currency,
      (p) => toCents(p.amount),
    ),
    cashOut: grouped(
      data.payments.filter((p) => p.direction === "outgoing"),
      (p) => p.currency,
      (p) => toCents(p.amount),
    ),
    netCash: grouped(
      data.payments,
      (p) => p.currency,
      (p) => (p.direction === "incoming" ? toCents(p.amount) : -toCents(p.amount)),
    ),
    reviewCount: data.expenses.filter((e) => e.status !== "void" && e.needs_review).length,
    projects: projectReports,
  };
}

// ===== Missing-schema helpers (ported from drawing-workflow.ts & boq-schema.ts) =====

function missingWorkflowStorage(error: { code: string } | null): boolean {
  return error?.code === "PGRST205" || error?.code === "42P01";
}

function missingInvoiceDraftSchema(error: SchemaError): boolean {
  if (!error) return false;
  const text = `${error.message ?? ""} ${error.details ?? ""}`;
  if (error.code === "PGRST205" || error.code === "42P01") {
    return /receivable_lines/i.test(text);
  }
  if (error.code === "PGRST204" || error.code === "42703") {
    return /source_boq_id|material_unit_rate|labor_unit_rate|receivable_lines/i.test(text);
  }
  return false;
}

// ===== Errors & safe classification (ported from src/lib/assistant.ts) =====

class AssistantHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "AssistantHttpError";
    this.status = status;
  }
}

class GatewayResponseError extends Error {
  readonly status: number;
  readonly headers: Headers;
  readonly body: string;

  constructor(status: number, headers: Headers, body: string) {
    super(`Gemini API request failed with status ${status}`);
    this.name = "GatewayResponseError";
    this.status = status;
    this.headers = headers;
    this.body = body;
  }
}

function asPlainObject(value: unknown): Record<string, unknown> | null {
  if (Array.isArray(value)) {
    return asPlainObject(value[0]);
  }
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function parseJsonBody(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || (!trimmed.startsWith("{") && !trimmed.startsWith("["))) return null;
  try {
    return asPlainObject(JSON.parse(trimmed));
  } catch {
    return null;
  }
}

function unwrapNestedError(root: Record<string, unknown> | null): {
  errorObj: Record<string, unknown> | null;
  deepObj: Record<string, unknown> | null;
} {
  let current = root;
  let lastValid = root;
  for (let i = 0; i < 4 && current; i++) {
    const innerError = asPlainObject(current["error"]);
    if (innerError) {
      lastValid = current;
      current = innerError;
      continue;
    }
    const innerMessageJson = parseJsonBody(current["message"]);
    if (innerMessageJson) {
      lastValid = current;
      current = innerMessageJson;
      continue;
    }
    break;
  }
  return { errorObj: lastValid, deepObj: current };
}

function readSafeRequestId(
  errObj: Record<string, unknown> | null,
  bodyObj: Record<string, unknown> | null,
  nestedError: Record<string, unknown> | null,
): string | undefined {
  const candidates: unknown[] = [];
  const ids = asPlainObject(errObj?.["ids"]);
  if (ids) candidates.push(ids["requestId"]);

  const headers = errObj?.["headers"];
  if (headers && typeof headers === "object") {
    const headerGetter = (headers as { get?: unknown }).get;
    if (typeof headerGetter === "function") {
      candidates.push(
        (headerGetter as (name: string) => string | null).call(headers, "x-request-id"),
        (headerGetter as (name: string) => string | null).call(headers, "request-id"),
      );
    } else {
      const hObj = headers as Record<string, unknown>;
      candidates.push(hObj["x-request-id"], hObj["request-id"]);
    }
  }

  candidates.push(
    errObj?.["requestId"],
    bodyObj?.["requestId"],
    bodyObj?.["request_id"],
    nestedError?.["requestId"],
  );

  for (const candidate of candidates) {
    if (typeof candidate === "string" && /^[A-Za-z0-9._:/-]{1,128}$/.test(candidate.trim())) {
      return candidate.trim();
    }
  }
  return undefined;
}

function sanitizeErrorCode(code: unknown): string | undefined {
  if (typeof code !== "string") return undefined;
  const trimmed = code.trim();
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(trimmed)) return undefined;
  return trimmed;
}

function extractProviderErrorInfo(error: unknown): {
  httpStatus: number | undefined;
  code: string | undefined;
  requestId: string | undefined;
  rawMessage: string;
} {
  const errObj = asPlainObject(error);
  const bodyObj = parseJsonBody(errObj?.["body"]);
  const messageObj = parseJsonBody(errObj?.["message"]);
  const rawErrorField = asPlainObject(errObj?.["error"]);
  const seed = bodyObj ?? messageObj ?? rawErrorField ?? errObj;
  const { errorObj: nestedError, deepObj: deepError } = unwrapNestedError(seed);

  const numericCandidates = [
    errObj?.["status"],
    errObj?.["statusCode"],
    errObj?.["httpStatus"],
    deepError?.["code"],
    nestedError?.["code"],
    bodyObj?.["code"],
    messageObj?.["code"],
  ];
  const httpStatus = numericCandidates.find(
    (v): v is number => typeof v === "number" && Number.isInteger(v) && v >= 100 && v <= 599,
  );

  const detailsList = Array.isArray(deepError?.["details"])
    ? deepError["details"]
    : Array.isArray(nestedError?.["details"])
      ? nestedError["details"]
      : Array.isArray(bodyObj?.["details"])
        ? bodyObj["details"]
        : [];
  const firstDetailReason = detailsList.find(
    (d): d is { reason: string } =>
      Boolean(d) && typeof d === "object" && typeof (d as { reason?: unknown }).reason === "string",
  )?.reason;

  const causeObj = asPlainObject(errObj?.["cause"]);

  const code =
    sanitizeErrorCode(errObj?.["code"]) ??
    sanitizeErrorCode(causeObj?.["code"]) ??
    sanitizeErrorCode(firstDetailReason) ??
    sanitizeErrorCode(deepError?.["status"]) ??
    sanitizeErrorCode(nestedError?.["status"]) ??
    sanitizeErrorCode(bodyObj?.["status"]) ??
    sanitizeErrorCode(nestedError?.["code"]);

  const rawMessage =
    typeof deepError?.["message"] === "string"
      ? deepError["message"]
      : typeof nestedError?.["message"] === "string"
        ? nestedError["message"]
        : typeof bodyObj?.["message"] === "string"
          ? bodyObj["message"]
          : typeof errObj?.["message"] === "string"
            ? errObj["message"]
            : "";

  return {
    httpStatus,
    code,
    requestId: readSafeRequestId(errObj, bodyObj ?? messageObj, nestedError),
    rawMessage,
  };
}

function classifyGatewayError(error: unknown): { status: number; message: string } {
  if (error instanceof AssistantHttpError) {
    return { status: error.status, message: error.message };
  }

  const errorName = error instanceof Error ? error.name : "";
  const { httpStatus, code, rawMessage } = extractProviderErrorInfo(error);
  const lowerMessage = rawMessage.toLowerCase();

  if (httpStatus === 402) {
    return {
      status: 402,
      message: "AI assistant is paused because AI credits are exhausted. Add credits and try again.",
    };
  }
  if (
    httpStatus === 429 ||
    code === "RESOURCE_EXHAUSTED" ||
    lowerMessage.includes("resource_exhausted") ||
    lowerMessage.includes("quota exceeded")
  ) {
    return {
      status: 429,
      message: "AI assistant is temporarily rate-limited. Wait a moment and try again.",
    };
  }

  const isInvalidKey =
    httpStatus === 401 ||
    code === "missing_credentials" ||
    code === "configuration_error" ||
    code === "API_KEY_INVALID" ||
    code === "UNAUTHENTICATED" ||
    ((httpStatus === 400 || httpStatus === undefined) &&
      (lowerMessage.includes("api_key_invalid") || lowerMessage.includes("api key not valid")));

  if (isInvalidKey) {
    return {
      status: 503,
      message: AI_UNAVAILABLE_MESSAGE,
    };
  }

  if (httpStatus === 403 || code === "PERMISSION_DENIED") {
    return {
      status: 503,
      message: "AI assistant access is denied right now. Check workspace AI configuration.",
    };
  }

  if (httpStatus === 404 || code === "NOT_FOUND") {
    return {
      status: 502,
      message: "The configured AI model is not available right now. Check workspace AI configuration.",
    };
  }

  if (httpStatus === 400 || code === "INVALID_ARGUMENT") {
    return {
      status: 502,
      message: "The AI request could not be processed right now. Please try again.",
    };
  }

  const isTimeout =
    errorName === "TimeoutError" ||
    errorName === "AbortError" ||
    httpStatus === 504 ||
    code === "DEADLINE_EXCEEDED" ||
    code === "ETIMEDOUT" ||
    code === "ECONNABORTED" ||
    code === "UND_ERR_CONNECT_TIMEOUT" ||
    code === "UND_ERR_HEADERS_TIMEOUT" ||
    lowerMessage.includes("timed out") ||
    lowerMessage.includes("timeout");

  if (isTimeout) {
    return {
      status: 504,
      message: "The AI service timed out before replying. Please try again.",
    };
  }

  if (
    httpStatus === 503 ||
    httpStatus === 502 ||
    httpStatus === 500 ||
    code === "UNAVAILABLE" ||
    code === "INTERNAL"
  ) {
    return {
      status: 503,
      message: "The AI service is temporarily unavailable. Please try again in a moment.",
    };
  }

  if (httpStatus !== undefined || code !== undefined) {
    return {
      status: 502,
      message: "The AI service could not answer right now. Please try again.",
    };
  }

  return {
    status: 502,
    message: "The AI assistant encountered an error. Please try again.",
  };
}

function logProviderFailure(stage: "config" | "request" | "stream", error: unknown) {
  const { httpStatus, code, requestId } = extractProviderErrorInfo(error);
  console.error("Project assistant provider failed", {
    stage,
    name: error instanceof Error ? error.name : typeof error,
    code,
    httpStatus,
    requestId,
  });
}

// ===== CORS handling (explicit allowlist, no wildcard) =====

function getAllowedOrigins(): Set<string> {
  const allowed = new Set<string>(DEFAULT_ALLOWED_ORIGINS);
  const configured = Deno.env.get("ASSISTANT_ALLOWED_ORIGINS");
  if (configured) {
    for (const rawOrigin of configured.split(",")) {
      const origin = rawOrigin.trim().replace(/\/+$/, "");
      if (!origin || origin === "*") continue;
      try {
        const parsed = new URL(origin);
        if (parsed.protocol === "https:" || parsed.protocol === "http:") {
          allowed.add(parsed.origin);
        }
      } catch {
        // Ignore malformed entries rather than loosening CORS.
      }
    }
  }
  return allowed;
}

function resolveCorsHeaders(request: Request): { allowed: boolean; headers: HeadersInit } {
  const originHeader = request.headers.get("origin");
  if (!originHeader) {
    return { allowed: true, headers: { Vary: "Origin" } };
  }
  const normalizedOrigin = originHeader.trim().replace(/\/+$/, "");
  if (!getAllowedOrigins().has(normalizedOrigin)) {
    return { allowed: false, headers: { Vary: "Origin" } };
  }
  return {
    allowed: true,
    headers: {
      "Access-Control-Allow-Origin": normalizedOrigin,
      "Access-Control-Allow-Methods": CORS_ALLOWED_METHODS,
      "Access-Control-Allow-Headers": CORS_ALLOWED_HEADERS,
      "Access-Control-Max-Age": "86400",
      Vary: "Origin",
    },
  };
}

function jsonError(status: number, message: string, corsHeaders: HeadersInit): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...corsHeaders,
    },
  });
}

// ===== Request validation & prompt construction =====

function extractBearerToken(request: Request): string | null {
  const authHeader = request.headers.get("authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice("Bearer ".length).trim();
  if (!token || token.split(".").length !== 3) return null;
  return token;
}

function validateAssistantRequest(
  raw: unknown,
): { ok: true; data: AssistantRequest } | { ok: false; message: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, message: "Invalid assistant request." };
  }
  const record = raw as Record<string, unknown>;
  const projectId = record["projectId"];
  if (typeof projectId !== "string" || !UUID_PATTERN.test(projectId)) {
    return { ok: false, message: "Invalid project ID." };
  }

  const rawMessages = record["messages"];
  if (!Array.isArray(rawMessages) || rawMessages.length < 1) {
    return { ok: false, message: "Enter a message." };
  }
  if (rawMessages.length > MAX_REQUEST_MESSAGES) {
    return { ok: false, message: "Conversation history is too long." };
  }

  const messages: AssistantMessage[] = [];
  for (const item of rawMessages) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, message: "Invalid assistant request." };
    }
    const entry = item as Record<string, unknown>;
    const role = entry["role"];
    if (role !== "user" && role !== "assistant") {
      return { ok: false, message: "Invalid assistant request." };
    }
    if (typeof entry["content"] !== "string") {
      return { ok: false, message: "Invalid assistant request." };
    }
    const content = entry["content"].trim();
    if (!content) {
      return { ok: false, message: "Enter a message." };
    }
    if (content.length > MAX_MESSAGE_CHARS) {
      return { ok: false, message: "Message is too long." };
    }
    messages.push({ role, content });
  }

  if (messages.at(-1)?.role !== "user") {
    return { ok: false, message: "The last message must come from the user." };
  }

  return { ok: true, data: { projectId, messages } };
}

function trimHistoryForModel(messages: AssistantMessage[]): AssistantMessage[] {
  if (messages.length <= MAX_HISTORY_MESSAGES) return messages;
  return messages.slice(-MAX_HISTORY_MESSAGES);
}

function buildGeminiContents(messages: AssistantMessage[]): GeminiContentTurn[] {
  const trimmed = trimHistoryForModel(messages);
  const firstUserIdx = trimmed.findIndex((m) => m.role === "user");
  if (firstUserIdx === -1) return [];

  const contents: GeminiContentTurn[] = [];
  for (const msg of trimmed.slice(firstUserIdx)) {
    const role: "user" | "model" = msg.role === "assistant" ? "model" : "user";
    const last = contents.at(-1);
    if (last && last.role === role) {
      last.parts.push({ text: msg.content });
    } else {
      contents.push({ role, parts: [{ text: msg.content }] });
    }
  }
  return contents;
}

function buildAssistantSystemPrompt(context: ProjectAssistantContext): string {
  return [
    "You are the read-only Digital Contractor Project Assistant for a single construction project.",
    "STRICT GROUNDING RULES:",
    "1. Use ONLY the structured project context JSON below. Never invent numbers, dates, specs, drawings, or quantities.",
    "2. You are strictly read-only. Never claim to have created, edited, approved, issued, or deleted any record.",
    "3. Clearly distinguish APPROVED / RECORDED data (financialReport totals, recorded expenses, issued invoices, purchase orders) from EXTRACTED / UNVERIFIED evidence (PDF/DXF drawing text, geometry, and OCR candidates marked verification='required'). Never call unverified drawing candidates approved quantities or BOQ items.",
    "4. Check moduleAvailability before answering about takeoff, BOQ, measurement reviews, procurement workflows, or invoice draft lines. When a module is false, explicitly state it is unavailable in the connected database and cite unavailableReason.",
    "5. Include concise inline source references where possible, e.g. [Project], [Financial Report], [Drawing: file.pdf, p.1], [Unavailable Module].",
    "6. Keep answers concise (under ~600 words), structured, and easy to scan. Reply in the same language as the user (English or Arabic).",
    "",
    "PROJECT CONTEXT JSON:",
    JSON.stringify(context),
  ].join("\n");
}

// ===== User-scoped Supabase client & RLS context loading (no service role) =====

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

async function authenticateAssistantRequest(request: Request): Promise<{
  supabase: SupabaseClient;
  userId: string;
}> {
  const supabaseUrl = Deno.env.get("SUPABASE_URL")?.trim();
  const supabaseKey =
    Deno.env.get("SUPABASE_ANON_KEY")?.trim() ||
    Deno.env.get("SUPABASE_PUBLISHABLE_KEY")?.trim();

  if (!supabaseUrl || !supabaseKey) {
    throw new AssistantHttpError(503, "Project data connection is not configured.");
  }

  const token = extractBearerToken(request);
  if (!token) {
    throw new AssistantHttpError(401, "Sign in to use the project assistant.");
  }

  const supabase = createClient(supabaseUrl, supabaseKey, {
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

  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user?.id) {
    throw new AssistantHttpError(401, "Your session is invalid or expired. Sign in again.");
  }

  return { supabase, userId: data.user.id };
}

function asRecord(value: Json | null | undefined): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function summarizeDocument(doc: DocumentRow): AssistantDocumentSummary {
  const extracted = asRecord(doc.extracted_data);
  const inspection = asRecord(extracted["inspection"] as Json | undefined);
  const measurements = asRecord(extracted["measurements"] as Json | undefined);
  const ocr = asRecord(measurements["ocr"] as Json | undefined);
  const rawCandidates = Array.isArray(measurements["candidates"])
    ? measurements["candidates"]
    : [];
  const rawWarnings = [
    ...(Array.isArray(doc.extraction_issues) ? doc.extraction_issues : []),
    ...(Array.isArray(inspection["warnings"]) ? inspection["warnings"] : []),
  ];
  const warnings = [
    ...new Set(
      rawWarnings.filter((w): w is string => typeof w === "string").map((w) => w.slice(0, 220)),
    ),
  ].slice(0, 3);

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
      suggestedType:
        typeof c["suggestedType"] === "string" ? c["suggestedType"].slice(0, 32) : "measurement",
      method: typeof c["method"] === "string" ? c["method"].slice(0, 40) : "extracted",
      verification: "required",
      text: typeof c["text"] === "string" ? c["text"].slice(0, 160) : "",
    });
  }

  const checksum =
    typeof extracted["checksum"] === "string" ? extracted["checksum"].slice(0, 12) : null;
  const format =
    typeof inspection["format"] === "string"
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
    measurementStatus:
      typeof measurements["status"] === "string" ? measurements["status"] : null,
    ocrError: typeof ocr["error"] === "string" ? ocr["error"].slice(0, 200) : null,
    unverifiedSamples,
  };
}

async function checkLegacyModuleAvailability(
  supabase: SupabaseClient,
  orgId: string,
  projectId: string,
): Promise<{
  availability: ModuleAvailability;
  reasons: Record<keyof ModuleAvailability, string | null>;
}> {
  const [takeoff, boq, reviews, procurement, invoiceLines] = await Promise.all([
    supabase.from("takeoff_items").select("id").eq("project_id", projectId).limit(1),
    supabase.from("boqs").select("id").eq("project_id", projectId).limit(1),
    supabase.from("measurement_review_events").select("id").eq("org_id", orgId).limit(1),
    supabase.from("procurement_items").select("id").eq("project_id", projectId).limit(1),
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

async function loadProjectAssistantContext(
  supabase: SupabaseClient,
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

  const typedProject = project as ProjectRow;

  const [expensesRes, poRes, brRes, receivablesRes, paymentsRes, fxRes, docsRes, modules] =
    await Promise.all([
      supabase
        .from("expenses")
        .select(
          "id, project_id, category_id, supplier_id, purchase_order_id, currency, total_amount, transaction_date, status, approval_status, needs_review",
        )
        .eq("project_id", typedProject.id),
      supabase
        .from("purchase_orders")
        .select("id, project_id, currency, total_amount, status, order_date")
        .eq("project_id", typedProject.id),
      supabase
        .from("budget_revisions")
        .select("project_id, amount_delta, status")
        .eq("project_id", typedProject.id),
      supabase
        .from("receivables")
        .select("id, project_id, currency, total_amount, status")
        .eq("project_id", typedProject.id),
      supabase
        .from("payments")
        .select("expense_id, receivable_id, project_id, currency, amount, direction")
        .eq("project_id", typedProject.id),
      supabase.from("exchange_rates").select("*").eq("org_id", typedProject.org_id),
      supabase
        .from("documents")
        .select("file_name, mime_type, status, extracted_data, extraction_issues")
        .eq("org_id", typedProject.org_id)
        .eq("project_id", typedProject.id)
        .eq("kind", "drawing")
        .order("created_at", { ascending: false })
        .limit(MAX_CONTEXT_DOCUMENTS + 1),
      checkLegacyModuleAvailability(supabase, typedProject.org_id, typedProject.id),
    ]);

  const firstError = [expensesRes, poRes, brRes, receivablesRes, paymentsRes, fxRes, docsRes].find(
    (result) => result.error,
  )?.error;
  if (firstError) {
    console.error("Assistant context query failed", firstError.code, firstError.message);
    throw new AssistantHttpError(502, "Could not load complete project context.");
  }

  const expenses = (expensesRes.data ?? []) as Cost[];
  const purchaseOrders = (poRes.data ?? []) as Commitment[];
  const budgetRevisions = (brRes.data ?? []) as Revision[];
  const receivables = (receivablesRes.data ?? []) as Invoice[];
  const payments = (paymentsRes.data ?? []) as Cash[];
  const exchangeRates = (fxRes.data ?? []) as ExchangeRateRow[];
  const rawDocs = (docsRes.data ?? []) as DocumentRow[];

  const fullReport = financialReport({
    projects: [typedProject],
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
      id: typedProject.id,
      code: typedProject.code,
      name: typedProject.name,
      location: typedProject.location,
      status: typedProject.status,
      currency: typedProject.currency,
      originalBudget:
        typedProject.original_budget === null ? null : String(typedProject.original_budget),
      contractValue:
        typedProject.contract_value === null ? null : String(typedProject.contract_value),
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

// ===== Direct Gemini REST SSE streaming =====

function extractSseChunkText(payload: unknown): string {
  const obj = asPlainObject(payload);
  const candidates = obj?.["candidates"];
  if (!Array.isArray(candidates)) return "";
  const firstCandidate = asPlainObject(candidates[0]);
  const content = asPlainObject(firstCandidate?.["content"]);
  const parts = content?.["parts"];
  if (!Array.isArray(parts)) return "";
  return parts
    .filter((part) => {
      const p = asPlainObject(part);
      return p !== null && p["thought"] !== true && typeof p["text"] === "string";
    })
    .map((part) => String((part as Record<string, unknown>)["text"] ?? ""))
    .join("");
}

function handleSseLine(
  rawLine: string,
  controller: ReadableStreamDefaultController<Uint8Array>,
  encoder: TextEncoder,
): void {
  const line = rawLine.trim();
  if (!line || line.startsWith(":") || !line.startsWith("data:")) return;
  const data = line.slice("data:".length).trim();
  if (!data || data === "[DONE]") return;
  const parsed = JSON.parse(data) as unknown;
  const obj = asPlainObject(parsed);
  if (obj && asPlainObject(obj["error"])) {
    const errorObj = asPlainObject(obj["error"]);
    const rawStatus = errorObj?.["code"];
    const status =
      typeof rawStatus === "number" && Number.isInteger(rawStatus) && rawStatus >= 100 && rawStatus <= 599
        ? rawStatus
        : 502;
    throw new GatewayResponseError(
      status,
      new Headers(),
      data.slice(0, MAX_PROVIDER_ERROR_BODY_BYTES),
    );
  }
  const text = extractSseChunkText(parsed);
  if (text) {
    controller.enqueue(encoder.encode(text));
  }
}

async function readBoundedBody(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false; status: 400 | 413; message: string }> {
  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    return { ok: false, status: 413, message: "Request payload is too large." };
  }
  if (!request.body) {
    return { ok: true, text: "" };
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, status: 413, message: "Request payload is too large." };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400, message: "Could not read the request body." };
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore lock release errors after cancellation.
    }
  }
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(merged) };
}

async function createAssistantStreamResponse(params: {
  context: ProjectAssistantContext;
  messages: AssistantMessage[];
  signal: AbortSignal;
  corsHeaders: HeadersInit;
}): Promise<Response> {
  const apiKey = Deno.env.get("GEMINI_API_KEY")?.trim();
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

  const systemInstruction = buildAssistantSystemPrompt(params.context);
  const contents = buildGeminiContents(params.messages);
  if (contents.length === 0) {
    throw new AssistantHttpError(400, "Enter a message.");
  }

  const endpoint = `${GEMINI_API_BASE_URL}/${encodeURIComponent(ASSISTANT_MODEL)}:streamGenerateContent?alt=sse`;
  let upstream: Response;
  try {
    upstream = await fetch(endpoint, {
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
      signal: params.signal,
    });
  } catch (error) {
    logProviderFailure("request", error);
    throw error;
  }

  if (!upstream.ok) {
    let errorBody = "";
    try {
      const raw = await upstream.text();
      errorBody = raw.slice(0, MAX_PROVIDER_ERROR_BODY_BYTES);
    } catch {
      errorBody = "";
    }
    const providerError = new GatewayResponseError(upstream.status, upstream.headers, errorBody);
    logProviderFailure("request", providerError);
    throw providerError;
  }

  if (!upstream.body) {
    throw new AssistantHttpError(502, "The AI service could not answer right now. Please try again.");
  }

  const upstreamBody = upstream.body;
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = upstreamBody.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      try {
        while (true) {
          if (params.signal.aborted) break;
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let newlineIdx = buffer.indexOf("\n");
          while (newlineIdx !== -1) {
            const line = buffer.slice(0, newlineIdx);
            buffer = buffer.slice(newlineIdx + 1);
            handleSseLine(line, controller, encoder);
            newlineIdx = buffer.indexOf("\n");
          }
        }
        buffer += decoder.decode();
        if (buffer.trim() && !params.signal.aborted) {
          handleSseLine(buffer, controller, encoder);
        }
        controller.close();
      } catch (error) {
        if (!params.signal.aborted) {
          logProviderFailure("stream", error);
          controller.enqueue(encoder.encode("\n\n[Stream interrupted. Please try again.]"));
        }
        controller.close();
      } finally {
        try {
          reader.releaseLock();
        } catch {
          // Ignore lock release errors after cancellation.
        }
      }
    },
    async cancel() {
      try {
        await upstreamBody.cancel();
      } catch {
        // Ignore upstream cancel errors.
      }
    },
  });

  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...params.corsHeaders,
    },
  });
}

// ===== Edge Function entrypoint =====

async function handleRequest(request: Request): Promise<Response> {
  const cors = resolveCorsHeaders(request);

  if (request.method === "OPTIONS") {
    if (!cors.allowed) {
      return jsonError(403, "Origin is not allowed.", cors.headers);
    }
    return new Response(null, { status: 204, headers: cors.headers });
  }

  if (!cors.allowed) {
    return jsonError(403, "Origin is not allowed.", cors.headers);
  }

  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed." }), {
      status: 405,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        Allow: CORS_ALLOWED_METHODS,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        ...cors.headers,
      },
    });
  }

  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return jsonError(415, "Send a JSON request body.", cors.headers);
  }

  let auth: { supabase: SupabaseClient; userId: string };
  try {
    auth = await authenticateAssistantRequest(request);
  } catch (error) {
    const classified = classifyGatewayError(error);
    return jsonError(classified.status, classified.message, cors.headers);
  }

  const bodyResult = await readBoundedBody(request, MAX_REQUEST_BODY_BYTES);
  if (!bodyResult.ok) {
    return jsonError(bodyResult.status, bodyResult.message, cors.headers);
  }
  const rawBody = bodyResult.text;

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    return jsonError(400, "Invalid JSON request body.", cors.headers);
  }

  const parsed = validateAssistantRequest(parsedJson);
  if (!parsed.ok) {
    return jsonError(400, parsed.message, cors.headers);
  }

  try {
    const context = await loadProjectAssistantContext(auth.supabase, parsed.data.projectId);
    return await createAssistantStreamResponse({
      context,
      messages: parsed.data.messages,
      signal: request.signal,
      corsHeaders: cors.headers,
    });
  } catch (error) {
    const classified = classifyGatewayError(error);
    return jsonError(classified.status, classified.message, cors.headers);
  }
}

Deno.serve(async (request: Request): Promise<Response> => {
  try {
    return await handleRequest(request);
  } catch (error) {
    logProviderFailure("request", error);
    const cors = resolveCorsHeaders(request);
    return jsonError(502, "The AI assistant encountered an error. Please try again.", cors.headers);
  }
});
