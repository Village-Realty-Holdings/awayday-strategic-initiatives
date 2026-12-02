"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { flash } from "@/lib/flash";
import { publishDraft, restoreVersion, type DriftChoice } from "@/lib/plan-publish-db";
import { requireSession } from "@/lib/session";

// Publish and restore (design §7; PR P4). Admins only: requireSession refuses
// anyone else, and the service checks the role and the `plan.draft` setting
// again inside its transaction.

async function admin() {
  const session = await requireSession({ role: "admin" });
  return { id: session.user.id, name: session.user.name ?? session.user.email ?? "Admin", role: session.user.role };
}

const back = (path: string, error: string) => redirect(`${path}?error=${encodeURIComponent(error.slice(0, 300))}`);

export async function publishAction(fd: FormData): Promise<void> {
  const actor = await admin();
  const draftId = String(fd.get("draftId") ?? "");
  const choices: Record<string, DriftChoice> = {};
  for (const [name, value] of fd.entries()) {
    if (name.startsWith("drift:") && (value === "keep" || value === "take")) choices[name.slice(6)] = value;
  }
  const result = await publishDraft(actor, draftId, { hash: String(fd.get("hash") ?? ""), choices, note: String(fd.get("note") ?? ""), aiChecked: fd.get("aiChecked") === "yes" });
  if (!result.ok) back("/plan/draft/publish", result.error);
  else {
    await flash(`Published version ${result.number} (${result.changes} change${result.changes === 1 ? "" : "s"}).`);
    // Live pages read the new values after the commit.
    revalidatePath("/", "layout");
    redirect("/plan/draft/versions");
  }
}

export async function restoreAction(fd: FormData): Promise<void> {
  const actor = await admin();
  const draftId = String(fd.get("draftId") ?? "");
  const number = Number(fd.get("number"));
  const path = `/plan/draft/versions/${Number.isInteger(number) ? number : 0}/restore`;
  const result = await restoreVersion(actor, draftId, number, String(fd.get("hash") ?? ""));
  if (!result.ok) back(path, result.error);
  else {
    await flash(`Added ${result.added} change${result.added === 1 ? "" : "s"} restoring version ${result.number} to the draft. They go live when an admin publishes.`);
    revalidatePath("/plan/draft", "layout");
    redirect("/plan/draft/versions");
  }
}
