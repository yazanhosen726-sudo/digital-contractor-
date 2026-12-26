/**
 * Digital Contractor - Project AI Assistant (Cloudflare ES Module Worker)
 *
 * Zero-dependency Web-Standard Worker ready for Cloudflare Dashboard or Wrangler.
 *
 * Required Cloudflare bindings:
 *   - GEMINI_API_KEY      (Secret)
 *   - SUPABASE_URL        (Text, e.g. https://<project>.lovable.cloud)
 *   - SUPABASE_ANON_KEY   (Text, public anon or sb_publishable_* key)
 *
 * Optional Cloudflare binding:
 *   - ASSISTANT_ALLOWED_ORIGINS (comma-separated extra allowed origins)
 */

const ASSISTANT_MODEL = "gemini-helium";
const GEMINI_STREAM_URL =
  "https://generativelanguage.googleapis.com/v1beta/models/" +
  encodeURIComponent(ASSISTANT_MODEL) +
  ":streamGenerateContent?alt=sse";

const MAX_HISTORY_MESSAGES = 8;
const MAX_REQUEST_MESSAGES = 10;
const MAX_MESSAGE_CHARS = 2000;
const MAX_REQUEST_BODY_BYTES = 32768;
const MAX_OUTPUT_TOKENS = 900;
const MAX_CONTEXT_DOCUMENTS = 12;
const MAX_CANDIDATES_PER_DOCUMENT = 10;
const MAX_PROVIDER_ERROR_BYTES = 16384;
const MAX_TOKEN_CHARS = 4096;

const AI_UNAVAILABLE_MESSAGE =
  "AI assistant service is not available right now. Check workspace AI configuration.";

const DEFAULT_ALLOWED_ORIGINS = [
  "https://ais-dev-jmg6ovvl2piwkr47e5dfsf-807899333045.europe-west2.run.app",
  "https://ais-pre-jmg6ovvl2piwkr47e5dfsf-807899333045.europe-west2.run.app",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
];

const CORS_ALLOWED_METHODS = "POST, OPTIONS";
const CORS_ALLOWED_HEADERS = "authorization, content-type";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_CODE_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9._:/-]{1,128}$/;

// ===== Decimal-safe money and FX calculations =====

const ZERO = BigInt(0);
const ONE = BigInt(1);
const TWO = BigInt(2);
const SCALE = BigInt(100);
const THOUSAND = BigInt(1000);
const RATE_DIVISOR = BigInt("10000000000");

function toCents(value) {
  if (value === null || value === undefined || value === "") return ZERO;
  const str = typeof value === "number" ? value.toFixed(6) : String(value).trim();
  if (!/^-?\d+(\.\d+)?$/.test(str)) {
    throw new Error("Invalid monetary value: " + str);
  }
  const negative = str.startsWith("-");
  const parts = str.replace("-", "").split(".");
  const intPart = parts[0] || "0";
  const frac = ((parts[1] || "") + "000").slice(0, 3);
  let cents = BigInt(intPart) * SCALE + BigInt(frac.slice(0, 2));
  if (Number(frac[2]) >= 5) cents += ONE;
  return negative ? -cents : cents;
}

function centsToString(cents) {
  const negative = cents < ZERO;
  const abs = negative ? -cents : cents;
  const formatted = String(abs / SCALE) + "." + String(abs % SCALE).padStart(2, "0");
  return negative ? "-" + formatted : formatted;
}

function multiplyCents(cents, rate) {
  const str = typeof rate === "number" ? rate.toFixed(10) : String(rate);
  if (!/^\d+(\.\d+)?$/.test(str)) {
    throw new Error("Invalid rate: " + str);
  }
  const parts = str.split(".");
  const scaled = BigInt(parts[0] + ((parts[1] || "") + "0000000000").slice(0, 10));
  const product = cents * scaled;
  const quotient = product / RATE_DIVISOR;
  const remainder = product % RATE_DIVISOR;
  const absRemainder = remainder < ZERO ? -remainder : remainder;
  if (absRemainder * TWO >= RATE_DIVISOR) {
    return product < ZERO ? quotient - ONE : quotient + ONE;
  }
  return quotient;
}

function percent(part, whole) {
  if (whole === ZERO) return null;
  return Number((part * THOUSAND) / whole) / 10;
}

function convertMoney(money, toCurrency, onDate, rates) {
  const target = toCurrency.toUpperCase();
  if (money.currency === target) return { converted: money, reason: "" };

  const eligible = rates
    .filter(function (rateRow) {
      return (
        rateRow.rate_date <= onDate &&
        ((rateRow.from_currency === money.currency && rateRow.to_currency === target) ||
          (rateRow.from_currency === target && rateRow.to_currency === money.currency))
      );
    })
    .sort(function (a, b) {
      return a.rate_date < b.rate_date ? 1 : a.rate_date > b.rate_date ? -1 : 0;
    });

  const newest = eligible[0];
  let best = newest;
  if (newest) {
    const direct = eligible.find(function (rateRow) {
      return rateRow.rate_date === newest.rate_date && rateRow.from_currency === money.currency;
    });
    if (direct) best = direct;
  }

  if (!best) {
    return {
      converted: null,
      reason:
        "No " + money.currency + " to " + target + " exchange rate recorded on or before " + onDate,
    };
  }

  if (best.from_currency === money.currency) {
    return {
      converted: { cents: multiplyCents(money.cents, best.rate), currency: target },
      reason: "",
    };
  }

  const inverseRate = (1 / Number(best.rate)).toFixed(10);
  return {
    converted: { cents: multiplyCents(money.cents, inverseRate), currency: target },
    reason: "",
  };
}

function isActualExpense(expense) {
  return (
    expense.status === "recorded" &&
    (expense.approval_status === "approved" || expense.approval_status === "not_required")
  );
}

function groupByCurrency(rows, getCurrency, getAmount) {
  const totals = Object.create(null);
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const code = getCurrency(row);
    const current = totals[code] !== undefined ? totals[code] : ZERO;
    totals[code] = current + getAmount(row);
  }
  const result = {};
  const entries = Object.entries(totals);
  for (let i = 0; i < entries.length; i += 1) {
    result[entries[i][0]] = centsToString(entries[i][1]);
  }
  return result;
}

function buildFinancialReport(data) {
  const actual = data.expenses.filter(isActualExpense);
  const issued = data.receivables.filter(function (row) {
    return row.status === "issued";
  });

  function totalPaid(recordId, key) {
    let sum = ZERO;
    for (let i = 0; i < data.payments.length; i += 1) {
      if (data.payments[i][key] === recordId) {
        sum += toCents(data.payments[i].amount);
      }
    }
    return sum;
  }

  const projectReports = data.projects.map(function (project) {
    const issues = [];
    let costs = ZERO;

    for (let i = 0; i < actual.length; i += 1) {
      const expense = actual[i];
      if (expense.project_id !== project.id) continue;
      const converted = convertMoney(
        { cents: toCents(expense.total_amount), currency: expense.currency },
        project.currency,
        expense.transaction_date,
        data.exchange_rates,
      );
      if (converted.converted) costs += converted.converted.cents;
      else issues.push(converted.reason || "Exchange rate missing");
    }

    let commitments = ZERO;
    for (let i = 0; i < data.purchase_orders.length; i += 1) {
      const po = data.purchase_orders[i];
      if (po.project_id !== project.id) continue;
      if (po.status !== "issued" && po.status !== "partially_invoiced") continue;

      let invoiced = ZERO;
      let hasCurrencyMismatch = false;
      for (let j = 0; j < actual.length; j += 1) {
        const exp = actual[j];
        if (exp.purchase_order_id !== po.id) continue;
        if (exp.currency === po.currency) invoiced += toCents(exp.total_amount);
        else hasCurrencyMismatch = true;
      }

      if (hasCurrencyMismatch) {
        issues.push(
          "Purchase order and invoice currencies differ; commitment cannot be reconciled",
        );
        continue;
      }

      const remaining = toCents(po.total_amount) - invoiced;
      const converted = convertMoney(
        { cents: remaining > ZERO ? remaining : ZERO, currency: po.currency },
        project.currency,
        po.order_date,
        data.exchange_rates,
      );
      if (converted.converted) commitments += converted.converted.cents;
      else issues.push(converted.reason || "Exchange rate missing");
    }

    let approvedBudget = null;
    if (project.original_budget !== null) {
      approvedBudget = toCents(project.original_budget);
      for (let i = 0; i < data.budget_revisions.length; i += 1) {
        const rev = data.budget_revisions[i];
        if (rev.project_id === project.id && rev.status === "approved") {
          approvedBudget += toCents(rev.amount_delta);
        }
      }
    }

    const complete = issues.length === 0;
    return {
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
    invoicedRevenue: groupByCurrency(
      issued,
      function (row) {
        return row.currency;
      },
      function (row) {
        return toCents(row.total_amount);
      },
    ),
    receivables: groupByCurrency(
      issued,
      function (row) {
        return row.currency;
      },
      function (row) {
        return toCents(row.total_amount) - totalPaid(row.id, "receivable_id");
      },
    ),
    payables: groupByCurrency(
      data.expenses.filter(function (row) {
        return row.status === "recorded";
      }),
      function (row) {
        return row.currency;
      },
      function (row) {
        return toCents(row.total_amount) - totalPaid(row.id, "expense_id");
      },
    ),
    cashIn: groupByCurrency(
      data.payments.filter(function (row) {
        return row.direction === "incoming";
      }),
      function (row) {
        return row.currency;
      },
      function (row) {
        return toCents(row.amount);
      },
    ),
    cashOut: groupByCurrency(
      data.payments.filter(function (row) {
        return row.direction === "outgoing";
      }),
      function (row) {
        return row.currency;
      },
      function (row) {
        return toCents(row.amount);
      },
    ),
    netCash: groupByCurrency(
      data.payments,
      function (row) {
        return row.currency;
      },
      function (row) {
        return row.direction === "incoming" ? toCents(row.amount) : -toCents(row.amount);
      },
    ),
    reviewCount: data.expenses.filter(function (row) {
      return row.status !== "void" && row.needs_review;
    }).length,
    projects: projectReports,
  };
}

// ===== Missing-schema helpers =====

function isMissingWorkflowStorage(error) {
  return Boolean(error && (error.code === "PGRST205" || error.code === "42P01"));
}

function isMissingInvoiceDraftSchema(error) {
  if (!error) return false;
  const text = String(error.message || "") + " " + String(error.details || "");
  if (error.code === "PGRST205" || error.code === "42P01") {
    return /receivable_lines/i.test(text);
  }
  if (error.code === "PGRST204" || error.code === "42703") {
    return /source_boq_id|material_unit_rate|labor_unit_rate|receivable_lines/i.test(text);
  }
  return false;
}

// ===== Errors and secret-free classification =====

class AssistantHttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "AssistantHttpError";
    this.status = status;
  }
}

class GatewayResponseError extends Error {
  constructor(status, headers, body) {
    super("Gemini API request failed with status " + String(status));
    this.name = "GatewayResponseError";
    this.status = status;
    this.headers = headers;
    this.body = body;
  }
}

function asPlainObject(value) {
  if (Array.isArray(value)) return asPlainObject(value[0]);
  return value && typeof value === "object" ? value : null;
}

function parseJsonObject(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || (trimmed[0] !== "{" && trimmed[0] !== "[")) return null;
  try {
    return asPlainObject(JSON.parse(trimmed));
  } catch {
    return null;
  }
}

function unwrapNestedError(root) {
  let current = root;
  let lastValid = root;
  for (let i = 0; i < 4 && current; i += 1) {
    const innerError = asPlainObject(current.error);
    if (innerError) {
      lastValid = current;
      current = innerError;
      continue;
    }
    const innerMessage = parseJsonObject(current.message);
    if (innerMessage) {
      lastValid = current;
      current = innerMessage;
      continue;
    }
    break;
  }
  return { errorObj: lastValid, deepObj: current };
}

function sanitizeCode(value) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return SAFE_CODE_PATTERN.test(trimmed) ? trimmed : undefined;
}

function readSafeRequestId(errObj, bodyObj, nestedObj) {
  const candidates = [];
  const ids = errObj ? asPlainObject(errObj.ids) : null;
  if (ids) candidates.push(ids.requestId);

  const headers =
    errObj && errObj.headers && typeof errObj.headers === "object" ? errObj.headers : null;
  if (headers) {
    if (typeof headers.get === "function") {
      candidates.push(headers.get("x-request-id"), headers.get("request-id"));
    } else {
      candidates.push(headers["x-request-id"], headers["request-id"]);
    }
  }

  candidates.push(
    errObj ? errObj.requestId : undefined,
    bodyObj ? bodyObj.requestId : undefined,
    bodyObj ? bodyObj.request_id : undefined,
    nestedObj ? nestedObj.requestId : undefined,
  );

  for (let i = 0; i < candidates.length; i += 1) {
    const item = candidates[i];
    if (typeof item === "string" && SAFE_REQUEST_ID_PATTERN.test(item.trim())) {
      return item.trim();
    }
  }
  return undefined;
}

function extractProviderErrorInfo(error) {
  const errObj = asPlainObject(error);
  const bodyObj = errObj ? parseJsonObject(errObj.body) : null;
  const messageObj = errObj ? parseJsonObject(errObj.message) : null;
  const rawError = errObj ? asPlainObject(errObj.error) : null;
  const seed = bodyObj || messageObj || rawError || errObj;
  const unwrapped = unwrapNestedError(seed);
  const nestedObj = unwrapped.errorObj;
  const deepObj = unwrapped.deepObj;

  const numericCandidates = [
    errObj ? errObj.status : undefined,
    errObj ? errObj.statusCode : undefined,
    errObj ? errObj.httpStatus : undefined,
    deepObj ? deepObj.code : undefined,
    nestedObj ? nestedObj.code : undefined,
    bodyObj ? bodyObj.code : undefined,
    messageObj ? messageObj.code : undefined,
  ];
  const httpStatus = numericCandidates.find(function (value) {
    return typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599;
  });

  let details = [];
  if (deepObj && Array.isArray(deepObj.details)) details = deepObj.details;
  else if (nestedObj && Array.isArray(nestedObj.details)) details = nestedObj.details;
  else if (bodyObj && Array.isArray(bodyObj.details)) details = bodyObj.details;

  let firstDetailReason;
  for (let i = 0; i < details.length; i += 1) {
    const entry = details[i];
    if (entry && typeof entry === "object" && typeof entry.reason === "string") {
      firstDetailReason = entry.reason;
      break;
    }
  }

  const causeObj = errObj ? asPlainObject(errObj.cause) : null;
  const code =
    sanitizeCode(errObj ? errObj.code : undefined) ||
    sanitizeCode(causeObj ? causeObj.code : undefined) ||
    sanitizeCode(firstDetailReason) ||
    sanitizeCode(deepObj ? deepObj.status : undefined) ||
    sanitizeCode(nestedObj ? nestedObj.status : undefined) ||
    sanitizeCode(bodyObj ? bodyObj.status : undefined) ||
    sanitizeCode(nestedObj ? nestedObj.code : undefined);

  let rawMessage = "";
  if (deepObj && typeof deepObj.message === "string") rawMessage = deepObj.message;
  else if (nestedObj && typeof nestedObj.message === "string") rawMessage = nestedObj.message;
  else if (bodyObj && typeof bodyObj.message === "string") rawMessage = bodyObj.message;
  else if (errObj && typeof errObj.message === "string") rawMessage = errObj.message;

  return {
    httpStatus,
    code,
    requestId: readSafeRequestId(errObj, bodyObj || messageObj, nestedObj),
    rawMessage,
  };
}

function classifyError(error) {
  if (error instanceof AssistantHttpError) {
    return { status: error.status, message: error.message };
  }

  const errorName = error instanceof Error ? error.name : "";
  const info = extractProviderErrorInfo(error);
  const lowerMessage = info.rawMessage.toLowerCase();

  if (info.httpStatus === 402) {
    return {
      status: 402,
      message:
        "AI assistant is paused because AI credits are exhausted. Add credits and try again.",
    };
  }
  if (
    info.httpStatus === 429 ||
    info.code === "RESOURCE_EXHAUSTED" ||
    lowerMessage.includes("resource_exhausted") ||
    lowerMessage.includes("quota exceeded")
  ) {
    return {
      status: 429,
      message: "AI assistant is temporarily rate-limited. Wait a moment and try again.",
    };
  }

  const isInvalidKey =
    info.httpStatus === 401 ||
    info.code === "missing_credentials" ||
    info.code === "configuration_error" ||
    info.code === "API_KEY_INVALID" ||
    info.code === "UNAUTHENTICATED" ||
    ((info.httpStatus === 400 || info.httpStatus === undefined) &&
      (lowerMessage.includes("api_key_invalid") || lowerMessage.includes("api key not valid")));

  if (isInvalidKey) {
    return { status: 503, message: AI_UNAVAILABLE_MESSAGE };
  }
  if (info.httpStatus === 403 || info.code === "PERMISSION_DENIED") {
    return {
      status: 503,
      message: "AI assistant access is denied right now. Check workspace AI configuration.",
    };
  }
  if (info.httpStatus === 404 || info.code === "NOT_FOUND") {
    return {
      status: 502,
      message:
        "The configured AI model is not available right now. Check workspace AI configuration.",
    };
  }
  if (info.httpStatus === 400 || info.code === "INVALID_ARGUMENT") {
    return {
      status: 502,
      message: "The AI request could not be processed right now. Please try again.",
    };
  }

  const isTimeout =
    errorName === "TimeoutError" ||
    errorName === "AbortError" ||
    info.httpStatus === 504 ||
    info.code === "DEADLINE_EXCEEDED" ||
    info.code === "ETIMEDOUT" ||
    info.code === "ECONNABORTED" ||
    info.code === "UND_ERR_CONNECT_TIMEOUT" ||
    info.code === "UND_ERR_HEADERS_TIMEOUT" ||
    lowerMessage.includes("timed out") ||
    lowerMessage.includes("timeout");

  if (isTimeout) {
    return {
      status: 504,
      message: "The AI service timed out before replying. Please try again.",
    };
  }

  if (
    info.httpStatus === 503 ||
    info.httpStatus === 502 ||
    info.httpStatus === 500 ||
    info.code === "UNAVAILABLE" ||
    info.code === "INTERNAL"
  ) {
    return {
      status: 503,
      message: "The AI service is temporarily unavailable. Please try again in a moment.",
    };
  }

  if (info.httpStatus !== undefined || info.code !== undefined) {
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

function logProviderFailure(stage, error) {
  const info = extractProviderErrorInfo(error);
  console.error("Project assistant provider failed", {
    stage,
    name: error instanceof Error ? error.name : typeof error,
    code: info.code,
    httpStatus: info.httpStatus,
    requestId: info.requestId,
  });
}

// ===== CORS allowlist and response helpers =====

function getAllowedOrigins(env) {
  const allowed = new Set(DEFAULT_ALLOWED_ORIGINS);
  const rawList =
    env && typeof env.ASSISTANT_ALLOWED_ORIGINS === "string" ? env.ASSISTANT_ALLOWED_ORIGINS : "";
  if (rawList) {
    const entries = rawList.split(",");
    for (let i = 0; i < entries.length; i += 1) {
      const candidate = entries[i].trim().replace(/\/+$/, "");
      if (!candidate || candidate === "*") continue;
      try {
        const parsed = new URL(candidate);
        if (parsed.protocol === "https:" || parsed.protocol === "http:") {
          allowed.add(parsed.origin);
        }
      } catch {
        // Ignore malformed origins rather than loosening CORS.
      }
    }
  }
  return allowed;
}

function resolveCors(request, env) {
  const headers = new Headers();
  headers.set("Vary", "Origin");

  const originHeader = request.headers.get("origin");
  if (!originHeader) {
    return { allowed: true, headers };
  }

  const normalizedOrigin = originHeader.trim().replace(/\/+$/, "");
  if (!getAllowedOrigins(env).has(normalizedOrigin)) {
    return { allowed: false, headers };
  }

  headers.set("Access-Control-Allow-Origin", normalizedOrigin);
  headers.set("Access-Control-Allow-Methods", CORS_ALLOWED_METHODS);
  headers.set("Access-Control-Allow-Headers", CORS_ALLOWED_HEADERS);
  headers.set("Access-Control-Max-Age", "86400");
  return { allowed: true, headers };
}

function withSecurityHeaders(baseHeaders, extraHeaders) {
  const headers = new Headers(baseHeaders);
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  if (extraHeaders) {
    const keys = Object.keys(extraHeaders);
    for (let i = 0; i < keys.length; i += 1) {
      headers.set(keys[i], extraHeaders[keys[i]]);
    }
  }
  return headers;
}

function jsonError(status, message, corsHeaders, extraHeaders) {
  const headers = withSecurityHeaders(corsHeaders, extraHeaders);
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify({ error: message }), { status, headers });
}

// ===== Request parsing, validation, and prompt construction =====

function extractBearerToken(request) {
  const authHeader = request.headers.get("authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice("Bearer ".length).trim();
  if (!token || token.length > MAX_TOKEN_CHARS || token.split(".").length !== 3) {
    return null;
  }
  return token;
}

async function readBoundedBody(request, maxBytes) {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const declaredLength = Number(contentLength);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      return {
        ok: false,
        status: 413,
        message: "Request payload is too large.",
        text: "",
      };
    }
  }

  if (!request.body) {
    return { ok: true, status: 200, message: "", text: "" };
  }

  const reader = request.body.getReader();
  const chunks = [];
  let totalBytes = 0;

  try {
    while (true) {
      const step = await reader.read();
      if (step.done) break;
      totalBytes += step.value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(function () {});
        return {
          ok: false,
          status: 413,
          message: "Request payload is too large.",
          text: "",
        };
      }
      chunks.push(step.value);
    }
  } catch {
    return {
      ok: false,
      status: 400,
      message: "Could not read the request body.",
      text: "",
    };
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore lock release errors after cancellation.
    }
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (let i = 0; i < chunks.length; i += 1) {
    merged.set(chunks[i], offset);
    offset += chunks[i].byteLength;
  }

  return {
    ok: true,
    status: 200,
    message: "",
    text: new TextDecoder().decode(merged),
  };
}

function validateRequestPayload(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, message: "Invalid assistant request.", projectId: "", messages: [] };
  }

  const projectId = raw.projectId;
  if (typeof projectId !== "string" || !UUID_PATTERN.test(projectId)) {
    return { ok: false, message: "Invalid project ID.", projectId: "", messages: [] };
  }

  const rawMessages = raw.messages;
  if (!Array.isArray(rawMessages) || rawMessages.length < 1) {
    return { ok: false, message: "Enter a message.", projectId: "", messages: [] };
  }
  if (rawMessages.length > MAX_REQUEST_MESSAGES) {
    return { ok: false, message: "Conversation history is too long.", projectId: "", messages: [] };
  }

  const messages = [];
  for (let i = 0; i < rawMessages.length; i += 1) {
    const item = rawMessages[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, message: "Invalid assistant request.", projectId: "", messages: [] };
    }
    if (item.role !== "user" && item.role !== "assistant") {
      return { ok: false, message: "Invalid assistant request.", projectId: "", messages: [] };
    }
    if (typeof item.content !== "string") {
      return { ok: false, message: "Invalid assistant request.", projectId: "", messages: [] };
    }
    const content = item.content.trim();
    if (!content) {
      return { ok: false, message: "Enter a message.", projectId: "", messages: [] };
    }
    if (content.length > MAX_MESSAGE_CHARS) {
      return { ok: false, message: "Message is too long.", projectId: "", messages: [] };
    }
    messages.push({ role: item.role, content });
  }

  if (messages[messages.length - 1].role !== "user") {
    return {
      ok: false,
      message: "The last message must come from the user.",
      projectId: "",
      messages: [],
    };
  }

  return { ok: true, message: "", projectId, messages };
}

function buildGeminiContents(messages) {
  const trimmed =
    messages.length <= MAX_HISTORY_MESSAGES ? messages : messages.slice(-MAX_HISTORY_MESSAGES);

  let firstUserIndex = -1;
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i].role === "user") {
      firstUserIndex = i;
      break;
    }
  }
  if (firstUserIndex === -1) return [];

  const contents = [];
  for (let i = firstUserIndex; i < trimmed.length; i += 1) {
    const msg = trimmed[i];
    const role = msg.role === "assistant" ? "model" : "user";
    const last = contents.length > 0 ? contents[contents.length - 1] : null;
    if (last && last.role === role) {
      last.parts.push({ text: msg.content });
    } else {
      contents.push({ role, parts: [{ text: msg.content }] });
    }
  }
  return contents;
}

function buildSystemPrompt(context) {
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

// ===== User-scoped Supabase Auth and PostgREST queries (RLS enforced) =====

function normalizeSupabaseUrl(rawValue) {
  if (typeof rawValue !== "string") return "";
  const trimmed = rawValue.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
    return trimmed;
  } catch {
    return "";
  }
}

async function authenticateRequest(request, env) {
  const supabaseUrl = env ? normalizeSupabaseUrl(env.SUPABASE_URL) : "";
  const anonKey =
    env && typeof env.SUPABASE_ANON_KEY === "string" ? env.SUPABASE_ANON_KEY.trim() : "";
  const publishableKey =
    env && typeof env.SUPABASE_PUBLISHABLE_KEY === "string"
      ? env.SUPABASE_PUBLISHABLE_KEY.trim()
      : "";
  const supabaseKey = anonKey || publishableKey;

  if (!supabaseUrl || !supabaseKey) {
    throw new AssistantHttpError(503, "Project data connection is not configured.");
  }

  const token = extractBearerToken(request);
  if (!token) {
    throw new AssistantHttpError(401, "Sign in to use the project assistant.");
  }

  let authRes;
  try {
    authRes = await fetch(supabaseUrl + "/auth/v1/user", {
      method: "GET",
      headers: {
        apikey: supabaseKey,
        Authorization: "Bearer " + token,
        Accept: "application/json",
      },
    });
  } catch {
    throw new AssistantHttpError(503, "Could not verify your session right now.");
  }

  if (!authRes.ok) {
    throw new AssistantHttpError(401, "Your session is invalid or expired. Sign in again.");
  }

  let userData = null;
  try {
    userData = await authRes.json();
  } catch {
    throw new AssistantHttpError(401, "Your session is invalid or expired. Sign in again.");
  }

  const userId = userData && typeof userData.id === "string" ? userData.id : "";
  if (!userId) {
    throw new AssistantHttpError(401, "Your session is invalid or expired. Sign in again.");
  }

  return { supabaseUrl, supabaseKey, token, userId };
}

async function restSelect(auth, table, params) {
  const search = new URLSearchParams(params);
  const url = auth.supabaseUrl + "/rest/v1/" + encodeURIComponent(table) + "?" + search.toString();

  let response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: {
        apikey: auth.supabaseKey,
        Authorization: "Bearer " + auth.token,
        Accept: "application/json",
      },
    });
  } catch (error) {
    return {
      data: [],
      error: {
        code: "NETWORK_ERROR",
        message: error instanceof Error ? error.message : "Network request failed",
        details: "",
      },
    };
  }

  if (!response.ok) {
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    return {
      data: [],
      error: {
        code:
          payload && typeof payload.code === "string" ? payload.code : "HTTP_" + response.status,
        message:
          payload && typeof payload.message === "string"
            ? payload.message
            : "HTTP " + response.status,
        details: payload && typeof payload.details === "string" ? payload.details : "",
      },
    };
  }

  try {
    const rows = await response.json();
    return { data: Array.isArray(rows) ? rows : [], error: null };
  } catch {
    return {
      data: [],
      error: { code: "INVALID_JSON", message: "Invalid database response", details: "" },
    };
  }
}

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function summarizeDocument(doc) {
  const extracted = asRecord(doc.extracted_data);
  const inspection = asRecord(extracted.inspection);
  const measurements = asRecord(extracted.measurements);
  const ocr = asRecord(measurements.ocr);
  const rawCandidates = Array.isArray(measurements.candidates) ? measurements.candidates : [];

  const combinedWarnings = [];
  if (Array.isArray(doc.extraction_issues)) {
    for (let i = 0; i < doc.extraction_issues.length; i += 1) {
      combinedWarnings.push(doc.extraction_issues[i]);
    }
  }
  if (Array.isArray(inspection.warnings)) {
    for (let i = 0; i < inspection.warnings.length; i += 1) {
      combinedWarnings.push(inspection.warnings[i]);
    }
  }

  const warningSet = new Set();
  const warnings = [];
  for (let i = 0; i < combinedWarnings.length && warnings.length < 3; i += 1) {
    const entry = combinedWarnings[i];
    if (typeof entry !== "string") continue;
    const clipped = entry.slice(0, 220);
    if (!warningSet.has(clipped)) {
      warningSet.add(clipped);
      warnings.push(clipped);
    }
  }

  const unverifiedSamples = [];
  const limit = Math.min(rawCandidates.length, MAX_CANDIDATES_PER_DOCUMENT);
  for (let i = 0; i < limit; i += 1) {
    const item = rawCandidates[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    if (typeof item.value !== "number" || !Number.isFinite(item.value)) continue;
    unverifiedSamples.push({
      id: typeof item.id === "string" ? item.id.slice(0, 48) : "candidate",
      page: typeof item.page === "number" ? item.page : 1,
      value: item.value,
      unit: typeof item.unit === "string" ? item.unit.slice(0, 16) : null,
      suggestedType:
        typeof item.suggestedType === "string" ? item.suggestedType.slice(0, 32) : "measurement",
      method: typeof item.method === "string" ? item.method.slice(0, 40) : "extracted",
      verification: "required",
      text: typeof item.text === "string" ? item.text.slice(0, 160) : "",
    });
  }

  const fileName = typeof doc.file_name === "string" ? doc.file_name : "";
  const extension = fileName.toLowerCase().split(".").pop();
  const fallbackFormat =
    extension || (typeof doc.mime_type === "string" ? doc.mime_type : "unknown");

  return {
    fileName: fileName.slice(0, 120),
    format: typeof inspection.format === "string" ? inspection.format : fallbackFormat,
    status: doc.status,
    pageCount: typeof inspection.pageCount === "number" ? inspection.pageCount : null,
    checksumPrefix: typeof extracted.checksum === "string" ? extracted.checksum.slice(0, 12) : null,
    warnings,
    extractedCandidateCount: rawCandidates.length,
    measurementStatus: typeof measurements.status === "string" ? measurements.status : null,
    ocrError: typeof ocr.error === "string" ? ocr.error.slice(0, 200) : null,
    unverifiedSamples,
  };
}

async function checkLegacyModules(auth, orgId, projectId) {
  const results = await Promise.all([
    restSelect(auth, "takeoff_items", { select: "id", project_id: "eq." + projectId, limit: "1" }),
    restSelect(auth, "boqs", { select: "id", project_id: "eq." + projectId, limit: "1" }),
    restSelect(auth, "measurement_review_events", {
      select: "id",
      org_id: "eq." + orgId,
      limit: "1",
    }),
    restSelect(auth, "procurement_items", {
      select: "id",
      project_id: "eq." + projectId,
      limit: "1",
    }),
    restSelect(auth, "receivable_lines", { select: "id", limit: "1" }),
  ]);

  const takeoff = results[0];
  const boq = results[1];
  const reviews = results[2];
  const procurement = results[3];
  const invoiceLines = results[4];

  function reasonFor(res, label, checkFn) {
    if (!res.error) return null;
    if (checkFn(res.error)) {
      return label + " storage is not provisioned in the connected database.";
    }
    return label + " data could not be read due to a permission or network error.";
  }

  return {
    availability: {
      takeoff: !takeoff.error,
      boq: !boq.error,
      measurementReviews: !reviews.error,
      procurementWorkflows: !procurement.error,
      invoiceDraftLines: !invoiceLines.error,
    },
    reasons: {
      takeoff: reasonFor(takeoff, "Takeoff", isMissingWorkflowStorage),
      boq: reasonFor(boq, "BOQ", isMissingWorkflowStorage),
      measurementReviews: reasonFor(reviews, "Measurement review", isMissingWorkflowStorage),
      procurementWorkflows: reasonFor(
        procurement,
        "Procurement workflow",
        isMissingWorkflowStorage,
      ),
      invoiceDraftLines: reasonFor(
        invoiceLines,
        "Invoice draft lines",
        isMissingInvoiceDraftSchema,
      ),
    },
  };
}

async function loadProjectContext(auth, projectId) {
  const projectRes = await restSelect(auth, "projects", {
    select: "id,org_id,code,name,location,status,currency,original_budget,contract_value",
    id: "eq." + projectId,
    limit: "1",
  });

  if (projectRes.error) {
    console.error(
      "Assistant project lookup failed",
      projectRes.error.code,
      projectRes.error.message,
    );
    throw new AssistantHttpError(502, "Could not load project context.");
  }

  const project = projectRes.data[0];
  if (!project) {
    throw new AssistantHttpError(404, "Project not found or not accessible.");
  }

  const results = await Promise.all([
    restSelect(auth, "expenses", {
      select:
        "id,project_id,category_id,supplier_id,purchase_order_id,currency,total_amount,transaction_date,status,approval_status,needs_review",
      project_id: "eq." + project.id,
    }),
    restSelect(auth, "purchase_orders", {
      select: "id,project_id,currency,total_amount,status,order_date",
      project_id: "eq." + project.id,
    }),
    restSelect(auth, "budget_revisions", {
      select: "project_id,amount_delta,status",
      project_id: "eq." + project.id,
    }),
    restSelect(auth, "receivables", {
      select: "id,project_id,currency,total_amount,status",
      project_id: "eq." + project.id,
    }),
    restSelect(auth, "payments", {
      select: "expense_id,receivable_id,project_id,currency,amount,direction",
      project_id: "eq." + project.id,
    }),
    restSelect(auth, "exchange_rates", {
      select: "*",
      org_id: "eq." + project.org_id,
    }),
    restSelect(auth, "documents", {
      select: "file_name,mime_type,status,extracted_data,extraction_issues",
      org_id: "eq." + project.org_id,
      project_id: "eq." + project.id,
      kind: "eq.drawing",
      order: "created_at.desc",
      limit: String(MAX_CONTEXT_DOCUMENTS + 1),
    }),
    checkLegacyModules(auth, project.org_id, project.id),
  ]);

  for (let i = 0; i < 7; i += 1) {
    if (results[i].error) {
      console.error(
        "Assistant context query failed",
        results[i].error.code,
        results[i].error.message,
      );
      throw new AssistantHttpError(502, "Could not load complete project context.");
    }
  }

  const expenses = results[0].data;
  const purchaseOrders = results[1].data;
  const budgetRevisions = results[2].data;
  const receivables = results[3].data;
  const payments = results[4].data;
  const exchangeRates = results[5].data;
  const rawDocs = results[6].data;
  const modules = results[7];

  const report = buildFinancialReport({
    projects: [project],
    expenses,
    receivables,
    payments,
    purchase_orders: purchaseOrders,
    budget_revisions: budgetRevisions,
    exchange_rates: exchangeRates,
  });
  const projectReport = report.projects[0];

  const truncatedDocs = rawDocs.length > MAX_CONTEXT_DOCUMENTS;
  const shownDocs = rawDocs.slice(0, MAX_CONTEXT_DOCUMENTS).map(summarizeDocument);

  let issuedInvoices = 0;
  let draftInvoices = 0;
  for (let i = 0; i < receivables.length; i += 1) {
    if (receivables[i].status === "issued") issuedInvoices += 1;
    else if (receivables[i].status === "draft") draftInvoices += 1;
  }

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
      approvedBudget: projectReport ? projectReport.approvedBudget : null,
      actualCost: projectReport ? projectReport.actualCost : null,
      openCommitments: projectReport ? projectReport.commitments : null,
      remainingBudget: projectReport ? projectReport.remainingBudget : null,
      availableAfterCommitments: projectReport ? projectReport.availableAfterCommitments : null,
      budgetConsumptionPct: projectReport ? projectReport.budgetConsumption : null,
      projectedMargin: projectReport ? projectReport.projectedMargin : null,
      invoicedRevenueByCurrency: report.invoicedRevenue,
      receivablesByCurrency: report.receivables,
      payablesByCurrency: report.payables,
      cashInByCurrency: report.cashIn,
      cashOutByCurrency: report.cashOut,
      netCashByCurrency: report.netCash,
      expensesNeedingReviewCount: report.reviewCount,
      issues: projectReport ? projectReport.issues : [],
      recordCounts: {
        expenses: expenses.length,
        purchaseOrders: purchaseOrders.length,
        budgetRevisions: budgetRevisions.length,
        issuedInvoices,
        draftInvoices,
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

function extractSseText(payload) {
  const obj = asPlainObject(payload);
  if (!obj || !Array.isArray(obj.candidates)) return "";
  const candidate = asPlainObject(obj.candidates[0]);
  const content = candidate ? asPlainObject(candidate.content) : null;
  if (!content || !Array.isArray(content.parts)) return "";

  let text = "";
  for (let i = 0; i < content.parts.length; i += 1) {
    const part = asPlainObject(content.parts[i]);
    if (part && part.thought !== true && typeof part.text === "string") {
      text += part.text;
    }
  }
  return text;
}

function processSseLine(rawLine, controller, encoder) {
  const line = rawLine.trim();
  if (!line || line[0] === ":" || !line.startsWith("data:")) return;

  const data = line.slice("data:".length).trim();
  if (!data || data === "[DONE]") return;

  const parsed = JSON.parse(data);
  const obj = asPlainObject(parsed);
  if (obj && asPlainObject(obj.error)) {
    const errObj = asPlainObject(obj.error);
    const rawCode = errObj ? errObj.code : undefined;
    const status =
      typeof rawCode === "number" && Number.isInteger(rawCode) && rawCode >= 100 && rawCode <= 599
        ? rawCode
        : 502;
    throw new GatewayResponseError(status, new Headers(), data.slice(0, MAX_PROVIDER_ERROR_BYTES));
  }

  const chunkText = extractSseText(parsed);
  if (chunkText) {
    controller.enqueue(encoder.encode(chunkText));
  }
}

async function createStreamResponse(env, context, messages, signal, corsHeaders) {
  const apiKey = env && typeof env.GEMINI_API_KEY === "string" ? env.GEMINI_API_KEY.trim() : "";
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

  const contents = buildGeminiContents(messages);
  if (contents.length === 0) {
    throw new AssistantHttpError(400, "Enter a message.");
  }

  let upstream;
  try {
    upstream = await fetch(GEMINI_STREAM_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: buildSystemPrompt(context) }],
        },
        contents,
        generationConfig: {
          maxOutputTokens: MAX_OUTPUT_TOKENS,
          thinkingConfig: { thinkingLevel: "LOW" },
        },
      }),
      signal,
    });
  } catch (error) {
    logProviderFailure("request", error);
    throw error;
  }

  if (!upstream.ok) {
    let errorBody = "";
    try {
      errorBody = (await upstream.text()).slice(0, MAX_PROVIDER_ERROR_BYTES);
    } catch {
      errorBody = "";
    }
    const providerError = new GatewayResponseError(upstream.status, upstream.headers, errorBody);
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
  const stream = new ReadableStream({
    async start(controller) {
      const reader = upstreamBody.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      try {
        while (true) {
          if (signal && signal.aborted) break;
          const step = await reader.read();
          if (step.done) break;
          buffer += decoder.decode(step.value, { stream: true });
          let newlineIndex = buffer.indexOf("\n");
          while (newlineIndex !== -1) {
            const line = buffer.slice(0, newlineIndex);
            buffer = buffer.slice(newlineIndex + 1);
            processSseLine(line, controller, encoder);
            newlineIndex = buffer.indexOf("\n");
          }
        }
        buffer += decoder.decode();
        if (buffer.trim() && !(signal && signal.aborted)) {
          processSseLine(buffer, controller, encoder);
        }
        controller.close();
      } catch (error) {
        if (!(signal && signal.aborted)) {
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

  const headers = withSecurityHeaders(corsHeaders);
  headers.set("Content-Type", "text/plain; charset=utf-8");
  return new Response(stream, { status: 200, headers });
}

// ===== Worker entrypoint =====

async function handleRequest(request, env) {
  const cors = resolveCors(request, env);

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
    return jsonError(405, "Method not allowed.", cors.headers, { Allow: CORS_ALLOWED_METHODS });
  }

  const contentType = request.headers.get("content-type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return jsonError(415, "Send a JSON request body.", cors.headers);
  }

  let auth;
  try {
    auth = await authenticateRequest(request, env);
  } catch (error) {
    const classified = classifyError(error);
    return jsonError(classified.status, classified.message, cors.headers);
  }

  const bodyResult = await readBoundedBody(request, MAX_REQUEST_BODY_BYTES);
  if (!bodyResult.ok) {
    return jsonError(bodyResult.status, bodyResult.message, cors.headers);
  }

  let rawPayload;
  try {
    rawPayload = JSON.parse(bodyResult.text);
  } catch {
    return jsonError(400, "Invalid JSON request body.", cors.headers);
  }

  const validated = validateRequestPayload(rawPayload);
  if (!validated.ok) {
    return jsonError(400, validated.message, cors.headers);
  }

  try {
    const context = await loadProjectContext(auth, validated.projectId);
    return await createStreamResponse(
      env,
      context,
      validated.messages,
      request.signal,
      cors.headers,
    );
  } catch (error) {
    const classified = classifyError(error);
    return jsonError(classified.status, classified.message, cors.headers);
  }
}

export default {
  async fetch(request, env) {
    try {
      return await handleRequest(request, env);
    } catch (error) {
      logProviderFailure("request", error);
      const cors = resolveCors(request, env);
      return jsonError(
        502,
        "The AI assistant encountered an error. Please try again.",
        cors.headers,
      );
    }
  },
};
