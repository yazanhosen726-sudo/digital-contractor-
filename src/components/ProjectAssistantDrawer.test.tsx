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
});

