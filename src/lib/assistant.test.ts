import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockGenerateContentStream, mockGoogleGenAIOptions, mockCreateClient } = vi.hoisted(() => ({
  mockGenerateContentStream: vi.fn(),
  mockGoogleGenAIOptions: [] as Array<Record<string, unknown>>,
  mockCreateClient: vi.fn(),
}));

vi.mock("@google/genai", () => ({
  ThinkingLevel: { LOW: "LOW", MEDIUM: "MEDIUM", HIGH: "HIGH", MINIMAL: "MINIMAL" },
  GoogleGenAI: class MockGoogleGenAI {
    models = { generateContentStream: mockGenerateContentStream };
    constructor(options: Record<string, unknown>) {
      mockGoogleGenAIOptions.push(options);
    }
  },
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: mockCreateClient,
}));

import {
  ASSISTANT_MODEL,
  assistantRequestSchema,
  buildAssistantSystemPrompt,
  buildGeminiContents,
  classifyGatewayError,
  extractBearerToken,
  extractProviderErrorInfo,
  MAX_HISTORY_MESSAGES,
  trimHistoryForModel,
} from "./assistant";
import {
  authenticateAssistantRequest,
  createAssistantStreamResponse,
  loadProjectAssistantContext,
} from "./assistant.server";
import { handleAssistantPost } from "@/routes/api/assistant";

const PROJECT_ID = "00000000-0000-4000-8000-000000000001";
const ORG_ID = "00000000-0000-4000-8000-000000000099";
const FAKE_JWT = "aaa.bbb.ccc";

class FakeApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

function makeFakeSupabase(options?: {
  projectRow?: Record<string, unknown> | null;
  claimsError?: Error | null;
  claimsSub?: string | null;
  legacyMissing?: boolean;
  calls?: Array<{ table: string; filters: Array<[string, string, unknown]> }>;
}) {
  const calls = options?.calls ?? [];
  const projectRow =
    options?.projectRow === undefined
      ? {
          id: PROJECT_ID,
          org_id: ORG_ID,
          code: "PRJ-101",
          name: "Villa North",
          location: "Riyadh",
          status: "active",
          currency: "USD",
          original_budget: 100000,
          contract_value: 140000,
        }
      : options.projectRow;

  const missingError = { code: "PGRST205", message: "Could not find the table in schema cache" };

  return {
    auth: {
      getClaims: vi.fn().mockResolvedValue({
        data: options?.claimsSub === null ? null : { claims: { sub: options?.claimsSub ?? "user-1" } },
        error: options?.claimsError ?? null,
      }),
    },
    from(table: string) {
      const record = { table, filters: [] as Array<[string, string, unknown]> };
      calls.push(record);
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: (col: string, val: unknown) => {
          record.filters.push(["eq", col, val]);
          return chain;
        },
        order: () => chain,
        limit: () => {
          if (
            options?.legacyMissing &&
            ["takeoff_items", "boqs", "measurement_review_events", "procurement_items", "receivable_lines"].includes(table)
          ) {
            return Promise.resolve({ data: null, error: missingError });
          }
          if (table === "documents") {
            return Promise.resolve({
              data: [
                {
                  file_name: "plan-a.pdf",
                  mime_type: "application/pdf",
                  status: "needs_review",
                  extraction_issues: ["Unverified annotation"],
                  extracted_data: {
                    checksum: "abcdef1234567890",
                    inspection: { format: "pdf", pageCount: 2, warnings: ["Page-space only"] },
                    measurements: {
                      status: "requires_verification",
                      candidates: [
                        {
                          id: "c1",
                          page: 1,
                          value: 4.5,
                          unit: "m",
                          suggestedType: "wall_length",
                          method: "explicit_text_annotation",
                          verification: "required",
                          text: "4.5 m",
                        },
                      ],
                    },
                  },
                },
              ],
              error: null,
            });
          }
          return Promise.resolve({ data: [], error: null });
        },
        maybeSingle: () =>
          Promise.resolve({ data: table === "projects" ? projectRow : null, error: null }),
        then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => {
          const tableData: Record<string, unknown[]> = {
            expenses: [
              {
                id: "e1",
                project_id: PROJECT_ID,
                category_id: null,
                supplier_id: null,
                purchase_order_id: null,
                currency: "USD",
                total_amount: 25000,
                transaction_date: "2026-01-10",
                status: "recorded",
                approval_status: "approved",
                needs_review: false,
              },
            ],
            purchase_orders: [],
            budget_revisions: [],
            receivables: [
              { id: "r1", project_id: PROJECT_ID, currency: "USD", total_amount: 50000, status: "issued" },
              { id: "r2", project_id: PROJECT_ID, currency: "USD", total_amount: 12000, status: "draft" },
            ],
            payments: [],
            exchange_rates: [],
          };
          return Promise.resolve({ data: tableData[table] ?? [], error: null }).then(resolve, reject);
        },
      };
      return chain;
    },
  };
}

describe("assistant helpers & validation", () => {
  it("extracts only valid 3-segment Bearer tokens", () => {
    expect(extractBearerToken(new Request("http://localhost/api/assistant"))).toBeNull();
    expect(
      extractBearerToken(
        new Request("http://localhost/api/assistant", { headers: { Authorization: "Basic abc" } }),
      ),
    ).toBeNull();
    expect(
      extractBearerToken(
        new Request("http://localhost/api/assistant", { headers: { Authorization: "Bearer bad" } }),
      ),
    ).toBeNull();
    expect(
      extractBearerToken(
        new Request("http://localhost/api/assistant", { headers: { Authorization: `Bearer ${FAKE_JWT}` } }),
      ),
    ).toBe(FAKE_JWT);
  });

  it("validates request schema and trims conversation history to the latest 8 messages", () => {
    const valid = assistantRequestSchema.safeParse({
      projectId: PROJECT_ID,
      messages: [{ role: "user", content: "What is the budget?" }],
    });
    expect(valid.success).toBe(true);

    expect(
      assistantRequestSchema.safeParse({
        projectId: "not-a-uuid",
        messages: [{ role: "user", content: "Hi" }],
      }).success,
    ).toBe(false);

    expect(
      assistantRequestSchema.safeParse({
        projectId: PROJECT_ID,
        messages: [{ role: "assistant", content: "Hello" }],
      }).success,
    ).toBe(false);

    const longHistory = Array.from({ length: 12 }, (_, idx) => ({
      role: (idx % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content: `msg-${idx}`,
    }));
    const trimmed = trimHistoryForModel(longHistory);
    expect(trimmed).toHaveLength(MAX_HISTORY_MESSAGES);
    expect(trimmed[0]?.content).toBe("msg-4");
    expect(trimmed.at(-1)?.content).toBe("msg-11");
  });

  it("classifies Gemini API errors safely without leaking internal details", () => {
    expect(ASSISTANT_MODEL).toBe("gemini-helium");

    const creditErr = new FakeApiError("internal detail should not leak", 402);
    expect(classifyGatewayError(creditErr)).toEqual({
      status: 402,
      message: "AI assistant is paused because AI credits are exhausted. Add credits and try again.",
    });

    const rateErr = new FakeApiError("rate limited secret", 429, "RESOURCE_EXHAUSTED");
    expect(classifyGatewayError(rateErr)).toEqual({
      status: 429,
      message: "AI assistant is temporarily rate-limited. Wait a moment and try again.",
    });

    expect(classifyGatewayError(new Error("RESOURCE_EXHAUSTED quota secret"))).toEqual({
      status: 429,
      message: "AI assistant is temporarily rate-limited. Wait a moment and try again.",
    });

    const auth401 = new FakeApiError("bad key secret", 401, "UNAUTHENTICATED");
    expect(classifyGatewayError(auth401)).toEqual({
      status: 503,
      message: "AI assistant service is not available right now. Check workspace AI configuration.",
    });

    const auth403 = new FakeApiError("forbidden secret", 403, "PERMISSION_DENIED");
    expect(classifyGatewayError(auth403)).toEqual({
      status: 503,
      message: "AI assistant access is denied right now. Check workspace AI configuration.",
    });

    const invalidKey400 = new FakeApiError("API key not valid. Please pass a valid API key.", 400);
    expect(classifyGatewayError(invalidKey400)).toEqual({
      status: 503,
      message: "AI assistant service is not available right now. Check workspace AI configuration.",
    });

    const wrappedArrayBody400 = {
      name: "BadRequestError",
      status: 400,
      message: '400 API error occurred: {"httpMeta":{"response":{},"request":{}}}',
      body: JSON.stringify([
        {
          error: {
            code: 400,
            status: "INVALID_ARGUMENT",
            message: "API key not valid. Please pass a valid API key.",
            details: [{ reason: "API_KEY_INVALID" }],
          },
        },
      ]),
    };
    expect(classifyGatewayError(wrappedArrayBody400)).toEqual({
      status: 503,
      message: "AI assistant service is not available right now. Check workspace AI configuration.",
    });

    const badRequest400 = new FakeApiError("Invalid argument detail secret", 400, "INVALID_ARGUMENT");
    expect(classifyGatewayError(badRequest400)).toEqual({
      status: 502,
      message: "The AI request could not be processed right now. Please try again.",
    });

    expect(classifyGatewayError({ code: "missing_credentials" })).toEqual({
      status: 503,
      message: "AI assistant service is not available right now. Check workspace AI configuration.",
    });

    expect(classifyGatewayError({ code: "configuration_error" })).toEqual({
      status: 503,
      message: "AI assistant service is not available right now. Check workspace AI configuration.",
    });

    const notFound = new FakeApiError("model missing secret", 404, "NOT_FOUND");
    expect(classifyGatewayError(notFound)).toEqual({
      status: 502,
      message: "The configured AI model is not available right now. Check workspace AI configuration.",
    });

    const timeoutErr = Object.assign(new Error("fetch failed"), {
      cause: { code: "UND_ERR_CONNECT_TIMEOUT" },
    });
    expect(classifyGatewayError(timeoutErr)).toEqual({
      status: 504,
      message: "The AI service timed out before replying. Please try again.",
    });

    const doubleStringifiedErr = {
      name: "ApiError",
      status: 400,
      message: JSON.stringify({
        error: {
          code: 400,
          status: "Bad Request",
          message: JSON.stringify({
            error: {
              code: 400,
              status: "INVALID_ARGUMENT",
              message: "API key not valid. Please pass a valid API key.",
              details: [{ reason: "API_KEY_INVALID" }],
            },
          }),
        },
      }),
    };
    expect(extractProviderErrorInfo(doubleStringifiedErr)).toMatchObject({
      httpStatus: 400,
      code: "API_KEY_INVALID",
    });
    expect(classifyGatewayError(doubleStringifiedErr)).toEqual({
      status: 503,
      message: "AI assistant service is not available right now. Check workspace AI configuration.",
    });

    const serviceUnavailable = new FakeApiError("backend down", 503, "UNAVAILABLE");
    expect(classifyGatewayError(serviceUnavailable)).toEqual({
      status: 503,
      message: "The AI service is temporarily unavailable. Please try again in a moment.",
    });

    expect(
      buildGeminiContents([
        { role: "assistant", content: "Orphan greeting" },
        { role: "user", content: "Q1" },
        { role: "user", content: "Q2" },
        { role: "assistant", content: "A1" },
        { role: "user", content: "Q3" },
      ]),
    ).toEqual([
      { role: "user", parts: [{ text: "Q1" }, { text: "Q2" }] },
      { role: "model", parts: [{ text: "A1" }] },
      { role: "user", parts: [{ text: "Q3" }] },
    ]);

    const generic = classifyGatewayError(new Error("AIza-secret-key boom"));
    expect(generic.status).toBe(502);
    expect(generic.message).not.toContain("AIza-secret-key");
  });
});

describe("assistant auth, project scoping & streaming", () => {
  const prevUrl = process.env["SUPABASE_URL"];
  const prevKey = process.env["SUPABASE_PUBLISHABLE_KEY"];
  const prevGeminiKey = process.env["GEMINI_API_KEY"];

  beforeEach(() => {
    vi.clearAllMocks();
    mockGoogleGenAIOptions.length = 0;
    process.env["SUPABASE_URL"] = "https://example.supabase.co";
    process.env["SUPABASE_PUBLISHABLE_KEY"] = "sb_publishable_test";
    process.env["GEMINI_API_KEY"] = "test-gemini-key";
  });

  afterEach(() => {
    if (prevUrl === undefined) delete process.env["SUPABASE_URL"];
    else process.env["SUPABASE_URL"] = prevUrl;
    if (prevKey === undefined) delete process.env["SUPABASE_PUBLISHABLE_KEY"];
    else process.env["SUPABASE_PUBLISHABLE_KEY"] = prevKey;
    if (prevGeminiKey === undefined) delete process.env["GEMINI_API_KEY"];
    else process.env["GEMINI_API_KEY"] = prevGeminiKey;
  });

  it("rejects unauthenticated requests and missing server env vars", async () => {
    const unauth = await handleAssistantPost(
      new Request("http://localhost/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: PROJECT_ID, messages: [{ role: "user", content: "Hi" }] }),
      }),
    );
    expect(unauth.status).toBe(401);

    delete process.env["SUPABASE_URL"];
    await expect(
      authenticateAssistantRequest(
        new Request("http://localhost/api/assistant", {
          headers: { Authorization: `Bearer ${FAKE_JWT}` },
        }),
      ),
    ).rejects.toMatchObject({ status: 503 });
  });

  it("scopes every query to the requested project and marks unprovisioned modules unavailable", async () => {
    const calls: Array<{ table: string; filters: Array<[string, string, unknown]> }> = [];
    const sb = makeFakeSupabase({ legacyMissing: true, calls });

    const ctx = await loadProjectAssistantContext(sb as never, PROJECT_ID);

    expect(ctx.project.id).toBe(PROJECT_ID);
    expect(ctx.financials.actualCost).toBe("25000.00");
    expect(ctx.financials.recordCounts.issuedInvoices).toBe(1);
    expect(ctx.financials.recordCounts.draftInvoices).toBe(1);
    expect(ctx.drawings.items[0]?.unverifiedSamples[0]?.verification).toBe("required");
    expect(ctx.moduleAvailability).toEqual({
      takeoff: false,
      boq: false,
      measurementReviews: false,
      procurementWorkflows: false,
      invoiceDraftLines: false,
    });
    expect(ctx.unavailableReason.boq).toContain("not provisioned");

    for (const table of ["expenses", "purchase_orders", "budget_revisions", "receivables", "payments"]) {
      const entry = calls.find((c) => c.table === table);
      expect(entry?.filters).toContainEqual(["eq", "project_id", PROJECT_ID]);
    }
    const docsCall = calls.find((c) => c.table === "documents");
    expect(docsCall?.filters).toContainEqual(["eq", "org_id", ORG_ID]);
    expect(docsCall?.filters).toContainEqual(["eq", "project_id", PROJECT_ID]);

    const prompt = buildAssistantSystemPrompt(ctx);
    expect(prompt).toContain("EXTRACTED / UNVERIFIED");
    expect(prompt).toContain("plan-a.pdf");
    expect(prompt).toContain("moduleAvailability");
  });

  it("returns 404 when the requested project is not accessible", async () => {
    const sb = makeFakeSupabase({ projectRow: null });
    await expect(loadProjectAssistantContext(sb as never, PROJECT_ID)).rejects.toMatchObject({
      status: 404,
    });
  });

  it("streams Gemini generateContentStream text chunks and preserves multi-turn history", async () => {
    const sb = makeFakeSupabase({ legacyMissing: true });
    mockCreateClient.mockReturnValue(sb);

    mockGenerateContentStream.mockImplementationOnce(async function* () {
      yield {
        candidates: [
          {
            content: {
              parts: [
                { text: "internal thought", thought: true },
                { text: "Budget is " },
              ],
            },
          },
        ],
      };
      yield { text: undefined };
      yield { text: "$100,000 [Project]." };
    });

    const okRes = await handleAssistantPost(
      new Request("http://localhost/api/assistant", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${FAKE_JWT}`,
        },
        body: JSON.stringify({
          projectId: PROJECT_ID,
          messages: [
            { role: "user", content: "Hi" },
            { role: "assistant", content: "Hello" },
            { role: "user", content: "Summarize budget" },
          ],
        }),
      }),
    );

    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("Cache-Control")).toBe("no-store");
    expect(okRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await okRes.text()).toBe("Budget is $100,000 [Project].");

    expect(mockGoogleGenAIOptions[0]).toMatchObject({
      apiKey: "test-gemini-key",
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });
    expect(mockGenerateContentStream).toHaveBeenCalledWith({
      model: "gemini-helium",
      contents: [
        { role: "user", parts: [{ text: "Hi" }] },
        { role: "model", parts: [{ text: "Hello" }] },
        { role: "user", parts: [{ text: "Summarize budget" }] },
      ],
      config: expect.objectContaining({
        systemInstruction: expect.stringContaining("PROJECT CONTEXT JSON:"),
        maxOutputTokens: 900,
        thinkingConfig: { thinkingLevel: "LOW" },
        abortSignal: expect.any(AbortSignal),
      }),
    });

    mockGenerateContentStream.mockRejectedValueOnce(new FakeApiError("no credits", 402));
    const creditRes = await handleAssistantPost(
      new Request("http://localhost/api/assistant", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${FAKE_JWT}`,
        },
        body: JSON.stringify({
          projectId: PROJECT_ID,
          messages: [{ role: "user", content: "Hi" }],
        }),
      }),
    );
    expect(creditRes.status).toBe(402);
    expect((await creditRes.json()) as { error: string }).toMatchObject({
      error: expect.stringContaining("credits are exhausted"),
    });

    mockGenerateContentStream.mockRejectedValueOnce(
      new FakeApiError("quota hit", 429, "RESOURCE_EXHAUSTED"),
    );
    const rateRes = await handleAssistantPost(
      new Request("http://localhost/api/assistant", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${FAKE_JWT}`,
        },
        body: JSON.stringify({
          projectId: PROJECT_ID,
          messages: [{ role: "user", content: "Hi" }],
        }),
      }),
    );
    expect(rateRes.status).toBe(429);

    const ctx = await loadProjectAssistantContext(sb as never, PROJECT_ID);
    mockGenerateContentStream.mockImplementationOnce(async function* () {
      yield { text: "Partial " };
      throw new Error("boom secret");
    });
    const interrupted = await createAssistantStreamResponse({
      context: ctx,
      messages: [{ role: "user", content: "Hi" }],
      signal: new AbortController().signal,
    });
    const interruptedText = await interrupted.text();
    expect(interruptedText).toContain("Partial ");
    expect(interruptedText).toContain("[Stream interrupted.");
    expect(interruptedText).not.toContain("boom secret");
  });

  it("extracts nested error.body payloads and logs only stage, name, code, httpStatus, and requestId", async () => {
    const sb = makeFakeSupabase({ legacyMissing: true });
    mockCreateClient.mockReturnValue(sb);
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    mockGenerateContentStream.mockRejectedValueOnce(
      Object.assign(new Error('400 API error occurred: {"httpMeta":{"response":{},"request":{}}}'), {
        name: "ApiError",
        status: 400,
        headers: new Headers({ "x-request-id": "req-abc-123" }),
        body: JSON.stringify([
          {
            error: {
              code: 400,
              status: "INVALID_ARGUMENT",
              message: "API key AIzaVerySecretKey123456 not valid",
              details: [{ reason: "API_KEY_INVALID" }],
            },
          },
        ]),
      }),
    );

    const res = await handleAssistantPost(
      new Request("http://localhost/api/assistant", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${FAKE_JWT}`,
        },
        body: JSON.stringify({
          projectId: PROJECT_ID,
          messages: [{ role: "user", content: "SUPER_SECRET_PROMPT_TEXT" }],
        }),
      }),
    );

    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe(
      "AI assistant service is not available right now. Check workspace AI configuration.",
    );
    expect(body.error).not.toContain("GEMINI_API_KEY");
    expect(body.error).not.toContain("AIzaVerySecretKey123456");

    expect(consoleSpy).toHaveBeenCalledTimes(1);
    const [label, payload] = consoleSpy.mock.calls[0] as [string, Record<string, unknown>];
    expect(label).toBe("Project assistant provider failed");
    expect(Object.keys(payload).sort()).toEqual([
      "code",
      "httpStatus",
      "name",
      "requestId",
      "stage",
    ]);
    expect(payload["name"]).toBe("ApiError");
    expect(payload["code"]).toBe("API_KEY_INVALID");
    expect(payload["httpStatus"]).toBe(400);
    expect(payload["requestId"]).toBe("req-abc-123");
    expect(payload["stage"]).toBe("request");
    expect(JSON.stringify(payload)).not.toContain("AIzaVerySecretKey123456");
    expect(JSON.stringify(payload)).not.toContain(FAKE_JWT);
    expect(JSON.stringify(payload)).not.toContain("SUPER_SECRET_PROMPT_TEXT");

    consoleSpy.mockRestore();
  });

  it("returns HTTP 503 and logs safe missing_credentials metadata without calling Gemini when GEMINI_API_KEY is missing", async () => {
    const sb = makeFakeSupabase({ legacyMissing: true });
    mockCreateClient.mockReturnValue(sb);
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    delete process.env["GEMINI_API_KEY"];
    const missingRes = await handleAssistantPost(
      new Request("http://localhost/api/assistant", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${FAKE_JWT}`,
        },
        body: JSON.stringify({
          projectId: PROJECT_ID,
          messages: [{ role: "user", content: "Summarize budget" }],
        }),
      }),
    );

    expect(missingRes.status).toBe(503);
    expect((await missingRes.json()) as { error: string }).toEqual({
      error: "AI assistant service is not available right now. Check workspace AI configuration.",
    });
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(consoleSpy).toHaveBeenCalledWith("Project assistant provider failed", {
      stage: "config",
      name: "MissingApiKey",
      code: "missing_credentials",
      httpStatus: 503,
      requestId: undefined,
    });

    consoleSpy.mockRestore();
  });
});
