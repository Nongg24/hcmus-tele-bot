import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { runCrawlAndNotify } from "../src/commands/news/notifier";
import {
  getCategoryState,
  getSubscriber,
  getUnnotifiedArticles,
  saveCrawlSuccess,
  upsertSubscriber,
} from "../src/core/db";
import { ALL_CATEGORIES } from "../src/types";

function makeWpResponse(posts: Array<{ title: string; link: string; content?: string }>) {
  return Response.json(
    posts.map((p) => ({
      link: p.link,
      title: { rendered: p.title },
      content: { rendered: `<p>${p.content ?? "Nội dung chi tiết ".repeat(15)}</p>` },
    })),
  );
}

function makeRssResponse(items: Array<{ title: string; link: string }>) {
  const xml = items
    .map((i) => `<item><title>${i.title}</title><link>${i.link}</link></item>`)
    .join("");
  return new Response(`<rss version="2.0"><channel>${xml}</channel></rss>`);
}

function makeFitListResponse(items: Array<{ title: string; slug: string }>) {
  const links = items
    .map((i) => `<a href="/tin-tuc/d/${i.slug}">${i.title}</a>`)
    .join("");
  return new Response(`<html><body>${links}</body></html>`);
}

describe("crawl & notification orchestrator", () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM articles"),
      env.DB.prepare("DELETE FROM subscribers"),
      env.DB.prepare("DELETE FROM category_state"),
    ]);
  });

  it("silently seeds all 6 categories on initial empty DB with 0 Telegram sends", async () => {
    await upsertSubscriber(env.DB, "1001", "1001", [...ALL_CATEGORIES], true);
    let telegramCalls = 0;

    const fakeFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("api.telegram.org")) {
        telegramCalls++;
        return Response.json({ ok: true });
      }
      if (url.includes("categories=3")) return makeWpResponse([{ title: "SV 1", link: "https://hcmus.edu.vn/sv1" }]);
      if (url.includes("categories=1")) return makeWpResponse([{ title: "TT 1", link: "https://hcmus.edu.vn/tt1" }]);
      if (url.includes("ctda.hcmus.edu.vn")) return makeWpResponse([{ title: "CTDA 1", link: "https://www.ctda.hcmus.edu.vn/c1" }]);
      if (url.includes("l-ch-thi")) return makeRssResponse([{ title: "LT 1", link: "https://ktdbcl.hcmus.edu.vn/lt1" }]);
      if (url.includes("thong-bao")) return makeRssResponse([{ title: "TB 1", link: "https://ktdbcl.hcmus.edu.vn/tb1" }]);
      if (url.includes("fit.hcmus.edu.vn/tin-tuc")) return makeFitListResponse([{ title: "FIT 1", slug: "fit-1" }]);
      return new Response("Not found", { status: 404 });
    };

    const report = await runCrawlAndNotify(env, { fetchFn: fakeFetch });
    expect(report.seededCategories).toHaveLength(6);
    expect(report.newArticlesInserted).toBe(0);
    expect(report.notificationsSent).toBe(0);
    expect(telegramCalls).toBe(0);
    expect(Object.keys(report.errors)).toHaveLength(0);
    expect((await getCategoryState(env.DB, "fit")).seeded).toBe(true);
  });

  it("keeps failed unseeded category unseeded and silently seeds it on recovery (Review Focus #3)", async () => {
    let failFit = true;
    let telegramCalls = 0;

    const fakeFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("api.telegram.org")) {
        telegramCalls++;
        return Response.json({ ok: true });
      }
      if (url.includes("fit.hcmus.edu.vn/tin-tuc")) {
        return failFit
          ? new Response("Down", { status: 500 })
          : makeFitListResponse([{ title: "FIT Old", slug: "fit-old" }]);
      }
      if (url.includes("categories=3")) return makeWpResponse([{ title: "SV", link: "https://hcmus.edu.vn/sv" }]);
      if (url.includes("categories=1")) return makeWpResponse([{ title: "TT", link: "https://hcmus.edu.vn/tt" }]);
      if (url.includes("ctda.hcmus.edu.vn")) return makeWpResponse([{ title: "CTDA", link: "https://www.ctda.hcmus.edu.vn/c" }]);
      if (url.includes("l-ch-thi")) return makeRssResponse([{ title: "LT", link: "https://ktdbcl.hcmus.edu.vn/lt" }]);
      if (url.includes("thong-bao")) return makeRssResponse([{ title: "TB", link: "https://ktdbcl.hcmus.edu.vn/tb" }]);
      return new Response("Not found", { status: 404 });
    };

    const r1 = await runCrawlAndNotify(env, { fetchFn: fakeFetch });
    expect(r1.errors.fit).toContain("500");
    expect((await getCategoryState(env.DB, "fit")).seeded).toBe(false);

    failFit = false;
    const r2 = await runCrawlAndNotify(env, { fetchFn: fakeFetch });
    expect(r2.seededCategories).toEqual(["fit"]);
    expect((await getCategoryState(env.DB, "fit")).seeded).toBe(true);
    expect(telegramCalls).toBe(0);
  });

  it("caps at 5 alerts per run, summarizes FIT with Gemini, skips Gemini for lichthi, and marks unsubscribed categories notified", async () => {
    await saveCrawlSuccess(
      env.DB,
      "hcmus",
      [{ category: "hcmus", url: "https://hcmus.edu.vn/sv-old", normalizedUrl: "https://hcmus.edu.vn/sv-old", title: "SV Old", rawContent: "" }],
      false,
      "2026-12-06T03:00:00Z",
    );
    await saveCrawlSuccess(
      env.DB,
      "tintuc",
      [{ category: "tintuc", url: "https://hcmus.edu.vn/tt-old", normalizedUrl: "https://hcmus.edu.vn/tt-old", title: "TT Old", rawContent: "" }],
      false,
      "2026-12-06T03:00:00Z",
    );
    await saveCrawlSuccess(
      env.DB,
      "ctda",
      [{ category: "ctda", url: "https://www.ctda.hcmus.edu.vn/c-old", normalizedUrl: "https://www.ctda.hcmus.edu.vn/c-old", title: "CTDA Old", rawContent: "" }],
      false,
      "2026-12-06T03:00:00Z",
    );
    await saveCrawlSuccess(
      env.DB,
      "thongbao",
      [{ category: "thongbao", url: "https://ktdbcl.hcmus.edu.vn/tb-old", normalizedUrl: "https://ktdbcl.hcmus.edu.vn/tb-old", title: "TB Old", rawContent: "" }],
      false,
      "2026-12-06T03:00:00Z",
    );
    await saveCrawlSuccess(env.DB, "lichthi", [], false, "2026-12-06T03:00:00Z");
    await saveCrawlSuccess(env.DB, "fit", [], false, "2026-12-06T03:00:00Z");
    await upsertSubscriber(env.DB, "1001", "1001", ["fit", "lichthi"], true);

    const sentMessages: string[] = [];
    let geminiCalls = 0;
    let fitDetailCalls = 0;

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("api.telegram.org")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { text: string };
        sentMessages.push(body.text);
        return Response.json({ ok: true });
      }
      if (url.includes("generativelanguage.googleapis.com")) {
        geminiCalls++;
        return Response.json({
          candidates: [{ content: { parts: [{ text: "• Tóm tắt từ Gemini" }] } }],
        });
      }
      if (url.includes("fit.hcmus.edu.vn/tin-tuc/d/")) {
        fitDetailCalls++;
        return new Response(
          `<article class="post-content"><p>${"Thông báo quan trọng cho sinh viên khoa CNTT về đăng ký môn học học kỳ mới ".repeat(4)}</p></article>`,
        );
      }
      if (url.includes("fit.hcmus.edu.vn/tin-tuc")) {
        return makeFitListResponse([
          { title: "FIT 4", slug: "fit-4" },
          { title: "FIT 3", slug: "fit-3" },
          { title: "FIT 2", slug: "fit-2" },
          { title: "FIT 1", slug: "fit-1" },
        ]);
      }
      if (url.includes("l-ch-thi")) {
        return makeRssResponse([
          { title: "LT 3", link: "https://ktdbcl.hcmus.edu.vn/lt3" },
          { title: "LT 2", link: "https://ktdbcl.hcmus.edu.vn/lt2" },
          { title: "LT 1", link: "https://ktdbcl.hcmus.edu.vn/lt1" },
        ]);
      }
      if (url.includes("categories=3")) return makeWpResponse([{ title: "SV Old", link: "https://hcmus.edu.vn/sv-old" }]);
      if (url.includes("categories=1")) return makeWpResponse([{ title: "TT Old", link: "https://hcmus.edu.vn/tt-old" }]);
      if (url.includes("ctda.hcmus.edu.vn")) return makeWpResponse([{ title: "CTDA Old", link: "https://www.ctda.hcmus.edu.vn/c-old" }]);
      if (url.includes("thong-bao")) return makeRssResponse([{ title: "TB Old", link: "https://ktdbcl.hcmus.edu.vn/tb-old" }]);
      return new Response("Not found", { status: 404 });
    };

    const testEnv = { ...env, GEMINI_API_KEY: "test-gemini-key" };
    const r1 = await runCrawlAndNotify(testEnv, { fetchFn: fakeFetch });

    expect(r1.newArticlesInserted).toBe(7);
    expect(r1.notificationsSent).toBe(5);
    expect(r1.articlesMarkedNotified).toBe(5);
    expect(sentMessages).toHaveLength(5);
    expect(sentMessages[0]).toContain("[Lịch thi - PKTĐBCL] LT 1");
    expect(sentMessages[0]).not.toContain("Tóm tắt từ Gemini");
    expect(sentMessages[3]).toContain("[FIT@HCMUS] FIT 1");
    expect(sentMessages[3]).toContain("• Tóm tắt từ Gemini");
    expect(fitDetailCalls).toBe(2);
    expect(geminiCalls).toBe(2);

    expect((await getUnnotifiedArticles(env.DB, 20)).map((a) => a.title)).toEqual(["FIT 3", "FIT 4"]);

    const r2 = await runCrawlAndNotify(testEnv, { fetchFn: fakeFetch });
    expect(r2.notificationsSent).toBe(2);
    expect(await getUnnotifiedArticles(env.DB, 20)).toHaveLength(0);

    // Unsubscribed category queued directly -> marked notified without Gemini/Telegram
    await saveCrawlSuccess(
      env.DB,
      "hcmus",
      [{ category: "hcmus", url: "https://hcmus.edu.vn/unsub-1", normalizedUrl: "https://hcmus.edu.vn/unsub-1", title: "Unsub", rawContent: "Long content ".repeat(20) }],
      true,
      "2026-12-06T03:05:00Z",
    );
    const prevGemini = geminiCalls;
    const prevSent = sentMessages.length;
    const r3 = await runCrawlAndNotify(testEnv, { fetchFn: fakeFetch });
    expect(r3.articlesMarkedNotified).toBe(1);
    expect(r3.notificationsSent).toBe(0);
    expect(geminiCalls).toBe(prevGemini);
    expect(sentMessages.length).toBe(prevSent);
  });

  it("deactivates subscriber on 403 unreachable and retries on 500 transient error", async () => {
    await saveCrawlSuccess(env.DB, "hcmus", [{ category: "hcmus", url: "https://hcmus.edu.vn/sv", normalizedUrl: "https://hcmus.edu.vn/sv", title: "SV", rawContent: "" }], false, "2026-12-06T03:00:00Z");
    await saveCrawlSuccess(env.DB, "tintuc", [{ category: "tintuc", url: "https://hcmus.edu.vn/tt", normalizedUrl: "https://hcmus.edu.vn/tt", title: "TT", rawContent: "" }], false, "2026-12-06T03:00:00Z");
    await saveCrawlSuccess(env.DB, "ctda", [{ category: "ctda", url: "https://www.ctda.hcmus.edu.vn/c", normalizedUrl: "https://www.ctda.hcmus.edu.vn/c", title: "CTDA", rawContent: "" }], false, "2026-12-06T03:00:00Z");
    await saveCrawlSuccess(env.DB, "lichthi", [{ category: "lichthi", url: "https://ktdbcl.hcmus.edu.vn/lt", normalizedUrl: "https://ktdbcl.hcmus.edu.vn/lt", title: "LT", rawContent: "" }], false, "2026-12-06T03:00:00Z");
    await saveCrawlSuccess(env.DB, "fit", [{ category: "fit", url: "https://www.fit.hcmus.edu.vn/tin-tuc/d/fit", normalizedUrl: "https://www.fit.hcmus.edu.vn/tin-tuc/d/fit", title: "FIT", rawContent: "" }], false, "2026-12-06T03:00:00Z");
    await saveCrawlSuccess(env.DB, "thongbao", [], false, "2026-12-06T03:00:00Z");
    await upsertSubscriber(env.DB, "1001", "1001", ["thongbao"], true);

    let telegramStatus = 500;
    const fakeFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("api.telegram.org")) {
        return new Response("err", { status: telegramStatus });
      }
      if (url.includes("categories=3")) return makeWpResponse([{ title: "SV", link: "https://hcmus.edu.vn/sv" }]);
      if (url.includes("categories=1")) return makeWpResponse([{ title: "TT", link: "https://hcmus.edu.vn/tt" }]);
      if (url.includes("ctda.hcmus.edu.vn")) return makeWpResponse([{ title: "CTDA", link: "https://www.ctda.hcmus.edu.vn/c" }]);
      if (url.includes("l-ch-thi")) return makeRssResponse([{ title: "LT", link: "https://ktdbcl.hcmus.edu.vn/lt" }]);
      if (url.includes("fit.hcmus.edu.vn/tin-tuc")) return makeFitListResponse([{ title: "FIT", slug: "fit" }]);
      if (url.includes("thong-bao")) return makeRssResponse([{ title: "TB New", link: "https://ktdbcl.hcmus.edu.vn/tb-new" }]);
      return new Response("Not found", { status: 404 });
    };

    const r1 = await runCrawlAndNotify(env, { fetchFn: fakeFetch });
    expect(r1.notificationsSent).toBe(0);
    const queued = await getUnnotifiedArticles(env.DB, 10);
    expect(queued.map((a) => a.title)).toEqual(["TB New"]);

    telegramStatus = 403;
    const r2 = await runCrawlAndNotify(env, { fetchFn: fakeFetch });
    expect(r2.notificationsSent).toBe(0);
    expect(await getUnnotifiedArticles(env.DB, 10)).toHaveLength(0);
    expect((await getSubscriber(env.DB, "1001"))?.active).toBe(false);
  });

  it("defers extra queued articles when subrequests would exceed free-tier budget", async () => {
    await saveCrawlSuccess(env.DB, "hcmus", [{ category: "hcmus", url: "https://hcmus.edu.vn/sv", normalizedUrl: "https://hcmus.edu.vn/sv", title: "SV", rawContent: "" }], false, "2026-12-06T03:00:00Z");
    await saveCrawlSuccess(env.DB, "tintuc", [{ category: "tintuc", url: "https://hcmus.edu.vn/tt", normalizedUrl: "https://hcmus.edu.vn/tt", title: "TT", rawContent: "" }], false, "2026-12-06T03:00:00Z");
    await saveCrawlSuccess(env.DB, "ctda", [{ category: "ctda", url: "https://www.ctda.hcmus.edu.vn/c", normalizedUrl: "https://www.ctda.hcmus.edu.vn/c", title: "CTDA", rawContent: "" }], false, "2026-12-06T03:00:00Z");
    await saveCrawlSuccess(env.DB, "lichthi", [{ category: "lichthi", url: "https://ktdbcl.hcmus.edu.vn/lt", normalizedUrl: "https://ktdbcl.hcmus.edu.vn/lt", title: "LT", rawContent: "" }], false, "2026-12-06T03:00:00Z");
    await saveCrawlSuccess(env.DB, "fit", [{ category: "fit", url: "https://www.fit.hcmus.edu.vn/tin-tuc/d/fit", normalizedUrl: "https://www.fit.hcmus.edu.vn/tin-tuc/d/fit", title: "FIT", rawContent: "" }], false, "2026-12-06T03:00:00Z");
    await saveCrawlSuccess(env.DB, "thongbao", [], false, "2026-12-06T03:00:00Z");

    for (let i = 1; i <= 20; i++) {
      await upsertSubscriber(env.DB, String(5000 + i), String(5000 + i), ["thongbao"], true);
    }

    const fakeFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("api.telegram.org")) return Response.json({ ok: true });
      if (url.includes("categories=3")) return makeWpResponse([{ title: "SV", link: "https://hcmus.edu.vn/sv" }]);
      if (url.includes("categories=1")) return makeWpResponse([{ title: "TT", link: "https://hcmus.edu.vn/tt" }]);
      if (url.includes("ctda.hcmus.edu.vn")) return makeWpResponse([{ title: "CTDA", link: "https://www.ctda.hcmus.edu.vn/c" }]);
      if (url.includes("l-ch-thi")) return makeRssResponse([{ title: "LT", link: "https://ktdbcl.hcmus.edu.vn/lt" }]);
      if (url.includes("fit.hcmus.edu.vn/tin-tuc")) return makeFitListResponse([{ title: "FIT", slug: "fit" }]);
      if (url.includes("thong-bao")) {
        return makeRssResponse([
          { title: "TB 3", link: "https://ktdbcl.hcmus.edu.vn/tb3" },
          { title: "TB 2", link: "https://ktdbcl.hcmus.edu.vn/tb2" },
          { title: "TB 1", link: "https://ktdbcl.hcmus.edu.vn/tb1" },
        ]);
      }
      return new Response("Not found", { status: 404 });
    };

    const r1 = await runCrawlAndNotify(env, { fetchFn: fakeFetch });
    expect(r1.notificationsSent).toBe(20);
    expect(r1.articlesMarkedNotified).toBe(1);
    expect((await getUnnotifiedArticles(env.DB, 10)).map((a) => a.title)).toEqual(["TB 2", "TB 3"]);
  });
});
