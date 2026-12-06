import { Composer, InlineKeyboard } from "grammy";
import { isAllowedUser } from "../core/bot";
import { escapeTelegramHtml } from "../core/html";
import type { CommandModule } from "../types";

export function createStartModule(
  getModules: () => readonly CommandModule[],
): CommandModule {
  return {
    name: "start",
    commands: [
      { command: "start", description: "Giới thiệu và hướng dẫn sử dụng bot" },
      { command: "help", description: "Xem danh sách lệnh hiện có" },
    ],
    createComposer(env: Env) {
      const composer = new Composer();

      composer.command("start", async (ctx) => {
        const keyboard = new InlineKeyboard()
          .text("⚙️ Chọn nguồn tin", "news:open:sub")
          .text("📰 Xem tin mới", "news:open:latest");

        await ctx.reply(
          "👋 <b>Chào mừng đến với HCMUS News Bot!</b>\n\n" +
            "Bot tự động quét 6 trang tin tức của HCMUS mỗi 10 phút và gửi thông báo ngay khi có bài mới.\n\n" +
            "• Dùng /subscribe để bật/tắt từng nguồn tin\n" +
            "• Dùng /latest để xem 5 tin mới nhất\n" +
            "• Dùng /check để quét thủ công ngay\n" +
            "• Dùng /help để xem tất cả lệnh",
          { parse_mode: "HTML", reply_markup: keyboard },
        );
      });

      composer.command("help", async (ctx) => {
        const isAdmin = isAllowedUser(env.ALLOWED_USER_IDS, ctx.from?.id);
        const lines = ["📖 <b>Danh sách lệnh hỗ trợ:</b>", ""];
        for (const mod of getModules()) {
          for (const cmd of mod.commands) {
            if (cmd.command === "check" && !isAdmin) continue;
            lines.push(`/${escapeTelegramHtml(cmd.command)} — ${escapeTelegramHtml(cmd.description)}`);
          }
        }
        await ctx.reply(lines.join("\n"), { parse_mode: "HTML" });
      });

      return composer;
    },
  };
}
