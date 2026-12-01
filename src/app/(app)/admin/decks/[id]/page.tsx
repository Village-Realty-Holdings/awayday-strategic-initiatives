import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/session";
import { PAGE_FRAME, PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { NEW_SI, matchArea, type DeckContent, type DeckMapping } from "@/lib/deck-charters";
import { applyAction, decideAction, discardAction, setMappingAction } from "../actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Deck review — Awayday" };

const SECTION = "scroll-mt-24 rounded-xl border border-border bg-surface p-5";
const STATUS_LABEL: Record<string, string> = { MATCH: "Matches", DIFF: "Differs", NEW: "New", RETIRE: "Not in deck", UNREADABLE: "Couldn't read" };
const STATUS_CLASS: Record<string, string> = {
  MATCH: "bg-surface-2 text-ink-muted",
  DIFF: "bg-gold/15 text-navy-deep",
  NEW: "bg-navy/10 text-navy-deep",
  RETIRE: "bg-risk-soft text-risk",
  UNREADABLE: "bg-risk-soft text-risk",
};
const SHOW = ["open", "all", "MATCH", "DIFF", "NEW", "RETIRE", "UNREADABLE"] as const;
type Show = (typeof SHOW)[number];

export default async function DeckReviewPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ show?: string }> }) {
  await requireAdmin();
  const { id } = await params;
  const { show: rawShow } = await searchParams;
  const show: Show = (SHOW as readonly string[]).includes(rawShow ?? "") ? (rawShow as Show) : "open";
  const deck = await prisma.deckExtraction.findUnique({ where: { id }, include: { items: { orderBy: { order: "asc" }, take: 2000 } } });
  if (!deck) notFound();
  const content = deck.content as DeckContent;
  const mapping = deck.mapping as DeckMapping;
  const plan = await prisma.planVersion.findUnique({ where: { code: deck.planCode }, select: { id: true } });
  const [areas, sis] = plan
    ? await Promise.all([
        prisma.strategicArea.findMany({ where: { planVersionId: plan.id }, orderBy: [{ kind: "asc" }, { order: "asc" }], select: { code: true, name: true, kind: true, goal: true, kpiName: true, kpiTarget: true, owner: true, order: true } }),
        prisma.initiative.findMany({ where: { planVersionId: plan.id }, orderBy: { code: "asc" }, take: 500, select: { code: true, name: true, retiredAt: true, strategicArea: { select: { code: true } } } }),
      ])
    : [[], []];
  const storedAreas = areas.map((a) => ({ ...a, kind: a.kind as "VALUE_DRIVER" | "ENABLER", goal: a.goal ?? "", owner: a.owner ?? "" }));

  const counts = Object.fromEntries(Object.keys(STATUS_LABEL).map((s) => [s, deck.items.filter((i) => i.status === s).length]));
  const decisionItems = deck.items.filter((i) => i.status === "DIFF" || i.status === "NEW" || i.status === "RETIRE");
  const undecided = decisionItems.filter((i) => !i.decision).length;
  const approved = decisionItems.filter((i) => i.decision === "APPROVE").length;
  const rejected = decisionItems.filter((i) => i.decision === "REJECT").length;
  const draft = deck.status === "DRAFT";

  const visible = deck.items.filter((i) => {
    if (show === "all") return true;
    if (show === "open") return i.status !== "MATCH";
    return i.status === show;
  });
  const groups = new Map<string, typeof visible>();
  for (const item of visible) groups.set(item.subject, [...(groups.get(item.subject) ?? []), item]);

  return (
    <div className={PAGE_FRAME}>
      <PageHeader
        back={{ href: "/admin/decks", label: "Charter decks" }}
        title={deck.fileName}
        description={`Read ${deck.createdAt.toISOString().slice(0, 10)} by ${deck.createdBy ?? "?"}: ${content.slideCount} slides, ${content.pillars.length} pillar summaries, ${content.charters.length} charters, compared with plan ${deck.planCode}. Nothing is written until Apply, and then only approved values.`}
      />
      <div className="mt-5 flex flex-col gap-6">
        <section className={SECTION} aria-labelledby="summary-title">
          <h2 id="summary-title" className="text-sm font-semibold text-ink">
            {deck.status === "APPLIED" ? "Applied" : deck.status === "DISCARDED" ? "Discarded" : "Review"}
          </h2>
          <p className="mt-1 text-sm text-ink-muted">
            {counts.MATCH} match · {counts.DIFF} differ · {counts.NEW} new · {counts.RETIRE} not in the deck · {counts.UNREADABLE} couldn&apos;t read
            {" · "}
            <strong className="text-ink">{undecided} waiting for a decision</strong> · {approved} approved · {rejected} rejected
          </p>
          <p className="mt-1 text-xs text-ink-faint">
            Source:{" "}
            {deck.storageKey ? (
              <a className="text-navy-deep underline" href={`/api/decks/${deck.id}`}>
                download the deck
              </a>
            ) : deck.link ? (
              <a className="text-navy-deep underline" href={deck.link} target="_blank" rel="noopener noreferrer">
                SharePoint link
              </a>
            ) : (
              "not kept"
            )}{" "}
            · sha256 {deck.contentHash.slice(0, 12)} · reader {deck.parser}
            {deck.appliedAt ? ` · applied ${deck.appliedAt.toISOString().slice(0, 16).replace("T", " ")} UTC by ${deck.appliedBy}, import run ${deck.importRunId}` : ""}
          </p>
          {draft && (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <form action={applyAction}>
                <input type="hidden" name="id" value={deck.id} />
                <Button type="submit" size="sm" disabled={undecided > 0} title={undecided > 0 ? "Decide every value first" : undefined}>
                  Apply {approved} approved value{approved === 1 ? "" : "s"}
                </Button>
              </form>
              {undecided > 0 && (
                <>
                  <form action={decideAction}>
                    <input type="hidden" name="id" value={deck.id} />
                    <input type="hidden" name="scope" value="all" />
                    <input type="hidden" name="decision" value="REJECT" />
                    <Button type="submit" size="sm" variant="secondary">
                      Reject the {undecided} undecided (keep stored)
                    </Button>
                  </form>
                  <form action={decideAction}>
                    <input type="hidden" name="id" value={deck.id} />
                    <input type="hidden" name="scope" value="all" />
                    <input type="hidden" name="decision" value="APPROVE" />
                    <Button type="submit" size="sm" variant="outline">
                      Approve the {undecided} undecided
                    </Button>
                  </form>
                </>
              )}
              <form action={discardAction} className="ml-auto">
                <input type="hidden" name="id" value={deck.id} />
                <Button type="submit" size="sm" variant="destructive">
                  Discard review
                </Button>
              </form>
            </div>
          )}
        </section>

        <section id="mapping" className={SECTION} aria-labelledby="mapping-title">
          <h2 id="mapping-title" className="text-sm font-semibold text-ink">
            Which initiative each charter updates
          </h2>
          <p className="mt-1 mb-3 text-note text-ink-muted">Suggested by name within each pillar. Change any of them; the values are compared again.</p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] text-left text-xs">
              <thead className="text-ink-faint">
                <tr>
                  <th className="py-1 pr-2 font-medium">Slide</th>
                  <th className="py-1 pr-2 font-medium">Charter in the deck</th>
                  <th className="py-1 pr-2 font-medium">Pillar</th>
                  <th className="py-1 font-medium">Updates</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {content.charters.map((c) => {
                  const area = matchArea(c.section, storedAreas);
                  const choice = mapping[c.slide] ?? NEW_SI;
                  const options = [...sis].sort((a, b) => Number(b.strategicArea?.code === area?.code) - Number(a.strategicArea?.code === area?.code));
                  return (
                    <tr key={c.slide}>
                      <td className="py-1.5 pr-2 text-ink-muted">{c.slide}</td>
                      <td className="py-1.5 pr-2 text-ink">{c.name}</td>
                      <td className="py-1.5 pr-2 text-ink-muted">{area?.name ?? `? (${c.section})`}</td>
                      <td className="py-1.5">
                        {draft ? (
                          <form action={setMappingAction} className="flex items-center gap-2">
                            <input type="hidden" name="id" value={deck.id} />
                            <input type="hidden" name="slide" value={c.slide} />
                            <select name="code" defaultValue={choice} aria-label={`Initiative for slide ${c.slide}`} className="max-w-72 rounded-md border border-border bg-surface px-2 py-1 text-xs text-ink">
                              <option value={NEW_SI}>New initiative</option>
                              {options.map((si) => (
                                <option key={si.code} value={si.code}>
                                  {si.code} {si.name}
                                  {si.retiredAt ? " (retired)" : ""}
                                </option>
                              ))}
                            </select>
                            <Button type="submit" size="xs" variant="outline">
                              Save
                            </Button>
                          </form>
                        ) : (
                          <span className="text-ink">{choice === NEW_SI ? "New initiative" : choice}</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section id="values" className={SECTION} aria-labelledby="values-title">
          <h2 id="values-title" className="text-sm font-semibold text-ink">
            Values · where each goes
          </h2>
          <nav aria-label="Show" className="mt-2 mb-4 flex flex-wrap gap-2">
            {SHOW.map((s) => (
              <Link
                key={s}
                href={`/admin/decks/${deck.id}?show=${s}#values`}
                aria-current={s === show ? "page" : undefined}
                className={`rounded-full border px-3 py-1 text-xs ${s === show ? "border-navy bg-navy/10 font-medium text-navy-deep" : "border-border text-ink-muted hover:bg-surface-2"}`}
              >
                {s === "open" ? "Everything but matches" : s === "all" ? "All" : STATUS_LABEL[s]}
              </Link>
            ))}
          </nav>
          {groups.size === 0 && <p className="text-sm text-ink-muted">Nothing to show here.</p>}
          <div className="flex flex-col gap-3">
            {[...groups].map(([subject, items], gi) => {
              const open = items.filter((i) => (i.status === "DIFF" || i.status === "NEW" || i.status === "RETIRE") && !i.decision);
              const anchor = `#g${gi}`;
              return (
                <details key={subject} id={`g${gi}`} open={open.length > 0} className="scroll-mt-24 rounded-lg border border-border">
                  <summary className="cursor-pointer px-3 py-2 text-sm font-medium text-ink">
                    {subject} <span className="text-xs font-normal text-ink-faint">· {items.length} value{items.length === 1 ? "" : "s"}{open.length ? ` · ${open.length} to decide` : ""}</span>
                  </summary>
                  {draft && open.length > 1 && (
                    <form action={decideAction} className="px-3 pb-2">
                      <input type="hidden" name="id" value={deck.id} />
                      <input type="hidden" name="decision" value="APPROVE" />
                      <input type="hidden" name="anchor" value={anchor} />
                      {open.map((i) => (
                        <input key={i.key} type="hidden" name="key" value={i.key} />
                      ))}
                      <Button type="submit" size="xs" variant="outline">
                        Approve all {open.length} here
                      </Button>
                    </form>
                  )}
                  <ul className="divide-y divide-border border-t border-border">
                    {items.map((i) => (
                      <li key={i.id} className="grid gap-2 px-3 py-2 text-xs md:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_minmax(0,1fr)_auto]">
                        <div>
                          <span className={`mr-1 rounded-full px-2 py-0.5 text-micro ${STATUS_CLASS[i.status] ?? ""}`}>{STATUS_LABEL[i.status] ?? i.status}</span>
                          <span className="block pt-1 text-ink-muted">{i.target}</span>
                          {i.slide != null && <span className="text-ink-faint">slide {i.slide}</span>}
                        </div>
                        <div>
                          <span className="block text-micro uppercase tracking-eyebrow text-ink-faint">Stored now</span>
                          <p className="whitespace-pre-wrap text-ink-muted">{i.current ?? "—"}</p>
                        </div>
                        <div>
                          <span className="block text-micro uppercase tracking-eyebrow text-ink-faint">Deck says</span>
                          <p className="whitespace-pre-wrap text-ink">{i.incoming ?? "—"}</p>
                        </div>
                        <div className="flex items-start gap-1">
                          {(i.status === "DIFF" || i.status === "NEW" || i.status === "RETIRE") &&
                            (i.decision ? (
                              <>
                                <span className={`rounded-full px-2 py-0.5 text-micro ${i.decision === "APPROVE" ? "bg-navy/10 text-navy-deep" : "bg-surface-2 text-ink-muted"}`}>
                                  {i.decision === "APPROVE" ? (i.status === "RETIRE" ? "Retire" : "Approved") : i.status === "RETIRE" ? "Keep" : "Rejected"}
                                </span>
                                {draft && <DecideForm id={deck.id} itemKey={i.key} anchor={anchor} buttons={[["CLEAR", "Undo"]]} />}
                              </>
                            ) : (
                              draft && (
                                <DecideForm
                                  id={deck.id}
                                  itemKey={i.key}
                                  anchor={anchor}
                                  buttons={[
                                    ["APPROVE", i.status === "RETIRE" ? "Retire" : "Approve"],
                                    ["REJECT", i.status === "RETIRE" ? "Keep" : "Reject"],
                                  ]}
                                />
                              )
                            ))}
                        </div>
                      </li>
                    ))}
                  </ul>
                </details>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}

/** One form per value; each button posts its own decision. */
function DecideForm({ id, itemKey, anchor, buttons }: { id: string; itemKey: string; anchor: string; buttons: [decision: "APPROVE" | "REJECT" | "CLEAR", label: string][] }) {
  return (
    <form action={decideAction} className="flex items-start gap-1">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="key" value={itemKey} />
      <input type="hidden" name="anchor" value={anchor} />
      {buttons.map(([decision, label]) => (
        <Button key={decision} type="submit" name="decision" value={decision} size="xs" variant={decision === "APPROVE" ? "default" : "outline"}>
          {label}
        </Button>
      ))}
    </form>
  );
}
