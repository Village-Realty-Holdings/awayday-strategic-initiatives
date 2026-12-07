// An SI lead can be several people, stored as one text value:
// "David Galford / Adam Hamdan / Alastair Butler / Hunter Ferguson".
// The inbox splits it the same way (initiativeOwnerMatches), so each person
// named sees the SI as theirs.

const SEPARATOR = " / ";

/** One name as it should be stored: trimmed, single-spaced, no stray full stop at the end. */
function cleanName(name: string): string {
  return name.replace(/\s+/g, " ").trim().replace(/\.+$/, "").trim();
}

/** "A / B, C" → ["A", "B", "C"], each name cleaned, empties and repeats dropped. */
export function splitLeads(value: string | null | undefined): string[] {
  if (!value) return [];
  const seen = new Set<string>();
  const names: string[] = [];
  for (const part of value.split(/\s*[/,]\s*/)) {
    const name = cleanName(part);
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  return names;
}

/** ["A", "B"] → "A / B"; no names → null. */
export function joinLeads(names: readonly string[]): string | null {
  const joined = splitLeads(names.join(SEPARATOR));
  return joined.length ? joined.join(SEPARATOR) : null;
}

/** The stored form of a posted lead value. */
export function normalizeLeads(value: string | null | undefined): string | null {
  return joinLeads(splitLeads(value));
}

/**
 * The lead value with one person renamed, or null when they aren't in it.
 * Keeps the other names and their order.
 */
export function renameInLeads(value: string | null | undefined, before: string, after: string): string | null {
  const names = splitLeads(value);
  const at = names.findIndex((n) => n.toLowerCase() === cleanName(before).toLowerCase());
  if (at < 0) return null;
  names[at] = after;
  return joinLeads(names);
}
