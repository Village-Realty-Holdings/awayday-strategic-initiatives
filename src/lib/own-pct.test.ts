import { beforeEach, describe, expect, it, vi } from "vitest";

// An SI's lead can enter percent complete themselves instead of having it
// calculated. Prisma is a small in-memory stand-in, so the choice, its history
// and going back to a metric are checked end to end.

type Reading = { id: string; measureId: string; value: number; asOf: Date; createdAt: Date };
type Row = { id: string; initiativeId: string; name: string; kind: string; unit: string; baseline: number | null; target: number | null; order: number; createdAt: Date };

const db = vi.hoisted(() => ({
  si: {} as Record<string, unknown>,
  rows: [] as Row[],
  readings: [] as Reading[],
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/active-plan", () => ({ getActivePlan: vi.fn() }));
vi.mock("@/lib/plan-draft-edits", () => ({ saveCharterFields: vi.fn(), siTarget: vi.fn(), wrongSide: vi.fn() }));
vi.mock("@/lib/prisma", () => {
  const full = (r: Row) => ({ ...r, readings: db.readings.filter((x) => x.measureId === r.id) });
  return {
    prisma: {
      initiative: {
        findUnique: async () => ({ ...db.si, measures: db.rows.map(full) }),
        update: async ({ data }: { data: object }) => Object.assign(db.si, data),
      },
      initiativeMeasure: {
        findUnique: async ({ where }: { where: { id: string } }) => db.rows.find((r) => r.id === where.id) ?? null,
        findFirst: async ({ where }: { where: { kind: string } }) => db.rows.find((r) => r.kind === where.kind) ?? null,
        create: async ({ data }: { data: Omit<Row, "id"> }) => {
          const row: Row = Object.assign({ order: 0, createdAt: new Date() }, data, { id: "own" });
          db.rows.push(row);
          return row;
        },
        update: async ({ where, data }: { where: { id: string }; data: object }) => Object.assign(db.rows.find((r) => r.id === where.id)!, data),
        updateMany: async ({ where, data }: { where: { kind: string }; data: object }) => {
          for (const r of db.rows.filter((x) => x.kind === where.kind && x.target != null)) Object.assign(r, data);
        },
        aggregate: async () => ({ _min: { order: Math.min(...db.rows.map((r) => r.order)) } }),
      },
      initiativeMeasureReading: {
        create: async ({ data }: { data: Omit<Reading, "id" | "createdAt"> }) => {
          const r = { ...data, id: `r${db.readings.length}`, createdAt: new Date(2026, 0, 1, 0, 0, db.readings.length) };
          db.readings.push(r);
          return r;
        },
      },
    },
  };
});

import { addMeasureReading, clearOwnPct, removeMeasure, setOwnPct, setPrimaryMeasure, updateMeasure } from "@/lib/initiative-edits";
import { canSetPct, isTracked, metricRows, parseOwnPct } from "@/lib/measures";
import { monthlyFigures } from "@/lib/monthly-figures";

const lead = { id: "u1", name: "Kyle Sullivan", role: "user" };

beforeEach(() => {
  db.si = { id: "i1", ownerUserId: null, teamLead: "Kyle Sullivan", valueType: "VALUE", pctComplete: 0, progressActual: null, progressTarget: null };
  db.rows = [{ id: "k1", initiativeId: "i1", name: "Program live", kind: "KPI", unit: "NUMBER", baseline: 0, target: 1, order: 0, createdAt: new Date("2026-01-01") }];
  db.readings = [];
});

describe("entering percent complete yourself", () => {
  it("sets the SI's percent, keeps every entry, and goes back to a metric when one is chosen", async () => {
    expect(await setOwnPct(lead, "i1", { pct: "60" })).toMatchObject({ ok: true });
    expect(await setOwnPct(lead, "i1", { pct: "80%" })).toMatchObject({ ok: true });
    expect(db.si.pctComplete).toBe(0.8);
    expect(db.rows.filter((r) => r.kind === "OWN_PCT")).toHaveLength(1);
    // A metric's value no longer moves it.
    await addMeasureReading(lead, "k1", { value: 1 });
    expect(db.si.pctComplete).toBe(0.8);
    await setPrimaryMeasure(lead, "k1");
    expect(db.si.pctComplete).toBe(1);
    expect(db.readings.filter((r) => r.measureId === "own").map((r) => r.value)).toEqual([60, 80]);
  });

  it("comes ahead of the SI's dollars, which take over again once cleared", async () => {
    Object.assign(db.si, { progressActual: 25, progressTarget: 100, pctComplete: 0.25 });
    await setOwnPct(lead, "i1", { pct: "80" });
    expect(db.si.pctComplete).toBe(0.8);
    await clearOwnPct(lead, "i1");
    expect(db.si.pctComplete).toBe(0.25);
  });

  it("refuses a bad percent, an enabler, and anyone but editors and the lead", async () => {
    for (const pct of ["", "101", "-1", "0.8", "most"]) expect(await setOwnPct(lead, "i1", { pct })).toMatchObject({ ok: false });
    expect(await setOwnPct({ id: "u2", name: "Curt Stark", role: "user" }, "i1", { pct: "80" })).toMatchObject({ ok: false });
    db.si.valueType = "NON_VALUE";
    expect(await setOwnPct(lead, "i1", { pct: "80" })).toMatchObject({ ok: false });
    expect(db.rows).toHaveLength(1);
    expect(db.readings).toEqual([]);
  });

  it("can't be edited, removed or made primary as if it were a metric, and takes only 0 to 100", async () => {
    await setOwnPct(lead, "i1", { pct: "80" });
    expect(await updateMeasure(lead, "own", { name: "x" })).toMatchObject({ ok: false });
    expect(await removeMeasure(lead, "own")).toMatchObject({ ok: false });
    expect(await setPrimaryMeasure(lead, "own")).toMatchObject({ ok: false });
    expect(await addMeasureReading(lead, "own", { value: 300 })).toMatchObject({ ok: false });
    expect(db.si.pctComplete).toBe(0.8);
  });
});

describe("what the monthly update asks for", () => {
  const at = new Date("2026-11-30T00:00:00Z");
  const base = { unit: "NUMBER", stretch: null, targetText: null, order: 0, createdAt: at, readings: [] };
  const numbers = { ...base, id: "n", name: "Trained", kind: "KPI", baseline: 0, target: 100 };
  const words = { ...base, id: "w", name: "Launched", kind: "KPI", baseline: null, target: null };
  const own = { ...base, id: "own", name: "% complete", kind: "OWN_PCT", baseline: 0, target: 100, readings: [{ value: 60, asOf: at, createdAt: at }] };
  const si = { valueType: "VALUE", progressActual: null, progressTarget: null };
  type Rows = Parameters<typeof monthlyFigures>[0];
  const asks = (measures: Rows, period = "2026-12") => {
    const f = monthlyFigures(measures, si, period);
    return { metrics: f.measures.map((x) => x.id), pct: f.ownPct && f.ownPct.value };
  };

  it("asks for tracked metrics only, plus the percent when the lead enters it", () => {
    const rows: Rows = [numbers, words];
    expect(asks(rows)).toEqual({ metrics: ["n"], pct: null });
    expect(monthlyFigures(rows, si, "2026-12").ownPct).toBeNull();
    expect(monthlyFigures([...rows, own], si, "2026-12")).toMatchObject({ measures: [{ id: "n", setsPct: false }], ownPct: { value: null, last: expect.stringContaining("60%") } });
    expect(monthlyFigures([words, own], si, "2026-12").measures).toEqual([]);
  });

  it("starts from the month's own percent when it has one", () => {
    expect(asks([own], "2026-11").pct).toBe(60);
  });
});

describe("the rules", () => {
  it("reads whole percents only", () => {
    expect(["0", "100", "80%", 45].map(parseOwnPct)).toEqual([0, 100, 80, 45]);
    expect(["", null, "100.5", "1e2", "101"].map(parseOwnPct)).toEqual([null, null, null, null, null]);
  });

  it("lets a KPI set the percent only with a start and a different target", () => {
    expect(canSetPct({ kind: "KPI", baseline: 0, target: 1 })).toBe(true);
    expect(canSetPct({ kind: "KPI", baseline: null, target: 1 })).toBe(false);
    expect(canSetPct({ kind: "LEADING", baseline: 0, target: 1 })).toBe(false);
    expect(isTracked({ baseline: null, target: null, stretch: null })).toBe(false);
    expect(metricRows([{ kind: "KPI" }, { kind: "OWN_PCT" }])).toEqual([{ kind: "KPI" }]);
  });
});
