import { DatabaseSync } from "node:sqlite";

/** Open a SQLite database and make sure the schema exists (idempotent). */
export function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  openDbSchema(db);
  return db;
}

/** Create every table and index if missing; safe to call multiple times. */
export function openDbSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS channels (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      url TEXT NOT NULL,
      thumbnail_url TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      last_error TEXT,
      last_polled_at TEXT,
      added_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS videos (
      id TEXT PRIMARY KEY,
      channel_id TEXT NOT NULL,
      title TEXT NOT NULL,
      published_at TEXT NOT NULL,
      thumbnail_url TEXT,
      is_short INTEGER NOT NULL DEFAULT 0,
      first_seen_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS snapshots (
      video_id TEXT NOT NULL,
      views INTEGER NOT NULL,
      taken_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_snapshots_video_taken ON snapshots(video_id, taken_at);

    CREATE TABLE IF NOT EXISTS jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      video_id TEXT NOT NULL UNIQUE,
      url TEXT NOT NULL,
      title TEXT,
      channel_title TEXT,
      source TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      progress REAL NOT NULL DEFAULT 0,
      error TEXT,
      file_path TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS saved (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id INTEGER NOT NULL UNIQUE,
      video_id TEXT NOT NULL,
      original_path TEXT NOT NULL,
      comment TEXT NOT NULL DEFAULT '',
      saved_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS saved_tags (
      saved_id INTEGER NOT NULL,
      tag TEXT NOT NULL,
      PRIMARY KEY (saved_id, tag)
    );

    CREATE TABLE IF NOT EXISTS video_tags (
      video_id TEXT NOT NULL,
      tag TEXT NOT NULL,
      PRIMARY KEY (video_id, tag)
    );

    CREATE TABLE IF NOT EXISTS video_tags_checked (
      video_id TEXT PRIMARY KEY,
      checked_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS video_details (
      video_id TEXT PRIMARY KEY,
      description TEXT,
      chapters_json TEXT NOT NULL,
      fetched_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS topics (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      query TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL,
      origin TEXT NOT NULL,
      seeded_at TEXT,
      last_searched_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_topics_status_created ON topics(status, created_at);

    CREATE TABLE IF NOT EXISTS suggestions (
      video_id TEXT PRIMARY KEY,
      topic_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      channel_id TEXT,
      channel_title TEXT,
      duration REAL,
      view_count INTEGER,
      rank INTEGER NOT NULL,
      found_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'new',
      published_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_suggestions_topic ON suggestions(topic_id, found_at DESC, rank ASC);

    CREATE TABLE IF NOT EXISTS playback (
      job_id INTEGER PRIMARY KEY,
      position REAL NOT NULL,
      duration REAL NOT NULL,
      watched INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );
  `);

  // Databases created before suggestion dates have no published_at column.
  const suggestionColumns = db.prepare("PRAGMA table_info(suggestions)").all() as { name: string }[];
  if (!suggestionColumns.some((c) => c.name === "published_at")) {
    db.exec("ALTER TABLE suggestions ADD COLUMN published_at TEXT");
  }
}
