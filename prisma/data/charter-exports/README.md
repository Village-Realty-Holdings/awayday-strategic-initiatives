# Charter exports

Validated structured exports of the approved charter source, read by
`npm run db:import:charters`. Their contract is `src/lib/charter-export.ts`.

- **They are import-time input only.** The application never reads them, and
  `src/lib/charter-export.test.ts` fails if code under `src/` imports one.
- **They are archived here only as a prior import's baseline.** A new export is
  produced from the approved source when it is imported, and records its own
  `source.name` and `source.revision`.
- **No HTML, markup or scripts.** Values are plain text, and the validator
  refuses anything else.

| File | Source | Revision | Status |
| --- | --- | --- | --- |
| `fy27-260930-si-refresh-v1.json` | 260930 Awayday SI Refresh_v1.pdf | v1 | Input of the last FY27 import (ImportRun of 2026-10-27). `legacyHash` = that run's source hash `0970289b…`. Converted unchanged from the former `src/lib/fy27-charters.json` and `src/lib/fy27-plan.ts`. Use it as `--baseline` for the next FY27 import. |
