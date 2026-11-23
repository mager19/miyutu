import type { DatabaseSync } from "node:sqlite";
import type { FeedEntry } from "../youtube/feed.ts";
import type { JobStatus } from "./jobs.ts";

export type VideoRow = {
  id: string;
  channelId: string;
  channelTitle: string | null;
  title: string;
  publishedAt: string;
  thumbnailUrl: string | null;
  isShort: boolean;
  views: number;
  jobStatus: JobStatus | null;
};

export type RecentVideosFilter = {
  channelId?: string;
  sinceDays: number;
  includeShorts: boolean;
};

type VideoDbRow = {
  id: string;
  channel_id: string;
  title: string;
  published_at: string;
  thumbnail_url: string | null;
  is_short: number;
  channel_title: string | null;
  views: number;
  job_status: string | null;
};

function toVideoRow(row: VideoDbRow): VideoRow {
  return {
    id: row.id,
    channelId: row.channel_id,
    channelTitle: row.channel_title,
    title: row.title,
    publishedAt: row.published_at,
    thumbnailUrl: row.thumbnail_url,
    isShort: row.is_short !== 0,
    views: Number(row.views),
    jobStatus: (row.job_status as JobStatus | null) ?? null,
  };
}

/**
 * Store a feed entry: insert the video if new (updating the title when it changed)
 * and always append a views snapshot.
 */
export function upsertFeedEntry(db: DatabaseSync, e: FeedEntry, now: Date): void {
  const ts = now.toISOString();
  const existing = db.prepare("SELECT title FROM videos WHERE id = ?").get(e.videoId) as { title: string } | undefined;
  if (existing === undefined) {
    db.prepare(
      "INSERT INTO videos(id, channel_id, title, published_at, thumbnail_url, is_short, first_seen_at) VALUES (?,?,?,?,?,?,?)",
    ).run(e.videoId, e.channelId, e.title, e.publishedAt, e.thumbnailUrl, e.isShort ? 1 : 0, ts);
  } else if (existing.title !== e.title) {
    db.prepare("UPDATE videos SET title = ? WHERE id = ?").run(e.title, e.videoId);
  }
  db.prepare("INSERT INTO snapshots(video_id, views, taken_at) VALUES (?,?,?)").run(e.videoId, e.views, ts);
}

/**
 * Recent videos with the latest snapshot views and the associated job status
 * (left join), newest first.
 */
export function listRecentVideos(db: DatabaseSync, f: RecentVideosFilter, now: Date): VideoRow[] {
  const conditions: string[] = [];
  const params: string[] = [];
  if (f.channelId !== undefined) {
    conditions.push("v.channel_id = ?");
    params.push(f.channelId);
  }
  const cutoff = new Date(now.getTime() - f.sinceDays * 86_400_000).toISOString();
  conditions.push("v.published_at >= ?");
  params.push(cutoff);
  if (!f.includeShorts) {
    conditions.push("v.is_short = 0");
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const sql = `
    SELECT v.id, v.channel_id, v.title, v.published_at, v.thumbnail_url, v.is_short,
           c.title AS channel_title,
           COALESCE((SELECT s.views FROM snapshots s WHERE s.video_id = v.id
                     ORDER BY s.taken_at DESC, s.rowid DESC LIMIT 1), 0) AS views,
           j.status AS job_status
    FROM videos v
    LEFT JOIN channels c ON c.id = v.channel_id
    LEFT JOIN jobs j ON j.video_id = v.id
    ${where}
    ORDER BY v.published_at DESC, v.id DESC`;
  const rows = db.prepare(sql).all(...params) as VideoDbRow[];
  return rows.map(toVideoRow);
}
