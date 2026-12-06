# Design Spec: `hcmus-tele-bot`

**Date:** 2026-12-06
**Status:** Approved
**Location:** `C:\Users\LENOVO\.gemini\antigravity\scratch\hcmus-tele-bot`

---

## 1. Intent & Why

This project builds a personal Telegram bot for an HCMUS student to replace `cuogne/NewsTeleBot` (`@hcmus_tintuc_bot`), which stopped working.

- **Phase 1 (this spec):** Monitor 6 official HCMUS news/announcement pages every 10 minutes and push clean, source-tagged notifications (with optional Vietnamese AI summaries) to Telegram.
- **Future expansion:** Structure commands around modular, self-contained feature folders (inspired by `cuogne/discord-bot`) so new personal or student utilities (e.g., `/translate`, `/calendar`, `/gemini`, `/qr`, etc.) can be added later without modifying existing features.
- **Hosting motivation:** `NewsTeleBot` relied on external free infrastructure that can sleep or pause (such as Supabase Free). Running on **Cloudflare Workers + Cron Triggers + Cloudflare D1 (SQLite)** provides a \$0, credit-card-free, 24/7 host where neither compute nor database ever pauses due to inactivity.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
1. **Reliable 10-minute polling & notifications:** Poll all 6 HCMUS sources via Cloudflare Cron Trigger (`*/10 * * * *`), detect unseen articles, optionally generate concise Vietnamese summaries via Gemini REST API, and send HTML-formatted Telegram notifications tagged with the source name.
2. **Silent first-run seeding:** On the very first successful crawl of any category (`category_state.seeded = 0`), insert all fetched articles directly with `notified = 1` and flip `seeded = 1`. Initial deployment must never flood the user with dozens of old announcements, while immediately populating `/latest`.
3. **Interactive & on-demand commands:**
   - `/start` — Welcome message, brief usage guide, and quick-action inline buttons (manage subscriptions / check latest).
   - `/help` — Auto-generated or centralized command reference across registered command modules.
   - `/subscribe` — Interactive inline keyboard to toggle each of the 6 categories individually, plus `Bật tất cả` (Select All) and `Tắt tất cả` (Mute All). Creates/activates the subscriber record if missing (defaulting to all 6 categories enabled on initial `/subscribe` without args, or opening the toggle keyboard).
   - `/unsubscribe` — Deactivates notifications (`active = 0`) for the current chat while preserving category preferences for easy re-enabling.
   - `/status` — Shows current subscription state (active/paused), enabled categories, and last crawl timestamp/status per source.
   - `/latest [category]` — Shows the 5 most recent cached articles from D1 for a chosen category (or opens an inline category picker if `[category]` is omitted).
   - `/check` — Manually triggers an immediate crawl + notify cycle and reports how many new posts were found/sent (or crawled errors if any).
   - `/id` — Returns the caller's numeric Telegram `user_id` and `chat_id` so the owner can easily configure `ALLOWED_USER_IDS`.
4. **Owner access lock:** Support optional `ALLOWED_USER_IDS` environment variable (comma-separated Telegram numeric user IDs).
   - When `ALLOWED_USER_IDS` is non-empty, all commands and callback queries **except `/id`** silently ignore (or optionally reply unauthorized? — My call: ignore silently to avoid leaking bot behavior to strangers) any user whose `from.id` is not in the allowlist.
   - `/id` always responds in private chats so the owner can retrieve their ID before or after locking down the bot.
   - When `ALLOWED_USER_IDS` is empty/unset, allow any private chat (`chat.type === "private"`) so initial local/fresh setup works out of the box.
5. **Modular feature architecture:** Keep a strict `src/commands/<feature>/` layout where adding a new bot capability only requires creating a feature folder exporting a `CommandModule` (a `grammY` `Composer` + command metadata for `/help` and `setMyCommands`) and adding one line to `src/commands/index.ts`.

### Non-Goals (v1)
- Public multi-user SaaS features, admin panels, or per-user role hierarchies.
- Group/supergroup topic routing (`chat.type === "private"` only in v1; non-private chats are ignored).
- Non-news commands from `cuogne/discord-bot` (`calendar`, `translate`, `giaxang`, `studocu`, `coin`, etc.) — deferred to future iterations.
- Heavy browser rendering (Playwright/Puppeteer) or media transcoding (FFmpeg).

### Anti-Goals
- Depending on free-tier databases or containers that auto-pause/sleep (`Supabase Free`, un-pinged `Render Free`, `Koyeb`).
- Violating Cloudflare Workers Free Tier limits (10 ms CPU/invocation, 50 subrequests/invocation, 5M D1 reads/day, 100k D1 writes/day).
- Marking an article as `notified = 1` when Telegram delivery fails due to a transient error.
- Failing to deliver a news alert just because Gemini API is unconfigured, rate-limited, timed out, or errors out.

---

## 3. Platform & Telegram Constraints

### Cloudflare Workers Free Tier
- **10 ms CPU time per invocation:**
  - **No heavy JS DOM parsers** (`cheerio`, `linkedom`, `jsdom`, `defuddle`, `xml2js`).
  - Use native `JSON.parse` for WordPress REST APIs.
  - Use Cloudflare Workers' native streaming C++-backed `HTMLRewriter` for HTML parsing (FIT list page & FIT detail pages).
  - Use a lightweight regex/string tag extractor + HTML entity decoder for Joomla RSS `<item>` blocks (`<title>`, `<link>`, `<pubDate>`), which avoids DOM allocation and uses `< 0.5 ms` CPU.
- **50 subrequests (`fetch`) per invocation (My call):**
  - Crawling the 6 sources uses **6** subrequests.
  - Cap notification processing to **at most 5 unnotified articles per crawl run** (queried `ORDER BY id ASC LIMIT 5`).
  - Worst-case subrequests for 5 FIT articles = `6 (feeds) + 5 (FIT detail HTML) + 5 (Gemini REST calls) + 5 (Telegram sendMessage) = 21` subrequests (well under 50, leaving headroom for `/check` reply or multi-model Gemini fallback).
  - Any remaining `notified = 0` articles stay queued in D1 and are automatically processed on the next 10-minute cron tick.
- **D1 Free Tier (5M row reads/day, 100k row writes/day, 500 MB per DB):**
  - All queries on `articles` and `subscribers` must use primary keys or indexes (never unindexed full-table scans).
  - With ~10–30 new articles/day across 6 sites (~3,000–10,000 rows/year, `< 5 MB`), retention pruning is unnecessary in v1 (My call: skip automatic pruning to keep `/latest` history intact and avoid wasted D1 write operations).

### Telegram Bot API Constraints
- **Private chat only (v1):** Enforce `ctx.chat?.type === "private"` in middleware before command routing.
- **Webhook verification:** `POST /webhook` must verify the `X-Telegram-Bot-Api-Secret-Token` header matches `env.WEBHOOK_SECRET` using Web Crypto SHA-256 digests + `crypto.subtle.timingSafeEqual` (returning `401` on mismatch) before handing the request to `grammY`.
- **Message formatting & length:**
  - Use `parse_mode: "HTML"`. Escape `&`, `<`, `>` in dynamic text (`title`, `summary`, `url` attribute).
  - Telegram's `sendMessage` cap is 4,096 UTF-16 characters. Truncate `summary` safely (e.g., max 3,200 chars) if an LLM response ever exceeds expectations so `sendMessage` never rejects with `400 MESSAGE_TOO_LONG`.
  - Disable link preview (`link_preview_options: { is_disabled: true }`) on news alerts and `/latest` lists so multi-item or summary messages stay compact and readable (My call).

---

## 4. Approaches Considered

| Approach | Summary | Trade-offs | Decision |
|---|---|---|---|
| **Option 1: Cloudflare Workers + Cron + D1** | Serverless TypeScript worker with `*/10 * * * *` Cron Trigger, `grammY` webhook, native `HTMLRewriter`, and D1 SQLite. | \$0 forever, no credit card, never pauses/sleeps, deploys in one command. Trades off 10 ms CPU cap (rules out Playwright/FFmpeg later unless offloaded). | **Chosen** |
| **Option 2: Node.js + `node:sqlite` on VPS** | Long-running Docker/Node process using Azure for Students / GitHub Student Pack / Oracle Always Free. | No 10 ms CPU cap; supports heavy future scrapers. Requires VPS maintenance and annual student credit renewal or card verification. | Rejected |
| **Option 3: Render Free + cron-job.org + Turso** | Node webhook server woken every 10 min by external cron, backed by Turso SQLite. | Card-free Node.js, but glues 3 services together and sits tight against Render's 750h/month cap. | Rejected |

**Portability note (My call):** Keep crawler, notifier, Gemini summarizer, and command handlers written against standard Web `fetch` and small repository interfaces in `src/core/db.ts` so migrating to a Node.js VPS in the future only requires swapping the D1 adapter and webhook entrypoint.

---

## 5. The 6 HCMUS Sources & Exact Extraction Spec

All 6 sources were verified live on 2026-12-06 and use the fastest, cleanest endpoint per site:

| Key (`category`) | Display Tag | Human URL | Crawl Endpoint & Format | Content Extraction for Gemini |
|---|---|---|---|---|
| `hcmus` | `Thông tin SV - HCMUS` | https://hcmus.edu.vn/category/dao-tao/dai-hoc/thong-tin-danh-cho-sinh-vien | `https://hcmus.edu.vn/wp-json/wp/v2/posts?categories=3&per_page=10&_fields=title,link,content,date_gmt` (WP-JSON) | Strip HTML & decode entities from `content.rendered` (0 extra fetches) |
| `tintuc` | `Tin tức chung - HCMUS` | https://hcmus.edu.vn/category/tin-tuc/ | `https://hcmus.edu.vn/wp-json/wp/v2/posts?categories=1&per_page=10&_fields=title,link,content,date_gmt` (WP-JSON) | Strip HTML & decode entities from `content.rendered` (0 extra fetches) |
| `ctda` | `CLC/APCS - CTĐA@HCMUS` | https://www.ctda.hcmus.edu.vn/vi/thong-bao/ | `https://www.ctda.hcmus.edu.vn/wp-json/wp/v2/posts?per_page=10&_fields=title,link,content,date_gmt` (WP-JSON) | Strip HTML & decode entities from `content.rendered` (0 extra fetches) |
| `lichthi` | `Lịch thi - PKTĐBCL` | https://ktdbcl.hcmus.edu.vn/index.php/cong-tac-kh-o-thi/l-ch-thi-h-c-ky | `https://ktdbcl.hcmus.edu.vn/index.php/cong-tac-kh-o-thi/l-ch-thi-h-c-ky?format=feed&type=rss` (Joomla RSS) | **Skip Gemini** (short exam schedule/PDF link posts) |
| `thongbao` | `Thông báo - PKTĐBCL` | https://ktdbcl.hcmus.edu.vn/index.php/thong-bao | `https://ktdbcl.hcmus.edu.vn/index.php/thong-bao?format=feed&type=rss` (Joomla RSS) | **Skip Gemini** (short notice/PDF link posts) |
| `fit` | `FIT@HCMUS` | https://www.fit.hcmus.edu.vn/tin-tuc | `https://www.fit.hcmus.edu.vn/tin-tuc` (HTML via `HTMLRewriter`) | Fetch detail page (only for new unnotified items when Gemini is enabled); extract text inside `article.post-content` via `HTMLRewriter` |

### Why FIT scrapes `/tin-tuc` instead of `/vn/feed.aspx`
`NewsTeleBot` used `https://www.fit.hcmus.edu.vn/vn/feed.aspx`, which mixes external job postings with school notices and links to legacy `Default.aspx?tabid=292&newsid=...` URLs (~85 seconds response time when tested live). Scraping `https://www.fit.hcmus.edu.vn/tin-tuc` directly returns in `< 1s`, exposes ~53 clean `/tin-tuc/d/<slug>` announcement links across the category cards, and links to fast detail pages containing `<article class="post-content ...">`.

### Extraction & Ordering Rules
- **FIT HTML list parsing (`HTMLRewriter`):** Match `a[href^="/tin-tuc/d/"]`. Resolve against `https://www.fit.hcmus.edu.vn`. Collect inner text + `href`, deduplicate by normalized URL preserving DOM order, and keep up to the first 15 items (My call: 15 covers the top items across FIT's categorized cards without storing redundant tail links, while ensuring new posts in any top card are captured).
- **WordPress JSON (`hcmus`, `tintuc`, `ctda`):** Decode HTML entities in `title.rendered` (WP encodes Vietnamese quotes/dashes like `&#8211;`, `&amp;`). Extract clean plain text from `content.rendered` (preserving block breaks around `</p>`, `<br>`, `</li>`) and store up to 6,000 chars in `raw_content` (My call: empty `raw_content` is fine once notified, or keep truncated 6,000 chars only when needed for summarization).
- **Joomla RSS (`lichthi`, `thongbao`):** Parse `<item>` blocks, extract `<title>` and `<link>` (stripping `<![CDATA[...]]>` wrappers and decoding XML/HTML entities). Keep up to 10 items.
- **Insertion order for notifications (My call):** Crawled feeds return newest-first (`[newest, ..., oldest]`). Reverse the new-article slice before inserting into D1 so the oldest unseen item gets the lowest `id` and notifications arrive in chronological order (`oldest -> newest`).
- **URL normalization (`normalizeUrl`):**
  1. Parse with `new URL(rawUrl)`.
  2. If `hostname` ends with `hcmus.edu.vn`, force `protocol = "https:"`.
  3. Strip tracking params (`utm_*`, `fbclid`, `gclid`).
  4. Clear `url.hash = ""`.
  5. Remove trailing slash from `pathname` when `pathname.length > 1`.
- **HTTP resilience:**
  - `AbortSignal.timeout(10_000)` on every outbound `fetch()`.
  - Standard browser `User-Agent` header.
  - `Promise.allSettled` across all 6 sources so one unreachable site never aborts the other 5. Record `last_checked_at` and `last_error` (`NULL` on success, error message on failure) in `category_state`.

---

## 6. Architecture, Database Schema & Runtime Flows

### Tech Stack (My call)
- **Runtime:** Cloudflare Workers (`wrangler.jsonc` with `compatibility_date: "2026-12-06"`, `compatibility_flags: ["nodejs_compat"]`, and `observability` logs + traces enabled with structured JSON logging).
- **Language:** TypeScript (strict mode, with `Env` generated via `npx wrangler types` into `worker-configuration.d.ts`).
- **Telegram Framework:** `grammY` (`webhookCallback(bot, "cloudflare-mod")`).
- **Database:** Cloudflare D1 (SQLite) via `env.DB` binding.
- **Tooling:** `wrangler` (dev/deploy/D1 migrations), `vitest` + `@cloudflare/vitest-plugin` (`cloudflareTest` + `readD1Migrations` running tests inside real `workerd` with real D1 bindings).

### Environment Variables & Secrets (`Env`)
| Name | Kind | Purpose |
|---|---|---|
| `DB` | D1 Binding | Cloudflare D1 database binding |
| `TELEGRAM_BOT_TOKEN` | Secret | Bot token from `@BotFather` |
| `WEBHOOK_SECRET` | Secret | Secret token verified via `X-Telegram-Bot-Api-Secret-Token` header |
| `ALLOWED_USER_IDS` | Var / Secret (optional) | Comma-separated numeric Telegram user IDs allowed to use bot commands (except `/id`) |
| `GEMINI_API_KEY` | Secret (optional) | Google AI Studio API key; if omitted, summaries are skipped cleanly |
| `GEMINI_MODELS` | Var (optional) | Comma-separated fallback models, default `"gemini-2.5-flash,gemini-2.5-flash-lite"` |

### D1 Schema (`migrations/0001_init.sql`)
```sql
CREATE TABLE IF NOT EXISTS subscribers (
  chat_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  categories TEXT NOT NULL, -- JSON array of category keys, e.g. ["hcmus","fit",...]
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category TEXT NOT NULL,
  normalized_url TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  raw_content TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  notified INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(category, normalized_url)
);

CREATE INDEX IF NOT EXISTS idx_articles_cat_id ON articles(category, id DESC);
CREATE INDEX IF NOT EXISTS idx_articles_unnotified ON articles(notified, id ASC);

CREATE TABLE IF NOT EXISTS category_state (
  category TEXT PRIMARY KEY,
  seeded INTEGER NOT NULL DEFAULT 0,
  last_checked_at TEXT,
  last_error TEXT
);
```

### Worker Entrypoints (`src/index.ts`)
1. **`fetch(request, env, ctx)`**
   - `GET /health` -> `200 OK` `{ "ok": true }`.
   - `POST /webhook` -> verify `X-Telegram-Bot-Api-Secret-Token` against `env.WEBHOOK_SECRET` via `verifySecretToken` (SHA-256 + `crypto.subtle.timingSafeEqual`; return `401` if invalid/missing, or `500` if `WEBHOOK_SECRET` isn't configured), then delegate to `webhookCallback(createBot(env), "cloudflare-mod")`.
   - Any other route -> `404 Not Found`.
2. **`scheduled(controller, env, ctx)`**
   - Configured in `wrangler.jsonc` with `"triggers": { "crons": ["*/10 * * * *"] }`.
   - Calls `ctx.waitUntil(runCrawlAndNotify(env))`.

### Crawl, Seeding & Notification Flow (`runCrawlAndNotify`)
1. **Acquire active state & crawl all 6 sources in parallel** using `Promise.allSettled`.
2. **Per-source DB ingestion:**
   - Look up `category_state` row for `category` (defaulting `seeded = 0` if missing).
   - If the source fetch **failed**: upsert `category_state` preserving `seeded`, updating `last_checked_at` and `last_error`. Do not insert anything.
   - If the source fetch **succeeded**:
     - Reverse items (`oldest -> newest`) so lower `id` corresponds to older items.
     - If `seeded === 0`: `INSERT OR IGNORE` all items with `notified = 1` (and empty `raw_content` to save space/work), then upsert `category_state` with `seeded = 1, last_error = NULL`.
     - If `seeded === 1`: `INSERT OR IGNORE` all items with `notified = 0` (storing extracted `raw_content` for WP-JSON sources), then upsert `category_state` with `last_error = NULL`.
     - Use D1 `db.batch(...)` for inserts per source to minimize round-trips and stay fast.
3. **Process unnotified queue (max 5 items per run):**
   - Query `SELECT * FROM articles WHERE notified = 0 ORDER BY id ASC LIMIT 5`.
   - If none, finish early.
   - Fetch active subscribers: `SELECT chat_id, categories FROM subscribers WHERE active = 1`.
   - For each queued article:
     - Determine matching subscribers (those whose `categories` JSON array contains `article.category`).
     - **If 0 matching active subscribers:** mark `notified = 1` immediately (My call: avoids wasting Gemini quota or blocking the 5-item queue for categories nobody subscribed to; `/latest` still shows the post).
     - **If >= 1 matching active subscribers:**
       1. If `env.GEMINI_API_KEY` is set and source allows summary (`hcmus`, `tintuc`, `ctda`, `fit`):
          - For `fit`, if `raw_content` is empty, fetch `article.url` and extract `article.post-content` text via `HTMLRewriter`.
          - If extracted text length >= 120 chars, call `summarizeWithGemini(env, article.title, text)` (8s timeout, fallback through `GEMINI_MODELS`). Save any non-empty summary to `articles.summary`.
       2. Format Telegram HTML message:
          ```html
          📰 <b>[FIT@HCMUS] Tiêu đề bài viết</b>

          • Ý chính 1
          • Ý chính 2

          🔗 Chi tiết: <a href="https://...">Xem bài viết</a>
          ```
          (If summary is empty, omit the summary paragraph cleanly.)
       3. Send via Telegram Bot API `sendMessage` (`parse_mode: "HTML"`, `link_preview_options: { is_disabled: true }`) to each matching subscriber:
          - If Telegram returns `403` (bot blocked by user) or `400 chat not found`: mark that subscriber `active = 0` in `subscribers`.
          - Track whether at least one active subscriber succeeded (or all active matching subscribers were permanently unreachable `403`).
          - Mark `articles.notified = 1` if delivered or if no reachable subscribers remain; if a transient `5xx`/network/`429` failure occurred on all deliveries, keep `notified = 0` so the next cron tick retries automatically.

### Gemini Summarizer (`src/core/gemini.ts`)
- Calls `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent` via native `fetch` with `x-goog-api-key` header (My call: passing key in header avoids leaking secrets in URL logs).
- Loops through `GEMINI_MODELS` (default `gemini-2.5-flash`, then `gemini-2.5-flash-lite`) on `429` / `5xx` / timeout (8s `AbortSignal.timeout`).
- Input text truncated to 6,000 chars.
- Prompt instructs Gemini to return 2–4 concise Vietnamese plain-text bullet points starting with `• ` covering: target audience, key deadlines/dates/locations, and required actions — no markdown bold/headers, no preamble. Any failure returns `""`.

### Command UX & `/subscribe` Inline Keyboard (`My call`)
- **`/start`**: Introduces the bot, checks if the user is already in `subscribers`, and includes inline buttons: `⚙️ Chọn nguồn tin (/subscribe)` and `📰 Xem tin mới (/latest)`.
- **`/subscribe`**:
  - Ensures a row exists in `subscribers` (if brand new, inserts with all 6 categories enabled and `active = 1`; if previously unsubscribed `active = 0`, sets `active = 1`).
  - Sends (and edits in-place on button taps via `editMessageReplyMarkup`) a 2-column inline keyboard showing `✅ <Short Label>` or `⬜ <Short Label>` for each of the 6 categories, plus a bottom row with `✅ Bật tất cả` and `🚫 Tắt tất cả`.
  - Callback data format: `news:sub:toggle:<category>`, `news:sub:all`, `news:sub:none`.
- **`/unsubscribe`**: Sets `active = 0` for the chat and confirms how to re-enable (`/subscribe`).
- **`/latest [category]`**:
  - If `[category]` matches one of the 6 keys (`hcmus`, `tintuc`, `ctda`, `lichthi`, `thongbao`, `fit`), replies immediately with the latest 5 articles from D1 (`ORDER BY id DESC LIMIT 5`) as numbered HTML links.
  - If omitted or unrecognized, shows an inline keyboard of the 6 categories (`news:latest:<category>`) and updates the message with the 5 latest links on tap.
- **`/status`**: Shows subscription status (`Đang bật` / `Đang tắt`), subscribed sources, and each source's `last_checked_at` (formatted in `Asia/Ho_Chi_Minh`, UTC+7) + status (`OK` or short error).
- **`/check`**: Triggers `runCrawlAndNotify(env)` on demand, updates the waiting message with counts of newly found & sent articles (or if queued > 5, notes remaining items will send on the next cycle).
- **`/id`**: Replies with `User ID` and `Chat ID` in `<code>...</code>` for copy-pasting into `ALLOWED_USER_IDS`.
- **Middleware protection against double execution (My call):** No global state across invocations; `/check` relies on D1 `UNIQUE(category, normalized_url)` and `notified` flags. To prevent rapid double-taps on `/check` within the same minute, that's harmless since `INSERT OR IGNORE` deduplicates.

---

## 7. Project Layout & Builder Scope

```text
hcmus-tele-bot/
├── docs/
│   └── superpowers/
│       └── specs/
│           └── 2026-12-06-hcmus-tele-bot-design.md
├── migrations/
│   └── 0001_init.sql
├── src/
│   ├── index.ts                  # Worker fetch (/webhook, /health) & scheduled handler
│   ├── types.ts                  # Env, NewsCategory, Article, Subscriber, CommandModule
│   ├── core/
│   │   ├── bot.ts                # grammY factory, private-chat & ALLOWED_USER_IDS middleware, module loader
│   │   ├── db.ts                 # D1 repository helpers (subscribers, articles, category_state)
│   │   ├── gemini.ts             # Optional Gemini REST summarizer with model fallback
│   │   ├── html.ts               # HTML escape, entity decoding, plain-text stripping, URL normalization
│   │   └── telegram.ts           # Direct Telegram sendMessage helper for cron notifications (no grammY Bot webhook overhead needed)
│   └── commands/
│       ├── index.ts              # Central registry of all CommandModule instances
│       ├── start.ts              # /start & /help
│       ├── id.ts                 # /id (allowed even when ALLOWED_USER_IDS is active)
│       └── news/
│           ├── index.ts          # /subscribe, /unsubscribe, /status, /latest, /check + callback queries
│           ├── sources.ts        # Static definitions of the 6 HCMUS sources
│           ├── crawler.ts        # WP-JSON, Joomla RSS, FIT HTMLRewriter list + detail extractors
│           └── notifier.ts       # runCrawlAndNotify orchestrator (seeding, queue cap, Gemini, delivery)
├── test/
│   ├── html.test.ts              # URL normalization, entity decode, HTML-to-text, Telegram escaping
│   ├── crawler.test.ts           # RSS parser, WP-JSON parser, FIT HTML extraction tests with fixtures
│   ├── notifier.test.ts          # Silent seeding, 5-article cap, Gemini fallback, 403 auto-deactivate
│   └── bot.test.ts               # ALLOWED_USER_IDS & /id bypass, /subscribe toggle logic
├── package.json
├── tsconfig.json
├── vitest.config.ts
├── wrangler.jsonc
├── worker-configuration.d.ts     # Generated via npx wrangler types (gitignored or committed)
├── .dev.vars.example
├── .gitignore
└── README.md                     # Step-by-step Cloudflare + BotFather + D1 + webhook setup guide
```

### Scripts in `package.json`
- `dev`: `wrangler dev`
- `deploy`: `wrangler deploy`
- `db:migrate:local`: `wrangler d1 migrations apply hcmus-tele-bot --local`
- `db:migrate:remote`: `wrangler d1 migrations apply hcmus-tele-bot --remote`
- `test`: `vitest run`
- `typecheck`: `tsc --noEmit`

### What's Left to the Builder
- Exact TypeScript interfaces and function signatures within the modules above.
- Complete HTML/XML named + numeric entity decoding helper (`&amp;`, `&lt;`, `&gt;`, `&quot;`, `&#39;`, `&#x...;`, `&#...;`, `&nbsp;`, `&ndash;`, `&mdash;`, `&lsquo;`, `&rsquo;`, `&ldquo;`, `&rdquo;`).
- Exact `@cloudflare/vitest-plugin` test setup (`test/apply-migrations.ts` + mocked `fetch`) so tests run inside real `workerd` against real local D1 without remote Cloudflare credentials.
- Exact `README.md` commands for creating the D1 database, setting Wrangler secrets (`TELEGRAM_BOT_TOKEN`, `WEBHOOK_SECRET`, optional `GEMINI_API_KEY`, `ALLOWED_USER_IDS`), deploying, and registering the Telegram webhook (`setWebhook` with `secret_token`).
