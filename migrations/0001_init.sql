CREATE TABLE IF NOT EXISTS subscribers (
  chat_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  categories TEXT NOT NULL,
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
