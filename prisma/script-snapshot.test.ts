import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SCRIPT_TRANSACTION, refuseExistingSnapshot, setAsideIfUncommitted, snapshotPath, writeNewSnapshot } from "./script-snapshot";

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

  it("moves a snapshot aside when its transaction does not commit, so a retry can reuse the name", async () => {
    const file = path.join(dir, "snap.json");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      setAsideIfUncommitted(file, async () => {
        await writeNewSnapshot(file, { version: 1 });
        throw new Error("could not serialize access");
      }),
    ).rejects.toThrow("could not serialize access");
    const names = await readdir(dir);
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^snap\.json\.not-committed-/);
    expect(() => refuseExistingSnapshot(file)).not.toThrow();
    // A committed run keeps its snapshot where it was written.
    await expect(setAsideIfUncommitted(file, async () => (await writeNewSnapshot(file, { version: 1 }), "ok"))).resolves.toBe("ok");
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ version: 1 });
    // A failure before the snapshot was written leaves nothing to move.
    await expect(setAsideIfUncommitted(path.join(dir, "none.json"), async () => Promise.reject(new Error("drift")))).rejects.toThrow("drift");
    expect(await readdir(dir)).toHaveLength(2);
    error.mockRestore();
  });

  it("runs every script transaction serializably with a 60 s timeout", () => {
    expect(SCRIPT_TRANSACTION).toEqual({ isolationLevel: "Serializable", timeout: 60_000 });
  });
});
