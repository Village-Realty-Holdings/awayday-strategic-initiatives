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
  it("is stopped: its request is aborted, with no error to show, and it did go through", async () => {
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
    expect(await sent).toBe(true);
    expect(onDone).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});

describe("what send says of a turn", () => {
  const stream = (...events: object[]) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""));
  /** A stream that sends this, then fails. */
  const dropping = (event: object) => {
    let sent = false;
    return new Response(
      new ReadableStream({
        pull: (c) => {
          if (sent) return c.error(new Error("dropped"));
          sent = true;
          c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
        },
      }),
    );
  };
  const turns: Record<string, [answer: () => Promise<Response>, ok: boolean]> = {
    "one that is running refuses it (409)": [async () => Response.json({ ok: false, error: "Still working." }, { status: 409 }), false],
    "the hourly limit refuses it (429)": [async () => Response.json({ ok: false, error: "Limit reached." }, { status: 429 }), false],
    "the server fails": [async () => new Response("no", { status: 500 }), false],
    "the connection drops": [() => Promise.reject(new Error("offline")), false],
    "it ends in an error": [async () => stream({ type: "text", text: "Hm" }, { type: "error", error: "Claude could not answer." }), false],
    "it ends in an error after the message was saved": [async () => stream({ type: "started" }, { type: "error", error: "Claude could not answer." }), true],
    "the connection drops after the message was saved": [async () => dropping({ type: "started" }), true],
    "the connection drops before the message was saved": [async () => dropping({ type: "text", text: "" }), false],
    "it is answered": [async () => stream({ type: "text", text: "Yes." }, { type: "done", messageId: "m1" }), true],
  };
  it.each(Object.entries(turns))("%s", async (_, [answer, ok]) => {
    vi.stubGlobal("fetch", answer);
    expect(await useTurn("/api/x", async () => {}).send("hi", [])).toBe(ok);
    vi.unstubAllGlobals();
  });
});
