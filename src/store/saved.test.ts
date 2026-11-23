import assert from "node:assert/strict";
import test from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { openDb } from "../db.ts";
import { enqueue, getJob, markDone } from "./jobs.ts";
import {
  deleteSaved,
  getSaved,
  getSavedByJobId,
  insertSaved,
  listSaved,
  listTags,
  normalizeTags,
  updateSaved,
} from "./saved.ts";

const NOW = new Date("2026-11-23T00:00:00Z");

function freshDb(): DatabaseSync {
  return openDb(":memory:");
}

/** Insert a done job with a file, returning its id. */
function seedJob(db: DatabaseSync, videoId: string, title: string, channelTitle: string, filePath: string): number {
  const { job } = enqueue(db, { videoId, url: "u", title, channelTitle, source: "panel" }, NOW);
  markDone(db, job.id, filePath, NOW);
  return job.id;
}

test("normalizeTags trims, collapses whitespace, lowercases, drops empties and dedupes", () => {
  assert.deepEqual(normalizeTags(["  Recetas ", "recetas", "", "Cocina  Fácil"]), ["recetas", "cocina fácil"]);
});

test("normalizeTags returns an empty list for only-empty input", () => {
  assert.deepEqual(normalizeTags(["", "   ", "\t\n"]), []);
});

test("insertSaved then getSaved returns normalized tags and job fields", () => {
  const db = freshDb();
  const jobId = seedJob(db, "v1", "Entré a un patio de subastas", "Canal X", "/Lib/Canal X/Season 2026/v.mp4");
  const saved = insertSaved(
    db,
    { jobId, videoId: "v1", originalPath: "/Lib/Canal X/Season 2026/v.mp4", comment: "hola", tags: ["  Recetas ", "cocina"] },
    NOW,
  );
  assert.equal(saved.id, 1);
  assert.equal(saved.jobId, jobId);
  assert.equal(saved.videoId, "v1");
  assert.equal(saved.title, "Entré a un patio de subastas");
  assert.equal(saved.channelTitle, "Canal X");
  assert.equal(saved.filePath, "/Lib/Canal X/Season 2026/v.mp4");
  assert.equal(saved.originalPath, "/Lib/Canal X/Season 2026/v.mp4");
  assert.equal(saved.comment, "hola");
  assert.deepEqual(saved.tags, ["cocina", "recetas"]);
  assert.equal(saved.savedAt, NOW.toISOString());
  assert.equal(saved.updatedAt, NOW.toISOString());

  const loaded = getSaved(db, saved.id);
  assert.deepEqual(loaded, saved);
});

test("getSaved returns null for unknown ids", () => {
  const db = freshDb();
  assert.equal(getSaved(db, 999), null);
});

test("getSavedByJobId finds the row by job, or null", () => {
  const db = freshDb();
  const jobId = seedJob(db, "v1", "T", "C", "/p/v.mp4");
  assert.equal(getSavedByJobId(db, jobId), null);
  const saved = insertSaved(db, { jobId, videoId: "v1", originalPath: "/p/v.mp4", comment: "", tags: [] }, NOW);
  assert.equal(getSavedByJobId(db, jobId)?.id, saved.id);
  assert.equal(getSavedByJobId(db, 999), null);
});

test("a second insertSaved with the same jobId throws", () => {
  const db = freshDb();
  const jobId = seedJob(db, "v1", "T", "C", "/p/v.mp4");
  insertSaved(db, { jobId, videoId: "v1", originalPath: "/p/v.mp4", comment: "", tags: [] }, NOW);
  assert.throws(() => insertSaved(db, { jobId, videoId: "v1", originalPath: "/p/v.mp4", comment: "", tags: [] }, NOW));
  // The failed insert must not have left partial tag rows behind.
  assert.deepEqual(listTags(db), []);
});

test("listSaved returns newest savedAt first", () => {
  const db = freshDb();
  const a = seedJob(db, "v1", "A", "C", "/p/a.mp4");
  const b = seedJob(db, "v2", "B", "C", "/p/b.mp4");
  const first = insertSaved(db, { jobId: a, videoId: "v1", originalPath: "/p/a.mp4", comment: "", tags: [] }, new Date("2026-11-23T01:00:00Z"));
  const second = insertSaved(db, { jobId: b, videoId: "v2", originalPath: "/p/b.mp4", comment: "", tags: [] }, new Date("2026-11-23T02:00:00Z"));
  assert.deepEqual(
    listSaved(db).map((s) => s.id),
    [second.id, first.id],
  );
});

test("listSaved filters by tag after normalization", () => {
  const db = freshDb();
  const a = seedJob(db, "v1", "A", "C", "/p/a.mp4");
  const b = seedJob(db, "v2", "B", "C", "/p/b.mp4");
  insertSaved(db, { jobId: a, videoId: "v1", originalPath: "/p/a.mp4", comment: "", tags: ["recetas"] }, NOW);
  insertSaved(db, { jobId: b, videoId: "v2", originalPath: "/p/b.mp4", comment: "", tags: ["cocina"] }, NOW);
  const rows = listSaved(db, { tag: "Recetas" });
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0]!.tags, ["recetas"]);
});

test("listSaved matches q case-insensitively on title or comment", () => {
  const db = freshDb();
  const a = seedJob(db, "v1", "Entré a un patio de subastas", "C", "/p/a.mp4");
  const b = seedJob(db, "v2", "Otro video", "C", "/p/b.mp4");
  const c = seedJob(db, "v3", "Tercero", "C", "/p/c.mp4");
  insertSaved(db, { jobId: a, videoId: "v1", originalPath: "/p/a.mp4", comment: "", tags: [] }, NOW);
  insertSaved(db, { jobId: b, videoId: "v2", originalPath: "/p/b.mp4", comment: "grabado en el PATIO", tags: [] }, NOW);
  insertSaved(db, { jobId: c, videoId: "v3", originalPath: "/p/c.mp4", comment: "nada que ver", tags: [] }, NOW);

  const ids = listSaved(db, { q: "PATIO" }).map((s) => s.videoId).sort();
  assert.deepEqual(ids, ["v1", "v2"]);
});

test("listSaved combines tag and q filters", () => {
  const db = freshDb();
  const a = seedJob(db, "v1", "patio video", "C", "/p/a.mp4");
  const b = seedJob(db, "v2", "patio video", "C", "/p/b.mp4");
  insertSaved(db, { jobId: a, videoId: "v1", originalPath: "/p/a.mp4", comment: "", tags: ["recetas"] }, NOW);
  insertSaved(db, { jobId: b, videoId: "v2", originalPath: "/p/b.mp4", comment: "", tags: ["cocina"] }, NOW);
  const rows = listSaved(db, { tag: "recetas", q: "patio" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.videoId, "v1");
});

test("updateSaved replaces tags, keeps the comment and bumps updatedAt", () => {
  const db = freshDb();
  const jobId = seedJob(db, "v1", "T", "C", "/p/v.mp4");
  const saved = insertSaved(
    db,
    { jobId, videoId: "v1", originalPath: "/p/v.mp4", comment: "comentario", tags: ["a", "b"] },
    new Date("2026-11-23T01:00:00Z"),
  );
  const later = new Date("2026-11-23T02:00:00Z");
  const updated = updateSaved(db, saved.id, { tags: [" Solo  Una "] }, later);
  assert.equal(updated?.comment, "comentario");
  assert.deepEqual(updated?.tags, ["solo una"]);
  assert.equal(updated?.savedAt, saved.savedAt);
  assert.equal(updated?.updatedAt, later.toISOString());
});

test("updateSaved can change only the comment", () => {
  const db = freshDb();
  const jobId = seedJob(db, "v1", "T", "C", "/p/v.mp4");
  const saved = insertSaved(db, { jobId, videoId: "v1", originalPath: "/p/v.mp4", comment: "antes", tags: ["x"] }, NOW);
  const later = new Date("2026-11-23T03:00:00Z");
  const updated = updateSaved(db, saved.id, { comment: "después" }, later);
  assert.equal(updated?.comment, "después");
  assert.deepEqual(updated?.tags, ["x"]);
  assert.equal(updated?.updatedAt, later.toISOString());
});

test("updateSaved with an empty patch still bumps updatedAt", () => {
  const db = freshDb();
  const jobId = seedJob(db, "v1", "T", "C", "/p/v.mp4");
  const saved = insertSaved(db, { jobId, videoId: "v1", originalPath: "/p/v.mp4", comment: "", tags: [] }, NOW);
  const later = new Date("2026-11-23T04:00:00Z");
  const updated = updateSaved(db, saved.id, {}, later);
  assert.deepEqual(updated, { ...saved, updatedAt: later.toISOString() });
});

test("updateSaved returns null for unknown ids", () => {
  const db = freshDb();
  assert.equal(updateSaved(db, 999, { comment: "x" }, NOW), null);
});

test("deleteSaved removes the row and its tags", () => {
  const db = freshDb();
  const jobId = seedJob(db, "v1", "T", "C", "/p/v.mp4");
  const saved = insertSaved(db, { jobId, videoId: "v1", originalPath: "/p/v.mp4", comment: "", tags: ["recetas", "cocina"] }, NOW);
  deleteSaved(db, saved.id);
  assert.equal(getSaved(db, saved.id), null);
  assert.deepEqual(listTags(db), []);
  const tagRows = db.prepare("SELECT COUNT(*) AS n FROM saved_tags").get() as { n: number };
  assert.equal(tagRows.n, 0);
});

test("listTags returns distinct sorted tags across rows", () => {
  const db = freshDb();
  const a = seedJob(db, "v1", "A", "C", "/p/a.mp4");
  const b = seedJob(db, "v2", "B", "C", "/p/b.mp4");
  insertSaved(db, { jobId: a, videoId: "v1", originalPath: "/p/a.mp4", comment: "", tags: ["cocina", "recetas"] }, NOW);
  insertSaved(db, { jobId: b, videoId: "v2", originalPath: "/p/b.mp4", comment: "", tags: ["recetas", "abc"] }, NOW);
  assert.deepEqual(listTags(db), ["abc", "cocina", "recetas"]);
});

test("deleting a job row leaves the saved record joinable via LEFT JOIN (title becomes null)", () => {
  const db = freshDb();
  const jobId = seedJob(db, "v1", "T", "C", "/p/v.mp4");
  const saved = insertSaved(db, { jobId, videoId: "v1", originalPath: "/p/v.mp4", comment: "", tags: [] }, NOW);
  db.exec("DELETE FROM jobs");
  const loaded = getSaved(db, saved.id);
  assert.equal(loaded?.title, null);
  assert.equal(loaded?.channelTitle, null);
  assert.equal(loaded?.filePath, null);
  // getJob of a deleted job stays null; the saved row is unaffected.
  assert.equal(getJob(db, jobId), null);
});
