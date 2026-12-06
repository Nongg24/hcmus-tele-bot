import { Composer, type Context, InlineKeyboard } from "grammy";
import {
  getAllCategoryStates,
  getLatestArticles,
  getSubscriber,
  getUnnotifiedArticles,
  setSubscriberActive,
  upsertSubscriber,
} from "../../core/db";
import { escapeTelegramHtml } from "../../core/html";
import { logError } from "../../core/logger";
import { ALL_CATEGORIES, type BotDeps, type CommandModule, type NewsCategory } from "../../types";
import { runCrawlAndNotify } from "./notifier";
import { NEWS_SOURCES, SOURCE_BY_CATEGORY } from "./sources";

const HCM_DATE_FORMATTER = new Intl.DateTimeFormat("vi-VN", {
  timeZone: "Asia/Ho_Chi_Minh",
  hour12: false,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

function isCategory(value: string): value is NewsCategory {
  return Object.hasOwn(SOURCE_BY_CATEGORY, value);
}

function buildSubscribeKeyboard(selected: readonly NewsCategory[]): InlineKeyboard {
  const activeSet = new Set(selected);
  const keyboard = new InlineKeyboard();

  for (let i = 0; i < NEWS_SOURCES.length; i++) {
    const src = NEWS_SOURCES[i];
    const mark = activeSet.has(src.category) ? "✅" : "⬜";
    keyboard.text(`${mark} ${src.shortLabel}`, `news:sub:toggle:${src.category}`);
    if (i % 2 === 1) {
      keyboard.row();
    }
  }

  keyboard
    .text("✅ Bật tất cả", "news:sub:all")
    .text("🚫 Tắt tất cả", "news:sub:none");

  return keyboard;
}

function buildLatestKeyboard(): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  for (let i = 0; i < NEWS_SOURCES.length; i++) {
    const src = NEWS_SOURCES[i];
    keyboard.text(src.shortLabel, `news:latest:${src.category}`);
    if (i % 2 === 1 && i < NEWS_SOURCES.length - 1) {
      keyboard.row();
    }
  }
  return keyboard;
}

function formatLatestHtml(
  category: NewsCategory,
  articles: Awaited<ReturnType<typeof getLatestArticles>>,
): string {
  const source = SOURCE_BY_CATEGORY[category];
  if (articles.length === 0) {
    return (
      `📰 <b>${escapeTelegramHtml(source.label)}</b>\n\n` +
      `Chưa có tin tức nào được lưu. Dùng /check để quét ngay.`
    );
  }

  const lines = [`📰 <b>5 tin mới nhất — ${escapeTelegramHtml(source.tag)}</b>`, ""];
  articles.forEach((article, idx) => {
    lines.push(
      `${idx + 1}. <a href="${escapeTelegramHtml(article.url)}">${escapeTelegramHtml(article.title)}</a>`,
    );
  });
  return lines.join("\n");
}

function formatHcmTime(iso: string | null): string {
  if (!iso) return "Chưa quét";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : `${HCM_DATE_FORMATTER.format(date)} (UTC+7)`;
}

function isNotModifiedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.toLowerCase().includes("message is not modified");
}

async function ensureSubscriberActive(
  db: D1Database,
  chatId: string,
  userId: string,
): Promise<NewsCategory[]> {
  const existing = await getSubscriber(db, chatId);
  if (!existing) {
    const created = await upsertSubscriber(db, chatId, userId, [...ALL_CATEGORIES], true);
    return created.categories;
  }
  if (!existing.active) {
    await setSubscriberActive(db, chatId, true);
  }
  return existing.categories;
}

async function safeAnswerCallback(ctx: Context): Promise<void> {
  try {
    await ctx.answerCallbackQuery();
  } catch {
    // Ignore expired callback query timeouts
  }
}

export const newsModule: CommandModule = {
  name: "news",
  commands: [
    { command: "subscribe", description: "Đăng ký và chọn nguồn tin tức HCMUS" },
    { command: "unsubscribe", description: "Tạm dừng nhận thông báo tin tức" },
    { command: "status", description: "Xem trạng thái đăng ký và lịch quét nguồn" },
    { command: "latest", description: "Xem 5 tin mới nhất theo từng nguồn" },
    { command: "check", description: "Quét và gửi tin tức mới ngay lập tức" },
  ],
  createComposer(env: Env, deps?: BotDeps) {
    const composer = new Composer();

    composer.command("subscribe", async (ctx) => {
      const chatId = String(ctx.chat.id);
      const userId = String(ctx.from?.id ?? ctx.chat.id);
      const categories = await ensureSubscriberActive(env.DB, chatId, userId);

      await ctx.reply(
        "🔔 <b>Cấu hình nguồn thông báo HCMUS</b>\nNhấn vào từng mục bên dưới để bật hoặc tắt:",
        {
          parse_mode: "HTML",
          reply_markup: buildSubscribeKeyboard(categories),
        },
      );
    });

    composer.callbackQuery("news:open:sub", async (ctx) => {
      const chatId = String(ctx.chat?.id ?? ctx.from.id);
      const userId = String(ctx.from.id);
      const categories = await ensureSubscriberActive(env.DB, chatId, userId);
      await safeAnswerCallback(ctx);
      await ctx.reply(
        "🔔 <b>Cấu hình nguồn thông báo HCMUS</b>\nNhấn vào từng mục bên dưới để bật hoặc tắt:",
        {
          parse_mode: "HTML",
          reply_markup: buildSubscribeKeyboard(categories),
        },
      );
    });

    composer.callbackQuery(/^news:sub:(toggle:[a-z]+|all|none)$/, async (ctx) => {
      const chatId = String(ctx.chat?.id ?? ctx.from.id);
      const userId = String(ctx.from.id);
      const existing = await getSubscriber(env.DB, chatId);
      let nextCategories: NewsCategory[] = existing ? [...existing.categories] : [...ALL_CATEGORIES];

      const action = ctx.match[1];
      if (action === "all") {
        nextCategories = [...ALL_CATEGORIES];
      } else if (action === "none") {
        nextCategories = [];
      } else if (action.startsWith("toggle:")) {
        const target = action.slice("toggle:".length);
        if (isCategory(target)) {
          nextCategories = nextCategories.includes(target)
            ? nextCategories.filter((c) => c !== target)
            : [...nextCategories, target];
        }
      }

      await upsertSubscriber(env.DB, chatId, userId, nextCategories, true);
      try {
        await ctx.editMessageReplyMarkup({
          reply_markup: buildSubscribeKeyboard(nextCategories),
        });
      } catch (err) {
        if (!isNotModifiedError(err)) throw err;
      }
      await safeAnswerCallback(ctx);
    });

    composer.command("unsubscribe", async (ctx) => {
      const chatId = String(ctx.chat.id);
      const existing = await getSubscriber(env.DB, chatId);
      if (existing?.active) {
        await setSubscriberActive(env.DB, chatId, false);
      }
      await ctx.reply(
        "🔕 Đã tạm dừng nhận thông báo tin tức. Dùng /subscribe bất cứ lúc nào để bật lại.",
      );
    });

    composer.command("latest", async (ctx) => {
      const arg = ctx.match.trim().toLowerCase();
      if (arg && isCategory(arg)) {
        const articles = await getLatestArticles(env.DB, arg, 5);
        await ctx.reply(formatLatestHtml(arg, articles), {
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
        });
        return;
      }

      await ctx.reply("📰 Chọn nguồn tin bạn muốn xem 5 bài mới nhất:", {
        reply_markup: buildLatestKeyboard(),
      });
    });

    composer.callbackQuery("news:open:latest", async (ctx) => {
      await safeAnswerCallback(ctx);
      await ctx.reply("📰 Chọn nguồn tin bạn muốn xem 5 bài mới nhất:", {
        reply_markup: buildLatestKeyboard(),
      });
    });

    composer.callbackQuery(/^news:latest:([a-z]+)$/, async (ctx) => {
      const category = ctx.match[1];
      if (!isCategory(category)) {
        await safeAnswerCallback(ctx);
        return;
      }

      const articles = await getLatestArticles(env.DB, category, 5);
      try {
        await ctx.editMessageText(formatLatestHtml(category, articles), {
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
          reply_markup: buildLatestKeyboard(),
        });
      } catch (err) {
        if (!isNotModifiedError(err)) throw err;
      }
      await safeAnswerCallback(ctx);
    });

    composer.command("status", async (ctx) => {
      const chatId = String(ctx.chat.id);
      const [sub, states] = await Promise.all([
        getSubscriber(env.DB, chatId),
        getAllCategoryStates(env.DB),
      ]);
      const stateMap = new Map(states.map((s) => [s.category, s]));

      const subStatus = sub?.active ? "Đang bật ✅" : "Đang tắt 🔕";
      const subCats =
        sub && sub.categories.length > 0
          ? sub.categories.map((c) => SOURCE_BY_CATEGORY[c].shortLabel).join(", ")
          : "Chưa chọn nguồn nào";

      const lines = [
        "📊 <b>Trạng thái bot HCMUS News</b>",
        "",
        `• Thông báo của bạn: <b>${subStatus}</b>`,
        `• Nguồn đang theo dõi: ${escapeTelegramHtml(subCats)}`,
        "",
        "<b>Trạng thái quét các nguồn:</b>",
      ];

      for (const src of NEWS_SOURCES) {
        const st = stateMap.get(src.category);
        const timeText = formatHcmTime(st?.last_checked_at ?? null);
        const health = st?.last_error
          ? `Lỗi: ${escapeTelegramHtml(st.last_error.slice(0, 80))}`
          : st?.seeded
            ? "OK"
            : "Chưa khởi tạo";
        lines.push(`• <b>${escapeTelegramHtml(src.shortLabel)}</b>: ${escapeTelegramHtml(timeText)} — ${health}`);
      }

      await ctx.reply(lines.join("\n"), { parse_mode: "HTML" });
    });

    composer.command("check", async (ctx) => {
      const waiting = await ctx.reply("⏳ Đang quét 6 nguồn tin HCMUS...");

      const finishCheck = async () => {
        try {
          const report = await runCrawlAndNotify(env, { fetchFn: deps?.fetchFn });
          const pending = await getUnnotifiedArticles(env.DB, 20);

          const lines = ["✅ <b>Kiểm tra xong!</b>", ""];
          if (report.seededCategories.length > 0) {
            lines.push(`• Khởi tạo dữ liệu nền (không spam): ${report.seededCategories.length} nguồn`);
          }
          lines.push(`• Tin mới phát hiện: <b>${report.newArticlesInserted}</b>`);
          lines.push(`• Thông báo đã gửi: <b>${report.notificationsSent}</b>`);
          if (pending.length > 0) {
            lines.push(`• Còn lại trong hàng đợi (gửi ở chu kỳ tiếp theo): <b>${pending.length}</b>`);
          }
          const errEntries = Object.entries(report.errors);
          if (errEntries.length > 0) {
            lines.push("");
            lines.push("⚠️ <b>Nguồn gặp lỗi:</b>");
            for (const [cat, err] of errEntries) {
              lines.push(`• ${escapeTelegramHtml(cat)}: ${escapeTelegramHtml(String(err).slice(0, 100))}`);
            }
          }

          await ctx.api.editMessageText(
            waiting.chat.id,
            waiting.message_id,
            lines.join("\n"),
            { parse_mode: "HTML" },
          );
        } catch (error) {
          logError("manual_check_failed", error);
          try {
            await ctx.api.editMessageText(
              waiting.chat.id,
              waiting.message_id,
              "❌ Có lỗi xảy ra khi quét tin tức. Vui lòng thử lại sau.",
            );
          } catch {
            // Ignore secondary edit errors
          }
        }
      };

      if (deps?.waitUntil) {
        deps.waitUntil(finishCheck());
      } else {
        await finishCheck();
      }
    });

    return composer;
  },
};
