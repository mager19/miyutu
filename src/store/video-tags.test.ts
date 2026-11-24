import assert from "node:assert/strict";
import test from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { openDb } from "../db.ts";
import { enqueue, markDone } from "./jobs.ts";
import { getVideoTags, listVideosMissingTags, normalizeTag, setVideoTags } from "./video-tags.ts";

const NOW = new Date("2026-11-23T00:00:00Z");

function freshDb(): DatabaseSync {
  return openDb(":memory:");
}

test("normalizeTag trims, lowercases and collapses inner whitespace", () => {
  assert.equal(normalizeTag("  Viajes   BRASIL "), "viajes brasil");
});

test("setVideoTags normalizes, dedupes, drops empties, and a second call replaces", () => {
  const db = freshDb();
  setVideoTags(db, "v1", ["A", "a", " ", "Río"], NOW);
  assert.deepEqual(getVideoTags(db, "v1"), ["a", "río"]);

  setVideoTags(db, "v1", ["Brasil", "playa"], NOW);
  assert.deepEqual(getVideoTags(db, "v1"), ["brasil", "playa"]);
});

test("setVideoTags marks the video checked even with zero tags", () => {
  const db = freshDb();
  const { job } = enqueue(db, { videoId: "v1", url: "https://youtu.be/v1", source: "panel" }, NOW);
  markDone(db, job.id, "/Lib/v1.mp4", NOW);
  setVideoTags(db, "v1", [], NOW);
  assert.deepEqual(getVideoTags(db, "v1"), []);
  assert.deepEqual(listVideosMissingTags(db), []);
});

test("listVideosMissingTags returns only done jobs not yet checked, by job id", () => {
  const db = freshDb();
  enqueue(db, { videoId: "v1", url: "https://youtu.be/v1", source: "panel" }, NOW); // stays pending
  const { job: j2 } = enqueue(db, { videoId: "v2", url: "https://youtu.be/v2", source: "panel" }, NOW);
  const { job: j3 } = enqueue(db, { videoId: "v3", url: "https://youtu.be/v3", source: "panel" }, NOW);
  markDone(db, j2.id, "/Lib/v2.mp4", NOW);
  markDone(db, j3.id, "/Lib/v3.mp4", NOW);
  setVideoTags(db, "v2", ["t2"], NOW);

  assert.deepEqual(listVideosMissingTags(db).map((v) => ({ videoId: v.videoId, url: v.url })), [
    { videoId: "v3", url: "https://youtu.be/v3" },
  ]);

  setVideoTags(db, "v3", [], NOW);
  assert.deepEqual(listVideosMissingTags(db).map((v) => v.videoId), []);
});
