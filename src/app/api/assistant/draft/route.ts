import { requireApp } from "@/lib/session";
import { audit } from "@/lib/audit";
import { sameOrigin } from "@/lib/same-origin";
import { chargeAiCall } from "@/lib/ai-rate-limit";
import { draftTurnRunning, openDraftAssistant, runDraftChatTurn, TURN_RUNNING } from "@/lib/assistant-draft-chat";
import { CHAT_LIMITS } from "@/lib/assistant-reads";
import { eventStream } from "@/lib/assistant-stream";

// One turn of the plan draft's assistant (scope B-3), streamed as server-sent
// events like the month's. For whoever may write something in the draft, by
// their own row; cookie-authenticated POST, so the Origin is checked; AI and
// the plan draft must be on. The shared AI rate limit counts each model call:
// the first here, before streaming starts, each later round in the turn.

const json = (body: unknown, status: number) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req: Request) {
  const session = await requireApp("initiatives");
  if (!sameOrigin(req)) {
    await audit(session.user.id, "DENIED", "ReviewChatThread", "draft-turn", { after: { reason: "origin" } });
    return json({ ok: false, error: "Refused: the request did not come from the app." }, 403);
  }
  const actor = { id: session.user.id, name: session.user.name ?? session.user.email ?? "User", role: session.user.role };
  const opened = await openDraftAssistant(actor);
  if (!opened.ok) return json({ ok: false, error: opened.error }, opened.status);
  let body: { text?: unknown; attachments?: unknown };
  try {
    const raw = await req.text();
    if (raw.length > CHAT_LIMITS.textChars * 4 + 10_000) return json({ ok: false, error: "The message is too long." }, 413);
    const read: unknown = JSON.parse(raw);
    if (!read || typeof read !== "object") throw new Error("not an object");
    body = read;
  } catch {
    return json({ ok: false, error: "Send JSON." }, 400);
  }
  if (await draftTurnRunning(actor, opened.draft.draftId)) return json({ ok: false, error: TURN_RUNNING }, 409);
  const refused = await chargeAiCall(actor.id);
  if (refused) return json({ ok: false, error: refused }, 429);
  return eventStream((emit) => runDraftChatTurn(actor, { text: body.text, attachments: body.attachments }, emit, req.signal));
}
