// A change's before → after in words, for the assistant's tool results.

const short = (s: string | null | undefined, n = 120) => {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  return t ? (t.length > n ? `${t.slice(0, n - 1)}…` : t) : "—";
};

/**
 * A suggestion's before → after. A multi-line value (a section's so-whats,
 * one "[TONE] headline — body" per line) is diffed per line, so a changed
 * tone or item is shown even when the first lines are long and the same.
 */
export function valueDiff(before: string | null | undefined, after: string | null | undefined): string {
  const lines = (s: string | null | undefined) => (s ?? "").split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  const b = lines(before);
  const a = lines(after);
  if (b.length <= 1 && a.length <= 1) return `${short(before)} → ${short(after)}`;
  // As a multiset: an item listed twice and now once is a change.
  const minus = (x: readonly string[], y: readonly string[]) => {
    const left = [...y];
    return x.filter((l) => {
      const at = left.indexOf(l);
      if (at >= 0) left.splice(at, 1);
      return at < 0;
    });
  };
  const removed = minus(b, a);
  const added = minus(a, b);
  if (!removed.length && !added.length) return "same items, new order";
  return [...removed.map((l) => `\n    − ${short(l, 200)}`), ...added.map((l) => `\n    + ${short(l, 200)}`)].join("");
}
