// ---------------------------------------------------------------------------
// Reads the text of a PowerPoint (.pptx) file: no AI, no rendering, nothing
// run. A .pptx is a zip of XML parts; this reads only the slide parts
// (ppt/slides/slideN.xml) and returns, per slide, each shape's name, position
// and paragraphs of plain text. Works the same in a Worker and in Node (it
// inflates with the platform's DecompressionStream).
//
// The file is untrusted input. Limits: 60 MB of zip, 500 slides, 4 MB of XML
// per slide and 64 MB inflated in total (zip bombs stop at the cap), and only
// stored or deflated entries. Text is decoded from XML entities and nothing
// else; markup in the text stays text.
// ---------------------------------------------------------------------------

export const PPTX_LIMITS = { zipBytes: 60 * 1024 * 1024, slides: 500, slideBytes: 4 * 1024 * 1024, totalBytes: 64 * 1024 * 1024 } as const;

export type SlideShape = { name: string; x: number; y: number; paragraphs: string[] };
export type SlideTable = { x: number; y: number; rows: string[][] };
export type Slide = { number: number; shapes: SlideShape[]; tables: SlideTable[] };

export class PptxError extends Error {}

type Entry = { name: string; method: number; compressedSize: number; size: number; offset: number };

function u16(b: Uint8Array, at: number) {
  return b[at] | (b[at + 1] << 8);
}
function u32(b: Uint8Array, at: number) {
  return (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;
}

/** The zip's central directory: every entry's name, method, sizes and local header offset. */
export function zipEntries(bytes: Uint8Array): Entry[] {
  if (bytes.length > PPTX_LIMITS.zipBytes) throw new PptxError("The file is too large.");
  // End of central directory: the last "PK\x05\x06" within the final 64 KB + 22 bytes.
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
    if (u32(bytes, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new PptxError("This is not a PowerPoint (.pptx) file.");
  const count = u16(bytes, eocd + 10);
  let at = u32(bytes, eocd + 16);
  const entries: Entry[] = [];
  const decoder = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (at + 46 > bytes.length || u32(bytes, at) !== 0x02014b50) throw new PptxError("The file's zip directory is damaged.");
    const method = u16(bytes, at + 10);
    const compressedSize = u32(bytes, at + 20);
    const size = u32(bytes, at + 24);
    const nameLength = u16(bytes, at + 28);
    const extraLength = u16(bytes, at + 30);
    const commentLength = u16(bytes, at + 32);
    const offset = u32(bytes, at + 42);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    entries.push({ name, method, compressedSize, size, offset });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function inflateRaw(data: Uint8Array, cap: number): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > cap) {
      await reader.cancel();
      throw new PptxError("A slide is larger than allowed.");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

async function readEntry(bytes: Uint8Array, entry: Entry, cap: number): Promise<Uint8Array> {
  const at = entry.offset;
  if (at + 30 > bytes.length || u32(bytes, at) !== 0x04034b50) throw new PptxError("The file's zip entries are damaged.");
  const start = at + 30 + u16(bytes, at + 26) + u16(bytes, at + 28);
  const data = bytes.subarray(start, start + entry.compressedSize);
  if (data.length !== entry.compressedSize) throw new PptxError("The file is cut short.");
  if (entry.method === 0) {
    if (data.length > cap) throw new PptxError("A slide is larger than allowed.");
    return data;
  }
  if (entry.method === 8) return inflateRaw(data, cap);
  throw new PptxError("The file uses a zip compression this reader does not support.");
}

const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** XML text → plain text: entities decoded, nothing else interpreted. */
export function decodeXmlText(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code < 0x110000 && code !== 0xfffe && code !== 0xffff ? String.fromCodePoint(code) : "";
    }
    return ENTITY[e.toLowerCase()] ?? m;
  });
}

// Shapes are <p:sp> elements (text boxes and placeholders). Grouped shapes are
// read too; their positions are the group's child coordinates, which is fine
// for the template this reads (no groups on charter slides).
const SHAPE = /<p:sp>([\s\S]*?)<\/p:sp>/g;
const PARAGRAPH = /<a:p>([\s\S]*?)<\/a:p>|<a:p\s[^>]*>([\s\S]*?)<\/a:p>/g;
const RUN_TEXT = /<a:t>([^<]*)<\/a:t>|<a:t\s[^>]*>([^<]*)<\/a:t>/g;

function paragraphsOf(body: string): string[] {
  const paragraphs: string[] = [];
  for (const p of body.matchAll(PARAGRAPH)) {
    const inner = p[1] ?? p[2] ?? "";
    let text = "";
    for (const r of inner.matchAll(RUN_TEXT)) text += r[1] ?? r[2] ?? "";
    text = decodeXmlText(text).replace(/\s+/g, " ").trim();
    if (text) paragraphs.push(text);
  }
  return paragraphs;
}

const FRAME = /<p:graphicFrame>([\s\S]*?)<\/p:graphicFrame>/g;
const TABLE_ROW = /<a:tr\b[^>]*>([\s\S]*?)<\/a:tr>/g;
const TABLE_CELL = /<a:tc\b([^>]*)>([\s\S]*?)<\/a:tc>|<a:tc\b([^>]*)\/>/g;

/** Tables (<a:tbl> in a graphic frame): each cell's paragraphs joined by a space. Merged-away cells are empty. */
function readTables(xml: string): SlideTable[] {
  const tables: SlideTable[] = [];
  for (const m of xml.matchAll(FRAME)) {
    const body = m[1];
    if (!body.includes("<a:tbl>")) continue;
    const off = /<a:off\s+x="(-?\d+)"\s+y="(-?\d+)"/.exec(body);
    const rows: string[][] = [];
    for (const tr of body.matchAll(TABLE_ROW)) {
      const cells: string[] = [];
      for (const tc of tr[1].matchAll(TABLE_CELL)) cells.push(tc[2] !== undefined ? paragraphsOf(tc[2]).join(" ") : "");
      rows.push(cells);
    }
    if (rows.length) tables.push({ x: off ? Number(off[1]) : 0, y: off ? Number(off[2]) : 0, rows });
  }
  return tables;
}

/** One slide's XML → its shapes with plain-text paragraphs (empty shapes dropped) and its tables. */
export function readSlideXml(xml: string, number: number): Slide {
  const shapes: SlideShape[] = [];
  for (const m of xml.matchAll(SHAPE)) {
    const body = m[1];
    const name = decodeXmlText(/<p:cNvPr\b[^>]*\bname="([^"]*)"/.exec(body)?.[1] ?? "");
    const off = /<a:off\s+x="(-?\d+)"\s+y="(-?\d+)"/.exec(body);
    const paragraphs = paragraphsOf(body);
    if (paragraphs.length) shapes.push({ name, x: off ? Number(off[1]) : 0, y: off ? Number(off[2]) : 0, paragraphs });
  }
  return { number, shapes, tables: readTables(xml) };
}

/**
 * The slide parts in presentation order (ppt/presentation.xml's slide list via
 * its relationships), falling back to file-number order when either is absent.
 */
async function slideOrder(bytes: Uint8Array, all: Entry[]): Promise<string[]> {
  const byName = new Map(all.map((e) => [e.name, e]));
  const parts = all.map((e) => e.name).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
  const fileOrder = parts.sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1]));
  const pres = byName.get("ppt/presentation.xml");
  const rels = byName.get("ppt/_rels/presentation.xml.rels");
  if (!pres || !rels) return fileOrder;
  const decoder = new TextDecoder();
  const presXml = decoder.decode(await readEntry(bytes, pres, PPTX_LIMITS.slideBytes));
  const relsXml = decoder.decode(await readEntry(bytes, rels, PPTX_LIMITS.slideBytes));
  const targets = new Map<string, string>();
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /\bId="([^"]+)"/.exec(m[0])?.[1];
    const target = /\bTarget="([^"]+)"/.exec(m[0])?.[1];
    if (id && target) targets.set(id, `ppt/${target.replace(/^\/?ppt\//, "").replace(/^\.\//, "")}`);
  }
  const ordered: string[] = [];
  for (const m of presXml.matchAll(/<p:sldId\b[^>]*\br:id="([^"]+)"/g)) {
    const part = targets.get(m[1]);
    if (part && byName.has(part) && !ordered.includes(part)) ordered.push(part);
  }
  return ordered.length ? ordered : fileOrder;
}

/** Every slide of a .pptx, numbered as the deck shows them (1, 2, …). */
export async function readPptx(bytes: Uint8Array): Promise<Slide[]> {
  const all = zipEntries(bytes);
  const byName = new Map(all.map((e) => [e.name, e]));
  const order = await slideOrder(bytes, all);
  if (order.length === 0) throw new PptxError("No slides found. Is this a PowerPoint (.pptx) file?");
  if (order.length > PPTX_LIMITS.slides) throw new PptxError("The deck has more slides than allowed.");
  const decoder = new TextDecoder();
  const slides: Slide[] = [];
  let total = 0;
  for (const [index, part] of order.entries()) {
    const raw = await readEntry(bytes, byName.get(part)!, PPTX_LIMITS.slideBytes);
    total += raw.length;
    if (total > PPTX_LIMITS.totalBytes) throw new PptxError("The deck is larger than allowed once unpacked.");
    slides.push(readSlideXml(decoder.decode(raw), index + 1));
  }
  return slides;
}
