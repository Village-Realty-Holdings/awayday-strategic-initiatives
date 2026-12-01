import { describe, expect, it } from "vitest";
import config from "../next.config";

describe("retired routes redirect", () => {
  it("sends Reporting (the retired Board Narrative) home, and its old Gantt view to the Timeline", async () => {
    const rules = (await config.redirects!()) as { source: string; destination: string; has?: unknown[] }[];
    const reporting = rules.filter((r) => r.source === "/reporting");
    expect(reporting).toEqual([
      expect.objectContaining({ destination: "/timeline", has: [{ type: "query", key: "view", value: "gantt" }] }),
      expect.objectContaining({ destination: "/" }),
    ]);
    expect(rules.find((r) => r.source === "/narrative")?.destination).toBe("/");
    expect(rules.find((r) => r.source === "/gantt")?.destination).toBe("/timeline");
  });
});
