import { requireApp } from "@/lib/session";
import { audit } from "@/lib/audit";
import { sameOrigin } from "@/lib/same-origin";
import { chargeAiCall } from "@/lib/ai-rate-limit";
import { getAiFeatures } from "@/lib/ai-features";
import { PERIOD_PATTERN } from "@/lib/review-model";
import { prisma } from "@/lib/prisma";
import { CHAT_LIMITS, runChatTurn, type ChatEvent } from "@/lib/review-chat";

// One turn of the review assistant, streamed as server-sent events (text deltas,
// tool steps, suggestion counts, done/error). Admins only; cookie-authenticated
// POST, so the Origin is checked; AI must be on. The shared AI rate limit (40
// Claude calls an hour per user) counts each model call: the first here, before
// streaming starts, and each later round of the turn in runChatTurn. The
// client's abort stops the model.

const json = (body: unknown, status: number) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req: Request, { params }: { params: Promise<{ period: string }> }) {
  const session = await requireApp("initiatives");
  if (!sameOrigin(req)) {
    await audit(session.user.id, "DENIED", "ReviewChatThread", "turn", { after: { reason: "origin" } });
    return json({ ok: false, error: "Refused: the request did not come from the app." }, 403);
  }
  if (session.user.role !== "admin") return json({ ok: false, error: "The review assistant is for admins." }, 403);
  const ai = await getAiFeatures();
  if (!ai.available) return json({ ok: false, error: ai.reason ?? "AI is off." }, 503);
  const { period } = await params;
  if (!PERIOD_PATTERN.test(period) || !(await prisma.reviewPeriod.findUnique({ where: { id: period }, select: { id: true } }))) return json({ ok: false, error: "Unknown month." }, 404);
  let body: { text?: unknown; attachments?: unknown };
  try {
    const raw = await req.text();
    if (raw.length > CHAT_LIMITS.textChars * 4 + 10_000) return json({ ok: false, error: "The message is too long." }, 413);
    body = JSON.parse(raw);
  } catch {
    return json({ ok: false, error: "Send JSON." }, 400);
  }
  const refused = await chargeAiCall(session.user.id);
  if (refused) return json({ ok: false, error: refused }, 429);

  const actor = { id: session.user.id, name: session.user.name ?? session.user.email ?? "Admin", role: session.user.role };
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const emit = (e: ChatEvent) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`));
        } catch {
          closed = true;
        }
      };
      try {
        await runChatTurn(actor, period, { text: body.text, attachments: body.attachments }, emit, req.signal);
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
