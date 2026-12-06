import {
  ALL_CATEGORIES,
  type ArticleRow,
  type CategoryStateRow,
  type NewsCategory,
  type RawCrawledArticle,
  type SubscriberRow,
} from "../types";

interface RawCategoryStateRow {
  category: NewsCategory;
  seeded: number;
  last_checked_at: string | null;
  last_error: string | null;
}

interface RawSubscriberRow {
  chat_id: string;
  user_id: string;
  categories: string;
  active: number;
  created_at: string;
  updated_at: string;
}

function toCategoryState(row: RawCategoryStateRow): CategoryStateRow {
  return {
    category: row.category,
    seeded: row.seeded === 1,
    last_checked_at: row.last_checked_at,
    last_error: row.last_error,
  };
}

function parseCategories(rawJson: string): NewsCategory[] {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) return [];
    const allowed = new Set<string>(ALL_CATEGORIES);
    return parsed.filter((c): c is NewsCategory => typeof c === "string" && allowed.has(c));
  } catch {
    return [];
  }
}

function toSubscriber(row: RawSubscriberRow): SubscriberRow {
  return {
    chat_id: row.chat_id,
    user_id: row.user_id,
    categories: parseCategories(row.categories),
    active: row.active === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function getCategoryState(
  db: D1Database,
  category: NewsCategory,
): Promise<CategoryStateRow> {
  const row = await db
    .prepare(
      "SELECT category, seeded, last_checked_at, last_error FROM category_state WHERE category = ?",
    )
    .bind(category)
    .first<RawCategoryStateRow>();

  if (!row) {
    return {
      category,
      seeded: false,
      last_checked_at: null,
      last_error: null,
    };
  }
  return toCategoryState(row);
}

export async function getAllCategoryStates(
  db: D1Database,
): Promise<CategoryStateRow[]> {
  const result = await db
    .prepare(
      "SELECT category, seeded, last_checked_at, last_error FROM category_state",
    )
    .all<RawCategoryStateRow>();

  return (result.results ?? []).map(toCategoryState);
}

export async function saveCrawlSuccess(
  db: D1Database,
  category: NewsCategory,
  itemsNewestFirst: RawCrawledArticle[],
  wasSeeded: boolean,
  checkedAt: string,
): Promise<number> {
  const chronological = [...itemsNewestFirst].reverse();
  const notifiedFlag = wasSeeded ? 0 : 1;

  const statements: D1PreparedStatement[] = chronological.map((item) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO articles
          (category, normalized_url, url, title, raw_content, summary, notified, created_at)
         VALUES (?, ?, ?, ?, ?, '', ?, ?)`,
      )
      .bind(
        category,
        item.normalizedUrl,
        item.url,
        item.title,
        wasSeeded ? item.rawContent : "",
        notifiedFlag,
        checkedAt,
      ),
  );

  statements.push(
    db
      .prepare(
        `INSERT INTO category_state (category, seeded, last_checked_at, last_error)
         VALUES (?, 1, ?, NULL)
         ON CONFLICT(category) DO UPDATE SET
           seeded = 1,
           last_checked_at = excluded.last_checked_at,
           last_error = NULL`,
      )
      .bind(category, checkedAt),
  );

  const results = await db.batch(statements);
  let inserted = 0;
  for (let i = 0; i < chronological.length; i++) {
    inserted += results[i]?.meta?.changes ?? 0;
  }
  return inserted;
}

export async function saveCrawlFailure(
  db: D1Database,
  category: NewsCategory,
  errorMsg: string,
  checkedAt: string,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO category_state (category, seeded, last_checked_at, last_error)
       VALUES (?, 0, ?, ?)
       ON CONFLICT(category) DO UPDATE SET
         last_checked_at = excluded.last_checked_at,
         last_error = excluded.last_error`,
    )
    .bind(category, checkedAt, errorMsg)
    .run();
}

export async function getUnnotifiedArticles(
  db: D1Database,
  limit: number,
): Promise<ArticleRow[]> {
  const result = await db
    .prepare(
      `SELECT id, category, normalized_url, url, title, raw_content, summary, notified, created_at
       FROM articles
       WHERE notified = 0
       ORDER BY id ASC
       LIMIT ?`,
    )
    .bind(limit)
    .all<ArticleRow>();

  return result.results ?? [];
}

export async function updateArticleSummary(
  db: D1Database,
  id: number,
  summary: string,
): Promise<void> {
  await db
    .prepare("UPDATE articles SET summary = ? WHERE id = ?")
    .bind(summary, id)
    .run();
}

export async function markArticleNotified(
  db: D1Database,
  id: number,
): Promise<void> {
  await db
    .prepare("UPDATE articles SET notified = 1 WHERE id = ?")
    .bind(id)
    .run();
}

export async function getLatestArticles(
  db: D1Database,
  category: NewsCategory,
  limit: number,
): Promise<ArticleRow[]> {
  const result = await db
    .prepare(
      `SELECT id, category, normalized_url, url, title, raw_content, summary, notified, created_at
       FROM articles
       WHERE category = ?
       ORDER BY id DESC
       LIMIT ?`,
    )
    .bind(category, limit)
    .all<ArticleRow>();

  return result.results ?? [];
}

export async function getSubscriber(
  db: D1Database,
  chatId: string,
): Promise<SubscriberRow | null> {
  const row = await db
    .prepare(
      "SELECT chat_id, user_id, categories, active, created_at, updated_at FROM subscribers WHERE chat_id = ?",
    )
    .bind(chatId)
    .first<RawSubscriberRow>();

  return row ? toSubscriber(row) : null;
}

export async function upsertSubscriber(
  db: D1Database,
  chatId: string,
  userId: string,
  categories: NewsCategory[],
  active: boolean,
  now: string = new Date().toISOString(),
): Promise<SubscriberRow> {
  const serialized = JSON.stringify(categories);
  const activeInt = active ? 1 : 0;

  await db
    .prepare(
      `INSERT INTO subscribers (chat_id, user_id, categories, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(chat_id) DO UPDATE SET
         user_id = excluded.user_id,
         categories = excluded.categories,
         active = excluded.active,
         updated_at = excluded.updated_at`,
    )
    .bind(chatId, userId, serialized, activeInt, now, now)
    .run();

  const row = await getSubscriber(db, chatId);
  if (!row) {
    throw new Error(`Failed to reload subscriber ${chatId}`);
  }
  return row;
}

export async function setSubscriberActive(
  db: D1Database,
  chatId: string,
  active: boolean,
  now: string = new Date().toISOString(),
): Promise<void> {
  await db
    .prepare("UPDATE subscribers SET active = ?, updated_at = ? WHERE chat_id = ?")
    .bind(active ? 1 : 0, now, chatId)
    .run();
}

export async function getActiveSubscribers(
  db: D1Database,
): Promise<SubscriberRow[]> {
  const result = await db
    .prepare(
      "SELECT chat_id, user_id, categories, active, created_at, updated_at FROM subscribers WHERE active = 1",
    )
    .all<RawSubscriberRow>();

  return (result.results ?? []).map(toSubscriber);
}
