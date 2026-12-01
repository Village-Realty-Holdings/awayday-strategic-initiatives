"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** Upload a charter deck to /api/decks (up to 25 MB), then open its review. */
export function UploadDeckForm() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        const data = new FormData(e.currentTarget);
        start(async () => {
          try {
            const res = await fetch("/api/decks", { method: "POST", body: data, credentials: "same-origin" });
            const body = (await res.json().catch(() => null)) as { ok?: boolean; id?: string; error?: string } | null;
            if (!res.ok || !body?.ok || !body.id) {
              setError(body?.error ?? `Upload failed (${res.status}).`);
              return;
            }
            router.push(`/admin/decks/${body.id}`);
          } catch {
            setError("Upload failed. Check the connection and try again.");
          }
        });
      }}
    >
      <label className="flex flex-col gap-1 text-xs text-ink-muted">
        Charter deck (.pptx, up to 25 MB)
        <input name="file" type="file" accept=".pptx" required className="text-sm text-ink" />
      </label>
      <label className="flex flex-col gap-1 text-xs text-ink-muted">
        SharePoint link to the deck (optional). With a link, the link is kept as the deck&apos;s reference and the file is not stored.
        <Input name="link" type="url" inputMode="url" placeholder="https://…sharepoint.com/…" className="text-sm" />
      </label>
      {error && (
        <p role="alert" className="rounded-lg border border-risk/40 bg-risk-soft px-3.5 py-2.5 text-sm text-ink">
          {error}
        </p>
      )}
      <div>
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? "Reading the deck…" : "Upload and read"}
        </Button>
      </div>
    </form>
  );
}
