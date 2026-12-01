"use client";

import { useCallback, useRef, useState } from "react";
import { Loader2, UploadCloud } from "@/components/icons";
import { cn } from "@/lib/utils";
import { findFileAction } from "@/app/(app)/resources/actions";

// Importing a file into Resources: the browser hashes it (SHA-256) and asks
// whether it is already stored, so a duplicate is never uploaded; otherwise it
// is uploaded (the server checks the hash again, under a unique index), the app
// makes its Markdown, and Claude reads the values it states.

export type ImportState =
  | { step: "idle" }
  | { step: "upload"; name: string }
  | { step: "read"; name: string }
  | { step: "done"; text: string; versionId?: string }
  | { step: "duplicate"; text: string; versionId: string; sourceId: string }
  | { step: "error"; text: string };

export const ACCEPT = ".pdf,.html,.htm,.pptx,.md,.txt,.csv,.xlsx,.docx";

async function postJson(url: string, body?: FormData) {
  const res = await fetch(url, { method: "POST", body, credentials: "same-origin" });
  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  return { res, json };
}

/** The SHA-256 of a file's bytes, hex (what the server stores as fileHash). */
export async function sha256Hex(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const monthName = (p: string) => new Date(`${p}-01T00:00:00Z`).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

/** Uploads a file for a month (optionally as a new version of a Resource) and has Claude read its values. */
export function useImport(periodId: string, onChanged: () => Promise<void> | void) {
  const [state, setState] = useState<ImportState>({ step: "idle" });
  const readValues = useCallback(
    async (versionId: string, name: string, prefix = "") => {
      setState({ step: "read", name });
      const r = await postJson(`/api/review-sources/versions/${versionId}/values`).catch(() => null);
      await onChanged();
      if (!r || !r.res.ok || !r.json?.ok) {
        const errors = Array.isArray(r?.json?.diagnostics) ? ` (${(r!.json!.diagnostics as unknown[]).length} lint errors)` : "";
        setState({ step: "error", text: `${prefix}${String(r?.json?.error ?? "Claude could not read the values.")}${errors}` });
        return;
      }
      const j = r.json as { figures: number; sections: number };
      setState({ step: "done", versionId, text: `${prefix}Claude read ${j.figures} figure${j.figures === 1 ? "" : "s"} in ${j.sections} section${j.sections === 1 ? "" : "s"}.` });
    },
    [onChanged],
  );
  const run = useCallback(
    async (file: File, sourceId?: string): Promise<ImportState> => {
      setState({ step: "upload", name: file.name });
      // Already stored? Then nothing is uploaded: the existing version is used.
      const hash = await sha256Hex(file).catch(() => null);
      const match = hash ? await findFileAction(hash).catch(() => null) : null;
      if (match) {
        const next: ImportState = { step: "duplicate", versionId: match.versionId, sourceId: match.sourceId, text: `Already in Resources: ${match.title} v${match.version} (${monthName(match.period)}). Nothing was uploaded.` };
        setState(next);
        return next;
      }
      const form = new FormData();
      form.set("period", periodId);
      form.set("file", file);
      if (sourceId) form.set("sourceId", sourceId);
      const up = await postJson("/api/review-sources/submit", form).catch(() => null);
      if (!up || !up.res.ok || !up.json?.ok) {
        const next: ImportState = { step: "error", text: String(up?.json?.error ?? "The upload failed. Check the connection and try again.") };
        setState(next);
        return next;
      }
      const j = up.json as { versionId: string; sourceId: string; version: number; unchanged: boolean; duplicate: boolean; needsValues: boolean; problem: string | null; period: string };
      await onChanged();
      let next: ImportState;
      if (j.duplicate) next = { step: "duplicate", versionId: j.versionId, sourceId: j.sourceId, text: `Already in Resources as v${j.version} (${monthName(j.period)}). Nothing new was stored.` };
      else if (j.unchanged) next = { step: "done", versionId: j.versionId, text: `${file.name} is the same as version ${j.version}; nothing new.` };
      else if (!j.needsValues) next = { step: "done", versionId: j.versionId, text: `Saved ${file.name} as version ${j.version}.${j.problem ? ` ${j.problem}` : ""}` };
      else {
        await readValues(j.versionId, file.name, `Saved as version ${j.version}. `);
        return { step: "done", versionId: j.versionId, text: "" };
      }
      setState(next);
      return next;
    },
    [periodId, onChanged, readValues],
  );
  return { state, run, readValues, busy: state.step === "upload" || state.step === "read" };
}

export function ImportStatus({ state }: { state: ImportState }) {
  if (state.step === "idle") return null;
  if (state.step === "upload" || state.step === "read")
    return (
      <p role="status" className="flex items-start gap-2 rounded-md bg-surface-2 px-3 py-2 text-xs text-ink">
        <Loader2 size={13} className="mt-0.5 shrink-0 animate-spin" aria-hidden />
        {state.step === "upload" ? `Checking and uploading ${state.name}, then making its Markdown…` : `Claude is reading the values in ${state.name}. This takes about a minute.`}
      </p>
    );
  return (
    <p role={state.step === "error" ? "alert" : "status"} className={cn("rounded-md px-3 py-2 text-xs text-ink", state.step === "error" ? "bg-risk-soft" : state.step === "duplicate" ? "bg-warn-soft" : "bg-surface-2")}>
      {state.text}
    </p>
  );
}

/** A drop zone (or click to browse) for one file. */
export function DropZone({ onFile, disabled, label = "Drop a file here, or browse", compact = false }: { onFile: (f: File) => void; disabled: boolean; label?: string; compact?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const f = e.dataTransfer.files?.[0];
        if (f && !disabled) onFile(f);
      }}
    >
      <button
        type="button"
        disabled={disabled}
        onClick={() => input.current?.click()}
        className={cn(
          "flex w-full flex-col items-center gap-1.5 rounded-lg border border-dashed text-center transition-colors disabled:opacity-60",
          compact ? "px-3 py-3" : "px-4 py-5",
          over ? "border-navy bg-navy/5" : "border-border-strong bg-bg hover:border-navy",
        )}
      >
        <UploadCloud size={compact ? 16 : 20} className="text-ink-muted" aria-hidden />
        <span className="text-xs font-semibold text-ink">{label}</span>
        <span className="text-micro text-ink-faint">PDF, HTML, PowerPoint, Markdown, CSV or text · up to 25 MB</span>
      </button>
      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) onFile(f);
        }}
      />
    </div>
  );
}
