import type { DatabaseSync } from "node:sqlite";

/** Minimum watched seconds before a video offers to resume. */
export const RESUME_MIN_SECONDS = 10;
/** Seconds rewound when resuming, so the viewer gets some context back. */
export const RESUME_REWIND_SECONDS = 3;
/** Position/duration ratio at or above which a video counts as watched. */
export const WATCHED_RATIO = 0.9;
/** Default row cap for the "Continuar viendo" list. */
export const CONTINUE_LIMIT = 6;

export type Playback = {
  jobId: number;
  position: number;
  duration: number;
  watched: boolean;
  updatedAt: string;
};

type PlaybackRow = {
  job_id: number;
  position: number;
  duration: number;
  watched: number;
  updated_at: string;
};

type ContinueWatchingRow = PlaybackRow & {
  video_id: string;
  title: string | null;
  channel_title: string | null;
  file_path: string;
};

const COLUMNS = "job_id, position, duration, watched, updated_at";

function toPlayback(row: PlaybackRow): Playback {
  return {
    jobId: Number(row.job_id),
    position: Number(row.position),
    duration: Number(row.duration),
    watched: Number(row.watched) === 1,
    updatedAt: row.updated_at,
  };
}

function getPlaybackRow(db: DatabaseSync, jobId: number): PlaybackRow | undefined {
  return db.prepare(`SELECT ${COLUMNS} FROM playback WHERE job_id = ?`).get(jobId) as PlaybackRow | undefined;
}

/** The playback row for one job, or null. */
export function getPlayback(db: DatabaseSync, jobId: number): Playback | null {
  const row = getPlaybackRow(db, jobId);
  return row === undefined ? null : toPlayback(row);
}

/** Every playback row, keyed by job id. */
export function listPlayback(db: DatabaseSync): Map<number, Playback> {
  const rows = db.prepare(`SELECT ${COLUMNS} FROM playback ORDER BY job_id`).all() as PlaybackRow[];
  const map = new Map<number, Playback>();
  for (const row of rows) {
    map.set(Number(row.job_id), toPlayback(row));
  }
  return map;
}

/**
 * Store a progress report for a job and return the fresh row.
 * Throws RangeError for non-finite or negative values, clamps position to duration
 * and keeps `watched` sticky once set.
 */
export function recordPlayback(
  db: DatabaseSync,
  jobId: number,
  p: { position: number; duration: number; ended?: boolean },
  now: Date,
): Playback {
  if (!Number.isFinite(p.position) || p.position < 0) {
    throw new RangeError(`invalid position: ${p.position}`);
  }
  if (!Number.isFinite(p.duration) || p.duration < 0) {
    throw new RangeError(`invalid duration: ${p.duration}`);
  }
  const position = p.duration > 0 ? Math.min(p.duration, p.position) : p.position;
  const watched = p.ended === true || (p.duration > 0 && position >= WATCHED_RATIO * p.duration);
  db.prepare(
    `INSERT INTO playback(job_id, position, duration, watched, updated_at)
     VALUES (?,?,?,?,?)
     ON CONFLICT(job_id) DO UPDATE SET
       position = excluded.position,
       duration = excluded.duration,
       watched = MAX(playback.watched, excluded.watched),
       updated_at = excluded.updated_at`,
  ).run(jobId, position, p.duration, watched ? 1 : 0, now.toISOString());
  return toPlayback(getPlaybackRow(db, jobId) as PlaybackRow);
}

/** Where the viewer should resume: 0 for null, watched videos or positions too early to bother. */
export function resumePosition(p: Playback | null): number {
  if (p === null || p.watched || p.position <= RESUME_MIN_SECONDS) {
    return 0;
  }
  return Math.max(0, p.position - RESUME_REWIND_SECONDS);
}

/**
 * Done, unwatched jobs with enough progress to resume, newest first.
 * Rows with a null file path are dropped so `filePath` is always usable;
 * whether the file still exists on disk is filtered by the route.
 */
export function listContinueWatching(
  db: DatabaseSync,
  limit = CONTINUE_LIMIT,
): (Playback & { title: string | null; channelTitle: string | null; videoId: string; filePath: string })[] {
  const rows = db
    .prepare(
      `SELECT p.job_id, p.position, p.duration, p.watched, p.updated_at,
              j.video_id, j.title, j.channel_title, j.file_path
       FROM playback p JOIN jobs j ON j.id = p.job_id
       WHERE j.status = 'done' AND p.watched = 0 AND p.position > ? AND j.file_path IS NOT NULL
       ORDER BY p.updated_at DESC, p.job_id DESC
       LIMIT ?`,
    )
    .all(RESUME_MIN_SECONDS, limit) as ContinueWatchingRow[];
  return rows.map((row) => ({
    ...toPlayback(row),
    title: row.title,
    channelTitle: row.channel_title,
    videoId: row.video_id,
    filePath: row.file_path,
  }));
}
