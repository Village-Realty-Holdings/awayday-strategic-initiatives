import { describe, expect, it } from "vitest";
import { decodeXmlText, PptxError, readPptx, readSlideXml } from "./pptx";

// A minimal stored (uncompressed) zip, enough for the reader: local headers, central directory, end record.
export function storedZip(files: Record<string, string>): Uint8Array {
  const enc = new TextEncoder();
  const parts: number[] = [];
  const central: number[] = [];
  const u16 = (a: number[], v: number) => a.push(v & 255, (v >> 8) & 255);
  const u32 = (a: number[], v: number) => a.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255);
  let count = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = enc.encode(name);
    const data = enc.encode(text);
    const offset = parts.length;
    u32(parts, 0x04034b50); u16(parts, 20); u16(parts, 0); u16(parts, 0); u16(parts, 0); u16(parts, 0); u32(parts, 0);
    u32(parts, data.length); u32(parts, data.length); u16(parts, n.length); u16(parts, 0);
    parts.push(...n, ...data);
    u32(central, 0x02014b50); u16(central, 20); u16(central, 20); u16(central, 0); u16(central, 0); u16(central, 0); u16(central, 0); u32(central, 0);
    u32(central, data.length); u32(central, data.length); u16(central, n.length); u16(central, 0); u16(central, 0); u16(central, 0); u16(central, 0); u32(central, 0); u32(central, offset);
    central.push(...n);
    count++;
  }
  const cdOffset = parts.length;
  const end: number[] = [];
  u32(end, 0x06054b50); u16(end, 0); u16(end, 0); u16(end, count); u16(end, count); u32(end, central.length); u32(end, cdOffset); u16(end, 0);
  return new Uint8Array([...parts, ...central, ...end]);
}

const slide = (shapes: string) => `<p:sld><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld></p:sld>`;
const shape = (name: string, x: number, y: number, ...paras: string[]) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="1" name="${name}"/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/></a:xfrm></p:spPr><p:txBody>${paras.map((p) => `<a:p><a:r><a:t>${p}</a:t></a:r></a:p>`).join("")}</p:txBody></p:sp>`;

describe("pptx reader", () => {
  it("reads shapes, positions, paragraphs and tables, decoding entities and nothing else", () => {
    const xml = slide(
      shape("Title", 10, 20, "M&amp;A &lt;b&gt;bold&lt;/b&gt;", "Second") +
        `<p:graphicFrame><p:xfrm><a:off x="5" y="6"/></p:xfrm><a:graphic><a:graphicData><a:tbl><a:tr h="1"><a:tc><a:txBody><a:p><a:r><a:t>RISK</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>OWNER</a:t></a:r></a:p></a:txBody></a:tc></a:tr><a:tr h="1"><a:tc><a:txBody><a:p><a:r><a:t>Late</a:t></a:r></a:p></a:txBody></a:tc><a:tc hMerge="1"/></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`,
    );
    const s = readSlideXml(xml, 3);
    expect(s.shapes).toEqual([{ name: "Title", x: 10, y: 20, paragraphs: ["M&A <b>bold</b>", "Second"] }]);
    expect(s.tables).toEqual([{ x: 5, y: 6, rows: [["RISK", "OWNER"], ["Late", ""]] }]);
    expect(decodeXmlText("&#x24;5 &#36;6 &amp;amp;")).toBe("$5 $6 &amp;");
  });

  it("orders slides as the presentation lists them, not by file number", async () => {
    const zip = storedZip({
      "ppt/presentation.xml": `<p:presentation><p:sldIdLst><p:sldId id="256" r:id="rId9"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="rId2" Target="slides/slide1.xml"/><Relationship Id="rId9" Target="slides/slide2.xml"/></Relationships>`,
      "ppt/slides/slide1.xml": slide(shape("A", 0, 0, "File one")),
      "ppt/slides/slide2.xml": slide(shape("B", 0, 0, "File two")),
    });
    const slides = await readPptx(zip);
    expect(slides.map((s) => [s.number, s.shapes[0].paragraphs[0]])).toEqual([[1, "File two"], [2, "File one"]]);
  });

  it("refuses files that are not a pptx", async () => {
    await expect(readPptx(new TextEncoder().encode("not a zip at all, just text"))).rejects.toBeInstanceOf(PptxError);
    await expect(readPptx(storedZip({ "word/document.xml": "<w/>" }))).rejects.toThrow("No slides found");
  });
});
