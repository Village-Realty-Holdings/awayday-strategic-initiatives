// A citation badge (S1, S2…) next to a value or reference: the tooltip names the
// file, a click opens it (the download, or the source's Markdown view). A
// reference with no file is a muted "no file" badge. Server-rendered; no HTML
// from any source is ever rendered here.

export type BadgeTarget = { key: string; title: string; fileName?: string | null; href?: string | null; detail?: string | null };

export function SourceBadge({ target }: { target: BadgeTarget }) {
  const tip = [target.title, target.fileName ? `File: ${target.fileName}` : "No file", target.detail].filter(Boolean).join("\n");
  if (!target.href) {
    return (
      <span title={tip} className="inline-flex items-center gap-1 rounded border border-dashed border-border px-1.5 py-0.5 font-mono text-micro text-ink-faint">
        {target.key}
        <span className="font-sans">no file</span>
      </span>
    );
  }
  const external = target.href.startsWith("https://");
  return (
    <a
      href={target.href}
      title={tip}
      className="inline-flex items-center rounded border border-navy/30 bg-navy/5 px-1.5 py-0.5 font-mono text-micro text-navy-deep no-underline hover:bg-navy/10"
      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
    >
      {target.key}
    </a>
  );
}
