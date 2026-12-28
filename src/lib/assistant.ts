import { z } from "zod";

export const ASSISTANT_MODEL = "gemini-helium" as const;
export const MAX_HISTORY_MESSAGES = 8;
export const MAX_REQUEST_MESSAGES = 10;
export const MAX_MESSAGE_CHARS = 2_000;
export const MAX_REQUEST_BODY_BYTES = 32_768;
export const MAX_OUTPUT_TOKENS = 1400;
export const MAX_CONTEXT_DOCUMENTS = 12;
export const MAX_CONTEXT_OTHER_DOCUMENTS = 12;
export const MAX_CANDIDATES_PER_DOCUMENT = 10;
export const MAX_CONTEXT_LIST_ITEMS = 25;
export const MAX_CONTEXT_BOQS = 10;
export const MAX_CONTEXT_BOQ_ITEMS = 60;
export const MAX_CONTEXT_TAKEOFF_ITEMS = 40;
export const MAX_CONTEXT_PROCUREMENT_ITEMS = 30;
export const MAX_CONTEXT_ESTIMATES = 10;
export const MAX_CONTEXT_LINE_ITEMS = 40;
export const MAX_DRAWING_TEXT_EXCERPT_CHARS = 600;
export const MAX_DOC_DATA_EXCERPT_CHARS = 400;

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
  reviewState?: "pending" | "approved" | "rejected";
  text: string;
};

export type ApprovedMeasurementSummary = {
  candidateId: string;
  page: number;
  value: number;
  unit: string | null;
  measurementType: string;
  corrected: boolean;
  text: string;
  reviewedAt: string | null;
  note: string | null;
};

export type DrawingCadSummary = {
  units: string | null;
  layers: string[];
  entityCount: number;
  dimensionCount: number;
  truncated: boolean;
  dimensionSamples: Array<{ layer: string; text: string; value: number | null }>;
};

export type AssistantDocumentSummary = {
  id?: string;
  fileName: string;
  format: string;
  status: string;
  sizeBytes?: number | null;
  createdAt?: string | null;
  extractionModel?: string | null;
  pageCount: number | null;
  checksumPrefix: string | null;
  warnings: string[];
  extractedCandidateCount: number;
  measurementStatus: string | null;
  ocrError: string | null;
  textExcerpt?: string | null;
  cadSummary?: DrawingCadSummary | null;
  reviewTotals?: { approved: number; pending: number; rejected: number } | null;
  approvedMeasurements?: ApprovedMeasurementSummary[];
  unverifiedSamples: DocumentMeasurementExcerpt[];
};

export type AssistantOtherDocumentSummary = {
  id: string;
  fileName: string;
  kind: string;
  mimeType: string | null;
  sizeBytes: number | null;
  status: string;
  createdAt: string | null;
  extractionModel: string | null;
  warnings: string[];
  extractedSummary: string | null;
};

export const ASSISTANT_DOMAINS = [
  "financials",
  "drawings",
  "documents",
  "takeoff",
  "boq",
  "procurement",
  "schedule",
  "labor",
] as const;

export type AssistantDomain = (typeof ASSISTANT_DOMAINS)[number];

export type AssistantDomainSelection = {
  broad: boolean;
  domains: AssistantDomain[];
  includeDocumentExtraction: boolean;
};

export type ProjectAssistantContext = {
  loadedDomains?: AssistantDomain[];
  project: {
    id: string;
    code: string;
    name: string;
    location: string | null;
    status: string;
    currency: string;
    originalBudget: string | null;
    contractValue: string | null;
    startDate?: string | null;
    expectedCompletionDate?: string | null;
    notes?: string | null;
    client?: {
      name: string;
      email: string | null;
      phone: string | null;
      address: string | null;
    } | null;
    milestones?: Array<{
      title: string;
      dueDate: string | null;
      completedAt: string | null;
      verified: boolean;
      notes: string | null;
    }>;
    budgetLines?: Array<{
      categoryName: string | null;
      plannedAmount: string;
      notes: string | null;
    }>;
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
      laborEntries?: number;
    };
    details?: {
      truncated: {
        expenses: boolean;
        purchaseOrders: boolean;
        invoices: boolean;
        budgetRevisions: boolean;
        payments: boolean;
        laborEntries: boolean;
        expenseLines: boolean;
        invoiceLines: boolean;
      };
      expenses: Array<{
        date: string;
        invoiceNumber: string | null;
        description: string;
        supplierName: string | null;
        categoryName: string | null;
        currency: string;
        totalAmount: string;
        status: string;
        approvalStatus: string;
        needsReview: boolean;
        reviewReasons: string[];
        purchaseOrderId: string | null;
        isActualCost: boolean;
      }>;
      expenseLines: Array<{
        expenseRef: string | null;
        itemName: string;
        quantity: number;
        unit: string;
        unitPrice: string;
        lineTotal: string;
        deliveryIncluded: boolean | null;
      }>;
      purchaseOrders: Array<{
        poNumber: string;
        supplierName: string | null;
        orderDate: string;
        expectedDeliveryDate: string | null;
        currency: string;
        totalAmount: string;
        status: string;
        notes: string | null;
      }>;
      invoices: Array<{
        reference: string;
        issueDate: string;
        dueDate: string | null;
        currency: string;
        totalAmount: string;
        status: string;
        sourceBoqId: string | null;
        notes: string | null;
      }>;
      invoiceLines: Array<{
        invoiceReference: string | null;
        description: string;
        unit: string | null;
        quantity: number;
        materialUnitRate: string;
        laborUnitRate: string;
        lineTotal: string;
      }>;
      budgetRevisions: Array<{
        amountDelta: string;
        reason: string;
        status: string;
        decidedAt: string | null;
        createdAt: string;
      }>;
      payments: Array<{
        paymentDate: string;
        direction: string;
        currency: string;
        amount: string;
        method: string | null;
        reference: string | null;
      }>;
      laborEntries: Array<{
        workDate: string;
        workerName: string | null;
        trade: string | null;
        quantity: number;
        unit: string;
        rate: string;
        currency: string;
        amount: string;
        status: string;
        notes: string | null;
      }>;
    };
  };
  drawings: {
    totalShown: number;
    truncated: boolean;
    items: AssistantDocumentSummary[];
  };
  otherDocuments?: {
    totalShown: number;
    truncated: boolean;
    items: AssistantOtherDocumentSummary[];
  };
  takeoff?: {
    available: boolean;
    unavailableReason: string | null;
    totalItems: number;
    truncated: boolean;
    items: Array<{
      name: string;
      category: string | null;
      unit: string;
      basis: string;
      method: string | null;
      factor: number | null;
      quantity: number | null;
      quantityStatus: "approved_derived" | "manual_unverified_source" | "calculation_unavailable";
      calculationError: string | null;
      sourceCount: number;
      sources: Array<{ fileName: string; candidateId: string; occurrence: number }>;
      notes: string | null;
    }>;
  };
  boq?: {
    available: boolean;
    costRatesAvailable: boolean;
    unavailableReason: string | null;
    totalDocuments: number;
    truncatedDocuments: boolean;
    truncatedItems: boolean;
    documents: Array<{
      id: string;
      title: string;
      reference: string | null;
      revision: number;
      status: string;
      issuedAt: string | null;
      itemCount: number;
      estimatedTotalCost: string | null;
    }>;
    items: Array<{
      boqTitle: string;
      boqStatus: string;
      itemNumber: string;
      section: string;
      category: string | null;
      description: string | null;
      unit: string | null;
      quantity: number | null;
      calculatedQuantity: number | null;
      basis: string;
      materialUnitRate: string | null;
      laborUnitRate: string | null;
      estimatedLineTotal: string | null;
      notes: string | null;
    }>;
  };
  procurement?: {
    workflowsAvailable: boolean;
    unavailableReason: string | null;
    suppliers: Array<{
      name: string;
      supplies: string[];
      contactName: string | null;
    }>;
    items: Array<{
      materialName: string;
      description: string | null;
      requiredQuantity: number;
      unit: string;
      boqReference: string | null;
      phase: string | null;
      requiredDate: string | null;
      priority: string;
      status: string;
      deliveredQuantity: number;
      plannedDeliveryQuantity: number;
      notes: string | null;
    }>;
    purchaseEstimates: Array<{
      documentNumber: string;
      revision: number;
      status: string;
      documentDate: string;
      plannedDeliveryDate: string | null;
      supplierName: string | null;
      currency: string;
      grandTotal: string;
      kind: "indicative_estimate_not_quotation";
      lines: Array<{
        materialName: string;
        quantity: number;
        unit: string;
        estimatedUnitPrice: string;
        lineTotal: string;
      }>;
    }>;
    priceCatalog: Array<{
      material: string;
      unit: string;
      estimatedPrice: string;
      currency: string;
      priceDate: string;
      sourceRef: string | null;
      kind: "indicative_estimate_not_quotation";
    }>;
  };
  moduleAvailability: ModuleAvailability;
  unavailableReason: Record<keyof ModuleAvailability, string | null>;
  advisorChecks?: AssistantAdvisorChecks;
  dataRules: {
    readOnly: true;
    approvedQuantitiesNote: string;
    extractedMeasurementsNote: string;
    estimatesAndDraftsNote?: string;
    citationRule?: string;
  };
};

export type AssistantAdvisorChecks = {
  budgetVsActual: {
    currency: string;
    approvedBudget: string | null;
    actualCost: string | null;
    openCommitments: string | null;
    remainingBudget: string | null;
    availableAfterCommitments: string | null;
    budgetConsumptionPct: number | null;
    varianceStatus: "over_budget" | "over_committed" | "within_budget" | "insufficient_data";
    plannedBudgetLinesTotal: string | null;
    plannedLinesVsApprovedDiff: string | null;
  };
  invoicesAndReceivables: {
    draftCount: number;
    issuedCount: number;
    voidCountInLoaded: number;
    draftTotalsByCurrency: Record<string, string>;
    issuedTotalsByCurrency: Record<string, string>;
    overdueIssuedRefs: string[];
    boqLinkedCount: number;
    truncated: boolean;
  };
  boqVsTakeoff: {
    comparable: boolean;
    unavailableReason: string | null;
    boqItemCount: number;
    takeoffItemCount: number;
    truncated: boolean;
    matchRule: string;
    exactMatches: Array<{
      boqTitle: string;
      itemNumber: string;
      boqStatus: string;
      boqQuantity: number | null;
      takeoffName: string;
      takeoffQuantity: number | null;
      takeoffQuantityStatus: string;
      unit: string;
      boqMinusTakeoff: number | null;
      verificationStatus: "boq_issued_takeoff_approved" | "contains_draft_or_unverified";
    }>;
  };
  procurementGaps: {
    workflowsAvailable: boolean;
    boqAvailable: boolean;
    draftPoCount: number;
    openPoCount: number;
    closedOrCancelledPoCount: number;
    poCountTotal: number;
    expenseLinesCount: number;
    poTruncated: boolean;
    shortfallItems: Array<{
      materialName: string;
      requiredQuantity: number;
      deliveredQuantity: number;
      plannedDeliveryQuantity: number;
      shortfall: number;
      unit: string;
      boqReference: string | null;
      status: string;
      priority: string;
    }>;
    verificationLimitation: string;
  };
  verificationAndRisks: {
    expensesNeedingReviewCount: number;
    unapprovedOrDraftExpenseCountInLoaded: number;
    pendingBudgetRevisionsCountInLoaded: number;
    unverifiedOverdueMilestones: string[];
    drawingsWithPendingOrUnreviewedCandidates: number;
    manualTakeoffItemsCount: number;
    unavailableTakeoffCalcCount: number;
    draftBoqCount: number;
    issuedBoqCount: number;
    financialIssuesCount: number;
    truncatedSections: string[];
  };
  profitabilityGuard: {
    financialsLoaded: boolean;
    hasZeroRecordedExpenses: boolean;
    profitDeterminable: false;
    reason: string;
  };
};

function parseDecimalCents(raw: string | null | undefined): bigint | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(trimmed);
  if (!match) return null;
  const sign = match[1] === "-" ? -1n : 1n;
  const whole = BigInt(match[2] ?? "0");
  const fracRaw = match[3] ?? "";
  const fracPadded = `${fracRaw}00`.slice(0, 2);
  let cents = whole * 100n + BigInt(fracPadded);
  if (fracRaw.length > 2 && Number(fracRaw[2]) >= 5) {
    cents += 1n;
  }
  return sign * cents;
}

function formatCents(cents: bigint): string {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, "0");
  return `${negative ? "-" : ""}${whole.toString()}.${frac}`;
}

function normalizeMatchKey(value: string | null | undefined): string {
  if (typeof value !== "string") return "";
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function roundQty(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

const ALL_DOMAINS: AssistantDomain[] = [...ASSISTANT_DOMAINS];

const DOMAIN_PATTERNS: Array<{ domain: AssistantDomain; regex: RegExp }> = [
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

export function selectAssistantDomains(messages?: AssistantMessage[]): AssistantDomainSelection {
  if (!messages || messages.length === 0) {
    return { broad: true, domains: [...ALL_DOMAINS], includeDocumentExtraction: true };
  }

  let targetText = "";
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg && msg.role === "user") {
      targetText = msg.content.trim();
      // For very short follow-up turns, include the preceding user turn to keep context.
      if (targetText.length <= 28 && SHORT_FOLLOWUP_REGEX.test(targetText)) {
        for (let j = i - 1; j >= 0; j -= 1) {
          const prev = messages[j];
          if (prev && prev.role === "user") {
            targetText = `${prev.content.trim()} ${targetText}`;
            break;
          }
        }
      }
      break;
    }
  }

  if (!targetText || BROAD_INTENT_REGEX.test(targetText)) {
    return { broad: true, domains: [...ALL_DOMAINS], includeDocumentExtraction: true };
  }

  const matched = new Set<AssistantDomain>();
  for (const entry of DOMAIN_PATTERNS) {
    if (entry.regex.test(targetText)) matched.add(entry.domain);
  }

  if (matched.size === 0) {
    return { broad: true, domains: [...ALL_DOMAINS], includeDocumentExtraction: true };
  }

  // Pull tightly coupled comparison domains automatically.
  const isCompare = /\b(compare|comparison|versus|vs|difference|diff|mismatch|discrepancy|reconcil)\b|مقارن|فرق|تعارض|مطابق|تباين/i.test(
    targetText,
  );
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

  const domains = ALL_DOMAINS.filter((d) => matched.has(d));
  const includeDocumentExtraction =
    matched.has("drawings") || matched.has("documents") || matched.has("takeoff");

  return { broad: false, domains, includeDocumentExtraction };
}

function compactArrayRecord(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(compactArrayRecord);
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  const input = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(input)) {
    const v = input[key];
    if (v === null || v === undefined) continue;
    if (Array.isArray(v) && v.length === 0) continue;
    out[key] = typeof v === "object" ? compactArrayRecord(v) : v;
  }
  return out;
}

/**
 * Strips null/empty noise inside array rows to cut prompt tokens while preserving
 * explicit nulls on top-level summaries, advisorChecks, and moduleAvailability so
 * missing/unloaded data is never mistaken for zero.
 */
export function compactContextForPrompt(context: ProjectAssistantContext): Record<string, unknown> {
  const details = context.financials.details;
  return {
    ...(context.loadedDomains ? { loadedDomains: context.loadedDomains } : {}),
    project: {
      ...context.project,
      ...(context.project.milestones ? { milestones: compactArrayRecord(context.project.milestones) } : {}),
      ...(context.project.budgetLines ? { budgetLines: compactArrayRecord(context.project.budgetLines) } : {}),
    },
    financials: {
      ...context.financials,
      ...(details
        ? {
            details: {
              truncated: details.truncated,
              expenses: compactArrayRecord(details.expenses),
              expenseLines: compactArrayRecord(details.expenseLines),
              purchaseOrders: compactArrayRecord(details.purchaseOrders),
              invoices: compactArrayRecord(details.invoices),
              invoiceLines: compactArrayRecord(details.invoiceLines),
              budgetRevisions: compactArrayRecord(details.budgetRevisions),
              payments: compactArrayRecord(details.payments),
              laborEntries: compactArrayRecord(details.laborEntries),
            },
          }
        : {}),
    },
    drawings: {
      totalShown: context.drawings.totalShown,
      truncated: context.drawings.truncated,
      items: compactArrayRecord(context.drawings.items),
    },
    ...(context.otherDocuments
      ? {
          otherDocuments: {
            totalShown: context.otherDocuments.totalShown,
            truncated: context.otherDocuments.truncated,
            items: compactArrayRecord(context.otherDocuments.items),
          },
        }
      : {}),
    ...(context.takeoff
      ? {
          takeoff: {
            available: context.takeoff.available,
            unavailableReason: context.takeoff.unavailableReason,
            totalItems: context.takeoff.totalItems,
            truncated: context.takeoff.truncated,
            items: compactArrayRecord(context.takeoff.items),
          },
        }
      : {}),
    ...(context.boq
      ? {
          boq: {
            available: context.boq.available,
            costRatesAvailable: context.boq.costRatesAvailable,
            unavailableReason: context.boq.unavailableReason,
            totalDocuments: context.boq.totalDocuments,
            truncatedDocuments: context.boq.truncatedDocuments,
            truncatedItems: context.boq.truncatedItems,
            documents: compactArrayRecord(context.boq.documents),
            items: compactArrayRecord(context.boq.items),
          },
        }
      : {}),
    ...(context.procurement
      ? {
          procurement: {
            workflowsAvailable: context.procurement.workflowsAvailable,
            unavailableReason: context.procurement.unavailableReason,
            suppliers: compactArrayRecord(context.procurement.suppliers),
            items: compactArrayRecord(context.procurement.items),
            purchaseEstimates: compactArrayRecord(context.procurement.purchaseEstimates),
            priceCatalog: compactArrayRecord(context.procurement.priceCatalog),
          },
        }
      : {}),
    moduleAvailability: context.moduleAvailability,
    unavailableReason: context.unavailableReason,
    ...(context.advisorChecks ? { advisorChecks: context.advisorChecks } : {}),
    dataRules: context.dataRules,
  };
}

export function buildAssistantAdvisorChecks(
  context: ProjectAssistantContext,
  options?: { todayIso?: string },
): AssistantAdvisorChecks {
  const todayIso = options?.todayIso ?? new Date().toISOString().slice(0, 10);
  const details = context.financials.details;
  const financialsLoaded =
    !context.loadedDomains || context.loadedDomains.includes("financials");

  const approvedBudgetCents = parseDecimalCents(context.financials.approvedBudget);
  const actualCostCents = parseDecimalCents(context.financials.actualCost);
  const remainingCents = parseDecimalCents(context.financials.remainingBudget);
  const availableAfterCommitmentsCents = parseDecimalCents(
    context.financials.availableAfterCommitments,
  );

  let varianceStatus: AssistantAdvisorChecks["budgetVsActual"]["varianceStatus"] =
    "insufficient_data";
  if (financialsLoaded) {
    if (remainingCents !== null && remainingCents < 0n) {
      varianceStatus = "over_budget";
    } else if (availableAfterCommitmentsCents !== null && availableAfterCommitmentsCents < 0n) {
      varianceStatus = "over_committed";
    } else if (approvedBudgetCents !== null && actualCostCents !== null) {
      varianceStatus = "within_budget";
    }
  }

  let plannedTotalCents: bigint | null = null;
  if (context.project.budgetLines && context.project.budgetLines.length > 0) {
    let sum = 0n;
    let sawValid = false;
    for (const line of context.project.budgetLines) {
      const parsed = parseDecimalCents(line.plannedAmount);
      if (parsed !== null) {
        sum += parsed;
        sawValid = true;
      }
    }
    if (sawValid) plannedTotalCents = sum;
  }
  const plannedLinesVsApprovedDiff =
    plannedTotalCents !== null && approvedBudgetCents !== null && plannedTotalCents !== approvedBudgetCents
      ? formatCents(plannedTotalCents - approvedBudgetCents)
      : null;

  const draftTotalsMap = new Map<string, bigint>();
  const issuedTotalsMap = new Map<string, bigint>();
  const overdueIssuedRefs: string[] = [];
  let voidCountInLoaded = 0;
  let boqLinkedCount = 0;

  for (const inv of details?.invoices ?? []) {
    if (inv.sourceBoqId) boqLinkedCount += 1;
    const amt = parseDecimalCents(inv.totalAmount);
    if (inv.status === "draft") {
      if (amt !== null) {
        draftTotalsMap.set(inv.currency, (draftTotalsMap.get(inv.currency) ?? 0n) + amt);
      }
    } else if (inv.status === "issued") {
      if (amt !== null) {
        issuedTotalsMap.set(inv.currency, (issuedTotalsMap.get(inv.currency) ?? 0n) + amt);
      }
      if (inv.dueDate && inv.dueDate < todayIso && overdueIssuedRefs.length < 5) {
        overdueIssuedRefs.push(`${inv.reference} (due ${inv.dueDate})`);
      }
    } else if (inv.status === "void") {
      voidCountInLoaded += 1;
    }
  }

  const draftTotalsByCurrency: Record<string, string> = {};
  for (const [currency, cents] of draftTotalsMap) {
    draftTotalsByCurrency[currency] = formatCents(cents);
  }
  const issuedTotalsByCurrency: Record<string, string> = {};
  for (const [currency, cents] of issuedTotalsMap) {
    issuedTotalsByCurrency[currency] = formatCents(cents);
  }

  const boqAvailable = Boolean(context.boq?.available);
  const takeoffAvailable = Boolean(context.takeoff?.available);
  const boqItems = boqAvailable ? (context.boq?.items ?? []) : [];
  const takeoffItems = takeoffAvailable ? (context.takeoff?.items ?? []) : [];
  const takeoffByKey = new Map<string, (typeof takeoffItems)[number]>();
  for (const item of takeoffItems) {
    const unitKey = normalizeMatchKey(item.unit);
    const nameKey = normalizeMatchKey(item.name);
    if (unitKey && nameKey && !takeoffByKey.has(`${nameKey}::${unitKey}`)) {
      takeoffByKey.set(`${nameKey}::${unitKey}`, item);
    }
  }

  const exactMatches: AssistantAdvisorChecks["boqVsTakeoff"]["exactMatches"] = [];
  if (boqAvailable && takeoffAvailable) {
    for (const boqItem of boqItems) {
      if (exactMatches.length >= 8) break;
      const unitKey = normalizeMatchKey(boqItem.unit);
      if (!unitKey) continue;
      const descKey = normalizeMatchKey(boqItem.description);
      const secKey = normalizeMatchKey(boqItem.section);
      const match =
        (descKey ? takeoffByKey.get(`${descKey}::${unitKey}`) : undefined) ??
        (secKey ? takeoffByKey.get(`${secKey}::${unitKey}`) : undefined);
      if (!match) continue;
      const boqQty = boqItem.quantity ?? boqItem.calculatedQuantity;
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
        unit: boqItem.unit ?? match.unit,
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
  for (const po of details?.purchaseOrders ?? []) {
    if (po.status === "draft") draftPoCount += 1;
    else if (po.status === "issued" || po.status === "partially_invoiced") openPoCount += 1;
    else closedOrCancelledPoCount += 1;
  }

  const shortfallItems: AssistantAdvisorChecks["procurementGaps"]["shortfallItems"] = [];
  for (const item of context.procurement?.items ?? []) {
    if (shortfallItems.length >= 8) break;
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

  const unapprovedOrDraftExpenseCountInLoaded = (details?.expenses ?? []).filter(
    (e) => !e.isActualCost && e.status !== "void",
  ).length;
  const pendingBudgetRevisionsCountInLoaded = (details?.budgetRevisions ?? []).filter(
    (r) => r.status === "pending",
  ).length;
  const unverifiedOverdueMilestones = (context.project.milestones ?? [])
    .filter((m) => !m.verified && !m.completedAt && m.dueDate && m.dueDate < todayIso)
    .slice(0, 5)
    .map((m) => `${m.title} (due ${m.dueDate})`);
  const drawingsWithPendingOrUnreviewedCandidates = context.drawings.items.filter(
    (d) =>
      (d.reviewTotals && d.reviewTotals.pending > 0) ||
      (!d.reviewTotals && d.extractedCandidateCount > 0),
  ).length;
  const manualTakeoffItemsCount = takeoffItems.filter(
    (t) => t.quantityStatus === "manual_unverified_source",
  ).length;
  const unavailableTakeoffCalcCount = takeoffItems.filter(
    (t) => t.quantityStatus === "calculation_unavailable",
  ).length;
  const draftBoqCount = (context.boq?.documents ?? []).filter((b) => b.status === "draft").length;
  const issuedBoqCount = (context.boq?.documents ?? []).filter((b) => b.status === "issued").length;

  const truncatedSections: string[] = [];
  if (context.drawings.truncated) truncatedSections.push("drawings");
  if (context.otherDocuments?.truncated) truncatedSections.push("otherDocuments");
  if (context.takeoff?.truncated) truncatedSections.push("takeoff.items");
  if (context.boq?.truncatedDocuments) truncatedSections.push("boq.documents");
  if (context.boq?.truncatedItems) truncatedSections.push("boq.items");
  if (details?.truncated.expenses) truncatedSections.push("financials.expenses");
  if (details?.truncated.purchaseOrders) truncatedSections.push("financials.purchaseOrders");
  if (details?.truncated.invoices) truncatedSections.push("financials.invoices");
  if (details?.truncated.budgetRevisions) truncatedSections.push("financials.budgetRevisions");
  if (details?.truncated.payments) truncatedSections.push("financials.payments");
  if (details?.truncated.laborEntries) truncatedSections.push("financials.laborEntries");
  if (details?.truncated.expenseLines) truncatedSections.push("financials.expenseLines");
  if (details?.truncated.invoiceLines) truncatedSections.push("financials.invoiceLines");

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
      truncated: Boolean(details?.truncated.invoices),
    },
    boqVsTakeoff: {
      comparable: boqAvailable && takeoffAvailable,
      unavailableReason: !boqAvailable
        ? (context.boq?.unavailableReason ?? context.unavailableReason.boq)
        : !takeoffAvailable
          ? (context.takeoff?.unavailableReason ?? context.unavailableReason.takeoff)
          : null,
      boqItemCount: boqItems.length,
      takeoffItemCount: takeoffItems.length,
      truncated: Boolean(context.boq?.truncatedItems || context.takeoff?.truncated),
      matchRule:
        "Exact normalized name and unit only; differently named items require manual comparison.",
      exactMatches,
    },
    procurementGaps: {
      workflowsAvailable: Boolean(context.procurement?.workflowsAvailable),
      boqAvailable,
      draftPoCount,
      openPoCount,
      closedOrCancelledPoCount,
      poCountTotal: context.financials.recordCounts.purchaseOrders,
      expenseLinesCount: details?.expenseLines.length ?? 0,
      poTruncated: Boolean(details?.truncated.purchaseOrders),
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
      financialIssuesCount: context.financials.issues.length,
      truncatedSections,
    },
    profitabilityGuard: (() => {
      if (!financialsLoaded) {
        return {
          financialsLoaded: false,
          hasZeroRecordedExpenses: false,
          profitDeterminable: false as const,
          reason:
            "Financial records were not loaded for this question; do not treat missing values as zero or estimate profit.",
        };
      }
      const hasZeroRecordedExpenses =
        context.financials.recordCounts.expenses === 0 &&
        (actualCostCents === null || actualCostCents === 0n);
      if (hasZeroRecordedExpenses) {
        return {
          financialsLoaded: true,
          hasZeroRecordedExpenses: true,
          profitDeterminable: false as const,
          reason:
            "Zero approved expenses are recorded yet. Remaining budget, contract value, invoiced revenue, and zero actual costs are NOT profit or expected profit.",
        };
      }
      if (actualCostCents === null || approvedBudgetCents === null) {
        return {
          financialsLoaded: true,
          hasZeroRecordedExpenses: false,
          profitDeterminable: false as const,
          reason:
            "Verified budget or actual cost figures are unavailable; do not calculate or imply expected profit.",
        };
      }
      return {
        financialsLoaded: true,
        hasZeroRecordedExpenses: false,
        profitDeterminable: false as const,
        reason:
          "Verified total cost-to-complete and recognized revenue estimates are not present in context; do not declare expected profit or margin.",
      };
    })(),
  };
}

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
  const enriched: ProjectAssistantContext = context.advisorChecks
    ? context
    : { ...context, advisorChecks: buildAssistantAdvisorChecks(context) };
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
