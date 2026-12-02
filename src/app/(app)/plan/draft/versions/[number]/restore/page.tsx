import { notFound } from "next/navigation";
import { PAGE_FRAME, PageHeader } from "@/components/shell/page-header";
import { SubmitButton } from "@/components/ui/submit-button";
import { FIELD_LABEL } from "@/lib/deck-charters";
import { MAX_CHANGES_PER_CALL } from "@/lib/plan-draft-db";
import { previewRestore } from "@/lib/plan-publish-db";
import { draftPlan } from "@/lib/plan-versions";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { restoreAction } from "../../../actions";
import { showValue } from "../../../show-value";

export const dynamic = "force-dynamic";
export const metadata = { title: "Restore a plan version — Awayday" };

/** Restore (design §7): version k's values come back into the draft as one batch; nothing is live until a publish. Admins only. */
export default async function RestorePage({ params, searchParams }: { params: Promise<{ number: string }>; searchParams: Promise<{ error?: string }> }) {
  const session = await requireSession({ role: "admin" });
  const plan = await draftPlan();
  if (!plan) notFound();
  const { number: raw } = await params;
  if (!/^\d{1,6}$/.test(raw)) notFound();
  const number = Number(raw);
  const draft = await prisma.planDraft.findUnique({ where: { planVersionId: plan.id }, select: { id: true } });
  if (!draft) notFound();
  const { error } = await searchParams;
  const actor = { id: session.user.id, name: session.user.name ?? session.user.email ?? "Admin", role: session.user.role };
  const result = await previewRestore(actor, draft.id, number);
  if (!result.ok) {
    if (result.status === 404) notFound();
    return (
      <div className={`${PAGE_FRAME} flex max-w-4xl flex-col gap-6`}>
        <PageHeader back={{ href: "/plan/draft/versions", label: "versions" }} eyebrow={`${plan.code} draft`} title="Can't restore" />
        <p className="rounded-lg border border-risk/40 bg-risk-soft px-3.5 py-2.5 text-sm text-ink">{result.error}</p>
      </div>
    );
  }
  const p = result.preview;

  return (
    <div className={`${PAGE_FRAME} flex max-w-4xl flex-col gap-6`}>
      <PageHeader
        back={{ href: "/plan/draft/versions", label: "versions" }}
        eyebrow={`${plan.code} draft`}
        title={`Restore version ${number}`}
        description="Adds the changes below to the draft as one batch (undoable together). SIs added since are retired, never deleted. Nothing is live until an admin publishes."
      />
      {error && <p className="rounded-lg border border-risk/40 bg-risk-soft px-3.5 py-2.5 text-sm text-ink">{error}</p>}
      {p.problems.length > 0 && (
        <section aria-label="Not restored" className="rounded-xl border border-warn/50 bg-warn-soft/40 p-4 text-xs text-ink">
          <p className="font-medium">Not restored:</p>
          <ul className="mt-1 list-disc pl-5">
            {p.problems.map((m, i) => (
              <li key={i}>{m}</li>
            ))}
          </ul>
        </section>
      )}
      {p.changes.length === 0 ? (
        <p className="text-sm text-ink-muted">The draft already matches version {number}; there is nothing to restore.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-surface">
          <table className="w-full text-xs">
            <tbody className="divide-y divide-border">
              {p.changes.map((c, i) => (
                <tr key={i}>
                  <td className="px-3 py-2 align-top font-medium text-ink">{c.entity === "INITIATIVE" ? c.key : `${c.entity === "AREA" ? "Pillar" : "Measure"} ${c.key}`}</td>
                  <td className="px-3 py-2 align-top text-ink-muted">{FIELD_LABEL[c.field] ?? c.field}</td>
                  <td className="px-3 py-2 align-top text-ink-faint">{showValue(c.before)}</td>
                  <td className="px-3 py-2 align-top text-ink">→ {showValue(c.after)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <form action={restoreAction}>
        <input type="hidden" name="draftId" value={draft.id} />
        <input type="hidden" name="number" value={number} />
        <input type="hidden" name="hash" value={p.hash} />
        <SubmitButton disabled={p.changes.length === 0 || p.changes.length > MAX_CHANGES_PER_CALL}>
          Add {p.changes.length} change{p.changes.length === 1 ? "" : "s"} to the draft
        </SubmitButton>
      </form>
    </div>
  );
}
