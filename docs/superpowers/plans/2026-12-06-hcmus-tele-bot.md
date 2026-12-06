# HCMUS News Telegram Bot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a \$0, 24/7 personal Telegram bot on Cloudflare Workers and D1 SQLite that monitors 6 official HCMUS news sources every 10 minutes, silently seeds initial history, optionally summarizes posts in Vietnamese with Gemini, and supports modular command expansion.

**Architecture:** A TypeScript Cloudflare Worker configured via `wrangler.jsonc` with two entrypoints: `POST /webhook` (verified via Web Crypto `timingSafeEqual` and routed through modular `grammY` `Composer` plugins) and a `*/10 * * * *` `scheduled` cron trigger that crawls 6 feeds (`JSON.parse`, lightweight RSS regex, and streaming `HTMLRewriter`), deduplicates in D1 SQLite, summarizes up to 5 queued posts via Gemini REST API, and sends escaped HTML alerts via Telegram Bot API.

**Tech Stack:** TypeScript, Cloudflare Workers (`wrangler` ^4.171.0), Cloudflare D1 (SQLite), `grammY` (^1.48.0), `vitest` (^5.1.2) + `@cloudflare/vitest-plugin` (^1.10.3).

**Spec:** `docs/superpowers/specs/2026-12-06-hcmus-tele-bot-design.md`

---

## Global Constraints

- Configure Worker in `wrangler.jsonc` (not `wrangler.toml`) with `compatibility_date: "2026-12-06"`, `compatibility_flags: ["nodejs_compat"]`, `observability: { enabled: true, logs: { enabled: true, head_sampling_rate: 1 }, traces: { enabled: true, head_sampling_rate: 1 } }`, and `triggers: { crons: ["*/10 * * * *"] }`.
- Generate `worker-configuration.d.ts` via `npx wrangler types`; never hand-write `interface Env` that duplicates bindings (augment optional `GEMINI_API_KEY?: string` / `TEST_MIGRATIONS?: D1Migration[]` in `src/env.d.ts` only if omitted by `wrangler types`, plus `declare module "cloudflare:workers" { interface ProvidedEnv extends Env {} }`).
- Zero heavy DOM/XML npm packages (`cheerio`, `linkedom`, `jsdom`, `defuddle`, `xml2js` forbidden); only runtime dependency in `package.json` `dependencies` is `grammy`.
- Emit structured JSON logs only (`console.log(JSON.stringify(...))` and `console.error(JSON.stringify(...))`); no module-level mutable request state; never destructure `ctx` (`ctx.waitUntil(...)`).
- Cap unnotified queue processing at `MAX_NOTIFY_PER_RUN = 5` per crawl run (`ORDER BY id ASC LIMIT 5`) to stay well under Cloudflare Free's 50-subrequest limit.
- Verify `X-Telegram-Bot-Api-Secret-Token` with SHA-256 + `crypto.subtle.timingSafeEqual`; enforce `chat.type === "private"` on all bot updates; format messages with `parse_mode: "HTML"`, `link_preview_options: { is_disabled: true }`, and max 4,096 UTF-16 code units.
- Use indexed queries only on D1 (`articles` lookups by `(category, id DESC)` or `(notified, id ASC)`) and `db.batch(...)` for multi-row inserts.

## Review Focus

1. HTML entities (`&#x1F33C;`, `&#8211;`, `&amp;`) and nested inline tags (`<span>`) inside WordPress/RSS/FIT titles must decode cleanly to UTF-8 text and then escape `<`, `>`, `&` once for Telegram HTML without double-unescaping unsafe tags (tested in Task 2).
2. `http://` links, `utm_*`/`fbclid`/`gclid` tracking params, `#hash` fragments, and trailing slashes on `*.hcmus.edu.vn` URLs must normalize to identical `normalizedUrl` values so feed link variations never double-notify (tested in Task 2).
3. A feed failing with timeout or HTTP 5xx on its very first crawl (`seeded === false`) must keep `seeded = 0` in `category_state` so its next successful crawl still seeds silently instead of flooding 10–15 historical posts as new (tested in Task 1 & Task 4).
4. Gemini summaries containing raw `<`, `>`, `&` characters (e.g., `ĐTB >= 7.0 & < 8.0`) or exceeding 3,500 chars must be HTML-escaped and truncated safely before appending the link so Telegram `sendMessage` never fails with `400 Bad Request` (tested in Task 3).
5. When `ALLOWED_USER_IDS` is set, commands (`/subscribe`, `/check`) and callback queries (`news:sub:*`) from unlisted users must perform zero D1 writes or crawls, while `/id` in a private chat still returns the caller's numeric IDs (tested in Task 5).

## File Structure

- `package.json`, `tsconfig.json`, `wrangler.jsonc`, `vitest.config.ts`, `.dev.vars.example`, `.gitignore` — Project, Worker, and `@cloudflare/vitest-plugin` test config.
- `migrations/0001_init.sql` — D1 schema (`subscribers`, `articles`, `category_state`) and indexes.
- `src/env.d.ts`, `src/types.ts` — Shared domain types, `CommandModule` contract, and `ProvidedEnv` test augmentation.
- `src/core/logger.ts`, `src/core/security.ts` — Structured JSON logger and SHA-256 `timingSafeEqual` token verifier.
- `src/core/db.ts` — D1 repository functions for categories, articles, and subscribers.
- `src/core/html.ts` — HTML entity decoding, Telegram HTML escaping, block-aware HTML-to-text, and URL normalization.
- `src/commands/news/sources.ts`, `src/commands/news/crawler.ts` — Definitions and extractors (WP-JSON, Joomla RSS, FIT `HTMLRewriter`) for all 6 HCMUS sources.
- `src/core/gemini.ts`, `src/core/telegram.ts` — Optional Gemini REST summarizer with model fallback, Telegram alert HTML formatter, and `sendMessage` delivery wrapper.
- `src/commands/news/notifier.ts` — `runCrawlAndNotify` orchestrator (parallel crawl, silent seeding, 5-item cap, FIT detail fetch, Gemini, delivery & 403 deactivation).
- `src/core/bot.ts`, `src/commands/{index,start,id}.ts`, `src/commands/news/index.ts`, `src/index.ts` — Modular `grammY` bot, commands, webhook/cron Worker entrypoints.
- `README.md` — BotFather, Cloudflare D1, Wrangler secrets, deploy, and `setWebhook` guide + how to add new command modules.
- `test/{apply-migrations,db,html,crawler,delivery,notifier,bot}.test.ts` — Real `workerd` + D1 unit/integration test suite.

---

### Task 1: Project Setup, Workers Vitest Harness, Security/Logger & D1 Repository

**Files:**
- Create: `package.json`, `tsconfig.json`, `wrangler.jsonc`, `vitest.config.ts`, `.dev.vars.example`, `.gitignore`, `migrations/0001_init.sql`, `src/env.d.ts`, `src/types.ts`, `src/core/logger.ts`, `src/core/security.ts`, `src/core/db.ts`, `src/index.ts`
- Test: `test/apply-migrations.ts`, `test/db.test.ts`

**Interfaces:**
- Consumes: `D1Database` binding (`env.DB`)
- Produces:
  - `src/types.ts`:
    - `NewsCategory = "hcmus" | "tintuc" | "ctda" | "lichthi" | "thongbao" | "fit"` and `ALL_CATEGORIES: readonly NewsCategory[]`
    - `RawCrawledArticle { category: NewsCategory; url: string; normalizedUrl: string; title: string; rawContent: string }`
    - `ArticleRow { id: number; category: NewsCategory; normalized_url: string; url: string; title: string; raw_content: string; summary: string; notified: number; created_at: string }`
    - `SubscriberRow { chat_id: string; user_id: string; categories: NewsCategory[]; active: boolean; created_at: string; updated_at: string }`
    - `CategoryStateRow { category: NewsCategory; seeded: boolean; last_checked_at: string | null; last_error: string | null }`
    - `BotDeps { fetchFn?: typeof fetch; botInfo?: import("grammy/types").UserFromGetMe }`, `CommandMeta { command: string; description: string }`, `CommandModule { name: string; commands: CommandMeta[]; createComposer(env: Env, deps?: BotDeps): Composer<Context> }`
  - `src/core/security.ts`: `verifySecretToken(provided: string | null, expected: string): Promise<boolean>`
  - `src/core/logger.ts`: `logInfo(event: string, data?: Record<string, unknown>): void`, `logError(event: string, error: unknown, data?: Record<string, unknown>): void`
  - `src/core/db.ts`:
    - `getCategoryState(db: D1Database, category: NewsCategory): Promise<CategoryStateRow>`
    - `getAllCategoryStates(db: D1Database): Promise<CategoryStateRow[]>`
    - `saveCrawlSuccess(db: D1Database, category: NewsCategory, itemsNewestFirst: RawCrawledArticle[], wasSeeded: boolean, checkedAt: string): Promise<number>` (reverses `itemsNewestFirst` to oldest-first before `INSERT OR IGNORE`, sets `notified = wasSeeded ? 0 : 1`, omits `raw_content` when seeding, flips `seeded = 1`, clears `last_error = NULL`, returns count of newly inserted rows via `meta.changes`)
    - `saveCrawlFailure(db: D1Database, category: NewsCategory, errorMsg: string, checkedAt: string): Promise<void>` (preserves `seeded` via `ON CONFLICT(category) DO UPDATE SET last_checked_at = excluded.last_checked_at, last_error = excluded.last_error`)
    - `getUnnotifiedArticles(db: D1Database, limit: number): Promise<ArticleRow[]>` (`ORDER BY id ASC LIMIT ?`)
    - `updateArticleSummary(db: D1Database, id: number, summary: string): Promise<void>`
    - `markArticleNotified(db: D1Database, id: number): Promise<void>`
    - `getLatestArticles(db: D1Database, category: NewsCategory, limit: number): Promise<ArticleRow[]>` (`ORDER BY id DESC LIMIT ?`)
    - `getSubscriber(db: D1Database, chatId: string): Promise<SubscriberRow | null>`
    - `upsertSubscriber(db: D1Database, chatId: string, userId: string, categories: NewsCategory[], active: boolean, now?: string): Promise<SubscriberRow>`
    - `setSubscriberActive(db: D1Database, chatId: string, active: boolean, now?: string): Promise<void>`
    - `getActiveSubscribers(db: D1Database): Promise<SubscriberRow[]>`

- [ ] **Step 1: Create config, migration, stub entrypoint, and install dependencies**

Create `package.json`, `tsconfig.json`, `wrangler.jsonc`, `vitest.config.ts`, `.dev.vars.example`, `.gitignore`, `migrations/0001_init.sql`, `src/env.d.ts`, `src/types.ts`, and a minimal `src/index.ts` (`/health` returning `200 { ok: true }`) + `test/apply-migrations.ts`:
- `package.json` includes scripts: `dev` (`wrangler dev`), `deploy` (`wrangler deploy`), `db:migrate:local` (`wrangler d1 migrations apply hcmus-tele-bot --local`), `db:migrate:remote` (`wrangler d1 migrations apply hcmus-tele-bot --remote`), `test` (`vitest run`), and `typecheck` (`tsc --noEmit`).
- `wrangler.jsonc` uses `name: "hcmus-tele-bot"`, `main: "src/index.ts"`, `compatibility_date: "2026-12-06"`, `compatibility_flags: ["nodejs_compat"]`, `observability` logs & traces enabled (`head_sampling_rate: 1`), `triggers.crons: ["*/10 * * * *"]`, `d1_databases: [{ binding: "DB", database_name: "hcmus-tele-bot", database_id: "00000000-0000-0000-0000-000000000000", migrations_dir: "migrations" }]`, `vars: { ALLOWED_USER_IDS: "", GEMINI_MODELS: "gemini-2.5-flash,gemini-2.5-flash-lite" }`, and `secrets: { required: ["TELEGRAM_BOT_TOKEN", "WEBHOOK_SECRET"] }`.
- `migrations/0001_init.sql` matches spec Section 6 exactly.
- `vitest.config.ts` uses `cloudflareTest` + `readD1Migrations("./migrations")` with `wrangler: { configPath: "./wrangler.jsonc" }` and test `miniflare.bindings` (`TEST_MIGRATIONS`, `TELEGRAM_BOT_TOKEN: "123456:TEST_TOKEN"`, `WEBHOOK_SECRET: "test-webhook-secret"`, `ALLOWED_USER_IDS: ""`, `GEMINI_API_KEY: ""`).
- Run `npm install` and `npx wrangler types` to generate `worker-configuration.d.ts`.

- [ ] **Step 2: Write the failing test (`test/db.test.ts`)**

```ts
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  getAllCategoryStates,
  getCategoryState,
  getLatestArticles,
  getSubscriber,
  getUnnotifiedArticles,
  markArticleNotified,
  saveCrawlFailure,
  saveCrawlSuccess,
  setSubscriberActive,
  updateArticleSummary,
  upsertSubscriber,
} from "../src/core/db";
import { verifySecretToken } from "../src/core/security";
import type { RawCrawledArticle } from "../src/types";

describe("security & D1 repository", () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM articles"),
      env.DB.prepare("DELETE FROM subscribers"),
      env.DB.prepare("DELETE FROM category_state"),
    ]);
  });

  it("verifies webhook secret token using constant-time comparison", async () => {
    expect(await verifySecretToken("secret-123", "secret-123")).toBe(true);
    expect(await verifySecretToken("secret-12", "secret-123")).toBe(false);
    expect(await verifySecretToken(null, "secret-123")).toBe(false);
    expect(await verifySecretToken("", "")).toBe(false);
  });

  it("seeds unseeded category silently with notified=1 and flips seeded=true", async () => {
    const items: RawCrawledArticle[] = [
      { category: "fit", url: "https://www.fit.hcmus.edu.vn/tin-tuc/d/newest", normalizedUrl: "https://www.fit.hcmus.edu.vn/tin-tuc/d/newest", title: "Newest", rawContent: "body" },
      { category: "fit", url: "https://www.fit.hcmus.edu.vn/tin-tuc/d/older", normalizedUrl: "https://www.fit.hcmus.edu.vn/tin-tuc/d/older", title: "Older", rawContent: "body" },
    ];
    const inserted = await saveCrawlSuccess(env.DB, "fit", items, false, "2026-12-06T04:00:00Z");
    expect(inserted).toBe(2);
    expect((await getCategoryState(env.DB, "fit")).seeded).toBe(true);
    expect(await getUnnotifiedArticles(env.DB, 10)).toHaveLength(0);
    const latest = await getLatestArticles(env.DB, "fit", 5);
    expect(latest.map((a) => a.title)).toEqual(["Newest", "Older"]);
  });

  it("keeps seeded=false when an unseeded category fails on first crawl (Review Focus #3)", async () => {
    await saveCrawlFailure(env.DB, "fit", "HTTP 500", "2026-12-06T04:00:00Z");
    const state = await getCategoryState(env.DB, "fit");
    expect(state.seeded).toBe(false);
    expect(state.last_error).toBe("HTTP 500");
  });

  it("inserts seeded crawl oldest-first as notified=0 and deduplicates repeats", async () => {
    await saveCrawlSuccess(env.DB, "hcmus", [], false, "2026-12-06T04:00:00Z");
    const items: RawCrawledArticle[] = [
      { category: "hcmus", url: "https://hcmus.edu.vn/b", normalizedUrl: "https://hcmus.edu.vn/b", title: "Second", rawContent: "text B" },
      { category: "hcmus", url: "https://hcmus.edu.vn/a", normalizedUrl: "https://hcmus.edu.vn/a", title: "First", rawContent: "text A" },
    ];
    expect(await saveCrawlSuccess(env.DB, "hcmus", items, true, "2026-12-06T04:10:00Z")).toBe(2);
    expect(await saveCrawlSuccess(env.DB, "hcmus", items, true, "2026-12-06T04:20:00Z")).toBe(0);

    const queue = await getUnnotifiedArticles(env.DB, 5);
    expect(queue.map((a) => a.title)).toEqual(["First", "Second"]);
    await updateArticleSummary(env.DB, queue[0].id, "• Tóm tắt");
    await markArticleNotified(env.DB, queue[0].id);
    expect((await getUnnotifiedArticles(env.DB, 5)).map((a) => a.title)).toEqual(["Second"]);
  });

  it("manages subscriber preferences and active state", async () => {
    const sub = await upsertSubscriber(env.DB, "1001", "2002", ["fit", "hcmus"], true, "2026-12-06T04:00:00Z");
    expect(sub.categories).toEqual(["fit", "hcmus"]);
    await setSubscriberActive(env.DB, "1001", false, "2026-12-06T04:05:00Z");
    const updated = await getSubscriber(env.DB, "1001");
    expect(updated?.active).toBe(false);
    expect(updated?.categories).toEqual(["fit", "hcmus"]);
    expect((await getAllCategoryStates(env.DB)).length).toBe(0);
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npm test`
Expected: FAIL with missing `../src/core/db` and `../src/core/security`.

- [ ] **Step 4: Implement `logger.ts`, `security.ts`, and `db.ts`**

- `src/core/logger.ts`: emit single-line JSON strings via `console.log` / `console.error`.
- `src/core/security.ts`: reject empty/null tokens, digest both `provided` and `expected` with `crypto.subtle.digest("SHA-256", ...)`, and compare with `crypto.subtle.timingSafeEqual`.
- `src/core/db.ts`: implement all indexed queries and `db.batch(...)` writes; wrap D1 `run()` / `first()` cleanly and convert `active` / `seeded` SQLite integers to booleans.

- [ ] **Step 5: Run tests and typecheck to verify pass**

Run: `npm test && npm run typecheck`
Expected: PASS (`5` tests passing in `test/db.test.ts`, 0 TypeScript errors).

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "chore: scaffold worker project, D1 schema, and repository layer"
```

---

### Task 2: HTML/URL Utilities & 6-Source HCMUS Crawler

**Files:**
- Create: `src/core/html.ts`, `src/commands/news/sources.ts`, `src/commands/news/crawler.ts`
- Test: `test/html.test.ts`, `test/crawler.test.ts`

**Interfaces:**
- Consumes: `NewsCategory`, `RawCrawledArticle` from `src/types.ts`
- Produces:
  - `src/core/html.ts`:
    - `escapeTelegramHtml(text: string): string`
    - `decodeHtmlEntities(text: string): string`
    - `stripHtmlToText(html: string): string` (replaces `</p>`, `<br>`, `</li>`, `</div>`, `</h1..6>` with newlines, strips `<script>`/`<style>` blocks and tags, decodes entities, collapses whitespace)
    - `normalizeUrl(rawUrl: string, baseUrl?: string): string`
  - `src/commands/news/sources.ts`:
    - `NewsSourceConfig { category: NewsCategory; tag: string; label: string; shortLabel: string; humanUrl: string; crawlUrl: string; format: "wp-json" | "rss" | "fit-html"; summarize: boolean }`
    - `NEWS_SOURCES: readonly NewsSourceConfig[]` and `SOURCE_BY_CATEGORY: Record<NewsCategory, NewsSourceConfig>` (exact 6 sources from spec Section 5)
  - `src/commands/news/crawler.ts`:
    - `parseWpJsonPosts(jsonText: string, category: NewsCategory): RawCrawledArticle[]`
    - `parseRssFeed(xmlText: string, category: NewsCategory): RawCrawledArticle[]`
    - `parseFitListResponse(response: Response, category?: NewsCategory): Promise<RawCrawledArticle[]>` (uses `HTMLRewriter` on `a[href^="/tin-tuc/d/"]`, deduplicates by `normalizedUrl`, caps at 15)
    - `extractFitDetailText(response: Response): Promise<string>` (uses `HTMLRewriter` on `article.post-content`)
    - `crawlSource(source: NewsSourceConfig, fetchFn?: typeof fetch): Promise<RawCrawledArticle[]>` (10s `AbortSignal.timeout(10_000)`, standard browser `User-Agent`, throws on non-2xx or empty parsed items)
    - `fetchFitArticleContent(url: string, fetchFn?: typeof fetch): Promise<string>`

- [ ] **Step 1: Write failing tests (`test/html.test.ts` and `test/crawler.test.ts`)**

In `test/html.test.ts`:
- Test Review Focus #1: `decodeHtmlEntities` decodes `&#x1F33C;`, `&#8211;`, `&amp;`, `&nbsp;`, `&ldquo;`, `&rdquo;`, and `escapeTelegramHtml(decodeHtmlEntities("A &amp; <b>B</b>"))` produces `"A &amp; &lt;b&gt;B&lt;/b&gt;"` without leaving raw `<` or `>`.
- Test Review Focus #2: `normalizeUrl` converts `http://ktdbcl.hcmus.edu.vn/post/?utm_source=fb&fbclid=123#top` to `"https://ktdbcl.hcmus.edu.vn/post"`, keeps query params like `?tabid=292`, and preserves `"/"` on root paths.
- Test `stripHtmlToText` preserves line breaks for paragraphs/lists and strips `<script>` tags.

In `test/crawler.test.ts`:
- Test `parseWpJsonPosts` decodes WP entities in `title.rendered`, normalizes `link`, and strips `content.rendered` into `rawContent` (capped at 6,000 chars).
- Test `parseRssFeed` extracts CDATA and plain `<item>` titles/links, normalizes `http://ktdbcl.hcmus.edu.vn/...` to `https://...`, caps at 10.
- Test `parseFitListResponse` against a mock `Response` containing `a[href^="/tin-tuc/d/"]` with nested `<span>` text, duplicate hrefs, tracking query strings, and 20 distinct links -> returns 15 deduplicated items with `https://www.fit.hcmus.edu.vn/tin-tuc/d/...`.
- Test `extractFitDetailText` extracts cleaned text from `<article class="post-content article-text-align">` and ignores surrounding header/footer chrome.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test`
Expected: FAIL with missing `html.ts`, `sources.ts`, `crawler.ts`.

- [ ] **Step 3: Implement `src/core/html.ts`, `src/commands/news/sources.ts`, and `src/commands/news/crawler.ts`**

Follow the exact interfaces and rules above. Ensure `HTMLRewriter` drains the transformed `Response` (`await new HTMLRewriter()...transform(response).arrayBuffer()`) so handlers execute completely inside `workerd`.

- [ ] **Step 4: Run tests and typecheck to verify pass**

Run: `npm test && npm run typecheck`
Expected: PASS across `db`, `html`, and `crawler` suites.

- [ ] **Step 5: Commit**

```bash
git add src/core/html.ts src/commands/news/sources.ts src/commands/news/crawler.ts test/html.test.ts test/crawler.test.ts
git commit -m "feat: add HTML/URL helpers and 6-source HCMUS crawlers"
```

---

### Task 3: Optional Gemini REST Summarizer & Telegram HTML Delivery

**Files:**
- Create: `src/core/gemini.ts`, `src/core/telegram.ts`
- Test: `test/delivery.test.ts`

**Interfaces:**
- Consumes: `escapeTelegramHtml` from `src/core/html.ts`, `logError` from `src/core/logger.ts`
- Produces:
  - `src/core/gemini.ts`:
    - `summarizeArticle(env: Pick<Env, "GEMINI_API_KEY" | "GEMINI_MODELS">, title: string, content: string, fetchFn?: typeof fetch): Promise<string>`
  - `src/core/telegram.ts`:
    - `formatNewsAlertHtml(tag: string, title: string, summary: string, url: string): string`
    - `SendResult = { status: "ok" } | { status: "unreachable" } | { status: "transient_error"; detail: string }`
    - `sendTelegramHtml(botToken: string, chatId: string, html: string, fetchFn?: typeof fetch): Promise<SendResult>`

- [ ] **Step 1: Write failing tests (`test/delivery.test.ts`)**

Test assertions:
- `summarizeArticle`:
  - Returns `""` with 0 `fetch` calls when `GEMINI_API_KEY` is empty/whitespace or `content.trim().length < 120`.
  - Sends `POST` to `generativelanguage.googleapis.com/v1beta/models/<model>:generateContent` with `x-goog-api-key` header (not in URL), truncating input content to 6,000 chars.
  - Falls back from first model in `GEMINI_MODELS` on `429`/`500` to the next model and returns trimmed summary text.
  - Returns `""` without throwing when all models fail or return empty candidates.
- `formatNewsAlertHtml`:
  - Formats with `📰 <b>[FIT@HCMUS] ...</b>`, optional summary block, and `🔗 Chi tiết: <a href="...">Xem bài viết</a>`.
  - Review Focus #4: Escapes `<`, `>`, `&` in both `title` and `summary` (e.g., `ĐTB >= 7.0 & < 8.0` -> `ĐTB &gt;= 7.0 &amp; &lt; 8.0`) and truncates overly long summaries (`4,500` chars) so total output length is `<= 4096` UTF-16 code units.
- `sendTelegramHtml`:
  - Sends `parse_mode: "HTML"` and `link_preview_options: { is_disabled: true }`.
  - Maps HTTP `200` (`{ ok: true }`) -> `{ status: "ok" }`, `403` or `400` containing `"chat not found"` -> `{ status: "unreachable" }`, `500`/`429`/network error -> `{ status: "transient_error", detail: ... }`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test`
Expected: FAIL with missing `gemini.ts` and `telegram.ts`.

- [ ] **Step 3: Implement `src/core/gemini.ts` and `src/core/telegram.ts`**

- `gemini.ts`: parse comma-separated `env.GEMINI_MODELS` (default `"gemini-2.5-flash,gemini-2.5-flash-lite"`), 8s `AbortSignal.timeout(8_000)` per model attempt, Vietnamese bullet-point prompt (`2-4` plain-text `• ` bullets covering target audience, deadlines/dates/locations, required actions).
- `telegram.ts`: escape `tag`, `title`, `summary`, and `url` via `escapeTelegramHtml`, enforce `<= 4096` UTF-16 length by slicing summary before appending the link footer.

- [ ] **Step 4: Run tests and typecheck to verify pass**

Run: `npm test && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/gemini.ts src/core/telegram.ts test/delivery.test.ts
git commit -m "feat: add optional Gemini summarizer and Telegram HTML delivery"
```

---

### Task 4: Crawl, Seed & Notification Orchestrator

**Files:**
- Create: `src/commands/news/notifier.ts`
- Test: `test/notifier.test.ts`

**Interfaces:**
- Consumes: `db.ts`, `sources.ts`, `crawler.ts`, `gemini.ts`, `telegram.ts`, `logger.ts`
- Produces:
  - `MAX_NOTIFY_PER_RUN = 5`
  - `CrawlRunReport { seededCategories: NewsCategory[]; newArticlesInserted: number; notificationsSent: number; articlesMarkedNotified: number; errors: Partial<Record<NewsCategory, string>> }`
  - `runCrawlAndNotify(env: Env, deps?: { fetchFn?: typeof fetch }): Promise<CrawlRunReport>`

- [ ] **Step 1: Write failing tests (`test/notifier.test.ts`)**

Test cases using real `env.DB` + stubbed `fetchFn` routing the 6 HCMUS URLs, FIT detail pages, Gemini API, and Telegram `sendMessage`:
1. **Silent initial seeding:** Empty DB + active subscriber on all 6 categories -> crawls all 6 in parallel, sets `seeded = true`, sends **0** Telegram messages, reports `seededCategories` of length 6.
2. **Failed initial crawl stays unseeded (Review Focus #3):** When `fit` returns HTTP 500 on first run, the other 5 seed silently while `fit` keeps `seeded = false` and records `errors.fit`; on the next run when `fit` returns 200, `fit` seeds silently with 0 Telegram messages.
3. **Queue cap + selective Gemini + FIT detail fetch:** Pre-seed all 6 categories, add 1 active subscriber (`["fit", "lichthi"]`). Return 7 new posts across `fit` (4 posts) and `lichthi` (3 posts). Verify:
   - Only `MAX_NOTIFY_PER_RUN = 5` alerts are sent (`notificationsSent === 5`), oldest first.
   - FIT detail pages are fetched and summarized with Gemini; `lichthi` skips Gemini; unsubscribed categories (`hcmus`, etc.) if queued with 0 matching active subscribers are marked `notified = 1` without calling Gemini or Telegram.
   - The remaining 2 queued articles stay `notified = 0` and are delivered on a second `runCrawlAndNotify` call.
4. **Delivery error semantics:** When Telegram returns `403` for subscriber A (`unreachable`), subscriber A becomes `active = false` in D1 and the article is marked `notified = 1` once no reachable subscribers remain; when Telegram returns `500` (`transient_error`), the article stays `notified = 0` for retry.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test`
Expected: FAIL with missing `notifier.ts`.

- [ ] **Step 3: Implement `src/commands/news/notifier.ts`**

Crawl all `NEWS_SOURCES` via `Promise.allSettled`, ingest each source against `category_state`, then query `getUnnotifiedArticles(env.DB, MAX_NOTIFY_PER_RUN)` and process delivery + `markArticleNotified` / `setSubscriberActive` per spec Section 6.

- [ ] **Step 4: Run tests and typecheck to verify pass**

Run: `npm test && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/commands/news/notifier.ts test/notifier.test.ts
git commit -m "feat: add crawl, seeding, and 5-per-run notification orchestrator"
```

---

### Task 5: Modular `grammY` Commands, Webhook/Cron Worker Entrypoint & Deployment Docs

**Files:**
- Create: `src/core/bot.ts`, `src/commands/index.ts`, `src/commands/start.ts`, `src/commands/id.ts`, `src/commands/news/index.ts`, `README.md`
- Modify: `src/index.ts`
- Test: `test/bot.test.ts`

**Interfaces:**
- Consumes: `CommandModule`, `BotDeps`, `verifySecretToken`, `db.ts`, `sources.ts`, `notifier.ts`, `escapeTelegramHtml`, `logger.ts`
- Produces:
  - `src/commands/index.ts`: `COMMAND_MODULES: readonly CommandModule[]` registering `startModule`, `idModule`, `newsModule`
  - `src/core/bot.ts`: `isAllowedUser(allowedRaw: string | undefined, userId: number | undefined): boolean`, `createBot(env: Env, deps?: BotDeps): Bot<Context>`
  - `src/index.ts`: default `{ fetch, scheduled } satisfies ExportedHandler<Env>` (`GET /health`, `POST /webhook`, `404` otherwise, `scheduled` running `ctx.waitUntil(runCrawlAndNotify(env))`)

- [ ] **Step 1: Write failing tests (`test/bot.test.ts`)**

Test assertions using `exports.default.fetch(...)` and `createBot(testEnv, { fetchFn })`:
- `GET /health` returns `200` `{ ok: true }`.
- `POST /webhook` without or with wrong `X-Telegram-Bot-Api-Secret-Token` returns `401` and does not invoke Telegram.
- Private chat guard: group message (`chat.type: "group"`) is ignored with 0 Telegram API calls and 0 DB writes.
- Owner lock (Review Focus #5): when `ALLOWED_USER_IDS = "99999"`:
  - `/subscribe`, `/check`, and callback query `news:sub:toggle:fit` from `user.id = 11111` perform 0 DB writes, 0 crawls, and 0 Telegram replies.
  - `/id` from `user.id = 11111` in a private chat still replies with `User ID` (`11111`) and `Chat ID`.
- Authorized command flows (`user.id = 99999` or empty `ALLOWED_USER_IDS`):
  - `/start` and `/help` reply with HTML welcome / command list.
  - `/subscribe` creates subscriber with all 6 categories active and renders 6 toggle buttons + `Bật tất cả` / `Tắt tất cả`; tapping `news:sub:toggle:fit` toggles `fit` off in D1 and calls `editMessageReplyMarkup`; `news:sub:none` empties categories; `news:sub:all` enables all 6.
  - `/unsubscribe` sets `active = false` in D1.
  - `/latest fit` returns top 5 cached `fit` articles; `/latest` (no args) renders category inline keyboard; tapping `news:latest:fit` edits the message with the 5 links.
  - `/status` formats `last_checked_at` in `Asia/Ho_Chi_Minh` and lists active categories.
  - `/check` runs `runCrawlAndNotify` and replies with crawl summary counts.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test`
Expected: FAIL with missing `bot.ts`, `commands/*`, and `/webhook` returning `404`.

- [ ] **Step 3: Implement `bot.ts`, command modules, `src/index.ts`, and `README.md`**

- `src/core/bot.ts`: configure `grammY` `Bot` with `client: deps?.fetchFn ? { fetch: deps.fetchFn } : undefined` and `botInfo: deps?.botInfo`, attach middleware enforcing `ctx.chat?.type === "private"` and `ALLOWED_USER_IDS` (bypassing only `/id`), mount all `COMMAND_MODULES`, and log errors via `bot.catch`.
- `src/commands/start.ts`, `src/commands/id.ts`, `src/commands/news/index.ts`, `src/commands/index.ts`: clean modular `Composer` implementations matching spec Section 6 (`Asia/Ho_Chi_Minh` formatting via `Intl.DateTimeFormat`, `escapeTelegramHtml` on titles/URLs/errors).
- `src/index.ts`: wire `GET /health`, `POST /webhook` (verified by `verifySecretToken` + `webhookCallback(bot, "cloudflare-mod")`), and `scheduled(controller, env, ctx)` calling `ctx.waitUntil(runCrawlAndNotify(env))`.
- `README.md`: step-by-step guide for `@BotFather`, creating D1 DB (`npx wrangler d1 create hcmus-tele-bot`), applying remote migrations, setting secrets (`TELEGRAM_BOT_TOKEN`, `WEBHOOK_SECRET`, optional `GEMINI_API_KEY`, `ALLOWED_USER_IDS`), `npm run deploy`, registering Telegram webhook (`setWebhook` with `secret_token`), and a 3-step template for adding future `src/commands/<feature>/` modules.

- [ ] **Step 4: Verify full test suite, typecheck, and Wrangler dry-run**

Run:
- `npm test` -> all test files pass inside `workerd` with D1 migrations applied.
- `npm run typecheck` -> 0 errors.
- `npx wrangler deploy --dry-run` -> clean Worker bundle output with Cron Trigger and D1 binding recognized.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: implement modular telegram bot, webhook/cron worker, and setup docs"
```
