import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";

// The panel, run without a browser: React's state kept in a list, in the order the hooks are called.
const m = vi.hoisted(() => ({ state: [] as unknown[], at: 0, turn: vi.fn(async (): Promise<boolean> => true), options: { versions: [], months: [] } }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const i = m.at++;
    if (!(i in m.state)) m.state[i] = initial;
    return [m.state[i], (v: unknown) => (m.state[i] = typeof v === "function" ? (v as (now: unknown) => unknown)(m.state[i]) : v)];
  },
  useRef: () => ({ current: null }),
  useCallback: (f: unknown) => f,
  useMemo: (f: () => unknown) => f(),
  useEffect: (f: () => unknown) => void f(),
  useTransition: () => [false, (f: () => unknown) => void f()],
}));
vi.mock("react-dom", () => ({ createPortal: (child: unknown) => child }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/app/(app)/review-chat-actions", () => ({ decideDraftStagedAction: vi.fn(), loadDraftChatAction: async () => ({ ok: true, data: { threadId: "t", planCode: "FY27", messages: [], staged: { rows: [], planCode: "FY27" }, options: m.options } }) }));
vi.mock("./chat-parts", async (original) => ({ ...(await original<typeof import("./chat-parts")>()), useTurn: () => ({ pending: null, local: [], turnError: null, send: m.turn, stop: () => {} }) }));

import { DraftAssistant } from "./draft-assistant";

type El = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
/** Every element of a tree, in order. */
function all(node: unknown): El[] {
  if (Array.isArray(node)) return node.flatMap(all);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  return [node as El, ...all((node as El).props.children)];
}
let Panel: (props: Record<string, unknown>) => unknown;
const render = () => {
  m.at = 0;
  return all(Panel({ planCode: "FY27", onClose: () => {} }));
};
const box = () => render().find((e) => e.props["aria-label"] === "Message")!;
const button = (label: string) => render().find((e) => typeof e.props.onClick === "function" && [e.props.children].flat().includes(label))!;
const type = (text: string) => (box().props.onChange as (e: object) => void)({ target: { value: text } });
const press = async (label: string) => {
  (button(label).props.onClick as () => void)();
  await new Promise((r) => setTimeout(r));
};
const text = () => box().props.value;

beforeEach(async () => {
  vi.stubGlobal("document", { body: {}, querySelector: () => null });
  m.turn.mockReset();
  // Open it, as the AI button does, to get at the panel.
  Object.assign(m, { state: [], at: 0 });
  const opener = all(DraftAssistant({ planCode: "FY27" })).find((e) => e.props["aria-controls"])!;
  (opener.props.onClick as () => void)();
  m.at = 0;
  Panel = all(DraftAssistant({ planCode: "FY27" })).find((e) => e.props.onClose)!.type as typeof Panel;
  m.state = [];
  render();
  await new Promise((r) => setTimeout(r));
});

describe("a message typed in the draft assistant", () => {
  it("leaves the box when it is sent", async () => {
    m.turn.mockResolvedValue(true);
    type("Tighten SI-1");
    await press(" Send");
    expect(m.turn).toHaveBeenCalledWith("Tighten SI-1", []);
    expect(text()).toBe("");
  });

  it("comes back when the send fails", async () => {
    m.turn.mockResolvedValue(false);
    type("Tighten SI-1");
    await press(" Send");
    expect(text()).toBe("Tighten SI-1");
    // Also one left in the box while a suggested question was asked.
    await press("What changed?");
    expect(m.turn).toHaveBeenLastCalledWith("What are the draft's newest unpublished changes?", []);
    expect(text()).toBe("Tighten SI-1");
  });

  const pack = { kind: "version", id: "v1", title: "Pack" };
  const attach = (a: object) => {
    (render().find((e) => e.props["aria-label"] === "Attach a resource or review")!.props.onClick as () => void)();
    (render().find((e) => e.props.onPick)!.props.onPick as (a: object) => void)(a);
  };
  const chip = (title = "Pack") => render().some((e) => e.props["aria-label"] === `Remove ${title}`);
  /** A send that is still running; `fail` ends it. */
  const running = () => {
    let fail = () => {};
    m.turn.mockReturnValue(new Promise((r) => (fail = () => r(false))));
    return async () => {
      fail();
      await new Promise((r) => setTimeout(r));
    };
  };

  it("brings its attachments back too", async () => {
    m.turn.mockResolvedValue(false);
    type("Compare @");
    attach(pack);
    expect(chip()).toBe(true);
    await press(" Send");
    expect(m.turn).toHaveBeenCalledWith("Compare ", [pack]);
    expect([chip(), text()]).toEqual([true, "Compare "]);
    m.turn.mockResolvedValue(true);
    await press(" Send");
    expect([chip(), text()]).toEqual([false, ""]);
  });

  it("doesn't replace what was typed meanwhile, nor attach its own attachments to it", async () => {
    const fail = running();
    type("Tighten SI-1");
    attach(pack);
    await press(" Send");
    expect([chip(), text()]).toEqual([false, ""]);
    type("Another question");
    await fail();
    expect([chip(), text()]).toEqual([false, "Another question"]);
  });

  it("doesn't put its text with what was attached meanwhile", async () => {
    const fail = running();
    type("Tighten SI-1");
    attach(pack);
    await press(" Send");
    attach({ kind: "version", id: "v2", title: "Other" });
    await fail();
    expect([chip(), chip("Other"), text()]).toEqual([false, true, ""]);
  });
});
