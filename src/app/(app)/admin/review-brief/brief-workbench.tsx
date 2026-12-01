"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { BriefPlan } from "@/lib/review-brief-plan";
import type { BriefResult } from "@/lib/review-brief-apply";
import { applyBriefAction, previewBriefAction } from "./actions";

const ACTION_LABEL: Record<string, string> = { create: "New", revise: "Revised", unchanged: "Unchanged", conflict: "Conflict" };

/**
 * Paste or load a brief, check it (lint + plan against the stored month), then
 * apply exactly what was checked. Editing the text after a check clears the
 * plan, so an apply always matches the preview on screen.
 */
export function BriefWorkbench() {
  const [text, setText] = useState("");
  const [plan, setPlan] = useState<BriefPlan | null>(null);
  const [accepted, setAccepted] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [pending, start] = useTransition();

  const edit = (next: string) => {
    setText(next);
    setPlan(null);
    setAccepted(new Set());
    setMessage(null);
  };

  const show = (result: BriefResult, applied: boolean) => {
    if (result.plan) setPlan(result.plan);
    if (!result.ok) setMessage({ tone: "error", text: result.error });
    else if (applied) setMessage({ tone: "ok", text: result.plan.empty ? "Nothing to change: the month already matches." : "Applied. The review now shows the brief." });
    else setMessage(null);
  };

  const check = () => start(async () => show(await previewBriefAction(text), false));
  const apply = () => plan && start(async () => show(await applyBriefAction({ text, planHash: plan.planHash, accept: [...accepted] }), true));

  const conflicts = plan?.figures.filter((f) => f.action === "conflict") ?? [];
  const blocked = !plan?.ok || conflicts.some((f) => !accepted.has(f.id));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <label className="text-xs text-ink-muted">
          Load a .md file{" "}
          <input
            type="file"
            accept=".md,text/markdown,text/plain"
            className="text-xs"
            onChange={async (event) => {
              const input = event.target;
              const file = input.files?.[0];
              if (file) edit(await file.text());
              // Clear it so loading the same file again (after editing it) still fires.
              input.value = "";
            }}
          />
        </label>
      </div>
      <Textarea
        value={text}
        onChange={(event) => edit(event.target.value)}
        rows={16}
        spellCheck={false}
        aria-label="Review brief"
        placeholder={"---\nperiod: 2026-10\n---\n\n# Summary\nsources: S1\n- **Lead.** Text."}
        className="font-mono text-xs"
      />
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" onClick={check} disabled={pending || !text.trim()}>
          Check brief
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={apply} disabled={pending || !plan || blocked || plan.empty}>
          Apply brief
        </Button>
      </div>
      {message && (
        <p role="status" className={`rounded-lg border px-3.5 py-2.5 text-sm ${message.tone === "error" ? "border-risk/40 bg-risk-soft" : "border-ok/40 bg-ok-soft"} text-ink`}>
          {message.text}
        </p>
      )}
      {plan && <PlanView plan={plan} accepted={accepted} onToggle={(id) => setAccepted((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      })} />}
    </div>
  );
}

function PlanView({ plan, accepted, onToggle }: { plan: BriefPlan; accepted: Set<string>; onToggle: (id: string) => void }) {
  const changed = plan.sections.filter((s) => s.changed);
  return (
    <div className="flex flex-col gap-4 text-xs" data-brief-plan>
      <p className="text-sm font-semibold text-ink">
        {plan.ok ? `Ready to apply for ${plan.period}.` : "Fix the problems below before applying."}
        {plan.ok && plan.empty ? " Everything already matches." : ""}
      </p>
      {plan.diagnostics.length > 0 && (
        <ul className="flex flex-col gap-1" aria-label="Problems">
          {plan.diagnostics.map((d, i) => (
            <li key={i} className={d.severity === "error" ? "text-risk" : "text-warn"}>
              Line {d.line} · {d.severity} [{d.rule}] {d.message}
              {d.hint && <span className="block text-ink-muted">Fix: {d.hint}</span>}
            </li>
          ))}
        </ul>
      )}
      {plan.details.length > 0 && (
        <div>
          <p className="font-semibold text-ink">Details</p>
          {plan.details.map((d) => (
            <p key={d.field} className="text-ink-muted">
              {d.field}: {d.before ?? "(blank)"} → {d.after ?? "(blank)"}
            </p>
          ))}
        </div>
      )}
      {changed.length > 0 && (
        <div>
          <p className="font-semibold text-ink">Sections</p>
          {changed.map((s) => (
            <details key={s.scope} className="mt-1">
              <summary className="cursor-pointer text-ink-muted">
                {s.heading}: {s.before.length} → {s.after.length} items · sources {s.citationsAfter.join(", ") || "none"}
              </summary>
              <ul className="ml-4 list-disc text-ink-muted">
                {s.after.map((item, i) => (
                  <li key={i}>
                    <strong className="text-ink">{item.headline}</strong> {item.body}
                    {item.tone ? ` (${item.tone.toLowerCase()})` : ""}
                  </li>
                ))}
              </ul>
            </details>
          ))}
        </div>
      )}
      {plan.statuses.length > 0 && (
        <div>
          <p className="font-semibold text-ink">Statuses</p>
          {plan.statuses.map((s) => (
            <p key={s.areaId} className="text-ink-muted">
              {s.areaCode}: {s.before ?? "calculated"} → {s.after ?? "calculated"}
            </p>
          ))}
        </div>
      )}
      {plan.sources.changed && (
        <p className="text-ink-muted">
          Sources: {plan.sources.before.length} → {plan.sources.after?.length ?? 0}
        </p>
      )}
      {plan.figures.length > 0 && (
        <div className="overflow-x-auto">
          <p className="font-semibold text-ink">
            Figures · {plan.counts.create} new · {plan.counts.revise} revised · {plan.counts.unchanged} unchanged · {plan.counts.conflict} conflicts
          </p>
          <table className="mt-1 w-full min-w-[40rem] border-collapse">
            <thead>
              <tr className="border-b border-border text-left text-ink-faint">
                <th className="px-2 py-1 font-medium">Metric</th>
                <th className="px-2 py-1 font-medium">Column</th>
                <th className="px-2 py-1 font-medium">Population</th>
                <th className="px-2 py-1 text-right font-medium">Brief</th>
                <th className="px-2 py-1 text-right font-medium">Stored</th>
                <th className="px-2 py-1 font-medium">Change</th>
              </tr>
            </thead>
            <tbody>
              {plan.figures.map((f) => (
                <tr key={f.id} className="border-t border-border/60 text-ink-muted">
                  <td className="px-2 py-1 text-ink">{f.label}</td>
                  <td className="px-2 py-1">{f.column}</td>
                  <td className="px-2 py-1">{f.population}</td>
                  <td className="tabular px-2 py-1 text-right">{f.text}</td>
                  <td className="tabular px-2 py-1 text-right">{f.existing?.value ?? "—"}</td>
                  <td className="px-2 py-1">
                    {f.action === "conflict" ? (
                      <label className="flex items-center gap-1 text-warn">
                        <input type="checkbox" checked={accepted.has(f.id)} onChange={() => onToggle(f.id)} />
                        Replace the figure from {f.existing?.source ?? "another document"}
                      </label>
                    ) : (
                      ACTION_LABEL[f.action]
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
