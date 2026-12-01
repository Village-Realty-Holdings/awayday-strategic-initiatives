import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCharterExport } from "./charter-export";
import { charterExport, exportItem } from "./charter-import-fixtures";

// The charter export contract: shape, plain text only, and cross-checks. The
// exports are import-time input, never part of the running application.

const text = (value: unknown) => JSON.stringify(value);

describe("parseCharterExport", () => {
  it("accepts a well-formed export and defaults retired to none", () => {
    const withoutRetired: Record<string, unknown> = { ...charterExport() };
    delete withoutRetired.retired;
    const parsed = parseCharterExport(text(withoutRetired));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.data.retired).toEqual([]);
  });

  it("requires the format, version, source name and revision", () => {
    const parsed = parseCharterExport(text({ ...charterExport(), format: "something-else", formatVersion: 2, source: { name: "Deck" } }));
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.errors.join("\n")).toMatch(/^format:/m);
      expect(parsed.errors.join("\n")).toMatch(/^formatVersion:/m);
      expect(parsed.errors.join("\n")).toMatch(/^source\.revision:/m);
    }
  });

  it("refuses HTML, script URLs and control characters anywhere in the text", () => {
    for (const bad of ["<b>bold</b>", "<script>alert(1)</script>", "see javascript:alert(1)", "bell\u0007"]) {
      const parsed = parseCharterExport(text(charterExport({ initiatives: [exportItem({ objective: bad })] })));
      expect(parsed.ok, bad).toBe(false);
      if (!parsed.ok) expect(parsed.errors[0]).toMatch(/^initiatives\.0\.objective:/);
    }
    // Comparison signs in plain text are fine.
    expect(parseCharterExport(text(charterExport({ initiatives: [exportItem({ target: "<3% (stretch < 2%)" })] }))).ok).toBe(true);
  });

  it("refuses fields it does not know, so nothing unreviewed slips through", () => {
    const parsed = parseCharterExport(text(charterExport({ initiatives: [{ ...exportItem(), html: "x" } as never] })));
    expect(parsed.ok).toBe(false);
  });

  it("cross-checks codes, source keys, areas and retirements", () => {
    const parsed = parseCharterExport(
      text(
        charterExport({
          initiatives: [exportItem(), exportItem({ sourceKey: "alpha:other" }), exportItem({ code: "TEST-SI-003", areaCode: "NOPE" })],
          retired: [
            { code: "TEST-SI-001", effectiveDate: "2026-11-24", reason: "Merged" },
            { code: "TEST-SI-009", effectiveDate: "2026-02-30", reason: "Bad day" },
          ],
        }),
      ),
    );
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      const all = parsed.errors.join("\n");
      expect(all).toMatch(/initiative code TEST-SI-001 appears more than once/);
      expect(all).toMatch(/source key alpha:first-initiative appears more than once/);
      expect(all).toMatch(/area NOPE, which the export does not define/);
      expect(all).toMatch(/TEST-SI-001 is both an initiative and retired/);
      expect(all).toMatch(/retired\.1\.effectiveDate: must be a real day/);
    }
  });

  it("reports unreadable JSON instead of throwing", () => {
    const parsed = parseCharterExport("{ not json");
    expect(parsed).toMatchObject({ ok: false, errors: [expect.stringMatching(/^not valid JSON/)] });
  });
});

describe("archived charter exports", () => {
  const dir = join(process.cwd(), "prisma/data/charter-exports");

  it("all validate against the contract and record their source and revision", () => {
    const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const parsed = parseCharterExport(readFileSync(join(dir, file), "utf8"));
      expect(parsed.ok, `${file}: ${parsed.ok ? "" : parsed.errors.slice(0, 3).join("; ")}`).toBe(true);
      if (parsed.ok) {
        expect(parsed.data.source.name).toBeTruthy();
        expect(parsed.data.source.revision).toBeTruthy();
      }
    }
  });

  it("are never imported by application code", () => {
    const offenders: string[] = [];
    const walk = (d: string) => {
      for (const entry of readdirSync(d, { withFileTypes: true })) {
        const path = join(d, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== "generated") walk(path);
        } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
          const source = readFileSync(path, "utf8");
          if (/charter-exports|fy27-charters\.json/.test(source)) offenders.push(path);
        }
      }
    };
    walk(join(process.cwd(), "src"));
    expect(offenders).toEqual([]);
  });
});
