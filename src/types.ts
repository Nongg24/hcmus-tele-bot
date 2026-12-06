import type { BotConfig, Composer, Context } from "grammy";

export type NewsCategory =
  | "hcmus"
  | "tintuc"
  | "ctda"
  | "lichthi"
  | "thongbao"
  | "fit";

export const ALL_CATEGORIES: readonly NewsCategory[] = [
  "hcmus",
  "tintuc",
  "ctda",
  "lichthi",
  "thongbao",
  "fit",
];

export interface RawCrawledArticle {
  category: NewsCategory;
  url: string;
  normalizedUrl: string;
  title: string;
  rawContent: string;
}

export interface ArticleRow {
  id: number;
  category: NewsCategory;
  normalized_url: string;
  url: string;
  title: string;
  raw_content: string;
  summary: string;
  notified: number;
  created_at: string;
}

export interface SubscriberRow {
  chat_id: string;
  user_id: string;
  categories: NewsCategory[];
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface CategoryStateRow {
  category: NewsCategory;
  seeded: boolean;
  last_checked_at: string | null;
  last_error: string | null;
}

export interface BotDeps {
  fetchFn?: typeof fetch;
  botInfo?: BotConfig<Context>["botInfo"];
  waitUntil?: (promise: Promise<unknown>) => void;
}

export interface CommandMeta {
  command: string;
  description: string;
}

export interface CommandModule {
  name: string;
  commands: CommandMeta[];
  createComposer(env: Env, deps?: BotDeps): Composer<Context>;
}
