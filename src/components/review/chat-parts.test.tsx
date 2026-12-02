import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));

import { loaded, StagedCard } from "./chat-parts";

describe("the staged changes card", () => {
  const row = { id: "r1", label: "Label", before: `a${"\u00a0".repeat(9)}b`, after: "x".repeat(400), reason: "y".repeat(400), basis: "user asked" };
  const card = (over: object = {}) => renderToStaticMarkup(<StagedCard staged={{ planCode: "FY27", rows: [row] } as never} notice={null} deciding={false} decide={() => {}} {...over} />);

  it("wraps every part of a row anywhere, so nothing runs out of view", () => {
    const html = card();
    const at = html.indexOf("[overflow-wrap:anywhere]");
    expect(at).toBeGreaterThan(0);
    for (const part of ["Label<", row.before, row.after, row.reason]) expect([part.slice(0, 9), html.indexOf(part) > at]).toEqual([part.slice(0, 9), true]);
    // The values scroll up and down only, inside the row.
    expect(html).not.toMatch(/whitespace-pre[ "]|whitespace-nowrap[^"]*">[^<]*x{9}|overflow-x-auto/);
  });

  it("says who reads a reason, while there is one to add", () => {
    expect(card()).toContain("each reason is visible to everyone who can see the draft");
    expect(card({ staged: { planCode: "FY27", rows: [] }, notice: { text: "Done.", added: false, conflicts: [] } })).not.toContain("each reason");
  });

  it("wraps a left-out change's current value, and shows everything as text", () => {
    const html = card({ staged: { planCode: "FY27", rows: [{ ...row, after: "<b>x</b>" }] }, notice: { text: "Nothing added.", added: false, conflicts: [{ id: "r1", label: "Label", current: "z".repeat(400), by: null, at: null }] } });
    expect(html).toMatch(/<p class="[^"]*\[overflow-wrap:anywhere\][^"]*">Label: the draft now holds/);
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(html).not.toContain("<b>x</b>");
  });
});

describe("loading the conversation", () => {
  it("gives a refusal when the load fails, so the panel says so", async () => {
    expect(await loaded(Promise.resolve({ ok: true as const, data: 1 }))).toEqual({ ok: true, data: 1 });
    expect(await loaded(Promise.reject(new Error("500")))).toEqual({ ok: false, error: "The conversation could not be loaded. Close the panel and open it again." });
  });
});
