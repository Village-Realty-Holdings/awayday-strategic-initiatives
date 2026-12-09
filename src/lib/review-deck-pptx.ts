// Lays a DeckModel out on the Awayday corporate template (white slides, teal top
// bar, yellow rule under an Arial bold title, navy and teal accents, and the
// logo / teal-yellow-teal footer with "Highly Confidential" and the slide
// number), as a short deck: one strategy-house slide, then the areas two to a
// slide, each SI a scorecard row. The longer words (so-what bodies, the reading
// notes, objectives, updates in full, past-due items by name) go in the speaker
// notes. It adds no wording of its own beyond slide furniture and column labels:
// every line of content is the model's.
//
// pptxgenjs is passed in rather than imported, so the button can load it only
// when clicked and the tests can use the Node build.
//
// PowerPoint does not apply "shrink text on overflow" until a box is edited, so
// sizes here are chosen to fit rather than left to `fit: "shrink"`.

import type PptxGenJS from "pptxgenjs";
import type { DeckArea, DeckModel, DeckSi, DeckSoWhat, DeckStanding, DeckTone } from "@/lib/review-deck";

type Pres = PptxGenJS;
type Slide = PptxGenJS.Slide;
type Runs = PptxGenJS.TextProps[];

// Hex only: pptxgenjs cannot write theme colours, so the palette is set here.
const HEX = {
  ink: "231F20",
  muted: "595959",
  faint: "7F7F7F",
  hollow: "A6A6A6",
  white: "FFFFFF",
  navy: "002060",
  grey: "F2F2F2",
  stripe: "F7F8FA",
  track: "E3E7EE",
  rule: "BFBFBF",
  teal: "267580",
  tealBar: "8BC2C9",
  yellow: "E8C535",
  green: "2E7D32",
  red: "C0392B",
  orange: "E07A3F",
  peach: "FBE5D6",
  rust: "C55A11",
  tile: "DCE3F0",
};

const W = 13.333;
const L = 0.31;
const R = 13.04;
const CW = R - L;
const FONT = "Arial";
const CONTENT = "Title and Content";

const STATUS: Record<DeckTone, { glyph: string; fill: string; text: string }> = {
  up: { glyph: "▲", fill: HEX.green, text: HEX.white },
  down: { glyph: "▼", fill: HEX.red, text: HEX.white },
  on: { glyph: "●", fill: HEX.teal, text: HEX.white },
  watch: { glyph: "◆", fill: HEX.orange, text: HEX.white },
  none: { glyph: "○", fill: HEX.grey, text: HEX.ink },
};

const TONE: Record<DeckSoWhat["tone"], { glyph: string; color: string }> = {
  pos: { glyph: "▲", color: HEX.green },
  neg: { glyph: "▼", color: HEX.red },
  watch: { glyph: "◆", color: HEX.orange },
  note: { glyph: "•", color: HEX.teal },
};

const toneColor = (tone: DeckTone) => (tone === "none" ? HEX.faint : STATUS[tone].fill);

/** Cuts text at a word before `n` characters and marks the cut. */
export function clip(text: string, n: number): string {
  if (text.length <= n) return text;
  const cut = text.lastIndexOf(" ", n - 1);
  return `${text.slice(0, cut > n / 2 ? cut : n - 1)}…`;
}

function defineLayouts(pres: Pres, model: DeckModel, logo: string) {
  pres.defineSlideMaster({
    title: CONTENT,
    background: { color: HEX.white },
    objects: [
      { rect: { x: 0, y: 0, w: W, h: 0.15, fill: { color: HEX.tealBar }, line: { color: HEX.tealBar } } },
      { line: { x: 0.29, y: 0.79, w: 12.75, h: 0, line: { color: HEX.yellow, width: 1.5 } } },
      { rect: { x: 0.31, y: 6.91, w: 5.3, h: 0.05, fill: { color: HEX.tealBar }, line: { color: HEX.tealBar } } },
      { rect: { x: 5.98, y: 6.91, w: 1.4, h: 0.05, fill: { color: HEX.yellow }, line: { color: HEX.yellow } } },
      { rect: { x: 7.76, y: 6.91, w: 5.3, h: 0.05, fill: { color: HEX.tealBar }, line: { color: HEX.tealBar } } },
      { image: { data: logo, x: 0.31, y: 6.99, w: 1.72, h: 0.37, altText: "Awayday" } },
      { text: { text: `${model.title} · ${model.confidential}`, options: { x: 7.9, y: 7.06, w: 4.75, h: 0.22, fontSize: 8, fontFace: FONT, color: HEX.ink, align: "right", margin: 0 } } },
      { placeholder: { options: { name: "title", type: "title", x: L, y: 0.3, w: CW, h: 0.49, fontSize: 22, fontFace: FONT, bold: true, color: HEX.ink, margin: 0, valign: "middle", align: "left" }, text: "" } },
    ],
    slideNumber: { x: 12.7, y: 7.04, w: 0.36, h: 0.25, fontSize: 11, fontFace: FONT, color: HEX.ink, align: "right", margin: 0 },
  });
}

/** A status pill; long labels get smaller type so they stay on one or two lines. */
function pill(pres: Pres, slide: Slide, tone: DeckTone, label: string, x: number, y: number, w: number, h: number, base: number) {
  const s = STATUS[tone];
  const fontSize = label.length > 44 ? base - 2.5 : label.length > 34 ? base - 2 : label.length > 24 ? base - 1 : base;
  slide.addText(`${s.glyph}  ${label}`, {
    shape: pres.ShapeType.roundRect,
    rectRadius: 0.12,
    x,
    y,
    w,
    h,
    fill: { color: s.fill },
    line: { color: tone === "none" ? HEX.rule : s.fill, width: 0.75 },
    color: s.text,
    fontSize,
    bold: true,
    align: "center",
    valign: "middle",
    margin: [1, 4, 1, 4],
    objectName: "Status",
  });
}

function chip(pres: Pres, slide: Slide, text: string, x: number, y: number, w: number, fill: string, color: string, objectName: string) {
  slide.addText(text, { shape: pres.ShapeType.roundRect, rectRadius: 0.1, x, y, w, h: 0.24, fill: { color: fill }, line: { color: fill === HEX.white ? HEX.rule : fill }, color, fontSize: 8.5, bold: true, align: "center", valign: "middle", margin: 0, objectName });
}

function bar(pres: Pres, slide: Slide, x: number, y: number, w: number, share: number | null, color: string, objectName: string) {
  slide.addShape(pres.ShapeType.roundRect, { x, y, w, h: 0.11, rectRadius: 0.05, fill: { color: HEX.track }, line: { color: HEX.track }, objectName });
  if (share !== null && share > 0) {
    slide.addShape(pres.ShapeType.roundRect, { x, y, w: Math.max(0.11, w * Math.min(1, share)), h: 0.11, rectRadius: 0.05, fill: { color }, line: { color }, objectName: `${objectName} fill` });
  }
}

const bullets = (items: readonly { head: string; body: string | null }[]) => items.map((i) => `• ${i.head}${i.body ? ` ${i.body}` : ""}`).join("\n");

/** A standings line's headline figure: YTD where it has one, else the month. */
const headline = (line: DeckStanding) => (line.ytd === "—" ? line.month : line.ytd);

const targets = (model: DeckModel, line: DeckStanding, stretch: string) =>
  [model.showGoal && line.goal !== "—" ? `2026 goal ${line.goal}` : null, line.fy27 !== "—" ? `FY27 ${line.fy27.replace(" / ", stretch)}` : null].filter(Boolean).join("   ·   ");

/** A secondary measure without the stem it shares with the main one: "ex-OTA: +0.6%" under "TRevPAR growth vs PY, reported". */
const sameStem = (main: string, line: string) => {
  const [stem, ...rest] = line.split(", ");
  return rest.length && main.startsWith(`${stem}, `) ? rest.join(", ") : line;
};

// ── Strategy house ──────────────────────────────────────────────────────────

function houseSlide(pres: Pres, model: DeckModel) {
  const s = pres.addSlide({ masterName: CONTENT, sectionTitle: "Strategy house" });
  s.addText("Strategy house", { placeholder: "title" });
  s.addText(model.title.toUpperCase(), { x: L, y: 0.95, w: 8.6, h: 0.3, fontSize: 12, bold: true, color: HEX.teal, margin: 0, valign: "middle" });

  // Roof: mission and goal.
  s.addShape(pres.ShapeType.triangle, { x: L, y: 1.3, w: CW, h: 0.95, fill: { color: HEX.navy }, line: { color: HEX.navy }, objectName: "Roof" });
  const roof: Runs = [];
  if (model.mission) roof.push({ text: model.mission.toUpperCase(), options: { bold: true, fontSize: 9.5, color: HEX.yellow, breakLine: !!model.goal } });
  if (model.goal) roof.push({ text: model.goal, options: { bold: true, fontSize: 11.5, color: HEX.white } });
  if (roof.length > 0) s.addText(roof, { x: L + CW * 0.27, y: 1.75, w: CW * 0.46, h: 0.48, align: "center", valign: "middle", margin: 0, objectName: "Mission" });

  // Financials: the summary cards.
  let y = 2.33;
  const n = model.kpis.length;
  if (n > 0) {
    const gap = 0.12;
    const tw = (CW - (n - 1) * gap) / n;
    model.kpis.forEach((k, i) => {
      const x = L + i * (tw + gap);
      s.addShape(pres.ShapeType.rect, { x, y, w: tw, h: 0.86, fill: { color: HEX.tile }, line: { color: HEX.tile }, objectName: `KPI ${i + 1}` });
      s.addText(
        [
          { text: `${k.label.toUpperCase()}  `, options: { fontSize: 9, bold: true, color: HEX.teal } },
          { text: [k.scope, k.basis].filter(Boolean).join(" · "), options: { fontSize: 8, color: HEX.ink, breakLine: true } },
          { text: k.value, options: { fontSize: 20, bold: true, color: HEX.navy, breakLine: true } },
          { text: clip(k.note, 70), options: { fontSize: 9, color: HEX.ink } },
        ],
        { x: x + 0.12, y: y + 0.05, w: tw - 0.24, h: 0.76, valign: "middle", margin: 0, objectName: `KPI ${i + 1} text` },
      );
    });
    y += 0.96;
  }

  // Summary headlines, two to a row (their bodies go to the notes).
  const heads = model.summary.slice(0, 6);
  const hw = (CW - 0.2) / 2;
  heads.forEach((item, i) => {
    const t = TONE[item.tone];
    s.addText(
      [
        { text: `${t.glyph} `, options: { color: t.color, bold: true } },
        { text: clip(item.head, 95), options: { color: HEX.ink } },
      ],
      { x: L + (i % 2) * (hw + 0.2), y: y + Math.floor(i / 2) * 0.27, w: hw, h: 0.26, fontSize: 10, bold: true, margin: 0, valign: "middle", objectName: `So what ${i + 1}` },
    );
  });
  if (heads.length === 0) s.addText(model.noSummary, { x: L, y, w: CW, h: 0.26, fontSize: 10, italic: true, color: HEX.ink, margin: 0, valign: "middle" });

  // Pillars: one column each.
  const pillars = model.areas.filter((a) => !a.enabler);
  const enablers = model.areas.filter((a) => a.enabler);
  const py = y + Math.max(1, Math.ceil(heads.length / 2)) * 0.27 + 0.1;
  const ph = (enablers.length > 0 ? 5.83 : 6.8) - py;
  const pg = 0.12;
  const pw = pillars.length > 0 ? (CW - (pillars.length - 1) * pg) / pillars.length : CW;
  pillars.forEach((area, i) => {
    const x = L + i * (pw + pg);
    s.addShape(pres.ShapeType.rect, { x, y: py, w: pw, h: ph, fill: { color: HEX.grey }, line: { color: HEX.rule, width: 0.75 }, objectName: `${area.short} column` });
    s.addText(area.kicker.replace(/^Pillar /, ""), { x, y: py, w: pw, h: 0.32, fill: { color: HEX.teal }, color: HEX.white, fontSize: 11, bold: true, align: "center", valign: "middle", margin: [1, 4, 1, 4], objectName: `${area.short} name` });
    const [main, ...rest] = area.standings;
    const runs: Runs = [];
    if (main) {
      runs.push(
        { text: main.measure, options: { fontSize: 9, color: HEX.ink, breakLine: true } },
        { text: headline(main), options: { fontSize: 18, bold: true, color: HEX.navy, breakLine: true } },
        { text: main.ytd === "—" ? model.monthName : main.month === "—" ? "YTD" : `YTD · ${model.monthName.slice(0, 3)} ${main.month}`, options: { fontSize: 9, color: HEX.ink, breakLine: true } },
        { text: targets(model, main, " / ").replace(/ {3}· {3}/g, " · "), options: { fontSize: 8.5, bold: true, color: HEX.ink, breakLine: rest.length > 0 } },
      );
      rest.forEach((line, j) => {
        runs.push({ text: `${sameStem(main.measure, line.measure)}: ${headline(line)}${line.status.label === "—" ? "" : ` · ${STATUS[line.status.tone].glyph} ${line.status.label}`}`, options: { fontSize: 8.5, italic: true, color: toneColor(line.status.tone), breakLine: j < rest.length - 1, paraSpaceBefore: 3 } });
      });
    } else {
      runs.push({ text: area.measure.lines[0] ?? "", options: { fontSize: 9, italic: true, color: HEX.ink } });
    }
    s.addText(runs, { x: x + 0.1, y: py + 0.38, w: pw - 0.2, h: ph - 0.84, valign: "top", margin: 0, paraSpaceAfter: 1, objectName: `${area.short} figures` });
    pill(pres, s, area.status.tone, area.status.label, x + 0.1, py + ph - 0.43, pw - 0.2, 0.36, 9);
  });

  // Foundation: the enablers.
  if (enablers.length > 0) {
    const ey = 5.93;
    const eh = 0.86;
    s.addShape(pres.ShapeType.rect, { x: L, y: ey, w: CW, h: eh, fill: { color: HEX.navy }, line: { color: HEX.navy }, objectName: "Enablers" });
    s.addText("ENABLERS", { x: L, y: ey, w: 1.1, h: eh, fontSize: 10, bold: true, color: HEX.yellow, align: "center", valign: "middle", margin: 0 });
    const ew = (CW - 1.1 - 0.08 * enablers.length) / enablers.length;
    enablers.forEach((area, i) => {
      const counts = new Map<string, number>();
      for (const si of area.sis) counts.set(si.status.label, (counts.get(si.status.label) ?? 0) + 1);
      const sis = `${area.sis.length} SI${area.sis.length === 1 ? "" : "s"}${counts.size ? ` · ${[...counts].map(([label, k]) => `${k} ${label.toLowerCase()}`).join(", ")}` : ""}`;
      const main = area.standings[0];
      const figure = main ? `${headline(main)} ${main.ytd === "—" ? model.monthName : "YTD"} · ${STATUS[area.status.tone].glyph} ${area.status.label}` : "No measure value yet";
      s.addText(
        [
          { text: area.short, options: { bold: true, fontSize: 10.5, color: HEX.white, breakLine: true } },
          { text: figure, options: { fontSize: 8.5, color: HEX.tealBar, breakLine: true } },
          { text: sis, options: { fontSize: 8.5, color: HEX.white } },
        ],
        { x: L + 1.1 + i * (ew + 0.08), y: ey + 0.06, w: ew, h: eh - 0.12, valign: "middle", margin: [0, 4, 0, 4], objectName: `${area.short} enabler` },
      );
    });
  }

  const notes = [`Summary\n${model.summary.length ? bullets(model.summary) : model.noSummary}`];
  if (model.reading.length) notes.push(`Reading ${model.monthName}\n${bullets(model.reading)}`);
  s.addNotes(notes.join("\n\n"));
}

// ── Area pages: scorecard rows ──────────────────────────────────────────────

// Columns, as offsets from L and widths, in inches.
const COL = {
  name: [0, 3.05],
  status: [3.15, 1.1],
  pct: [4.35, 1.15],
  kpi: [5.62, 2.45],
  ms: [8.2, 1.65],
  dep: [9.97, 0.95],
  upd: [11.02, 1.71],
} as const;
type Col = keyof typeof COL;
const colX = (k: Col) => L + COL[k][0];
const colW = (k: Col) => COL[k][1];

const BAND = 0.5;
const LABELS = 0.28;
const ROW_MAX = 0.62;
/** Most SI rows on one slide; an area with more runs over slides of its own. */
export const ROWS_PER_SLIDE = 9;

function siRow(pres: Pres, s: Slide, model: DeckModel, si: DeckSi, i: number, y: number, h: number) {
  const mid = y + h / 2;
  const tag = `SI ${i + 1}`;
  if (i % 2 === 1) s.addShape(pres.ShapeType.rect, { x: L, y, w: CW, h, fill: { color: HEX.stripe }, line: { color: HEX.stripe }, objectName: `${tag} stripe` });

  // Name and lead.
  const who = si.retired ? `${si.lead} · ${si.retired}` : si.lead;
  s.addText(
    [
      { text: clip(si.name, 70), options: { bold: true, fontSize: 10, color: HEX.ink, breakLine: true } },
      { text: clip(who, 60), options: { fontSize: 8, color: HEX.muted } },
    ],
    { x: colX("name") + 0.05, y, w: colW("name") - 0.05, h, margin: 0, valign: "middle", objectName: `${tag} name` },
  );

  // Status.
  const st = STATUS[si.status.tone];
  chip(pres, s, `${st.glyph} ${si.status.label}`, colX("status"), mid - 0.12, colW("status"), si.status.tone === "none" ? HEX.white : st.fill, si.status.tone === "none" ? HEX.faint : HEX.white, `${tag} status`);

  // % complete.
  const tracked = si.pct !== "—";
  s.addText(tracked ? si.pct : "not tracked", { x: colX("pct"), y: mid - 0.25, w: colW("pct"), h: 0.2, fontSize: tracked ? 11 : 8, bold: tracked, italic: !tracked, color: tracked ? HEX.navy : HEX.faint, margin: 0, valign: "bottom", objectName: `${tag} % complete` });
  bar(pres, s, colX("pct"), mid, colW("pct") - 0.1, si.pctShare, HEX.teal, `${tag} % complete bar`);

  // Primary KPI against target.
  if (si.kpi) {
    s.addText(clip(si.kpi.name, 42), { x: colX("kpi"), y: mid - 0.3, w: colW("kpi"), h: 0.15, fontSize: 7.5, color: HEX.muted, margin: 0, valign: "top", objectName: `${tag} KPI` });
    bar(pres, s, colX("kpi"), mid - 0.1, colW("kpi") - 0.1, si.kpi.progress, HEX.navy, `${tag} KPI bar`);
    s.addText(
      [
        { text: si.kpi.now ?? "no reading", options: { bold: true, color: si.kpi.now ? HEX.navy : HEX.orange } },
        { text: `  →  ${si.kpi.target ? clip(si.kpi.target, 22) : "no target"}`, options: { color: HEX.ink } },
      ],
      { x: colX("kpi"), y: mid + 0.05, w: colW("kpi"), h: 0.18, fontSize: 8, margin: 0, valign: "top", objectName: `${tag} KPI vs target` },
    );
  } else {
    s.addText(si.goingFor ? clip(`Going for: ${si.goingFor}`, 70) : "No KPI yet", { x: colX("kpi"), y: mid - 0.15, w: colW("kpi"), h: 0.3, fontSize: 7.5, italic: true, color: HEX.muted, margin: 0, valign: "top", objectName: `${tag} KPI` });
  }

  // Milestones: a dot each, done then past due then upcoming.
  const { done, total, late, next } = si.milestoneCount;
  const d = 0.13;
  for (let j = 0; j < Math.min(total, 9); j++) {
    const fill = j < done ? HEX.teal : j < done + late.length ? HEX.red : null;
    s.addShape(pres.ShapeType.ellipse, { x: colX("ms") + j * (d + 0.05), y: mid - 0.2, w: d, h: d, fill: { color: fill ?? HEX.white }, line: { color: fill ?? HEX.hollow, width: 0.75 }, objectName: `${tag} milestone ${j + 1}` });
  }
  const ms: Runs = [{ text: total ? `${done}/${total}` : "None", options: { bold: true, color: HEX.ink } }];
  if (late.length) ms.push({ text: `  ·  ${late.length} late`, options: { bold: true, color: HEX.red } });
  if (next) ms.push({ text: `  ·  next ${next.day}`, options: { color: HEX.muted } });
  s.addText(ms, { x: colX("ms"), y: total ? mid : mid - 0.09, w: colW("ms") + 0.1, h: 0.18, fontSize: 7.5, margin: 0, valign: "top", objectName: `${tag} milestones` });

  // Dependencies: open, and how many are late.
  const dep = si.dependencies;
  s.addText(
    [
      { text: `${dep.open}`, options: { fontSize: 15, bold: true, color: dep.open ? HEX.navy : HEX.hollow } },
      { text: " open", options: { fontSize: 8, color: HEX.muted, breakLine: dep.late.length > 0 } },
      ...(dep.late.length ? [{ text: `${dep.late.length} late`, options: { fontSize: 8, bold: true, color: HEX.red } }] : []),
    ],
    { x: colX("dep"), y, w: colW("dep"), h, margin: 0, valign: "middle", align: "center", objectName: `${tag} dependencies` },
  );

  // The month's update.
  if (si.updated) s.addText(clip(si.latest, 80), { x: colX("upd"), y: y + 0.04, w: colW("upd"), h: h - 0.08, fontSize: 8, color: HEX.ink, margin: 0, valign: "middle", objectName: `${tag} update` });
  else chip(pres, s, `No ${model.monthName} update`, colX("upd") + 0.05, mid - 0.12, colW("upd") - 0.1, HEX.peach, HEX.rust, `${tag} update`);
}

function areaBlock(pres: Pres, s: Slide, model: DeckModel, area: DeckArea, sis: readonly DeckSi[], first: number, y: number, rowH: number) {
  // Band: name and owners on the left; the measure, YTD and targets in the middle; status on the right.
  s.addShape(pres.ShapeType.rect, { x: L, y, w: CW, h: BAND, fill: { color: HEX.navy }, line: { color: HEX.navy }, objectName: `${area.short} band` });
  s.addText(
    [
      { text: area.short, options: { bold: true, fontSize: 15, color: HEX.white, breakLine: !!area.owners } },
      { text: area.owners ? clip(area.owners, 52) : "", options: { fontSize: 8, color: HEX.tealBar } },
    ],
    { x: L + 0.12, y, w: 3.0, h: BAND, margin: 0, valign: "middle", objectName: `${area.short} name` },
  );
  const main = area.standings[0];
  const strip: Runs = main
    ? [
        { text: headline(main), options: { fontSize: 18, bold: true, color: HEX.white } },
        { text: `  ${main.ytd === "—" ? model.monthName : "YTD"}   `, options: { fontSize: 9, color: HEX.white } },
        { text: main.measure, options: { fontSize: 9, color: HEX.tealBar, breakLine: true } },
        { text: targets(model, main, " · stretch "), options: { fontSize: 8.5, color: HEX.white } },
      ]
    : [{ text: `${area.measure.label === "Not set" ? "Measure not set" : area.measure.label} · ${area.measure.lines[0] ?? ""}`, options: { fontSize: 9, italic: true, color: HEX.tealBar } }];
  s.addText(strip, { x: L + 3.15, y, w: 6.9, h: BAND, margin: 0, valign: "middle", objectName: `${area.short} measure` });
  pill(pres, s, area.status.tone, area.status.label, R - 2.55, y + 0.1, 2.45, 0.3, 9);

  // Column labels.
  const ly = y + BAND + 0.03;
  const labels: [Col, string][] = [["name", "Strategic initiative · lead"], ["status", "Status"], ["pct", "% complete"], ["kpi", "Primary KPI vs target"], ["ms", "Milestones"], ["dep", "Dependencies"], ["upd", `${model.monthName} update`]];
  for (const [k, text] of labels) {
    s.addText(text.toUpperCase(), { x: colX(k) + (k === "name" ? 0.05 : 0), y: ly, w: colW(k), h: 0.2, fontSize: 7, bold: true, color: HEX.teal, margin: 0, valign: "middle", align: k === "dep" ? "center" : "left" });
  }
  s.addShape(pres.ShapeType.line, { x: L, y: ly + 0.22, w: CW, h: 0, line: { color: HEX.rule, width: 0.75 } });

  const top = y + BAND + LABELS;
  if (sis.length === 0) {
    s.addText("No strategic initiatives in this area.", { x: L + 0.05, y: top + 0.05, w: CW, h: 0.3, fontSize: 9, italic: true, color: HEX.muted, margin: 0 });
    return;
  }
  sis.forEach((si, i) => siRow(pres, s, model, si, first + i, top + i * rowH, rowH));
}

const itemText = (label: string, items: readonly { title: string; owner: string | null; day: string }[]) =>
  items.length ? ` ${label}: ${items.map((i) => `${i.title} (${[i.owner, i.day].filter(Boolean).join(", ")})`).join("; ")}.` : "";

/** Everything the rows leave out, SI by SI, for whoever presents. */
function areaNotes(model: DeckModel, area: DeckArea, sis: readonly DeckSi[]): string {
  const lines = [area.name];
  if (area.soWhats.length) lines.push(bullets(area.soWhats));
  for (const si of sis) {
    const kpis = si.metrics.map(([name, baseline, now, target]) => `${name}: now ${now} vs target ${target} (from ${baseline})`).join("; ");
    const m = si.milestoneCount;
    const d = si.dependencies;
    lines.push(
      [
        `\n${si.name} (${si.status.label}; ${si.pct === "—" ? "% complete not tracked" : `${si.pct} complete`}; lead ${si.lead}).`,
        si.objective ? ` ${si.objective.split(/\r?\n/).find((l) => l.trim()) ?? ""}` : "",
        ` KPIs: ${kpis || "none"}.`,
        si.updated ? ` Latest: ${si.latest} Next: ${si.next}` : ` No ${model.monthName} update.`,
        ` Milestones ${m.done}/${m.total} done.`,
        itemText("Past due", m.late),
        m.next ? ` Next: ${m.next.title} (${m.next.day}).` : "",
        ` Dependencies ${d.open} open.`,
        itemText("Past due", d.late),
        d.next ? ` Next: ${d.next.title} (${[d.next.owner, d.next.day].filter(Boolean).join(", ")}).` : "",
      ].join(""),
    );
  }
  return lines.join("\n");
}

export type DeckPart = { area: DeckArea; sis: DeckSi[]; first: number; continued: boolean };

/**
 * Areas two to a slide, in the model's order, while their SIs fit; an area with
 * more SIs than a slide holds goes over slides of its own.
 */
export function pageAreas(areas: readonly DeckArea[], perSlide = ROWS_PER_SLIDE): DeckPart[][] {
  const parts: DeckPart[] = areas.flatMap((area) => {
    if (area.sis.length <= perSlide) return [{ area, sis: [...area.sis], first: 0, continued: false }];
    const chunks: DeckPart[] = [];
    for (let i = 0; i < area.sis.length; i += perSlide) chunks.push({ area, sis: area.sis.slice(i, i + perSlide), first: i, continued: i > 0 });
    return chunks;
  });
  const rows = (p: DeckPart) => Math.max(1, p.sis.length);
  const pages: DeckPart[][] = [];
  for (let i = 0; i < parts.length; ) {
    const [a, b] = [parts[i], parts[i + 1]];
    if (b && rows(a) + rows(b) <= perSlide) {
      pages.push([a, b]);
      i += 2;
    } else {
      pages.push([a]);
      i += 1;
    }
  }
  return pages;
}

const pageTitle = (parts: readonly DeckPart[]) => parts.map((p) => `${p.area.short}${p.continued ? " (continued)" : ""}`).join(" and ");

function areaSlide(pres: Pres, model: DeckModel, parts: readonly DeckPart[]) {
  const title = pageTitle(parts);
  const s = pres.addSlide({ masterName: CONTENT, sectionTitle: title });
  s.addText(title, { placeholder: "title" });
  s.addText(
    [
      { text: "● ", options: { color: HEX.teal, fontSize: 12 } },
      { text: "done   " },
      { text: "● ", options: { color: HEX.red, fontSize: 12 } },
      { text: "past due   " },
      { text: "○ ", options: { color: HEX.hollow, fontSize: 12 } },
      { text: "upcoming milestones" },
    ],
    { x: R - 4.2, y: 0.38, w: 4.2, h: 0.3, fontSize: 8, color: HEX.muted, align: "right", margin: 0, objectName: "Legend" },
  );
  const gap = 0.15;
  const avail = 6.8 - 0.95 - gap * (parts.length - 1) - (BAND + LABELS) * parts.length;
  const rows = parts.reduce((t, p) => t + Math.max(1, p.sis.length), 0);
  const rowH = Math.min(ROW_MAX, avail / rows);
  let y = 0.95;
  for (const p of parts) {
    areaBlock(pres, s, model, p.area, p.sis, p.first, y, rowH);
    y += BAND + LABELS + rowH * Math.max(1, p.sis.length) + gap;
  }
  s.addNotes(parts.map((p) => areaNotes(model, p.area, p.sis)).join("\n\n"));
}

/**
 * The deck for one review month. `logo` is the Awayday logo as
 * "image/png;base64,…" (a data URL without its "data:" prefix also works).
 */
export function renderReviewDeck(Pptx: new () => Pres, model: DeckModel, logo: string): Pres {
  const pres = new Pptx();
  pres.layout = "LAYOUT_WIDE";
  pres.title = model.title;
  pres.author = "Awayday Strategy";
  pres.company = "Awayday";
  pres.theme = { headFontFace: FONT, bodyFontFace: FONT };
  defineLayouts(pres, model, logo.replace(/^data:/, ""));

  pres.addSection({ title: "Strategy house" });
  houseSlide(pres, model);
  for (const parts of pageAreas(model.areas)) {
    pres.addSection({ title: pageTitle(parts) });
    areaSlide(pres, model, parts);
  }
  return pres;
}
