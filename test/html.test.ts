import { describe, expect, it } from "vitest";
import {
  decodeHtmlEntities,
  escapeTelegramHtml,
  normalizeUrl,
  stripHtmlToText,
} from "../src/core/html";

describe("html & url helpers", () => {
  it("decodes named/numeric entities and escapes Telegram HTML safely (Review Focus #1)", () => {
    expect(decodeHtmlEntities("&#x1F33C; 12 năm &#8211; &ldquo;HCMUS&rdquo; &amp; &nbsp; SV")).toBe(
      "🌼 12 năm – “HCMUS” &   SV",
    );
    expect(escapeTelegramHtml(decodeHtmlEntities("A &amp; <b>B</b>"))).toBe(
      "A &amp; &lt;b&gt;B&lt;/b&gt;",
    );
  });

  it("normalizes protocol, tracking params, fragments, and trailing slashes (Review Focus #2)", () => {
    expect(
      normalizeUrl("http://ktdbcl.hcmus.edu.vn/post/?utm_source=fb&fbclid=123&gclid=abc#top"),
    ).toBe("https://ktdbcl.hcmus.edu.vn/post");
    expect(normalizeUrl("https://www.fit.hcmus.edu.vn/vn/Default.aspx?tabid=292&newsid=10")).toBe(
      "https://www.fit.hcmus.edu.vn/vn/Default.aspx?tabid=292&newsid=10",
    );
    expect(normalizeUrl("/tin-tuc/d/sample/?utm_medium=tele", "https://www.fit.hcmus.edu.vn")).toBe(
      "https://www.fit.hcmus.edu.vn/tin-tuc/d/sample",
    );
    expect(normalizeUrl("https://hcmus.edu.vn/")).toBe("https://hcmus.edu.vn/");
  });

  it("strips HTML blocks and scripts to clean text with newlines", () => {
    const html =
      "<style>body{}</style><script>alert(1)</script><p>Thông báo <b>khẩn</b></p><ul><li>Mục 1<br>Dòng 2</li><li>Mục 2</li></ul>";
    expect(stripHtmlToText(html)).toBe("Thông báo khẩn\nMục 1\nDòng 2\nMục 2");
  });
});
