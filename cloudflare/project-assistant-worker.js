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
const MAX_OUTPUT_TOKENS = 1400;
const AUTH_TIMEOUT_MS = 6000;
const CORE_DB_TIMEOUT_MS = 10000;
const OPTIONAL_DB_TIMEOUT_MS = 6000;
const GEMINI_TTFT_TIMEOUT_MS = 30000;
const MAX_CONTEXT_DOCUMENTS = 12;
const MAX_CONTEXT_OTHER_DOCUMENTS = 12;
const MAX_CANDIDATES_PER_DOCUMENT = 10;
const MAX_CONTEXT_LIST_ITEMS = 25;
const MAX_CONTEXT_BOQS = 10;
const MAX_CONTEXT_BOQ_ITEMS = 60;
const MAX_CONTEXT_TAKEOFF_ITEMS = 40;
const MAX_CONTEXT_PROCUREMENT_ITEMS = 30;
const MAX_CONTEXT_ESTIMATES = 10;
const MAX_CONTEXT_LINE_ITEMS = 40;
const MAX_DRAWING_TEXT_EXCERPT_CHARS = 600;
const MAX_DOC_DATA_EXCERPT_CHARS = 400;
const MAX_PROVIDER_ERROR_BYTES = 16384;
const MAX_TOKEN_CHARS = 4096;
const MEASUREMENT_VERSION = 2;
const REVIEW_METADATA_PREFIX = "dc-review:";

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

function isMissingBoqCostColumns(error) {
  if (!error || (error.code !== "PGRST204" && error.code !== "42703")) return false;
  const text = String(error.message || "") + " " + String(error.details || "");
  return /material_unit_rate|labor_unit_rate/i.test(text);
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
  headers.set("Access-Control-Expose-Headers", "Server-Timing");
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

function parseDecimalCents(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(trimmed);
  if (!match) return null;
  const sign = match[1] === "-" ? -BigInt(1) : BigInt(1);
  const whole = BigInt(match[2] || "0");
  const fracRaw = match[3] || "";
  const fracPadded = (fracRaw + "00").slice(0, 2);
  let cents = whole * BigInt(100) + BigInt(fracPadded);
  if (fracRaw.length > 2 && Number(fracRaw[2]) >= 5) {
    cents += BigInt(1);
  }
  return sign * cents;
}

function formatCents(cents) {
  const negative = cents < BigInt(0);
  const abs = negative ? -cents : cents;
  const whole = abs / BigInt(100);
  const frac = (abs % BigInt(100)).toString().padStart(2, "0");
  return (negative ? "-" : "") + whole.toString() + "." + frac;
}

function normalizeMatchKey(value) {
  if (typeof value !== "string") return "";
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function roundQty(value) {
  return Math.round(value * 10000) / 10000;
}

const ASSISTANT_DOMAINS = [
  "financials",
  "drawings",
  "documents",
  "takeoff",
  "boq",
  "procurement",
  "schedule",
  "labor",
];

const DOMAIN_PATTERNS = [
  {
    domain: "financials",
    regex:
      /\b(budget|cost|costs|expense|expenses|spend|spending|spent|money|profit|loss|margin|contract|revenue|invoice|invoices|receivable|receivables|payable|payables|payment|payments|cash|balance|revision|revisions|currency|fx|exchange|overrun|commit|commitment|commitments|variance)\b|ميزاني|تكلف|تكاليف|مصاريف|مصروف|انفاق|إنفاق|صرف|ربح|خسار|هامش|عقد|إيراد|ايراد|فاتور|فواتير|مستحق|دفع|دفعات|سداد|نقد|سيول|تعديل|التزام|التزامات|عجز/i,
  },
  {
    domain: "drawings",
    regex:
      /\b(drawing|drawings|pdf|dxf|ifc|plan|plans|blueprint|blueprints|cad|ocr|measurement|measurements|dimension|dimensions|scale|approve|approved|candidate|candidates|review|reviews)\b|مخطط|مخططات|رسم|رسومات|رسوم|قياس|قياسات|أبعاد|ابعاد|اعتماد|معتمد|مراجعة|هندسي/i,
  },
  {
    domain: "documents",
    regex:
      /\b(document|documents|doc|docs|file|files|spec|specs|specification|specifications|attachment|attachments|upload|uploaded|report|reports|contract)\b|مستند|مستندات|وثيق|وثائق|ملف|ملفات|مواصفات|مرفق|مرفقات|تقرير|تقارير|عقد/i,
  },
  {
    domain: "takeoff",
    regex:
      /\b(takeoff|quantity|quantities|qty|area|length|volume|count|calc|calculated|wall|walls|slab|slabs|room|rooms|opening|openings|footing|footings)\b|حصر|كميات|كمية|مساح|طول|حجم|جدار|جدران|بلاط|غرف|فتحات|قواعد/i,
  },
  {
    domain: "boq",
    regex:
      /\b(boq|bill of quantities|unit rate|unit rates|unit price|unit prices|rate|rates|tender|line item|line items)\b|جدول الكميات|المقايسة|مقايس|بند|بنود|سعر الوحدة|أسعار|اسعار/i,
  },
  {
    domain: "procurement",
    regex:
      /\b(procurement|procure|material|materials|supplier|suppliers|purchase order|purchase orders|po|pos|delivery|deliveries|deliver|rebar|steel|cement|concrete|stock|shortfall|shortage|gap|gaps|quotation|quote|quotes|estimate|estimates|catalog|vendor|vendors)\b|مشتريات|شراء|توريد|مورد|موردين|أمر شراء|امر شراء|أوامر شراء|طلب شراء|مواد|مادة|حديد|تسليح|إسمنت|اسمنت|خرسان|نقص|فجوة|تسليم|تقدير|تسعير|عرض سعر/i,
  },
  {
    domain: "schedule",
    regex:
      /\b(milestone|milestones|deadline|deadlines|schedule|delay|delayed|delays|overdue|progress|timeline|phase|phases|completion|finish|due date|on time)\b|معلم|معالم|جدول زمني|زمني|تأخير|تاخير|متأخر|موعد|مواعيد|مرحل|مراحل|إنجاز|انجاز|اكتمال/i,
  },
  {
    domain: "labor",
    regex:
      /\b(labor|labour|worker|workers|crew|crews|mason|trade|trades|wage|wages|hour|hours|payroll|timesheet|manpower)\b|عمال|عمالة|عامل|أجور|اجور|يوميات|ساعات عمل|طاقم/i,
  },
];

const BROAD_INTENT_REGEX =
  /\b(overview|summary|summarize|status|full|everything|all|overall|health|audit|complete|entire|whole|risk|risks|issue|issues|problem|problems|missing|unavailable|recommendation|recommendations|next step|next steps|priorities|priority|what should i do)\b|ملخص|لخص|حالة|وضع|شامل|كل شيء|كامل|صحة|مخاطر|مشاكل|مشكلة|أولويات|اولويات|توصيات|ماذا أفعل|ماذا افعل|الخطوة|الخطوات|ناقص|غير متوفر|مفقود/i;

const SHORT_FOLLOWUP_REGEX =
  /^(why|details|more|explain|expand|and\??|continue|elaborate|what about that|tell me more|how)[?!.\s]*$|(تفاصيل|لماذا|ليش|وضح|اشرح|أكثر|اكثر|تابع|كمل)/i;

const COMPARE_INTENT_REGEX =
  /\b(compare|comparison|versus|vs|difference|diff|mismatch|discrepancy|reconcil)\b|مقارن|فرق|تعارض|مطابق|تباين/i;

function selectAssistantDomains(messages) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { broad: true, domains: ASSISTANT_DOMAINS.slice(), includeDocumentExtraction: true };
  }

  let targetText = "";
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg && msg.role === "user" && typeof msg.content === "string") {
      targetText = msg.content.trim();
      if (targetText.length <= 28 && SHORT_FOLLOWUP_REGEX.test(targetText)) {
        for (let j = i - 1; j >= 0; j -= 1) {
          const prev = messages[j];
          if (prev && prev.role === "user" && typeof prev.content === "string") {
            targetText = prev.content.trim() + " " + targetText;
            break;
          }
        }
      }
      break;
    }
  }

  if (!targetText || BROAD_INTENT_REGEX.test(targetText)) {
    return { broad: true, domains: ASSISTANT_DOMAINS.slice(), includeDocumentExtraction: true };
  }

  const matched = new Set();
  for (let i = 0; i < DOMAIN_PATTERNS.length; i += 1) {
    if (DOMAIN_PATTERNS[i].regex.test(targetText)) {
      matched.add(DOMAIN_PATTERNS[i].domain);
    }
  }

  if (matched.size === 0) {
    return { broad: true, domains: ASSISTANT_DOMAINS.slice(), includeDocumentExtraction: true };
  }

  const isCompare = COMPARE_INTENT_REGEX.test(targetText);
  if (matched.has("takeoff")) {
    matched.add("drawings");
    if (isCompare) matched.add("boq");
  }
  if (matched.has("boq") && isCompare) {
    matched.add("takeoff");
    matched.add("drawings");
  }
  if (matched.has("procurement")) {
    matched.add("boq");
    matched.add("financials");
  }
  if (matched.has("labor") && isCompare) {
    matched.add("financials");
  }

  const domains = ASSISTANT_DOMAINS.filter(function (d) {
    return matched.has(d);
  });
  const includeDocumentExtraction =
    matched.has("drawings") || matched.has("documents") || matched.has("takeoff");

  return { broad: false, domains, includeDocumentExtraction };
}

function compactArrayRecord(value) {
  if (Array.isArray(value)) {
    return value.map(compactArrayRecord);
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  const out = {};
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    const v = value[key];
    if (v === null || v === undefined) continue;
    if (Array.isArray(v) && v.length === 0) continue;
    out[key] = typeof v === "object" ? compactArrayRecord(v) : v;
  }
  return out;
}

function compactContextForPrompt(context) {
  const details = context.financials.details || null;
  const result = {};
  if (context.loadedDomains) result.loadedDomains = context.loadedDomains;
  result.project = Object.assign({}, context.project);
  if (Array.isArray(context.project.milestones)) {
    result.project.milestones = compactArrayRecord(context.project.milestones);
  }
  if (Array.isArray(context.project.budgetLines)) {
    result.project.budgetLines = compactArrayRecord(context.project.budgetLines);
  }
  result.financials = Object.assign({}, context.financials);
  if (details) {
    result.financials.details = {
      truncated: details.truncated,
      expenses: compactArrayRecord(details.expenses),
      expenseLines: compactArrayRecord(details.expenseLines),
      purchaseOrders: compactArrayRecord(details.purchaseOrders),
      invoices: compactArrayRecord(details.invoices),
      invoiceLines: compactArrayRecord(details.invoiceLines),
      budgetRevisions: compactArrayRecord(details.budgetRevisions),
      payments: compactArrayRecord(details.payments),
      laborEntries: compactArrayRecord(details.laborEntries),
    };
  }
  result.drawings = {
    totalShown: context.drawings.totalShown,
    truncated: context.drawings.truncated,
    items: compactArrayRecord(context.drawings.items),
  };
  if (context.otherDocuments) {
    result.otherDocuments = {
      totalShown: context.otherDocuments.totalShown,
      truncated: context.otherDocuments.truncated,
      items: compactArrayRecord(context.otherDocuments.items),
    };
  }
  if (context.takeoff) {
    result.takeoff = {
      available: context.takeoff.available,
      unavailableReason: context.takeoff.unavailableReason,
      totalItems: context.takeoff.totalItems,
      truncated: context.takeoff.truncated,
      items: compactArrayRecord(context.takeoff.items),
    };
  }
  if (context.boq) {
    result.boq = {
      available: context.boq.available,
      costRatesAvailable: context.boq.costRatesAvailable,
      unavailableReason: context.boq.unavailableReason,
      totalDocuments: context.boq.totalDocuments,
      truncatedDocuments: context.boq.truncatedDocuments,
      truncatedItems: context.boq.truncatedItems,
      documents: compactArrayRecord(context.boq.documents),
      items: compactArrayRecord(context.boq.items),
    };
  }
  if (context.procurement) {
    result.procurement = {
      workflowsAvailable: context.procurement.workflowsAvailable,
      unavailableReason: context.procurement.unavailableReason,
      suppliers: compactArrayRecord(context.procurement.suppliers),
      items: compactArrayRecord(context.procurement.items),
      purchaseEstimates: compactArrayRecord(context.procurement.purchaseEstimates),
      priceCatalog: compactArrayRecord(context.procurement.priceCatalog),
    };
  }
  result.moduleAvailability = context.moduleAvailability;
  result.unavailableReason = context.unavailableReason;
  if (context.advisorChecks) result.advisorChecks = context.advisorChecks;
  result.dataRules = context.dataRules;
  return result;
}

function buildAdvisorChecks(context, todayIsoArg) {
  const todayIso =
    typeof todayIsoArg === "string" && todayIsoArg
      ? todayIsoArg
      : new Date().toISOString().slice(0, 10);
  const details = context.financials.details || null;
  const zero = BigInt(0);
  const financialsLoaded =
    !Array.isArray(context.loadedDomains) || context.loadedDomains.indexOf("financials") !== -1;

  const approvedBudgetCents = parseDecimalCents(context.financials.approvedBudget);
  const actualCostCents = parseDecimalCents(context.financials.actualCost);
  const remainingCents = parseDecimalCents(context.financials.remainingBudget);
  const availableAfterCommitmentsCents = parseDecimalCents(
    context.financials.availableAfterCommitments,
  );

  let varianceStatus = "insufficient_data";
  if (financialsLoaded) {
    if (remainingCents !== null && remainingCents < zero) {
      varianceStatus = "over_budget";
    } else if (availableAfterCommitmentsCents !== null && availableAfterCommitmentsCents < zero) {
      varianceStatus = "over_committed";
    } else if (approvedBudgetCents !== null && actualCostCents !== null) {
      varianceStatus = "within_budget";
    }
  }

  let plannedTotalCents = null;
  const budgetLines = Array.isArray(context.project.budgetLines) ? context.project.budgetLines : [];
  if (budgetLines.length > 0) {
    let sum = zero;
    let sawValid = false;
    for (let i = 0; i < budgetLines.length; i += 1) {
      const parsed = parseDecimalCents(budgetLines[i].plannedAmount);
      if (parsed !== null) {
        sum += parsed;
        sawValid = true;
      }
    }
    if (sawValid) plannedTotalCents = sum;
  }
  const plannedLinesVsApprovedDiff =
    plannedTotalCents !== null &&
    approvedBudgetCents !== null &&
    plannedTotalCents !== approvedBudgetCents
      ? formatCents(plannedTotalCents - approvedBudgetCents)
      : null;

  const draftTotalsMap = new Map();
  const issuedTotalsMap = new Map();
  const overdueIssuedRefs = [];
  let voidCountInLoaded = 0;
  let boqLinkedCount = 0;

  const invoices = details && Array.isArray(details.invoices) ? details.invoices : [];
  for (let i = 0; i < invoices.length; i += 1) {
    const inv = invoices[i];
    if (inv.sourceBoqId) boqLinkedCount += 1;
    const amt = parseDecimalCents(inv.totalAmount);
    if (inv.status === "draft") {
      if (amt !== null) {
        draftTotalsMap.set(inv.currency, (draftTotalsMap.get(inv.currency) || zero) + amt);
      }
    } else if (inv.status === "issued") {
      if (amt !== null) {
        issuedTotalsMap.set(inv.currency, (issuedTotalsMap.get(inv.currency) || zero) + amt);
      }
      if (inv.dueDate && inv.dueDate < todayIso && overdueIssuedRefs.length < 5) {
        overdueIssuedRefs.push(inv.reference + " (due " + inv.dueDate + ")");
      }
    } else if (inv.status === "void") {
      voidCountInLoaded += 1;
    }
  }

  const draftTotalsByCurrency = {};
  draftTotalsMap.forEach(function (cents, currency) {
    draftTotalsByCurrency[currency] = formatCents(cents);
  });
  const issuedTotalsByCurrency = {};
  issuedTotalsMap.forEach(function (cents, currency) {
    issuedTotalsByCurrency[currency] = formatCents(cents);
  });

  const boqObj = context.boq || null;
  const takeoffObj = context.takeoff || null;
  const boqAvailable = Boolean(boqObj && boqObj.available);
  const takeoffAvailable = Boolean(takeoffObj && takeoffObj.available);
  const boqItems = boqAvailable && Array.isArray(boqObj.items) ? boqObj.items : [];
  const takeoffItems = takeoffAvailable && Array.isArray(takeoffObj.items) ? takeoffObj.items : [];

  const takeoffByKey = new Map();
  for (let i = 0; i < takeoffItems.length; i += 1) {
    const item = takeoffItems[i];
    const unitKey = normalizeMatchKey(item.unit);
    const nameKey = normalizeMatchKey(item.name);
    const key = nameKey + "::" + unitKey;
    if (unitKey && nameKey && !takeoffByKey.has(key)) {
      takeoffByKey.set(key, item);
    }
  }

  const exactMatches = [];
  if (boqAvailable && takeoffAvailable) {
    for (let i = 0; i < boqItems.length; i += 1) {
      if (exactMatches.length >= 8) break;
      const boqItem = boqItems[i];
      const unitKey = normalizeMatchKey(boqItem.unit);
      if (!unitKey) continue;
      const descKey = normalizeMatchKey(boqItem.description);
      const secKey = normalizeMatchKey(boqItem.section);
      const match =
        (descKey ? takeoffByKey.get(descKey + "::" + unitKey) : undefined) ||
        (secKey ? takeoffByKey.get(secKey + "::" + unitKey) : undefined);
      if (!match) continue;
      const boqQty =
        boqItem.quantity !== null && boqItem.quantity !== undefined
          ? boqItem.quantity
          : boqItem.calculatedQuantity;
      const takeoffQty = match.quantity;
      const diff =
        typeof boqQty === "number" &&
        Number.isFinite(boqQty) &&
        typeof takeoffQty === "number" &&
        Number.isFinite(takeoffQty)
          ? roundQty(boqQty - takeoffQty)
          : null;
      const bothVerified =
        boqItem.boqStatus === "issued" && match.quantityStatus === "approved_derived";
      exactMatches.push({
        boqTitle: boqItem.boqTitle,
        itemNumber: boqItem.itemNumber,
        boqStatus: boqItem.boqStatus,
        boqQuantity: typeof boqQty === "number" && Number.isFinite(boqQty) ? boqQty : null,
        takeoffName: match.name,
        takeoffQuantity:
          typeof takeoffQty === "number" && Number.isFinite(takeoffQty) ? takeoffQty : null,
        takeoffQuantityStatus: match.quantityStatus,
        unit: boqItem.unit || match.unit,
        boqMinusTakeoff: diff,
        verificationStatus: bothVerified
          ? "boq_issued_takeoff_approved"
          : "contains_draft_or_unverified",
      });
    }
  }

  let draftPoCount = 0;
  let openPoCount = 0;
  let closedOrCancelledPoCount = 0;
  const poList = details && Array.isArray(details.purchaseOrders) ? details.purchaseOrders : [];
  for (let i = 0; i < poList.length; i += 1) {
    const status = poList[i].status;
    if (status === "draft") draftPoCount += 1;
    else if (status === "issued" || status === "partially_invoiced") openPoCount += 1;
    else closedOrCancelledPoCount += 1;
  }

  const procObj = context.procurement || null;
  const procItems = procObj && Array.isArray(procObj.items) ? procObj.items : [];
  const shortfallItems = [];
  for (let i = 0; i < procItems.length; i += 1) {
    if (shortfallItems.length >= 8) break;
    const item = procItems[i];
    const covered = item.deliveredQuantity + item.plannedDeliveryQuantity;
    const shortfall = roundQty(item.requiredQuantity - covered);
    if (shortfall > 0) {
      shortfallItems.push({
        materialName: item.materialName,
        requiredQuantity: item.requiredQuantity,
        deliveredQuantity: item.deliveredQuantity,
        plannedDeliveryQuantity: item.plannedDeliveryQuantity,
        shortfall,
        unit: item.unit,
        boqReference: item.boqReference,
        status: item.status,
        priority: item.priority,
      });
    }
  }

  const expList = details && Array.isArray(details.expenses) ? details.expenses : [];
  let unapprovedOrDraftExpenseCountInLoaded = 0;
  for (let i = 0; i < expList.length; i += 1) {
    if (!expList[i].isActualCost && expList[i].status !== "void") {
      unapprovedOrDraftExpenseCountInLoaded += 1;
    }
  }

  const revList = details && Array.isArray(details.budgetRevisions) ? details.budgetRevisions : [];
  let pendingBudgetRevisionsCountInLoaded = 0;
  for (let i = 0; i < revList.length; i += 1) {
    if (revList[i].status === "pending") {
      pendingBudgetRevisionsCountInLoaded += 1;
    }
  }

  const milestones = Array.isArray(context.project.milestones) ? context.project.milestones : [];
  const unverifiedOverdueMilestones = [];
  for (let i = 0; i < milestones.length; i += 1) {
    const m = milestones[i];
    if (
      !m.verified &&
      !m.completedAt &&
      m.dueDate &&
      m.dueDate < todayIso &&
      unverifiedOverdueMilestones.length < 5
    ) {
      unverifiedOverdueMilestones.push(m.title + " (due " + m.dueDate + ")");
    }
  }

  const drawingItems = Array.isArray(context.drawings.items) ? context.drawings.items : [];
  let drawingsWithPendingOrUnreviewedCandidates = 0;
  for (let i = 0; i < drawingItems.length; i += 1) {
    const d = drawingItems[i];
    if (
      (d.reviewTotals && d.reviewTotals.pending > 0) ||
      (!d.reviewTotals && d.extractedCandidateCount > 0)
    ) {
      drawingsWithPendingOrUnreviewedCandidates += 1;
    }
  }

  let manualTakeoffItemsCount = 0;
  let unavailableTakeoffCalcCount = 0;
  for (let i = 0; i < takeoffItems.length; i += 1) {
    if (takeoffItems[i].quantityStatus === "manual_unverified_source") {
      manualTakeoffItemsCount += 1;
    } else if (takeoffItems[i].quantityStatus === "calculation_unavailable") {
      unavailableTakeoffCalcCount += 1;
    }
  }

  const boqDocs = boqObj && Array.isArray(boqObj.documents) ? boqObj.documents : [];
  let draftBoqCount = 0;
  let issuedBoqCount = 0;
  for (let i = 0; i < boqDocs.length; i += 1) {
    if (boqDocs[i].status === "draft") draftBoqCount += 1;
    else if (boqDocs[i].status === "issued") issuedBoqCount += 1;
  }

  const truncatedSections = [];
  if (context.drawings.truncated) truncatedSections.push("drawings");
  if (context.otherDocuments && context.otherDocuments.truncated) {
    truncatedSections.push("otherDocuments");
  }
  if (takeoffObj && takeoffObj.truncated) truncatedSections.push("takeoff.items");
  if (boqObj && boqObj.truncatedDocuments) truncatedSections.push("boq.documents");
  if (boqObj && boqObj.truncatedItems) truncatedSections.push("boq.items");
  if (details && details.truncated) {
    if (details.truncated.expenses) truncatedSections.push("financials.expenses");
    if (details.truncated.purchaseOrders) truncatedSections.push("financials.purchaseOrders");
    if (details.truncated.invoices) truncatedSections.push("financials.invoices");
    if (details.truncated.budgetRevisions) truncatedSections.push("financials.budgetRevisions");
    if (details.truncated.payments) truncatedSections.push("financials.payments");
    if (details.truncated.laborEntries) truncatedSections.push("financials.laborEntries");
    if (details.truncated.expenseLines) truncatedSections.push("financials.expenseLines");
    if (details.truncated.invoiceLines) truncatedSections.push("financials.invoiceLines");
  }

  const unavailableReason = context.unavailableReason || {};
  return {
    budgetVsActual: {
      currency: context.project.currency,
      approvedBudget: context.financials.approvedBudget,
      actualCost: context.financials.actualCost,
      openCommitments: context.financials.openCommitments,
      remainingBudget: context.financials.remainingBudget,
      availableAfterCommitments: context.financials.availableAfterCommitments,
      budgetConsumptionPct: context.financials.budgetConsumptionPct,
      varianceStatus,
      plannedBudgetLinesTotal: plannedTotalCents !== null ? formatCents(plannedTotalCents) : null,
      plannedLinesVsApprovedDiff,
    },
    invoicesAndReceivables: {
      draftCount: context.financials.recordCounts.draftInvoices,
      issuedCount: context.financials.recordCounts.issuedInvoices,
      voidCountInLoaded,
      draftTotalsByCurrency,
      issuedTotalsByCurrency,
      overdueIssuedRefs,
      boqLinkedCount,
      truncated: Boolean(details && details.truncated && details.truncated.invoices),
    },
    boqVsTakeoff: {
      comparable: boqAvailable && takeoffAvailable,
      unavailableReason: !boqAvailable
        ? (boqObj && boqObj.unavailableReason) || unavailableReason.boq || null
        : !takeoffAvailable
          ? (takeoffObj && takeoffObj.unavailableReason) || unavailableReason.takeoff || null
          : null,
      boqItemCount: boqItems.length,
      takeoffItemCount: takeoffItems.length,
      truncated: Boolean(
        (boqObj && boqObj.truncatedItems) || (takeoffObj && takeoffObj.truncated),
      ),
      matchRule:
        "Exact normalized name and unit only; differently named items require manual comparison.",
      exactMatches,
    },
    procurementGaps: {
      workflowsAvailable: Boolean(procObj && procObj.workflowsAvailable),
      boqAvailable,
      draftPoCount,
      openPoCount,
      closedOrCancelledPoCount,
      poCountTotal: context.financials.recordCounts.purchaseOrders,
      expenseLinesCount:
        details && Array.isArray(details.expenseLines) ? details.expenseLines.length : 0,
      poTruncated: Boolean(details && details.truncated && details.truncated.purchaseOrders),
      shortfallItems,
      verificationLimitation:
        "PO line-item breakdowns are not in context; exact BOQ-to-PO material reconciliation cannot be verified automatically.",
    },
    verificationAndRisks: {
      expensesNeedingReviewCount: context.financials.expensesNeedingReviewCount,
      unapprovedOrDraftExpenseCountInLoaded,
      pendingBudgetRevisionsCountInLoaded,
      unverifiedOverdueMilestones,
      drawingsWithPendingOrUnreviewedCandidates,
      manualTakeoffItemsCount,
      unavailableTakeoffCalcCount,
      draftBoqCount,
      issuedBoqCount,
      financialIssuesCount: Array.isArray(context.financials.issues)
        ? context.financials.issues.length
        : 0,
      truncatedSections,
    },
    profitabilityGuard: (function () {
      if (!financialsLoaded) {
        return {
          financialsLoaded: false,
          hasZeroRecordedExpenses: false,
          profitDeterminable: false,
          reason:
            "Financial records were not loaded for this question; do not treat missing values as zero or estimate profit.",
        };
      }
      const hasZeroRecordedExpenses =
        context.financials.recordCounts.expenses === 0 &&
        (actualCostCents === null || actualCostCents === zero);
      if (hasZeroRecordedExpenses) {
        return {
          financialsLoaded: true,
          hasZeroRecordedExpenses: true,
          profitDeterminable: false,
          reason:
            "Zero approved expenses are recorded yet. Remaining budget, contract value, invoiced revenue, and zero actual costs are NOT profit or expected profit.",
        };
      }
      if (actualCostCents === null || approvedBudgetCents === null) {
        return {
          financialsLoaded: true,
          hasZeroRecordedExpenses: false,
          profitDeterminable: false,
          reason:
            "Verified budget or actual cost figures are unavailable; do not calculate or imply expected profit.",
        };
      }
      return {
        financialsLoaded: true,
        hasZeroRecordedExpenses: false,
        profitDeterminable: false,
        reason:
          "Verified total cost-to-complete and recognized revenue estimates are not present in context; do not declare expected profit or margin.",
      };
    })(),
  };
}

function buildSystemPrompt(context) {
  const enriched = context.advisorChecks
    ? context
    : Object.assign({}, context, { advisorChecks: buildAdvisorChecks(context) });
  const payload = compactContextForPrompt(enriched);

  return [
    "You are the read-only AI Digital Contractor Project Advisor for a single construction project.",
    "Write like a senior commercial/construction manager: lead with the single most important business decision, business impact, and priorities—never dump data.",
    "",
    "RESPONSE STRUCTURE & LENGTH:",
    "- Always lead with a direct executive conclusion in no more than 2 sentences.",
    "- For broad project questions (overview, status, health, risks, priorities), use this exact structure and default to approximately 120–180 Arabic words (similarly concise in English) unless the user explicitly requests full detail:",
    "  1. التقييم العام / Overall assessment (brief executive conclusion, max 2 sentences; no stat dump).",
    "  2. أهم النتائج الحرجة / Critical findings (up to 3 items, ranked strictly by contractor impact; explain why each matters—cash flow, overrun, delay, rework, or claim risk—without repeating figures already stated).",
    "  3. الإجراءات الموصى بها / Recommended actions (up to 3 practical, prioritized steps; end with one concrete immediate next step).",
    "- For narrow questions, answer in max 2 sentences plus only the minimum supporting findings/actions needed.",
    "- Always finish every sentence and section cleanly. Never leave a sentence or section incomplete.",
    "",
    "FINANCIAL ACCURACY & ZERO-VS-MISSING RULES:",
    "1. Clearly separate available budget (الميزانية المتاحة), contract revenue/value (إيرادات/قيمة العقد), and actual profit (الربح الفعلي). Never call remaining budget, contract value, invoiced revenue, draft invoices, or zero recorded actual costs (تكاليف فعلية مسجلة صفر) profit or expected profit (ربح / ربح متوقع).",
    "2. Never calculate or imply expected profit or margin without sufficient verified revenue AND verified total cost estimates (always respect advisorChecks.profitabilityGuard).",
    "3. Distinguish clearly between: (a) zero recorded transactions (module loaded, 0 entries recorded so far—often unentered costs, NOT profit), (b) unavailable/unprovisioned modules, and (c) unloaded domains skipped for a narrow question. Never treat missing or unloaded data as 0.",
    "4. Never confuse budget, contract value, invoiced revenue, draft invoices, actual costs, open commitments, cash flow, and profit/loss.",
    "",
    "TONE, TERMINOLOGY & SOURCES:",
    "1. Match the user's language naturally (Arabic or English) using professional construction terminology (e.g., الميزانية المعتمدة، التكاليف الفعلية المسجلة، الالتزامات المفتوحة، جدول الكميات، حصر الكميات، المستحقات المفوترة).",
    "2. Do NOT use database field names, table names, raw status codes (e.g., within_budget, insufficient_data, requires_verification, needs_review, PGRST codes), or internal implementation tags (like [Advisor Checks] or [Unavailable Module]) in normal answers.",
    "3. Mention technical details and concise human-readable source references (e.g., اسم المخطط أو رقم الفاتورة أو جدول الكميات أو التقرير المالي) ONLY when they help verify an important claim.",
    "4. Explain the business implication of important discrepancies instead of merely repeating numbers across sections.",
    "5. Rank issues by actual importance to the contractor (cash/budget exposure, schedule/delay risk, unverified quantities/rework risk, missing records).",
    "6. Ask AT MOST ONE focused clarification question, and ONLY when essential information is missing.",
    "7. End with one concrete next step the contractor can take immediately.",
    "",
    "STRICT GROUNDING & READ-ONLY RULES:",
    "1. Rely ONLY on the structured Project Context JSON below. Never invent numbers, dates, specs, drawings, documents, materials, quantities, or sources.",
    "2. You are strictly read-only. Never claim to have created, edited, approved, issued, saved, or deleted any record.",
    "3. Reflect data certainty accurately: approved/recorded figures vs unapproved/pending/draft items (pending expenses, draft invoices, draft BOQs, pending revisions, unverified drawings/milestones, manual takeoff) vs indicative estimates (BOQ rates, planned budget allocations, purchase estimates, price catalog—NOT supplier quotations or actual costs) vs unavailable/incomplete/truncated data.",
    "4. Check moduleAvailability before concluding about takeoff, BOQ, measurement reviews, procurement workflows, or invoice draft lines. Suppliers, purchase orders, and expense lines remain real records even when procurement workflows are unavailable.",
    "",
    "PROJECT CONTEXT JSON:",
    JSON.stringify(payload),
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

async function fetchWithTimeout(url, init, timeoutMs, parentSignal) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(function () {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let onParentAbort = null;
  if (parentSignal) {
    if (parentSignal.aborted) {
      clearTimeout(timer);
      controller.abort();
    } else {
      onParentAbort = function () {
        controller.abort();
      };
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  }

  try {
    const response = await fetch(url, Object.assign({}, init, { signal: controller.signal }));
    return response;
  } catch (error) {
    if (timedOut) {
      const timeoutErr = new Error("Request timed out");
      timeoutErr.name = "TimeoutError";
      throw timeoutErr;
    }
    throw error;
  } finally {
    clearTimeout(timer);
    if (parentSignal && onParentAbort) {
      parentSignal.removeEventListener("abort", onParentAbort);
    }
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
    authRes = await fetchWithTimeout(
      supabaseUrl + "/auth/v1/user",
      {
        method: "GET",
        headers: {
          apikey: supabaseKey,
          Authorization: "Bearer " + token,
          Accept: "application/json",
        },
      },
      AUTH_TIMEOUT_MS,
      request.signal,
    );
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

async function restSelect(auth, table, params, timeoutMs) {
  const search = new URLSearchParams(params);
  const url = auth.supabaseUrl + "/rest/v1/" + encodeURIComponent(table) + "?" + search.toString();

  let response;
  try {
    response = await fetchWithTimeout(
      url,
      {
        method: "GET",
        headers: {
          apikey: auth.supabaseKey,
          Authorization: "Bearer " + auth.token,
          Accept: "application/json",
        },
      },
      typeof timeoutMs === "number" ? timeoutMs : CORE_DB_TIMEOUT_MS,
    );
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

function clipText(value, max) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > max ? trimmed.slice(0, max) + "…" : trimmed;
}

function moneyStr(value) {
  if (value === null || value === undefined || value === "") return "0.00";
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) ? num.toFixed(2) : String(value);
}

function inFilter(ids) {
  return "in.(" + ids.join(",") + ")";
}

function summarizeExtractedOtherDoc(value) {
  if (value === null || value === undefined) return null;
  try {
    const serialized = JSON.stringify(value);
    if (!serialized || serialized === "{}" || serialized === "[]") return null;
    return serialized.length > MAX_DOC_DATA_EXCERPT_CHARS
      ? serialized.slice(0, MAX_DOC_DATA_EXCERPT_CHARS) + "…"
      : serialized;
  } catch {
    return null;
  }
}

function summarizeCad(inspection) {
  const cad = asRecord(inspection.cad);
  if (Object.keys(cad).length === 0) return null;
  const rawLayers = Array.isArray(cad.layers) ? cad.layers : [];
  const layers = [];
  for (let i = 0; i < rawLayers.length && layers.length < 20; i += 1) {
    if (typeof rawLayers[i] === "string") layers.push(rawLayers[i]);
  }
  const entities = Array.isArray(cad.entities) ? cad.entities : [];
  const dimensions = Array.isArray(cad.dimensions) ? cad.dimensions : [];
  const dimensionSamples = [];
  for (let i = 0; i < dimensions.length && dimensionSamples.length < 10; i += 1) {
    const dim = dimensions[i];
    if (!dim || typeof dim !== "object" || Array.isArray(dim)) continue;
    dimensionSamples.push({
      layer: typeof dim.layer === "string" ? dim.layer.slice(0, 48) : "",
      text: typeof dim.text === "string" ? dim.text.slice(0, 80) : "",
      value: typeof dim.value === "number" && Number.isFinite(dim.value) ? dim.value : null,
    });
  }
  return {
    units: typeof cad.units === "string" ? cad.units : null,
    layers,
    entityCount: entities.length,
    dimensionCount: dimensions.length,
    truncated: cad.truncated === true,
    dimensionSamples,
  };
}

function summarizeDrawingTextExcerpt(inspection) {
  const pages = Array.isArray(inspection.pages) ? inspection.pages : [];
  const parts = [];
  let length = 0;
  for (let i = 0; i < pages.length && i < 2; i += 1) {
    const page = pages[i];
    if (!page || typeof page !== "object" || Array.isArray(page)) continue;
    const textItems = Array.isArray(page.textItems) ? page.textItems : [];
    const tokens = [];
    for (let j = 0; j < textItems.length; j += 1) {
      const item = textItems[j];
      if (item && typeof item === "object" && typeof item.text === "string") {
        tokens.push(item.text);
      }
    }
    const pageText = tokens.join(" ").replace(/\s+/g, " ").trim();
    if (!pageText) continue;
    const prefix = "p." + (typeof page.page === "number" ? String(page.page) : "?") + ": ";
    const remaining = MAX_DRAWING_TEXT_EXCERPT_CHARS - length;
    if (remaining <= prefix.length) break;
    const slice = pageText.slice(0, remaining - prefix.length);
    parts.push(prefix + slice + (pageText.length > slice.length ? "…" : ""));
    length += prefix.length + slice.length + 3;
  }
  return parts.length > 0 ? parts.join(" | ") : null;
}

const VALID_REVIEW_UNITS = new Set([
  "mm",
  "cm",
  "m",
  "ft",
  "in",
  "mm2",
  "cm2",
  "m2",
  "ft2",
  "in2",
  "mm3",
  "cm3",
  "m3",
  "ft3",
  "in3",
  "ea",
]);
const METRES_PER_LINEAR = { mm: 0.001, cm: 0.01, m: 1, ft: 0.3048, in: 0.0254 };

function parseReviewMetadata(event) {
  if (!event || typeof event.note !== "string" || !event.note.startsWith(REVIEW_METADATA_PREFIX)) {
    return {};
  }
  try {
    const line = event.note.slice(REVIEW_METADATA_PREFIX.length).split("\n")[0] || "";
    const parsed = JSON.parse(line);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function unitDimension(unit) {
  if (unit === "ea") return 0;
  if (unit.endsWith("3")) return 3;
  if (unit.endsWith("2")) return 2;
  return 1;
}

function convertMeasurementValue(value, fromUnit, toUnit) {
  const dim = unitDimension(fromUnit);
  if (dim !== unitDimension(toUnit)) return null;
  if (dim === 0) return value;
  const fromKey = fromUnit.replace(/[23]$/, "");
  const toKey = toUnit.replace(/[23]$/, "");
  const fromFactor = METRES_PER_LINEAR[fromKey];
  const toFactor = METRES_PER_LINEAR[toKey];
  if (!fromFactor || !toFactor) return null;
  return value * Math.pow(fromFactor / toFactor, dim);
}

function computeTakeoffQuantity(row, sources, catalog) {
  if (row.basis === "manual") {
    if (typeof row.manual_quantity !== "number" || !Number.isFinite(row.manual_quantity)) {
      return { ok: false, value: null, error: "Enter a manual quantity." };
    }
    return { ok: true, value: row.manual_quantity, error: "" };
  }
  if (!row.method) {
    return { ok: false, value: null, error: "Choose how this quantity is calculated." };
  }
  const resolved = [];
  for (let i = 0; i < sources.length; i += 1) {
    const src = sources[i];
    let match = null;
    for (let j = 0; j < catalog.length; j += 1) {
      if (catalog[j].documentId === src.document_id && catalog[j].candidateId === src.candidate_id) {
        match = catalog[j];
        break;
      }
    }
    if (!match) {
      return { ok: false, value: null, error: "A measurement in this item is no longer approved." };
    }
    resolved.push(match);
  }
  if (resolved.length === 0) {
    return { ok: false, value: null, error: "No approved measurements linked." };
  }
  const round6 = function (v) {
    return Math.round(v * 1e6) / 1e6;
  };
  if (row.method === "count") {
    return row.unit === "ea"
      ? { ok: true, value: resolved.length, error: "" }
      : { ok: false, value: null, error: "Count requires unit ea." };
  }
  if (row.method === "area" || row.method === "volume") {
    const need = row.method === "area" ? 2 : 3;
    const dim = need;
    if (resolved.length !== need || unitDimension(row.unit) !== dim) {
      return { ok: false, value: null, error: "Incompatible measurements or unit for " + row.method + "." };
    }
    const targetLinear = row.unit.replace(/[23]$/, "");
    let product = 1;
    for (let i = 0; i < resolved.length; i += 1) {
      if (unitDimension(resolved[i].unit) !== 1) {
        return { ok: false, value: null, error: "Linear measurements required for " + row.method + "." };
      }
      const converted = convertMeasurementValue(resolved[i].value, resolved[i].unit, targetLinear);
      if (converted === null) {
        return { ok: false, value: null, error: "Cannot convert units." };
      }
      product *= converted;
    }
    return { ok: true, value: round6(product), error: "" };
  }
  if (row.method === "individual" && resolved.length !== 1) {
    return { ok: false, value: null, error: "Individual item requires exactly one measurement." };
  }
  let sum = 0;
  for (let i = 0; i < resolved.length; i += 1) {
    const converted = convertMeasurementValue(resolved[i].value, resolved[i].unit, row.unit);
    if (converted === null) {
      return { ok: false, value: null, error: "Measurements cannot be converted to " + row.unit + "." };
    }
    sum += converted;
  }
  if (row.method === "multiply") {
    if (typeof row.factor !== "number" || !Number.isFinite(row.factor) || row.factor <= 0) {
      return { ok: false, value: null, error: "Invalid multiplier." };
    }
    return { ok: true, value: round6(sum * row.factor), error: "" };
  }
  return { ok: true, value: round6(sum), error: "" };
}

function summarizeDocument(doc, docReviewEvents, reviewsAvailable) {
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

  const hasValidExtraction =
    measurements.version === MEASUREMENT_VERSION &&
    typeof measurements.sourceChecksum === "string";

  let reviewTotalsSummary = null;
  const approvedMeasurements = [];
  const approvedForCatalog = [];
  const stateByCandidate = new Map();

  if (hasValidExtraction && reviewsAvailable) {
    const latestByCandidate = new Map();
    const matching = [];
    for (let i = 0; i < docReviewEvents.length; i += 1) {
      if (docReviewEvents[i].source_checksum === measurements.sourceChecksum) {
        matching.push(docReviewEvents[i]);
      }
    }
    matching.sort(function (a, b) {
      const ca = String(a.created_at || "");
      const cb = String(b.created_at || "");
      return ca < cb ? -1 : ca > cb ? 1 : 0;
    });
    for (let i = 0; i < matching.length; i += 1) {
      latestByCandidate.set(matching[i].candidate_id, matching[i]);
    }

    let approvedCount = 0;
    let pendingCount = 0;
    let rejectedCount = 0;

    for (let i = 0; i < rawCandidates.length; i += 1) {
      const c = rawCandidates[i];
      if (!c || typeof c !== "object" || Array.isArray(c)) continue;
      if (typeof c.id !== "string" || typeof c.value !== "number" || !Number.isFinite(c.value)) {
        continue;
      }
      const ev = latestByCandidate.get(c.id) || null;
      let state = "pending";
      if (ev && ev.action === "approved") state = "approved";
      else if (ev && ev.action === "rejected") state = "rejected";
      stateByCandidate.set(c.id, state);
      if (state === "approved") {
        approvedCount += 1;
        const meta = parseReviewMetadata(ev);
        let effValue = c.value;
        let effUnit = typeof c.unit === "string" && VALID_REVIEW_UNITS.has(c.unit) ? c.unit : null;
        let corrected = false;
        if (
          ev &&
          ev.corrected_value !== null &&
          ev.corrected_value !== undefined &&
          typeof ev.corrected_unit === "string" &&
          VALID_REVIEW_UNITS.has(ev.corrected_unit)
        ) {
          effValue = ev.corrected_value;
          effUnit = ev.corrected_unit;
          corrected = true;
        } else if (
          typeof meta.value === "number" &&
          Number.isFinite(meta.value) &&
          typeof meta.unit === "string" &&
          VALID_REVIEW_UNITS.has(meta.unit)
        ) {
          effValue = meta.value;
          effUnit = meta.unit;
          corrected = true;
        }
        const mType =
          typeof meta.measurementType === "string"
            ? meta.measurementType
            : typeof c.suggestedType === "string"
              ? c.suggestedType
              : c.method === "dxf_polygon_area"
                ? "area"
                : "length";
        if (approvedMeasurements.length < MAX_CANDIDATES_PER_DOCUMENT) {
          approvedMeasurements.push({
            candidateId: c.id.slice(0, 48),
            page: typeof c.page === "number" ? c.page : 1,
            value: effValue,
            unit: effUnit,
            measurementType: mType,
            corrected,
            text: typeof c.text === "string" ? c.text.slice(0, 160) : "",
            reviewedAt: ev && typeof ev.created_at === "string" ? ev.created_at : null,
            note: ev ? clipText(ev.note, 120) : null,
          });
        }
        if (doc.id && effUnit) {
          approvedForCatalog.push({
            documentId: doc.id,
            candidateId: c.id,
            value: effValue,
            unit: effUnit,
          });
        }
      } else if (state === "rejected") {
        rejectedCount += 1;
      } else {
        pendingCount += 1;
      }
    }
    reviewTotalsSummary = {
      approved: approvedCount,
      pending: pendingCount,
      rejected: rejectedCount,
    };
  }

  const unverifiedSamples = [];
  const limit = Math.min(rawCandidates.length, MAX_CANDIDATES_PER_DOCUMENT);
  for (let i = 0; i < limit; i += 1) {
    const item = rawCandidates[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    if (typeof item.value !== "number" || !Number.isFinite(item.value)) continue;
    const candidateId = typeof item.id === "string" ? item.id.slice(0, 48) : "candidate";
    const sample = {
      id: candidateId,
      page: typeof item.page === "number" ? item.page : 1,
      value: item.value,
      unit: typeof item.unit === "string" ? item.unit.slice(0, 16) : null,
      suggestedType:
        typeof item.suggestedType === "string" ? item.suggestedType.slice(0, 32) : "measurement",
      method: typeof item.method === "string" ? item.method.slice(0, 40) : "extracted",
      verification: "required",
      text: typeof item.text === "string" ? item.text.slice(0, 160) : "",
    };
    if (stateByCandidate.has(candidateId)) {
      sample.reviewState = stateByCandidate.get(candidateId);
    }
    unverifiedSamples.push(sample);
  }

  const fileName = typeof doc.file_name === "string" ? doc.file_name : "";
  const extension = fileName.toLowerCase().split(".").pop();
  const fallbackFormat =
    extension || (typeof doc.mime_type === "string" ? doc.mime_type : "unknown");
  const format = typeof inspection.format === "string" ? inspection.format : fallbackFormat;

  const summary = {
    fileName: fileName.slice(0, 120),
    format,
    status: doc.status,
    sizeBytes: typeof doc.size_bytes === "number" ? doc.size_bytes : null,
    createdAt: typeof doc.created_at === "string" ? doc.created_at : null,
    extractionModel: typeof doc.extraction_model === "string" ? doc.extraction_model : null,
    pageCount: typeof inspection.pageCount === "number" ? inspection.pageCount : null,
    checksumPrefix: typeof extracted.checksum === "string" ? extracted.checksum.slice(0, 12) : null,
    warnings,
    extractedCandidateCount: rawCandidates.length,
    measurementStatus: typeof measurements.status === "string" ? measurements.status : null,
    ocrError: typeof ocr.error === "string" ? ocr.error.slice(0, 200) : null,
    textExcerpt: format === "dxf" ? null : summarizeDrawingTextExcerpt(inspection),
    cadSummary: format === "dxf" ? summarizeCad(inspection) : null,
    reviewTotals: reviewTotalsSummary,
    approvedMeasurements,
    unverifiedSamples,
  };
  if (typeof doc.id === "string") {
    summary.id = doc.id;
  }

  return { summary, approvedForCatalog };
}

function summarizeOtherDoc(doc) {
  const rawWarnings = Array.isArray(doc.extraction_issues) ? doc.extraction_issues : [];
  const warnings = [];
  for (let i = 0; i < rawWarnings.length && warnings.length < 3; i += 1) {
    if (typeof rawWarnings[i] === "string") warnings.push(rawWarnings[i].slice(0, 220));
  }
  return {
    id: typeof doc.id === "string" ? doc.id : "",
    fileName: typeof doc.file_name === "string" ? doc.file_name.slice(0, 120) : "",
    kind: typeof doc.kind === "string" ? doc.kind : "other",
    mimeType: typeof doc.mime_type === "string" ? doc.mime_type : null,
    sizeBytes: typeof doc.size_bytes === "number" ? doc.size_bytes : null,
    status: doc.status,
    createdAt: typeof doc.created_at === "string" ? doc.created_at : null,
    extractionModel: typeof doc.extraction_model === "string" ? doc.extraction_model : null,
    warnings,
    extractedSummary: summarizeExtractedOtherDoc(doc.extracted_data),
  };
}

function moduleReason(res, label, checkFn) {
  if (!res.error) return null;
  if (checkFn(res.error)) {
    return label + " storage is not provisioned in the connected database.";
  }
  return label + " data could not be read due to a permission or network error.";
}

async function loadProjectContext(auth, projectId, messages) {
  const selection = selectAssistantDomains(messages);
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
  const wantSuppliers = wantFinancials || wantProcurement;

  const projectRes = await restSelect(
    auth,
    "projects",
    {
      select:
        "id,org_id,code,name,client_id,location,status,start_date,expected_completion_date,currency,original_budget,contract_value,notes",
      id: "eq." + projectId,
      limit: "1",
    },
    CORE_DB_TIMEOUT_MS,
  );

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

  const emptyRes = { data: [], error: null };
  const allDocsLimit = MAX_CONTEXT_DOCUMENTS + MAX_CONTEXT_OTHER_DOCUMENTS + 1;
  const docsSelect = wantDocExtraction
    ? "id,file_name,kind,mime_type,size_bytes,status,created_at,extraction_model,extracted_data,extraction_issues"
    : "id,file_name,kind,mime_type,size_bytes,status,created_at,extraction_model,extraction_issues";

  const clientPromise =
    project.client_id && (selection.broad || wantFinancials || wantDocs)
      ? restSelect(
          auth,
          "clients",
          {
            select: "name,email,phone,address",
            org_id: "eq." + project.org_id,
            id: "eq." + project.client_id,
            limit: "1",
          },
          OPTIONAL_DB_TIMEOUT_MS,
        )
      : Promise.resolve(emptyRes);

  const results = await Promise.all([
    wantFinancials
      ? restSelect(
          auth,
          "expenses",
          {
            select:
              "id,project_id,category_id,supplier_id,purchase_order_id,invoice_number,description,currency,total_amount,transaction_date,status,approval_status,needs_review,review_reasons",
            project_id: "eq." + project.id,
            order: "transaction_date.desc",
          },
          CORE_DB_TIMEOUT_MS,
        )
      : Promise.resolve(emptyRes),
    wantFinancials || wantProcurement
      ? restSelect(
          auth,
          "purchase_orders",
          {
            select:
              "id,project_id,supplier_id,po_number,order_date,expected_delivery_date,currency,total_amount,status,notes",
            project_id: "eq." + project.id,
            order: "order_date.desc",
          },
          CORE_DB_TIMEOUT_MS,
        )
      : Promise.resolve(emptyRes),
    wantFinancials
      ? restSelect(
          auth,
          "budget_revisions",
          {
            select: "project_id,amount_delta,reason,status,decided_at,created_at",
            project_id: "eq." + project.id,
            order: "created_at.desc",
          },
          CORE_DB_TIMEOUT_MS,
        )
      : Promise.resolve(emptyRes),
    wantFinancials
      ? restSelect(
          auth,
          "receivables",
          {
            select:
              "id,project_id,reference,issue_date,due_date,currency,total_amount,status,source_boq_id,notes",
            project_id: "eq." + project.id,
            order: "issue_date.desc",
          },
          CORE_DB_TIMEOUT_MS,
        )
      : Promise.resolve(emptyRes),
    wantFinancials
      ? restSelect(
          auth,
          "payments",
          {
            select:
              "expense_id,receivable_id,project_id,payment_date,currency,amount,direction,method,reference",
            project_id: "eq." + project.id,
            order: "payment_date.desc",
          },
          CORE_DB_TIMEOUT_MS,
        )
      : Promise.resolve(emptyRes),
    wantFinancials
      ? restSelect(
          auth,
          "exchange_rates",
          {
            select: "*",
            org_id: "eq." + project.org_id,
          },
          CORE_DB_TIMEOUT_MS,
        )
      : Promise.resolve(emptyRes),
    restSelect(
      auth,
      "documents",
      {
        select: docsSelect,
        org_id: "eq." + project.org_id,
        project_id: "eq." + project.id,
        order: "created_at.desc",
        limit: String(allDocsLimit),
      },
      CORE_DB_TIMEOUT_MS,
    ),
    wantSchedule
      ? restSelect(
          auth,
          "milestones",
          {
            select: "title,due_date,completed_at,verified,notes",
            org_id: "eq." + project.org_id,
            project_id: "eq." + project.id,
            order: "due_date.asc",
            limit: String(MAX_CONTEXT_LIST_ITEMS),
          },
          OPTIONAL_DB_TIMEOUT_MS,
        )
      : Promise.resolve(emptyRes),
    wantFinancials
      ? restSelect(
          auth,
          "project_budget_lines",
          {
            select: "category_id,planned_amount,notes",
            org_id: "eq." + project.org_id,
            project_id: "eq." + project.id,
            limit: String(MAX_CONTEXT_LIST_ITEMS),
          },
          OPTIONAL_DB_TIMEOUT_MS,
        )
      : Promise.resolve(emptyRes),
    wantFinancials
      ? restSelect(
          auth,
          "expense_categories",
          {
            select: "id,name",
            org_id: "eq." + project.org_id,
          },
          OPTIONAL_DB_TIMEOUT_MS,
        )
      : Promise.resolve(emptyRes),
    wantSuppliers
      ? restSelect(
          auth,
          "suppliers",
          {
            select: "id,name,contact_name,supplies",
            org_id: "eq." + project.org_id,
            limit: String(MAX_CONTEXT_LIST_ITEMS),
          },
          OPTIONAL_DB_TIMEOUT_MS,
        )
      : Promise.resolve(emptyRes),
    wantLabor
      ? restSelect(
          auth,
          "workers",
          {
            select: "id,name,trade",
            org_id: "eq." + project.org_id,
          },
          OPTIONAL_DB_TIMEOUT_MS,
        )
      : Promise.resolve(emptyRes),
    wantLabor
      ? restSelect(
          auth,
          "labor_entries",
          {
            select: "work_date,worker_id,quantity,unit,rate,currency,amount,status,notes",
            org_id: "eq." + project.org_id,
            project_id: "eq." + project.id,
            order: "work_date.desc",
            limit: String(MAX_CONTEXT_LIST_ITEMS + 1),
          },
          OPTIONAL_DB_TIMEOUT_MS,
        )
      : Promise.resolve(emptyRes),
    clientPromise,
    wantTakeoff
      ? restSelect(
          auth,
          "takeoff_items",
          {
            select: "id,name,category,unit,basis,method,factor,manual_quantity,notes",
            org_id: "eq." + project.org_id,
            project_id: "eq." + project.id,
            order: "created_at.asc",
            limit: String(MAX_CONTEXT_TAKEOFF_ITEMS + 1),
          },
          OPTIONAL_DB_TIMEOUT_MS,
        )
      : Promise.resolve(emptyRes),
    wantBoq
      ? restSelect(
          auth,
          "boqs",
          {
            select: "id,title,reference,revision,status,issued_at",
            org_id: "eq." + project.org_id,
            project_id: "eq." + project.id,
            order: "created_at.desc",
            limit: String(MAX_CONTEXT_BOQS + 1),
          },
          OPTIONAL_DB_TIMEOUT_MS,
        )
      : Promise.resolve(emptyRes),
    wantProcurement
      ? restSelect(
          auth,
          "procurement_items",
          {
            select:
              "id,material_name,description,required_quantity,unit,boq_reference,phase,required_date,priority,status,notes",
            org_id: "eq." + project.org_id,
            project_id: "eq." + project.id,
            order: "sort_order.asc",
            limit: String(MAX_CONTEXT_PROCUREMENT_ITEMS + 1),
          },
          OPTIONAL_DB_TIMEOUT_MS,
        )
      : Promise.resolve(emptyRes),
    wantProcurement
      ? restSelect(
          auth,
          "purchase_estimates",
          {
            select:
              "id,document_number,revision,status,document_date,planned_delivery_date,supplier_name,currency,grand_total",
            org_id: "eq." + project.org_id,
            project_id: "eq." + project.id,
            order: "document_date.desc",
            limit: String(MAX_CONTEXT_ESTIMATES),
          },
          OPTIONAL_DB_TIMEOUT_MS,
        )
      : Promise.resolve(emptyRes),
    wantProcurement
      ? restSelect(
          auth,
          "procurement_price_catalog",
          {
            select: "material,unit,estimated_price,currency,price_date,source_ref",
            org_id: "eq." + project.org_id,
            order: "price_date.desc",
            limit: String(MAX_CONTEXT_LIST_ITEMS),
          },
          OPTIONAL_DB_TIMEOUT_MS,
        )
      : Promise.resolve(emptyRes),
  ]);

  for (let i = 0; i < 7; i += 1) {
    const coreError = results[i].error;
    if (coreError) {
      console.error(
        "Assistant context query failed",
        coreError.code,
        coreError.message,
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
  const allDocs = results[6].data;
  const milestonesRes = results[7];
  const budgetLinesRes = results[8];
  const categoriesRes = results[9];
  const suppliersRes = results[10];
  const workersRes = results[11];
  const laborRes = results[12];
  const clientRes = results[13];
  const takeoffRes = results[14];
  const boqsRes = results[15];
  const procurementRes = results[16];
  const estimatesRes = results[17];
  const priceCatalogRes = results[18];

  const drawingRowsAll = [];
  const otherDocRowsAll = [];
  for (let i = 0; i < allDocs.length; i += 1) {
    const d = allDocs[i];
    if (!d.kind || d.kind === "drawing") drawingRowsAll.push(d);
    else otherDocRowsAll.push(d);
  }
  const shownDrawingRows = drawingRowsAll.slice(0, MAX_CONTEXT_DOCUMENTS);
  const shownOtherDocRows = otherDocRowsAll.slice(0, MAX_CONTEXT_OTHER_DOCUMENTS);
  const drawingIds = shownDrawingRows
    .map(function (d) {
      return typeof d.id === "string" ? d.id : "";
    })
    .filter(function (id) {
      return id.length > 0;
    });

  const recentExpenseIds = expenses.slice(0, MAX_CONTEXT_LIST_ITEMS).map(function (e) {
    return e.id;
  });
  const receivableIds = receivables.slice(0, MAX_CONTEXT_LIST_ITEMS).map(function (r) {
    return r.id;
  });
  const takeoffRowsAll = takeoffRes.error ? [] : takeoffRes.data;
  const takeoffRows = takeoffRowsAll.slice(0, MAX_CONTEXT_TAKEOFF_ITEMS);
  const boqRowsAll = boqsRes.error ? [] : boqsRes.data;
  const boqRows = boqRowsAll.slice(0, MAX_CONTEXT_BOQS);
  const procRowsAll = procurementRes.error ? [] : procurementRes.data;
  const procRows = procRowsAll.slice(0, MAX_CONTEXT_PROCUREMENT_ITEMS);
  const estimateRows = estimatesRes.error ? [] : estimatesRes.data;

  const childResults = await Promise.all([
    wantReviews && drawingIds.length > 0
      ? restSelect(
          auth,
          "measurement_review_events",
          {
            select:
              "document_id,candidate_id,source_checksum,action,corrected_value,corrected_unit,actor_id,created_at,note",
            org_id: "eq." + project.org_id,
            document_id: inFilter(drawingIds),
            order: "created_at.asc",
            limit: "200",
          },
          OPTIONAL_DB_TIMEOUT_MS,
        )
      : Promise.resolve(emptyRes),
    recentExpenseIds.length > 0
      ? restSelect(
          auth,
          "expense_lines",
          {
            select: "expense_id,item_name,quantity,unit,unit_price,line_total,delivery_included",
            org_id: "eq." + project.org_id,
            expense_id: inFilter(recentExpenseIds),
            limit: String(MAX_CONTEXT_LINE_ITEMS + 1),
          },
          OPTIONAL_DB_TIMEOUT_MS,
        )
      : Promise.resolve(emptyRes),
    receivableIds.length > 0
      ? restSelect(
          auth,
          "receivable_lines",
          {
            select:
              "receivable_id,description,unit,quantity,material_unit_rate,labor_unit_rate,line_total",
            org_id: "eq." + project.org_id,
            receivable_id: inFilter(receivableIds),
            order: "sort_order.asc",
            limit: String(MAX_CONTEXT_LINE_ITEMS + 1),
          },
          OPTIONAL_DB_TIMEOUT_MS,
        )
      : Promise.resolve(emptyRes),
    !takeoffRes.error && takeoffRows.length > 0
      ? restSelect(
          auth,
          "takeoff_item_sources",
          {
            select: "item_id,document_id,candidate_id,source_checksum,occurrence",
            org_id: "eq." + project.org_id,
            item_id: inFilter(
              takeoffRows.map(function (r) {
                return r.id;
              }),
            ),
            limit: "120",
          },
          OPTIONAL_DB_TIMEOUT_MS,
        )
      : Promise.resolve(emptyRes),
    !boqsRes.error && boqRows.length > 0
      ? restSelect(
          auth,
          "boq_items",
          {
            select:
              "boq_id,item_number,section,category,description,unit,quantity,calculated_quantity,basis,material_unit_rate,labor_unit_rate,notes",
            org_id: "eq." + project.org_id,
            boq_id: inFilter(
              boqRows.map(function (r) {
                return r.id;
              }),
            ),
            order: "sort_order.asc",
            limit: String(MAX_CONTEXT_BOQ_ITEMS + 1),
          },
          OPTIONAL_DB_TIMEOUT_MS,
        )
      : Promise.resolve(emptyRes),
    !procurementRes.error && procRows.length > 0
      ? restSelect(
          auth,
          "procurement_deliveries",
          {
            select: "procurement_item_id,delivery_quantity,status",
            org_id: "eq." + project.org_id,
            procurement_item_id: inFilter(
              procRows.map(function (r) {
                return r.id;
              }),
            ),
            limit: "100",
          },
          OPTIONAL_DB_TIMEOUT_MS,
        )
      : Promise.resolve(emptyRes),
    !estimatesRes.error && estimateRows.length > 0
      ? restSelect(
          auth,
          "purchase_estimate_lines",
          {
            select: "estimate_id,material_name,quantity,unit,estimated_unit_price,line_total",
            org_id: "eq." + project.org_id,
            estimate_id: inFilter(
              estimateRows.map(function (r) {
                return r.id;
              }),
            ),
            order: "sort_order.asc",
            limit: String(MAX_CONTEXT_LINE_ITEMS),
          },
          OPTIONAL_DB_TIMEOUT_MS,
        )
      : Promise.resolve(emptyRes),
  ]);

  const reviewsRes = childResults[0];
  const expenseLinesRes = childResults[1];
  const invoiceLinesRes = childResults[2];
  const takeoffSourcesRes = childResults[3];
  const boqItemsRes = childResults[4];
  const deliveriesRes = childResults[5];
  const estimateLinesRes = childResults[6];

  let boqCostRatesAvailable = !boqsRes.error;
  let boqItemRows = [];
  let boqItemsTruncated = false;

  if (!boqsRes.error && boqRows.length > 0) {
    if (boqItemsRes.error && isMissingBoqCostColumns(boqItemsRes.error)) {
      boqCostRatesAvailable = false;
      const fallback = await restSelect(auth, "boq_items", {
        select:
          "boq_id,item_number,section,category,description,unit,quantity,calculated_quantity,basis,notes",
        org_id: "eq." + project.org_id,
        boq_id: inFilter(
          boqRows.map(function (r) {
            return r.id;
          }),
        ),
        order: "sort_order.asc",
        limit: String(MAX_CONTEXT_BOQ_ITEMS + 1),
      });
      if (!fallback.error) {
        boqItemsTruncated = fallback.data.length > MAX_CONTEXT_BOQ_ITEMS;
        boqItemRows = fallback.data.slice(0, MAX_CONTEXT_BOQ_ITEMS).map(function (item) {
          return Object.assign({}, item, { material_unit_rate: null, labor_unit_rate: null });
        });
      }
    } else if (!boqItemsRes.error) {
      boqItemsTruncated = boqItemsRes.data.length > MAX_CONTEXT_BOQ_ITEMS;
      boqItemRows = boqItemsRes.data.slice(0, MAX_CONTEXT_BOQ_ITEMS);
    } else {
      boqCostRatesAvailable = false;
    }
  }

  const categoryNameById = new Map();
  const catList = categoriesRes.error ? [] : categoriesRes.data;
  for (let i = 0; i < catList.length; i += 1) {
    categoryNameById.set(catList[i].id, catList[i].name);
  }

  const supplierList = suppliersRes.error ? [] : suppliersRes.data;
  const supplierNameById = new Map();
  for (let i = 0; i < supplierList.length; i += 1) {
    supplierNameById.set(supplierList[i].id, supplierList[i].name);
  }

  const workerById = new Map();
  const workerList = workersRes.error ? [] : workersRes.data;
  for (let i = 0; i < workerList.length; i += 1) {
    workerById.set(workerList[i].id, workerList[i]);
  }

  const expenseRefById = new Map();
  for (let i = 0; i < expenses.length; i += 1) {
    const e = expenses[i];
    expenseRefById.set(e.id, e.invoice_number || String(e.description || "").slice(0, 40));
  }

  const invoiceRefById = new Map();
  for (let i = 0; i < receivables.length; i += 1) {
    invoiceRefById.set(receivables[i].id, receivables[i].reference);
  }

  const docNameById = new Map();
  for (let i = 0; i < allDocs.length; i += 1) {
    if (allDocs[i].id) docNameById.set(allDocs[i].id, allDocs[i].file_name);
  }

  const reviewsAvailable = !reviewsRes.error;
  const allReviewEvents = reviewsAvailable ? reviewsRes.data : [];
  const catalogMeasurements = [];
  const shownDocs = [];
  for (let i = 0; i < shownDrawingRows.length; i += 1) {
    const doc = shownDrawingRows[i];
    const eventsForDoc = doc.id
      ? allReviewEvents.filter(function (ev) {
          return ev.document_id === doc.id;
        })
      : [];
    const result = summarizeDocument(doc, eventsForDoc, reviewsAvailable);
    shownDocs.push(result.summary);
    for (let j = 0; j < result.approvedForCatalog.length; j += 1) {
      catalogMeasurements.push(result.approvedForCatalog[j]);
    }
  }
  const shownOtherDocs = shownOtherDocRows.map(summarizeOtherDoc);

  const takeoffSources = takeoffSourcesRes.error ? [] : takeoffSourcesRes.data;
  const sourcesByItemId = new Map();
  for (let i = 0; i < takeoffSources.length; i += 1) {
    const src = takeoffSources[i];
    const arr = sourcesByItemId.get(src.item_id) || [];
    arr.push(src);
    sourcesByItemId.set(src.item_id, arr);
  }

  const boqById = new Map();
  for (let i = 0; i < boqRows.length; i += 1) {
    boqById.set(boqRows[i].id, boqRows[i]);
  }
  const boqItemCounts = new Map();
  const boqCostTotals = new Map();
  const boqHasAnyRate = new Map();
  for (let i = 0; i < boqItemRows.length; i += 1) {
    const item = boqItemRows[i];
    boqItemCounts.set(item.boq_id, (boqItemCounts.get(item.boq_id) || 0) + 1);
    const qty = item.quantity !== null && item.quantity !== undefined ? item.quantity : item.calculated_quantity;
    if (
      qty !== null &&
      qty !== undefined &&
      (item.material_unit_rate !== null || item.labor_unit_rate !== null)
    ) {
      const mat = typeof item.material_unit_rate === "number" ? item.material_unit_rate : 0;
      const lab = typeof item.labor_unit_rate === "number" ? item.labor_unit_rate : 0;
      boqCostTotals.set(item.boq_id, (boqCostTotals.get(item.boq_id) || 0) + qty * (mat + lab));
      boqHasAnyRate.set(item.boq_id, true);
    }
  }

  const deliveryRows = deliveriesRes.error ? [] : deliveriesRes.data;
  const deliveredByItem = new Map();
  const plannedByItem = new Map();
  for (let i = 0; i < deliveryRows.length; i += 1) {
    const d = deliveryRows[i];
    if (d.status === "delivered") {
      deliveredByItem.set(
        d.procurement_item_id,
        (deliveredByItem.get(d.procurement_item_id) || 0) + Number(d.delivery_quantity || 0),
      );
    } else if (d.status === "planned") {
      plannedByItem.set(
        d.procurement_item_id,
        (plannedByItem.get(d.procurement_item_id) || 0) + Number(d.delivery_quantity || 0),
      );
    }
  }

  const estimateLines = estimateLinesRes.error ? [] : estimateLinesRes.data;
  const estimateLinesById = new Map();
  for (let i = 0; i < estimateLines.length; i += 1) {
    const arr = estimateLinesById.get(estimateLines[i].estimate_id) || [];
    arr.push(estimateLines[i]);
    estimateLinesById.set(estimateLines[i].estimate_id, arr);
  }

  const invoiceLinesAvailable = !invoiceLinesRes.error;
  const report = wantFinancials
    ? buildFinancialReport({
        projects: [project],
        expenses,
        receivables,
        payments,
        purchase_orders: purchaseOrders,
        budget_revisions: budgetRevisions,
        exchange_rates: exchangeRates,
      })
    : null;
  const projectReport = report ? report.projects[0] : null;

  const availability = {
    takeoff: wantTakeoff ? !takeoffRes.error : false,
    boq: wantBoq ? !boqsRes.error : false,
    measurementReviews: wantReviews ? reviewsAvailable : false,
    procurementWorkflows: wantProcurement ? !procurementRes.error : false,
    invoiceDraftLines: wantFinancials ? invoiceLinesAvailable : false,
  };
  function notLoadedMsg(label) {
    return label + " was not loaded for this narrow question; ask a broader project question to include it.";
  }
  const reasons = {
    takeoff: wantTakeoff
      ? moduleReason(takeoffRes, "Takeoff", isMissingWorkflowStorage)
      : notLoadedMsg("Takeoff"),
    boq: wantBoq ? moduleReason(boqsRes, "BOQ", isMissingWorkflowStorage) : notLoadedMsg("BOQ"),
    measurementReviews: wantReviews
      ? moduleReason(reviewsRes, "Measurement review", isMissingWorkflowStorage)
      : notLoadedMsg("Measurement review"),
    procurementWorkflows: wantProcurement
      ? moduleReason(procurementRes, "Procurement workflow", isMissingWorkflowStorage)
      : notLoadedMsg("Procurement workflow"),
    invoiceDraftLines: wantFinancials
      ? moduleReason(invoiceLinesRes, "Invoice draft lines", isMissingInvoiceDraftSchema)
      : notLoadedMsg("Invoice draft lines"),
  };

  let issuedInvoices = 0;
  let draftInvoices = 0;
  for (let i = 0; i < receivables.length; i += 1) {
    if (receivables[i].status === "issued") issuedInvoices += 1;
    else if (receivables[i].status === "draft") draftInvoices += 1;
  }

  const laborRowsAll = laborRes.error ? [] : laborRes.data;
  const expenseLinesAll = expenseLinesRes.error ? [] : expenseLinesRes.data;
  const invoiceLinesAll = invoiceLinesRes.error ? [] : invoiceLinesRes.data;
  const clientRow = clientRes.error ? null : clientRes.data[0] || null;
  const milestoneRows = milestonesRes.error ? [] : milestonesRes.data;
  const budgetLineRows = budgetLinesRes.error ? [] : budgetLinesRes.data;

  const context = {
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
      startDate: project.start_date || null,
      expectedCompletionDate: project.expected_completion_date || null,
      notes: clipText(project.notes, 500),
      client: clientRow
        ? {
            name: clientRow.name,
            email: clientRow.email || null,
            phone: clientRow.phone || null,
            address: clipText(clientRow.address, 200),
          }
        : null,
      milestones: milestoneRows.map(function (m) {
        return {
          title: String(m.title || "").slice(0, 120),
          dueDate: m.due_date || null,
          completedAt: m.completed_at || null,
          verified: Boolean(m.verified),
          notes: clipText(m.notes, 200),
        };
      }),
      budgetLines: budgetLineRows.map(function (b) {
        return {
          categoryName: categoryNameById.get(b.category_id) || null,
          plannedAmount: moneyStr(b.planned_amount),
          notes: clipText(b.notes, 160),
        };
      }),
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
      invoicedRevenueByCurrency: report ? report.invoicedRevenue : {},
      receivablesByCurrency: report ? report.receivables : {},
      payablesByCurrency: report ? report.payables : {},
      cashInByCurrency: report ? report.cashIn : {},
      cashOutByCurrency: report ? report.cashOut : {},
      netCashByCurrency: report ? report.netCash : {},
      expensesNeedingReviewCount: report ? report.reviewCount : 0,
      issues: projectReport ? projectReport.issues : [],
      recordCounts: {
        expenses: expenses.length,
        purchaseOrders: purchaseOrders.length,
        budgetRevisions: budgetRevisions.length,
        issuedInvoices,
        draftInvoices,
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
        expenses: expenses.slice(0, MAX_CONTEXT_LIST_ITEMS).map(function (e) {
          return {
            date: e.transaction_date,
            invoiceNumber: e.invoice_number || null,
            description: String(e.description || "").slice(0, 140),
            supplierName: e.supplier_id ? supplierNameById.get(e.supplier_id) || null : null,
            categoryName: e.category_id ? categoryNameById.get(e.category_id) || null : null,
            currency: e.currency,
            totalAmount: moneyStr(e.total_amount),
            status: e.status,
            approvalStatus: e.approval_status,
            needsReview: Boolean(e.needs_review),
            reviewReasons: Array.isArray(e.review_reasons) ? e.review_reasons.slice(0, 5) : [],
            purchaseOrderId: e.purchase_order_id || null,
            isActualCost: isActualExpense(e),
          };
        }),
        expenseLines: expenseLinesAll.slice(0, MAX_CONTEXT_LINE_ITEMS).map(function (l) {
          return {
            expenseRef: expenseRefById.get(l.expense_id) || null,
            itemName: String(l.item_name || "").slice(0, 120),
            quantity: Number(l.quantity),
            unit: l.unit,
            unitPrice: moneyStr(l.unit_price),
            lineTotal: moneyStr(l.line_total),
            deliveryIncluded:
              l.delivery_included === null || l.delivery_included === undefined
                ? null
                : Boolean(l.delivery_included),
          };
        }),
        purchaseOrders: purchaseOrders.slice(0, MAX_CONTEXT_LIST_ITEMS).map(function (po) {
          return {
            poNumber: po.po_number,
            supplierName: supplierNameById.get(po.supplier_id) || null,
            orderDate: po.order_date,
            expectedDeliveryDate: po.expected_delivery_date || null,
            currency: po.currency,
            totalAmount: moneyStr(po.total_amount),
            status: po.status,
            notes: clipText(po.notes, 160),
          };
        }),
        invoices: receivables.slice(0, MAX_CONTEXT_LIST_ITEMS).map(function (r) {
          return {
            reference: r.reference,
            issueDate: r.issue_date,
            dueDate: r.due_date || null,
            currency: r.currency,
            totalAmount: moneyStr(r.total_amount),
            status: r.status,
            sourceBoqId: r.source_boq_id || null,
            notes: clipText(r.notes, 160),
          };
        }),
        invoiceLines: invoiceLinesAll.slice(0, MAX_CONTEXT_LINE_ITEMS).map(function (l) {
          return {
            invoiceReference: invoiceRefById.get(l.receivable_id) || null,
            description: String(l.description || "").slice(0, 140),
            unit: l.unit || null,
            quantity: Number(l.quantity),
            materialUnitRate: moneyStr(l.material_unit_rate),
            laborUnitRate: moneyStr(l.labor_unit_rate),
            lineTotal: moneyStr(l.line_total),
          };
        }),
        budgetRevisions: budgetRevisions.slice(0, 15).map(function (br) {
          return {
            amountDelta: moneyStr(br.amount_delta),
            reason: String(br.reason || "").slice(0, 180),
            status: br.status,
            decidedAt: br.decided_at || null,
            createdAt: br.created_at,
          };
        }),
        payments: payments.slice(0, MAX_CONTEXT_LIST_ITEMS).map(function (p) {
          return {
            paymentDate: p.payment_date,
            direction: p.direction,
            currency: p.currency,
            amount: moneyStr(p.amount),
            method: p.method || null,
            reference: p.reference || null,
          };
        }),
        laborEntries: laborRowsAll.slice(0, MAX_CONTEXT_LIST_ITEMS).map(function (l) {
          const worker = workerById.get(l.worker_id) || null;
          return {
            workDate: l.work_date,
            workerName: worker ? worker.name : null,
            trade: worker ? worker.trade || null : null,
            quantity: Number(l.quantity),
            unit: l.unit,
            rate: moneyStr(l.rate),
            currency: l.currency,
            amount: moneyStr(l.amount),
            status: l.status,
            notes: clipText(l.notes, 140),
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
      items: takeoffRows.map(function (row) {
        const srcs = sourcesByItemId.get(row.id) || [];
        const calc = computeTakeoffQuantity(row, srcs, catalogMeasurements);
        return {
          name: String(row.name || "").slice(0, 120),
          category: row.category || null,
          unit: row.unit,
          basis: row.basis,
          method: row.method || null,
          factor: row.factor !== null && row.factor !== undefined ? Number(row.factor) : null,
          quantity: calc.ok
            ? calc.value
            : row.manual_quantity !== null && row.manual_quantity !== undefined
              ? Number(row.manual_quantity)
              : null,
          quantityStatus: !calc.ok
            ? "calculation_unavailable"
            : row.basis === "manual"
              ? "manual_unverified_source"
              : "approved_derived",
          calculationError: calc.ok ? null : calc.error,
          sourceCount: srcs.length,
          sources: srcs.slice(0, 6).map(function (s) {
            return {
              fileName: docNameById.get(s.document_id) || String(s.document_id).slice(0, 8),
              candidateId: s.candidate_id,
              occurrence: s.occurrence,
            };
          }),
          notes: clipText(row.notes, 160),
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
      documents: boqRows.map(function (b) {
        return {
          id: b.id,
          title: String(b.title || "").slice(0, 120),
          reference: b.reference || null,
          revision: b.revision,
          status: b.status,
          issuedAt: b.issued_at || null,
          itemCount: boqItemCounts.get(b.id) || 0,
          estimatedTotalCost: boqHasAnyRate.get(b.id)
            ? moneyStr(boqCostTotals.get(b.id) || 0)
            : null,
        };
      }),
      items: boqItemRows.map(function (item) {
        const boq = boqById.get(item.boq_id) || null;
        const qty =
          item.quantity !== null && item.quantity !== undefined
            ? item.quantity
            : item.calculated_quantity;
        const hasRate = item.material_unit_rate !== null || item.labor_unit_rate !== null;
        const mat = typeof item.material_unit_rate === "number" ? item.material_unit_rate : 0;
        const lab = typeof item.labor_unit_rate === "number" ? item.labor_unit_rate : 0;
        return {
          boqTitle: boq ? boq.title : String(item.boq_id).slice(0, 8),
          boqStatus: boq ? boq.status : "unknown",
          itemNumber: item.item_number,
          section: item.section,
          category: item.category || null,
          description: clipText(item.description, 160),
          unit: item.unit || null,
          quantity: item.quantity !== null && item.quantity !== undefined ? item.quantity : null,
          calculatedQuantity:
            item.calculated_quantity !== null && item.calculated_quantity !== undefined
              ? item.calculated_quantity
              : null,
          basis: item.basis,
          materialUnitRate: item.material_unit_rate !== null ? moneyStr(item.material_unit_rate) : null,
          laborUnitRate: item.labor_unit_rate !== null ? moneyStr(item.labor_unit_rate) : null,
          estimatedLineTotal:
            qty !== null && qty !== undefined && hasRate ? moneyStr(qty * (mat + lab)) : null,
          notes: clipText(item.notes, 160),
        };
      }),
    },
    procurement: {
      workflowsAvailable: availability.procurementWorkflows,
      unavailableReason: reasons.procurementWorkflows,
      suppliers: supplierList.map(function (s) {
        return {
          name: String(s.name || "").slice(0, 120),
          supplies: Array.isArray(s.supplies) ? s.supplies.slice(0, 12) : [],
          contactName: s.contact_name || null,
        };
      }),
      items: procRows.map(function (p) {
        return {
          materialName: String(p.material_name || "").slice(0, 140),
          description: clipText(p.description, 160),
          requiredQuantity: Number(p.required_quantity),
          unit: p.unit,
          boqReference: p.boq_reference || null,
          phase: p.phase || null,
          requiredDate: p.required_date || null,
          priority: p.priority,
          status: p.status,
          deliveredQuantity: deliveredByItem.get(p.id) || 0,
          plannedDeliveryQuantity: plannedByItem.get(p.id) || 0,
          notes: clipText(p.notes, 160),
        };
      }),
      purchaseEstimates: estimateRows.map(function (e) {
        const lines = estimateLinesById.get(e.id) || [];
        return {
          documentNumber: e.document_number,
          revision: e.revision,
          status: e.status,
          documentDate: e.document_date,
          plannedDeliveryDate: e.planned_delivery_date || null,
          supplierName: e.supplier_name || null,
          currency: e.currency,
          grandTotal: moneyStr(e.grand_total),
          kind: "indicative_estimate_not_quotation",
          lines: lines.slice(0, 15).map(function (l) {
            return {
              materialName: String(l.material_name || "").slice(0, 120),
              quantity: Number(l.quantity),
              unit: l.unit,
              estimatedUnitPrice: moneyStr(l.estimated_unit_price),
              lineTotal: moneyStr(l.line_total),
            };
          }),
        };
      }),
      priceCatalog: (priceCatalogRes.error ? [] : priceCatalogRes.data).map(function (c) {
        return {
          material: String(c.material || "").slice(0, 120),
          unit: c.unit,
          estimatedPrice: moneyStr(c.estimated_price),
          currency: c.currency,
          priceDate: c.price_date,
          sourceRef: c.source_ref || null,
          kind: "indicative_estimate_not_quotation",
        };
      }),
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
  return Object.assign({}, context, {
    advisorChecks: buildAdvisorChecks(context),
  });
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

function processSseLine(rawLine, controller, encoder, stats) {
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

  if (stats && obj && Array.isArray(obj.candidates)) {
    const candidate = asPlainObject(obj.candidates[0]);
    if (candidate && typeof candidate.finishReason === "string") {
      stats.finishReason = candidate.finishReason;
    }
    const content = candidate ? asPlainObject(candidate.content) : null;
    if (content && Array.isArray(content.parts)) {
      for (let i = 0; i < content.parts.length; i += 1) {
        const part = asPlainObject(content.parts[i]);
        if (part && part.thought === true) {
          stats.sawThoughtPart = true;
          break;
        }
      }
    }
  }

  const chunkText = extractSseText(parsed);
  if (chunkText) {
    if (stats) stats.emittedAnyText = true;
    controller.enqueue(encoder.encode(chunkText));
  }
}

async function createStreamResponse(env, context, messages, signal, corsHeaders, timings) {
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

  const geminiStart = performance.now();
  let upstream;
  try {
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
            parts: [{ text: buildSystemPrompt(context) }],
          },
          contents,
          generationConfig: {
            maxOutputTokens: MAX_OUTPUT_TOKENS,
            thinkingConfig: { thinkingLevel: "LOW" },
          },
        }),
      },
      GEMINI_TTFT_TIMEOUT_MS,
      signal,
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
      const stats = {
        emittedAnyText: false,
        sawThoughtPart: false,
        finishReason: /** @type {string | undefined} */ (undefined),
      };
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
            processSseLine(line, controller, encoder, stats);
            newlineIndex = buffer.indexOf("\n");
          }
        }
        buffer += decoder.decode();
        if (buffer.trim() && !(signal && signal.aborted)) {
          processSseLine(buffer, controller, encoder, stats);
        }
        if (!stats.emittedAnyText && !(signal && signal.aborted)) {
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

  const timingParts = [];
  if (timings && typeof timings.authMs === "number") {
    timingParts.push("auth;dur=" + Math.round(timings.authMs));
  }
  if (timings && typeof timings.dbMs === "number") {
    timingParts.push("db;dur=" + Math.round(timings.dbMs));
  }
  timingParts.push("gemini_ttft;dur=" + geminiHeadersMs);

  const headers = withSecurityHeaders(corsHeaders);
  headers.set("Content-Type", "text/plain; charset=utf-8");
  headers.set("X-Accel-Buffering", "no");
  headers.set("Server-Timing", timingParts.join(", "));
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

  const authStart = performance.now();
  let auth;
  try {
    auth = await authenticateRequest(request, env);
  } catch (error) {
    const classified = classifyError(error);
    return jsonError(classified.status, classified.message, cors.headers);
  }
  const authMs = performance.now() - authStart;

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
    const dbStart = performance.now();
    const context = await loadProjectContext(auth, validated.projectId, validated.messages);
    const dbMs = performance.now() - dbStart;
    return await createStreamResponse(
      env,
      context,
      validated.messages,
      request.signal,
      cors.headers,
      { authMs, dbMs },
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
