import { escapeTelegramHtml } from "./html";
import { logError } from "./logger";

const TELEGRAM_MAX_LENGTH = 4096;

export type SendResult =
  | { status: "ok" }
  | { status: "unreachable" }
  | { status: "transient_error"; detail: string };

function fitEscapedRaw(raw: string, maxEscapedLen: number): string {
  if (maxEscapedLen <= 0) return "";
  const full = escapeTelegramHtml(raw);
  if (full.length <= maxEscapedLen) return full;

  let end = Math.min(raw.length, maxEscapedLen);
  while (end > 0) {
    const code = raw.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      end--;
    }
    const candidate = escapeTelegramHtml(raw.slice(0, end).trimEnd() + "…");
    if (candidate.length <= maxEscapedLen) {
      return candidate;
    }
    const overflow = candidate.length - maxEscapedLen;
    end -= Math.max(1, Math.ceil(overflow / 4));
  }
  return "";
}

export function formatNewsAlertHtml(
  tag: string,
  title: string,
  summary: string,
  url: string,
): string {
  const safeTag = escapeTelegramHtml(tag.trim());
  const safeUrl = escapeTelegramHtml(url.trim());
  const footer = `\n\n🔗 Chi tiết: <a href="${safeUrl}">Xem bài viết</a>`;

  const rawTitle = title.trim();
  const maxTitleBudget = Math.max(80, TELEGRAM_MAX_LENGTH - footer.length - safeTag.length - 16);
  const safeTitle = fitEscapedRaw(rawTitle, maxTitleBudget);
  const header = `📰 <b>[${safeTag}] ${safeTitle}</b>`;

  const trimmedSummary = summary.trim();
  if (!trimmedSummary) {
    return `${header}${footer}`.slice(0, TELEGRAM_MAX_LENGTH);
  }

  const remainingForSummary = TELEGRAM_MAX_LENGTH - header.length - footer.length - 2;
  const safeSummary = fitEscapedRaw(trimmedSummary, remainingForSummary);
  if (!safeSummary) {
    return `${header}${footer}`.slice(0, TELEGRAM_MAX_LENGTH);
  }

  return `${header}\n\n${safeSummary}${footer}`;
}

export async function sendTelegramHtml(
  botToken: string,
  chatId: string,
  html: string,
  fetchFn: typeof fetch = fetch,
): Promise<SendResult> {
  try {
    const response = await fetchFn(
      `https://api.telegram.org/bot${botToken}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text: html,
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );

    if (response.ok) {
      return { status: "ok" };
    }

    const bodyText = await response.text();
    const normalizedBody = bodyText.toLowerCase();
    if (
      response.status === 403 ||
      (response.status === 400 && normalizedBody.includes("chat not found"))
    ) {
      return { status: "unreachable" };
    }

    logError("telegram_send_failed", `HTTP ${response.status}`, {
      chatId,
      body: bodyText.slice(0, 200),
    });
    return {
      status: "transient_error",
      detail: `HTTP ${response.status}: ${bodyText.slice(0, 120)}`,
    };
  } catch (error) {
    logError("telegram_send_exception", error, { chatId });
    return {
      status: "transient_error",
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}
