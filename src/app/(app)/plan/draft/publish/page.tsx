import { notFound } from "next/navigation";
import { PAGE_FRAME, PageHeader } from "@/components/shell/page-header";
import { Label } from "@/components/ui/label";
import { SubmitButton } from "@/components/ui/submit-button";
import { Textarea } from "@/components/ui/textarea";
import { FIELD_LABEL } from "@/lib/deck-charters";
import { previewPublish } from "@/lib/plan-publish-db";
import { draftPlan } from "@/lib/plan-versions";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { publishAction } from "../actions";
import { showValue } from "../show-value";

export const dynamic = "force-dynamic";
export const metadata = { title: "Publish the plan draft — Awayday" };

const REASON: Record<string, string> = {
  "edited-since-import": "changed live outside the draft since the version the draft builds on",
  "no-baseline": "no record of the base version's value",
  "lead-conflict": "a lead changed live outside the draft",
  "restores-retired": "retired or brought back live outside the draft",
  "retirement-changed": "retirement changed live outside the draft",
  "restored-live": "brought back live outside the draft; the draft still has it retired",
  "deleted-live": "deleted live outside the draft; keep it deleted, or recreate it",
  "retirement-changed-live": "retirement (day or reason) changed live outside the draft",
  "objective-changed-live": "the draft clears the objective, which changed live outside the draft",
};

/** The Publish dialog (design §7, §11): what goes live, the drift to decide, a note, confirm. Admins only. */
export default async function PublishPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const session = await requireSession({ role: "admin" });
  const plan = await draftPlan();
  if (!plan) notFound();
  const draft = await prisma.planDraft.findUnique({ where: { planVersionId: plan.id }, select: { id: true } });
  if (!draft) notFound();
  const { error } = await searchParams;
  const actor = { id: session.user.id, name: session.user.name ?? session.user.email ?? "Admin", role: session.user.role };
  const result = await previewPublish(actor, draft.id);
  if (!result.ok) {
    if (result.status === 404) notFound();
    return (
      <div className={`${PAGE_FRAME} flex max-w-4xl flex-col gap-6`}>
        <PageHeader back={{ href: "/plan/draft/versions", label: "versions" }} eyebrow={`${plan.code} draft`} title="Can't publish" />
        <p className="rounded-lg border border-risk/40 bg-risk-soft px-3.5 py-2.5 text-sm text-ink">{result.error}</p>
      </div>
    );
  }
  const p = result.preview;
  const blocked = p.errors.length > 0;

  return (
    <div className={`${PAGE_FRAME} flex max-w-4xl flex-col gap-6`}>
      <PageHeader
        back={{ href: "/plan/draft/versions", label: "versions" }}
        eyebrow={`${plan.code} draft`}
        title={`Publish version ${p.nextNumber}`}
        description={`${p.openChanges} unpublished change${p.openChanges === 1 ? "" : "s"} since version ${p.baseNumber}. Publishing writes them live through the charter importer, with an audit row for each write.`}
      />
      {error && <p className="rounded-lg border border-risk/40 bg-risk-soft px-3.5 py-2.5 text-sm text-ink">{error}</p>}
      {blocked && (
        <section aria-label="Can't publish" className="rounded-xl border border-risk/40 bg-risk-soft p-4 text-sm text-ink">
          <p className="font-medium">Can&apos;t publish yet:</p>
          <ul className="mt-2 list-disc pl-5 text-xs">
            {p.errors.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        </section>
      )}

      <section aria-label="What goes live" className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold text-ink">What goes live ({p.lines.length})</h2>
        {p.lines.length === 0 ? (
          <p className="text-xs text-ink-muted">Nothing would change live.</p>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-border bg-surface">
            <table className="w-full text-xs">
              <tbody className="divide-y divide-border">
                {p.lines.map((l, i) => (
                  <tr key={i}>
                    <td className="px-3 py-2 align-top font-medium text-ink">{l.subject}</td>
                    <td className="px-3 py-2 align-top text-ink-muted">{FIELD_LABEL[l.field] ?? l.field}</td>
                    <td className="px-3 py-2 align-top text-ink-faint">{showValue(l.from)}</td>
                    <td className="px-3 py-2 align-top text-ink">→ {showValue(l.to)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <form action={publishAction} className="flex flex-col gap-4">
        <input type="hidden" name="draftId" value={p.draftId} />
        <input type="hidden" name="hash" value={p.hash} />
        {p.drift.length > 0 && (
          <section aria-label="Changed live outside the draft" className="flex flex-col gap-2">
            <h2 className="text-sm font-semibold text-ink">Changed live outside the draft ({p.drift.length})</h2>
            <p className="text-xs text-ink-muted">These live values changed since version {p.baseNumber} by another path. Keep the live value, or take the draft&apos;s.</p>
            <ul className="flex flex-col gap-2">
              {p.drift.map((d) => (
                <li key={d.key} className="rounded-xl border border-warn/50 bg-warn-soft/40 p-3 text-xs">
                  {/* A group with its subject as the name, so the two choices are read with what they decide. */}
                  <fieldset className="m-0 min-w-0 border-0 p-0">
                  <legend className="p-0 font-medium text-ink">
                    {d.subject} · {FIELD_LABEL[d.field] ?? d.field}
                  </legend>
                  <p className="text-ink-faint">{REASON[d.reason] ?? d.reason}</p>
                  <p className="mt-1 text-ink">Live: {showValue(d.live)}</p>
                  <p className="text-ink">Draft: {showValue(d.draft)}</p>
                  <div className="mt-2 flex gap-4">
                    <label className="flex items-center gap-1.5">
                      <input type="radio" name={`drift:${d.key}`} value="keep" required /> Keep live
                    </label>
                    <label className="flex items-center gap-1.5">
                      <input type="radio" name={`drift:${d.key}`} value="take" required /> Take draft
                    </label>
                  </div>
                  </fieldset>
                </li>
              ))}
            </ul>
          </section>
        )}
        {p.aiInferred.length > 0 && (
          <section aria-label="AI-inferred values" className="flex flex-col gap-2">
            <h2 className="text-sm font-semibold text-ink">AI-inferred values ({p.aiInferred.length})</h2>
            <p className="text-xs text-ink-muted">Claude proposed these from the deck&apos;s slides, and someone accepted each one. Check each against its slide before publishing.</p>
            <ul className="flex flex-col gap-2">
              {p.aiInferred.map((c) => (
                <li key={c.id} className="rounded-xl border border-border bg-surface p-3 text-xs">
                  <p className="font-medium text-ink">
                    {c.subject} · {FIELD_LABEL[c.field] ?? c.field}
                  </p>
                  <p className="text-ink-faint">{showValue(c.before)}</p>
                  <p className="text-ink">→ {showValue(c.after)}</p>
                  {c.note && <p className="mt-1 whitespace-pre-wrap text-ink-muted">{c.note}</p>}
                  {c.replaced && <p className="text-ink-faint">Replaced by a later change in the draft.</p>}
                </li>
              ))}
            </ul>
            <label className="flex items-center gap-1.5 text-sm text-ink">
              <input type="checkbox" name="aiChecked" value="yes" required /> {p.aiInferred.length} AI-inferred value{p.aiInferred.length === 1 ? "" : "s"}, I checked them
            </label>
          </section>
        )}
        {p.warnings.length > 0 && (
          <details className="text-xs text-ink-muted">
            <summary className="cursor-pointer">Notes from the importer ({p.warnings.length})</summary>
            <ul className="mt-2 list-disc pl-5">
              {p.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          </details>
        )}
        <Label className="flex flex-col gap-1.5">
          Note (optional)
          <Textarea name="note" rows={3} maxLength={2000} size="sm" placeholder="What this version is" />
        </Label>
        <div>
          <SubmitButton disabled={blocked}>Publish version {p.nextNumber}</SubmitButton>
        </div>
      </form>
    </div>
  );
}
