import { Bot, type BotConfig, type Context } from "grammy";
import { COMMAND_MODULES } from "../commands";
import type { BotDeps } from "../types";
import { logError } from "./logger";

type BotInfo = NonNullable<BotConfig<Context>["botInfo"]>;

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

function resolveBotInfo(env: Env, deps?: BotDeps): BotInfo {
  if (deps?.botInfo) {
    return deps.botInfo;
  }

  const rawInfo = env.TELEGRAM_BOT_INFO?.trim();
  if (rawInfo) {
    try {
      const parsed = JSON.parse(rawInfo) as Partial<BotInfo>;
      if (parsed && parsed.is_bot === true && typeof parsed.id === "number") {
        return parsed as BotInfo;
      }
    } catch {
      // Fall back to deterministic default below
    }
  }

  const tokenPrefix = Number.parseInt(env.TELEGRAM_BOT_TOKEN.split(":")[0] ?? "0", 10);
  return {
    id: Number.isFinite(tokenPrefix) ? tokenPrefix : 0,
    is_bot: true,
    first_name: "HCMUS News Bot",
    username: env.TELEGRAM_BOT_USERNAME?.trim() ?? "",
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
}

export function createBot(env: Env, deps?: BotDeps): Bot<Context> {
  const bot = new Bot(env.TELEGRAM_BOT_TOKEN, {
    botInfo: resolveBotInfo(env, deps),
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

    if (ctx.hasCommand("check") && !isAllowedUser(env.ALLOWED_USER_IDS, ctx.from?.id)) {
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
