import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SCRIPT_TRANSACTION, refuseExistingSnapshot, snapshotPath, writeNewSnapshot } from "./script-snapshot";

describe("configure-script snapshot rules", () => {
  let dir = "";
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "si-snapshot-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("uses the default only when --snapshot is absent, and refuses the flag without a file name", () => {
    expect(snapshotPath(["--apply"], ".default.json")).toBe(".default.json");
    expect(snapshotPath(["--apply", "--snapshot", "grow.json"], ".default.json")).toBe("grow.json");
    expect(() => snapshotPath(["--apply", "--snapshot"], ".default.json")).toThrow(/needs a file name/);
    expect(() => snapshotPath(["--snapshot", "--apply"], ".default.json")).toThrow(/needs a file name/);
  });

  it("never overwrites an existing snapshot", async () => {
    const file = path.join(dir, "snap.json");
    expect(() => refuseExistingSnapshot(file)).not.toThrow();
    await writeNewSnapshot(file, { version: 1, changes: [] });
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ version: 1, changes: [] });
    expect(() => refuseExistingSnapshot(file)).toThrow(/already exists/);
    await expect(writeNewSnapshot(file, { version: 1, changes: ["x"] })).rejects.toThrow();
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ version: 1, changes: [] });
    await writeFile(path.join(dir, "other.json"), "{}");
    expect(() => refuseExistingSnapshot(path.join(dir, "other.json"))).toThrow(/already exists/);
  });

  it("runs every script transaction serializably with a 60 s timeout", () => {
    expect(SCRIPT_TRANSACTION).toEqual({ isolationLevel: "Serializable", timeout: 60_000 });
  });
});
