import { Bot, type Context } from "grammy";
import { COMMAND_MODULES } from "../commands";
import type { BotDeps } from "../types";
import { logError } from "./logger";

export function isAllowedUser(
  allowedRaw: string | undefined,
  userId: number | undefined,
): boolean {
  const allowlist = (allowedRaw ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id.length > 0);

  if (allowlist.length === 0) {
    return true;
  }
  if (userId === undefined) {
    return false;
  }
  return allowlist.includes(String(userId));
}

export function createBot(env: Env, deps?: BotDeps): Bot<Context> {
  const bot = new Bot(env.TELEGRAM_BOT_TOKEN, {
    botInfo: deps?.botInfo,
  });

  if (deps?.fetchFn) {
    const customFetch = deps.fetchFn;
    bot.api.config.use(async (prev, method, payload) => {
      const response = await customFetch(
        `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload ?? {}),
        },
      );
      return response.json<Awaited<ReturnType<typeof prev>>>();
    });
  }

  bot.use(async (ctx, next) => {
    if (ctx.chat?.type !== "private") {
      return;
    }

    if (!ctx.hasCommand("id") && !isAllowedUser(env.ALLOWED_USER_IDS, ctx.from?.id)) {
      return;
    }

    await next();
  });

  for (const mod of COMMAND_MODULES) {
    bot.use(mod.createComposer(env, deps));
  }

  bot.catch((err) => {
    logError("bot_unhandled_error", err.error, {
      updateId: err.ctx.update.update_id,
    });
  });

  return bot;
}
