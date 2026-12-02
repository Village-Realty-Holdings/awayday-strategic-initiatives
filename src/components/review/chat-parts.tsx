"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Check, Loader2 } from "@/components/icons";
import { Button } from "@/components/ui/button";
import type { DecideStagedResult, StagedCard as Staged, StagedConflict, StagedView } from "@/lib/assistant-draft";
import type { AssistantEvent } from "@/lib/assistant-core";
import type { ChatAttachment, ChatMessageView, ChatOptions } from "@/lib/assistant-reads";

// What the assistant's two panels share: the month's in Edit Mode
// (review-chat.tsx) and the plan draft's (draft-assistant.tsx). Everything from
// Claude and from documents is shown as plain text, never as HTML.

// ---------------------------------------------------------------------------
// Staged changes to the plan draft
// ---------------------------------------------------------------------------

/** What the last Add to draft or Reject did; `conflicts` were left out because the draft moved on. */
export type StagedNotice = { text: string; added: boolean; conflicts: StagedConflict[] };
type DecideStaged = (ids: string[], decision: "add" | "reject") => void;

/** What a decision on staged changes did, in words. */
export const stagedNotice = (r: DecideStagedResult): StagedNotice =>
  r.ok ? { text: r.added ? `${r.added} added to the ${r.planCode} draft. Not live until an admin publishes.` : `${r.rejected} rejected.`, added: r.added > 0, conflicts: [] } : { text: r.error, added: false, conflicts: r.conflicts ?? [] };

export function StagedCard({ staged, notice, deciding, decide }: { staged: Staged | undefined; notice: StagedNotice | null; deciding: boolean; decide: DecideStaged }) {
  if (!staged) return null;
  const { rows, planCode } = staged;
  if (rows.length === 0 && !notice) return null;
  const ids = rows.map((r) => r.id);
  return (
    <section aria-label="Staged changes" className="flex flex-col gap-2 rounded-lg border border-border bg-bg p-3">
      {rows.length > 0 && (
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-semibold text-ink">
            {rows.length} staged change{rows.length === 1 ? "" : "s"} · not in the {planCode} draft yet
          </p>
          <div className="flex shrink-0 gap-1">
            <Button type="button" size="sm" className="h-7" disabled={deciding} onClick={() => decide(ids, "add")}>
              Add {rows.length === 1 ? "to draft" : `all ${rows.length} to draft`}
            </Button>
            <Button type="button" size="sm" variant="ghost" className="h-7" disabled={deciding} onClick={() => decide(ids, "reject")}>
              Reject all
            </Button>
          </div>
        </div>
      )}
      {rows.length > 0 && <p className="text-micro text-ink-muted">Once added, each reason is visible to everyone who can see the draft.</p>}
      {rows.map((r) => (
        <StagedRow key={r.id} r={r} deciding={deciding} decide={decide} />
      ))}
      <div role="status" className="flex flex-col gap-1 text-micro text-ink-muted empty:hidden">
        {notice && (
          <p>
            {notice.text}
            {notice.added && (
              <>
                {" "}
                <Link href="/plan/draft/changes" className="font-medium text-navy-deep underline-offset-2 hover:underline">
                  See the draft&apos;s changes
                </Link>
              </>
            )}
          </p>
        )}
        {notice?.conflicts.map((c) => (
          <p key={c.id} className="rounded-md bg-risk-soft px-2 py-1 text-ink [overflow-wrap:anywhere]">
            {c.label}: the draft now holds <span className="whitespace-pre-wrap font-medium">{c.current}</span>
            {c.by ? `, set by ${c.by}${c.at ? ` at ${new Date(c.at).toLocaleString()}` : ""}` : " (as last published, or after an undo)"}. This one was left out; ask the assistant again if you still want it.
          </p>
        ))}
      </div>
    </section>
  );
}

function StagedRow({ r, deciding, decide }: { r: StagedView; deciding: boolean; decide: DecideStaged }) {
  return (
    <div className="rounded-lg border border-gold bg-warn-soft px-3 py-2 text-xs text-ink [overflow-wrap:anywhere]">
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 font-semibold">{r.label}</p>
        <div className="flex shrink-0 gap-1">
          <Button type="button" size="sm" className="h-6 px-2 text-micro" disabled={deciding} aria-label={`Add to draft: ${r.label}`} onClick={() => decide([r.id], "add")}>
            <Check size={11} aria-hidden /> Add to draft
          </Button>
          <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-micro" disabled={deciding} aria-label={`Reject: ${r.label}`} onClick={() => decide([r.id], "reject")}>
            Reject
          </Button>
        </div>
      </div>
      <p className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap text-ink-muted line-through decoration-ink-faint">{r.before}</p>
      <p className="mt-1 max-h-60 overflow-y-auto whitespace-pre-wrap">{r.after}</p>
      <p className="mt-1 text-micro text-ink-muted">{r.reason}</p>
      {/* On its own line: a reason can't pass for the basis, nor add one. */}
      <p className="text-micro text-ink-muted">Basis: {r.basis}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The conversation
// ---------------------------------------------------------------------------

/** A tool label (shown with "…" while it runs) or a preamble step (plain text). */
export type Pending = { text: string; tools: { label: string; step?: true }[] } | null;

/** A load of the thread; one that fails on the way (no answer, a server error) comes back as a refusal, so the panel says so. */
export const loaded = <T extends { ok: boolean }>(load: Promise<T>): Promise<T | { ok: false; error: string }> => load.catch(() => ({ ok: false, error: "The conversation could not be loaded. Close the panel and open it again." }));

/** One assistant turn at a time against a streaming route: sending, the reply as it comes, and Stop. `onDone` reloads the thread; it is told whether the turn suggested anything. Closing the panel stops the turn. `send` says whether the message went through: false when it was refused, or the turn ended in an error before the message was saved in the thread (a stopped turn did go through). Only the draft's route says it was saved ("started"). */
export function useTurn(url: string, onDone: (suggested: boolean) => Promise<void>) {
  const [pending, setPending] = useState<Pending>(null);
  const [local, setLocal] = useState<ChatMessageView[]>([]);
  const [turnError, setTurnError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const send = useCallback(
    async (message: string, attachments: ChatAttachment[]): Promise<boolean> => {
      const body = message.trim();
      if (!body || pending) return false;
      const sent: ChatMessageView = { id: `local-${Date.now()}`, role: "user", text: body, attachments, createdAt: new Date().toISOString() };
      setLocal([sent]);
      setTurnError(null);
      setPending({ text: "", tools: [] });
      const ctrl = new AbortController();
      abort.current = ctrl;
      let suggested = false;
      let ok = true;
      let started = false;
      const failed = (error: string) => {
        ok = started;
        setTurnError(error);
      };
      try {
        const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: body, attachments: sent.attachments.map(({ kind, id }) => ({ kind, id })) }), signal: ctrl.signal });
        if (!res.ok || !res.body) {
          const j = (await res.json().catch(() => null)) as { error?: string } | null;
          failed(j?.error ?? "Claude could not answer.");
        } else {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let at: number;
            while ((at = buffer.indexOf("\n\n")) >= 0) {
              const line = buffer.slice(0, at);
              buffer = buffer.slice(at + 2);
              if (!line.startsWith("data: ")) continue;
              const e = JSON.parse(line.slice(6)) as AssistantEvent;
              if (e.type === "started") started = true;
              else if (e.type === "text") setPending((p) => (p ? { ...p, text: p.text + e.text } : p));
              else if (e.type === "tool") setPending((p) => (p ? { ...p, tools: [...p.tools, { label: e.label }] } : p));
              // A preamble before tool calls becomes a step line; only the final answer stays as text.
              else if (e.type === "step") setPending((p) => (p ? { ...p, tools: p.text.trim() ? [...p.tools, { label: plain(p.text).trim().replace(/\s+/g, " ").slice(0, 140), step: true }] : p.tools, text: "" } : p));
              else if (e.type === "suggestions") suggested = true;
              else if (e.type === "error") failed(e.error);
            }
          }
        }
      } catch {
        if (!ctrl.signal.aborted) failed("The connection dropped.");
      } finally {
        abort.current = null;
        await onDone(suggested);
        setLocal([]);
        setPending(null);
      }
      return ok;
    },
    [onDone, pending, url],
  );
  return { pending, local, turnError, send, stop: () => abort.current?.abort() };
}

/** Claude is asked for plain text; markers it still writes are dropped, never rendered. */
export const plain = (s: string) => s.replace(/\*\*(.+?)\*\*/g, "$1").replace(/^#{1,6}\s+/gm, "");

export function Message({ m }: { m: ChatMessageView }) {
  if (m.role === "user")
    return (
      <li className="ml-8 self-end rounded-lg bg-navy px-3 py-2 text-xs text-white">
        <p className="whitespace-pre-wrap">{m.text}</p>
        {m.attachments.length > 0 && <p className="mt-1 text-micro opacity-80">Attached: {m.attachments.map((a) => a.title).join(", ")}</p>}
      </li>
    );
  return <li className="whitespace-pre-wrap text-xs leading-relaxed text-ink">{plain(m.text) || "…"}</li>;
}

/** The reply while it is written: its tools and preambles as steps, then its text. */
export function PendingReply({ pending }: { pending: NonNullable<Pending> }) {
  return (
    <li className="flex flex-col gap-1">
      {pending.tools.map((t, i) => (
        <span key={i} className="text-micro text-ink-faint">
          {t.step ? t.label : `${t.label}…`}
        </span>
      ))}
      {pending.text ? (
        <p className="whitespace-pre-wrap text-xs leading-relaxed text-ink">{plain(pending.text)}</p>
      ) : (
        <span className="inline-flex items-center gap-2 text-xs text-ink-muted">
          <Loader2 size={13} className="animate-spin" aria-hidden /> Thinking…
        </span>
      )}
    </li>
  );
}

export function Picker({ options, onPick, onClose }: { options: ChatOptions; onPick: (a: ChatAttachment) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const match = (s: string) => s.toLowerCase().includes(q.toLowerCase());
  const versions = options.versions.filter((v) => match(`${v.title} ${v.month}`)).slice(0, 30);
  const months = options.months.filter((m) => match(m.title)).slice(0, 12);
  return (
    <div role="dialog" aria-label="Attach" className="absolute bottom-full left-4 right-4 mb-2 max-h-72 overflow-y-auto rounded-lg border border-border bg-surface p-2 shadow-lg">
      <input
        autoFocus
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          }
        }}
        placeholder="Find a resource or month"
        aria-label="Find"
        className="mb-2 w-full rounded-md border border-border bg-bg px-2 py-1 text-xs"
      />
      <p className="px-1 text-micro font-semibold uppercase text-ink-faint">Resources</p>
      {versions.map((v) => (
        <button key={v.id} type="button" onClick={() => onPick({ kind: "version", id: v.id, title: v.title })} className="block w-full rounded px-2 py-1 text-left text-xs hover:bg-surface-2">
          {v.title} <span className="text-ink-faint">· {v.month}</span>
        </button>
      ))}
      <p className="mt-2 px-1 text-micro font-semibold uppercase text-ink-faint">Reviews</p>
      {months.map((m) => (
        <button key={m.id} type="button" onClick={() => onPick({ kind: "review", id: m.id, title: m.title })} className="block w-full rounded px-2 py-1 text-left text-xs hover:bg-surface-2">
          {m.title}
        </button>
      ))}
    </div>
  );
}
