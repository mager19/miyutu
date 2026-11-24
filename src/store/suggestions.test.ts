import assert from "node:assert/strict";
import test from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { openDb } from "../db.ts";
import { addChannel } from "./channels.ts";
import { enqueue } from "./jobs.ts";
import { activateQuery, updateTopic } from "./topics.ts";
import {
  dismissSuggestion,
  insertSuggestions,
  isShortResult,
  listSuggestions,
  type SearchResult,
} from "./suggestions.ts";

const NOW = new Date("2026-11-23T00:00:00Z");

function freshDb(): DatabaseSync {
  return openDb(":memory:");
}

function result(overrides: Partial<SearchResult> & { videoId: string; title: string }): SearchResult {
  return {
    channelId: null,
    channelTitle: null,
    duration: null,
    viewCount: null,
    url: `https://www.youtube.com/watch?v=${overrides.videoId}`,
    ...overrides,
  };
}

test("isShortResult detects short durations or /shorts/ urls", () => {
  assert.equal(isShortResult(result({ videoId: "a", title: "A", duration: 30 })), true);
  assert.equal(isShortResult(result({ videoId: "b", title: "B", duration: 60 })), false);
  assert.equal(isShortResult(result({ videoId: "c", title: "C", duration: null, url: "https://www.youtube.com/shorts/c" })), true);
  assert.equal(isShortResult(result({ videoId: "d", title: "D", duration: null })), false);
});

test("insertSuggestions skips Shorts, followed channels, jobs and duplicates", () => {
  const db = freshDb();
  addChannel(db, { id: "UC1", title: "Followed", url: "https://www.youtube.com/channel/UC1", thumbnailUrl: null }, NOW);
  enqueue(db, { videoId: "hasJob", url: "https://youtu.be/hasJob", source: "panel" }, NOW);
  const { topic } = activateQuery(db, "viajes", NOW);

  const inserted = insertSuggestions(db, topic.id, [
    result({ videoId: "keep1", title: "Keep one", duration: null }),
    result({ videoId: "short1", title: "Short one", duration: 30 }),
    result({ videoId: "followed", title: "Followed channel", channelId: "UC1" }),
    result({ videoId: "hasJob", title: "Already queued" }),
    result({ videoId: "keep2", title: "Keep two", duration: 120 }),
    result({ videoId: "keep1", title: "Duplicate" }),
  ], NOW);

  assert.equal(inserted, 2);
  const items = listSuggestions(db)[0].items;
  assert.deepEqual(items.map((i) => i.videoId).sort(), ["keep1", "keep2"]);
});

test("listSuggestions groups active topics and applies read-time exclusions", () => {
  const db = freshDb();
  const { topic: active } = activateQuery(db, "active topic", NOW);
  const { topic: inactive } = activateQuery(db, "inactive topic", NOW);
  updateTopic(db, inactive.id, { status: "proposed" }, NOW);

  insertSuggestions(db, active.id, [
    result({ videoId: "new1", title: "New one", channelId: "UC_NEW" }),
    result({ videoId: "dismissed", title: "Dismissed" }),
  ], NOW);
  dismissSuggestion(db, "dismissed");

  insertSuggestions(db, active.id, [
    result({ videoId: "followedLater", title: "Followed later", channelId: "UC_FOLLOWED" }),
    result({ videoId: "jobLater", title: "Job later" }),
  ], NOW);

  let groups = listSuggestions(db);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].topic.id, active.id);
  assert.deepEqual(groups[0].items.map((i) => i.videoId), ["new1", "followedLater", "jobLater"]);

  addChannel(db, { id: "UC_FOLLOWED", title: "Followed later", url: "https://www.youtube.com/channel/UC_FOLLOWED", thumbnailUrl: null }, NOW);
  enqueue(db, { videoId: "jobLater", url: "https://youtu.be/jobLater", source: "panel" }, NOW);

  groups = listSuggestions(db);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].topic.id, active.id);
  assert.deepEqual(groups[0].items.map((i) => i.videoId), ["new1"]);
});

test("listSuggestions orders newer found_at first, then rank", () => {
  const db = freshDb();
  const { topic } = activateQuery(db, "topic", NOW);
  insertSuggestions(db, topic.id, [
    result({ videoId: "older1", title: "Older one" }),
    result({ videoId: "older2", title: "Older two" }),
  ], new Date(NOW.getTime() - 1000));
  insertSuggestions(db, topic.id, [
    result({ videoId: "newer", title: "Newer" }),
  ], NOW);

  const items = listSuggestions(db)[0].items;
  assert.deepEqual(items.map((i) => i.videoId), ["newer", "older1", "older2"]);
});

test("dismissSuggestion marks a suggestion dismissed", () => {
  const db = freshDb();
  const { topic } = activateQuery(db, "topic", NOW);
  insertSuggestions(db, topic.id, [result({ videoId: "v1", title: "One" })], NOW);

  assert.equal(dismissSuggestion(db, "v1"), true);
  assert.equal(dismissSuggestion(db, "v1"), false);
  assert.deepEqual(listSuggestions(db)[0].items, []);
});
