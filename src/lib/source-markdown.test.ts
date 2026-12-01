import { describe, expect, it } from "vitest";
import { convertSource, slidesToMarkdown, sniffType, submittedType } from "./source-markdown";

// A one-page PDF whose text is "Shop NOI 3.8M".
const PDF = Uint8Array.from(atob("JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCAzMDAgMTAwXSAvQ29udGVudHMgNCAwIFIgL1Jlc291cmNlcyA8PCAvRm9udCA8PCAvRjEgNSAwIFIgPj4gPj4gPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCA0MyA+PgpzdHJlYW0KQlQgL0YxIDEyIFRmIDIwIDUwIFRkIChTaG9wIE5PSSAzLjhNKSBUaiBFVAplbmRzdHJlYW0KZW5kb2JqCjUgMCBvYmoKPDwgL1R5cGUgL0ZvbnQgL1N1YnR5cGUgL1R5cGUxIC9CYXNlRm9udCAvSGVsdmV0aWNhID4+CmVuZG9iagp4cmVmCjAgNgowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMDkgMDAwMDAgbiAKMDAwMDAwMDA1OCAwMDAwMCBuIAowMDAwMDAwMTE1IDAwMDAwIG4gCjAwMDAwMDAyNDEgMDAwMDAgbiAKMDAwMDAwMDMzNCAwMDAwMCBuIAp0cmFpbGVyCjw8IC9TaXplIDYgL1Jvb3QgMSAwIFIgPj4Kc3RhcnR4cmVmCjQwNAolJUVPRgo="), (c) => c.charCodeAt(0));
const enc = (t: string) => new TextEncoder().encode(t);

describe("submitted source Markdown", () => {
  it("types files by extension only; HTML is stored as a download (octet-stream)", () => {
    expect(submittedType("Results.HTML")).toEqual({ kind: "html", contentType: "application/octet-stream" });
    expect(submittedType("deck.pptx")?.kind).toBe("pptx");
    expect(submittedType("evil.svg")).toBeNull();
    expect(submittedType("constructor")).toBeNull();
    expect(submittedType("x.__proto__")).toBeNull();
  });

  it("writes slides as headings, text boxes top to bottom and tables", () => {
    const md = slidesToMarkdown([
      { number: 1, shapes: [{ name: "b", x: 0, y: 200, paragraphs: ["Second"] }, { name: "a", x: 0, y: 100, paragraphs: ["First <b>"] }], tables: [{ x: 0, y: 0, rows: [["A", "B"], ["1", "2|3"]] }] },
    ]);
    expect(md).toBe("## Slide 1\n\nFirst \\<b\\>\n\nSecond\n\n| A | B |\n| --- | --- |\n| 1 | 2\\|3 |");
  });

  it("converts HTML and text itself and asks for the sender's Markdown for PDF, Excel and Word", async () => {
    const html = await convertSource("html", new TextEncoder().encode("<title>T</title><h2>Hi</h2>"));
    expect(html).toEqual({ markdown: "## Hi", title: "T", problem: null });
    expect((await convertSource("pdf", new Uint8Array([1]))).markdown).toBeNull();
    expect((await convertSource("pptx", new Uint8Array([1, 2, 3]))).problem).toMatch(/PowerPoint/);
  });

  it("infers the type from the content first: a PDF or HTML file whatever its name, Office files only when they are zips", () => {
    expect(sniffType("report", PDF)?.kind).toBe("pdf");
    expect(sniffType("notes.txt", enc("<!DOCTYPE html><html><body>x</body></html>"))?.kind).toBe("html");
    expect(sniffType("deck.pptx", enc("PK\u0003\u0004rest"))?.kind).toBe("pptx");
    expect(sniffType("deck.pptx", enc("not a zip"))).toBeNull();
    expect(sniffType("pack.zip", enc("PK\u0003\u0004"))).toBeNull();
    expect(sniffType("notes.md", enc("# Notes"))?.kind).toBe("md");
    expect(sniffType("mystery", enc("hello"))).toBeNull();
  });

  it("reads a PDF's text into Markdown, a heading per page", async () => {
    const r = await convertSource("pdf", PDF);
    expect(r.problem).toBeNull();
    expect(r.markdown).toContain("## Page 1");
    expect(r.markdown).toContain("Shop NOI 3.8M");
  });
});
