// A change's before → after in words, for the assistant's tool results.

const oneLine = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

/** How much of a long line is shown before its first difference. */
const LEAD = 40;

/** A line as shown next to the one it is compared with: whole, or `n` characters around the first difference, saying so. `show` writes what is left of it (in quotes, say). */
export function windowed(line: string, against: string, n: number, show: (part: string) => string = (part) => part): string {
  if (line.length <= n) return show(line) || "—";
  let at = 0;
  if (line !== against) while (at < line.length && line[at] === against[at]) at++;
  // Neither end splits a surrogate pair.
  const edge = (i: number) => (/[\uDC00-\uDFFF]/.test(line[i] ?? "") ? i - 1 : i);
  const from = edge(Math.max(0, Math.min(at - LEAD, line.length - n)));
  const to = edge(Math.min(line.length, from + n));
  return `${from > 0 ? "…" : ""}${show(line.slice(from, to))}${to < line.length ? "…" : ""} [cut, characters ${from + 1}–${to} of ${line.length}]`;
}

/** `s` cut to `max` characters, never inside a surrogate pair, followed by what `note` says of its length. */
export function cutTo(s: string, max: number, note: (length: number) => string): string {
  return s.length > max ? `${s.slice(0, max).replace(/[\uD800-\uDBFF]$/, "")}${note(s.length)}` : s;
}

/**
 * A suggestion's before → after. A multi-line value (a section's so-whats,
 * one "[TONE] headline — body" per line) is diffed per line, so a changed
 * tone or item is shown even when the first lines are long and the same.
 */
export function valueDiff(before: string | null | undefined, after: string | null | undefined): string {
  const lines = (s: string | null | undefined) => (s ?? "").split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  const b = lines(before);
  const a = lines(after);
  if (b.length <= 1 && a.length <= 1) {
    const [x, y] = [oneLine(before), oneLine(after)];
    return x !== "" && x === y ? "only spacing changed" : `${windowed(x, y, 120)} → ${windowed(y, x, 120)}`;
  }
  return listDiff(b, a, (l, against) => windowed(l, against, 200));
}

/** How many pairs are compared for the closest; past it, items pair up in order. */
const PAIRS_MAX = 250_000;

/** The item that starts most like this one, by its `plain` text: what it became, or was, also when others went or came before it. In a tie, the one in its place. */
function closest(item: string, others: readonly string[], i: number, plain: (item: string) => string): string {
  let best = others[i] ?? "";
  const text = plain(item);
  const common = (other: string) => {
    const o = plain(other);
    let n = 0;
    while (n < text.length && text[n] === o[n]) n++;
    return n;
  };
  let most = common(best);
  for (const o of others) {
    const n = common(o);
    if (n > most) [best, most] = [o, n];
  }
  return best;
}

/** Which of these items went and which came, each as `show` gives it next to the one it most likely was or became. Items are compared whole: `show` only cuts what is shown; `plain` is an item without its quoting, by which the one it most likely was is found. */
export function listDiff(b: readonly string[], a: readonly string[], show: (item: string, against: string) => string, plain: (item: string) => string = (item) => item): string {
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
  if (!removed.length && !added.length) return b.join("\n") === a.join("\n") ? "only spacing changed" : "same items, new order";
  const near = (l: string, others: readonly string[], i: number) => (removed.length * added.length > PAIRS_MAX ? (others[i] ?? "") : closest(l, others, i, plain));
  return [...removed.map((l, i) => `\n    − ${show(l, near(l, added, i))}`), ...added.map((l, i) => `\n    + ${show(l, near(l, removed, i))}`)].join("");
}
