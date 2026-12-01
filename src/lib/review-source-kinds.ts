// Review source kinds that point at a real document: an uploaded file (r2), a
// SharePoint link or another https link. A brief "note" never replaces one of
// these when the brief is re-applied. Pure, so the brief planner can use it.
export const ATTACHED_SOURCE_KINDS = ["r2", "sharepoint", "link"] as const;

export function isAttachedKind(kind: string | null | undefined): boolean {
  return (ATTACHED_SOURCE_KINDS as readonly string[]).includes(kind ?? "");
}
