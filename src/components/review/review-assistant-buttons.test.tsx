import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mode = vi.hoisted(() => ({ editing: true, locked: false, setEditing: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("./edit-mode", async (original) => ({ ...(await original<typeof import("./edit-mode")>()), useEditMode: () => mode, EditModeBar: ({ extra }: { extra?: React.ReactNode }) => <>{extra}</> }));
vi.mock("@/app/(app)/review-chat-actions", () => ({}));
vi.mock("@/app/(app)/resources/actions", () => ({}));
vi.mock("@/app/(app)/review-edit-actions", () => ({}));

import { ReviewView } from "./review-view";
import { AssistantButton, ReviewChatRoot, SuggestFor, suggestPrompt } from "./review-chat";
import { DraftHistoryButton } from "./draft-history-button";
import type { ReviewPeriod, ReviewPlan } from "@/lib/review-data";
import type { ReviewedReport } from "@/lib/review-report-data";

const area = (id: string | null, code: string, name: string, kind: "VALUE_DRIVER" | "ENABLER") => ({ id, code, name, kind, number: 1, goal: null, owner: null, ownerLine: null, measure: null, sis: [] });
const plan = { id: "p1", code: "FY27", title: null, sourceFileName: null, mission: null, goal: null, values: [], synthesised: false, areas: [area("a1", "M&A", "M&A", "VALUE_DRIVER"), area("a2", "GUEST", "Guest Experience", "ENABLER"), area(null, "X", "Not stored", "ENABLER")] } as unknown as ReviewPlan;
const period = { id: "2026-10", label: "October 2026", monthName: "October", stored: true, status: "DRAFT", preparedBy: null, meetingDate: null, updatesDueDate: null, dataAsOf: null, observedAsOf: null, dataAsOfOverride: null, sources: [], reading: [], notes: [], reviewSources: [], citations: {}, summary: [], financials: [], areaSoWhats: {} } as unknown as ReviewPeriod;
const report = { period: "2026-10", execCards: [], sections: [], scorecards: {}, charts: [], brandChurn: { rows: [], totals: {}, totalsMixed: false, scopeLabels: [], ignoredTimeBasis: 0, columns: [] }, counts: { metricsWithValues: 0, unlinkedMetrics: 0, populations: 0 } } as unknown as ReviewedReport;

const view = (over: object) => renderToStaticMarkup(<ReviewView plan={plan} period={period} periods={["2026-10"]} home="2026-10" report={report} today="2026-11-30" canEdit {...over} />);
const admin = { canAuthor: true, aiAvailable: true };
const suggests = (html: string) => [...html.matchAll(/aria-label="Suggest an improvement: ([^"]+)"/g)].map((x) => x[1].replace("&amp;", "&"));

beforeEach(() => {
  mode.editing = true;
  mode.locked = false;
});

describe("the review assistant's buttons", () => {
  it("shows the AI button to admins with AI on, also outside Edit Mode, and to nobody else", () => {
    expect(view(admin)).toContain("AI assistant");
    mode.editing = false;
    expect(view(admin)).toContain("AI assistant");
    for (const other of [{}, { canAuthor: true }, { aiAvailable: true }, { ...admin, canEdit: false }]) expect(view(other)).not.toContain("AI assistant");
  });

  it("offers a suggestion on every section the server takes suggestions for", () => {
    expect(suggests(view(admin))).toEqual(["Review details", "Reading notes", "Summary", "Financials", "M&A", "Guest Experience", "Data notes"]);
  });

  it("offers none outside Edit Mode, in a published month, or without the assistant", () => {
    expect(suggests(view({ canAuthor: true }))).toEqual([]);
    mode.locked = true;
    expect(suggests(view(admin))).toEqual([]);
    mode.locked = false;
    mode.editing = false;
    expect(suggests(view(admin))).toEqual([]);
  });

  it("asks about that one section, by its heading in a brief", () => {
    expect(suggestPrompt("M&A", "# Pillar M&A")).toContain("one section only: M&A (in a brief: # Pillar M&A)");
  });

  it("asks for a suggestion to decide, not an answer, and never for a figure nobody states", () => {
    const text = suggestPrompt("Summary", "# Summary");
    expect(text).toContain("call suggest_changes or suggest_from_resources in this turn");
    expect(text).toContain("state every item that should stay");
    const facts = suggestPrompt("Review details", "the front matter", true);
    expect(facts).toContain("only when a Resource states one that differs");
    expect(facts).not.toContain("better wording");
    for (const t of [text, facts]) expect(t).toContain("Use only figures the Resources or the review state");
  });

  it("is nothing without the assistant around it", () => {
    expect(renderToStaticMarkup(<><AssistantButton /><SuggestFor label="Summary" heading="# Summary" /></>)).toBe("");
    expect(renderToStaticMarkup(<ReviewChatRoot periodId="2026-10"><AssistantButton /></ReviewChatRoot>)).toContain("AI assistant");
  });
});

describe("History and changes in Edit Mode", () => {
  it("shows in the bar only when the page passes the draft's lists", () => {
    expect(view({ history: <p>lists</p> })).toContain("History and changes");
    expect(view({ ...admin, history: <p>lists</p> })).toContain("History and changes");
    expect(view(admin)).not.toContain("History and changes");
    expect(view({ history: <p>lists</p>, canEdit: false })).not.toContain("History and changes");
    expect(renderToStaticMarkup(<DraftHistoryButton><p>lists</p></DraftHistoryButton>)).not.toContain("lists");
  });
});
