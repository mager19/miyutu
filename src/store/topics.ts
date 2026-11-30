import type { DatabaseSync } from "node:sqlite";
import { normalizeTag } from "./video-tags.ts";

export const PROPOSAL_LIMIT = 10;
export const MIN_TAG_VIDEOS = 2;
export const MIN_TAG_LENGTH = 3;
export const SAVED_TAG_BONUS = 2;
export const DAILY_MS = 24 * 60 * 60 * 1000;
export const MAX_QUERY_LENGTH = 100;
/** Query of the internal topic that holds the owner's YouTube home feed ("Para ti"). */
export const FEED_QUERY = ":ytrec";
/** How often the home feed is fetched again. */
export const FEED_REFRESH_MS = 6 * 60 * 60 * 1000;

export type TopicStatus = "proposed" | "active" | "dismissed";
export type TopicOrigin = "auto" | "manual" | "feed";

export type Topic = {
  id: number;
  query: string;
  status: TopicStatus;
  origin: TopicOrigin;
  seededAt: string | null;
  lastSearchedAt: string | null;
  lastError: string | null;
  createdAt: string;
};

export class TopicExistsError extends Error {
  constructor(query: string) {
    super(`topic already exists: ${query}`);
    this.name = "TopicExistsError";
  }
}

type TopicRow = {
  id: number;
  query: string;
  status: string;
  origin: string;
  seeded_at: string | null;
  last_searched_at: string | null;
  last_error: string | null;
  created_at: string;
};

function toTopic(row: TopicRow): Topic {
  return {
    id: Number(row.id),
    query: row.query,
    status: row.status as TopicStatus,
    origin: row.origin as TopicOrigin,
    seededAt: row.seeded_at,
    lastSearchedAt: row.last_searched_at,
    lastError: row.last_error,
    createdAt: row.created_at,
  };
}

function getTopicRow(db: DatabaseSync, id: number): TopicRow | undefined {
  return db
    .prepare("SELECT id, query, status, origin, seeded_at, last_searched_at, last_error, created_at FROM topics WHERE id = ?")
    .get(id) as TopicRow | undefined;
}

function validateQuery(query: string): void {
  if (query.length === 0 || query.length > MAX_QUERY_LENGTH) {
    throw new RangeError(`query must be between 1 and ${MAX_QUERY_LENGTH} characters`);
  }
  if (query === FEED_QUERY) {
    throw new RangeError("query is reserved");
  }
}

/** All topics: active first, then proposed, then dismissed; within each status by creation time. */
export function listTopics(db: DatabaseSync): Topic[] {
  const rows = db
    .prepare(
      `SELECT id, query, status, origin, seeded_at, last_searched_at, last_error, created_at
       FROM topics
       ORDER BY CASE status
         WHEN 'active' THEN 0
         WHEN 'proposed' THEN 1
         ELSE 2
       END ASC, created_at ASC`,
    )
    .all() as TopicRow[];
  return rows.map(toTopic);
}

/** Fetch a single topic by id, or null when unknown. */
export function getTopic(db: DatabaseSync, id: number): Topic | null {
  const row = getTopicRow(db, id);
  return row === undefined ? null : toTopic(row);
}

/** Activate a query, inserting it as manual when missing or reactivating an existing one. */
export function activateQuery(
  db: DatabaseSync,
  rawQuery: string,
  now: Date,
): { topic: Topic; created: boolean } {
  const query = normalizeTag(rawQuery);
  validateQuery(query);

  const existing = db.prepare("SELECT id FROM topics WHERE query = ?").get(query) as { id: number } | undefined;
  if (existing) {
    db.prepare("UPDATE topics SET status = 'active' WHERE id = ?").run(existing.id);
    return { topic: toTopic(getTopicRow(db, Number(existing.id)) as TopicRow), created: false };
  }

  const ts = now.toISOString();
  const result = db
    .prepare(
      "INSERT INTO topics(query, status, origin, seeded_at, last_searched_at, last_error, created_at) VALUES (?,?,?,?,?,?,?)",
    )
    .run(query, "active", "manual", null, null, null, ts);
  return { topic: toTopic(getTopicRow(db, Number(result.lastInsertRowid)) as TopicRow), created: true };
}

/** Update a topic's status or query, returning the fresh row, or null when unknown. */
export function updateTopic(
  db: DatabaseSync,
  id: number,
  patch: { status?: TopicStatus; query?: string },
  now: Date,
): Topic | null {
  const existing = getTopicRow(db, id);
  // The feed topic is managed by the scheduler, never renamed or switched off.
  if (existing === undefined || existing.origin === "feed") {
    return null;
  }

  const updates: string[] = [];
  const params: (string | number | null)[] = [];

  if (patch.status !== undefined) {
    updates.push("status = ?");
    params.push(patch.status);
  }

  if (patch.query !== undefined) {
    const query = normalizeTag(patch.query);
    validateQuery(query);

    const collision = db.prepare("SELECT id FROM topics WHERE query = ? AND id != ?").get(query, id) as
      | { id: number }
      | undefined;
    if (collision) {
      throw new TopicExistsError(query);
    }

    updates.push("query = ?");
    updates.push("seeded_at = NULL");
    params.push(query);
  }

  if (updates.length === 0) {
    return toTopic(existing);
  }

  const sql = `UPDATE topics SET ${updates.join(", ")} WHERE id = ?`;
  params.push(id);
  db.prepare(sql).run(...params);
  return toTopic(getTopicRow(db, id) as TopicRow);
}

/** The active feed topic, created on first use. */
export function ensureFeedTopic(db: DatabaseSync, now: Date): Topic {
  db.prepare(
    `INSERT INTO topics(query, status, origin, seeded_at, last_searched_at, last_error, created_at)
     VALUES (?, 'active', 'feed', NULL, NULL, NULL, ?)
     ON CONFLICT(query) DO NOTHING`,
  ).run(FEED_QUERY, now.toISOString());
  const row = db.prepare("SELECT id FROM topics WHERE query = ?").get(FEED_QUERY) as { id: number };
  return toTopic(getTopicRow(db, Number(row.id)) as TopicRow);
}

/** Whether the feed topic has never been fetched or its last fetch is older than FEED_REFRESH_MS. */
export function isFeedDue(topic: Topic, now: Date): boolean {
  if (topic.lastSearchedAt === null) return true;
  return now.getTime() - new Date(topic.lastSearchedAt).getTime() >= FEED_REFRESH_MS;
}

/** Record that a topic was searched and whether the seed search succeeded. */
export function markTopicSearched(
  db: DatabaseSync,
  id: number,
  r: { seeded: boolean; error: string | null },
  now: Date,
): void {
  const ts = now.toISOString();
  const seededAt = r.seeded && r.error === null ? ts : null;
  db.prepare("UPDATE topics SET last_searched_at = ?, last_error = ?, seeded_at = COALESCE(?, seeded_at) WHERE id = ?").run(
    ts,
    r.error,
    seededAt,
    id,
  );
}

/** Active topics that need a search: unseeded ones first, then those due for a daily pass. */
export function listDueTopics(db: DatabaseSync, now: Date): { topic: Topic; mode: "relevance" | "date" }[] {
  const cutoff = new Date(now.getTime() - DAILY_MS).toISOString();
  const rows = db
    .prepare(
      `SELECT id, query, status, origin, seeded_at, last_searched_at, last_error, created_at
       FROM topics
       WHERE status = 'active'
         AND origin != 'feed'
         AND (seeded_at IS NULL OR last_searched_at IS NULL OR last_searched_at < ?)
       ORDER BY (seeded_at IS NULL) DESC, created_at ASC`,
    )
    .all(cutoff) as TopicRow[];
  return rows.map((row) => ({
    topic: toTopic(row),
    mode: row.seeded_at === null ? "relevance" : "date",
  }));
}

/** Propose new topics from tags. Returns how many were inserted. */
export function proposeTopics(db: DatabaseSync, now: Date): number {
  const proposedCount = db.prepare("SELECT COUNT(*) AS n FROM topics WHERE status = 'proposed'").get() as { n: number };
  const slots = PROPOSAL_LIMIT - Number(proposedCount.n);
  if (slots <= 0) {
    return 0;
  }

  const existingTopics = db.prepare("SELECT query FROM topics").all() as { query: string }[];
  const existingQueries = new Set(existingTopics.map((t) => t.query));

  const channelTitles = new Set<string>();
  const jobTitles = db
    .prepare("SELECT DISTINCT channel_title FROM jobs WHERE channel_title IS NOT NULL")
    .all() as { channel_title: string }[];
  for (const row of jobTitles) {
    channelTitles.add(normalizeTag(row.channel_title));
  }
  const channelRows = db.prepare("SELECT DISTINCT title FROM channels").all() as { title: string }[];
  for (const row of channelRows) {
    channelTitles.add(normalizeTag(row.title));
  }

  const videoScores = new Map<string, number>();
  const videoRows = db
    .prepare(
      `SELECT vt.tag, COUNT(DISTINCT vt.video_id) AS n
       FROM video_tags vt
       JOIN jobs j ON j.video_id = vt.video_id
       WHERE j.status = 'done'
       GROUP BY vt.tag`,
    )
    .all() as { tag: string; n: number }[];
  for (const row of videoRows) {
    videoScores.set(row.tag, Number(row.n));
  }

  const savedScores = new Map<string, number>();
  const savedRows = db
    .prepare("SELECT tag, COUNT(DISTINCT saved_id) AS n FROM saved_tags GROUP BY tag")
    .all() as { tag: string; n: number }[];
  for (const row of savedRows) {
    savedScores.set(row.tag, Number(row.n));
  }

  const allTags = new Set([...videoScores.keys(), ...savedScores.keys()]);
  const candidates: { tag: string; score: number }[] = [];

  for (const tag of allTags) {
    if (tag.length < MIN_TAG_LENGTH) {
      continue;
    }
    if (existingQueries.has(tag)) {
      continue;
    }
    let excluded = false;
    for (const title of channelTitles) {
      if (title.length > 0 && tag.includes(title)) {
        excluded = true;
        break;
      }
    }
    if (excluded) {
      continue;
    }

    const videoCount = videoScores.get(tag) ?? 0;
    const savedCount = savedScores.get(tag) ?? 0;
    if (videoCount < MIN_TAG_VIDEOS && savedCount === 0) {
      continue;
    }

    candidates.push({ tag, score: videoCount + savedCount * SAVED_TAG_BONUS });
  }

  candidates.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    return a.tag.localeCompare(b.tag);
  });

  const chosen = candidates.slice(0, slots);
  const ts = now.toISOString();
  const insert = db.prepare(
    "INSERT INTO topics(query, status, origin, seeded_at, last_searched_at, last_error, created_at) VALUES (?,?,?,?,?,?,?)",
  );

  for (const c of chosen) {
    insert.run(c.tag, "proposed", "auto", null, null, null, ts);
  }

  return chosen.length;
}
