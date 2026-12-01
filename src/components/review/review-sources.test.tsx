import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { sourceHref, type ReviewSourceEntry } from "@/lib/review-data";
import { BriefSources, CitedSources } from "./review-sources";

const source = (overrides: Partial<ReviewSourceEntry>): ReviewSourceEntry => ({ key: "S1", title: "Finance pack", kind: "link", location: "https://example.com/a", href: "https://example.com/a", retrieved: null, covers: null, ...overrides });

describe("sourceHref", () => {
  const files = new Map([["review-sources/2026-10/x-pack.pdf", "file-1"]]);
  it("opens https links and uploaded files through the guarded route only", () => {
    expect(sourceHref("link", "https://example.com/a", files)).toBe("https://example.com/a");
    expect(sourceHref("sharepoint", "https://t.sharepoint.com/s/x", files)).toBe("https://t.sharepoint.com/s/x");
    expect(sourceHref("r2", "review-sources/2026-10/x-pack.pdf", files)).toBe("/api/review-sources/file-1");
  });
  it("never links anything else", () => {
    expect(sourceHref("link", "javascript:alert(1)", files)).toBeNull();
    expect(sourceHref("link", "http://example.com", files)).toBeNull();
    expect(sourceHref("r2", "review-sources/2026-10/missing.pdf", files)).toBeNull();
    expect(sourceHref("app", "import-run:abc", files)).toBeNull();
    expect(sourceHref("note", "a spreadsheet", files)).toBeNull();
  });
});

describe("review sources on the page", () => {
  it("lists a section's cited sources, linked to their entries", () => {
    const html = renderToStaticMarkup(<CitedSources keys={["S1", "S2"]} sources={[source({}), source({ key: "S2", title: "M&A update" })]} />);
    expect(html).toContain('href="#source-S1"');
    expect(html).toContain("S2 M&amp;A update");
    expect(renderToStaticMarkup(<CitedSources keys={[]} sources={[]} />)).toBe("");
  });

  it("lists the month's sources and data notes, escaping text and opening external links safely", () => {
    const html = renderToStaticMarkup(
      <BriefSources
        sources={[source({ title: "<b>pack</b>", retrieved: "2026-11-16", covers: "P&L" }), source({ key: "S2", kind: "note", href: null, location: "DOMO query" }), source({ key: "S3", kind: "r2", href: "/api/review-sources/f1" })]}
        notes={[{ id: "n1", headline: "Final vs draft.", body: "Uses the final.", tone: null }]}
        canDownload
      />,
    );
    expect(html).toContain('id="source-S1"');
    expect(html).toContain("&lt;b&gt;pack&lt;/b&gt;");
    expect(html).toContain('target="_blank" rel="noopener noreferrer"');
    expect(html).toContain("Note: DOMO query");
    expect(html).toContain('href="/api/review-sources/f1"');
    expect(html).toContain("Data notes");
    expect(html).toContain("Final vs draft.");
  });

  it("lists an uploaded file without its download link for someone who cannot edit", () => {
    const sources = [source({}), source({ key: "S3", kind: "r2", title: "October pack", href: "/api/review-sources/f1" })];
    const viewer = renderToStaticMarkup(<BriefSources sources={sources} notes={[]} />);
    expect(viewer).not.toContain("/api/review-sources/");
    expect(viewer).toContain("October pack");
    expect(viewer).toContain('href="https://example.com/a"');
    expect(renderToStaticMarkup(<BriefSources sources={sources} notes={[]} canDownload />)).toContain('href="/api/review-sources/f1"');
  });
});
