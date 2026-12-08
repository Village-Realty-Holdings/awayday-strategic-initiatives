// Lays a DeckModel out on the Awayday corporate template (white slides, teal top
// bar, yellow rule under an Arial bold title, yellow section headers, navy and
// teal accents, and the logo / teal-yellow-teal footer with "Highly
// Confidential" and the slide number). It adds no wording of its own beyond
// slide furniture and section headers: every line of content is the model's.
//
// pptxgenjs is passed in rather than imported, so the button can load it only
// when clicked and the tests can use the Node build.

import type PptxGenJS from "pptxgenjs";
import type { DeckArea, DeckModel, DeckSi, DeckSoWhat, DeckTone } from "@/lib/review-deck";

type Pres = PptxGenJS;
type Slide = PptxGenJS.Slide;
type Cell = PptxGenJS.TableCell;

// Hex only: pptxgenjs cannot write theme colours, so the palette is set here.
const HEX = {
  black: "000000",
  ink: "231F20",
  white: "FFFFFF",
  navy: "002060",
  grey: "F2F2F2",
  rule: "BFBFBF",
  teal: "267580",
  tealBar: "8BC2C9",
  yellow: "E8C535",
  green: "2E7D32",
  red: "C0392B",
  orange: "E07A3F",
  tile: "DCE3F0",
};

const W = 13.333;
const L = 0.31;
const R = 13.04;
const CW = R - L;
const FONT = "Arial";

const STATUS: Record<DeckTone, { glyph: string; fill: string; text: string }> = {
  up: { glyph: "▲", fill: HEX.green, text: HEX.white },
  down: { glyph: "▼", fill: HEX.red, text: HEX.white },
  on: { glyph: "●", fill: HEX.teal, text: HEX.white },
  watch: { glyph: "◆", fill: HEX.orange, text: HEX.white },
  none: { glyph: "○", fill: HEX.grey, text: HEX.black },
};

const TONE: Record<DeckSoWhat["tone"], { glyph: string; label: string; color: string }> = {
  pos: { glyph: "▲", label: "Positive", color: HEX.green },
  neg: { glyph: "▼", label: "Negative", color: HEX.red },
  watch: { glyph: "◆", label: "Watch", color: HEX.orange },
  note: { glyph: "•", label: "Note", color: HEX.teal },
};

const CONTENT = "Title and Content";
const COVER = "Cover";

const kicker = (): PptxGenJS.TextPropsOptions => ({ x: L, y: 0.95, w: 8.6, h: 0.3, fontSize: 12, bold: true, color: HEX.teal, margin: 0, valign: "middle", align: "left", objectName: "Kicker" });
const cell = (text: string, options: PptxGenJS.TableCellProps = {}): Cell => ({ text, options });
const rowBorder = (): [PptxGenJS.BorderProps, PptxGenJS.BorderProps, PptxGenJS.BorderProps, PptxGenJS.BorderProps] => [{ type: "none" }, { type: "none" }, { pt: 0.75, color: HEX.rule }, { type: "none" }];
const headBorder = (): [PptxGenJS.BorderProps, PptxGenJS.BorderProps, PptxGenJS.BorderProps, PptxGenJS.BorderProps] => [{ type: "none" }, { type: "none" }, { pt: 1, color: HEX.black }, { type: "none" }];

function defineLayouts(pres: Pres, model: DeckModel, logo: string) {
  const topBar = { rect: { x: 0, y: 0, w: W, h: 0.15, fill: { color: HEX.tealBar }, line: { color: HEX.tealBar } } };
  const yellowRule = { line: { x: 0.29, y: 0.79, w: 12.75, h: 0, line: { color: HEX.yellow, width: 1.5 } } };
  pres.defineSlideMaster({ title: COVER, background: { color: HEX.white }, objects: [topBar, yellowRule] });
  pres.defineSlideMaster({
    title: CONTENT,
    background: { color: HEX.white },
    objects: [
      topBar,
      yellowRule,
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

function pill(pres: Pres, slide: Slide, tone: DeckTone, label: string, x: number, y: number, w: number) {
  const s = STATUS[tone];
  slide.addText(`${s.glyph}  ${label}`, {
    shape: pres.ShapeType.roundRect,
    rectRadius: 0.15,
    x,
    y,
    w,
    h: 0.34,
    fill: { color: s.fill },
    line: { color: tone === "none" ? HEX.rule : s.fill, width: 0.75 },
    color: s.text,
    fontSize: 10.5,
    bold: true,
    align: "center",
    valign: "middle",
    margin: [2, 6, 2, 6],
    fit: "shrink",
    objectName: "Status",
  });
}

/** A yellow section header, as on the template's "Key performance indicators" box. */
function header(slide: Slide, text: string, x: number, y: number, w: number) {
  slide.addText(text, { x, y, w, h: 0.34, fill: { color: HEX.yellow }, line: { color: HEX.black, width: 1 }, color: HEX.black, fontSize: 13, bold: true, align: "center", valign: "middle", margin: [2, 6, 2, 6], objectName: `${text} header` });
}

function soWhatCard(pres: Pres, slide: Slide, item: DeckSoWhat, x: number, y: number, w: number, h: number, i: number, small: boolean) {
  const t = TONE[item.tone];
  slide.addShape(pres.ShapeType.rect, { x, y, w, h, fill: { color: HEX.grey }, line: { color: HEX.grey }, objectName: `So what ${i + 1}` });
  const runs: PptxGenJS.TextProps[] = [
    { text: `${t.glyph} ${t.label.toUpperCase()}   `, options: { fontSize: 9.5, bold: true, color: t.color } },
    { text: item.head, options: { fontSize: small ? 11 : 12, bold: true, color: HEX.navy, breakLine: !!item.body } },
  ];
  if (item.body) runs.push({ text: item.body, options: { fontSize: small ? 10 : 10.5, color: HEX.ink, paraSpaceBefore: 3 } });
  slide.addText(runs, { x: x + 0.14, y: y + 0.09, w: w - 0.28, h: h - 0.18, valign: "top", margin: 0, fit: "shrink", objectName: `So what ${i + 1} text` });
}

/** So-what cards two to a row from `top` to `bottom`; an odd last card spans the width. */
function soWhatGrid(pres: Pres, slide: Slide, items: readonly DeckSoWhat[], x: number, w: number, top: number, bottom: number, maxH: number) {
  const n = items.length;
  const rows = Math.ceil(n / 2);
  const gx = 0.18;
  const gy = 0.12;
  const cw = (w - gx) / 2;
  const ch = Math.min(maxH, (bottom - top - (rows - 1) * gy) / rows);
  items.forEach((item, i) => soWhatCard(pres, slide, item, x + (i % 2) * (cw + gx), top + Math.floor(i / 2) * (ch + gy), n % 2 && i === n - 1 ? w : cw, ch, i, rows >= 3));
}

function note(slide: Slide, text: string, x: number, y: number, w: number) {
  slide.addText(text, { x, y, w, h: 0.3, fontSize: 10.5, italic: true, color: HEX.ink, margin: 0 });
}

function coverSlide(pres: Pres, model: DeckModel, logo: string) {
  const s = pres.addSlide({ masterName: COVER, sectionTitle: "Overview" });
  s.addImage({ data: logo, x: 0.97, y: 1.3, w: 4.2, h: (4.2 * 0.37) / 1.72, altText: "Awayday" });
  s.addText(model.cover.eyebrow.toUpperCase(), { x: 1.01, y: 2.45, w: 9.5, h: 0.3, fontSize: 12, bold: true, color: HEX.teal, margin: 0 });
  s.addText(model.title, { x: 1.01, y: 2.8, w: 11, h: 0.7, fontSize: 28, bold: true, color: HEX.ink, margin: 0 });
  s.addText(model.cover.lead, { x: 1.01, y: 3.5, w: 11, h: 0.4, fontSize: 16, color: HEX.ink, margin: 0 });
  s.addText(
    model.cover.details.map((text, i, all) => ({ text, options: { breakLine: i < all.length - 1 } })),
    { x: 1.01, y: 4.2, w: 7, h: 1.2, fontSize: 13, color: HEX.ink, margin: 0, paraSpaceAfter: 3, valign: "top" },
  );
  const roof: PptxGenJS.TextProps[] = [];
  if (model.cover.mission) roof.push({ text: model.cover.mission.toUpperCase(), options: { breakLine: !!model.cover.goal, bold: true, color: HEX.teal, fontSize: 10 } });
  if (model.cover.goal) roof.push({ text: model.cover.goal, options: { fontSize: 12, color: HEX.ink } });
  if (roof.length > 0) s.addText(roof, { x: 1.01, y: 5.75, w: 8, h: 0.6, margin: 0, valign: "top" });
  s.addText(model.confidential, { x: 8.2, y: 7.0, w: 4.95, h: 0.4, fontSize: 18, bold: true, italic: true, color: HEX.ink, align: "right", margin: 0 });
}

function summarySlide(pres: Pres, model: DeckModel) {
  const s = pres.addSlide({ masterName: CONTENT, sectionTitle: "Overview" });
  s.addText("Summary", { placeholder: "title" });
  s.addText(model.title.toUpperCase(), kicker());
  let top = 1.45;
  const n = model.kpis.length;
  if (n > 0) {
    const gap = 0.2;
    const tw = (CW - (n - 1) * gap) / n;
    model.kpis.forEach((kpi, i) => {
      const x = L + i * (tw + gap);
      s.addShape(pres.ShapeType.rect, { x, y: top, w: tw, h: 1.75, fill: { color: HEX.tile }, line: { color: HEX.tile }, objectName: `KPI ${i + 1}` });
      s.addText(
        [
          { text: kpi.label.toUpperCase(), options: { fontSize: 10, bold: true, color: HEX.teal, breakLine: true } },
          { text: kpi.scope, options: { fontSize: 9, color: HEX.ink, breakLine: true } },
          { text: kpi.value, options: { fontSize: 25, bold: true, color: HEX.navy, breakLine: true } },
          { text: kpi.note, options: { fontSize: 10, color: HEX.ink, breakLine: true } },
          { text: kpi.basis, options: { fontSize: 9, color: HEX.ink } },
        ],
        { x: x + 0.18, y: top + 0.1, w: tw - 0.36, h: 1.55, valign: "top", margin: 0, fit: "shrink", objectName: `KPI ${i + 1} text` },
      );
    });
    top += 1.95;
  }
  header(s, "So what", L, top, CW);
  if (model.summary.length > 0) soWhatGrid(pres, s, model.summary, L, CW, top + 0.5, 6.78, 1.45);
  else note(s, model.noSummary, L, top + 0.5, CW);
}

function readingGrid(slide: Slide, model: DeckModel, top: number, bottom: number) {
  const n = model.reading.length;
  const cols = Math.min(n, 3);
  const rows = Math.ceil(n / cols);
  const gap = 0.25;
  const rw = (CW - (cols - 1) * gap) / cols;
  const rh = (bottom - top - (rows - 1) * 0.15) / rows;
  model.reading.forEach((item, i) => {
    const runs: PptxGenJS.TextProps[] = [{ text: item.head, options: { bold: true, color: HEX.navy, breakLine: !!item.body } }];
    if (item.body) runs.push({ text: item.body, options: { color: HEX.ink } });
    slide.addText(runs, { x: L + (i % cols) * (rw + gap), y: top + Math.floor(i / cols) * (rh + 0.15), w: rw, h: rh, fontSize: 10.5, valign: "top", margin: 0, fit: "shrink", objectName: `Reading ${i + 1}` });
  });
}

function standingsSlide(pres: Pres, model: DeckModel) {
  const labels = ["Pillar", "Measure", model.monthName.slice(0, 3), "YTD", ...(model.showGoal ? ["2026 goal"] : []), "FY27", "Status"];
  const numeric = (j: number) => j >= 2 && j < labels.length - 1;
  const colW = model.showGoal ? [2.0, 3.5, 0.95, 1.0, 1.15, 2.2, 1.93] : [2.0, 3.8, 1.05, 1.2, 2.6, 2.08];
  const rowsPerSlide = 12;
  const pageCount = Math.max(1, Math.ceil(model.standings.length / rowsPerSlide));
  let end = 1.82;
  let lastSlide: Slide | undefined;
  for (let page = 0; page < pageCount; page++) {
    const s = pres.addSlide({ masterName: CONTENT, sectionTitle: "Overview" });
    s.addText(page === 0 ? "Where the pillars stand" : "Where the pillars stand (continued)", { placeholder: "title" });
    s.addText(`WHERE THE PILLARS STAND · ${model.monthName.toUpperCase()}`, kicker());
    header(s, "Where the pillars stand", L, 1.4, CW);
    lastSlide = s;
    const standings = model.standings.slice(page * rowsPerSlide, (page + 1) * rowsPerSlide);
    if (standings.length > 0) {
      const head = labels.map((text, j) => cell(text, { bold: true, color: HEX.ink, border: headBorder(), align: numeric(j) ? "right" : "left" }));
      const rows = standings.map((line) => {
        const st = STATUS[line.status.tone];
        const values = [line.pillar, line.measure, line.month, line.ytd, ...(model.showGoal ? [line.goal] : []), line.fy27];
        return [
          ...values.map((text, j) => cell(text, { border: rowBorder(), align: numeric(j) ? "right" : "left", bold: j === 0 || j === 3, color: j === 0 ? HEX.navy : HEX.ink })),
          cell(line.status.label === "—" ? "—" : `${st.glyph} ${line.status.label}`, { border: rowBorder(), bold: true, color: line.status.tone === "none" ? HEX.ink : st.fill }),
        ];
      });
      s.addTable([head, ...rows], { x: L, y: 1.82, w: CW, colW, fontSize: 11, fontFace: FONT, color: HEX.ink, rowH: 0.31, margin: [2, 6, 2, 6], valign: "middle", objectName: "Pillar standings" });
      end = 1.82 + 0.31 * (rows.length + 1);
      if (page === pageCount - 1) {
        s.addText(model.standingsNote, { x: L, y: end + 0.08, w: CW, h: 0.25, fontSize: 9.5, italic: true, color: HEX.ink, margin: 0 });
        end += 0.4;
      }
    } else {
      note(s, `No pillar measure has a value for ${model.label} yet.`, L, 1.9, CW);
      end = 2.3;
    }
  }
  if (!lastSlide || model.reading.length === 0) return;
  // Reading notes go under the table when they fit, else on a slide of their own.
  const top = Math.max(end + 0.13, 5.1);
  if (model.reading.length <= 3 && top + 0.45 + 1.2 <= 6.8) {
    header(lastSlide, `Reading ${model.monthName}`, L, top, CW);
    readingGrid(lastSlide, model, top + 0.45, 6.8);
    return;
  }
  const r = pres.addSlide({ masterName: CONTENT, sectionTitle: "Overview" });
  r.addText(`Reading ${model.monthName}`, { placeholder: "title" });
  r.addText(model.title.toUpperCase(), kicker());
  header(r, `Reading ${model.monthName}`, L, 1.4, CW);
  readingGrid(r, model, 1.85, 6.8);
}

function areaSlide(pres: Pres, area: DeckArea) {
  const s = pres.addSlide({ masterName: CONTENT, sectionTitle: area.name });
  s.addText(area.name, { placeholder: "title" });
  s.addText(
    [
      { text: `${area.kicker.toUpperCase()}     `, options: { bold: true, color: HEX.teal, fontSize: 12 } },
      { text: area.owners, options: { bold: false, color: HEX.ink, fontSize: 11 } },
    ],
    { ...kicker(), bold: false, fit: "shrink" },
  );
  pill(pres, s, area.status.tone, area.status.label, R - 3.9, 0.93, 3.9);

  // Measure column
  const lx = L;
  const lw = 3.75;
  const top = 1.42;
  header(s, "Measure", lx, top, lw);
  s.addShape(pres.ShapeType.rect, { x: lx, y: top + 0.42, w: lw, h: 6.75 - top - 0.42, fill: { color: HEX.grey }, line: { color: HEX.grey }, objectName: "Measure panel" });
  const ix = lx + 0.18;
  const iw = lw - 0.36;
  const m = area.measure;
  s.addText(m.label, { x: ix, y: top + 0.55, w: iw, h: 0.45, fontSize: 11, bold: true, color: HEX.ink, valign: "top", margin: 0, fit: "shrink" });
  if (m.value) s.addText(m.value, { x: ix, y: top + 1.0, w: iw, h: 0.75, fontSize: 40, bold: true, color: HEX.navy, margin: 0, fit: "shrink" });
  s.addText(
    m.lines.map((text, i, all) => ({ text, options: { breakLine: i < all.length - 1, bold: i === 0 && !!m.value } })),
    { x: ix, y: m.value ? top + 1.8 : top + 1.05, w: iw, h: 0.75, fontSize: m.value ? 11.5 : 14, color: HEX.ink, valign: "top", margin: 0, fit: "shrink" },
  );
  s.addText(
    [
      { text: "TARGET", options: { bold: true, color: HEX.teal, fontSize: 9.5, breakLine: true } },
      { text: m.target, options: { color: HEX.ink, fontSize: 11 } },
    ],
    { x: ix, y: top + 2.65, w: iw, h: 0.95, valign: "top", margin: 0, fit: "shrink" },
  );
  if (area.objective) {
    s.addText(
      [
        { text: "OBJECTIVE", options: { bold: true, color: HEX.teal, fontSize: 9.5, breakLine: true } },
        { text: area.objective, options: { color: HEX.ink, fontSize: 11, italic: true } },
      ],
      { x: ix, y: top + 3.65, w: iw, h: 1.55, valign: "top", margin: 0, fit: "shrink" },
    );
  }

  // So what column
  const rx = lx + lw + 0.25;
  const rw = R - rx;
  header(s, "So what", rx, top, rw);
  const n = area.sis.length;
  const sis = n === 0 ? "No strategic initiatives in this area." : `${n} strategic initiative${n === 1 ? " follows" : "s follow"}: ${area.sis.map((si) => si.name).join(" · ")}`;
  s.addText(sis, { x: rx, y: top + 0.42, w: rw, h: 0.34, fontSize: 10, color: HEX.teal, valign: "middle", margin: 0, fit: "shrink" });
  if (area.soWhats.length > 0) soWhatGrid(pres, s, area.soWhats, rx, rw, top + 0.8, 6.78, 2.1);
  else note(s, "No so-whats yet.", rx, top + 0.85, rw);
}

function siSlide(pres: Pres, model: DeckModel, area: DeckArea, si: DeckSi, k: number) {
  const s = pres.addSlide({ masterName: CONTENT, sectionTitle: area.name });
  s.addText(si.name, { placeholder: "title" });
  s.addText(`${area.name.toUpperCase()} · STRATEGIC INITIATIVE ${k + 1} OF ${area.sis.length}`, kicker());
  pill(pres, s, si.status.tone, si.status.label, R - 2.4, 0.93, 2.4);
  const meta: PptxGenJS.TextProps[] = [
    { text: "Lead ", options: { color: HEX.teal, bold: true } },
    { text: `${si.lead}     ` },
    { text: "ELT sponsor ", options: { color: HEX.teal, bold: true } },
    { text: `${si.sponsor}     ` },
    { text: "% complete ", options: { color: HEX.teal, bold: true } },
    { text: `${si.pct}     `, options: { bold: true } },
    { text: si.updated ? `Updated for ${model.monthName}` : `No update yet for ${model.monthName}`, options: { italic: true, color: si.updated ? HEX.green : HEX.orange } },
  ];
  if (si.retired) meta.push({ text: `     ${si.retired}`, options: { italic: true, bold: true, color: HEX.ink } });
  s.addText(meta, { x: L, y: 1.3, w: CW, h: 0.28, fontSize: 11, color: HEX.ink, margin: 0, fit: "shrink" });

  const ty = 1.75;
  header(s, "Progress, Value, & KPIs", L, ty, CW);
  let tableEnd: number;
  if (si.metrics.length > 0) {
    // Long tables get shorter rows and smaller type so the boxes below still fit.
    const rowH = Math.min(0.3, (4.15 - 0.35 - (ty + 0.42)) / (si.metrics.length + 1));
    const fontSize = rowH < 0.3 ? 9 : 10.5;
    const head = ["Metric", "Baseline", "Now", "Target", "Stretch", "Progress"].map((text, j) => cell(text, { bold: true, color: HEX.ink, border: headBorder(), align: j === 5 ? "right" : "left" }));
    const rows = si.metrics.map((row) => row.map((text, j) => cell(text, { border: rowBorder(), bold: j === 0 || j === 5, color: j === 0 ? HEX.navy : HEX.ink, align: j === 5 ? "right" : "left" })));
    s.addTable([head, ...rows], { x: L, y: ty + 0.42, w: CW, colW: [4.5, 2.85, 0.8, 2.35, 1.3, 0.93], fontSize, fontFace: FONT, color: HEX.ink, rowH, margin: [2, 6, 2, 6], valign: "middle", objectName: "Metric rows" });
    tableEnd = ty + 0.42 + rowH * (si.metrics.length + 1);
  } else {
    const runs: PptxGenJS.TextProps[] = [{ text: "No metric rows yet.  ", options: { bold: true, color: HEX.navy } }];
    if (si.goingFor) runs.push({ text: `Going for: ${si.goingFor}` });
    s.addText(runs, { x: L, y: ty + 0.5, w: CW, h: 0.45, fontSize: 11, color: HEX.ink, fill: { color: HEX.grey }, margin: [2, 10, 2, 10], valign: "middle", fit: "shrink", objectName: "No metrics" });
    tableEnd = ty + 0.95;
  }

  const by = Math.min(Math.max(tableEnd + 0.35, 3.25), 4.15);
  const lw = 6.25;
  header(s, "Next milestones", L, by, lw);
  if (si.milestones.length > 0) {
    si.milestones.forEach(([day, title], i) => {
      const y = by + 0.5 + i * 0.7;
      s.addText(day, { x: L, y, w: 0.85, h: 0.36, fill: { color: HEX.navy }, color: HEX.white, fontSize: 10.5, bold: true, align: "center", valign: "middle", margin: 0, objectName: `Milestone ${i + 1} date` });
      s.addText(title, { x: L + 1.0, y: y - 0.02, w: lw - 1.0, h: 0.62, fontSize: 10.5, color: HEX.ink, valign: "top", margin: 0, fit: "shrink", objectName: `Milestone ${i + 1}` });
    });
  } else {
    note(s, "No open milestones in the charter.", L, by + 0.5, lw);
  }
  const rx = L + lw + 0.3;
  const rw = R - rx;
  header(s, `${model.monthName} update`, rx, by, rw);
  const boxH = Math.min(1.0, (6.8 - (by + 0.42) - 0.1) / 2);
  (
    [
      ["Latest progress", si.latest],
      ["What next", si.next],
    ] as const
  ).forEach(([label, text], i) => {
    const y = by + 0.42 + i * (boxH + 0.1);
    s.addShape(pres.ShapeType.rect, { x: rx, y, w: rw, h: boxH, fill: { color: HEX.grey }, line: { color: HEX.grey }, objectName: label });
    s.addText(
      [
        { text: label.toUpperCase(), options: { fontSize: 9.5, bold: true, color: HEX.teal, breakLine: true } },
        { text, options: { fontSize: 11, color: HEX.ink } },
      ],
      { x: rx + 0.15, y: y + 0.08, w: rw - 0.3, h: boxH - 0.16, valign: "top", margin: 0, fit: "shrink", objectName: `${label} text` },
    );
  });
}

/**
 * The deck for one review month. `logo` is the Awayday logo as
 * "image/png;base64,…" (a data URL without its "data:" prefix also works).
 */
export function renderReviewDeck(Pptx: new () => Pres, model: DeckModel, logo: string): Pres {
  const pres = new Pptx();
  const image = logo.replace(/^data:/, "");
  pres.layout = "LAYOUT_WIDE";
  pres.title = model.title;
  pres.author = "Awayday Strategy";
  pres.company = "Awayday";
  pres.theme = { headFontFace: FONT, bodyFontFace: FONT };
  defineLayouts(pres, model, image);

  pres.addSection({ title: "Overview" });
  coverSlide(pres, model, image);
  summarySlide(pres, model);
  standingsSlide(pres, model);
  for (const area of model.areas) {
    pres.addSection({ title: area.name });
    areaSlide(pres, area);
    area.sis.forEach((si, k) => siSlide(pres, model, area, si, k));
  }
  return pres;
}
