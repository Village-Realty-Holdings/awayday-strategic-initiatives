import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/session";
import { PAGE_FRAME, PageHeader } from "@/components/shell/page-header";
import { UploadDeckForm } from "./upload-deck-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "Charter decks — Awayday" };

const SECTION = "rounded-xl border border-border bg-surface p-5";
const STATUS: Record<string, string> = { DRAFT: "In review", APPLIED: "Applied", DISCARDED: "Discarded" };

export default async function DecksPage() {
  await requireAdmin();
  const decks = await prisma.deckExtraction.findMany({
    orderBy: { createdAt: "desc" },
    take: 50,
    select: { id: true, fileName: true, status: true, createdBy: true, createdAt: true, appliedAt: true, planCode: true, link: true, _count: { select: { items: { where: { status: { in: ["DIFF", "NEW", "RETIRE"] }, decision: null } } } } },
  });
  return (
    <div className={PAGE_FRAME}>
      <PageHeader
        back={{ href: "/admin", label: "Admin" }}
        title="Charter decks"
        description="Upload the charter deck (.pptx). The app reads its slides (no AI), shows where each value would go in the plan next to what is stored now, and writes only the values an admin approves, when an admin clicks Apply."
      />
      <div className="mt-5 flex flex-col gap-6">
        <section className={SECTION} aria-labelledby="upload-title">
          <h2 id="upload-title" className="mb-3 text-sm font-semibold text-ink">
            Upload a deck
          </h2>
          <UploadDeckForm />
        </section>
        <section className={SECTION} aria-labelledby="decks-title">
          <h2 id="decks-title" className="mb-3 text-sm font-semibold text-ink">
            Decks · {decks.length}
          </h2>
          {decks.length === 0 ? (
            <p className="text-sm text-ink-muted">No deck has been uploaded yet.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-border text-sm">
              {decks.map((d) => (
                <li key={d.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2">
                  <Link href={`/admin/decks/${d.id}`} className="font-medium text-navy-deep underline">
                    {d.fileName}
                  </Link>
                  <span className="rounded-full bg-surface-2 px-2 py-0.5 text-micro text-ink-muted">{STATUS[d.status] ?? d.status}</span>
                  {d.status === "DRAFT" && <span className="text-xs text-ink-muted">{d._count.items} waiting for a decision</span>}
                  <span className="text-xs text-ink-faint">
                    plan {d.planCode} · uploaded by {d.createdBy ?? "?"} on {d.createdAt.toISOString().slice(0, 10)}
                    {d.appliedAt ? ` · applied ${d.appliedAt.toISOString().slice(0, 10)}` : ""}
                    {d.link ? " · SharePoint reference" : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
