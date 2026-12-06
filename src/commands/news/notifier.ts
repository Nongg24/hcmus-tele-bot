import {
  getActiveSubscribers,
  getAllCategoryStates,
  getUnnotifiedArticles,
  markArticleNotified,
  saveCrawlFailure,
  saveCrawlSuccess,
  setSubscriberActive,
  updateArticleSummary,
} from "../../core/db";
import { summarizeArticle } from "../../core/gemini";
import { logError, logInfo } from "../../core/logger";
import { formatNewsAlertHtml, sendTelegramHtml } from "../../core/telegram";
import type { NewsCategory } from "../../types";
import { crawlSource, fetchFitArticleContent } from "./crawler";
import { NEWS_SOURCES, SOURCE_BY_CATEGORY } from "./sources";

export const MAX_NOTIFY_PER_RUN = 5;
const SUBREQUEST_BUDGET = 45;

export interface CrawlRunReport {
  seededCategories: NewsCategory[];
  newArticlesInserted: number;
  notificationsSent: number;
  articlesMarkedNotified: number;
  errors: Partial<Record<NewsCategory, string>>;
}

export async function runCrawlAndNotify(
  env: Env,
  deps?: { fetchFn?: typeof fetch },
): Promise<CrawlRunReport> {
  const fetchFn = deps?.fetchFn ?? fetch;
  const checkedAt = new Date().toISOString();
  const report: CrawlRunReport = {
    seededCategories: [],
    newArticlesInserted: 0,
    notificationsSent: 0,
    articlesMarkedNotified: 0,
    errors: {},
  };

  const existingStates = await getAllCategoryStates(env.DB);
  const seededMap = new Map(existingStates.map((s) => [s.category, s.seeded]));

  const crawlResults = await Promise.allSettled(
    NEWS_SOURCES.map((source) => crawlSource(source, fetchFn)),
  );

  for (let i = 0; i < NEWS_SOURCES.length; i++) {
    const source = NEWS_SOURCES[i];
    const outcome = crawlResults[i];
    const wasSeeded = seededMap.get(source.category) ?? false;

    if (outcome.status === "rejected") {
      const errorMsg =
        outcome.reason instanceof Error
          ? outcome.reason.message
          : String(outcome.reason);
      report.errors[source.category] = errorMsg;
      logError("crawl_source_failed", outcome.reason, {
        category: source.category,
        url: source.crawlUrl,
      });
      await saveCrawlFailure(env.DB, source.category, errorMsg, checkedAt);
      continue;
    }

    const inserted = await saveCrawlSuccess(
      env.DB,
      source.category,
      outcome.value,
      wasSeeded,
      checkedAt,
    );

    if (!wasSeeded) {
      report.seededCategories.push(source.category);
    } else {
      report.newArticlesInserted += inserted;
    }
  }

  const queued = await getUnnotifiedArticles(env.DB, MAX_NOTIFY_PER_RUN);
  if (queued.length === 0) {
    logInfo("crawl_run_finished", { ...report });
    return report;
  }

  let activeSubscribers = await getActiveSubscribers(env.DB);
  let subrequestsUsed = NEWS_SOURCES.length;

  for (const article of queued) {
    const matching = activeSubscribers.filter((sub) =>
      sub.categories.includes(article.category),
    );

    if (matching.length === 0) {
      await markArticleNotified(env.DB, article.id);
      report.articlesMarkedNotified++;
      continue;
    }

    const source = SOURCE_BY_CATEGORY[article.category];
    const willSummarize = Boolean(
      !article.summary && env.GEMINI_API_KEY?.trim() && source.summarize,
    );
    const neededSubrequests =
      (willSummarize
        ? source.format === "fit-html" && !article.raw_content
          ? 2
          : 1
        : 0) + matching.length;

    // shortcut: ~35 active subscribers per category on Workers Free 50-subrequest cap, upgrade to Cloudflare Queues or Workers Paid when subscriber count exceeds ~35
    if (
      subrequestsUsed > NEWS_SOURCES.length &&
      subrequestsUsed + neededSubrequests > SUBREQUEST_BUDGET
    ) {
      break;
    }
    subrequestsUsed += neededSubrequests;

    let summary = article.summary;

    if (!summary && env.GEMINI_API_KEY?.trim() && source.summarize) {
      let content = article.raw_content;
      if (!content && source.format === "fit-html") {
        try {
          content = await fetchFitArticleContent(article.url, fetchFn);
        } catch (error) {
          logError("fit_detail_fetch_failed", error, {
            articleId: article.id,
            url: article.url,
          });
          content = "";
        }
      }

      if (content) {
        summary = await summarizeArticle(env, article.title, content, fetchFn);
        if (summary) {
          await updateArticleSummary(env.DB, article.id, summary);
        }
      }
    }

    const html = formatNewsAlertHtml(source.tag, article.title, summary, article.url);

    let okCount = 0;
    let transientCount = 0;

    for (const sub of matching) {
      const result = await sendTelegramHtml(
        env.TELEGRAM_BOT_TOKEN,
        sub.chat_id,
        html,
        fetchFn,
      );

      if (result.status === "ok") {
        okCount++;
        report.notificationsSent++;
      } else if (result.status === "unreachable") {
        await setSubscriberActive(env.DB, sub.chat_id, false);
        activeSubscribers = activeSubscribers.filter((s) => s.chat_id !== sub.chat_id);
        logInfo("subscriber_deactivated", { chatId: sub.chat_id });
      } else {
        transientCount++;
      }
    }

    if (okCount > 0 || transientCount === 0) {
      await markArticleNotified(env.DB, article.id);
      report.articlesMarkedNotified++;
    }
  }

  logInfo("crawl_run_finished", { ...report });
  return report;
}
