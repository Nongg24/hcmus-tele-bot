import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  getAllCategoryStates,
  getCategoryState,
  getLatestArticles,
  getSubscriber,
  getUnnotifiedArticles,
  markArticleNotified,
  saveCrawlFailure,
  saveCrawlSuccess,
  setSubscriberActive,
  updateArticleSummary,
  upsertSubscriber,
} from "../src/core/db";
import { verifySecretToken } from "../src/core/security";
import type { RawCrawledArticle } from "../src/types";

describe("security & D1 repository", () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM articles"),
      env.DB.prepare("DELETE FROM subscribers"),
      env.DB.prepare("DELETE FROM category_state"),
    ]);
  });

  it("verifies webhook secret token using constant-time comparison", async () => {
    expect(await verifySecretToken("secret-123", "secret-123")).toBe(true);
    expect(await verifySecretToken("secret-12", "secret-123")).toBe(false);
    expect(await verifySecretToken(null, "secret-123")).toBe(false);
    expect(await verifySecretToken("", "")).toBe(false);
  });

  it("seeds unseeded category silently with notified=1 and flips seeded=true", async () => {
    const items: RawCrawledArticle[] = [
      {
        category: "fit",
        url: "https://www.fit.hcmus.edu.vn/tin-tuc/d/newest",
        normalizedUrl: "https://www.fit.hcmus.edu.vn/tin-tuc/d/newest",
        title: "Newest",
        rawContent: "body",
      },
      {
        category: "fit",
        url: "https://www.fit.hcmus.edu.vn/tin-tuc/d/older",
        normalizedUrl: "https://www.fit.hcmus.edu.vn/tin-tuc/d/older",
        title: "Older",
        rawContent: "body",
      },
    ];
    const inserted = await saveCrawlSuccess(env.DB, "fit", items, false, "2026-12-06T04:00:00Z");
    expect(inserted).toBe(2);
    expect((await getCategoryState(env.DB, "fit")).seeded).toBe(true);
    expect(await getUnnotifiedArticles(env.DB, 10)).toHaveLength(0);
    const latest = await getLatestArticles(env.DB, "fit", 5);
    expect(latest.map((a) => a.title)).toEqual(["Newest", "Older"]);
  });

  it("keeps seeded=false when an unseeded category fails on first crawl (Review Focus #3)", async () => {
    await saveCrawlFailure(env.DB, "fit", "HTTP 500", "2026-12-06T04:00:00Z");
    const state = await getCategoryState(env.DB, "fit");
    expect(state.seeded).toBe(false);
    expect(state.last_error).toBe("HTTP 500");
  });

  it("inserts seeded crawl oldest-first as notified=0 and deduplicates repeats", async () => {
    await saveCrawlSuccess(env.DB, "hcmus", [], false, "2026-12-06T04:00:00Z");
    const items: RawCrawledArticle[] = [
      {
        category: "hcmus",
        url: "https://hcmus.edu.vn/b",
        normalizedUrl: "https://hcmus.edu.vn/b",
        title: "Second",
        rawContent: "text B",
      },
      {
        category: "hcmus",
        url: "https://hcmus.edu.vn/a",
        normalizedUrl: "https://hcmus.edu.vn/a",
        title: "First",
        rawContent: "text A",
      },
    ];
    expect(await saveCrawlSuccess(env.DB, "hcmus", items, true, "2026-12-06T04:10:00Z")).toBe(2);
    expect(await saveCrawlSuccess(env.DB, "hcmus", items, true, "2026-12-06T04:20:00Z")).toBe(0);

    const queue = await getUnnotifiedArticles(env.DB, 5);
    expect(queue.map((a) => a.title)).toEqual(["First", "Second"]);
    await updateArticleSummary(env.DB, queue[0].id, "• Tóm tắt");
    await markArticleNotified(env.DB, queue[0].id);
    expect((await getUnnotifiedArticles(env.DB, 5)).map((a) => a.title)).toEqual(["Second"]);
  });

  it("manages subscriber preferences and active state", async () => {
    const sub = await upsertSubscriber(
      env.DB,
      "1001",
      "2002",
      ["fit", "hcmus"],
      true,
      "2026-12-06T04:00:00Z",
    );
    expect(sub.categories).toEqual(["fit", "hcmus"]);
    await setSubscriberActive(env.DB, "1001", false, "2026-12-06T04:05:00Z");
    const updated = await getSubscriber(env.DB, "1001");
    expect(updated?.active).toBe(false);
    expect(updated?.categories).toEqual(["fit", "hcmus"]);
    expect((await getAllCategoryStates(env.DB)).length).toBe(0);
  });
});
