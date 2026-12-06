import { describe, expect, it } from "vitest";
import { summarizeArticle } from "../src/core/gemini";
import { formatNewsAlertHtml, sendTelegramHtml } from "../src/core/telegram";

describe("Gemini summarizer & Telegram HTML delivery", () => {
  it("skips Gemini with 0 fetch calls when API key is missing or content is short", async () => {
    let calls = 0;
    const spyFetch: typeof fetch = async () => {
      calls++;
      return new Response("{}");
    };

    expect(
      await summarizeArticle({ GEMINI_API_KEY: "  ", GEMINI_MODELS: "gemini-2.5-flash" }, "Title", "x".repeat(200), spyFetch),
    ).toBe("");
    expect(
      await summarizeArticle({ GEMINI_API_KEY: "key", GEMINI_MODELS: "gemini-2.5-flash" }, "Title", "Quá ngắn", spyFetch),
    ).toBe("");
    expect(calls).toBe(0);
  });

  it("uses x-goog-api-key header, truncates content to 6000 chars, and falls back across GEMINI_MODELS", async () => {
    const requests: Array<{ url: string; apiKey: string | null; body: string }> = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = new Headers(init?.headers);
      const body = typeof init?.body === "string" ? init.body : "";
      requests.push({ url, apiKey: headers.get("x-goog-api-key"), body });

      if (requests.length === 1) {
        return new Response("rate limit", { status: 429 });
      }
      return Response.json({
        candidates: [{ content: { parts: [{ text: "  • Ý chính 1\n• Ý chính 2  " }] } }],
      });
    };

    const summary = await summarizeArticle(
      { GEMINI_API_KEY: "secret-key", GEMINI_MODELS: "gemini-2.5-flash, gemini-2.5-flash-lite" },
      "Thông báo học bổng",
      "A".repeat(7000),
      fakeFetch,
    );

    expect(summary).toBe("• Ý chính 1\n• Ý chính 2");
    expect(requests).toHaveLength(2);
    expect(requests[0].url).toContain("/models/gemini-2.5-flash:generateContent");
    expect(requests[0].url).not.toContain("secret-key");
    expect(requests[0].apiKey).toBe("secret-key");
    expect(requests[1].url).toContain("/models/gemini-2.5-flash-lite:generateContent");
    expect(requests[0].body).not.toContain("A".repeat(6001));
  });

  it("returns empty string when all Gemini models fail", async () => {
    const fakeFetch: typeof fetch = async () => new Response("error", { status: 500 });
    const summary = await summarizeArticle(
      { GEMINI_API_KEY: "k", GEMINI_MODELS: "m1,m2" },
      "Title",
      "B".repeat(200),
      fakeFetch,
    );
    expect(summary).toBe("");
  });

  it("escapes HTML in title/summary and enforces <= 4096 UTF-16 chars (Review Focus #4)", () => {
    const formatted = formatNewsAlertHtml(
      "FIT@HCMUS",
      "Thông báo <Khẩn> & Lưu ý",
      "• Điều kiện: ĐTB >= 7.0 & < 8.0",
      "https://www.fit.hcmus.edu.vn/tin-tuc/d/test",
    );
    expect(formatted).toContain("📰 <b>[FIT@HCMUS] Thông báo &lt;Khẩn&gt; &amp; Lưu ý</b>");
    expect(formatted).toContain("• Điều kiện: ĐTB &gt;= 7.0 &amp; &lt; 8.0");
    expect(formatted).toContain('🔗 Chi tiết: <a href="https://www.fit.hcmus.edu.vn/tin-tuc/d/test">Xem bài viết</a>');

    const longAlert = formatNewsAlertHtml(
      "FIT@HCMUS",
      "Tiêu đề",
      "• " + "Nội dung dài & <chi tiết> ".repeat(300),
      "https://www.fit.hcmus.edu.vn/tin-tuc/d/long",
    );
    expect(longAlert.length).toBeLessThanOrEqual(4096);
    expect(longAlert).toContain("Xem bài viết</a>");
  });

  it("maps Telegram sendMessage outcomes and disables link previews", async () => {
    let capturedBody = "";
    const okFetch: typeof fetch = async (_u, init) => {
      capturedBody = typeof init?.body === "string" ? init.body : "";
      return Response.json({ ok: true, result: { message_id: 1 } });
    };
    expect(await sendTelegramHtml("tok", "100", "<b>Hi</b>", okFetch)).toEqual({ status: "ok" });
    expect(JSON.parse(capturedBody)).toMatchObject({
      chat_id: "100",
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    });

    const blockedFetch: typeof fetch = async () => new Response("Forbidden: bot was blocked", { status: 403 });
    expect(await sendTelegramHtml("tok", "100", "hi", blockedFetch)).toEqual({ status: "unreachable" });

    const notFoundFetch: typeof fetch = async () => new Response("Bad Request: chat not found", { status: 400 });
    expect(await sendTelegramHtml("tok", "100", "hi", notFoundFetch)).toEqual({ status: "unreachable" });

    const errFetch: typeof fetch = async () => new Response("Too Many Requests", { status: 429 });
    const res = await sendTelegramHtml("tok", "100", "hi", errFetch);
    expect(res.status).toBe("transient_error");
  });
});
