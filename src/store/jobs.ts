import type { DatabaseSync } from "node:sqlite";

export type JobStatus = "pending" | "downloading" | "done" | "failed";
export type JobSource = "panel" | "url" | "inbox" | "extension" | "suggestion";

export type Job = {
  id: number;
  videoId: string;
  url: string;
  title: string | null;
  channelTitle: string | null;
  source: JobSource;
  status: JobStatus;
  progress: number;
  error: string | null;
  filePath: string | null;
  /** When the video was published: the upload date in the file name, else the feed's date. */
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type NewJob = {
  videoId: string;
  url: string;
  title?: string | null;
  channelTitle?: string | null;
  source: JobSource;
};

type JobRow = {
  id: number;
  video_id: string;
  url: string;
  title: string | null;
  channel_title: string | null;
  source: string;
  status: string;
  progress: number;
  error: string | null;
  file_path: string | null;
  feed_published_at: string | null;
  created_at: string;
  updated_at: string;
};

/** The yt-dlp output template names files `<channel> - YYYY-MM-DD - <title> [<id>].<ext>`. */
function uploadDateFromPath(filePath: string | null): string | null {
  if (filePath === null) return null;
  const match = / - (\d{4}-\d{2}-\d{2}) - [^/]*$/.exec(filePath);
  return match ? match[1] : null;
}

function toJob(row: JobRow): Job {
  return {
    id: Number(row.id),
    videoId: row.video_id,
    url: row.url,
    title: row.title,
    channelTitle: row.channel_title,
    source: row.source as JobSource,
    status: row.status as JobStatus,
    progress: Number(row.progress),
    error: row.error,
    filePath: row.file_path,
    publishedAt: uploadDateFromPath(row.file_path) ?? row.feed_published_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const COLUMNS = `id, video_id, url, title, channel_title, source, status, progress, error, file_path,
  (SELECT published_at FROM videos WHERE videos.id = jobs.video_id) AS feed_published_at,
  created_at, updated_at`;

function getJobRow(db: DatabaseSync, id: number): JobRow | undefined {
  return db.prepare(`SELECT ${COLUMNS} FROM jobs WHERE id = ?`).get(id) as JobRow | undefined;
}

/** Queue a download for a video id; a second enqueue for the same video returns the existing job. */
export function enqueue(db: DatabaseSync, j: NewJob, now: Date): { job: Job; created: boolean } {
  const existing = db.prepare(`SELECT ${COLUMNS} FROM jobs WHERE video_id = ?`).get(j.videoId) as JobRow | undefined;
  if (existing) {
    return { job: toJob(existing), created: false };
  }
  const ts = now.toISOString();
  const result = db
    .prepare(
      `INSERT INTO jobs(video_id, url, title, channel_title, source, status, progress, error, file_path, created_at, updated_at)
       VALUES (?,?,?,?,?,'pending',0,NULL,NULL,?,?)`,
    )
    .run(j.videoId, j.url, j.title ?? null, j.channelTitle ?? null, j.source, ts, ts);
  return { job: toJob(getJobRow(db, Number(result.lastInsertRowid)) as JobRow), created: true };
}

/** All jobs: pending and downloading first, then the rest by most recent update. */
export function listJobs(db: DatabaseSync): Job[] {
  const rows = db
    .prepare(`SELECT ${COLUMNS} FROM jobs ORDER BY (status IN ('pending','downloading')) DESC, updated_at DESC, id DESC`)
    .all() as JobRow[];
  return rows.map(toJob);
}

export function getJob(db: DatabaseSync, id: number): Job | null {
  const row = getJobRow(db, id);
  return row === undefined ? null : toJob(row);
}

/** The oldest pending job, or null. */
export function nextPending(db: DatabaseSync): Job | null {
  const row = db
    .prepare(`SELECT ${COLUMNS} FROM jobs WHERE status = 'pending' ORDER BY created_at ASC, id ASC LIMIT 1`)
    .get() as JobRow | undefined;
  return row === undefined ? null : toJob(row);
}

export function markDownloading(db: DatabaseSync, id: number, now: Date): void {
  db.prepare("UPDATE jobs SET status = 'downloading', updated_at = ? WHERE id = ?").run(now.toISOString(), id);
}

/** Set the download progress percentage, clamped to 0..100. */
export function setProgress(db: DatabaseSync, id: number, pct: number): void {
  const clamped = Math.min(100, Math.max(0, pct));
  db.prepare("UPDATE jobs SET progress = ? WHERE id = ?").run(clamped, id);
}

export function markDone(db: DatabaseSync, id: number, filePath: string, now: Date): void {
  db.prepare("UPDATE jobs SET status = 'done', file_path = ?, progress = 100, updated_at = ? WHERE id = ?").run(
    filePath,
    now.toISOString(),
    id,
  );
}

export function markFailed(db: DatabaseSync, id: number, error: string, now: Date): void {
  db.prepare("UPDATE jobs SET status = 'failed', error = ?, updated_at = ? WHERE id = ?").run(error, now.toISOString(), id);
}

/** Move a failed job back to pending; throws for unknown ids or other statuses. */
export function retryJob(db: DatabaseSync, id: number, now: Date): Job {
  const row = getJobRow(db, id);
  if (row === undefined) {
    throw new Error(`job not found: ${id}`);
  }
  if (row.status !== "failed") {
    throw new Error(`only failed jobs can be retried (job ${id} is ${row.status})`);
  }
  db.prepare("UPDATE jobs SET status = 'pending', error = NULL, progress = 0, updated_at = ? WHERE id = ?").run(
    now.toISOString(),
    id,
  );
  return toJob(getJobRow(db, id) as JobRow);
}

/** Store the (possibly moved) file path of a job, e.g. after saving it into Guardados. */
export function setJobFilePath(db: DatabaseSync, jobId: number, filePath: string, now: Date): void {
  db.prepare("UPDATE jobs SET file_path = ?, updated_at = ? WHERE id = ?").run(filePath, now.toISOString(), jobId);
}

/** Return jobs left in `downloading` by an interrupted run to `pending`; returns how many. */
export function resetInterrupted(db: DatabaseSync, now: Date): number {
  const result = db.prepare("UPDATE jobs SET status = 'pending', updated_at = ? WHERE status = 'downloading'").run(
    now.toISOString(),
  );
  return Number(result.changes);
}
