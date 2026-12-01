import type { CharterExport, CharterExportInitiative } from "./charter-export";

// Synthetic charter exports for tests. Every name, lead and figure here is
// invented; none of it is plan data.

export function exportItem(over: Partial<CharterExportInitiative> = {}): CharterExportInitiative {
  return {
    code: "TEST-SI-001",
    sourceKey: "alpha:first-initiative",
    areaCode: "ALPHA",
    page: 3,
    name: "First test initiative",
    aopObjective: null,
    eltSponsor: "Sam Sponsor",
    siLead: "Lee Lead",
    status: "On track",
    objective: "Make the synthetic thing measurably better.",
    metric: "Widgets per week",
    baseline: "10",
    target: "20",
    ebitdaValue: null,
    investmentCost: null,
    risks: [{ risk: "Synthetic risk", mitigation: "Synthetic mitigation", owner: null }],
    dependencies: [{ need: "Synthetic dependency", fromWhom: "Dana Dependency", byWhen: "30 Jan 2027" }],
    milestones: [
      { title: "Milestone one", owner: "Lee Lead", due: "31 Dec 2026" },
      { title: "Milestone two", owner: "Lee Lead", due: "Q1 2027" },
    ],
    notes: null,
    ...over,
  };
}

export function charterExport(over: Partial<CharterExport> = {}): CharterExport {
  return {
    format: "awayday.si-charter-export",
    formatVersion: 1,
    source: { name: "Synthetic deck.pptx", revision: "v2" },
    plan: { code: "TEST", title: "Synthetic plan", house: { mission: "Test mission", goal: null, values: ["Testing"] } },
    areas: [
      { code: "ALPHA", kind: "VALUE_DRIVER", name: "Alpha", goal: "Alpha goal", kpiName: "Alpha KPI", kpiTarget: "10% budget", owner: "Owen Owner", order: 1 },
      { code: "BETA", kind: "ENABLER", name: "Beta", goal: "Beta goal", kpiName: null, kpiTarget: null, owner: "Bea Owner", order: 1 },
    ],
    initiatives: [exportItem(), exportItem({ code: "TEST-SI-002", sourceKey: "beta:second-initiative", areaCode: "BETA", name: "Second test initiative", siLead: "Rae Lead", status: null })],
    retired: [],
    ...over,
  };
}
