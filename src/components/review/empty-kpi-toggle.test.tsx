import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { EmptyKpiToggle } from "./empty-kpi-toggle";
import { ComparisonTable, ExecSummary } from "./report-sections";
import { PillarScorecardDetails } from "./pillar-scorecard";
import { DataTable } from "./data-table";
import type { ExecCard, PillarScorecard, ReportTableRow } from "@/lib/review-report";

const none = { value: null, display: null, against: null };
const some = { value: 1, display: "1", against: null };
const row = (id: string, actual: typeof none | typeof some, budget: typeof none | typeof some = none) =>
  ({ id, metricKey: id, label: id, kind: "number", monthActual: actual, monthVsBudget: budget, monthVsPriorYear: none, ytdActual: none, ytdVsBudget: none, ytdVsPriorYear: none, target: null, directionKey: id }) as unknown as ReportTableRow;
const tagged = (html: string, text: string) => {
  const at = html.indexOf(text);
  expect(at, text).toBeGreaterThanOrEqual(0);
  return html.slice(html.lastIndexOf("<tr", at), at).includes("data-empty-kpi");
};

describe("hide empty KPIs", () => {
  it("starts off, as a pressed-state button", () => {
    const html = renderToStaticMarkup(<EmptyKpiToggle />);
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain("Hide empty KPIs");
  });

  it("marks only rows and groups with no actual", () => {
    const html = renderToStaticMarkup(
      <ComparisonTable
        monthName="October"
        groups={[
          { id: "a", label: "Group A", rows: [row("Filled", some), row("Blank", none)] },
          { id: "b", label: "Group B", rows: [row("BlankToo", none, some)] },
        ]}
      />,
    );
    expect(["Group A", "Filled", "Blank<", "Group B", "BlankToo"].map((t) => tagged(html, `>${t}`))).toEqual([false, false, true, true, true]);
  });

  it("marks summary rows, headline cards and scorecard rows with no value", () => {
    const table = renderToStaticMarkup(<DataTable columns={[{ key: "n", label: "Name" }]} rows={[{ id: "1", cells: { n: "Kept" } }, { id: "2", empty: true, cells: { n: "Gone" } }]} />);
    expect([tagged(table, "Kept"), tagged(table, "Gone")]).toEqual([false, true]);

    const card = (id: string, value: string | null) => ({ id, title: id, scopeLabel: "", value, delta: none, deltaLabel: "", expected: "", basisLabel: "Month", metricName: null }) as unknown as ExecCard;
    const cards = renderToStaticMarkup(<ExecSummary cards={[card("k", "$1"), card("e", null)]} monthName="October" />);
    expect(cards.match(/data-empty-kpi/g)).toHaveLength(1);

    const score = (id: string, value: string | null) => ({ id, label: id, value, basisLabel: "", scopeLabel: "", delta: none, deltaLabel: "", target: null, status: "no_data", statusReason: "no-target", expectedOnly: false });
    const sc = (rows: unknown[]) => ({ rows, expectedMissing: 0, loaded: 1, missingValue: 0, scopeLabels: [], totalMetrics: 2 }) as unknown as PillarScorecard;
    const part = renderToStaticMarkup(<PillarScorecardDetails scorecard={sc([score("Has", "1"), score("Lacks", null)])} monthName="October" />);
    expect([tagged(part, "Has"), tagged(part, "Lacks")]).toEqual([false, true]);
    expect(part).not.toContain('<details data-empty-kpi');
    expect(renderToStaticMarkup(<PillarScorecardDetails scorecard={sc([score("Lacks", null)])} monthName="October" />)).toContain("<details data-empty-kpi");
  });
});
