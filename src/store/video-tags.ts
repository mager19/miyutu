import type { DatabaseSync } from "node:sqlite";

/** Canonical tag/channel/query normalization: trim, lowercase, collapse inner whitespace. */
export function normalizeTag(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Replace a video's tags with the normalized, deduplicated, non-empty ones; marks it checked. */
export function setVideoTags(db: DatabaseSync, videoId: string, tags: string[], now: Date): void {
  const cleaned = [...new Set(tags.map(normalizeTag).filter((t) => t.length > 0))];
  db.prepare("DELETE FROM video_tags WHERE video_id = ?").run(videoId);
  const insert = db.prepare("INSERT OR IGNORE INTO video_tags(video_id, tag) VALUES (?, ?)");
  for (const tag of cleaned) {
    insert.run(videoId, tag);
  }
  db.prepare(
    `INSERT INTO video_tags_checked(video_id, checked_at) VALUES (?, ?)
     ON CONFLICT(video_id) DO UPDATE SET checked_at = excluded.checked_at`,
  ).run(videoId, now.toISOString());
}

/** The video's stored tags, sorted. */
export function getVideoTags(db: DatabaseSync, videoId: string): string[] {
  const rows = db.prepare("SELECT tag FROM video_tags WHERE video_id = ? ORDER BY tag").all(videoId) as {
    tag: string;
  }[];
  return rows.map((r) => r.tag);
}

/** Done jobs whose tags were never fetched, ordered by job id. */
export function listVideosMissingTags(db: DatabaseSync): { videoId: string; url: string }[] {
  const rows = db
    .prepare(
      `SELECT j.video_id AS videoId, j.url AS url
       FROM jobs j
       LEFT JOIN video_tags_checked c ON c.video_id = j.video_id
       WHERE j.status = 'done' AND c.video_id IS NULL
       ORDER BY j.id ASC`,
    )
    .all() as { videoId: string; url: string }[];
  return rows;
}
