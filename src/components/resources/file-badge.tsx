import { UserCheck, AppImports, FileCsv, FileDoc, FileHtml, FileMarkdown, FilePdf, FileSheet, FileSlides, FileText, FileTxt, type AppIcon } from "@/components/icons";
import { cn } from "@/lib/utils";
import type { SourceKind } from "@/lib/review-resources";

// A Resource's file-type badge: an icon and a short label, toned by type.

const KIND: Record<SourceKind, { icon: AppIcon; label: string; tone: string }> = {
  pdf: { icon: FilePdf, label: "PDF", tone: "bg-risk-soft text-risk" },
  html: { icon: FileHtml, label: "HTML", tone: "bg-warn-soft text-warn" },
  pptx: { icon: FileSlides, label: "Slides", tone: "bg-gold/15 text-gold-deep" },
  xlsx: { icon: FileSheet, label: "Excel", tone: "bg-ok-soft text-ok" },
  docx: { icon: FileDoc, label: "Word", tone: "bg-navy/10 text-navy" },
  csv: { icon: FileCsv, label: "CSV", tone: "bg-ok-soft text-ok" },
  md: { icon: FileMarkdown, label: "Markdown", tone: "bg-surface-2 text-ink-muted" },
  text: { icon: FileTxt, label: "Text", tone: "bg-surface-2 text-ink-muted" },
  app: { icon: AppImports, label: "SI App", tone: "bg-teal/15 text-teal" },
  manual: { icon: UserCheck, label: "Manual", tone: "bg-navy/10 text-navy" },
};

export function FileBadge({ kind, size = "md" }: { kind: SourceKind; size?: "md" | "lg" }) {
  const k = KIND[kind] ?? { icon: FileText, label: kind.toUpperCase(), tone: "bg-surface-2 text-ink-muted" };
  const Icon = k.icon;
  return (
    <span
      title={k.label}
      className={cn("inline-flex shrink-0 flex-col items-center justify-center gap-0.5 rounded-md font-semibold", k.tone, size === "lg" ? "h-14 w-14 text-micro" : "h-10 w-10 text-[0.55rem]")}
    >
      <Icon size={size === "lg" ? 22 : 16} aria-hidden />
      <span className="leading-none">{k.label}</span>
    </span>
  );
}
