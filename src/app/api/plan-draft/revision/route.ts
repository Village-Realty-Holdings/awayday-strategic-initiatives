import { draftFreshness } from "@/lib/plan-draft-list";
import type { Tx } from "@/lib/plan-draft-load";
import { draftPlan } from "@/lib/plan-versions";
import { prisma } from "@/lib/prisma";
import { requireApp } from "@/lib/session";

// The Changes list's freshness check (design §6; PR P6): the draft's revision,
// and how many changes were added since the list was read, and by whom. Read
// only, for anyone who may read the draft; not found while `plan.draft` is off.

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(req: Request) {
  await requireApp("initiatives");
  const plan = await draftPlan();
  const seq = Number(new URL(req.url).searchParams.get("seq") ?? "");
  if (!Number.isInteger(seq) || seq < 0) return json({ error: "Bad request." }, 400);
  const fresh = plan && (await draftFreshness(prisma as unknown as Tx, plan.id, seq));
  return fresh ? json(fresh) : json({ error: "Not found." }, 404);
}
