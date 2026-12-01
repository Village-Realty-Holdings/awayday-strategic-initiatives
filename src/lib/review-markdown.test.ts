import { describe, expect, it } from "vitest";
import { diffMarkdown, lineDiff, reviewMarkdown } from "./review-markdown";

describe("review Markdown and diff", () => {
  it("writes the stored review as Markdown, values bold, markup in data escaped", () => {
    const md = reviewMarkdown({
      period: "2026-10",
      details: { preparedBy: "Strategy", dataAsOf: "2026-11-16", meetingDate: null },
      sections: [{ scope: "SUMMARY", heading: "Summary", status: null, items: [{ headline: "NOI <b>missed</b>", body: "a|b", tone: "NEGATIVE" }], citations: ["S1"] }],
      figures: [{ group: "M&A", label: "Acquired EBITDA", column: "YTD", population: "Base Business", value: "$34.8M", source: "Finance pack" }],
    });
    expect(md).toContain("## Summary\nSources: S1");
    expect(md).toContain("- [NEGATIVE] **NOI \\<b\\>missed\\</b\\>** a\\|b");
    expect(md).toContain("| Acquired EBITDA | YTD | Base Business | **$34.8M** | Finance pack |");
  });

  it("diffs by line, pairing a removed line with the next added one as changed", () => {
    const d = lineDiff("a\nb\nc", "a\nB\nc\nd");
    expect(d.lines.map((l) => l.kind)).toEqual(["same", "changed", "same", "added"]);
    expect(diffMarkdown("T", d)).toContain("1 added · 0 removed · 1 changed");
    expect(diffMarkdown("T", d)).toContain("- b\n+ B");
  });

  it("caps very long inputs instead of running out of memory", () => {
    const long = Array.from({ length: 3000 }, (_, i) => `l${i}`).join("\n");
    expect(lineDiff(long, long).truncated).toBe(true);
  });
});
