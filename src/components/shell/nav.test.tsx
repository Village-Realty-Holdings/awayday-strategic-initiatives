import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/" }));

import { SidebarNav } from "./nav";

describe("SidebarNav", () => {
  it("never lists the plan draft: it is reached from Edit Mode on the Strategy Review", () => {
    expect(renderToStaticMarkup(<SidebarNav ai admin />)).not.toContain("/plan/draft");
  });
});
