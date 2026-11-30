import assert from "node:assert/strict";
import test from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { openDb } from "../db.ts";
import { enqueue, markDone } from "./jobs.ts";
import { getVideoDetails, listVideosMissingDetails, setVideoDetails } from "./video-details.ts";

const NOW = new Date("2026-11-23T00:00:00Z");

function freshDb(): DatabaseSync {
  return openDb(":memory:");
}

test("setVideoDetails and getVideoDetails round trip the description and chapters", () => {
  const db = freshDb();
  const details = {
    description: "Línea 1\n\"quote\" 🎬",
    chapters: [
      { start: 0, end: 95, title: "Intro" },
      { start: 95, end: null, title: "Parte 2" },
    ],
  };
  setVideoDetails(db, "v1", details, NOW);
  assert.deepEqual(getVideoDetails(db, "v1"), details);
});

test("getVideoDetails returns null when the video has no row", () => {
  const db = freshDb();
  assert.equal(getVideoDetails(db, "v1"), null);
});

test("setVideoDetails overwrites the row on a second call", () => {
  const db = freshDb();
  setVideoDetails(db, "v1", { description: "first", chapters: [{ start: 0, end: null, title: "a" }] }, NOW);
  const later = new Date("2026-11-24T00:00:00Z");
  setVideoDetails(db, "v1", { description: null, chapters: [] }, later);
  assert.deepEqual(getVideoDetails(db, "v1"), { description: null, chapters: [] });
});

test("a null description and [] chapters are stored and count as checked", () => {
  const db = freshDb();
  const { job } = enqueue(db, { videoId: "v1", url: "https://youtu.be/v1", source: "panel" }, NOW);
  markDone(db, job.id, "/Lib/v1.mp4", NOW);
  setVideoDetails(db, "v1", { description: null, chapters: [] }, NOW);
  assert.deepEqual(getVideoDetails(db, "v1"), { description: null, chapters: [] });
  assert.deepEqual(listVideosMissingDetails(db), []);
});

test("getVideoDetails survives corrupt chapters_json", () => {
  const db = freshDb();
  setVideoDetails(db, "v1", { description: "d", chapters: [] }, NOW);
  db.prepare("UPDATE video_details SET chapters_json = 'not json' WHERE video_id = 'v1'").run();
  assert.deepEqual(getVideoDetails(db, "v1"), { description: "d", chapters: [] });
});

test("listVideosMissingDetails returns only done jobs with no details row, by job id", () => {
  const db = freshDb();
  enqueue(db, { videoId: "v1", url: "https://youtu.be/v1", source: "panel" }, NOW); // stays pending
  const { job: j2 } = enqueue(db, { videoId: "v2", url: "https://youtu.be/v2", source: "panel" }, NOW);
  const { job: j3 } = enqueue(db, { videoId: "v3", url: "https://youtu.be/v3", source: "panel" }, NOW);
  markDone(db, j2.id, "/Lib/v2.mp4", NOW);
  markDone(db, j3.id, "/Lib/v3.mp4", NOW);
  setVideoDetails(db, "v2", { description: "d2", chapters: [] }, NOW);

  assert.deepEqual(
    listVideosMissingDetails(db).map((v) => ({ videoId: v.videoId, url: v.url })),
    [{ videoId: "v3", url: "https://youtu.be/v3" }],
  );

  setVideoDetails(db, "v3", { description: null, chapters: [] }, NOW);
  assert.deepEqual(listVideosMissingDetails(db), []);
});
