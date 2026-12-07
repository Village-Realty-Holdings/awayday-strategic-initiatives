// How an SI is named on screen: its pillar (or enabler), then its name, as in
// "New Units - BDM coaching and enablement". The stored code ("FY27-SI-003")
// stays the SI's key for charter imports, plan drafts and retirement notes,
// and is shown only on the admin edit page and in the admin import tools.

/** The short name each pillar and enabler goes by on screen. */
export const AREA_SHORT_LABEL: Record<string, string> = {
  "M&A": "M&A",
  GROW: "New Units",
  RETENTION: "Retention",
  TREVPAR: "TRevPAR",
  MARGIN: "Margin",
  TECH: "Tech & AI",
  TALENT: "Talent",
  FINANCE: "Finance",
  MARKETING: "Marketing",
  GUEST: "Guest",
};

type AreaRef = { code?: string | null; name?: string | null } | null | undefined;

/** "GROW" → "New Units"; an area without a short label keeps its own name. */
export function areaShortLabel(area: AreaRef): string | null {
  if (!area) return null;
  const short = area.code ? AREA_SHORT_LABEL[area.code] : undefined;
  return short ?? (area.name?.trim() || null);
}

/** The initiative fields a pick list needs: the id, the code (kept for search and order) and the label's parts. */
export const SI_LABEL_SELECT = { id: true, code: true, name: true, strategicArea: { select: { code: true, name: true } } } as const;

/** A pick-list entry whose `name` is the label, so lists show the pillar with the name. */
export function labelledSi(si: { id: string; code: string; name: string; strategicArea: AreaRef }) {
  return { id: si.id, code: si.code, name: siLabel(si, si.strategicArea) };
}

/**
 * "New Units - BDM coaching and enablement". Inside its own pillar's section
 * (`inArea`), or when the SI has no pillar, it is the name alone.
 */
export function siLabel(si: { name: string }, area: AreaRef, options: { inArea?: boolean } = {}): string {
  const prefix = options.inArea ? null : areaShortLabel(area);
  return prefix ? `${prefix} - ${si.name}` : si.name;
}
