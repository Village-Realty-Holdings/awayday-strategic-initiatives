import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";

// Shared safety rules for the one-off configure-* scripts and the reviewed
// corrections runner:
//   * one serializable transaction with a 60 s timeout (a remote database can
//     take longer than Prisma's 5 s default for a few dozen audited writes);
//   * `--snapshot` given without a file name is refused, never read as the default;
//   * an existing snapshot file is never overwritten, so an earlier run's undo
//     record cannot be lost;
//   * the snapshot is written inside the transaction, before it commits, so a
//     failed write rolls the change back and a committed change always has one.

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
}
