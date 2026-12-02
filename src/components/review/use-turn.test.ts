import { describe, expect, it, vi } from "vitest";

// React's hooks, run outside a component: state doesn't matter here, the effect's cleanup does.
const m = vi.hoisted(() => ({ cleanups: [] as (() => void)[] }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (v: unknown) => [v, () => {}],
  useRef: (current: unknown) => ({ current }),
  useCallback: (f: unknown) => f,
  useEffect: (f: () => (() => void) | undefined) => {
    const cleanup = f();
    if (cleanup) m.cleanups.push(cleanup);
  },
}));

import { useTurn } from "./chat-parts";

describe("a turn whose panel is closed", () => {
  it("is stopped: its request is aborted, with no error to show", async () => {
    let signal: AbortSignal | undefined;
    vi.stubGlobal("fetch", (_: string, init: RequestInit) => {
      signal = init.signal!;
      return new Promise((_resolve, reject) => signal!.addEventListener("abort", () => reject(new Error("aborted"))));
    });
    const onDone = vi.fn(async () => {});
    const turn = useTurn("/api/x", onDone);
    const sent = turn.send("hi", []);
    expect(signal?.aborted).toBe(false);
    for (const cleanup of m.cleanups) cleanup();
    expect(signal?.aborted).toBe(true);
    await sent;
    expect(onDone).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});
