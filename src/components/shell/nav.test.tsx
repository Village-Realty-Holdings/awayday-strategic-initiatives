import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/" }));

import { SidebarNav } from "./nav";

describe("SidebarNav", () => {
  it("shows the plan draft only while it is on", () => {
    expect(renderToStaticMarkup(<SidebarNav admin />)).not.toContain("/plan/draft");
    expect(renderToStaticMarkup(<SidebarNav draft />)).toContain('href="/plan/draft"');
  });
});
