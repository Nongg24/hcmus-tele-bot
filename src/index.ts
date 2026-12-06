import { webhookCallback } from "grammy";
import { runCrawlAndNotify } from "./commands/news/notifier";
import { createBot } from "./core/bot";
import { logError } from "./core/logger";
import { verifySecretToken } from "./core/security";

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({ ok: true });
    }

    if (request.method === "POST" && url.pathname === "/webhook") {
      if (!env.WEBHOOK_SECRET) {
        logError("webhook_secret_missing", "WEBHOOK_SECRET is not configured");
        return new Response("Server misconfigured", { status: 500 });
      }

      const provided = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
      if (!(await verifySecretToken(provided, env.WEBHOOK_SECRET))) {
        return new Response("Unauthorized", { status: 401 });
      }

      try {
        const bot = createBot(env, {
          waitUntil: (promise) => ctx.waitUntil(promise),
        });
        const handler = webhookCallback(bot, "cloudflare-mod", {
          timeoutMilliseconds: 25_000,
        });
        return await handler(request);
      } catch (error) {
        logError("webhook_unhandled_error", error);
        if (error instanceof SyntaxError) {
          return new Response("Bad Request", { status: 400 });
        }
        return new Response("OK", { status: 200 });
      }
    }

    return new Response("Not Found", { status: 404 });
  },

  async scheduled(
    _controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(runCrawlAndNotify(env));
  },
} satisfies ExportedHandler<Env>;
