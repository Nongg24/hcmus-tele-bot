import { describe, expect, it } from "vitest";
import {
  crawlSource,
  extractFitDetailText,
  parseFitListResponse,
  parseRssFeed,
  parseWpJsonPosts,
} from "../src/commands/news/crawler";
import { NEWS_SOURCES, SOURCE_BY_CATEGORY } from "../src/commands/news/sources";

describe("6-source HCMUS crawlers", () => {
  it("defines all 6 official HCMUS sources", () => {
    expect(NEWS_SOURCES).toHaveLength(6);
    expect(SOURCE_BY_CATEGORY.fit.summarize).toBe(true);
    expect(SOURCE_BY_CATEGORY.lichthi.summarize).toBe(false);
    expect(SOURCE_BY_CATEGORY.thongbao.summarize).toBe(false);
  });

  it("parses WordPress REST API posts and caps rawContent at 6000 chars", () => {
    const longBody = "<p>" + "a".repeat(6500) + "</p>";
    const json = JSON.stringify([
      {
        link: "http://hcmus.edu.vn/thong-bao-1/?utm_source=web",
        title: { rendered: "Thông báo &#8211; Nhận bằng &amp; hồ sơ" },
        content: { rendered: longBody },
      },
    ]);

    const posts = parseWpJsonPosts(json, "hcmus");
    expect(posts).toHaveLength(1);
    expect(posts[0].title).toBe("Thông báo – Nhận bằng & hồ sơ");
    expect(posts[0].normalizedUrl).toBe("https://hcmus.edu.vn/thong-bao-1");
    expect(posts[0].rawContent.length).toBe(6000);
  });

  it("parses Joomla RSS feed with CDATA and plain items, normalizing URLs and capping at 10", () => {
    const itemsXml = Array.from({ length: 12 }, (_, i) => {
      const title = i === 0 ? "<![CDATA[Lịch thi &amp; phòng thi]]>" : `Lịch thi ${i}`;
      return `<item><title>${title}</title><link>http://ktdbcl.hcmus.edu.vn/index.php/tb-${i}/#sec</link></item>`;
    }).join("\n");
    const xml = `<rss version="2.0"><channel>${itemsXml}</channel></rss>`;

    const items = parseRssFeed(xml, "lichthi");
    expect(items).toHaveLength(10);
    expect(items[0].title).toBe("Lịch thi & phòng thi");
    expect(items[0].normalizedUrl).toBe("https://ktdbcl.hcmus.edu.vn/index.php/tb-0");
  });

  it("parses FIT list HTML using HTMLRewriter, deduplicates, and caps at 15", async () => {
    const linksHtml = [
      `<a href="/tin-tuc/d/post-0?utm_source=home"><span>&#x1F33C; Tin &amp; nổi bật</span></a>`,
      `<a href="/tin-tuc/d/post-0">Tin trùng lặp</a>`,
      ...Array.from({ length: 19 }, (_, i) => `<a href="/tin-tuc/d/post-${i + 1}">Tin số ${i + 1}</a>`),
    ].join("\n");
    const response = new Response(`<html><body>${linksHtml}</body></html>`, {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });

    const items = await parseFitListResponse(response, "fit");
    expect(items).toHaveLength(15);
    expect(items[0].title).toBe("🌼 Tin & nổi bật");
    expect(items[0].normalizedUrl).toBe("https://www.fit.hcmus.edu.vn/tin-tuc/d/post-0");
    expect(items[14].normalizedUrl).toBe("https://www.fit.hcmus.edu.vn/tin-tuc/d/post-14");
  });

  it("extracts FIT detail page content inside article.post-content via HTMLRewriter", async () => {
    const html = `
      <html><body>
        <header>Menu điều hướng</header>
        <article class="post-content article-text-align mb-5">
          <div>Thông báo đăng ký thực tập</div>
          <ul><li>Hạn chót: 20/12/2026</li><li>Địa điểm: Phòng I.53</li></ul>
        </article>
        <footer>Bản quyền FIT</footer>
      </body></html>
    `;
    const text = await extractFitDetailText(new Response(html));
    expect(text).toContain("Thông báo đăng ký thực tập");
    expect(text).toContain("Hạn chót: 20/12/2026");
    expect(text).not.toContain("Menu điều hướng");
    expect(text).not.toContain("Bản quyền FIT");
  });

  it("throws when crawlSource receives non-2xx status", async () => {
    const fakeFetch: typeof fetch = async () => new Response("Server Error", { status: 500 });
    await expect(crawlSource(SOURCE_BY_CATEGORY.fit, fakeFetch)).rejects.toThrow("500");
  });
});
