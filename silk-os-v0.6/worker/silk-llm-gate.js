// SILK LLM kill switch (Milestone 1; DR-003 requirement, DR-004 scope).
//
// SILK_LLM_DISABLED is a server-side Worker variable. It can only be changed
// by whoever deploys the Worker — never by a client request, a chat message,
// or a settings write. When it is on:
//   - every LLM call in the system is refused at the single choke point
//     (callAI in worker/silk-core.js) with the plain-language notice below;
//   - the chat route returns that notice as a normal reply, after the
//     deterministic routers (Life Control, calendar chat, command registry)
//     have had their chance — so deterministic commands keep working with
//     the AI switched off (the §17 acceptance environment).

export const LLM_DISABLED_MESSAGE =
  "Intelligence is off right now — SILK's AI is disabled (SILK_LLM_DISABLED), so nothing was sent to a model. " +
  "Deterministic commands still work: try “good morning”, “set a timer for 25 minutes”, “study mode”, “mark workout done”, or “good night”.";

const TRUTHY = new Set(["1", "true", "yes", "on"]);

export function llmDisabled(env) {
  const value = String(env?.SILK_LLM_DISABLED ?? "").trim().toLowerCase();
  return TRUTHY.has(value);
}

export function llmDisabledChatPayload() {
  return {
    reply: LLM_DISABLED_MESSAGE,
    provider: "silk",
    model: "SILK Commands",
    model_id: "silk.commands",
    sources: [],
    action: { type: "llm_disabled" },
  };
}

export function llmDisabledStreamResponse() {
  const encoder = new TextEncoder();
  const payload = llmDisabledChatPayload();
  const body = new ReadableStream({
    start(controller) {
      const emit = (event, data) => controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      emit("activity", { state: "commands", label: "Intelligence is off — deterministic commands only" });
      emit("message", payload);
      emit("activity", { state: "idle", label: "Ready" });
      emit("done", { ok: true });
      controller.close();
    },
  });
  return new Response(body, {
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-store", Connection: "keep-alive" },
  });
}
