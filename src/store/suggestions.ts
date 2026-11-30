import type { DatabaseSync } from "node:sqlite";
import { listTopics } from "./topics.ts";
import type { Topic } from "./topics.ts";

export const SHORT_MAX_SECONDS = 60;
export const SUGGESTIONS_PER_TOPIC = 30;

export type SearchResult = {
  videoId: string;
  title: string;
  channelId: string | null;
  channelTitle: string | null;
  duration: number | null;
  viewCount: number | null;
  url: string;
  /** Approximate publish date as `YYYY-MM-DD`, or null when unknown. */
  publishedAt: string | null;
};

export type Suggestion = SearchResult & {
  topicId: number;
  rank: number;
  foundAt: string;
};

type SuggestionRow = {
  video_id: string;
  topic_id: number;
  title: string;
  channel_id: string | null;
  channel_title: string | null;
  duration: number | null;
  view_count: number | null;
  rank: number;
  found_at: string;
  published_at: string | null;
};

function toSuggestion(row: SuggestionRow): Suggestion {
  return {
    videoId: row.video_id,
    title: row.title,
    channelId: row.channel_id,
    channelTitle: row.channel_title,
    duration: row.duration,
    viewCount: row.view_count === null ? null : Number(row.view_count),
    url: `https://www.youtube.com/watch?v=${row.video_id}`,
    topicId: Number(row.topic_id),
    rank: Number(row.rank),
    foundAt: row.found_at,
    publishedAt: row.published_at,
  };
}

/** Whether a result looks like a YouTube Short. */
export function isShortResult(r: SearchResult): boolean {
  return (r.duration !== null && r.duration < SHORT_MAX_SECONDS) || r.url.includes("/shorts/");
}

/** Store search results for a topic, skipping exclusions, and return how many were inserted. */
export function insertSuggestions(db: DatabaseSync, topicId: number, results: SearchResult[], now: Date): number {
  const followedStmt = db.prepare("SELECT 1 FROM channels WHERE id = ?");
  const jobStmt = db.prepare("SELECT 1 FROM jobs WHERE video_id = ?");
  const existingStmt = db.prepare("SELECT 1 FROM suggestions WHERE video_id = ?");
  const backfillDate = db.prepare("UPDATE suggestions SET published_at = ? WHERE video_id = ? AND published_at IS NULL");
  const insert = db.prepare(
    `INSERT INTO suggestions(video_id, topic_id, title, channel_id, channel_title, duration, view_count, rank, found_at, status, published_at)
     VALUES (?,?,?,?,?,?,?,?,?,'new',?)`,
  );

  const ts = now.toISOString();
  let inserted = 0;

  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    if (isShortResult(r)) {
      continue;
    }
    if (r.channelId !== null && followedStmt.get(r.channelId) !== undefined) {
      continue;
    }
    if (jobStmt.get(r.videoId) !== undefined) {
      continue;
    }
    if (existingStmt.get(r.videoId) !== undefined) {
      // Rows stored before dates existed get one on the next sighting; nothing else changes.
      if (r.publishedAt != null) {
        backfillDate.run(r.publishedAt, r.videoId);
      }
      continue;
    }

    insert.run(
      r.videoId,
      topicId,
      r.title,
      r.channelId,
      r.channelTitle,
      r.duration,
      r.viewCount,
      i,
      ts,
      r.publishedAt ?? null,
    );
    inserted++;
  }

  return inserted;
}

/** New suggestions grouped by active topic, with read-time exclusions applied. */
export function listSuggestions(db: DatabaseSync): { topic: Topic; items: Suggestion[] }[] {
  const topics = listTopics(db).filter((t) => t.status === "active");
  const groups: { topic: Topic; items: Suggestion[] }[] = [];

  const rows = db
    .prepare(
      `SELECT s.*
       FROM suggestions s
       JOIN topics t ON t.id = s.topic_id
       WHERE t.status = 'active'
         AND s.status = 'new'
         AND NOT (s.duration IS NOT NULL AND s.duration < ?)
         AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.video_id = s.video_id)
         AND NOT EXISTS (SELECT 1 FROM channels c WHERE c.id = s.channel_id)
       ORDER BY t.id, s.published_at IS NULL, s.published_at DESC, s.found_at DESC, s.rank ASC`,
    )
    .all(SHORT_MAX_SECONDS) as SuggestionRow[];

  const byTopic = new Map<number, Suggestion[]>();
  for (const row of rows) {
    const arr = byTopic.get(row.topic_id) ?? [];
    if (arr.length < SUGGESTIONS_PER_TOPIC) {
      arr.push(toSuggestion(row));
      byTopic.set(row.topic_id, arr);
    }
  }

  // The home feed ("Para ti") is the default view, so it always comes first.
  topics.sort((a, b) => Number(b.origin === "feed") - Number(a.origin === "feed"));
  for (const topic of topics) {
    groups.push({ topic, items: byTopic.get(topic.id) ?? [] });
  }

  return groups;
}

/** Dismiss a suggestion. Returns true when a row was updated. */
export function dismissSuggestion(db: DatabaseSync, videoId: string): boolean {
  const result = db
    .prepare("UPDATE suggestions SET status = 'dismissed' WHERE video_id = ? AND status = 'new'")
    .run(videoId);
  return Number(result.changes) > 0;
}
