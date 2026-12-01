"use client";

import { useActionState, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SubmitButton } from "@/components/ui/submit-button";
import { detachSourceAction, setSourceLinkAction } from "./actions";

const ACCEPT = ".pdf,.xlsx,.xlsb,.xls,.pptx,.docx,.csv,.txt,.md,.png,.jpg,.jpeg";

/**
 * Attach the real document to a review source: upload a file (sent to
 * /api/review-sources, up to 25 MB) or paste a SharePoint link. Admins only;
 * the server checks that again.
 */
export function SourceAttach({ period, sourceKey, attached }: { period: string; sourceKey: string; attached: boolean }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const [uploading, startUpload] = useTransition();
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [linkState, linkAction] = useActionState(setSourceLinkAction, null);
  const [removeState, removeAction] = useActionState(detachSourceAction, null);

  async function upload(form: HTMLFormElement) {
    setUploadError(null);
    const data = new FormData(form);
    startUpload(async () => {
      try {
        const res = await fetch("/api/review-sources", { method: "POST", body: data, credentials: "same-origin" });
        const body = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
        if (!res.ok || !body?.ok) {
          setUploadError(body?.error ?? `Upload failed (${res.status}).`);
          return;
        }
        setOpen(false);
        router.refresh();
      } catch {
        setUploadError("Upload failed. Check the connection and try again.");
      }
    });
  }

  if (!open) {
    return (
      <Button type="button" variant="outline" size="xs" onClick={() => setOpen(true)} aria-label={`${attached ? "Replace" : "Attach"} the document for ${sourceKey}`}>
        {attached ? "Replace" : "Attach"}
      </Button>
    );
  }

  return (
    <div className="mt-2 flex basis-full flex-col gap-3 rounded-lg border border-border bg-surface-2/50 p-3" data-source-attach={sourceKey}>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void upload(e.currentTarget);
        }}
      >
        <input type="hidden" name="period" value={period} />
        <input type="hidden" name="key" value={sourceKey} />
        <label className="text-xs text-ink-muted" htmlFor={`file-${sourceKey}`}>
          Upload the file
        </label>
        <input id={`file-${sourceKey}`} name="file" type="file" accept={ACCEPT} required className="text-xs" />
        <Button type="submit" size="xs" disabled={uploading}>
          {uploading ? "Uploading…" : "Upload"}
        </Button>
        <span className="basis-full text-micro text-ink-faint">PDF, Excel, PowerPoint, Word, CSV, text or an image, up to 25 MB. Stored privately; downloads need sign-in.</span>
      </form>
      {uploadError && (
        <p role="alert" className="text-xs text-risk">
          {uploadError}
        </p>
      )}
      <form action={linkAction} className="flex flex-wrap items-center gap-2">
        <input type="hidden" name="period" value={period} />
        <input type="hidden" name="key" value={sourceKey} />
        <label className="text-xs text-ink-muted" htmlFor={`url-${sourceKey}`}>
          or paste a SharePoint link
        </label>
        <Input id={`url-${sourceKey}`} name="url" type="url" inputMode="url" required placeholder="https://…sharepoint.com/…" className="min-w-0 flex-1 text-xs" />
        <SubmitButton size="xs">Save link</SubmitButton>
      </form>
      {linkState?.error && (
        <p role="alert" className="text-xs text-risk">
          {linkState.error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {attached && (
          <form action={removeAction}>
            <input type="hidden" name="period" value={period} />
            <input type="hidden" name="key" value={sourceKey} />
            <SubmitButton size="xs" variant="destructive">
              Remove file or link
            </SubmitButton>
          </form>
        )}
        <Button type="button" variant="ghost" size="xs" onClick={() => setOpen(false)}>
          Cancel
        </Button>
        {removeState?.error && (
          <p role="alert" className="text-xs text-risk">
            {removeState.error}
          </p>
        )}
      </div>
    </div>
  );
}
