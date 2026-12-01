// How a pillar's figures are laid out on the review page. Both layouts read the
// same scorecard (see buildPillarScorecard); only the presentation differs.
//
//   scorecard — the headline measure, its gauge, and a collapsed detailed scorecard.
//   report    — an always-open metric table by period (month, YTD, budget, prior
//               year, trailing twelve months) with the goals the targets state.
//
// The admin's choice is stored in the Setting table; `?layout=` on a review URL
// overrides it for that view only, so the two can be compared side by side
// without changing what anyone else sees.

export const PILLAR_LAYOUTS = ["scorecard", "report"] as const;
export type PillarLayout = (typeof PILLAR_LAYOUTS)[number];

export const PILLAR_LAYOUT_SETTING_KEY = "review.pillarLayout";
export const DEFAULT_PILLAR_LAYOUT: PillarLayout = "scorecard";

export const PILLAR_LAYOUT_LABEL: Record<PillarLayout, string> = {
  scorecard: "Scorecard (headline measure, gauge, detailed scorecard)",
  report: "Report tables (metric table by period with 2026 and FY27 goals)",
};

/** A layout name, or null when the input is not one. */
export function parsePillarLayout(value: unknown): PillarLayout | null {
  if (typeof value !== "string") return null;
  let text = value.trim();
  // The Setting table stores JSON; accept the stored form and the bare word.
  if (text.startsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(text);
      text = typeof parsed === "string" ? parsed.trim() : "";
    } catch {
      return null;
    }
  }
  return (PILLAR_LAYOUTS as readonly string[]).includes(text) ? (text as PillarLayout) : null;
}

/** The layout a view uses: a valid URL override first, then the stored setting, then the default. */
export function resolvePillarLayout(stored: unknown, override?: string | string[] | null): PillarLayout {
  const fromUrl = parsePillarLayout(Array.isArray(override) ? override[0] : override);
  return fromUrl ?? parsePillarLayout(stored) ?? DEFAULT_PILLAR_LAYOUT;
}
