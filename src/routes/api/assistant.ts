import { createFileRoute } from "@tanstack/react-router";
import {
  assistantRequestSchema,
  classifyGatewayError,
  MAX_REQUEST_BODY_BYTES,
} from "@/lib/assistant";
import {
  authenticateAssistantRequest,
  createAssistantStreamResponse,
  loadProjectAssistantContext,
} from "@/lib/assistant.server";

function jsonError(status: number, message: string): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function handleAssistantPost(request: Request): Promise<Response> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return jsonError(415, "Send a JSON request body.");
  }

  const authStart = performance.now();
  let auth: Awaited<ReturnType<typeof authenticateAssistantRequest>>;
  try {
    auth = await authenticateAssistantRequest(request);
  } catch (error) {
    const classified = classifyGatewayError(error);
    return jsonError(classified.status, classified.message);
  }
  const authMs = performance.now() - authStart;

  let rawBody: string;
  try {
    const declaredLength = Number(request.headers.get("content-length") ?? "0");
    if (Number.isFinite(declaredLength) && declaredLength > MAX_REQUEST_BODY_BYTES) {
      return jsonError(413, "Request payload is too large.");
    }
    rawBody = await request.text();
    if (new TextEncoder().encode(rawBody).byteLength > MAX_REQUEST_BODY_BYTES) {
      return jsonError(413, "Request payload is too large.");
    }
  } catch {
    return jsonError(400, "Could not read the request body.");
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    return jsonError(400, "Invalid JSON request body.");
  }

  const parsed = assistantRequestSchema.safeParse(parsedJson);
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message ?? "Invalid assistant request.";
    return jsonError(400, message);
  }

  try {
    const dbStart = performance.now();
    const context = await loadProjectAssistantContext(auth.supabase, parsed.data.projectId, {
      messages: parsed.data.messages,
      signal: request.signal,
    });
    const dbMs = performance.now() - dbStart;
    return await createAssistantStreamResponse({
      context,
      messages: parsed.data.messages,
      signal: request.signal,
      timings: { authMs, dbMs },
    });
  } catch (error) {
    const classified = classifyGatewayError(error);
    return jsonError(classified.status, classified.message);
  }
}

export const Route = createFileRoute("/api/assistant")({
  server: {
    handlers: {
      POST: ({ request }) => handleAssistantPost(request),
    },
  },
});
