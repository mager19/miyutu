import type { DatabaseSync } from "node:sqlite";

export type SavedRow = {
  id: number;
  jobId: number;
  videoId: string;
  title: string | null;
  channelTitle: string | null;
  filePath: string | null;
  originalPath: string;
  comment: string;
  tags: string[];
  savedAt: string;
  updatedAt: string;
};

export type NewSaved = {
  jobId: number;
  videoId: string;
  originalPath: string;
  comment: string;
  tags: string[];
};

type SavedBaseRow = {
  id: number;
  job_id: number;
  video_id: string;
  title: string | null;
  channel_title: string | null;
  file_path: string | null;
  original_path: string;
  comment: string;
  saved_at: string;
  updated_at: string;
};

/** Trim, collapse inner whitespace to one space, lowercase, drop empties and de-duplicate. */
export function normalizeTags(raw: string[]): string[] {
  const out: string[] = [];
  for (const tag of raw) {
    const norm = tag.trim().replace(/\s+/g, " ").toLowerCase();
    if (norm !== "" && !out.includes(norm)) {
      out.push(norm);
    }
  }
  return out;
}

const COLUMNS = `
  s.id, s.job_id, s.video_id, j.title, j.channel_title, j.file_path,
  s.original_path, s.comment, s.saved_at, s.updated_at
`;

function tagsFor(db: DatabaseSync, savedIds: number[]): Map<number, string[]> {
  const map = new Map<number, string[]>();
  for (const id of savedIds) {
    map.set(id, []);
  }
  const stmt = db.prepare("SELECT saved_id, tag FROM saved_tags WHERE saved_id = ? ORDER BY tag");
  for (const id of savedIds) {
    const rows = stmt.all(id) as { saved_id: number; tag: string }[];
    map.set(id, rows.map((r) => r.tag));
  }
  return map;
}

function toSaved(row: SavedBaseRow, tags: string[]): SavedRow {
  return {
    id: Number(row.id),
    jobId: Number(row.job_id),
    videoId: row.video_id,
    title: row.title,
    channelTitle: row.channel_title,
    filePath: row.file_path,
    originalPath: row.original_path,
    comment: row.comment,
    tags,
    savedAt: row.saved_at,
    updatedAt: row.updated_at,
  };
}

function runInTransaction(db: DatabaseSync, fn: () => void): void {
  db.exec("BEGIN");
  try {
    fn();
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

function getSavedRow(db: DatabaseSync, where: string, param: number): SavedBaseRow | undefined {
  return db
    .prepare(`SELECT ${COLUMNS} FROM saved s LEFT JOIN jobs j ON j.id = s.job_id WHERE ${where}`)
    .get(param) as SavedBaseRow | undefined;
}

export function insertSaved(db: DatabaseSync, s: NewSaved, now: Date): SavedRow {
  const ts = now.toISOString();
  const tags = normalizeTags(s.tags);
  let id: number;
  runInTransaction(db, () => {
    const result = db
      .prepare(
        `INSERT INTO saved(job_id, video_id, original_path, comment, saved_at, updated_at)
         VALUES (?,?,?,?,?,?)`,
      )
      .run(s.jobId, s.videoId, s.originalPath, s.comment, ts, ts);
    id = Number(result.lastInsertRowid);
    const insertTag = db.prepare("INSERT INTO saved_tags(saved_id, tag) VALUES (?,?)");
    for (const tag of tags) {
      insertTag.run(id, tag);
    }
  });
  const row = getSavedRow(db, "s.id = ?", id!);
  return toSaved(row as SavedBaseRow, tagsFor(db, [id!]).get(id!) ?? []);
}

export function getSaved(db: DatabaseSync, id: number): SavedRow | null {
  const row = getSavedRow(db, "s.id = ?", id);
  if (row === undefined) {
    return null;
  }
  return toSaved(row, tagsFor(db, [row.id]).get(row.id) ?? []);
}

export function getSavedByJobId(db: DatabaseSync, jobId: number): SavedRow | null {
  const row = getSavedRow(db, "s.job_id = ?", jobId);
  if (row === undefined) {
    return null;
  }
  return toSaved(row, tagsFor(db, [row.id]).get(row.id) ?? []);
}

/** All saved rows, newest first, optionally filtered by tag (normalized) and a case-insensitive substring of title or comment. */
export function listSaved(db: DatabaseSync, f: { tag?: string; q?: string } = {}): SavedRow[] {
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  if (f.tag !== undefined) {
    const [tag] = normalizeTags([f.tag]);
    if (tag === undefined) {
      return [];
    }
    clauses.push("EXISTS (SELECT 1 FROM saved_tags st WHERE st.saved_id = s.id AND st.tag = ?)");
    params.push(tag);
  }
  if (f.q !== undefined && f.q !== "") {
    const needle = f.q.toLowerCase();
    clauses.push("(INSTR(LOWER(COALESCE(j.title, '')), ?) > 0 OR INSTR(LOWER(s.comment), ?) > 0)");
    params.push(needle, needle);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = db
    .prepare(`SELECT ${COLUMNS} FROM saved s LEFT JOIN jobs j ON j.id = s.job_id ${where} ORDER BY s.saved_at DESC, s.id DESC`)
    .all(...params) as SavedBaseRow[];
  const tags = tagsFor(db, rows.map((r) => r.id));
  return rows.map((r) => toSaved(r, tags.get(r.id) ?? []));
}

/** Apply a partial update and return the fresh row, or null for unknown ids. */
export function updateSaved(db: DatabaseSync, id: number, patch: { tags?: string[]; comment?: string }, now: Date): SavedRow | null {
  const existing = db.prepare("SELECT id FROM saved WHERE id = ?").get(id);
  if (existing === undefined) {
    return null;
  }
  const ts = now.toISOString();
  runInTransaction(db, () => {
    if (patch.comment !== undefined) {
      db.prepare("UPDATE saved SET comment = ? WHERE id = ?").run(patch.comment, id);
    }
    if (patch.tags !== undefined) {
      db.prepare("DELETE FROM saved_tags WHERE saved_id = ?").run(id);
      const insertTag = db.prepare("INSERT INTO saved_tags(saved_id, tag) VALUES (?,?)");
      for (const tag of normalizeTags(patch.tags)) {
        insertTag.run(id, tag);
      }
    }
    db.prepare("UPDATE saved SET updated_at = ? WHERE id = ?").run(ts, id);
  });
  return getSaved(db, id);
}

/** Delete the saved row and its tags. */
export function deleteSaved(db: DatabaseSync, id: number): void {
  runInTransaction(db, () => {
    db.prepare("DELETE FROM saved_tags WHERE saved_id = ?").run(id);
    db.prepare("DELETE FROM saved WHERE id = ?").run(id);
  });
}

/** Every distinct tag, sorted ascending. */
export function listTags(db: DatabaseSync): string[] {
  const rows = db.prepare("SELECT DISTINCT tag FROM saved_tags ORDER BY tag ASC").all() as { tag: string }[];
  return rows.map((r) => r.tag);
}
