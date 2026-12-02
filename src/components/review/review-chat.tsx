"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useTransition, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AiChat, Check, CircleCheck, Loader2, Paperclip, Send, StopCircle, X } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { decideStagedAction, decideSuggestionsAction, loadChatAction } from "@/app/(app)/review-chat-actions";
import { acceptPriorityAction } from "@/app/(app)/resources/actions";
import type { ChatOptions } from "@/lib/assistant-reads";
import type { ChatAttachment, ChatData, SuggestionView } from "@/lib/review-chat";
import { ACCEPT, ImportStatus, useImport } from "@/components/resources/import";
import { Message, PendingReply, Picker, StagedCard, stagedNotice as noticeOf, useTurn, type StagedNotice } from "./chat-parts";
import { useEditMode } from "./edit-mode";

// The review assistant (Edit Mode, admins, AI on). A private chat per admin per
// month that opens on the month's checklist and walks the admin through it.
// Claude only suggests: each suggestion shows over the review section it
// changes (before → after, why, from which resource) and in the panel; the
// admin accepts or rejects it. While the plan draft is on, changes to it are
// staged in a card here and enter the draft only on Add to draft. Everything from Claude and from documents is
// shown as plain text, never as HTML.

type Chat = {
  open: boolean;
  setOpen: (open: boolean) => void;
  data: ChatData | null;
  options: ChatOptions | null;
  error: string | null;
  reload: () => Promise<void>;
  decide: (ids: string[], decision: "accept" | "reject") => void;
  decideStaged: (ids: string[], decision: "add" | "reject") => void;
  deciding: boolean;
  notice: string | null;
  stagedNotice: StagedNotice | null;
};
const ChatContext = createContext<Chat | null>(null);
const useChat = () => useContext(ChatContext)!;

/** Wraps the review in Edit Mode: the bar's AI button, the panel and the suggestions on the sections share one state. */
export function ReviewChatRoot({ periodId, children }: { periodId: string; children: ReactNode }) {
  const router = useRouter();
  const { editing } = useEditMode();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<ChatData | null>(null);
  const [options, setOptions] = useState<ChatOptions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [stagedNotice, setStagedNotice] = useState<StagedNotice | null>(null);
  const [deciding, startDeciding] = useTransition();
  const shown = open && editing;

  const reload = useCallback(async () => {
    const r = await loadChatAction(periodId);
    if (r.ok) {
      setData(r.data);
      setOptions(r.options);
      setError(null);
    } else setError(r.error);
  }, [periodId]);

  // Suggestions show on the review whenever Edit Mode is on, panel open or not.
  useEffect(() => {
    if (!editing) return;
    let live = true;
    loadChatAction(periodId).then((r) => {
      if (!live) return;
      if (r.ok) {
        setData(r.data);
        setOptions(r.options);
      } else setError(r.error);
    });
    return () => {
      live = false;
    };
  }, [editing, periodId]);

  useEffect(() => {
    const inset = document.querySelector<HTMLElement>(".app-inset");
    if (!inset) return;
    if (shown) inset.setAttribute("data-side-panel", "");
    else inset.removeAttribute("data-side-panel");
    return () => {
      inset.removeAttribute("data-side-panel");
    };
  }, [shown]);

  const decide = useCallback(
    (ids: string[], decision: "accept" | "reject") => {
      setNotice(null);
      startDeciding(async () => {
        const r = await decideSuggestionsAction(periodId, ids, decision);
        if (!r.ok) setNotice(r.error);
        else {
          const parts = [r.accepted && `${r.accepted} accepted`, r.rejected && `${r.rejected} rejected`, r.failed.length && `${r.failed.length} not applied: ${[...new Set(r.failed.map((f) => f.error))].join("; ")}`].filter(Boolean);
          setNotice(parts.join(" · ") || "Nothing changed (already decided).");
        }
        await reload();
        router.refresh();
      });
    },
    [periodId, reload, router],
  );

  const decideStaged = useCallback(
    (ids: string[], decision: "add" | "reject") => {
      setStagedNotice(null);
      startDeciding(async () => {
        const r = await decideStagedAction(ids, decision);
        setStagedNotice(noticeOf(r));
        await reload();
        if (r.ok && r.added) router.refresh();
      });
    },
    [reload, router],
  );

  const value = useMemo<Chat>(() => ({ open, setOpen, data, options, error, reload, decide, decideStaged, deciding, notice, stagedNotice }), [open, data, options, error, reload, decide, decideStaged, deciding, notice, stagedNotice]);
  return (
    <ChatContext.Provider value={value}>
      {children}
      {editing && <SuggestionOverlays />}
      {shown && <ChatPanel periodId={periodId} />}
    </ChatContext.Provider>
  );
}

/** The Edit Mode bar's AI button. */
export function ChatToggle() {
  const { open, setOpen, data } = useChat();
  const waiting = (data?.suggestions.filter((s) => s.status === "open").length ?? 0) + (data?.staged?.rows.length ?? 0);
  return (
    <Button type="button" variant={open ? "default" : "secondary"} size="sm" aria-pressed={open} aria-controls="review-chat" onClick={() => setOpen(!open)}>
      <AiChat size={13} aria-hidden /> AI
      {waiting > 0 && <span className="rounded-full bg-gold px-1.5 text-micro font-semibold text-ink">{waiting}</span>}
    </Button>
  );
}

// ---------------------------------------------------------------------------
// Suggestions over the review
// ---------------------------------------------------------------------------

function SuggestionOverlays() {
  const { data } = useChat();
  const byScope = useMemo(() => {
    const m = new Map<string, SuggestionView[]>();
    for (const s of data?.suggestions ?? []) if (s.status === "open" && s.scope) m.set(s.scope, [...(m.get(s.scope) ?? []), s]);
    return m;
  }, [data]);
  return (
    <>
      {[...byScope].map(([scope, list]) => (
        <SectionSuggestions key={scope} scope={scope} list={list} />
      ))}
    </>
  );
}

/** A box at the top of the review section, holding that section's open suggestions. */
function SectionSuggestions({ scope, list }: { scope: string; list: SuggestionView[] }) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const section = document.querySelector<HTMLElement>(`[data-review-scope="${CSS.escape(scope)}"]`);
    if (!section) return;
    const el = document.createElement("div");
    el.className = "review-suggestions";
    section.insertBefore(el, section.firstChild);
    // After the section has painted (and a fresh render) so the box is portaled into it.
    const frame = requestAnimationFrame(() => setHost(el));
    return () => {
      cancelAnimationFrame(frame);
      el.remove();
      setHost(null);
    };
  }, [scope]);
  if (!host) return null;
  return createPortal(
    // Clicks here are the suggestion's, not the section's editor (the portal is outside the section in React; this keeps it so in the DOM).
    <div className="mb-3 flex flex-col gap-2" onClick={(e) => e.stopPropagation()}>
      {list.map((s) => (
        <SuggestionCard key={s.id} s={s} />
      ))}
    </div>,
    host,
  );
}

function SuggestionCard({ s, compact = false }: { s: SuggestionView; compact?: boolean }) {
  const { decide, deciding } = useChat();
  return (
    <div className="rounded-lg border border-gold bg-warn-soft px-3 py-2 text-xs text-ink">
      <div className="flex items-start justify-between gap-2">
        <p className="font-semibold">
          <AiChat size={12} aria-hidden className="mr-1 inline" />
          Suggested: {s.label}
        </p>
        <div className="flex shrink-0 gap-1">
          <Button type="button" size="sm" className="h-6 px-2 text-micro" disabled={deciding} onClick={() => decide([s.id], "accept")}>
            <Check size={11} aria-hidden /> Accept
          </Button>
          <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-micro" disabled={deciding} onClick={() => decide([s.id], "reject")}>
            Reject
          </Button>
        </div>
      </div>
      {!compact && s.before && <p className="mt-1 whitespace-pre-wrap text-ink-muted line-through decoration-ink-faint">{s.before}</p>}
      <p className={cn("whitespace-pre-wrap", compact ? "mt-1 line-clamp-3" : "mt-1")}>{s.after}</p>
      <p className="mt-1 text-micro text-ink-muted">
        {s.reason}
        {s.basis ? ` · ${s.basis}` : ""}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The panel
// ---------------------------------------------------------------------------

const QUICK: { label: string; text: string }[] = [
  { label: "What's next?", text: "Where does the month stand, and what should I do next?" },
  { label: "Walk me through exceptions", text: "Walk me through the exceptions: fields where sources disagree, and decided fields a newer source contradicts. One at a time, with your recommendation." },
  { label: "Draft the so-whats", text: "Draft so-whats for the sections that have none yet, from the month's resources and last month's review. Suggest them." },
];

/** The Edit Mode bar's height, so the panel ends exactly on it (it wraps to two rows on narrow screens). */
function useEditBarHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const bar = document.getElementById("edit-mode-bar");
    if (!bar) return;
    const observer = new ResizeObserver(() => setHeight(bar.offsetHeight));
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);
  return height;
}

function ChatPanel({ periodId }: { periodId: string }) {
  const barHeight = useEditBarHeight();
  const { data, options, error, reload, setOpen, notice, decide, deciding, decideStaged, stagedNotice } = useChat();
  const router = useRouter();
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const done = useCallback(
    async (suggested: boolean) => {
      await reload();
      if (suggested) router.refresh();
    },
    [reload, router],
  );
  const { pending, local, turnError, send: sendTurn, stop } = useTurn(`/api/review-chat/${periodId}`, done);
  const [picker, setPicker] = useState(false);
  const [busyPriority, startPriority] = useTransition();
  const [priorityNote, setPriorityNote] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const imp = useImport(periodId, reload);
  const handled = useRef<string | null>(null);

  // A file attached here is stored as a Resource (deduplicated), then attached.
  useEffect(() => {
    const s = imp.state;
    if ((s.step === "done" || s.step === "duplicate") && s.versionId && handled.current !== s.versionId) {
      handled.current = s.versionId;
      const v = s.versionId;
      void reload().then(() => setAttachments((a) => (a.some((x) => x.id === v) ? a : [...a, { kind: "version", id: v, title: "Uploaded file" }])));
    }
  }, [imp.state, reload]);

  const messages = useMemo(() => [...(data?.messages ?? []), ...local], [data, local]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages.length, pending?.text]);

  const send = useCallback(
    (message: string) => {
      if (!message.trim() || pending) return;
      const sent = attachments;
      setText("");
      setAttachments([]);
      void sendTurn(message, sent);
    },
    [attachments, pending, sendTurn],
  );

  const open = data?.suggestions.filter((s) => s.status === "open") ?? [];
  const unscoped = open.filter((s) => !s.scope || !document.querySelector(`[data-review-scope="${CSS.escape(s.scope)}"]`));

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send(text);
    } else if (e.key === "@") setPicker(true);
    else if (e.key === "Escape" && picker) {
      e.stopPropagation();
      setPicker(false);
    }
  }

  function attach(a: ChatAttachment) {
    setAttachments((list) => (list.some((x) => x.id === a.id) || list.length >= 8 ? list : [...list, a]));
    setText((t) => t.replace(/@$/, ""));
    setPicker(false);
  }

  return (
    <aside id="review-chat" aria-label="Review assistant" style={{ bottom: barHeight }} className="fixed right-0 top-14 z-40 flex w-full max-w-sm flex-col border-l border-border bg-surface shadow-xl">
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
        <p className="inline-flex items-center gap-2 text-sm font-semibold text-ink">
          <AiChat size={15} aria-hidden /> Review assistant · {periodId}
        </p>
        <button type="button" onClick={() => setOpen(false)} aria-label="Close the assistant" className="rounded-md p-1 text-ink-muted hover:bg-surface-2 hover:text-ink">
          <X size={15} aria-hidden />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
        {error && <p className="text-xs text-risk">{error}</p>}
        {!data && !error && (
          <p className="inline-flex items-center gap-2 text-xs text-ink-muted">
            <Loader2 size={13} className="animate-spin" aria-hidden /> Loading…
          </p>
        )}
        {data && (
          <div className="flex flex-col gap-4">
            <Checklist
              data={data}
              busy={busyPriority || !!pending}
              note={priorityNote}
              onAcceptPriority={() =>
                startPriority(async () => {
                  const r = await acceptPriorityAction(periodId);
                  setPriorityNote(r.ok ? `Accepted ${r.decided} value${r.decided === 1 ? "" : "s"} from priority.` : r.error);
                  await reload();
                  router.refresh();
                })
              }
              onAsk={(t) => send(t)}
            />

            {open.length > 0 && (
              <div className="flex flex-col gap-2 rounded-lg border border-border bg-bg p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-ink">
                    {open.length} suggestion{open.length === 1 ? "" : "s"} on the review
                  </p>
                  <div className="flex gap-1">
                    <Button type="button" size="sm" className="h-7" disabled={deciding} onClick={() => decide(open.map((s) => s.id), "accept")}>
                      Accept all
                    </Button>
                    <Button type="button" size="sm" variant="ghost" className="h-7" disabled={deciding} onClick={() => decide(open.map((s) => s.id), "reject")}>
                      Reject all
                    </Button>
                  </div>
                </div>
                {unscoped.map((s) => (
                  <SuggestionCard key={s.id} s={s} compact />
                ))}
                {notice && <p className="text-micro text-ink-muted">{notice}</p>}
              </div>
            )}
            <StagedCard staged={data.staged} notice={stagedNotice} deciding={deciding} decide={decideStaged} />

            {open.length === 0 && notice && <p className="text-micro text-ink-muted">{notice}</p>}

            <ol className="flex flex-col gap-3" aria-label="Conversation">
              {messages.map((m) => (
                <Message key={m.id} m={m} />
              ))}
              {pending && <PendingReply pending={pending} />}
            </ol>
            {turnError && (
              <p role="alert" className="rounded-md bg-risk-soft px-3 py-2 text-xs text-ink">
                {turnError}
              </p>
            )}
            <div ref={bottom} />
          </div>
        )}
      </div>

      <div className="relative border-t border-border px-4 py-3">
        <ImportStatus state={imp.state} />
        {attachments.length > 0 && (
          <ul className="mb-2 flex flex-wrap gap-1">
            {attachments.map((a) => (
              <li key={a.id} className="inline-flex items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 text-micro text-ink">
                {a.kind === "version" ? (options?.versions.find((v) => v.id === a.id)?.title ?? a.title) : a.title}
                <button type="button" aria-label={`Remove ${a.title}`} onClick={() => setAttachments((l) => l.filter((x) => x.id !== a.id))} className="text-ink-muted hover:text-ink">
                  <X size={10} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
        {picker && options && <Picker options={options} onPick={attach} onClose={() => setPicker(false)} />}
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          rows={3}
          maxLength={8000}
          placeholder="Ask, or type @ to attach a resource or an earlier review…"
          aria-label="Message"
          className="w-full resize-none text-xs [field-sizing:fixed]"
          disabled={!data}
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          <div className="flex gap-1">
            <input ref={fileInput} type="file" accept={ACCEPT} hidden onChange={(e) => (e.target.files?.[0] ? void imp.run(e.target.files[0]) : undefined, (e.target.value = ""))} />
            <Button type="button" size="sm" variant="ghost" disabled={imp.busy} onClick={() => fileInput.current?.click()} aria-label="Attach a file">
              <Paperclip size={13} aria-hidden />
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setPicker((p) => !p)} aria-label="Attach a resource or review">
              @
            </Button>
          </div>
          {pending ? (
            <Button type="button" size="sm" variant="secondary" onClick={stop}>
              <StopCircle size={13} aria-hidden /> Stop
            </Button>
          ) : (
            <Button type="button" size="sm" disabled={!text.trim() || !data} onClick={() => send(text)}>
              <Send size={13} aria-hidden /> Send
            </Button>
          )}
        </div>
      </div>
    </aside>
  );
}

function Checklist({ data, busy, note, onAcceptPriority, onAsk }: { data: ChatData; busy: boolean; note: string | null; onAcceptPriority: () => void; onAsk: (text: string) => void }) {
  const { steps, counts, published } = data.status;
  const next = steps.find((s) => !s.done);
  return (
    <section aria-label="Month checklist" className="rounded-lg border border-border bg-bg p-3">
      <p className="mb-2 text-xs font-semibold text-ink">Building the {data.period} review</p>
      <ol className="flex flex-col gap-1.5">
        {steps.map((s) => (
          <li key={s.key} className="flex items-start gap-2 text-xs">
            {s.done ? <CircleCheck size={13} aria-label="Done" className="mt-0.5 shrink-0 text-ok" /> : <span aria-label="To do" className={cn("mt-1 size-2.5 shrink-0 rounded-full border", s === next ? "border-gold bg-gold" : "border-ink-faint")} />}
            <span className={cn(s.done ? "text-ink-muted" : "text-ink")}>
              <span className="font-medium">{s.label}.</span> {s.detail}
            </span>
          </li>
        ))}
      </ol>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {next?.key === "sources" && (
          <Button asChild size="sm" variant="secondary" className="h-7 text-micro">
            <Link href={`/resources?period=${data.period}`}>Open Resources</Link>
          </Button>
        )}
        {!published && counts.proposals > 0 && (
          <Button type="button" size="sm" variant="secondary" className="h-7 text-micro" disabled={busy} onClick={onAcceptPriority}>
            Accept {counts.proposals} from priority
          </Button>
        )}
        {QUICK.map((q) => (
          <Button key={q.label} type="button" size="sm" variant="ghost" className="h-7 text-micro" disabled={busy} onClick={() => onAsk(q.text)}>
            {q.label}
          </Button>
        ))}
      </div>
      {note && <p className="mt-2 text-micro text-ink-muted">{note}</p>}
    </section>
  );
}
