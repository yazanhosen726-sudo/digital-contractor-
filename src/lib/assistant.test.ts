import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockCreateClient } = vi.hoisted(() => ({
  mockCreateClient: vi.fn(),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: mockCreateClient,
}));

import {
  ASSISTANT_MODEL,
  assistantRequestSchema,
  buildAssistantAdvisorChecks,
  buildAssistantSystemPrompt,
  buildGeminiContents,
  classifyGatewayError,
  compactContextForPrompt,
  extractBearerToken,
  extractProviderErrorInfo,
  MAX_HISTORY_MESSAGES,
  selectAssistantDomains,
  trimHistoryForModel,
  type ProjectAssistantContext,
} from "./assistant";
import {
  AUTH_TIMEOUT_MS,
  authenticateAssistantRequest,
  CORE_DB_TIMEOUT_MS,
  createAssistantStreamResponse,
  fetchWithTimeout,
  GEMINI_TTFT_TIMEOUT_MS,
  loadProjectAssistantContext,
  OPTIONAL_DB_TIMEOUT_MS,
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
  documents?: Record<string, unknown>[];
  tableOverrides?: Record<string, { data: unknown[] | null; error: unknown }>;
  calls?: Array<{ table: string; filters: Array<[string, string, unknown]>; select?: string }>;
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
  const legacyTables = [
    "takeoff_items",
    "boqs",
    "measurement_review_events",
    "procurement_items",
    "receivable_lines",
  ];

  const defaultDocs = [
    {
      id: "doc-1",
      file_name: "plan-a.pdf",
      kind: "drawing",
      mime_type: "application/pdf",
      size_bytes: 2048,
      status: "needs_review",
      created_at: "2026-01-05T10:00:00Z",
      extraction_model: "unpdf-1.4.0",
      extraction_issues: ["Unverified annotation"],
      extracted_data: {
        checksum: "abcdef1234567890",
        inspection: {
          format: "pdf",
          pageCount: 2,
          warnings: ["Page-space only"],
          pages: [{ page: 1, textItems: [{ text: "Wall length 4.5 m" }] }],
        },
        measurements: {
          version: 1,
          sourceChecksum: "abcdef1234567890",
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
  ];

  return {
    auth: {
      getClaims: vi.fn().mockResolvedValue({
        data: options?.claimsSub === null ? null : { claims: { sub: options?.claimsSub ?? "user-1" } },
        error: options?.claimsError ?? null,
      }),
    },
    from(table: string) {
      const record: { table: string; filters: Array<[string, string, unknown]>; select?: string } = {
        table,
        filters: [],
      };
      calls.push(record);
      const resolveTable = (): { data: unknown[] | null; error: unknown } => {
        if (options?.legacyMissing && legacyTables.includes(table)) {
          return { data: null, error: missingError };
        }
        if (table === "documents") {
          return { data: options?.documents ?? defaultDocs, error: null };
        }
        if (options?.tableOverrides && table in options.tableOverrides) {
          return options.tableOverrides[table]!;
        }
        const tableData: Record<string, unknown[]> = {
          expenses: [
            {
              id: "e1",
              project_id: PROJECT_ID,
              category_id: null,
              supplier_id: null,
              purchase_order_id: null,
              invoice_number: "INV-EXP-1",
              description: "Concrete pour",
              currency: "USD",
              total_amount: 25000,
              transaction_date: "2026-01-10",
              status: "recorded",
              approval_status: "approved",
              needs_review: false,
              review_reasons: [],
            },
          ],
          purchase_orders: [],
          budget_revisions: [],
          receivables: [
            { id: "r1", project_id: PROJECT_ID, reference: "INV-001", issue_date: "2026-01-01", due_date: null, currency: "USD", total_amount: 50000, status: "issued", source_boq_id: null, notes: null },
            { id: "r2", project_id: PROJECT_ID, reference: "INV-002", issue_date: "2026-01-02", due_date: null, currency: "USD", total_amount: 12000, status: "draft", source_boq_id: null, notes: null },
          ],
          payments: [],
          exchange_rates: [],
        };
        return { data: tableData[table] ?? [], error: null };
      };
      const chain: Record<string, unknown> = {
        select: (cols?: string) => {
          if (cols !== undefined) record.select = cols;
          return chain;
        },
        eq: (col: string, val: unknown) => {
          record.filters.push(["eq", col, val]);
          return chain;
        },
        in: (col: string, vals: unknown[]) => {
          record.filters.push(["in", col, vals]);
          return chain;
        },
        order: () => chain,
        limit: () => Promise.resolve(resolveTable()),
        maybeSingle: () => {
          if (table === "projects") return Promise.resolve({ data: projectRow, error: null });
          const res = resolveTable();
          return Promise.resolve({ data: res.data?.[0] ?? null, error: res.error });
        },
        then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
          Promise.resolve(resolveTable()).then(resolve, reject),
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
    process.env["SUPABASE_URL"] = "https://example.supabase.co";
    process.env["SUPABASE_PUBLISHABLE_KEY"] = "sb_publishable_test";
    process.env["GEMINI_API_KEY"] = "test-gemini-key";
  });

  afterEach(() => {
    vi.unstubAllGlobals();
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
    expect(prompt).toContain("approved/recorded figures");
    expect(prompt).toContain("indicative estimates");
    expect(prompt).toContain("plan-a.pdf");
    expect(prompt).toContain("moduleAvailability");
  });

  it("loads full project details, documents, reviews, takeoff, BOQ, financial details, and procurement", async () => {
    const sb = makeFakeSupabase({
      projectRow: {
        id: PROJECT_ID,
        org_id: ORG_ID,
        code: "PRJ-202",
        name: "Tower B",
        client_id: "client-1",
        location: "Amman",
        status: "active",
        start_date: "2026-01-01",
        expected_completion_date: "2026-12-31",
        currency: "USD",
        original_budget: 200000,
        contract_value: 260000,
        notes: "Fast-track concrete shell",
      },
      documents: [
        {
          id: "doc-pdf",
          file_name: "structural.pdf",
          kind: "drawing",
          mime_type: "application/pdf",
          size_bytes: 4096,
          status: "needs_review",
          created_at: "2026-01-05T10:00:00Z",
          extraction_model: "unpdf-1.4.0",
          extraction_issues: [],
          extracted_data: {
            checksum: "checksum-pdf",
            inspection: {
              format: "pdf",
              pageCount: 2,
              warnings: [],
              pages: [{ page: 1, textItems: [{ text: "Slab" }, { text: "thickness 250 mm" }] }],
            },
            measurements: {
              version: 2,
              sourceChecksum: "checksum-pdf",
              status: "requires_verification",
              candidates: [
                { id: "c1", page: 1, value: 4, unit: "m", suggestedType: "length", method: "text", verification: "required", text: "4 m" },
                { id: "c2", page: 1, value: 5, unit: "m", suggestedType: "length", method: "text", verification: "required", text: "5 m" },
              ],
            },
          },
        },
        {
          id: "doc-dxf",
          file_name: "floor.dxf",
          kind: "drawing",
          mime_type: "image/vnd.dxf",
          size_bytes: 8192,
          status: "needs_review",
          created_at: "2026-01-06T10:00:00Z",
          extraction_model: "dxf-parser-1.1.2",
          extraction_issues: [],
          extracted_data: {
            checksum: "checksum-dxf",
            inspection: {
              format: "dxf",
              pageCount: 1,
              warnings: [],
              cad: { units: "m", layers: ["WALLS", "DIMS"], entities: [{ id: "e1" }], dimensions: [{ layer: "DIMS", text: "6.0 m", value: 6 }], truncated: false },
            },
          },
        },
        {
          id: "doc-contract",
          file_name: "signed-contract.pdf",
          kind: "contract",
          mime_type: "application/pdf",
          size_bytes: 10240,
          status: "verified",
          created_at: "2026-01-02T10:00:00Z",
          extraction_model: null,
          extraction_issues: [],
          extracted_data: { summary: "Fixed-price lump sum contract" },
        },
      ],
      tableOverrides: {
        clients: { data: [{ name: "Apex Holdings", email: "pm@apex.example", phone: null, address: "Downtown" }], error: null },
        milestones: { data: [{ title: "Excavation", due_date: "2026-02-01", completed_at: "2026-01-28T00:00:00Z", verified: true, notes: null }], error: null },
        project_budget_lines: { data: [{ category_id: "cat-1", planned_amount: 90000, notes: "Concrete & steel" }], error: null },
        expense_categories: { data: [{ id: "cat-1", name: "Structure" }], error: null },
        suppliers: { data: [{ id: "sup-1", name: "ReadyMix Co", contact_name: "Omar", supplies: ["concrete"] }], error: null },
        workers: { data: [{ id: "w-1", name: "Ali", trade: "Mason" }], error: null },
        labor_entries: { data: [{ work_date: "2026-01-12", worker_id: "w-1", quantity: 2, unit: "days", rate: 100, currency: "USD", amount: 200, status: "recorded", notes: null }], error: null },
        measurement_review_events: {
          data: [
            { document_id: "doc-pdf", candidate_id: "c1", source_checksum: "checksum-pdf", action: "approved", corrected_value: 4.5, corrected_unit: "m", actor_id: "u1", created_at: "2026-01-07T10:00:00Z", note: "Checked on site" },
            { document_id: "doc-pdf", candidate_id: "c2", source_checksum: "checksum-pdf", action: "rejected", corrected_value: null, corrected_unit: null, actor_id: "u1", created_at: "2026-01-07T11:00:00Z", note: null },
          ],
          error: null,
        },
        takeoff_items: {
          data: [
            { id: "t1", name: "North Wall", category: "Walls", unit: "m", basis: "calculated", method: "individual", factor: null, manual_quantity: null, notes: null },
            { id: "t2", name: "Allowances", category: "Misc", unit: "ea", basis: "manual", method: null, factor: null, manual_quantity: 5, notes: "Allowance" },
          ],
          error: null,
        },
        takeoff_item_sources: {
          data: [{ item_id: "t1", document_id: "doc-pdf", candidate_id: "c1", source_checksum: "checksum-pdf", occurrence: 1 }],
          error: null,
        },
        boqs: { data: [{ id: "b1", title: "Main BOQ", reference: "BOQ-01", revision: 2, status: "issued", issued_at: "2026-01-08T00:00:00Z" }], error: null },
        boq_items: {
          data: [{ boq_id: "b1", item_number: "1.1", section: "Concrete", category: "Structure", description: "Footing concrete", unit: "m3", quantity: 10, calculated_quantity: 10, basis: "calculated", material_unit_rate: 100, labor_unit_rate: 20, notes: null }],
          error: null,
        },
        expense_lines: { data: [{ expense_id: "e1", item_name: "C30 Concrete", quantity: 200, unit: "m3", unit_price: 125, line_total: 25000, delivery_included: true }], error: null },
        receivable_lines: { data: [{ receivable_id: "r1", description: "Milestone 1", unit: "m3", quantity: 10, material_unit_rate: 100, labor_unit_rate: 20, line_total: 1200 }], error: null },
        procurement_items: { data: [{ id: "p1", material_name: "Rebar 16mm", description: null, required_quantity: 50, unit: "ton", boq_reference: "1.2", phase: "Foundation", required_date: "2026-02-15", priority: "high", status: "scheduled", notes: null }], error: null },
        procurement_deliveries: { data: [{ procurement_item_id: "p1", delivery_quantity: 15, status: "delivered" }, { procurement_item_id: "p1", delivery_quantity: 20, status: "planned" }], error: null },
        purchase_estimates: { data: [{ id: "est-1", document_number: "PE-001", revision: 1, status: "draft", document_date: "2026-01-09", planned_delivery_date: null, supplier_name: "SteelCo", currency: "USD", grand_total: 5000 }], error: null },
        purchase_estimate_lines: { data: [{ estimate_id: "est-1", material_name: "Rebar 16mm", quantity: 5, unit: "ton", estimated_unit_price: 1000, line_total: 5000 }], error: null },
        procurement_price_catalog: { data: [{ material: "Cement", unit: "bag", estimated_price: 8, currency: "USD", price_date: "2026-01-01", source_ref: "Market avg" }], error: null },
      },
    });

    const ctx = await loadProjectAssistantContext(sb as never, PROJECT_ID);

    expect(ctx.project.client?.name).toBe("Apex Holdings");
    expect(ctx.project.milestones?.[0]).toMatchObject({ title: "Excavation", verified: true });
    expect(ctx.project.budgetLines?.[0]).toMatchObject({ categoryName: "Structure", plannedAmount: "90000.00" });
    expect(ctx.otherDocuments?.items[0]).toMatchObject({ fileName: "signed-contract.pdf", kind: "contract" });
    expect(ctx.drawings.items[0]?.textExcerpt).toContain("Slab thickness 250 mm");
    expect(ctx.drawings.items[0]?.reviewTotals).toEqual({ approved: 1, pending: 0, rejected: 1 });
    expect(ctx.drawings.items[0]?.approvedMeasurements?.[0]).toMatchObject({ candidateId: "c1", value: 4.5, unit: "m", corrected: true });
    expect(ctx.drawings.items[1]?.cadSummary).toMatchObject({ units: "m", entityCount: 1, dimensionCount: 1 });
    expect(ctx.takeoff?.items[0]).toMatchObject({ name: "North Wall", quantity: 4.5, quantityStatus: "approved_derived" });
    expect(ctx.takeoff?.items[1]).toMatchObject({ name: "Allowances", quantity: 5, quantityStatus: "manual_unverified_source" });
    expect(ctx.boq?.documents[0]).toMatchObject({ title: "Main BOQ", revision: 2, status: "issued", estimatedTotalCost: "1200.00" });
    expect(ctx.boq?.items[0]).toMatchObject({ itemNumber: "1.1", estimatedLineTotal: "1200.00" });
    expect(ctx.financials.details?.expenses[0]).toMatchObject({ invoiceNumber: "INV-EXP-1", isActualCost: true });
    expect(ctx.financials.details?.expenseLines[0]?.itemName).toBe("C30 Concrete");
    expect(ctx.financials.details?.invoiceLines[0]?.invoiceReference).toBe("INV-001");
    expect(ctx.financials.details?.laborEntries[0]).toMatchObject({ workerName: "Ali", trade: "Mason", amount: "200.00" });
    expect(ctx.procurement?.items[0]).toMatchObject({ materialName: "Rebar 16mm", deliveredQuantity: 15, plannedDeliveryQuantity: 20 });
    expect(ctx.procurement?.purchaseEstimates[0]?.kind).toBe("indicative_estimate_not_quotation");
    expect(ctx.procurement?.priceCatalog[0]?.kind).toBe("indicative_estimate_not_quotation");
    expect(ctx.advisorChecks?.budgetVsActual.varianceStatus).toBe("within_budget");
    expect(ctx.advisorChecks?.procurementGaps.shortfallItems[0]).toMatchObject({
      materialName: "Rebar 16mm",
      shortfall: 15,
    });
  });

  it("computes deterministic advisor checks and builds construction advisor prompt instructions", () => {
    const sampleContext: ProjectAssistantContext = {
      project: {
        id: PROJECT_ID,
        code: "PRJ-303",
        name: "Villa North",
        location: "Amman",
        status: "active",
        currency: "USD",
        originalBudget: "100000.00",
        contractValue: "130000.00",
        milestones: [
          { title: "Foundation Pour", dueDate: "2026-01-15", completedAt: null, verified: false, notes: null },
          { title: "Excavation", dueDate: "2026-01-05", completedAt: "2026-01-04", verified: true, notes: null },
        ],
        budgetLines: [
          { categoryName: "Concrete", plannedAmount: "60000.25", notes: null },
          { categoryName: "Steel", plannedAmount: "50000.50", notes: null },
        ],
      },
      financials: {
        source: "financialReport (approved/recorded records only)",
        approvedBudget: "100000.00",
        actualCost: "85000.00",
        openCommitments: "22000.00",
        remainingBudget: "15000.00",
        availableAfterCommitments: "-7000.00",
        budgetConsumptionPct: 85,
        projectedMargin: "23000.00",
        invoicedRevenueByCurrency: { USD: "40000.00" },
        receivablesByCurrency: { USD: "15000.00" },
        payablesByCurrency: { USD: "5000.00" },
        cashInByCurrency: { USD: "25000.00" },
        cashOutByCurrency: { USD: "80000.00" },
        netCashByCurrency: { USD: "-55000.00" },
        expensesNeedingReviewCount: 2,
        issues: ["missing_fx_rate"],
        recordCounts: {
          expenses: 4,
          purchaseOrders: 3,
          budgetRevisions: 1,
          issuedInvoices: 2,
          draftInvoices: 1,
          payments: 2,
        },
        details: {
          truncated: {
            expenses: false,
            purchaseOrders: true,
            invoices: false,
            budgetRevisions: false,
            payments: false,
            laborEntries: false,
            expenseLines: false,
            invoiceLines: false,
          },
          expenses: [
            {
              date: "2026-01-10",
              invoiceNumber: "EXP-1",
              description: "Concrete",
              supplierName: "ReadyMix",
              categoryName: "Concrete",
              currency: "USD",
              totalAmount: "85000.00",
              status: "recorded",
              approvalStatus: "approved",
              needsReview: false,
              reviewReasons: [],
              purchaseOrderId: null,
              isActualCost: true,
            },
            {
              date: "2026-01-18",
              invoiceNumber: "EXP-2",
              description: "Steel delivery",
              supplierName: "SteelCo",
              categoryName: "Steel",
              currency: "USD",
              totalAmount: "5000.00",
              status: "recorded",
              approvalStatus: "pending",
              needsReview: true,
              reviewReasons: ["Missing PO"],
              purchaseOrderId: null,
              isActualCost: false,
            },
          ],
          expenseLines: [],
          purchaseOrders: [
            { poNumber: "PO-1", supplierName: "SteelCo", orderDate: "2026-01-02", expectedDeliveryDate: null, currency: "USD", totalAmount: "22000.00", status: "issued", notes: null },
            { poNumber: "PO-2", supplierName: "ReadyMix", orderDate: "2026-01-03", expectedDeliveryDate: null, currency: "USD", totalAmount: "1000.00", status: "draft", notes: null },
            { poNumber: "PO-3", supplierName: "WoodCo", orderDate: "2026-01-01", expectedDeliveryDate: null, currency: "USD", totalAmount: "500.00", status: "closed", notes: null },
          ],
          invoices: [
            { reference: "INV-1", issueDate: "2026-01-01", dueDate: "2026-01-10", currency: "USD", totalAmount: "25000.00", status: "issued", sourceBoqId: "b1", notes: null },
            { reference: "INV-2", issueDate: "2026-01-20", dueDate: "2026-03-01", currency: "USD", totalAmount: "15000.00", status: "issued", sourceBoqId: null, notes: null },
            { reference: "DRAFT-1", issueDate: "2026-01-25", dueDate: null, currency: "USD", totalAmount: "8000.00", status: "draft", sourceBoqId: "b1", notes: null },
          ],
          invoiceLines: [],
          budgetRevisions: [
            { amountDelta: "15000.00", reason: "Extra steel", status: "pending", decidedAt: null, createdAt: "2026-01-19T00:00:00Z" },
          ],
          payments: [],
          laborEntries: [],
        },
      },
      drawings: {
        totalShown: 1,
        truncated: false,
        items: [
          {
            id: "doc-1",
            fileName: "plan.pdf",
            format: "pdf",
            status: "needs_review",
            pageCount: 1,
            checksumPrefix: "abc",
            warnings: [],
            extractedCandidateCount: 3,
            measurementStatus: "requires_verification",
            ocrError: null,
            reviewTotals: { approved: 1, pending: 2, rejected: 0 },
            unverifiedSamples: [],
          },
        ],
      },
      takeoff: {
        available: true,
        unavailableReason: null,
        totalItems: 2,
        truncated: false,
        items: [
          {
            name: "North Wall",
            category: "Walls",
            unit: "m",
            basis: "calculated",
            method: "individual",
            factor: null,
            quantity: 12.5,
            quantityStatus: "approved_derived",
            calculationError: null,
            sourceCount: 1,
            sources: [{ fileName: "plan.pdf", candidateId: "c1", occurrence: 1 }],
            notes: null,
          },
          {
            name: "Misc Allowance",
            category: "Misc",
            unit: "ea",
            basis: "manual",
            method: null,
            factor: null,
            quantity: 3,
            quantityStatus: "manual_unverified_source",
            calculationError: null,
            sourceCount: 0,
            sources: [],
            notes: null,
          },
        ],
      },
      boq: {
        available: true,
        costRatesAvailable: true,
        unavailableReason: null,
        totalDocuments: 2,
        truncatedDocuments: false,
        truncatedItems: false,
        documents: [
          { id: "b1", title: "Main BOQ", reference: "BOQ-1", revision: 1, status: "issued", issuedAt: "2026-01-05", itemCount: 2, estimatedTotalCost: "5000.00" },
          { id: "b2", title: "VO BOQ", reference: "BOQ-2", revision: 1, status: "draft", issuedAt: null, itemCount: 1, estimatedTotalCost: null },
        ],
        items: [
          {
            boqTitle: "Main BOQ",
            boqStatus: "issued",
            itemNumber: "1.1",
            section: "Masonry",
            category: "Walls",
            description: "  north   wall ",
            unit: "M",
            quantity: 15,
            calculatedQuantity: 15,
            basis: "manual",
            materialUnitRate: "100.00",
            laborUnitRate: "20.00",
            estimatedLineTotal: "1800.00",
            notes: null,
          },
          {
            boqTitle: "Main BOQ",
            boqStatus: "issued",
            itemNumber: "1.2",
            section: "Masonry",
            category: "Walls",
            description: "North Wall",
            unit: "m2",
            quantity: 40,
            calculatedQuantity: 40,
            basis: "manual",
            materialUnitRate: null,
            laborUnitRate: null,
            estimatedLineTotal: null,
            notes: null,
          },
        ],
      },
      procurement: {
        workflowsAvailable: true,
        unavailableReason: null,
        suppliers: [{ name: "SteelCo", supplies: ["rebar"], contactName: null }],
        items: [
          {
            materialName: "Rebar 16mm",
            description: null,
            requiredQuantity: 50,
            unit: "ton",
            boqReference: "2.1",
            phase: "Foundation",
            requiredDate: "2026-02-01",
            priority: "high",
            status: "scheduled",
            deliveredQuantity: 15,
            plannedDeliveryQuantity: 20,
            notes: null,
          },
        ],
        purchaseEstimates: [],
        priceCatalog: [],
      },
      moduleAvailability: {
        takeoff: true,
        boq: true,
        measurementReviews: true,
        procurementWorkflows: true,
        invoiceDraftLines: true,
      },
      unavailableReason: {
        takeoff: null,
        boq: null,
        measurementReviews: null,
        procurementWorkflows: null,
        invoiceDraftLines: null,
      },
      dataRules: {
        readOnly: true,
        approvedQuantitiesNote: "approved",
        extractedMeasurementsNote: "extracted",
      },
    };

    const checks = buildAssistantAdvisorChecks(sampleContext, { todayIso: "2026-02-01" });
    expect(checks.budgetVsActual).toMatchObject({
      varianceStatus: "over_committed",
      plannedBudgetLinesTotal: "110000.75",
      plannedLinesVsApprovedDiff: "10000.75",
    });
    expect(checks.invoicesAndReceivables).toMatchObject({
      draftCount: 1,
      issuedCount: 2,
      draftTotalsByCurrency: { USD: "8000.00" },
      issuedTotalsByCurrency: { USD: "40000.00" },
      overdueIssuedRefs: ["INV-1 (due 2026-01-10)"],
      boqLinkedCount: 2,
    });
    expect(checks.boqVsTakeoff.exactMatches).toHaveLength(1);
    expect(checks.boqVsTakeoff.exactMatches[0]).toMatchObject({
      itemNumber: "1.1",
      boqQuantity: 15,
      takeoffQuantity: 12.5,
      boqMinusTakeoff: 2.5,
      verificationStatus: "boq_issued_takeoff_approved",
    });
    expect(checks.procurementGaps).toMatchObject({
      draftPoCount: 1,
      openPoCount: 1,
      closedOrCancelledPoCount: 1,
      poTruncated: true,
    });
    expect(checks.procurementGaps.shortfallItems[0]).toMatchObject({
      materialName: "Rebar 16mm",
      shortfall: 15,
    });
    expect(checks.procurementGaps.verificationLimitation).toContain("PO line-item");
    expect(checks.verificationAndRisks).toMatchObject({
      expensesNeedingReviewCount: 2,
      unapprovedOrDraftExpenseCountInLoaded: 1,
      pendingBudgetRevisionsCountInLoaded: 1,
      unverifiedOverdueMilestones: ["Foundation Pour (due 2026-01-15)"],
      drawingsWithPendingOrUnreviewedCandidates: 1,
      manualTakeoffItemsCount: 1,
      draftBoqCount: 1,
      issuedBoqCount: 1,
      financialIssuesCount: 1,
      truncatedSections: ["financials.purchaseOrders"],
    });

    const prompt = buildAssistantSystemPrompt(sampleContext);
    expect(sampleContext.advisorChecks).toBeUndefined();
    expect(prompt).toContain("Project Advisor");
    expect(prompt).toContain("no more than 2 sentences");
    expect(prompt).toContain("التقييم العام / Overall assessment");
    expect(prompt).toContain("أهم النتائج الحرجة / Critical findings");
    expect(prompt).toContain("الإجراءات الموصى بها / Recommended actions");
    expect(prompt).toContain("120–180 Arabic words");
    expect(prompt).toContain("AT MOST ONE focused clarification question");
    expect(prompt).toContain("Never leave a sentence or section incomplete");
    expect(prompt).toContain("Never claim to have created, edited, approved, issued, saved, or deleted");
    expect(prompt).toContain("profitabilityGuard");
    expect(prompt).toContain('"varianceStatus":"over_committed"');
    expect(prompt).toContain('"boqMinusTakeoff":2.5');
  });

  it("returns 404 when the requested project is not accessible", async () => {
    const sb = makeFakeSupabase({ projectRow: null });
    await expect(loadProjectAssistantContext(sb as never, PROJECT_ID)).rejects.toMatchObject({
      status: 404,
    });
  });

  it("streams Gemini REST SSE text chunks and preserves multi-turn history", async () => {
    const sb = makeFakeSupabase({ legacyMissing: true });
    mockCreateClient.mockReturnValue(sb);
    const encoder = new TextEncoder();
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);

    fetchMock.mockResolvedValueOnce(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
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
                })}\n\n`,
              ),
            );
            controller.enqueue(encoder.encode(": keep-alive\n\n"));
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  candidates: [{ content: { parts: [{ text: "$100,000 [Project]." }] } }],
                })}\n\ndata: [DONE]\n\n`,
              ),
            );
            controller.close();
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ),
    );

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
    expect(okRes.headers.get("X-Accel-Buffering")).toBe("no");
    const serverTiming = okRes.headers.get("Server-Timing") ?? "";
    expect(serverTiming).toContain("auth;dur=");
    expect(serverTiming).toContain("db;dur=");
    expect(serverTiming).toContain("gemini_ttft;dur=");
    expect(await okRes.text()).toBe("Budget is $100,000 [Project].");

    const [calledUrl, calledInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(calledUrl).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-helium:streamGenerateContent?alt=sse",
    );
    expect(calledUrl).not.toContain("test-gemini-key");
    expect(calledInit.method).toBe("POST");
    expect(calledInit.headers).toEqual({
      "Content-Type": "application/json",
      "x-goog-api-key": "test-gemini-key",
    });
    expect(calledInit.signal).toBeInstanceOf(AbortSignal);
    const parsedBody = JSON.parse(String(calledInit.body)) as {
      systemInstruction: { parts: Array<{ text: string }> };
      contents: unknown;
      generationConfig: Record<string, unknown>;
    };
    expect(parsedBody.systemInstruction.parts[0]?.text).toContain("PROJECT CONTEXT JSON:");
    expect(parsedBody.contents).toEqual([
      { role: "user", parts: [{ text: "Hi" }] },
      { role: "model", parts: [{ text: "Hello" }] },
      { role: "user", parts: [{ text: "Summarize budget" }] },
    ]);
    expect(parsedBody.generationConfig).toEqual({
      maxOutputTokens: 1400,
      thinkingConfig: { thinkingLevel: "LOW" },
    });

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { code: 402, message: "no credits" } }), { status: 402 }),
    );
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

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "quota hit" },
        }),
        { status: 429 },
      ),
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
    let sentFirst = false;
    fetchMock.mockResolvedValueOnce(
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            if (!sentFirst) {
              sentFirst = true;
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({
                    candidates: [{ content: { parts: [{ text: "Partial " }] } }],
                  })}\n\n`,
                ),
              );
              return;
            }
            controller.error(new Error("boom secret"));
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ),
    );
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

  it("handles split SSE frames, CRLF, UTF-8 Arabic chunks, trailing EOF lines, and in-stream errors safely", async () => {
    const sb = makeFakeSupabase({ legacyMissing: true });
    const ctx = await loadProjectAssistantContext(sb as never, PROJECT_ID);
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const encoder = new TextEncoder();
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);

    const frame1 =
      ": comment line\r\n" +
      `data: ${JSON.stringify({
        candidates: [{ content: { parts: [{ text: "الميزانية " }] } }],
      })}\r\n\r\n`;
    const frame2 =
      `data: ${JSON.stringify({
        candidates: [{ content: { parts: [{ text: "المعتمدة 100 ألف." }] } }],
      })}`; // intentionally no trailing newline
    const rawBytes = encoder.encode(frame1 + frame2);

    fetchMock.mockResolvedValueOnce(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            // Split mid-UTF-8 character and mid-JSON line.
            for (let i = 0; i < rawBytes.length; i += 7) {
              controller.enqueue(rawBytes.subarray(i, i + 7));
            }
            controller.close();
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ),
    );

    const splitRes = await createAssistantStreamResponse({
      context: ctx,
      messages: [{ role: "user", content: "ملخص" }],
      signal: new AbortController().signal,
    });
    expect(await splitRes.text()).toBe("الميزانية المعتمدة 100 ألف.");

    // In-stream JSON error frame must not leak provider message text.
    fetchMock.mockResolvedValueOnce(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  candidates: [{ content: { parts: [{ text: "Start " }] } }],
                })}\n\n` +
                  `data: ${JSON.stringify({
                    error: {
                      code: 429,
                      status: "RESOURCE_EXHAUSTED",
                      message: "SECRET_INTERNAL_QUOTA_DETAIL",
                    },
                  })}\n\n`,
              ),
            );
            controller.close();
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ),
    );
    const errStreamRes = await createAssistantStreamResponse({
      context: ctx,
      messages: [{ role: "user", content: "Hi" }],
      signal: new AbortController().signal,
    });
    const errStreamText = await errStreamRes.text();
    expect(errStreamText).toContain("Start ");
    expect(errStreamText).toContain("[Stream interrupted.");
    expect(errStreamText).not.toContain("SECRET_INTERNAL_QUOTA_DETAIL");
    expect(consoleSpy).toHaveBeenCalledWith(
      "Project assistant provider failed",
      expect.objectContaining({
        stage: "stream",
        name: "ApiError",
        code: "RESOURCE_EXHAUSTED",
        httpStatus: 429,
      }),
    );

    // Null body on 200 response fails cleanly with 502.
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));
    await expect(
      createAssistantStreamResponse({
        context: ctx,
        messages: [{ role: "user", content: "Hi" }],
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ status: 502 });

    // Malformed SSE JSON interrupts cleanly without leaking raw payload.
    fetchMock.mockResolvedValueOnce(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode("data: {BAD_JSON_SECRET\n\n"));
            controller.close();
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ),
    );
    const badJsonRes = await createAssistantStreamResponse({
      context: ctx,
      messages: [{ role: "user", content: "Hi" }],
      signal: new AbortController().signal,
    });
    const badJsonText = await badJsonRes.text();
    expect(badJsonText).toContain("[Stream interrupted.");
    expect(badJsonText).not.toContain("BAD_JSON_SECRET");

    consoleSpy.mockRestore();
  });

  it("extracts nested error.body payloads and logs only stage, name, code, httpStatus, and requestId", async () => {
    const sb = makeFakeSupabase({ legacyMissing: true });
    mockCreateClient.mockReturnValue(sb);
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            error: {
              code: 400,
              status: "INVALID_ARGUMENT",
              message: "API key AIzaVerySecretKey123456 not valid",
              details: [{ reason: "API_KEY_INVALID" }],
            },
          },
        ]),
        {
          status: 400,
          headers: { "x-request-id": "req-abc-123" },
        },
      ),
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
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);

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
    expect(fetchMock).not.toHaveBeenCalled();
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

describe("question-aware context selection, compaction & query scoping", () => {
  it("selects minimal domains for English and Arabic questions and falls back to all for broad queries", () => {
    const finEn = selectAssistantDomains([{ role: "user", content: "How much budget is left?" }]);
    expect(finEn.broad).toBe(false);
    expect(finEn.domains).toEqual(["financials"]);
    expect(finEn.includeDocumentExtraction).toBe(false);

    const finAr = selectAssistantDomains([{ role: "user", content: "كم المتبقي من الميزانية؟" }]);
    expect(finAr.broad).toBe(false);
    expect(finAr.domains).toEqual(["financials"]);
    expect(finAr.includeDocumentExtraction).toBe(false);

    const drawAr = selectAssistantDomains([{ role: "user", content: "ما هي المخططات غير المعتمدة؟" }]);
    expect(drawAr.broad).toBe(false);
    expect(drawAr.domains).toContain("drawings");
    expect(drawAr.domains).not.toContain("financials");
    expect(drawAr.includeDocumentExtraction).toBe(true);

    const compareAr = selectAssistantDomains([
      { role: "user", content: "قارن جدول الكميات مع حصر الكميات" },
    ]);
    expect(compareAr.domains).toContain("boq");
    expect(compareAr.domains).toContain("takeoff");
    expect(compareAr.domains).toContain("drawings");

    const proc = selectAssistantDomains([{ role: "user", content: "Any material shortfall in procurement?" }]);
    expect(proc.domains).toContain("procurement");
    expect(proc.domains).toContain("boq");
    expect(proc.domains).toContain("financials");

    const broadAr = selectAssistantDomains([{ role: "user", content: "ملخص شامل للمشروع" }]);
    expect(broadAr.broad).toBe(true);
    expect(broadAr.domains).toHaveLength(8);

    const followUp = selectAssistantDomains([
      { role: "user", content: "كم المتبقي من الميزانية؟" },
      { role: "assistant", content: "المتبقي ..." },
      { role: "user", content: "تفاصيل؟" },
    ]);
    expect(followUp.domains).toEqual(["financials"]);
  });

  it("compacts row null/empty noise while preserving explicit top-level nulls", () => {
    const sample = {
      project: { id: PROJECT_ID, name: "Villa", location: null },
      financials: { actualCost: null, approvedBudget: null, recordCounts: { expenses: 0 } },
      advisorChecks: { budgetVsActual: { varianceStatus: "insufficient_data", actualCost: null } },
      drawings: {
        items: [{ fileName: "a.pdf", notes: null, warnings: [] }],
      },
      moduleAvailability: {
        takeoff: false,
        boq: false,
        measurementReviews: false,
        procurementWorkflows: false,
        invoiceDraftLines: false,
      },
      unavailableReason: {
        takeoff: "Not loaded",
        boq: null,
        measurementReviews: null,
        procurementWorkflows: null,
        invoiceDraftLines: null,
      },
    } as unknown as ProjectAssistantContext;

    const compacted = compactContextForPrompt(sample) as Record<string, unknown>;
    expect((compacted["financials"] as Record<string, unknown>)["actualCost"]).toBeNull();
    expect((compacted["project"] as Record<string, unknown>)["location"]).toBeNull();
    expect((compacted["unavailableReason"] as Record<string, unknown>)["boq"]).toBeNull();
    const items = ((compacted["drawings"] as Record<string, unknown>)["items"] as Array<Record<string, unknown>>);
    expect("notes" in items[0]!).toBe(false);
    expect("warnings" in items[0]!).toBe(false);
  });

  it("skips unrelated queries, drops extracted_data on finance-only requests, and scopes review events", async () => {
    const finCalls: Array<{ table: string; filters: Array<[string, string, unknown]>; select?: string }> = [];
    const finSb = makeFakeSupabase({ legacyMissing: false, calls: finCalls });
    const finCtx = await loadProjectAssistantContext(finSb as never, PROJECT_ID, {
      messages: [{ role: "user", content: "كم المتبقي من الميزانية؟" }],
    });

    expect(finCtx.loadedDomains).toEqual(["financials"]);
    expect(finCtx.financials.actualCost).toBe("25000.00");
    const finTables = finCalls.map((c) => c.table);
    expect(finTables).not.toContain("takeoff_items");
    expect(finTables).not.toContain("boqs");
    expect(finTables).not.toContain("procurement_items");
    expect(finTables).not.toContain("labor_entries");
    expect(finTables).not.toContain("milestones");
    expect(finTables).not.toContain("measurement_review_events");
    // No duplicate limit(1) probe on receivable_lines
    expect(finTables.filter((t) => t === "receivable_lines")).toHaveLength(1);
    const finDocs = finCalls.find((c) => c.table === "documents");
    expect(finDocs?.select).not.toContain("extracted_data");

    const drawCalls: Array<{ table: string; filters: Array<[string, string, unknown]>; select?: string }> = [];
    const drawSb = makeFakeSupabase({ legacyMissing: false, calls: drawCalls });
    const drawCtx = await loadProjectAssistantContext(drawSb as never, PROJECT_ID, {
      messages: [{ role: "user", content: "ما هي المخططات غير المعتمدة؟" }],
    });

    expect(drawCtx.financials.actualCost).toBeNull();
    expect(drawCtx.financials.approvedBudget).toBeNull();
    const checks = buildAssistantAdvisorChecks(drawCtx);
    expect(checks.budgetVsActual.varianceStatus).toBe("insufficient_data");
    const reviewCall = drawCalls.find((c) => c.table === "measurement_review_events");
    expect(reviewCall?.filters).toContainEqual(["in", "document_id", ["doc-1"]]);
    const drawDocs = drawCalls.find((c) => c.table === "documents");
    expect(drawDocs?.select).toContain("extracted_data");
  });
});

describe("executive response quality, financial guardrails & Arabic overview rules", () => {
  it("guards against treating zero recorded costs, remaining budget, or contract value as profit", async () => {
    const zeroCostSb = makeFakeSupabase({
      legacyMissing: true,
      tableOverrides: {
        expenses: { data: [], error: null },
        purchase_orders: { data: [], error: null },
        budget_revisions: { data: [], error: null },
        receivables: {
          data: [
            {
              id: "r1",
              project_id: PROJECT_ID,
              reference: "INV-001",
              issue_date: "2026-01-01",
              due_date: null,
              currency: "USD",
              total_amount: 50000,
              status: "issued",
              source_boq_id: null,
              notes: null,
            },
          ],
          error: null,
        },
        payments: { data: [], error: null },
        exchange_rates: { data: [], error: null },
      },
    });

    const zeroCostCtx = await loadProjectAssistantContext(zeroCostSb as never, PROJECT_ID, {
      messages: [{ role: "user", content: "أعطني ملخص شامل للمشروع والربح المتوقع" }],
    });
    const zeroChecks = buildAssistantAdvisorChecks(zeroCostCtx);
    expect(zeroCostCtx.financials.actualCost).toBe("0.00");
    expect(zeroCostCtx.financials.remainingBudget).toBe("100000.00");
    expect(zeroChecks.profitabilityGuard).toMatchObject({
      financialsLoaded: true,
      hasZeroRecordedExpenses: true,
      profitDeterminable: false,
    });
    expect(zeroChecks.profitabilityGuard.reason).toContain("NOT profit");

    const unloadedSb = makeFakeSupabase({ legacyMissing: true });
    const unloadedCtx = await loadProjectAssistantContext(unloadedSb as never, PROJECT_ID, {
      messages: [{ role: "user", content: "ما هي المخططات غير المعتمدة؟" }],
    });
    const unloadedChecks = buildAssistantAdvisorChecks(unloadedCtx);
    expect(unloadedChecks.profitabilityGuard).toMatchObject({
      financialsLoaded: false,
      hasZeroRecordedExpenses: false,
      profitDeterminable: false,
    });

    const recordedCostSb = makeFakeSupabase({ legacyMissing: true });
    const recordedCostCtx = await loadProjectAssistantContext(recordedCostSb as never, PROJECT_ID, {
      messages: [{ role: "user", content: "كم المتبقي من الميزانية؟" }],
    });
    const recordedChecks = buildAssistantAdvisorChecks(recordedCostCtx);
    expect(recordedCostCtx.financials.actualCost).toBe("25000.00");
    expect(recordedChecks.profitabilityGuard).toMatchObject({
      financialsLoaded: true,
      hasZeroRecordedExpenses: false,
      profitDeterminable: false,
    });
  });

  it("enforces concise Arabic overview structure, prioritization, business impact, clean terminology, and complete endings", async () => {
    const sb = makeFakeSupabase({ legacyMissing: true });
    const ctx = await loadProjectAssistantContext(sb as never, PROJECT_ID, {
      messages: [{ role: "user", content: "ملخص شامل عن حالة المشروع" }],
    });
    const prompt = buildAssistantSystemPrompt(ctx);

    // Executive lead & exact 3-part broad structure
    expect(prompt).toContain("direct executive conclusion in no more than 2 sentences");
    expect(prompt).toContain("1. التقييم العام / Overall assessment");
    expect(prompt).toContain("2. أهم النتائج الحرجة / Critical findings");
    expect(prompt).toContain("3. الإجراءات الموصى بها / Recommended actions");
    expect(prompt).toContain("approximately 120–180 Arabic words");

    // Financial accuracy & zero-vs-missing distinction
    expect(prompt).toContain("Never call remaining budget");
    expect(prompt).toContain("zero recorded actual costs");
    expect(prompt).toContain("Never calculate or imply expected profit");
    expect(prompt).toContain("zero recorded transactions");
    expect(prompt).toContain("unloaded domains");
    expect(prompt).toContain("Never treat missing or unloaded data as 0");

    // Prioritization, business implication, natural terminology, clean sources & completeness
    expect(prompt).toContain("ranked strictly by contractor impact");
    expect(prompt).toContain("business implication");
    expect(prompt).toContain("without repeating figures already stated");
    expect(prompt).toContain("Do NOT use database field names, table names, raw status codes");
    expect(prompt).toContain("ONLY when they help verify an important claim");
    expect(prompt).toContain("end with one concrete immediate next step");
    expect(prompt).toContain("Never leave a sentence or section incomplete");
    expect(prompt).toContain("الميزانية المعتمدة");
    expect(prompt).toContain("التكاليف الفعلية المسجلة");
    expect(prompt).toContain("single most important business decision");
    expect(prompt).toContain("Clearly separate available budget (الميزانية المتاحة), contract revenue/value (إيرادات/قيمة العقد), and actual profit (الربح الفعلي)");
  });

  it("logs safe ThoughtOnlyModelResponse metadata when upstream returns only thought parts", async () => {
    const sb = makeFakeSupabase({ legacyMissing: true });
    const ctx = await loadProjectAssistantContext(sb as never, PROJECT_ID);
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const encoder = new TextEncoder();
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);

    fetchMock.mockResolvedValueOnce(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  candidates: [
                    {
                      finishReason: "MAX_TOKENS",
                      content: {
                        parts: [{ text: "private reasoning", thought: true }],
                      },
                    },
                  ],
                })}\n\n`,
              ),
            );
            controller.close();
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ),
    );

    const res = await createAssistantStreamResponse({
      context: ctx,
      messages: [{ role: "user", content: "ملخص شامل" }],
      signal: new AbortController().signal,
    });
    expect(await res.text()).toBe("");
    expect(consoleSpy).toHaveBeenCalledWith("Project assistant provider failed", {
      stage: "stream",
      name: "ThoughtOnlyModelResponse",
      code: "MAX_TOKENS",
      httpStatus: 200,
      requestId: undefined,
    });
    consoleSpy.mockRestore();
    vi.unstubAllGlobals();
  });
});

describe("upstream timeout parity & AbortSignal propagation", () => {
  const prevUrl = process.env["SUPABASE_URL"];
  const prevKey = process.env["SUPABASE_PUBLISHABLE_KEY"];
  const prevGeminiKey = process.env["GEMINI_API_KEY"];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    process.env["SUPABASE_URL"] = "https://example.supabase.co";
    process.env["SUPABASE_PUBLISHABLE_KEY"] = "sb_publishable_test";
    process.env["GEMINI_API_KEY"] = "test-gemini-key";
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    if (prevUrl === undefined) delete process.env["SUPABASE_URL"];
    else process.env["SUPABASE_URL"] = prevUrl;
    if (prevKey === undefined) delete process.env["SUPABASE_PUBLISHABLE_KEY"];
    else process.env["SUPABASE_PUBLISHABLE_KEY"] = prevKey;
    if (prevGeminiKey === undefined) delete process.env["GEMINI_API_KEY"];
    else process.env["GEMINI_API_KEY"] = prevGeminiKey;
  });

  it("matches Cloudflare Worker timeout constants exactly", () => {
    expect(AUTH_TIMEOUT_MS).toBe(6_000);
    expect(CORE_DB_TIMEOUT_MS).toBe(10_000);
    expect(OPTIONAL_DB_TIMEOUT_MS).toBe(6_000);
    expect(GEMINI_TTFT_TIMEOUT_MS).toBe(30_000);
  });

  it("times out stalled Supabase Auth requests at 6 seconds with HTTP 504", async () => {
    const sb = makeFakeSupabase();
    sb.auth.getClaims.mockImplementation(() => new Promise(() => {}));
    mockCreateClient.mockReturnValue(sb);

    const authPromise = authenticateAssistantRequest(
      new Request("http://localhost/api/assistant", {
        headers: { Authorization: `Bearer ${FAKE_JWT}` },
      }),
    );
    const assertion = expect(authPromise).rejects.toMatchObject({
      status: 504,
      message: expect.stringMatching(/timed out/i),
    });
    await vi.advanceTimersByTimeAsync(AUTH_TIMEOUT_MS);
    await assertion;
  });

  it("times out stalled core Supabase project lookups at 10 seconds with HTTP 504", async () => {
    const hangingCoreSb = {
      auth: makeFakeSupabase().auth,
      from() {
        const chain: Record<string, unknown> = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: () => new Promise(() => {}),
        };
        return chain;
      },
    };

    const ctxPromise = loadProjectAssistantContext(hangingCoreSb as never, PROJECT_ID);
    const assertion = expect(ctxPromise).rejects.toMatchObject({
      status: 504,
      message: expect.stringMatching(/timed out/i),
    });
    await vi.advanceTimersByTimeAsync(CORE_DB_TIMEOUT_MS);
    await assertion;
  });

  it("degrades gracefully when an optional Supabase query times out at 6 seconds", async () => {
    const baseSb = makeFakeSupabase();
    const slowOptionalSb = {
      auth: baseSb.auth,
      from(table: string) {
        if (table === "boqs") {
          const chain: Record<string, unknown> = {
            select: () => chain,
            eq: () => chain,
            order: () => chain,
            limit: () => new Promise(() => {}),
          };
          return chain;
        }
        return baseSb.from(table);
      },
    };

    const ctxPromise = loadProjectAssistantContext(slowOptionalSb as never, PROJECT_ID);
    await vi.advanceTimersByTimeAsync(OPTIONAL_DB_TIMEOUT_MS);
    const ctx = await ctxPromise;

    expect(ctx.financials.actualCost).toBe("25000.00");
    expect(ctx.moduleAvailability.boq).toBe(false);
    expect(ctx.unavailableReason.boq).toContain("permission or network error");
  });

  it("aborts Gemini TTFB after 30 seconds and returns HTTP 504 without leaking internals", async () => {
    const sb = makeFakeSupabase({ legacyMissing: true });
    mockCreateClient.mockReturnValue(sb);
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    let capturedSignal: AbortSignal | undefined;
    const fetchMock = vi.fn<typeof fetch>((_url, init) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        capturedSignal?.addEventListener("abort", () => {
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        });
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const postPromise = handleAssistantPost(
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

    await vi.advanceTimersByTimeAsync(GEMINI_TTFT_TIMEOUT_MS);
    const res = await postPromise;

    expect(capturedSignal?.aborted).toBe(true);
    expect(res.status).toBe(504);
    expect((await res.json()) as { error: string }).toEqual({
      error: "The AI service timed out before replying. Please try again.",
    });
    expect(consoleSpy).toHaveBeenCalledWith(
      "Project assistant provider failed",
      expect.objectContaining({
        stage: "request",
        name: "TimeoutError",
      }),
    );
    consoleSpy.mockRestore();
  });

  it("does not interrupt a valid ongoing Gemini stream lasting longer than 30 seconds", async () => {
    const sb = makeFakeSupabase({ legacyMissing: true });
    const ctx = await loadProjectAssistantContext(sb as never, PROJECT_ID);
    const encoder = new TextEncoder();

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  candidates: [{ content: { parts: [{ text: "First chunk " }] } }],
                })}\n\n`,
              ),
            );
            setTimeout(() => {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({
                    candidates: [{ content: { parts: [{ text: "after 45 seconds." }] } }],
                  })}\n\n`,
                ),
              );
              controller.close();
            }, GEMINI_TTFT_TIMEOUT_MS + 15_000);
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await createAssistantStreamResponse({
      context: ctx,
      messages: [{ role: "user", content: "Summarize budget" }],
      signal: new AbortController().signal,
    });

    const textPromise = res.text();
    await vi.advanceTimersByTimeAsync(GEMINI_TTFT_TIMEOUT_MS + 15_000);
    expect(await textPromise).toBe("First chunk after 45 seconds.");
  });

  it("propagates parent AbortSignal and distinguishes timeout from caller abort in fetchWithTimeout", async () => {
    const fetchMock = vi.fn((_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        });
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const timeoutPromise = fetchWithTimeout("https://example.supabase.co/auth/v1/user", undefined, AUTH_TIMEOUT_MS);
    const timeoutCheck = expect(timeoutPromise).rejects.toMatchObject({ name: "TimeoutError" });
    await vi.advanceTimersByTimeAsync(AUTH_TIMEOUT_MS);
    await timeoutCheck;

    const parentController = new AbortController();
    const abortPromise = fetchWithTimeout(
      "https://example.supabase.co/auth/v1/user",
      undefined,
      AUTH_TIMEOUT_MS,
      parentController.signal,
    );
    const abortCheck = expect(abortPromise).rejects.toMatchObject({ name: "AbortError" });
    parentController.abort();
    await abortCheck;
  });
});




