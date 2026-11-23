import type { DatabaseSync } from "node:sqlite";

export type Channel = {
  id: string;
  title: string;
  url: string;
  thumbnailUrl: string | null;
  active: boolean;
  lastError: string | null;
  lastPolledAt: string | null;
};

export type NewChannel = {
  id: string;
  title: string;
  url: string;
  thumbnailUrl: string | null;
};

type ChannelRow = {
  id: string;
  title: string;
  url: string;
  thumbnail_url: string | null;
  active: number;
  last_error: string | null;
  last_polled_at: string | null;
};

function toChannel(row: ChannelRow): Channel {
  return {
    id: row.id,
    title: row.title,
    url: row.url,
    thumbnailUrl: row.thumbnail_url,
    active: row.active !== 0,
    lastError: row.last_error,
    lastPolledAt: row.last_polled_at,
  };
}

function getChannelRow(db: DatabaseSync, id: string): ChannelRow | undefined {
  return db.prepare("SELECT id, title, url, thumbnail_url, active, last_error, last_polled_at FROM channels WHERE id = ?").get(id) as
    | ChannelRow
    | undefined;
}

/** Add a channel, or return the existing one unchanged when the id is already tracked. */
export function addChannel(db: DatabaseSync, c: NewChannel, now: Date): { channel: Channel; created: boolean } {
  const existing = getChannelRow(db, c.id);
  if (existing) {
    return { channel: toChannel(existing), created: false };
  }
  db.prepare(
    "INSERT INTO channels(id, title, url, thumbnail_url, active, last_error, last_polled_at, added_at) VALUES (?,?,?,?,'1',NULL,NULL,?)",
  ).run(c.id, c.title, c.url, c.thumbnailUrl, now.toISOString());
  return { channel: toChannel(getChannelRow(db, c.id) as ChannelRow), created: true };
}

/** All channels sorted by title, case-insensitive. */
export function listChannels(db: DatabaseSync): Channel[] {
  const rows = db
    .prepare("SELECT id, title, url, thumbnail_url, active, last_error, last_polled_at FROM channels ORDER BY title COLLATE NOCASE")
    .all() as ChannelRow[];
  return rows.map(toChannel);
}

/** Pause (false) or resume (true) a channel. */
export function setChannelActive(db: DatabaseSync, id: string, active: boolean): void {
  db.prepare("UPDATE channels SET active = ? WHERE id = ?").run(active ? 1 : 0, id);
}

/** Record the outcome of a poll: the timestamp always, and the error (or its absence). */
export function markPolled(db: DatabaseSync, id: string, error: string | null, now: Date): void {
  db.prepare("UPDATE channels SET last_error = ?, last_polled_at = ? WHERE id = ?").run(error, now.toISOString(), id);
}

/** Delete a channel together with its videos and snapshots; jobs are kept. */
export function removeChannel(db: DatabaseSync, id: string): void {
  db.prepare("DELETE FROM snapshots WHERE video_id IN (SELECT id FROM videos WHERE channel_id = ?)").run(id);
  db.prepare("DELETE FROM videos WHERE channel_id = ?").run(id);
  db.prepare("DELETE FROM channels WHERE id = ?").run(id);
}
