import Link from "next/link";
import { PAGE_FRAME, PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { SubmitButton } from "@/components/ui/submit-button";
import { NEW_SI, deckLabels, type DeckContent, type DeckMapping } from "@/lib/deck-charters";
import { askableGaps, draftValueOf, fillsOf, isProposal, isWaiting, itemToken, namesRetirement, proposalState, type ItemEvidence, type ProposalState } from "@/lib/deck-draft";
import type { DeckDraftView } from "@/lib/deck-draft-db";
import type { DeckExtraction, DeckExtractionItem } from "@/generated/prisma/client";
import { acceptAction, compareAction, decideAction, discardAction, fillGapsAction, setMappingAction, undoAction } from "../actions";
import { MappingSection } from "./mapping-section";

// The deck review while the plan draft is on (design §8, §11; PR P5): what the
// deck would change in the draft, by slide and SI, and the SIs not in the deck.
// With AI features on (A-2), an admin can ask Claude for the fields the slides
// leave blank; each value it can quote is listed with that quote and accepted
// on its own. With AI off, only those already in the draft stay listed.

const SECTION = "scroll-mt-24 rounded-xl border border-border bg-surface p-5";
const STATUS_LABEL: Record<string, string> = { MATCH: "Matches", DIFF: "Differs", NEW: "New", RETIRE: "Retire", MISSING: "Not in deck", UNREADABLE: "Couldn't read" };
const STATUS_CLASS: Record<string, string> = {
  MATCH: "bg-surface-2 text-ink-muted",
  DIFF: "bg-gold/15 text-navy-deep",
  NEW: "bg-navy/10 text-navy-deep",
  RETIRE: "bg-risk-soft text-risk",
  UNREADABLE: "bg-risk-soft text-risk",
};
const SHOW = ["open", "all", "MATCH", "DIFF", "NEW", "RETIRE", "UNREADABLE"] as const;
type Show = (typeof SHOW)[number];

export function DraftDeckReview({
  deck,
  content,
  mapping,
  view,
  show: rawShow,
  ai,
}: {
  deck: DeckExtraction & { items: DeckExtractionItem[] };
  content: DeckContent;
  mapping: DeckMapping;
  view: DeckDraftView;
  show: string | undefined;
  /** AI features are on and configured (admin switch). */
  ai: boolean;
}) {
  const show: Show = (SHOW as readonly string[]).includes(rawShow ?? "") ? (rawShow as Show) : "open";
  const stateOf = (i: DeckExtractionItem) => proposalState(i.decision, i.changeId ? view.changes[i.changeId] : undefined);
  const isOpen = (i: DeckExtractionItem) => isProposal(i.status) && isWaiting(stateOf(i));

  const items = deck.items.filter((i) => i.origin !== "AI" || ai || stateOf(i) === "active" || stateOf(i) === "published");
  const gaps = ai ? askableGaps(content, fillsOf(deck.items)) : [];
  const gapSlides = new Set(gaps.map((g) => g.slide)).size;
  const proposals = items.filter((i) => isProposal(i.status));
  const count = (state: ProposalState) => proposals.filter((i) => stateOf(i) === state).length;
  const waiting = proposals.filter(isOpen).length;
  const inDraft = count("active");
  const missing = proposals.filter((i) => i.status === "MISSING");
  // Rows worked out against live, before the draft was switched on: compare first.
  const stale = proposals.some((i) => isOpen(i) && draftValueOf(i.evidence) === null);
  const deckDate = deckLabels(deck.fileName).deckDate;
  const notedSlides = content.charters.filter((c) => c.notes && namesRetirement(c));

  const visible = items.filter((i) => i.status !== "MISSING" && (show === "all" || (show === "open" ? i.status !== "MATCH" : i.status === show)));
  // By slide, then by SI (or pillar) within it.
  const slides = new Map<number, Map<string, DeckExtractionItem[]>>();
  for (const item of [...visible].sort((a, b) => (a.slide ?? 9999) - (b.slide ?? 9999))) {
    const groups = slides.get(item.slide ?? 9999) ?? new Map<string, DeckExtractionItem[]>();
    groups.set(item.subject, [...(groups.get(item.subject) ?? []), item]);
    slides.set(item.slide ?? 9999, groups);
  }
  const nameOf = (slide: number) => content.charters.find((c) => c.slide === slide)?.name ?? content.pillars.filter((p) => p.slide === slide).map((p) => p.name).join(", ");

  return (
    <div className={PAGE_FRAME}>
      <PageHeader
        back={{ href: "/admin/decks", label: "Charter decks" }}
        title={deck.fileName}
        description={`Read ${deck.createdAt.toISOString().slice(0, 10)} by ${deck.createdBy ?? "?"}: ${content.slideCount} slides, ${content.charters.length} charters, compared with the ${deck.planCode} draft. Accepting a proposal adds a change to the draft; it goes live when an admin publishes the draft. SI status isn't part of the draft (the monthly update sets it).`}
      />
      <div className="mt-5 flex flex-col gap-6">
        <section className={SECTION} aria-labelledby="summary-title">
          <h2 id="summary-title" className="text-sm font-semibold text-ink">
            Deck proposals
          </h2>
          <p className="mt-1 text-sm text-ink-muted">
            <strong className="text-ink">{waiting} to decide</strong> · {inDraft} in the draft · {count("published")} published · {count("rejected")} rejected or kept · {items.filter((i) => i.status === "MATCH").length} match · {items.filter((i) => i.status === "UNREADABLE").length} couldn&apos;t read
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
          </p>
          {stale && <p className="mt-3 rounded-lg border border-warn/50 bg-warn-soft/40 px-3.5 py-2.5 text-sm text-ink">These values were compared with the live plan. Compare with the draft before deciding.</p>}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <form action={compareAction}>
              <input type="hidden" name="id" value={deck.id} />
              <SubmitButton size="sm" variant={stale ? "default" : "secondary"}>
                Compare with the draft again
              </SubmitButton>
            </form>
            {gaps.length > 0 && deck.storageKey && (
              <form action={fillGapsAction}>
                <input type="hidden" name="id" value={deck.id} />
                <SubmitButton size="sm" variant="secondary">
                  Fill gaps with AI
                </SubmitButton>
              </form>
            )}
            <Button asChild size="sm" variant="outline">
              <Link href="/plan/draft/publish">Review and publish the draft</Link>
            </Button>
            {deck.status === "DRAFT" && (
              <form action={discardAction} className="ml-auto">
                <input type="hidden" name="id" value={deck.id} />
                <SubmitButton size="sm" variant="destructive">
                  Discard review
                </SubmitButton>
              </form>
            )}
          </div>
          {ai && gaps.length > 0 && (
            <p className="mt-2 text-xs text-ink-faint">
              {deck.storageKey
                ? `${gaps.length} charter field${gaps.length === 1 ? " is" : "s are"} blank on ${gapSlides} slide${gapSlides === 1 ? "" : "s"}. Fill gaps with AI sends those slides' text to Claude, which proposes a value only where it can quote the slide word for word. Nothing is added to the draft until you accept it.`
                : "Fill gaps with AI needs the deck's file; this deck was uploaded as a SharePoint link."}
            </p>
          )}
          {deck.aiRunAt && ai && (
            <p className="mt-1 text-xs text-ink-faint">
              Last AI fill: {deck.aiRunAt.toISOString().slice(0, 16).replace("T", " ")} UTC by {deck.aiRunBy ?? "?"}
            </p>
          )}
        </section>

        <section id="not-in-deck" className={SECTION} aria-labelledby="missing-title">
          <h2 id="missing-title" className="text-sm font-semibold text-ink">
            Not in deck · {missing.length}
          </h2>
          <p className="mt-1 mb-3 text-note text-ink-muted">Active SIs in the draft that no slide maps to. Nothing changes until you choose: keep it, retire it with a reason, or map it to a slide.</p>
          {missing.length === 0 ? (
            <p className="text-sm text-ink-muted">Every active SI is on a slide, or named as retired by a note.</p>
          ) : (
            <ul className="divide-y divide-border border-t border-border">
              {missing.map((i) => (
                <li key={i.id} className="flex flex-col gap-2 py-3 text-xs">
                  <div className="flex flex-wrap items-baseline gap-2">
                    <span className="text-sm font-medium text-ink">{i.subject}</span>
                    <span className="text-ink-faint">{i.target}</span>
                    <span className="ml-auto flex items-center gap-1">
                      <Outcome item={i} state={stateOf(i)} kept deckId={deck.id} anchor="#not-in-deck" />
                    </span>
                  </div>
                  <p className="whitespace-pre-wrap text-ink-muted">{i.incoming}</p>
                  {isOpen(i) && (
                    <div className="flex flex-wrap items-start gap-2">
                      <Decide deckId={deck.id} item={i} anchor="#not-in-deck" decision="REJECT" label="Keep" />
                      <details className="rounded-md border border-border px-2 py-1">
                        <summary className="cursor-pointer text-note text-ink-muted">Retire…</summary>
                        <RetireForm deckId={deck.id} item={i} anchor="#not-in-deck" reason="" effectiveDate={deckDate} notedSlides={notedSlides.map((c) => ({ slide: c.slide, name: c.name }))} />
                      </details>
                      <details className="rounded-md border border-border px-2 py-1">
                        <summary className="cursor-pointer text-note text-ink-muted">Map to slide…</summary>
                        <form action={setMappingAction} className="mt-2 flex flex-wrap items-center gap-2">
                          <input type="hidden" name="id" value={deck.id} />
                          <input type="hidden" name="code" value={i.key.slice("missing:".length)} />
                          <Seen item={i} />
                          <NativeSelect name="slide" size="xs" required defaultValue="" aria-label={`Slide for ${i.subject}`} className="max-w-96">
                            <option value="" disabled>
                              Choose a slide
                            </option>
                            {content.charters.map((c) => (
                              <option key={c.slide} value={`${c.slide}|${mapping[c.slide] ?? NEW_SI}`}>
                                {c.slide} · {c.name} ({(mapping[c.slide] ?? NEW_SI) === NEW_SI ? "new" : mapping[c.slide]})
                              </option>
                            ))}
                          </NativeSelect>
                          <SubmitButton size="xs" variant="outline">
                            Map
                          </SubmitButton>
                        </form>
                      </details>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <MappingSection
          id={deck.id}
          charters={content.charters}
          mapping={mapping}
          areas={view.areas}
          sis={view.sis.map((si) => ({ code: si.code, name: si.name, retired: si.retiredAt !== null, areaCode: si.areaCode }))}
          editable
        />

        <section id="values" className={SECTION} aria-labelledby="values-title">
          <h2 id="values-title" className="text-sm font-semibold text-ink">
            Proposals by slide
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
          {slides.size === 0 && <p className="text-sm text-ink-muted">Nothing to show here.</p>}
          <div className="flex flex-col gap-5">
            {[...slides].map(([slide, groups]) => (
              <div key={slide}>
                <h3 className="mb-2 text-xs font-semibold text-ink-muted">{slide === 9999 ? "No slide" : `Slide ${slide}${nameOf(slide) ? ` · ${nameOf(slide)}` : ""}`}</h3>
                <div className="flex flex-col gap-3">
                  {[...groups].map(([subject, items], gi) => {
                    // A retirement is confirmed one by one, with its reason; so is an AI-inferred value, against its quote.
                    const together = items.filter((i) => isOpen(i) && i.status !== "RETIRE" && i.origin !== "AI");
                    const open = items.filter(isOpen).length;
                    const anchor = `#s${slide}g${gi}`;
                    return (
                      <details key={subject} id={anchor.slice(1)} open={open > 0} className="scroll-mt-24 rounded-lg border border-border">
                        <summary className="cursor-pointer px-3 py-2 text-sm font-medium text-ink">
                          {subject}{" "}
                          <span className="text-xs font-normal text-ink-faint">
                            · {items.length} value{items.length === 1 ? "" : "s"}
                            {open ? ` · ${open} to decide` : ""}
                          </span>
                        </summary>
                        {together.length > 1 && (
                          <form action={acceptAction} className="px-3 pb-2">
                            <input type="hidden" name="id" value={deck.id} />
                            <input type="hidden" name="anchor" value={anchor} />
                            {together.map((i) => (
                              <Seen key={i.key} item={i} />
                            ))}
                            <SubmitButton size="xs" variant="outline">
                              Accept all {together.length} here
                            </SubmitButton>
                          </form>
                        )}
                        <ul className="divide-y divide-border border-t border-border">
                          {items.map((i) => (
                            <li key={i.id} className="grid gap-2 px-3 py-2 text-xs md:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_minmax(0,1fr)_auto]">
                              <div>
                                <span className={`mr-1 rounded-full px-2 py-0.5 text-micro ${STATUS_CLASS[i.status] ?? ""}`}>{STATUS_LABEL[i.status] ?? i.status}</span>
                                {i.origin === "AI" && <span className="inline-block rounded-full border border-navy/40 px-2 py-0.5 text-micro text-navy-deep">AI-inferred · slide {i.slide}</span>}
                                <span className="block pt-1 text-ink-muted">{i.target}</span>
                              </div>
                              <div>
                                <span className="block text-micro uppercase tracking-eyebrow text-ink-faint">In the draft</span>
                                <p className="whitespace-pre-wrap text-ink-muted">{i.current ?? "—"}</p>
                              </div>
                              <div>
                                <span className="block text-micro uppercase tracking-eyebrow text-ink-faint">{i.origin === "AI" ? "AI proposes" : "Deck says"}</span>
                                <p className="whitespace-pre-wrap text-ink">{i.incoming ?? "—"}</p>
                                {i.origin === "AI" && <AiQuote deckId={deck.id} kept={deck.storageKey !== null} evidence={i.evidence as ItemEvidence | null} />}
                                {i.status === "RETIRE" && isOpen(i) && (
                                  <RetireForm deckId={deck.id} item={i} anchor={anchor} reason={(i.evidence as ItemEvidence | null)?.reason ?? ""} effectiveDate={deckDate} notedSlides={[]} />
                                )}
                              </div>
                              <div className="flex items-start gap-1">
                                {isProposal(i.status) && <Outcome item={i} state={stateOf(i)} deckId={deck.id} anchor={anchor} />}
                                {isOpen(i) && i.status !== "RETIRE" && (
                                  <form action={acceptAction}>
                                    <input type="hidden" name="id" value={deck.id} />
                                    <Seen item={i} />
                                    <input type="hidden" name="anchor" value={anchor} />
                                    <SubmitButton size="xs">Accept</SubmitButton>
                                  </form>
                                )}
                                {isOpen(i) && <Decide deckId={deck.id} item={i} anchor={anchor} decision="REJECT" label="Reject" />}
                              </div>
                            </li>
                          ))}
                        </ul>
                      </details>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}

/** The slide's own words an AI-inferred value rests on. */
function AiQuote({ deckId, kept, evidence }: { deckId: string; kept: boolean; evidence: ItemEvidence | null }) {
  if (!evidence?.quote) return null;
  return (
    <blockquote className="mt-1 border-l-2 border-border pl-2 text-ink-muted">
      <p className="whitespace-pre-wrap">“{evidence.quote}”</p>
      <footer className="text-micro text-ink-faint">
        Quoted from slide {evidence.slide}
        {kept && (
          <>
            {" · "}
            <a className="text-navy-deep underline" href={`/api/decks/${deckId}`}>
              download the deck to check it
            </a>
          </>
        )}
      </footer>
    </blockquote>
  );
}

/** An item's key, and what this page showed of it: the server refuses a decision on anything else. */
function Seen({ item }: { item: DeckExtractionItem }) {
  return (
    <>
      <input type="hidden" name="key" value={item.key} />
      <input type="hidden" name="token" value={itemToken(item)} />
    </>
  );
}

function Decide({ deckId, item, anchor, decision, label }: { deckId: string; item: DeckExtractionItem; anchor: string; decision: "REJECT" | "CLEAR"; label: string }) {
  return (
    <form action={decideAction}>
      <input type="hidden" name="id" value={deckId} />
      <Seen item={item} />
      <input type="hidden" name="anchor" value={anchor} />
      <input type="hidden" name="decision" value={decision} />
      <SubmitButton size="xs" variant="outline">
        {label}
      </SubmitButton>
    </form>
  );
}

/** What became of a proposal, with the way back. */
function Outcome({ item, state, kept = false, deckId, anchor }: { item: DeckExtractionItem; state: ProposalState; kept?: boolean; deckId: string; anchor: string }) {
  const chip = "rounded-full px-2 py-0.5 text-micro";
  if (state === "open") return item.decision === "APPROVE" ? <span className={`${chip} bg-gold/15 text-navy-deep`}>Approved before the draft</span> : null;
  if (state === "undone") return <span className={`${chip} bg-gold/15 text-navy-deep`}>Undone in the draft</span>;
  if (state === "published") return <span className={`${chip} bg-navy/10 text-navy-deep`}>Published</span>;
  if (state === "rejected")
    return (
      <>
        <span className={`${chip} bg-surface-2 text-ink-muted`}>{kept ? "Kept" : "Rejected"}</span>
        <Decide deckId={deckId} item={item} anchor={anchor} decision="CLEAR" label="Undo" />
      </>
    );
  return (
    <>
      <span className={`${chip} bg-navy/10 text-navy-deep`}>In the draft</span>
      <form action={undoAction}>
        <input type="hidden" name="id" value={deckId} />
        <input type="hidden" name="key" value={item.key} />
        <input type="hidden" name="changeId" value={item.changeId ?? ""} />
        <input type="hidden" name="anchor" value={anchor} />
        <SubmitButton size="xs" variant="outline" title="Undoes its whole batch when it was accepted with others">
          Undo
        </SubmitButton>
      </form>
    </>
  );
}

/** Confirms one retirement: its reason, its day (the deck's unless changed), and the note it rests on. */
function RetireForm({
  deckId,
  item,
  anchor,
  reason,
  effectiveDate,
  notedSlides,
}: {
  deckId: string;
  item: DeckExtractionItem;
  anchor: string;
  reason: string;
  effectiveDate: string | null;
  notedSlides: { slide: number; name: string }[];
}) {
  const field = item.key.replace(/[^\w-]/g, "-");
  return (
    <form action={acceptAction} className="mt-2 flex flex-col gap-2">
      <input type="hidden" name="id" value={deckId} />
      <Seen item={item} />
      <input type="hidden" name="anchor" value={anchor} />
      <label className="flex flex-col gap-1 text-micro text-ink-faint" htmlFor={`reason-${field}`}>
        Reason (required)
        <Input id={`reason-${field}`} name="reason" size="xs" required maxLength={2000} defaultValue={reason} className="w-full min-w-64 text-ink" />
      </label>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-micro text-ink-faint" htmlFor={`date-${field}`}>
          Effective
          <Input id={`date-${field}`} name="effectiveDate" type="date" size="xs" required defaultValue={effectiveDate ?? ""} className="text-ink" />
        </label>
        {notedSlides.length > 0 && (
          <label className="flex flex-col gap-1 text-micro text-ink-faint" htmlFor={`note-${field}`}>
            Named by a deck note
            <NativeSelect id={`note-${field}`} name="noteSlide" size="xs" defaultValue="" className="max-w-72 text-ink">
              <option value="">No</option>
              {notedSlides.map((c) => (
                <option key={c.slide} value={c.slide}>
                  Slide {c.slide} · {c.name}
                </option>
              ))}
            </NativeSelect>
          </label>
        )}
        <SubmitButton size="xs">Retire in the draft</SubmitButton>
      </div>
    </form>
  );
}
