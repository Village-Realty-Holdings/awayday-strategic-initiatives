import { existsSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";

// Shared safety rules for the one-off configure-* scripts and the reviewed
// corrections runner:
//   * one serializable transaction with a 60 s timeout (a remote database can
//     take longer than Prisma's 5 s default for a few dozen audited writes);
//   * `--snapshot` given without a file name is refused, never read as the default;
//   * an existing snapshot file is never overwritten, so an earlier run's undo
//     record cannot be lost;
//   * the snapshot is written inside the transaction, before it commits, so a
//     failed write rolls the change back and a committed change always has one;
//   * a file write is not part of the database transaction, so when the
//     transaction does not commit, the snapshot written for it is moved aside
//     (never deleted) under a name that says so: it cannot block a retry with
//     the same --snapshot name or be mistaken for a committed run's undo record.

/** Options for every configure-script transaction. */
export const SCRIPT_TRANSACTION = { isolationLevel: "Serializable", timeout: 60_000 } as const;

/** The `--snapshot` file name, or `fallback` when the flag is absent. */
export function snapshotPath(args: readonly string[], fallback: string): string {
  const index = args.indexOf("--snapshot");
  if (index < 0) return fallback;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new Error("--snapshot needs a file name. Nothing was written.");
  return value;
}

/** Refuses before any write when the snapshot file already exists. */
export function refuseExistingSnapshot(path: string): void {
  if (existsSync(path)) throw new Error(`Refusing to apply: ${path} already exists and is never overwritten. Pass a new --snapshot file name. Nothing was written.`);
}

/** Writes a new snapshot file; throws (rolling back the caller's transaction) if the file exists. */
export async function writeNewSnapshot(path: string, body: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(body, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
  written.add(path);
}

const written = new Set<string>();

/**
 * Runs the transaction that writes `path`'s snapshot. If it throws after the
 * snapshot was written, the file is renamed to `<path>.not-committed-<time>`
 * and the error is re-thrown.
 */
export async function setAsideIfUncommitted<T>(path: string, run: () => Promise<T>): Promise<T> {
  try {
    const result = await run();
    written.delete(path);
    return result;
  } catch (error) {
    if (written.delete(path)) {
      const aside = `${path}.not-committed-${new Date().toISOString().replace(/[:.]/g, "-")}`;
      try {
        await rename(path, aside);
        console.error(`The transaction did not report a commit. Its snapshot was moved to ${aside}; check the database before running again.`);
      } catch {
        console.error(`The transaction did not report a commit, and its snapshot ${path} could not be moved aside; check the database and move it by hand before running again.`);
      }
    }
    throw error;
  }
}
