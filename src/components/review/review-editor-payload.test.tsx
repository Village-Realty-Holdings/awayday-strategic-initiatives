import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ReviewEditor } from "./review-editor";
import type { SoWhat } from "@/lib/review-model";

// Saving the month replaces every scope the month offers (saveReview deletes
// them all, then writes what it is sent). So the editor must send every scope it
// offers, the reading notes included, or saving the month would delete them.

const note = (id: string, headline: string, body: string): SoWhat => ({ id, headline, body, tone: null });

function payload(props: Partial<Parameters<typeof ReviewEditor>[0]> = {}) {
  const html = renderToStaticMarkup(
    <ReviewEditor
      periodId="2026-10"
      periodLabel="October 2026"
      status="DRAFT"
      stored
      preparedBy="Strategy"
      meetingDate={null}
      updatesDueDate={null}
      dataAsOf={null}
      observedAsOf={null}
      reading={[note("r1", "Storm", "hit the coast."), note("r2", "Restated:", "September restated.")]}
      summary={[note("s1", "Summary item", "")]}
      financials={[]}
      areas={[]}
      updated={{ done: 0, total: 0 }}
      {...props}
    />,
  );
  const value = html.match(/name="soWhats" value="([^"]*)"/)?.[1] ?? "[]";
  return JSON.parse(value.replace(/&quot;/g, '"').replace(/&amp;/g, "&")) as { scope: string; headline: string; body: string }[];
}

describe("month editor payload", () => {
  it("sends the reading notes with the other scopes, in order", () => {
    const rows = payload();
    expect(rows.filter((r) => r.scope === "READING").map((r) => r.headline)).toEqual(["Storm", "Restated:"]);
    expect(rows.some((r) => r.scope === "SUMMARY")).toBe(true);
  });

  it("sends no reading notes when the plan reserves the READING code for an area", () => {
    expect(payload({ readingOpen: false }).some((r) => r.scope === "READING")).toBe(false);
  });
});
