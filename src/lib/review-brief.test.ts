import { describe, expect, it } from "vitest";
import { figureColumn, formatDiagnostics, lintReviewBrief, parseFigure } from "./review-brief";

// The review brief linter. Synthetic text only; no reviewed figure is used.

const VALID = `---
period: 2026-10
prepared_by: Strategy
data_as_of: 2026-11-16
---

# Sources
- [S1] Finance results pack
  sharepoint: https://example.sharepoint.com/sites/fin/results.xlsx
  retrieved: 2026-11-16
  covers: P&L, KPIs
- [S2] Board pre-read
  r2: review-sources/2026-10/pre-read.pdf
- [S3] SI import
  app: import-run:abc123

# Reading
sources: S1
- **Weather.** A storm hit two regions.

# Summary
sources: S1
- **Revenue beat budget.** Fees held it up. {tone: positive}

# Pillar M&A
status: Ahead · deal count short
sources: S2, S3
figures: Finance reported
| Metric | Key | Oct | Oct budget | YTD | YTD PY | TTM |
|---|---|---|---|---|---|---|
| Deals closed | deals_closed | 1 | — | 21 | 15 | 30 |
| Acquired EBITDA | acquired_ebitda | $0.3M |  | $34.8M | | |
- **One close.** A tuck-in closed.
  It took 95 days.

# Data notes
- **Final vs draft.** This page uses the final figures.
`;

const rules = (text: string) => lintReviewBrief(text).diagnostics.map((d) => `${d.severity}:${d.rule}`);

describe("lintReviewBrief", () => {
  it("accepts a well-formed brief and reads every part", () => {
    const { ok, brief, diagnostics } = lintReviewBrief(VALID);
    expect(diagnostics).toEqual([]);
    expect(ok).toBe(true);
    expect(brief).toMatchObject({ period: "2026-10", preparedBy: "Strategy", dataAsOf: "2026-11-16" });
    expect(brief.sources?.map((s) => [s.key, s.kind])).toEqual([["S1", "sharepoint"], ["S2", "r2"], ["S3", "app"]]);
    const area = brief.sections.find((s) => s.kind === "AREA")!;
    expect(area).toMatchObject({ areaKind: "PILLAR", areaCode: "M&A", status: "Ahead · deal count short", sourceKeys: ["S2", "S3"] });
    expect(area.items).toMatchObject([{ headline: "One close.", body: "A tuck-in closed. It took 95 days.", tone: null }]);
    expect(VALID.split("\n")[area.items[0].line - 1]).toBe("- **One close.** A tuck-in closed.");
    expect(area.tables[0].population).toBe("Finance reported");
    const deals = area.tables[0].rows[0];
    expect(deals.cells.map((c) => [c.column.timeBasis, c.column.comparisonBasis, c.parsed.value])).toEqual([
      ["MONTHLY", "ACTUAL", 1],
      ["YTD", "ACTUAL", 21],
      ["YTD", "PRIOR_YEAR", 15],
      ["LTM", "ACTUAL", 30],
    ]);
    expect(area.tables[0].rows[1].cells.map((c) => c.parsed)).toEqual([{ value: 300000, unit: "usd" }, { value: 34800000, unit: "usd" }]);
    expect(brief.sections.find((s) => s.kind === "SUMMARY")!.items[0].tone).toBe("POSITIVE");
  });

  it("refuses HTML anywhere", () => {
    expect(rules(VALID.replace("A storm hit two regions.", "A <b>storm</b>."))).toContain("error:no-html");
    expect(rules(VALID.replace("A storm hit two regions.", "<script>alert(1)</script>"))).toContain("error:no-html");
    // A less-than sign in prose is not HTML.
    expect(rules(VALID.replace("A storm hit two regions.", "Churn stayed < 12% and <11% stretch."))).not.toContain("error:no-html");
    // A tag split across the lines of one item (they are joined when stored), and a tag written with numeric entities.
    expect(rules(VALID.replace("A storm hit two regions.", "A storm <img src=x\n  onerror=alert(1)> hit."))).toContain("error:no-html");
    expect(rules(VALID.replace("A storm hit two regions.", "&#60;script&#62;alert(1)&#60;/script&#62; and &#x3C;b&#x3E;"))).toContain("error:no-html");
    // Two comparisons on two lines are not a tag.
    expect(rules(VALID.replace("A storm hit two regions.", "Churn stayed < 12%\n  and margin > 30%."))).not.toContain("error:no-html");
  });

  it("requires front matter with a month", () => {
    expect(rules(VALID.replace("period: 2026-10\n", ""))).toContain("error:period");
    expect(rules(VALID.replace("period: 2026-10", "period: October"))).toContain("error:period");
    expect(rules(VALID.replace("data_as_of: 2026-11-16", "data_as_of: 2026-02-30"))).toContain("error:day");
    expect(rules(VALID.replace("prepared_by", "author"))).toContain("error:front-matter-key");
    expect(rules(VALID.replace(/^---\n/, ""))).toContain("error:front-matter");
  });

  it("names unknown sections and duplicate ones", () => {
    expect(rules(VALID.replace("# Summary", "# Highlights"))).toContain("error:heading-unknown");
    expect(rules(VALID.replace("# Summary", "## Summary"))).toContain("error:heading-level");
    expect(rules(`${VALID}\n# Summary\n- **Again.** x\n`)).toContain("error:section-duplicate");
  });

  it("checks source keys, locations and citations", () => {
    expect(rules(VALID.replace("sources: S2, S3", "sources: S2, S9"))).toContain("error:source-undefined");
    expect(rules(VALID.replace("sharepoint: https://example.sharepoint.com", "sharepoint: https://example.com"))).toContain("error:source-location");
    expect(rules(VALID.replace("sharepoint: https://", "sharepoint: http://"))).toContain("error:source-location");
    expect(rules(VALID.replace("r2: review-sources/2026-10/pre-read.pdf", "r2: ../secrets.txt"))).toContain("error:source-location");
    expect(rules(VALID.replace("app: import-run:abc123", "app: drop table"))).toContain("error:source-location");
    // A title alone is still a source: a note with no location, with a warning.
    expect(rules(VALID.replace("  app: import-run:abc123\n", ""))).toContain("warning:source-no-location");
    expect(rules(VALID.replace("app: import-run:abc123", "note: a person's spreadsheet"))).toContain("warning:source-no-location");
    expect(rules(VALID.replace("sources: S2, S3", "sources: S2"))).toContain("warning:source-uncited");
    expect(rules(VALID.replace("  retrieved: 2026-11-16\n", "  link: https://example.com/x\n"))).toContain("error:source-location");
  });

  it("checks statuses, tones and items", () => {
    expect(rules(VALID.replace("status: Ahead · deal count short", "status: Great"))).toContain("error:status-word");
    expect(rules(VALID.replace("status: Ahead · deal count short", "status: calculated"))).not.toContain("error:status-word");
    expect(rules(VALID.replace("# Reading\n", "# Reading\nstatus: Ahead\n"))).toContain("error:status-placement");
    expect(rules(VALID.replace("{tone: positive}", "{tone: great}"))).toContain("error:item-tone");
    // No bold needed: the first sentence becomes the lead.
    const plain = lintReviewBrief(VALID.replace("- **Weather.** A storm", "- Weather. A storm"));
    expect(plain.diagnostics).toEqual([]);
    expect(plain.brief.sections[0].items[0]).toMatchObject({ headline: "Weather.", body: "A storm hit two regions." });
    expect(rules(VALID.replace("A storm hit", "A **storm** hit"))).toContain("error:item-markdown");
    expect(rules(VALID.replace("- **Weather.** A storm hit two regions.", `- **${"x".repeat(201)}** body`))).toContain("error:item-length");
    expect(rules(VALID.replace("# Data notes", "Loose words\n# Data notes"))).toContain("error:loose-text");
  });

  it("accepts the simplest brief: period, one-line sources, plain items", () => {
    const simplest = `---
period: 2026-10
---

# Sources
- [S1] Finance results pack https://contoso.sharepoint.com/sites/fin/oct.xlsx
- [S2] Board pre-read — https://example.com/pre-read
- [S3] Pre-read file review-sources/2026-10/pre-read.pdf
- [S4] October import import-run:abc123
- [S5] DOMO reviews, queried 16 Nov

# Summary
sources: S1, S2, S3, S4, S5
- Shop NOI missed budget. The hurricane took $0.5M.
`;
    const { ok, brief, diagnostics } = lintReviewBrief(simplest);
    expect(ok).toBe(true);
    expect(diagnostics.map((d) => `${d.severity}:${d.rule}`)).toEqual(["warning:source-no-location"]);
    expect(brief.sources?.map((s) => [s.key, s.kind, s.location, s.title])).toEqual([
      ["S1", "sharepoint", "https://contoso.sharepoint.com/sites/fin/oct.xlsx", "Finance results pack"],
      ["S2", "link", "https://example.com/pre-read", "Board pre-read"],
      ["S3", "r2", "review-sources/2026-10/pre-read.pdf", "Pre-read file"],
      ["S4", "app", "import-run:abc123", "October import"],
      ["S5", "note", null, "DOMO reviews, queried 16 Nov"],
    ]);
    // An inline location is checked like a field: http and path tricks are refused.
    expect(rules(simplest.replace("https://example.com/pre-read", "review-sources/../x"))).toContain("error:source-location");
  });

  it("checks figure tables", () => {
    expect(rules(VALID.replace("figures: Finance reported\n", ""))).toContain("error:table-no-population");
    expect(rules(VALID.replace("| Oct budget |", "| 2026 goal |"))).toContain("error:table-column");
    expect(rules(VALID.replace("| Metric | Key |", "| Metric | Name |"))).toContain("error:table-key-column");
    expect(rules(VALID.replace("| 1 | — | 21 |", "| 3.9x / 3.5x | — | 21 |"))).toContain("error:figure-value");
    expect(rules(VALID.replace("| 1 | — | 21 |", "| 10 · $8.8M | — | 21 |"))).toContain("error:figure-value");
    expect(rules(VALID.replace("| deals_closed |", "| Deals Closed! |"))).toContain("error:figure-key");
    // Stored keys use capitals, colons and &.
    expect(rules(VALID.replace("| deals_closed |", "| FY27:M&A |"))).not.toContain("error:figure-key");
    expect(rules(VALID.replace("| 30 |\n", "| 30 | 9 |\n"))).toContain("error:table-row-width");
    expect(rules(VALID.replace("|---|---|---|---|---|---|---|\n", ""))).toContain("error:table-separator");
    expect(rules(VALID.replace("figures: Finance reported", "figures: Finance reported\n").replace("# Pillar M&A\n", "# Pillar M&A\n"))).toEqual([]);
  });

  it("formats diagnostics with the file, line, rule and fix", () => {
    const { diagnostics } = lintReviewBrief(VALID.replace("# Summary", "# Highlights"));
    expect(formatDiagnostics(diagnostics, "oct.md")).toMatch(/^oct\.md:\d+: error \[heading-unknown\] Unknown section "# Highlights"\.\n {4}fix: Sections are:/);
  });
});

describe("parseFigure", () => {
  it("reads one figure in base units", () => {
    expect(parseFigure("$34.8M")).toEqual({ value: 34800000, unit: "usd" });
    expect(parseFigure("−$1.2M")).toEqual({ value: -1200000, unit: "usd" });
    expect(parseFigure("(17.0)")).toEqual({ value: -17, unit: "number" });
    expect(parseFigure("$7,306")).toEqual({ value: 7306, unit: "usd" });
    expect(parseFigure("12.4%")).toEqual({ value: 12.4, unit: "percent" });
    expect(parseFigure("+0.5 pt")).toEqual({ value: 0.5, unit: "points" });
    expect(parseFigure("−1.0 pt")).toEqual({ value: -1, unit: "points" });
    expect(parseFigure("3,340")).toEqual({ value: 3340, unit: "number" });
    expect(parseFigure("9.0x")).toEqual({ value: 9, unit: "multiple" });
  });

  it("refuses anything that is not exactly one figure", () => {
    for (const text of ["", "TBD", "3.9x / 3.5x", "10 · $8.8M", "$5%", "1,868 LTM", "4.65 (4.70 stretch)", "+-3"]) expect(parseFigure(text)).toBeNull();
  });
});

describe("figureColumn", () => {
  it("reads the month, YTD, TTM and As of columns with their bases", () => {
    expect(figureColumn("Oct", "2026-10")).toMatchObject({ timeBasis: "MONTHLY", comparisonBasis: "ACTUAL" });
    expect(figureColumn("October budget", "2026-10")).toMatchObject({ timeBasis: "MONTHLY", comparisonBasis: "BUDGET" });
    expect(figureColumn("Oct PY", "2026-10")).toMatchObject({ timeBasis: "MONTHLY", comparisonBasis: "PRIOR_YEAR" });
    expect(figureColumn("YTD budget", "2026-10")).toMatchObject({ timeBasis: "YTD", comparisonBasis: "BUDGET" });
    expect(figureColumn("TTM", "2026-10")).toMatchObject({ timeBasis: "LTM", comparisonBasis: "ACTUAL" });
    expect(figureColumn("As of", "2026-10")).toMatchObject({ timeBasis: "POINT_IN_TIME", comparisonBasis: "ACTUAL" });
  });

  it("refuses another month, goals and variances", () => {
    expect(figureColumn("Sep", "2026-10")).toBeNull();
    expect(figureColumn("2026 goal", "2026-10")).toBeNull();
    expect(figureColumn("vs Bud", "2026-10")).toBeNull();
  });
});
