import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const { mockGetSession } = vi.hoisted(() => ({
  mockGetSession: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getSession: mockGetSession },
  },
}));

import { ProjectAssistantDrawer } from "./ProjectAssistantDrawer";

const PROJECT_ID = "00000000-0000-4000-8000-000000000001";

function streamFromChunks(chunks: string[]) {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

describe("ProjectAssistantDrawer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSession.mockResolvedValue({ data: { session: { access_token: "aaa.bbb.ccc" } } });
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("opens read-only drawer, streams assistant reply, and sends Authorization Bearer token", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(streamFromChunks(["Approved budget is ", "$100,000 [Financial Report]."]), {
        status: 200,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    render(<ProjectAssistantDrawer projectId={PROJECT_ID} projectName="Villa North" />);
    fireEvent.click(screen.getByRole("button", { name: "Ask assistant" }));

    expect(screen.getByText(/Read-only · This session only/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Ask about this project…"), {
      target: { value: "What is the budget?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(screen.getByText("Approved budget is $100,000 [Financial Report].")).toBeInTheDocument();
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://plain-math-7950.yazanhosen726.workers.dev");
    expect((init.headers as Record<string, string>)["Authorization"]).toBe("Bearer aaa.bbb.ccc");
    expect(JSON.parse(String(init.body))).toEqual({
      projectId: PROJECT_ID,
      messages: [{ role: "user", content: "What is the budget?" }],
    });
  });

  it("displays clear error states for exhausted credits (402) and rate limits (429)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "No credits" }), {
          status: 402,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Too many requests" }), {
          status: 429,
          headers: { "Content-Type": "application/json" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    render(<ProjectAssistantDrawer projectId={PROJECT_ID} projectName="Villa North" />);
    fireEvent.click(screen.getByRole("button", { name: "Ask assistant" }));

    fireEvent.click(screen.getByRole("button", { name: /Summarize budget/ }));
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/credits are exhausted/i);
    });

    fireEvent.change(screen.getByLabelText("Ask about this project…"), {
      target: { value: "Which project modules are currently unavailable?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/rate-limited/i);
    });
  });

  it("supports controlled open state without rendering a duplicate trigger button", () => {
    const onOpenChange = vi.fn();
    render(
      <ProjectAssistantDrawer
        projectId={PROJECT_ID}
        projectName="Villa North"
        open
        onOpenChange={onOpenChange}
        hideTrigger
      />,
    );

    expect(screen.queryByRole("button", { name: "Ask assistant" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText(/Villa North/)).toBeInTheDocument();
  });

  it("renders the first streamed chunk immediately and flushes subsequent chunks cleanly", async () => {
    const encoder = new TextEncoder();
    let controllerRef!: ReadableStreamDefaultController<Uint8Array>;
    const controlledStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controllerRef = controller;
      },
    });
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(controlledStream, {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Server-Timing": "auth;dur=12.4, db;dur=48.1, gemini_ttft;dur=320.5",
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    render(<ProjectAssistantDrawer projectId={PROJECT_ID} projectName="Villa North" />);
    fireEvent.click(screen.getByRole("button", { name: "Ask assistant" }));
    fireEvent.change(screen.getByLabelText("Ask about this project…"), {
      target: { value: "كم المتبقي من الميزانية؟" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    controllerRef.enqueue(encoder.encode("المتبقي من الميزانية "));

    await waitFor(() => {
      expect(screen.getByText("المتبقي من الميزانية")).toBeInTheDocument();
    });

    controllerRef.enqueue(encoder.encode("75,000 دولار [Financial Report]."));
    controllerRef.close();

    await waitFor(() => {
      expect(
        screen.getByText("المتبقي من الميزانية 75,000 دولار [Financial Report]."),
      ).toBeInTheDocument();
    });
  });

  it("preserves exact 1-to-1 message ownership across sequential turns", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(streamFromChunks(["Answer 1."]), {
          status: 200,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(streamFromChunks(["Answer 2."]), {
          status: 200,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    render(<ProjectAssistantDrawer projectId={PROJECT_ID} projectName="Villa North" />);
    fireEvent.click(screen.getByRole("button", { name: "Ask assistant" }));

    fireEvent.change(screen.getByLabelText("Ask about this project…"), {
      target: { value: "First question" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(screen.getByText("Answer 1.")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText("Ask about this project…"), {
      target: { value: "Second question" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(screen.getByText("Answer 2.")).toBeInTheDocument();
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const body1 = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body));
    const body2 = JSON.parse(String((fetchMock.mock.calls[1] as [string, RequestInit])[1].body));
    expect(body1.messages).toEqual([{ role: "user", content: "First question" }]);
    expect(body2.messages).toEqual([
      { role: "user", content: "First question" },
      { role: "assistant", content: "Answer 1." },
      { role: "user", content: "Second question" },
    ]);
  });

  it("keeps an unanswered first message visible and never merges it into the second request", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(streamFromChunks([]), {
          status: 200,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(streamFromChunks(["Second reply only."]), {
          status: 200,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    render(<ProjectAssistantDrawer projectId={PROJECT_ID} projectName="Villa North" />);
    fireEvent.click(screen.getByRole("button", { name: "Ask assistant" }));

    fireEvent.change(screen.getByLabelText("Ask about this project…"), {
      target: { value: "First question with empty reply" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/empty response/i);
    });
    // First message is not silently discarded from the conversation UI.
    expect(screen.getByText("First question with empty reply")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Ask about this project…"), {
      target: { value: "Second standalone question" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(screen.getByText("Second reply only.")).toBeInTheDocument();
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    const body2 = JSON.parse(String((fetchMock.mock.calls[1] as [string, RequestInit])[1].body));
    expect(body2.messages).toEqual([{ role: "user", content: "Second standalone question" }]);
  });

  it("blocks duplicate rapid submissions before React state finishes updating", async () => {
    let resolveSession!: (val: { data: { session: { access_token: string } } }) => void;
    mockGetSession.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSession = resolve;
        }),
    );

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(streamFromChunks(["Single reply."]), {
        status: 200,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    render(<ProjectAssistantDrawer projectId={PROJECT_ID} projectName="Villa North" />);
    fireEvent.click(screen.getByRole("button", { name: "Ask assistant" }));

    const input = screen.getByLabelText("Ask about this project…");
    fireEvent.change(input, { target: { value: "Rapid test" } });
    // Trigger two consecutive Enter submits synchronously before async session lookup resolves.
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Enter" });

    resolveSession({ data: { session: { access_token: "aaa.bbb.ccc" } } });

    await waitFor(() => {
      expect(screen.getByText("Single reply.")).toBeInTheDocument();
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getAllByText("Rapid test")).toHaveLength(1);
  });

  it("recovers cleanly after a failed Arabic message without merging turns", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("Network error"))
      .mockResolvedValueOnce(
        new Response(streamFromChunks(["الرد الثاني مستقل وواضح."]), {
          status: 200,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    render(<ProjectAssistantDrawer projectId={PROJECT_ID} projectName="Villa North" />);
    fireEvent.click(screen.getByRole("button", { name: "Ask assistant" }));

    fireEvent.change(screen.getByLabelText("Ask about this project…"), {
      target: { value: "ما وضع المشروع؟" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/Network error/i);
    });
    expect(screen.getByText("ما وضع المشروع؟")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Ask about this project…"), {
      target: { value: "كم المتبقي من الميزانية؟" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(screen.getByText("الرد الثاني مستقل وواضح.")).toBeInTheDocument();
    });

    const body2 = JSON.parse(String((fetchMock.mock.calls[1] as [string, RequestInit])[1].body));
    expect(body2.messages).toEqual([{ role: "user", content: "كم المتبقي من الميزانية؟" }]);
  });
});



