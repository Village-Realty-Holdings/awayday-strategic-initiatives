import { beforeEach, describe, expect, it, vi } from "vitest";

// getReviewedReport with Prisma mocked. The mock applies the query's own source
// filter, so a figure the loader does not ask for never reaches a card.

type Row = { sourceCategory: string; reportingPeriod: string } & Record<string, unknown>;
type SourceFilter = { reportingPeriod?: unknown; sourceCategory: string | { in: string[] } };
type Definition = { id: string; metricKey: string; name: string; observations: Row[] };

const { store } = vi.hoisted(() => ({ store: { definitions: [] as unknown[] } }));

const wanted = (row: Row, where: SourceFilter) =>
  typeof where.sourceCategory === "string" ? row.sourceCategory === where.sourceCategory : where.sourceCategory.in.includes(row.sourceCategory);

vi.mock("@/lib/prisma", () => ({
  prisma: {
    kpiDefinition: {
      findMany: async (args: { select: { observations: { where: SourceFilter } } }) => {
        const where = args.select.observations.where;
        return (store.definitions as Definition[]).map((def) => ({
          ...def,
          observations: def.observations.filter((row) => row.reportingPeriod === where.reportingPeriod && wanted(row, where)),
        }));
      },
    },
    kpiObservation: {
      findMany: async (args: { where: SourceFilter }) => (store.definitions as Definition[]).flatMap((def) => def.observations.filter((row) => wanted(row, args.where))),
    },
    reviewPillarStatus: { findMany: async () => [] },
    kpiMeasureMapping: { findMany: async () => [] },
    reviewExecComparison: { findMany: async () => [] },
    setting: { findMany: async () => [], findUnique: async () => null },
  },
}));

import { getReviewedReport } from "./review-report-data";

const NOW = new Date("2026-12-28T00:00:00Z");
function row(kpiId: string, value: string, timeBasis: string, comparisonBasis: string, sourceCategory: string): Row {
  return {
    kpiId,
    value,
    timeBasis,
    comparisonBasis,
    sourceCategory,
    reportingPeriod: "2026-11",
    reportingScope: "BASE_BUSINESS",
    entityScope: "BASE_BUSINESS",
    entityId: null,
    observedAt: NOW,
    refreshedAt: NOW,
    quality: "VALID",
    publicationState: "APPROVED",
    revision: 1,
    authorityRank: null,
  };
}

function load(sourceCategory: string) {
  const define = (id: string, name: string, observations: Row[]) => ({
    id,
    metricKey: `user_review:${id}`,
    name,
    unit: "USD",
    displayFormat: "currency",
    target: null,
    strategicAreaId: null,
    strategicArea: null,
    measureMapping: null,
    observations,
  });
  store.definitions = [
    define("base_adjusted_ebitda", "Base Business Adjusted EBITDA", [
      row("base_adjusted_ebitda", "-6500000", "MONTHLY", "ACTUAL", sourceCategory),
      row("base_adjusted_ebitda", "-4300000", "MONTHLY", "BUDGET", sourceCategory),
      row("base_adjusted_ebitda", "73400000", "YTD", "ACTUAL", sourceCategory),
    ]),
    define("ltm_pf_lender_ebitda", "LTM Pro Forma Lender EBITDA", [row("ltm_pf_lender_ebitda", "130700000", "LTM", "ACTUAL", sourceCategory)]),
    define("base_shop_noi", "Base Business Shop NOI", [row("base_shop_noi", "-1100000", "MONTHLY", "ACTUAL", sourceCategory)]),
  ];
}

describe("getReviewedReport", () => {
  beforeEach(() => {
    store.definitions = [];
  });

  it.each(["USER_REVIEWED_REPORT", "REVIEW_BRIEF"])("fills the headline cards from %s figures", async (sourceCategory) => {
    load(sourceCategory);
    const { execCards } = await getReviewedReport("2026-11");
    expect(execCards.map((card) => [card.title, card.value])).toEqual([
      ["Nov Adj. EBITDA (base business)", "\u2212$6.5M"],
      ["YTD Adj. EBITDA", "$73.4M"],
      ["LTM PF Lender EBITDA", "$130.7M"],
      ["Nov Shop NOI", "\u2212$1.1M"],
    ]);
    expect(execCards[0].deltaLabel).toBe("vs budget");
  });

  it("still ignores a hand-entered value on a reviewed definition", async () => {
    load("MANUAL");
    const { execCards } = await getReviewedReport("2026-11");
    expect(execCards.every((card) => card.value === null)).toBe(true);
  });
});
