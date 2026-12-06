import { Composer } from "grammy";
import type { CommandModule } from "../types";

export const idModule: CommandModule = {
  name: "id",
  commands: [{ command: "id", description: "Xem Telegram User ID và Chat ID" }],
  createComposer() {
    const composer = new Composer();
    composer.command("id", async (ctx) => {
      const userId = ctx.from?.id ?? "unknown";
      const chatId = ctx.chat?.id ?? "unknown";
      await ctx.reply(
        `🆔 <b>Thông tin Telegram ID của bạn</b>\n\n` +
          `• User ID: <code>${userId}</code>\n` +
          `• Chat ID: <code>${chatId}</code>`,
        { parse_mode: "HTML" },
      );
    });
    return composer;
  },
};
