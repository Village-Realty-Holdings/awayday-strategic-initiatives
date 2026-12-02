import { describe, expect, it } from "vitest";
import { decodeEntities, htmlTitle, htmlToMarkdown } from "./html-markdown";

describe("HTML → Markdown for submitted sources", () => {
  it("keeps headings, paragraphs, lists and tables, and reads the title", () => {
    const html = `<!doctype html><html><head><title>Oct &amp; YTD</title><style>.x{}</style></head><body>
      <nav><a href="#s">Summary</a><a href="#f">Financials</a></nav>
      <h1>October</h1><p>Prepared by <span>Strategy</span><span>Data as of 16 Nov</span></p>
      <ul><li>One</li><li>Two <b>bold</b></li></ul><ol><li>First</li><li>Second</li></ol>
      <table><thead><tr><th>Line</th><th>Oct</th></tr></thead><tbody><tr><td>Revenue</td><td>25.2</td></tr><tr><td colspan="2">Note</td></tr></tbody></table>
    </body></html>`;
    const { markdown } = htmlToMarkdown(html);
    expect(htmlTitle(html)).toBe("Oct & YTD");
    expect(markdown).toContain("# October");
    expect(markdown).toContain("Prepared by Strategy Data as of 16 Nov");
    expect(markdown).toContain("- One\n- Two bold");
    expect(markdown).toContain("1. First\n2. Second");
    expect(markdown).toContain("| Line | Oct |\n| --- | --- |\n| Revenue | 25.2 |\n| Note |   |");
    expect(markdown).not.toMatch(/doctype|\.x\{\}/i);
  });

  it("drops scripts, styles, frames, SVG and forms with their content, and never keeps markup", () => {
    const html = `<p>Safe</p><script>alert(1)</script><style>p{}</style><iframe src="https://x"></iframe><svg><text>svg text</text></svg>
      <form><input name="q"><button>Go</button></form><p onclick="x()">Text &lt;script&gt;bad()&lt;/script&gt;</p><!-- secret -->`;
    const { markdown } = htmlToMarkdown(html);
    expect(markdown).not.toMatch(/alert|svg text|Go|secret|onclick/);
    // Markup written as text stays text, escaped so no Markdown renderer can turn it back into HTML.
    expect(markdown).toContain("Text \\<script\\>bad()\\</script\\>");
    expect(markdown).not.toMatch(/(^|[^\\])<\/?script/i);
  });

  it("strips nested and unterminated comments, CDATA and dropped elements until none are left", () => {
    // One pass over "<!<!-- a -->-- b -->" leaves "<!-- b -->"; the strip repeats until nothing changes.
    const nested = htmlToMarkdown(`<p>Keep</p><!<!-- a -->-- hidden1 --><scr<!-- -->ipt>alert(2)</script><SCR<!-- -->IPT>alert(3)</SCRIPT><!-<!-- -->- hidden2 -->`).markdown;
    expect(nested).toContain("Keep");
    expect(nested).not.toMatch(/hidden1|hidden2|alert|<!--|(^|[^\\])<\/?script/i);
    // An unterminated comment or CDATA runs to the end, as the HTML spec reads it.
    expect(htmlToMarkdown(`<p>Shown</p><!-- never closed <p>hidden3</p>`).markdown).toBe("Shown");
    expect(htmlToMarkdown(`<p>Shown</p><![CDATA[ never closed hidden4`).markdown).toBe("Shown");
  });

  it("keeps only https links, and never javascript: or data: ones", () => {
    const { markdown } = htmlToMarkdown(`<a href="https://contoso.sharepoint.com/a?b=1">pack</a> <a href="javascript:alert(1)">bad</a> <a href="data:text/html,x">d</a>`);
    expect(markdown).toContain("pack (https://contoso.sharepoint.com/a?b=1)");
    expect(markdown).not.toMatch(/javascript|data:/);
  });

  it("percent-encodes brackets and parentheses in a link, so it cannot break out of its (…)", () => {
    const { markdown } = htmlToMarkdown(`<a href="https://x.example/a_(b)/[c]?d=(e)">pack</a>`);
    expect(markdown).toBe("pack (https://x.example/a_%28b%29/%5Bc%5D?d=%28e%29)");
  });

  it("drops an unmatched raw-text element to the end, keeps an unterminated tag as text, in linear time", () => {
    expect(htmlToMarkdown(`<p>Shown</p><style>.x{} <p>hidden</p>`).markdown).toBe("Shown");
    expect(htmlToMarkdown(`<p>Shown</p><p>also</p><! never closed hidden`).markdown).toBe("Shown\n\nalso");
    // A "<" and a letter with no ">" after it is not a tag: it stays, escaped, with the rest.
    expect(htmlToMarkdown(`<p>Shown</p><p class="x hidden`).markdown).toBe('Shown\n\n\\<p class="x hidden');
    expect(htmlToMarkdown(`x <b and <i &amp; more`).markdown).toBe("x \\<b and \\<i & more");
    // A void or self-closing dropped element has no closing tag and drops only itself.
    expect(htmlToMarkdown(`<p>a</p><embed src="x"><p>b</p><svg/><p>c</p>`).markdown).toBe("a\n\nb\n\nc");
    // …even when a stray closing tag follows later: the text between is kept.
    expect(htmlToMarkdown(`<svg/>visible</svg><p>kept</p>`).markdown).toBe("visible\n\nkept");
    expect(htmlToMarkdown(`<embed>visible</embed><p>kept</p>`).markdown).toBe("visible\n\nkept");
    // </head> is optional and <form> may never close: only the opening tag goes.
    expect(htmlToMarkdown(`<html><head><title>T</title><body><h1>Report</h1><p>Hello</p>`).markdown).toBe("# Report\n\nHello");
    expect(htmlToMarkdown(`<p data-x='<form'>Kept?</p><p>More</p>`).markdown).toBe("More");
    expect(htmlToMarkdown(`<form><p>In a form</p><select><option>x`).markdown).toBe("In a form\n\nx");
    // Each of these took about a second or more when every unmatched opening tag
    // searched on to the end of the input; linear, they take a few milliseconds.
    for (const html of ["<style>".repeat(40000), "<!".repeat(40000), "<?".repeat(40000), "<a ".repeat(40000), "<embed>".repeat(40000), "<svg/>".repeat(40000), "<svg>".repeat(40000), "<head>".repeat(40000), "<form x>".repeat(40000), "a <b".repeat(40000)]) {
      const start = performance.now();
      htmlToMarkdown(html);
      expect(performance.now() - start).toBeLessThan(250);
    }
  });

  it("strips deeply nested comments in linear time and leaves no markup", () => {
    const nest = (n: number) => "<".repeat(n) + "<!---->" + "!---->".repeat(n);
    // Shallow nesting is stripped exactly, as before.
    expect(htmlToMarkdown(`<p>a</p>${nest(3)}<p>b</p>`).markdown).toBe("a\n\nb");
    for (const n of [14_000, 56_000]) {
      const start = performance.now();
      const { markdown } = htmlToMarkdown(nest(n));
      expect(performance.now() - start).toBeLessThan(250);
      expect(markdown).not.toMatch(/(^|[^\\])<[!?]/);
    }
  });

  it("decodes numeric and named entities; unknown ones stay as written", () => {
    expect(decodeEntities("&minus;$1.2M &middot; &#8722; &#x2014; &bogus; &#xD800;")).toBe("−$1.2M · − — &bogus; ");
  });
});
