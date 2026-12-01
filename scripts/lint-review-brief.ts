// Lints review brief files offline: npm run brief:lint -- path/to/brief.md [more.md]
// Exit code 0 when every file has no errors (warnings are printed but pass),
// 1 when any file has an error, 2 when a file cannot be read. The checks that
// need the app's data (metric keys, populations, area codes, source files) run
// in the MCP tool lint_review_brief and on Admin › Review brief.
import { readFileSync } from "node:fs";
import { formatDiagnostics, lintReviewBrief } from "../src/lib/review-brief";

const files = process.argv.slice(2).filter((arg) => arg !== "--");
if (files.length === 0) {
  console.error("Usage: npm run brief:lint -- <brief.md> [more.md]");
  process.exit(2);
}

let failed = false;
for (const file of files) {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    console.error(`${file}: cannot read (${(error as Error).message})`);
    process.exit(2);
  }
  const { ok, diagnostics } = lintReviewBrief(text);
  const errors = diagnostics.filter((d) => d.severity === "error").length;
  const warnings = diagnostics.length - errors;
  if (diagnostics.length > 0) console.log(formatDiagnostics(diagnostics, file));
  console.log(`${file}: ${errors} error${errors === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"}${ok ? " — ok" : ""}`);
  if (!ok) failed = true;
}
process.exit(failed ? 1 : 0);
