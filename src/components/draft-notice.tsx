import Link from "next/link";
import { cn } from "@/lib/utils";

/** "2 unpublished draft changes", on the live pages, linking to the plan draft. */
export function DraftNotice({ planCode, count, si, className }: { planCode: string; count: number; si?: string; className?: string }) {
  if (count === 0) return null;
  return (
    <p className={cn("text-xs text-ink-muted", className)} data-draft-notice={count}>
      <Link href={si ? `/plan/draft/changes?si=${encodeURIComponent(si)}` : "/plan/draft"} className="font-medium text-navy-deep underline-offset-2 hover:underline">
        {count} unpublished draft change{count === 1 ? "" : "s"}
      </Link>{" "}
      in the {planCode} draft. This page shows the published values.
    </p>
  );
}
