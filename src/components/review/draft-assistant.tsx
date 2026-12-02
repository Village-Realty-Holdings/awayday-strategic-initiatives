"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { AiChat, Loader2, Send, StopCircle, X } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { decideDraftStagedAction, loadDraftChatAction } from "@/app/(app)/review-chat-actions";
import type { DraftChatData } from "@/lib/assistant-draft-chat";
import type { ChatAttachment } from "@/lib/assistant-reads";
import { loaded, Message, PendingReply, Picker, StagedCard, stagedNotice, useTurn, type StagedNotice } from "./chat-parts";

// The plan draft's assistant (scope B-3), on /plan/draft and on an SI's page:
// the same private conversation on both, one per person per draft. Pages show
// it only to those who may use it; the server checks again at every step.

/** The button that opens it. `si` is the SI whose page it is on. */
export function DraftAssistant({ planCode, si }: { planCode: string; si?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant={open ? "default" : "secondary"} size="sm" aria-pressed={open} aria-controls="draft-assistant" onClick={() => setOpen(!open)}>
        <AiChat size={13} aria-hidden /> AI
      </Button>
      {/* On the body: a sticky header's backdrop would hold the fixed panel inside it. */}
      {open && createPortal(<Panel planCode={planCode} si={si} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

const quick = (si: string | undefined): { label: string; text: string }[] => [
  si ? { label: `Changes to ${si}`, text: `What does the draft change on ${si}, compared with live?` } : { label: "What changed?", text: "What are the draft's newest unpublished changes?" },
  ...(si ? [{ label: "Tighten the wording", text: `Read the draft's charter of ${si} and suggest tighter wording for its objective and metric. Ask me before you stage it.` }] : []),
];

const EMPTY = { text: "", attachments: [] };

function Panel({ planCode, si, onClose }: { planCode: string; si?: string; onClose: () => void }) {
  const router = useRouter();
  const [data, setData] = useState<DraftChatData | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The message being written, one value: a failed send gives back its text and attachments together or not at all.
  const [box, setBox] = useState<{ text: string; attachments: ChatAttachment[] }>(EMPTY);
  const { text, attachments } = box;
  const [picker, setPicker] = useState(false);
  const [notice, setNotice] = useState<StagedNotice | null>(null);
  const [deciding, startDeciding] = useTransition();
  const bottom = useRef<HTMLDivElement>(null);

  const reload = useCallback(async () => {
    const r = await loaded(loadDraftChatAction());
    if (r.ok) {
      setData(r.data);
      setError(null);
    } else {
      // No longer theirs, or switched off: nothing of it stays on screen.
      setData(null);
      setError(r.error);
    }
  }, []);

  useEffect(() => {
    let live = true;
    loaded(loadDraftChatAction()).then((r) => {
      if (!live) return;
      if (r.ok) setData(r.data);
      else setError(r.error);
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const inset = document.querySelector<HTMLElement>(".app-inset");
    inset?.setAttribute("data-side-panel", "");
    return () => {
      inset?.removeAttribute("data-side-panel");
    };
  }, []);

  const { pending, local, turnError, send: sendTurn, stop } = useTurn("/api/assistant/draft", reload);
  const messages = useMemo(() => [...(data?.messages ?? []), ...local], [data, local]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages.length, pending?.text]);

  /** A ready-made question: sent as it is, with no attachments, and what is being written stays in the box. */
  function ask(question: string) {
    if (pending || !data) return;
    void sendTurn(question, []);
  }

  async function send(message: string) {
    if (!message.trim() || pending || !data) return;
    const written = box;
    setBox(EMPTY);
    if (await sendTurn(message, written.attachments)) return;
    // It failed: what was in the box comes back, unless something else is there by now.
    setBox((now) => (now.text || now.attachments.length > 0 ? now : written));
  }

  function decide(ids: string[], decision: "add" | "reject") {
    setNotice(null);
    startDeciding(async () => {
      const r = await decideDraftStagedAction(ids, decision);
      setNotice(stagedNotice(r));
      await reload();
      if (r.ok && r.added) router.refresh();
    });
  }

  function attach(a: ChatAttachment) {
    setBox(({ text: t, attachments: list }) => ({ text: t.replace(/@$/, ""), attachments: list.some((x) => x.id === a.id) || list.length >= 8 ? list : [...list, a] }));
    setPicker(false);
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send(text);
    } else if (e.key === "@" && data?.options) setPicker(true);
    else if (e.key === "Escape" && picker) {
      e.stopPropagation();
      setPicker(false);
    }
  }

  return (
    <aside id="draft-assistant" aria-label="Plan draft assistant" className="fixed bottom-0 right-0 top-14 z-40 flex w-full max-w-sm flex-col border-l border-border bg-surface shadow-xl">
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
        <p className="inline-flex items-center gap-2 text-sm font-semibold text-ink">
          <AiChat size={15} aria-hidden /> Draft assistant · {planCode}
        </p>
        <button type="button" onClick={onClose} aria-label="Close the assistant" className="rounded-md p-1 text-ink-muted hover:bg-surface-2 hover:text-ink">
          <X size={15} aria-hidden />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
        {error && (
          <p role="alert" className="text-xs text-risk">
            {error}
          </p>
        )}
        {!data && !error && (
          <p className="inline-flex items-center gap-2 text-xs text-ink-muted">
            <Loader2 size={13} className="animate-spin" aria-hidden /> Loading…
          </p>
        )}
        {data && (
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <p className="text-xs text-ink-muted">Ask about the draft, or ask for changes to it. They are staged here first: nothing enters the draft until you press Add to draft, and nothing is live until an admin publishes.</p>
              <div className="flex flex-wrap gap-1.5">
                {quick(si).map((q) => (
                  <Button key={q.label} type="button" size="sm" variant="ghost" className="h-7 text-micro" disabled={!!pending} onClick={() => ask(q.text)}>
                    {q.label}
                  </Button>
                ))}
              </div>
            </div>
            <StagedCard staged={data.staged} notice={notice} deciding={deciding} decide={decide} />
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
        {attachments.length > 0 && (
          <ul className="mb-2 flex flex-wrap gap-1">
            {attachments.map((a) => (
              <li key={a.id} className="inline-flex items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 text-micro text-ink">
                {a.title}
                <button type="button" aria-label={`Remove ${a.title}`} onClick={() => setBox((now) => ({ ...now, attachments: now.attachments.filter((x) => x.id !== a.id) }))} className="text-ink-muted hover:text-ink">
                  <X size={10} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
        {picker && data?.options && <Picker options={data.options} onPick={attach} onClose={() => setPicker(false)} />}
        <Textarea
          value={text}
          onChange={(e) => {
            const typed = e.target.value;
            setBox((now) => ({ ...now, text: typed }));
          }}
          onKeyDown={onKey}
          rows={3}
          maxLength={8000}
          placeholder={data?.options ? "Ask, or type @ to attach a resource or a review…" : "Ask about the draft…"}
          aria-label="Message"
          className="w-full resize-none text-xs [field-sizing:fixed]"
          disabled={!data}
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          {data?.options ? (
            <Button type="button" size="sm" variant="ghost" onClick={() => setPicker((p) => !p)} aria-label="Attach a resource or review">
              @
            </Button>
          ) : (
            <span />
          )}
          {pending ? (
            <Button type="button" size="sm" variant="secondary" onClick={stop}>
              <StopCircle size={13} aria-hidden /> Stop
            </Button>
          ) : (
            <Button type="button" size="sm" disabled={!text.trim() || !data} onClick={() => void send(text)}>
              <Send size={13} aria-hidden /> Send
            </Button>
          )}
        </div>
      </div>
    </aside>
  );
}
