import assert from "node:assert/strict";
import test from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { openDb } from "../db.ts";
import {
  enqueue,
  getJob,
  listJobs,
  markDone,
  markDownloading,
  markFailed,
  nextPending,
  resetInterrupted,
  retryJob,
  setJobFilePath,
  setProgress,
} from "./jobs.ts";

const NOW = new Date("2026-11-23T00:00:00Z");

function freshDb(): DatabaseSync {
  return openDb(":memory:");
}

test("enqueue is idempotent per video id", () => {
  const db = freshDb();
  const a = enqueue(db, { videoId: "v1", url: "u", source: "panel" }, NOW);
  const b = enqueue(db, { videoId: "v1", url: "other", source: "inbox" }, NOW);
  assert.equal(a.created, true);
  assert.equal(b.created, false);
  assert.equal(b.job.id, a.job.id);
  assert.equal(b.job.source, "panel");
  assert.equal(b.job.url, "u");
});

test("enqueue stores title, channel title and pending status", () => {
  const db = freshDb();
  const { job } = enqueue(
    db,
    { videoId: "v1", url: "u", title: "T", channelTitle: "C", source: "extension" },
    NOW,
  );
  assert.equal(job.title, "T");
  assert.equal(job.channelTitle, "C");
  assert.equal(job.status, "pending");
  assert.equal(job.progress, 0);
  assert.equal(job.error, null);
  assert.equal(job.filePath, null);
  assert.equal(job.createdAt, NOW.toISOString());
  assert.equal(job.updatedAt, NOW.toISOString());
});

test("getJob returns null for unknown ids", () => {
  const db = freshDb();
  assert.equal(getJob(db, 123), null);
});

test("nextPending returns the oldest pending job, then null", () => {
  const db = freshDb();
  enqueue(db, { videoId: "v1", url: "u", source: "panel" }, new Date("2026-11-23T01:00:00Z"));
  enqueue(db, { videoId: "v2", url: "u", source: "panel" }, new Date("2026-11-23T00:00:00Z"));
  const first = nextPending(db);
  assert.equal(first?.videoId, "v2");
  markDownloading(db, first!.id, NOW);
  assert.equal(nextPending(db)?.videoId, "v1");
  markDownloading(db, nextPending(db)!.id, NOW);
  assert.equal(nextPending(db), null);
});

test("markDownloading, setProgress and markDone track a job through its life", () => {
  const db = freshDb();
  const later = new Date("2026-11-23T01:00:00Z");
  const { job } = enqueue(db, { videoId: "v1", url: "u", source: "panel" }, NOW);
  markDownloading(db, job.id, later);
  assert.equal(getJob(db, job.id)?.status, "downloading");
  assert.equal(getJob(db, job.id)?.updatedAt, later.toISOString());
  setProgress(db, job.id, 42.5);
  assert.equal(getJob(db, job.id)?.progress, 42.5);
  setProgress(db, job.id, 150);
  assert.equal(getJob(db, job.id)?.progress, 100);
  const done = new Date("2026-11-23T02:00:00Z");
  markDone(db, job.id, "/Lib/Ch/video.mp4", done);
  const finished = getJob(db, job.id);
  assert.equal(finished?.status, "done");
  assert.equal(finished?.filePath, "/Lib/Ch/video.mp4");
  assert.equal(finished?.progress, 100);
  assert.equal(finished?.updatedAt, done.toISOString());
});

test("markFailed stores the error message", () => {
  const db = freshDb();
  const { job } = enqueue(db, { videoId: "v1", url: "u", source: "panel" }, NOW);
  markFailed(db, job.id, "yt-dlp exited with code 1", NOW);
  const failed = getJob(db, job.id);
  assert.equal(failed?.status, "failed");
  assert.equal(failed?.error, "yt-dlp exited with code 1");
});

test("retryJob only works from failed and resets state", () => {
  const db = freshDb();
  const { job } = enqueue(db, { videoId: "v1", url: "u", source: "panel" }, NOW);
  markDownloading(db, job.id, NOW);
  setProgress(db, job.id, 40);
  assert.throws(() => retryJob(db, job.id, NOW));
  markFailed(db, job.id, "boom", NOW);
  const retried = retryJob(db, job.id, NOW);
  assert.equal(retried.status, "pending");
  assert.equal(retried.error, null);
  assert.equal(retried.progress, 0);
  assert.equal(retried.updatedAt, NOW.toISOString());
});

test("retryJob throws for unknown jobs", () => {
  const db = freshDb();
  assert.throws(() => retryJob(db, 999, NOW));
});

test("resetInterrupted moves downloading jobs back to pending and returns the count", () => {
  const db = freshDb();
  const a = enqueue(db, { videoId: "v1", url: "u", source: "panel" }, NOW);
  const b = enqueue(db, { videoId: "v2", url: "u", source: "panel" }, NOW);
  const c = enqueue(db, { videoId: "v3", url: "u", source: "panel" }, NOW);
  markDownloading(db, a.job.id, NOW);
  markDownloading(db, b.job.id, NOW);
  markDone(db, c.job.id, "/p", NOW);

  assert.equal(resetInterrupted(db, NOW), 2);
  assert.equal(getJob(db, a.job.id)?.status, "pending");
  assert.equal(getJob(db, b.job.id)?.status, "pending");
  assert.equal(getJob(db, c.job.id)?.status, "done");
  assert.equal(resetInterrupted(db, NOW), 0);
});

test("setJobFilePath updates file_path and updated_at", () => {
  const db = freshDb();
  const { job } = enqueue(db, { videoId: "v1", url: "u", source: "panel" }, NOW);
  markDone(db, job.id, "/Lib/Ch/video.mp4", NOW);
  const later = new Date("2026-11-23T05:00:00Z");
  setJobFilePath(db, job.id, "/Lib/Guardados/Ch/video.mp4", later);
  const moved = getJob(db, job.id);
  assert.equal(moved?.filePath, "/Lib/Guardados/Ch/video.mp4");
  assert.equal(moved?.updatedAt, later.toISOString());
  assert.equal(moved?.status, "done");
});

test("listJobs puts pending and downloading first, then done and failed by most recent update", () => {
  const db = freshDb();
  const old = enqueue(db, { videoId: "v1", url: "u", source: "panel" }, new Date("2026-11-23T00:00:00Z"));
  const newer = enqueue(db, { videoId: "v2", url: "u", source: "panel" }, new Date("2026-11-23T01:00:00Z"));
  const pending = enqueue(db, { videoId: "v3", url: "u", source: "panel" }, new Date("2026-11-23T02:00:00Z"));
  markFailed(db, old.job.id, "boom", new Date("2026-11-23T03:00:00Z"));
  markDone(db, newer.job.id, "/p", new Date("2026-11-23T02:30:00Z"));

  const jobs = listJobs(db);
  assert.deepEqual(
    jobs.map((j) => [j.videoId, j.status]),
    [
      ["v3", "pending"],
      ["v1", "failed"],
      ["v2", "done"],
    ],
  );
});

test("publishedAt comes from the upload date in the downloaded file name", () => {
  const db = freshDb();
  const { job } = enqueue(db, { videoId: "v1", url: "u", source: "extension" }, NOW);
  assert.equal(getJob(db, job.id)?.publishedAt, null);
  markDone(db, job.id, "/lib/Chan/Season 2026/Chan - 2026-11-20 - Title [v1].mp4", NOW);
  assert.equal(getJob(db, job.id)?.publishedAt, "2026-11-20");
});

test("publishedAt falls back to the feed's published date while there is no file", () => {
  const db = freshDb();
  db.prepare(
    "INSERT INTO videos(id, channel_id, title, published_at, thumbnail_url, is_short, first_seen_at) VALUES (?,?,?,?,?,?,?)",
  ).run("v1", "c1", "T", "2026-11-19T10:00:00+00:00", null, 0, NOW.toISOString());
  const { job } = enqueue(db, { videoId: "v1", url: "u", source: "inbox" }, NOW);
  assert.equal(job.publishedAt, "2026-11-19T10:00:00+00:00");
  assert.equal(listJobs(db)[0].publishedAt, "2026-11-19T10:00:00+00:00");
});
