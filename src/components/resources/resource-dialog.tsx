"use client";

import { useEffect, useState, useTransition } from "react";
import { Check, Loader2 } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { loadSourceDetailAction, renameSourceAction } from "@/app/(app)/resources/actions";
import type { ResourceCard, SourceDetail } from "@/lib/review-resources";
import type { FocusGroup, FocusItem } from "@/lib/review-fields";
import { FileBadge } from "./file-badge";
import { DropZone, ImportStatus, type useImport } from "./import";

type Importer = ReturnType<typeof useImport>;

// A Resource's details: the values it gives for the month (by whether the
// review uses them, with the switches), its contents (Markdown, as plain text)
// and its file (rename, read the values with Claude, a new version, versions in
// every month). Nothing from a source is rendered as HTML.

const monthName = (p: string) => new Date(`${p}-01T00:00:00Z`).toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

const GROUPS: { key: FocusGroup; title: string; empty: string }[] = [
  { key: "empty", title: "Review has no value", empty: "" },
  { key: "other", title: "Uses another value", empty: "The review uses this source wherever it states a value." },
  { key: "using", title: "Uses this source", empty: "No field uses this source yet." },
  { key: "same", title: "Same value as the review", empty: "" },
];

export function scrollToScope(scope: string | null) {
  if (!scope) return;
  document.querySelector<HTMLElement>(`[data-review-scope="${CSS.escape(scope)}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
}

/** The fields a source states, by whether the review uses it, with the switch buttons. */
export function FieldGroups({ card, published, pending, notice, onSwitch }: { card: ResourceCard; published: boolean; pending: boolean; notice: string | null; onSwitch: (fields: string[], what: string) => void }) {
  const [confirmAll, setConfirmAll] = useState(false);
  // The bulk switch covers the values that differ and the ones the review lacks; agreeing ones are credited one by one.
  const switchable = [...card.focus.empty, ...card.focus.other];
  const plural = (n: number) => `${n} missing or different value${n === 1 ? "" : "s"}`;
  return (
    <div className="flex flex-col gap-4">
      {card.latest && card.fieldsVersion && card.fieldsVersion.id !== card.latest.id && (
        <p className="text-micro text-ink-muted">
          v{card.latest.version} states no values; the fields below come from v{card.fieldsVersion.version}.
        </p>
      )}
      {!card.fieldsVersion && (
        <p className="text-xs text-ink-muted">
          {card.kind === "app" ? "No automatic figures overlap with the month's files." : "This resource states no values for the month yet, so the review can't use it. Read them with Claude on its File tab, or upload the month's file."}
        </p>
      )}
      {published && card.fieldsVersion && <p className="rounded-md bg-warn-soft px-3 py-2 text-xs text-ink">The month is published. Unpublish it to switch values.</p>}
      {notice && (
        <p role="status" className="rounded-md bg-surface-2 px-3 py-2 text-xs text-ink">
          {notice}
        </p>
      )}
      {card.fieldsVersion && !published && switchable.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {confirmAll ? (
            <>
              <span className="text-xs text-ink">Use this source for the {plural(switchable.length)}?</span>
              <Button
                type="button"
                size="sm"
                disabled={pending}
                onClick={() => {
                  setConfirmAll(false);
                  onSwitch(
                    switchable.map((i) => i.field),
                    plural(switchable.length),
                  );
                }}
              >
                Switch
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmAll(false)}>
                Cancel
              </Button>
            </>
          ) : (
            <Button type="button" size="sm" variant="secondary" disabled={pending} onClick={() => setConfirmAll(true)}>
              Use this source for all {plural(switchable.length)}
            </Button>
          )}
        </div>
      )}
      {card.fieldsVersion &&
        GROUPS.map((g) => {
          const items = card.focus[g.key];
          if (items.length === 0 && !g.empty) return null;
          return (
            <section key={g.key} aria-label={g.title}>
              <h3 className="mb-1.5 text-micro font-semibold uppercase tracking-eyebrow text-ink-faint">
                {g.title} · {items.length}
              </h3>
              {items.length === 0 ? (
                <p className="text-xs text-ink-muted">{g.empty}</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {items.map((i) => (
                    <FieldItem key={i.field} item={i} group={g.key} disabled={published || pending} onSwitch={() => onSwitch([i.field], i.label === "So-whats" ? `${i.group} so-whats` : i.label)} />
                  ))}
                </ul>
              )}
            </section>
          );
        })}
    </div>
  );
}

function FieldItem({ item, group, disabled, onSwitch }: { item: FocusItem; group: FocusGroup; disabled: boolean; onSwitch: () => void }) {
  return (
    <li className={cn("rounded-md border px-3 py-2", group === "other" || group === "empty" ? "border-gold/50" : "border-border")}>
      <button type="button" onClick={() => scrollToScope(item.scope)} className="block w-full text-left" title={item.scope ? "Show on the review" : undefined}>
        <span className="block text-micro text-ink-faint">{item.group}</span>
        <span className="flex items-center gap-2 text-xs font-medium text-ink">
          {item.label}
          {item.proposed && <span className="rounded-full bg-gold/15 px-1.5 py-0.5 text-micro font-semibold text-gold-deep">Priority&apos;s pick</span>}
        </span>
      </button>
      <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-xs">
        <dt className="text-ink-faint">This source</dt>
        <dd className="whitespace-pre-line break-words text-ink">{item.value || "—"}</dd>
        {group !== "using" && (
          <>
            <dt className="text-ink-faint">Review uses</dt>
            <dd className="whitespace-pre-line break-words text-ink-muted">
              {item.current || "—"}
              {item.usedFrom ? (
                <span className="text-ink-faint">
                  {" "}
                  · from {item.usedFrom.title}
                  {item.usedFrom.version ? ` v${item.usedFrom.version}` : ""}
                </span>
              ) : item.current ? (
                <span className="text-ink-faint"> · stored, no source chosen yet</span>
              ) : null}
            </dd>
          </>
        )}
      </dl>
      {item.reopened && <p className="mt-1 text-micro text-warn">A newer source states another value.</p>}
      {group !== "using" && (
        <Button type="button" size="sm" variant={group === "same" ? "secondary" : "default"} className="mt-2" disabled={disabled} onClick={onSwitch}>
          <Check size={12} aria-hidden /> {group === "same" ? "Credit this source" : group === "empty" ? "Fill from this source" : "Use this source"}
        </Button>
      )}
    </li>
  );
}

export function ResourceDialog({
  card,
  period,
  published,
  pending,
  notice,
  imp,
  onSwitch,
  onRenamed,
  onClose,
}: {
  card: ResourceCard;
  /** The month the values are shown for. */
  period?: string;
  published: boolean;
  pending: boolean;
  notice: string | null;
  imp: Importer;
  onSwitch: (fields: string[], what: string) => void;
  onRenamed: () => Promise<void>;
  onClose: () => void;
}) {
  const isApp = card.kind === "app";
  const [detail, setDetail] = useState<SourceDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const versionKey = card.latest?.id ?? "";
  useEffect(() => {
    if (isApp) return;
    let live = true;
    loadSourceDetailAction(card.sourceId).then((r) => {
      if (!live) return;
      if (r.ok) setDetail(r.detail);
      else setDetailError(r.error);
    });
    return () => {
      live = false;
    };
  }, [card.sourceId, isApp, versionKey]);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[min(860px,92vh)] flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl">
        <div className="flex items-start gap-3 border-b border-border px-5 py-4">
          <FileBadge kind={card.kind} size="lg" />
          <div className="min-w-0">
            <DialogTitle className="text-base">{card.title}</DialogTitle>
            <DialogDescription className="text-xs">
              {isApp
                ? "Figures the app's automatic imports loaded for the month. Wherever a file states the same figure, SI App is one of the choices."
                : `${card.latest ? `v${card.latest.version} · ${monthName(card.latest.periodId)} · ${card.latest.fileName}` : ""}${card.latest?.submittedBy ? ` · ${card.latest.submittedBy}` : ""} · priority ${card.priority}`}
            </DialogDescription>
          </div>
        </div>
        <Tabs defaultValue="values" className="flex min-h-0 flex-1 flex-col gap-0">
          <TabsList className="mx-5 mt-3 self-start">
            <TabsTrigger value="values">Values used{period ? ` · ${monthName(period)}` : ""}</TabsTrigger>
            <TabsTrigger value="contents">{isApp ? "Imports" : "Contents"}</TabsTrigger>
            {!isApp && <TabsTrigger value="file">File</TabsTrigger>}
          </TabsList>
          <TabsContent value="values" className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            <FieldGroups card={card} published={published} pending={pending} notice={notice} onSwitch={onSwitch} />
          </TabsContent>
          <TabsContent value="contents" className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            {isApp ? (
              <ul className="flex flex-col gap-1.5 text-xs">
                {card.documents.length === 0 && <li className="text-ink-muted">No automatic figures for this month.</li>}
                {card.documents.map((d) => (
                  <li key={d.name} className="flex justify-between gap-3 rounded-md border border-border px-3 py-2">
                    <span className="text-ink">{d.name}</span>
                    <span className="shrink-0 text-ink-muted">
                      {d.figures} figure{d.figures === 1 ? "" : "s"}
                    </span>
                  </li>
                ))}
              </ul>
            ) : detailError ? (
              <p className="text-xs text-risk">{detailError}</p>
            ) : !detail ? (
              <p className="inline-flex items-center gap-2 text-xs text-ink-muted">
                <Loader2 size={13} className="animate-spin" aria-hidden /> Loading…
              </p>
            ) : detail.markdown ? (
              <>
                <p className="mb-2 text-micro text-ink-faint">The file as Markdown (plain text), which is what Claude reads.{detail.markdownCut ? " Cut for display; download it for the whole text." : ""}</p>
                <pre className="whitespace-pre-wrap break-words rounded-md bg-bg p-3 font-mono text-xs leading-relaxed text-ink">{detail.markdown}</pre>
              </>
            ) : (
              <p className="text-xs text-ink-muted">The app could not make Markdown from this file.</p>
            )}
          </TabsContent>
          {!isApp && (
            <TabsContent value="file" className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
              <FileTab card={card} period={period} detail={detail} imp={imp} onRenamed={onRenamed} />
            </TabsContent>
          )}
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

function FileTab({ card, period, detail, imp, onRenamed }: { card: ResourceCard; period?: string; detail: SourceDetail | null; imp: Importer; onRenamed: () => Promise<void> }) {
  const [title, setTitle] = useState(card.title);
  const [msg, setMsg] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();
  const latest = card.latest!;
  return (
    <div className="flex flex-col gap-5">
      <form
        className="flex flex-col gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          setMsg(null);
          startSaving(async () => {
            const r = await renameSourceAction(card.sourceId, title);
            setMsg(r.ok ? "Renamed." : r.error);
            if (r.ok) await onRenamed();
          });
        }}
      >
        <label htmlFor="source-title" className="text-xs font-semibold text-ink">
          Title
        </label>
        <div className="flex gap-2">
          <Input id="source-title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} className="text-sm" />
          <Button type="submit" size="sm" variant="secondary" disabled={saving || title.trim() === card.title}>
            Save
          </Button>
        </div>
        {msg && <p className="text-micro text-ink-muted">{msg}</p>}
      </form>

      <section className="flex flex-col gap-2">
        <h3 className="text-xs font-semibold text-ink">Values</h3>
        <p className="text-xs text-ink-muted">
          {latest.valuesFrom === "claude"
            ? "Claude read the values from this version's Markdown."
            : latest.valuesFrom === "sender"
              ? "The values came with the file (sent over MCP)."
              : latest.valuesError
                ? `Could not read the values: ${latest.valuesError}`
                : latest.hasMarkdown
                  ? "No values yet."
                  : "No Markdown, so there are no values to read."}
        </p>
        {latest.hasMarkdown && (
          <div>
            <Button type="button" size="sm" variant="secondary" disabled={imp.busy} onClick={() => void imp.readValues(latest.id, latest.fileName)}>
              {latest.valuesFrom ? "Read the values again with Claude" : "Read the values with Claude"}
            </Button>
          </div>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="text-xs font-semibold text-ink">Upload a new version{period ? ` for ${monthName(period)}` : ""}</h3>
        <DropZone onFile={(f) => void imp.run(f, card.sourceId)} disabled={imp.busy} label="Drop the new version here, or browse" />
      </section>
      <ImportStatus state={imp.state} />

      <section className="flex flex-col gap-2">
        <h3 className="text-xs font-semibold text-ink">Versions</h3>
        <ul className="flex flex-col gap-1.5 text-xs">
          {(detail?.versions ?? []).map((v) => (
            <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2">
              <span className="min-w-0">
                <span className="font-medium text-ink">v{v.version}</span> <span className="text-ink-muted">{monthName(v.periodId)} · {v.fileName}</span>
                <span className="block text-micro text-ink-faint">
                  {new Date(v.createdAt).toLocaleString()} · {v.submittedBy ?? "—"} · {v.via === "MCP" ? "over MCP" : "uploaded"} · values{" "}
                  {v.valuesFrom === "claude" ? "read by Claude" : v.valuesFrom === "sender" ? "sent with it" : v.valuesError ? "failed" : "none"}
                </span>
              </span>
              <span className="flex gap-3">
                {v.originalFileId && (
                  <a className="text-navy underline" href={`/api/review-sources/${v.originalFileId}`}>
                    File
                  </a>
                )}
                {v.hasMarkdown && (
                  <a className="text-navy underline" href={`/api/review-sources/versions/${v.id}/markdown`}>
                    Markdown
                  </a>
                )}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
