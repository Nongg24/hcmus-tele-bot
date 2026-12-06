# HCMUS News Telegram Bot

A personal, \$0 24/7 Telegram bot running on **Cloudflare Workers + Cron Triggers + D1 SQLite**. It monitors 6 official HCMUS news sources every 10 minutes, silently seeds initial history on first run, optionally summarizes long articles in Vietnamese via Gemini, and is structured around modular commands so you can add new features easily.

## Monitored Sources

| Category | Source | Method |
|---|---|---|
| `hcmus` | Thông tin dành cho sinh viên | WordPress JSON API |
| `tintuc` | Tin tức chung - HCMUS | WordPress JSON API |
| `ctda` | CLC/APCS - CTĐA@HCMUS | WordPress JSON API |
| `lichthi` | Lịch thi - Phòng khảo thí | Joomla RSS |
| `thongbao` | Thông báo - Phòng khảo thí | Joomla RSS |
| `fit` | Khoa CNTT - FIT@HCMUS | Streaming `HTMLRewriter` |

## Commands

- `/start` — Welcome message and quick actions
- `/help` — List all registered commands
- `/subscribe` — Interactive inline keyboard to toggle any of the 6 sources
- `/unsubscribe` — Pause notifications while keeping your preferences
- `/status` — Show subscription state and last crawl timestamp per source (UTC+7)
- `/latest [category]` — Show the 5 most recent cached posts
- `/check` — Manually trigger a crawl & notification run
- `/id` — Show your Telegram `User ID` and `Chat ID` (for `ALLOWED_USER_IDS`)

---

## Setup & Deployment (Free, No Credit Card)

### 1. Prerequisites
- A free [Cloudflare account](https://dash.cloudflare.com/sign-up)
- Node.js 20+ installed locally
- A Telegram bot token from [@BotFather](https://t.me/BotFather) (`/newbot`)

### 2. Install & Log In to Cloudflare
```bash
npm install
npx wrangler login
```

### 3. Create D1 Database & Apply Schema
```bash
npx wrangler d1 create hcmus-tele-bot
```
Copy the printed `database_id` into `wrangler.jsonc` under `d1_databases[0].database_id`, then run:
```bash
npm run db:migrate:remote
```

### 4. Set Required Secrets
Generate a random webhook secret (e.g. `node -e "console.log(crypto.randomBytes(24).toString('hex'))"`), then upload your secrets:
```bash
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put WEBHOOK_SECRET
```
Optional — enable Vietnamese AI summaries via [Google AI Studio](https://aistudio.google.com/):
```bash
npx wrangler secret put GEMINI_API_KEY
```

### 5. Deploy & Register Telegram Webhook
```bash
npm run deploy
```
Note your deployed Worker URL (e.g. `https://hcmus-tele-bot.<your-subdomain>.workers.dev`), then register the webhook with Telegram (replace `<BOT_TOKEN>`, `<WORKER_URL>`, and `<WEBHOOK_SECRET>`):
```bash
curl -X POST "https://api.telegram.org/bot<BOT_TOKEN>/setWebhook" \
  -H "Content-Type: application/json" \
  -d '{"url":"<WORKER_URL>/webhook","secret_token":"<WEBHOOK_SECRET>"}'
```

### 6. Lock the Bot to Your Telegram Account
1. Send `/id` to your bot in Telegram and copy your `User ID`.
2. Set `ALLOWED_USER_IDS` in `wrangler.jsonc` (under `vars`, comma-separated if multiple) or as a secret (`npx wrangler secret put ALLOWED_USER_IDS`), and redeploy with `npm run deploy`.
3. Send `/subscribe` and `/check` to seed existing posts silently and activate notifications.

---

## Adding Future Features

1. Create a folder under `src/commands/<feature>/index.ts` exporting a `CommandModule` (a `grammY` `Composer` + `commands` metadata).
2. Add your module to `COMMAND_MODULES` in `src/commands/index.ts`.
3. `/help` and bot routing pick it up automatically.

## Local Development & Tests

```bash
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npm test
npm run typecheck
```
