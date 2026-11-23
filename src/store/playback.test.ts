import assert from "node:assert/strict";
import test from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { openDb } from "../db.ts";
import { enqueue, markDone } from "./jobs.ts";
import type { Playback } from "./playback.ts";
import {
  CONTINUE_LIMIT,
  RESUME_MIN_SECONDS,
  RESUME_REWIND_SECONDS,
  WATCHED_RATIO,
  getPlayback,
  listContinueWatching,
  listPlayback,
  recordPlayback,
  resumePosition,
} from "./playback.ts";

const NOW = new Date("2026-11-23T00:00:00Z");

function freshDb(): DatabaseSync {
  return openDb(":memory:");
}

/** Insert a job; done with a file path by default, or pending when requested. */
function seedJob(db: DatabaseSync, videoId: string, status: "done" | "pending" = "done"): number {
  const { job } = enqueue(db, { videoId, url: "u", title: `Título ${videoId}`, channelTitle: "Canal X", source: "panel" }, NOW);
  if (status === "done") {
    markDone(db, job.id, `/p/${videoId}.mp4`, NOW);
  }
  return job.id;
}

test("exported thresholds match the plan", () => {
  assert.equal(RESUME_MIN_SECONDS, 10);
  assert.equal(RESUME_REWIND_SECONDS, 3);
  assert.equal(WATCHED_RATIO, 0.9);
  assert.equal(CONTINUE_LIMIT, 6);
});

test("recordPlayback stores position and duration without marking watched below the ratio", () => {
  const db = freshDb();
  const p = recordPlayback(db, 1, { position: 50, duration: 100 }, NOW);
  assert.equal(p.jobId, 1);
  assert.equal(p.position, 50);
  assert.equal(p.duration, 100);
  assert.equal(p.watched, false);
  assert.equal(p.updatedAt, NOW.toISOString());
  assert.deepEqual(getPlayback(db, 1), p);
});

test("recordPlayback marks watched at the ratio and keeps it sticky", () => {
  const db = freshDb();
  recordPlayback(db, 1, { position: 50, duration: 100 }, NOW);
  const later = new Date("2026-11-23T01:00:00Z");
  const watched = recordPlayback(db, 1, { position: 90, duration: 100 }, later);
  assert.equal(watched.watched, true);
  // Rewatching from the beginning keeps the video watched.
  const again = recordPlayback(db, 1, { position: 5, duration: 100 }, new Date("2026-11-23T02:00:00Z"));
  assert.equal(again.watched, true);
  assert.equal(again.position, 5);
});

test("ended marks watched even with a zero duration", () => {
  const db = freshDb();
  const p = recordPlayback(db, 1, { position: 0, duration: 0, ended: true }, NOW);
  assert.equal(p.watched, true);
});

test("a zero duration never marks watched on its own", () => {
  const db = freshDb();
  const p = recordPlayback(db, 1, { position: 0, duration: 0 }, NOW);
  assert.equal(p.watched, false);
});

test("recordPlayback clamps position to duration", () => {
  const db = freshDb();
  const p = recordPlayback(db, 1, { position: 150, duration: 100 }, NOW);
  assert.equal(p.position, 100);
  assert.equal(p.duration, 100);
});

test("recordPlayback throws RangeError for non-finite or negative values and stores nothing", () => {
  const db = freshDb();
  assert.throws(() => recordPlayback(db, 1, { position: NaN, duration: 100 }, NOW), RangeError);
  assert.throws(() => recordPlayback(db, 1, { position: -1, duration: 100 }, NOW), RangeError);
  assert.throws(() => recordPlayback(db, 1, { position: Infinity, duration: 100 }, NOW), RangeError);
  assert.throws(() => recordPlayback(db, 1, { position: 50, duration: NaN }, NOW), RangeError);
  assert.throws(() => recordPlayback(db, 1, { position: 50, duration: -1 }, NOW), RangeError);
  assert.equal(getPlayback(db, 1), null);
});

test("recordPlayback upserts the row and bumps updatedAt", () => {
  const db = freshDb();
  recordPlayback(db, 1, { position: 50, duration: 100 }, NOW);
  const later = new Date("2026-11-23T01:00:00Z");
  const p = recordPlayback(db, 1, { position: 70, duration: 100 }, later);
  assert.equal(p.position, 70);
  assert.equal(p.updatedAt, later.toISOString());
  const rows = db.prepare("SELECT COUNT(*) AS n FROM playback").get() as { n: number };
  assert.equal(rows.n, 1);
});

test("getPlayback returns null for unknown jobs", () => {
  const db = freshDb();
  assert.equal(getPlayback(db, 999), null);
});

test("listPlayback returns every row keyed by job id", () => {
  const db = freshDb();
  recordPlayback(db, 1, { position: 50, duration: 100 }, NOW);
  recordPlayback(db, 2, { position: 20, duration: 100 }, NOW);
  const map = listPlayback(db);
  assert.equal(map.size, 2);
  assert.equal(map.get(1)?.position, 50);
  assert.equal(map.get(2)?.position, 20);
  assert.equal(listPlayback(freshDb()).size, 0);
});

test("resumePosition rewinds a few seconds, or answers 0", () => {
  const p = (position: number, watched = false): Playback => ({
    jobId: 1,
    position,
    duration: 100,
    watched,
    updatedAt: NOW.toISOString(),
  });
  assert.equal(resumePosition(null), 0);
  assert.equal(resumePosition(p(8)), 0);
  assert.equal(resumePosition(p(10)), 0);
  assert.equal(resumePosition(p(60)), 57);
  assert.equal(resumePosition(p(60, true)), 0);
});

test("rewatching a watched video keeps it watched and out of continue watching", () => {
  const db = freshDb();
  const id = seedJob(db, "v1");
  recordPlayback(db, id, { position: 95, duration: 100 }, NOW);
  recordPlayback(db, id, { position: 60, duration: 100 }, new Date("2026-11-23T01:00:00Z"));
  assert.equal(getPlayback(db, id)?.watched, true);
  assert.deepEqual(listContinueWatching(db), []);
});

test("listContinueWatching returns done, unwatched, resumed jobs newest first", () => {
  const db = freshDb();
  const a = seedJob(db, "v1");
  const b = seedJob(db, "v2");
  const c = seedJob(db, "v3");
  recordPlayback(db, a, { position: 60, duration: 100 }, new Date("2026-11-23T01:00:00Z"));
  recordPlayback(db, b, { position: 120, duration: 200 }, new Date("2026-11-23T02:00:00Z"));
  recordPlayback(db, c, { position: 30, duration: 100 }, new Date("2026-11-23T03:00:00Z"));
  const items = listContinueWatching(db);
  assert.deepEqual(items.map((i) => i.jobId), [c, b, a]);
  const top = items[0]!;
  assert.equal(top.title, "Título v3");
  assert.equal(top.channelTitle, "Canal X");
  assert.equal(top.videoId, "v3");
  assert.equal(top.filePath, "/p/v3.mp4");
  assert.equal(top.position, 30);
  assert.equal(top.duration, 100);
  assert.equal(top.watched, false);
  assert.equal(top.updatedAt, new Date("2026-11-23T03:00:00Z").toISOString());
});

test("listContinueWatching excludes watched rows, early positions and non-done jobs", () => {
  const db = freshDb();
  recordPlayback(db, seedJob(db, "v1"), { position: 95, duration: 100 }, NOW); // watched via ratio
  recordPlayback(db, seedJob(db, "v2"), { position: 8, duration: 100 }, NOW); // position <= 10
  recordPlayback(db, seedJob(db, "v3", "pending"), { position: 60, duration: 100 }, NOW); // job not done
  recordPlayback(db, seedJob(db, "v4"), { position: 0, duration: 0, ended: true }, NOW); // watched via ended
  recordPlayback(db, seedJob(db, "v5"), { position: 10, duration: 100 }, NOW); // exactly the threshold
  const keep = seedJob(db, "v6");
  recordPlayback(db, keep, { position: 60, duration: 100 }, NOW);
  const items = listContinueWatching(db);
  assert.deepEqual(items.map((i) => i.jobId), [keep]);
});

test("listContinueWatching respects the limit and defaults to CONTINUE_LIMIT", () => {
  const db = freshDb();
  const ids: number[] = [];
  for (const videoId of ["v1", "v2", "v3"]) {
    ids.push(seedJob(db, videoId));
  }
  recordPlayback(db, ids[0]!, { position: 60, duration: 100 }, new Date("2026-11-23T01:00:00Z"));
  recordPlayback(db, ids[1]!, { position: 60, duration: 100 }, new Date("2026-11-23T02:00:00Z"));
  recordPlayback(db, ids[2]!, { position: 60, duration: 100 }, new Date("2026-11-23T03:00:00Z"));
  assert.deepEqual(listContinueWatching(db, 2).map((i) => i.videoId), ["v3", "v2"]);
  assert.deepEqual(listContinueWatching(db).map((i) => i.videoId), ["v3", "v2", "v1"]);
});

test("listContinueWatching returns an empty list with no rows", () => {
  assert.deepEqual(listContinueWatching(freshDb()), []);
});
