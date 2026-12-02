import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { DraftAssistant } from "@/components/review/draft-assistant";
import { PAGE_FRAME, PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { SubmitButton } from "@/components/ui/submit-button";
import { getAiFeatures } from "@/lib/ai-features";
import { assistantDraft } from "@/lib/assistant-draft";
import { loadDraftAccess } from "@/lib/plan-draft-access";
import { DraftRefused, MAX_CHANGES_PER_CALL, type Tx } from "@/lib/plan-draft-load";
import { countOpen, filterQuery, GROUPS, loadChangeList, loadConfirm, readFilters, SEARCH_ROWS, SOURCE_LABEL, STATES, type ChangeList, type Confirm, type Filters } from "@/lib/plan-draft-list";
import { draftPlan } from "@/lib/plan-versions";
import { prisma } from "@/lib/prisma";
import { requireApp } from "@/lib/session";
import { stepBackAction, undoAction } from "../actions";
import { DraftTabs } from "../draft-tabs";
import { ChangeRow, day, Hidden, some } from "./change-row";
import { DraftFreshness } from "./draft-freshness";

export const dynamic = "force-dynamic";
export const metadata = { title: "Plan draft changes — Awayday" };

// Everyone with app access reads the list (design §9); who may undo, step back
// or redo is checked per change, and again under the draft's lock by the
// actions. Hidden (404) while the `plan.draft` setting is off.
export default async function PlanDraftChangesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { user } = await requireApp("initiatives");
  const plan = await draftPlan();
  if (!plan) notFound();
  const params = await searchParams;
  const f = readFilters(params);
  const draft = await prisma.planDraft.findUnique({ where: { planVersionId: plan.id }, select: { id: true, baseRelease: { select: { number: true, publishedAt: true, publishedBy: true } } } });
  const db = prisma as unknown as Tx;
  const actor = { id: user.id, name: user.name, role: user.role };
  const access = await loadDraftAccess(db, actor, plan.id);
  // The panel, for whoever may use it here; its route and actions check again.
  const assistant = (await assistantDraft(actor, "draft")) !== null;

  let list: ChangeList | null = null;
  let confirm: Confirm | null = null;
  let refused: string | null = null;
  if (draft) {
    try {
      // As the server will answer: no Redo on an AI-inferred change while AI features are off.
      list = await loadChangeList(db, draft.id, plan.code, access, f, { aiOn: (await getAiFeatures()).available });
      const back = Number(params.back ?? Number.NaN);
      if (list && typeof params.undo === "string") confirm = await loadConfirm(db, list.loaded, access, { undo: params.undo });
      else if (list && Number.isInteger(back) && back >= 0) confirm = await loadConfirm(db, list.loaded, access, { back });
    } catch (e) {
      if (!(e instanceof DraftRefused)) throw e;
      refused = e.message;
    }
  }
  // Past the last page (the list got shorter after an undo): the last page, not an empty one.
  if (list && f.page > list.pages) redirect(`/plan/draft/changes${filterQuery({ ...f, page: list.pages })}`);
  const error = typeof params.error === "string" ? params.error : null;
  const open = list ? countOpen(list.loaded) : 0;
  const base = draft?.baseRelease;
  const hidden = { draftId: draft?.id ?? "", list: filterQuery(f).slice(1) };

  return (
    <div className={`${PAGE_FRAME} flex flex-col gap-6`}>
      <PageHeader
        eyebrow="Plan draft"
        title={`${plan.code} draft`}
        description={
          draft
            ? refused
              ? "The draft can't be read; see the message below."
              : `${some(open)} waiting to be published since version ${base ? `${base.number} (published ${day(base.publishedAt)}${base.publishedBy ? ` by ${base.publishedBy}` : ""})` : "—"}; undone ones aren't counted. Nothing in the draft is live until an admin publishes it.`
            : "The plan has no draft yet."
        }
        actions={
          (assistant || (user.role === "admin" && open > 0)) && (
            <>
              {assistant && <DraftAssistant planCode={plan.code} />}
              {user.role === "admin" && open > 0 && (
                <Button asChild size="sm">
                  <Link href="/plan/draft/publish">Review and publish</Link>
                </Button>
              )}
            </>
          )
        }
      />
      <DraftTabs />
      {(error ?? refused) && (
        <p role="alert" className="rounded-lg border border-risk/40 bg-risk-soft px-3.5 py-2.5 text-sm text-ink">
          {refused ?? error}
        </p>
      )}

      {list && (
        <>
          <DraftFreshness key={list.loaded.draft.revision} revision={list.loaded.draft.revision} seq={list.nextSeq} />
          {confirm && <ConfirmPanel confirm={confirm} hidden={hidden} cancel={`/plan/draft/changes${filterQuery(f)}`} />}
          <FilterBar f={f} list={list} />
          <section aria-label="Changes" className="flex flex-col gap-2">
            <p className="text-xs text-ink-muted">
              {some(list.total)}, newest first.
              {list.cut && ` The text search read the newest ${SEARCH_ROWS} only.`}
            </p>
            {list.rows.length === 0 ? (
              <p className="rounded-xl border border-border bg-surface p-4 text-sm text-ink-muted">No changes match.</p>
            ) : (
              <ol className="flex flex-col gap-2">
                {list.rows.map((r) => (
                  <ChangeRow key={r.row.id} {...r} hidden={hidden} f={f} />
                ))}
              </ol>
            )}
            {list.pages > 1 && (
              <nav aria-label="Pages" className="flex items-center gap-4 text-xs text-ink-muted">
                {f.page > 1 && <Link className="font-medium text-navy hover:underline" href={`/plan/draft/changes${filterQuery({ ...f, page: f.page - 1 })}`}>Newer</Link>}
                <span>Page {f.page} of {list.pages}</span>
                {f.page < list.pages && <Link className="font-medium text-navy hover:underline" href={`/plan/draft/changes${filterQuery({ ...f, page: f.page + 1 })}`}>Older</Link>}
              </nav>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function FilterBar({ f, list }: { f: Filters; list: ChangeList }) {
  const { areas, sis } = list.loaded.state;
  const pick = (name: string, label: string, value: string | undefined, options: [string, string][], all: string | null = "All") => (
    <label className="flex min-w-0 flex-col gap-1 text-note text-ink-muted">
      {label}
      <NativeSelect name={name} defaultValue={value ?? ""} size="sm" className="w-full min-w-0">
        {all !== null && <option value="">{all}</option>}
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </NativeSelect>
    </label>
  );
  return (
    <form method="get" action="/plan/draft/changes" aria-label="Filter changes" className="grid grid-cols-1 items-end gap-3 rounded-xl border border-border bg-surface p-4 sm:grid-cols-2 lg:grid-cols-4">
      {pick("pillar", "Pillar", f.pillar, Object.entries(areas).map(([code, a]) => [code, String(a.name ?? code)]))}
      {pick("si", "SI", f.si, Object.entries(sis).sort(([a], [b]) => a.localeCompare(b)).map(([code, si]) => [code, `${code} ${si.fields.name ?? ""}`]))}
      {pick("group", "Fields", f.group, Object.entries(GROUPS))}
      {pick("source", "Source", f.source, Object.entries(SOURCE_LABEL))}
      {pick("by", "Person", f.by, list.people.map((p) => [p, p]))}
      {pick("state", "State", f.state, Object.entries(STATES), null)}
      <label className="flex min-w-0 flex-col gap-1 text-note text-ink-muted">
        Text
        <Input name="q" type="search" size="sm" defaultValue={f.q ?? ""} maxLength={200} />
      </label>
      <div className="flex items-center gap-3">
        <Button type="submit" size="sm" variant="secondary">Filter</Button>
        <Link href="/plan/draft/changes" className="text-xs font-medium text-navy hover:underline">Clear</Link>
      </div>
    </form>
  );
}

function ConfirmPanel({ confirm, hidden, cancel }: { confirm: Confirm; hidden: Record<string, string>; cancel: string }) {
  const back = confirm.kind === "back";
  return (
    <section aria-label={back ? "Confirm stepping back" : "Confirm the undo"} className="flex flex-col gap-3 rounded-xl border border-warn/40 bg-warn-soft p-4">
      <h2 className="text-sm font-semibold text-ink">{back ? `Step back to change ${confirm.seq}: undo ${some(confirm.ids.length)}` : `Undo ${some(confirm.ids.length)}`}</h2>
      <p className="text-xs text-ink-muted">{back ? "Every unpublished change made after that point is undone." : "Later changes depend on this one, so they are undone with it."} Each can be redone while its field hasn&apos;t changed again.</p>
      <ul className="max-h-60 overflow-y-auto text-xs text-ink">
        {confirm.lines.map((l) => (
          <li key={l.id} className="py-0.5">
            <span className="tabular">{l.seq}</span> · {l.label}
            {l.by ? ` · ${l.by}` : ""}
          </li>
        ))}
      </ul>
      <form action={back ? stepBackAction : undoAction} className="flex items-center gap-3">
        <Hidden values={{ ...hidden, ...(back ? { seq: String(confirm.seq) } : {}) }} />
        {confirm.ids.map((id) => <input key={id} type="hidden" name="id" value={id} />)}
        {!confirm.allowed ? (
          <p className="text-xs text-ink">Some of these aren&apos;t yours to undo.</p>
        ) : confirm.tooMany ? (
          <p className="text-xs text-ink">At most {MAX_CHANGES_PER_CALL} changes can be undone at once. Step back to an earlier point instead.</p>
        ) : (
          <SubmitButton size="sm">Undo {some(confirm.ids.length)}</SubmitButton>
        )}
        <Link href={cancel} className="text-xs font-medium text-navy hover:underline">Cancel</Link>
      </form>
    </section>
  );
}
