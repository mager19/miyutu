import type { DatabaseSync } from "node:sqlite";
import type { Chapter, VideoDetails } from "../download/ytdlp.ts";

/** Store the normalized details for a video, replacing any previous row. */
export function setVideoDetails(db: DatabaseSync, videoId: string, details: VideoDetails, now: Date): void {
  db.prepare(
    `INSERT INTO video_details(video_id, description, chapters_json, fetched_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(video_id) DO UPDATE SET
       description = excluded.description,
       chapters_json = excluded.chapters_json,
       fetched_at = excluded.fetched_at`,
  ).run(videoId, details.description, JSON.stringify(details.chapters), now.toISOString());
}

/** The video's stored details, or null when it has none yet. Corrupt JSON counts as no chapters. */
export function getVideoDetails(db: DatabaseSync, videoId: string): VideoDetails | null {
  const row = db
    .prepare("SELECT description, chapters_json FROM video_details WHERE video_id = ?")
    .get(videoId) as { description: string | null; chapters_json: string } | undefined;
  if (!row) return null;
  return { description: row.description, chapters: parseStoredChapters(row.chapters_json) };
}

function isChapter(value: unknown): value is Chapter {
  if (typeof value !== "object" || value === null) return false;
  const r = value as { start?: unknown; end?: unknown; title?: unknown };
  return (
    typeof r.start === "number" &&
    Number.isFinite(r.start) &&
    (r.end === null || (typeof r.end === "number" && Number.isFinite(r.end))) &&
    typeof r.title === "string"
  );
}

function parseStoredChapters(json: string): Chapter[] {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.filter(isChapter) : [];
  } catch {
    return [];
  }
}

/** Done jobs whose details were never fetched, ordered by job id. */
export function listVideosMissingDetails(db: DatabaseSync): { videoId: string; url: string }[] {
  const rows = db
    .prepare(
      `SELECT j.video_id AS videoId, j.url AS url
       FROM jobs j
       LEFT JOIN video_details d ON d.video_id = j.video_id
       WHERE j.status = 'done' AND d.video_id IS NULL
       ORDER BY j.id ASC`,
    )
    .all() as { videoId: string; url: string }[];
  return rows;
}
