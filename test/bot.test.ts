import { env, exports } from "cloudflare:workers";
import type { BotConfig, Context } from "grammy";
import type { Update } from "grammy/types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBot } from "../src/core/bot";
import { getSubscriber, saveCrawlFailure, saveCrawlSuccess } from "../src/core/db";

const FAKE_BOT_INFO: NonNullable<BotConfig<Context>["botInfo"]> = {
  id: 999000,
  is_bot: true,
  first_name: "HCMUS News Bot",
  username: "hcmus_news_test_bot",
  can_join_groups: false,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
  has_topics_enabled: false,
  allows_users_to_create_topics: false,
  supports_guest_queries: false,
  needs_inline_query_location: false,
  has_topic_sidebar: false,
  can_manage_bots: false,
  supports_join_request_queries: false,
};

function makeMessageUpdate(
  text: string,
  opts?: { userId?: number; chatId?: number; chatType?: "private" | "group" },
): Update {
  const userId = opts?.userId ?? 99999;
  const chatId = opts?.chatId ?? userId;
  const chatType = opts?.chatType ?? "private";
  return {
    update_id: 1,
    message: {
      message_id: 10,
      date: Math.floor(Date.now() / 1000),
      chat:
        chatType === "private"
          ? { id: chatId, type: "private", first_name: "User" }
          : { id: chatId, type: "group", title: "Group" },
      from: { id: userId, is_bot: false, first_name: "User" },
      text,
      entities: text.startsWith("/")
        ? [{ offset: 0, length: text.split(" ")[0].length, type: "bot_command" }]
        : undefined,
    },
  };
}

function makeCallbackUpdate(data: string, userId = 99999): Update {
  return {
    update_id: 2,
    callback_query: {
      id: "cb-1",
      from: { id: userId, is_bot: false, first_name: "User" },
      chat_instance: "inst-1",
      data,
      message: {
        message_id: 20,
        date: Math.floor(Date.now() / 1000),
        chat: { id: userId, type: "private", first_name: "User" },
        text: "Menu",
      },
    },
  };
}

interface TelegramCall {
  method: string;
  body: Record<string, unknown>;
}

function createSpyTelegramFetch(customHandler?: (url: string, init?: RequestInit) => Promise<Response> | Response) {
  const calls: TelegramCall[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("api.telegram.org")) {
      const method = url.split("/").pop() ?? "";
      const body = init?.body && typeof init.body === "string"
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : {};
      calls.push({ method, body });
      if (method === "getMe") {
        return Response.json({ ok: true, result: FAKE_BOT_INFO });
      }
      if (method === "sendMessage") {
        return Response.json({ ok: true, result: { message_id: 99, chat: { id: 99999, type: "private" }, date: 1, text: "ok" } });
      }
      return Response.json({ ok: true, result: true });
    }
    if (customHandler) {
      return customHandler(url, init);
    }
    return new Response("Not found", { status: 404 });
  };
  return { calls, fetchFn };
}

describe("Worker HTTP endpoints & modular grammY bot", () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM articles"),
      env.DB.prepare("DELETE FROM subscribers"),
      env.DB.prepare("DELETE FROM category_state"),
    ]);
  });

  it("handles GET /health and verifies X-Telegram-Bot-Api-Secret-Token on POST /webhook", async () => {
    const health = await exports.default.fetch("https://example.com/health");
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });

    const unauth = await exports.default.fetch("https://example.com/webhook", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(makeMessageUpdate("/start")),
    });
    expect(unauth.status).toBe(401);

    const wrongSecret = await exports.default.fetch("https://example.com/webhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Bot-Api-Secret-Token": "wrong-secret",
      },
      body: JSON.stringify(makeMessageUpdate("/start")),
    });
    expect(wrongSecret.status).toBe(401);

    const { calls, fetchFn } = createSpyTelegramFetch();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(fetchFn);
    try {
      const okRes = await exports.default.fetch("https://example.com/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Telegram-Bot-Api-Secret-Token": env.WEBHOOK_SECRET,
        },
        body: JSON.stringify(makeMessageUpdate("/id", { userId: 777 })),
      });
      expect(okRes.status).toBe(200);
      expect(calls.some((c) => c.method === "getMe")).toBe(false);
      expect(calls.some((c) => c.method === "sendMessage" && String(c.body.text).includes("777"))).toBe(true);

      const badJson = await exports.default.fetch("https://example.com/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Telegram-Bot-Api-Secret-Token": env.WEBHOOK_SECRET,
        },
        body: "{not-json",
      });
      expect(badJson.status).toBe(400);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("ignores non-private group chats with zero API calls or DB writes", async () => {
    const { calls, fetchFn } = createSpyTelegramFetch();
    const bot = createBot(env, { fetchFn, botInfo: FAKE_BOT_INFO });
    await bot.handleUpdate(makeMessageUpdate("/subscribe", { userId: 99999, chatId: -100123, chatType: "group" }));
    expect(calls).toHaveLength(0);
    expect(await getSubscriber(env.DB, "-100123")).toBeNull();
  });

  it("allows all private users to subscribe/use news commands while restricting /check to ALLOWED_USER_IDS", async () => {
    const lockedEnv = { ...env, ALLOWED_USER_IDS: "99999" };
    let crawlCalls = 0;
    const { calls, fetchFn } = createSpyTelegramFetch((url) => {
      crawlCalls++;
      if (url.includes("categories=3")) return Response.json([{ link: "https://hcmus.edu.vn/sv", title: { rendered: "SV" } }]);
      if (url.includes("categories=1")) return Response.json([{ link: "https://hcmus.edu.vn/tt", title: { rendered: "TT" } }]);
      if (url.includes("ctda.hcmus.edu.vn")) return Response.json([{ link: "https://www.ctda.hcmus.edu.vn/c", title: { rendered: "CTDA" } }]);
      if (url.includes("l-ch-thi")) return new Response("<rss><channel><item><title>LT</title><link>https://ktdbcl.hcmus.edu.vn/lt</link></item></channel></rss>");
      if (url.includes("thong-bao")) return new Response("<rss><channel><item><title>TB</title><link>https://ktdbcl.hcmus.edu.vn/tb</link></item></channel></rss>");
      if (url.includes("fit.hcmus.edu.vn/tin-tuc")) return new Response('<a href="/tin-tuc/d/a">FIT</a>');
      return new Response("Not found", { status: 404 });
    });
    const bot = createBot(lockedEnv, { fetchFn, botInfo: FAKE_BOT_INFO });

    await bot.handleUpdate(makeMessageUpdate("/start", { userId: 11111 }));
    await bot.handleUpdate(makeMessageUpdate("/help", { userId: 11111 }));
    expect(String(calls.at(-1)?.body.text)).toContain("/subscribe");
    expect(String(calls.at(-1)?.body.text)).not.toContain("/check");

    await bot.handleUpdate(makeMessageUpdate("/subscribe", { userId: 11111 }));
    await bot.handleUpdate(makeCallbackUpdate("news:sub:toggle:fit", 11111));
    const publicSub = await getSubscriber(env.DB, "11111");
    expect(publicSub?.active).toBe(true);
    expect(publicSub?.categories).not.toContain("fit");

    await bot.handleUpdate(makeMessageUpdate("/latest", { userId: 11111 }));
    await bot.handleUpdate(makeMessageUpdate("/status", { userId: 11111 }));
    await bot.handleUpdate(makeMessageUpdate("/unsubscribe", { userId: 11111 }));
    expect((await getSubscriber(env.DB, "11111"))?.active).toBe(false);

    await bot.handleUpdate(makeMessageUpdate("/id", { userId: 11111 }));
    expect(String(calls.at(-1)?.body.text)).toContain("11111");

    const beforeCheckCalls = calls.length;
    await bot.handleUpdate(makeMessageUpdate("/check", { userId: 11111 }));
    expect(calls.length).toBe(beforeCheckCalls);
    expect(crawlCalls).toBe(0);

    await bot.handleUpdate(makeMessageUpdate("/help", { userId: 99999 }));
    expect(String(calls.at(-1)?.body.text)).toContain("/check");
    await bot.handleUpdate(makeMessageUpdate("/check", { userId: 99999 }));
    expect(crawlCalls).toBe(6);
  });

  it("supports /start, /help, /subscribe inline toggles, and /unsubscribe", async () => {
    const { calls, fetchFn } = createSpyTelegramFetch();
    const bot = createBot({ ...env, ALLOWED_USER_IDS: "99999" }, { fetchFn, botInfo: FAKE_BOT_INFO });

    await bot.handleUpdate(makeMessageUpdate("/start", { userId: 99999 }));
    await bot.handleUpdate(makeMessageUpdate("/help", { userId: 99999 }));
    expect(calls[0].method).toBe("sendMessage");
    expect(calls[1].method).toBe("sendMessage");
    expect(String(calls[1].body.text)).toContain("/subscribe");

    await bot.handleUpdate(makeMessageUpdate("/subscribe", { userId: 99999 }));
    const sub1 = await getSubscriber(env.DB, "99999");
    expect(sub1?.active).toBe(true);
    expect(sub1?.categories).toHaveLength(6);

    await bot.handleUpdate(makeCallbackUpdate("news:sub:toggle:fit", 99999));
    const sub2 = await getSubscriber(env.DB, "99999");
    expect(sub2?.categories).not.toContain("fit");
    expect(calls.some((c) => c.method === "editMessageReplyMarkup")).toBe(true);
    expect(calls.some((c) => c.method === "answerCallbackQuery")).toBe(true);

    await bot.handleUpdate(makeCallbackUpdate("news:sub:none", 99999));
    expect((await getSubscriber(env.DB, "99999"))?.categories).toEqual([]);

    await bot.handleUpdate(makeCallbackUpdate("news:sub:all", 99999));
    expect((await getSubscriber(env.DB, "99999"))?.categories).toHaveLength(6);

    await bot.handleUpdate(makeMessageUpdate("/unsubscribe", { userId: 99999 }));
    expect((await getSubscriber(env.DB, "99999"))?.active).toBe(false);
  });

  it("supports /latest, /status (UTC+7), and /check", async () => {
    await saveCrawlSuccess(
      env.DB,
      "fit",
      [
        {
          category: "fit",
          url: "https://www.fit.hcmus.edu.vn/tin-tuc/d/a",
          normalizedUrl: "https://www.fit.hcmus.edu.vn/tin-tuc/d/a",
          title: "Tin FIT mới",
          rawContent: "",
        },
      ],
      false,
      "2026-12-06T04:00:00Z",
    );
    await saveCrawlFailure(env.DB, "hcmus", "Timeout", "2026-12-06T04:00:00Z");

    const { calls, fetchFn } = createSpyTelegramFetch((url) => {
      if (url.includes("categories=3")) return Response.json([{ link: "https://hcmus.edu.vn/sv", title: { rendered: "SV" } }]);
      if (url.includes("categories=1")) return Response.json([{ link: "https://hcmus.edu.vn/tt", title: { rendered: "TT" } }]);
      if (url.includes("ctda.hcmus.edu.vn")) return Response.json([{ link: "https://www.ctda.hcmus.edu.vn/c", title: { rendered: "CTDA" } }]);
      if (url.includes("l-ch-thi")) return new Response("<rss><channel><item><title>LT</title><link>https://ktdbcl.hcmus.edu.vn/lt</link></item></channel></rss>");
      if (url.includes("thong-bao")) return new Response("<rss><channel><item><title>TB</title><link>https://ktdbcl.hcmus.edu.vn/tb</link></item></channel></rss>");
      if (url.includes("fit.hcmus.edu.vn/tin-tuc")) return new Response('<a href="/tin-tuc/d/a">Tin FIT mới</a>');
      return new Response("Not found", { status: 404 });
    });

    const bot = createBot(env, { fetchFn, botInfo: FAKE_BOT_INFO });

    await bot.handleUpdate(makeMessageUpdate("/latest fit", { userId: 99999 }));
    expect(String(calls.at(-1)?.body.text)).toContain("Tin FIT mới");

    await bot.handleUpdate(makeMessageUpdate("/latest constructor", { userId: 99999 }));
    expect(calls.at(-1)?.body.reply_markup).toBeDefined();

    await bot.handleUpdate(makeMessageUpdate("/latest", { userId: 99999 }));
    expect(calls.at(-1)?.body.reply_markup).toBeDefined();

    await bot.handleUpdate(makeCallbackUpdate("news:latest:fit", 99999));
    expect(calls.some((c) => c.method === "editMessageText" && String(c.body.text).includes("Tin FIT mới"))).toBe(true);

    await bot.handleUpdate(makeMessageUpdate("/status", { userId: 99999 }));
    const statusText = String(calls.at(-1)?.body.text);
    expect(statusText).toContain("11:00");
    expect(statusText).toContain("Timeout");

    const bgTasks: Promise<unknown>[] = [];
    const bgBot = createBot(env, {
      fetchFn,
      botInfo: FAKE_BOT_INFO,
      waitUntil: (p) => bgTasks.push(p),
    });
    await bgBot.handleUpdate(makeMessageUpdate("/check", { userId: 99999 }));
    expect(bgTasks).toHaveLength(1);
    await Promise.all(bgTasks);
    expect(calls.some((c) => c.method === "editMessageText" && String(c.body.text).includes("Kiểm tra xong"))).toBe(true);
  });

  it("returns 200 on unhandled webhook errors so Telegram does not retry forever", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("api.telegram.org")) {
        return new Response("Telegram Down", { status: 500 });
      }
      return new Response("Not found", { status: 404 });
    });
    try {
      const res = await exports.default.fetch("https://example.com/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Telegram-Bot-Api-Secret-Token": env.WEBHOOK_SECRET,
        },
        body: JSON.stringify(makeMessageUpdate("/id", { userId: 777 })),
      });
      expect(res.status).toBe(200);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
