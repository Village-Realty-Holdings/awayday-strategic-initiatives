import type { AssistantEvent } from "@/lib/assistant-core";

/** An assistant turn as server-sent events. A turn that throws ends with an error event, and a client that left stops nothing but the sending. */
export function eventStream(run: (emit: (e: AssistantEvent) => void) => Promise<void>): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const emit = (e: AssistantEvent) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`));
        } catch {
          closed = true;
        }
      };
      try {
        await run(emit);
      } catch {
        emit({ type: "error", error: "Claude could not answer. Try again in a moment." });
      } finally {
        closed = true;
        try {
          controller.close();
        } catch {}
      }
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" } });
}
