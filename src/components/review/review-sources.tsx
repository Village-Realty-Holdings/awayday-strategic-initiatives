import type { ReviewSourceEntry } from "@/lib/review-data";
import type { SoWhat } from "@/lib/review-model";
import { SoWhatList, soWhatItems } from "./so-whats";

/** "Sources: S1 Finance pack · S3 M&A update" under a section, each linking to its entry in Sources. */
export function CitedSources({ keys, sources }: { keys: readonly string[] | undefined; sources: readonly ReviewSourceEntry[] }) {
  if (!keys || keys.length === 0) return null;
  const byKey = new Map(sources.map((s) => [s.key, s]));
  return (
    <p className="mt-2 text-note text-ink-faint" data-cited-sources>
      Sources:{" "}
      {keys.map((key, index) => (
        <span key={key}>
          {index > 0 && " · "}
          <a href={`#source-${key}`} className="underline decoration-dotted underline-offset-2 hover:text-ink">
            {key} {byKey.get(key)?.title ?? ""}
          </a>
        </span>
      ))}
    </p>
  );
}

const KIND_LABEL: Record<string, string> = { link: "Link", sharepoint: "SharePoint", r2: "File", app: "In the app", note: "Note" };

/**
 * The month's brief sources and data notes, inside the page's Sources card. An
 * uploaded file ("r2") downloads through a route only editors and admins may
 * use, so for anyone else it is listed by title without a link.
 */
export function BriefSources({ sources, notes, canDownload = false }: { sources: readonly ReviewSourceEntry[]; notes: readonly SoWhat[]; canDownload?: boolean }) {
  if (sources.length === 0 && notes.length === 0) return null;
  return (
    <div className="mb-4 flex flex-col gap-4">
      {sources.length > 0 && (
        <ol className="space-y-1.5 text-xs text-ink-muted" aria-label="Review sources">
          {sources.map((s) => (
            <li key={s.key} id={`source-${s.key}`} className="scroll-mt-24">
              <span className="font-semibold text-ink">{s.key}</span>{" "}
              {s.href && (s.kind !== "r2" || canDownload) ? (
                <a href={s.href} className="text-ink underline" {...(s.kind === "r2" ? {} : { target: "_blank", rel: "noopener noreferrer" })}>
                  {s.title}
                </a>
              ) : (
                <span className="text-ink">{s.title}</span>
              )}
              <span className="text-ink-faint">
                {" "}
                · {KIND_LABEL[s.kind] ?? s.kind}
                {s.kind === "app" && s.location ? ` (${s.location})` : ""}
                {s.kind === "note" && s.location ? `: ${s.location}` : ""}
                {s.retrieved ? ` · retrieved ${s.retrieved}` : ""}
              </span>
              {s.covers && <span className="block text-ink-faint">{s.covers}</span>}
            </li>
          ))}
        </ol>
      )}
      {notes.length > 0 && (
        <div data-data-notes>
          <p className="mb-1 text-xs font-semibold text-ink">Data notes</p>
          <SoWhatList items={soWhatItems([...notes])} />
        </div>
      )}
    </div>
  );
}
