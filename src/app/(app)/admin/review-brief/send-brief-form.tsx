"use client";

import { useActionState } from "react";
import { Textarea } from "@/components/ui/textarea";
import { SubmitButton } from "@/components/ui/submit-button";
import { sendBriefAction } from "./actions";

export function SendBriefForm() {
  const [state, action] = useActionState(sendBriefAction, null);
  return (
    <form action={action} className="flex flex-col gap-3">
      <Textarea name="text" rows={10} spellCheck={false} required aria-label="Brief to send" className="font-mono text-xs" placeholder={"---\nperiod: 2026-10\n---\n\n# Sources\n- [S1] Finance results pack https://…\n\n# Summary\nsources: S1\n- Shop NOI missed budget. The hurricane took $0.5M."} />
      {state?.error && (
        <div role="alert" className="rounded-lg border border-risk/40 bg-risk-soft px-3.5 py-2.5 text-sm text-ink">
          {state.error}
          {state.problems && <pre className="mt-2 overflow-x-auto whitespace-pre-wrap text-micro">{state.problems}</pre>}
        </div>
      )}
      <div>
        <SubmitButton size="sm">Send brief</SubmitButton>
      </div>
    </form>
  );
}
