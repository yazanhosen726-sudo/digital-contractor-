import { z } from "zod";

export const ASSISTANT_MODEL = "gemini-helium" as const;
export const MAX_HISTORY_MESSAGES = 8;
export const MAX_REQUEST_MESSAGES = 10;
export const MAX_MESSAGE_CHARS = 2_000;
export const MAX_REQUEST_BODY_BYTES = 32_768;
export const MAX_OUTPUT_TOKENS = 900;
export const MAX_CONTEXT_DOCUMENTS = 12;
export const MAX_CANDIDATES_PER_DOCUMENT = 10;

export const assistantMessageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().trim().min(1, "Enter a message.").max(MAX_MESSAGE_CHARS, "Message is too long."),
});

export type AssistantMessage = z.infer<typeof assistantMessageSchema>;

export const assistantRequestSchema = z
  .object({
    projectId: z.string().uuid("Invalid project ID."),
    messages: z
      .array(assistantMessageSchema)
      .min(1, "Enter a message.")
      .max(MAX_REQUEST_MESSAGES, "Conversation history is too long."),
  })
  .refine((value) => value.messages.at(-1)?.role === "user", {
    message: "The last message must come from the user.",
    path: ["messages"],
  });

export type AssistantRequest = z.infer<typeof assistantRequestSchema>;

export type ModuleAvailability = {
  takeoff: boolean;
  boq: boolean;
  measurementReviews: boolean;
  procurementWorkflows: boolean;
  invoiceDraftLines: boolean;
};

export type DocumentMeasurementExcerpt = {
  id: string;
  page: number;
  value: number;
  unit: string | null;
  suggestedType: string;
  method: string;
  verification: "required";
  text: string;
};

export type AssistantDocumentSummary = {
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

export type ProjectAssistantContext = {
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

export function trimHistoryForModel(messages: AssistantMessage[]): AssistantMessage[] {
  if (messages.length <= MAX_HISTORY_MESSAGES) return messages;
  return messages.slice(-MAX_HISTORY_MESSAGES);
}

export type GeminiContentTurn = {
  role: "user" | "model";
  parts: Array<{ text: string }>;
};

export function buildGeminiContents(messages: AssistantMessage[]): GeminiContentTurn[] {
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

export function extractBearerToken(request: Request): string | null {
  const authHeader = request.headers.get("authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice("Bearer ".length).trim();
  if (!token || token.split(".").length !== 3) return null;
  return token;
}

export class AssistantHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "AssistantHttpError";
    this.status = status;
  }
}

export const AI_UNAVAILABLE_MESSAGE =
  "AI assistant service is not available right now. Check workspace AI configuration.";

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
    if (
      typeof candidate === "string" &&
      /^[A-Za-z0-9._:/-]{1,128}$/.test(candidate.trim())
    ) {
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

export function extractProviderErrorInfo(error: unknown): {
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

export function classifyGatewayError(error: unknown): { status: number; message: string } {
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

export function buildAssistantSystemPrompt(context: ProjectAssistantContext): string {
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
