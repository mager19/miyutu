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
  SUGGESTIONS_PER_TOPIC,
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
    publishedAt: null,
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

test("insertSuggestions stores publishedAt and listSuggestions returns it", () => {
  const db = freshDb();
  const { topic } = activateQuery(db, "viajes", NOW);
  insertSuggestions(db, topic.id, [
    result({ videoId: "dated", title: "Dated", publishedAt: "2026-11-03" }),
    result({ videoId: "undated", title: "Undated" }),
  ], NOW);
  const items = listSuggestions(db)[0].items;
  assert.equal(items.find((i) => i.videoId === "dated")?.publishedAt, "2026-11-03");
  assert.equal(items.find((i) => i.videoId === "undated")?.publishedAt, null);
});

test("insertSuggestions fills a NULL published_at on an existing row without touching anything else", () => {
  const db = freshDb();
  const { topic } = activateQuery(db, "viajes", NOW);
  insertSuggestions(db, topic.id, [result({ videoId: "v1", title: "Original", duration: 300 })], NOW);
  db.prepare("UPDATE suggestions SET status = 'dismissed' WHERE video_id = 'v1'").run();
  const before = db.prepare("SELECT * FROM suggestions WHERE video_id = 'v1'").get() as Record<string, unknown>;

  const later = new Date("2026-11-30T00:00:00Z");
  const count = insertSuggestions(db, topic.id, [
    result({ videoId: "v1", title: "Renamed", duration: 999, publishedAt: "2026-11-03" }),
  ], later);
  assert.equal(count, 0);

  const after = db.prepare("SELECT * FROM suggestions WHERE video_id = 'v1'").get() as Record<string, unknown>;
  assert.equal(after.published_at, "2026-11-03");
  assert.deepEqual({ ...after, published_at: null }, { ...before, published_at: null });
});

test("insertSuggestions never overwrites an existing date nor fills it from an undated result", () => {
  const db = freshDb();
  const { topic } = activateQuery(db, "viajes", NOW);
  insertSuggestions(db, topic.id, [result({ videoId: "v1", title: "One", publishedAt: "2026-11-03" })], NOW);
  insertSuggestions(db, topic.id, [result({ videoId: "v1", title: "One", publishedAt: "2026-01-01" })], NOW);
  assert.equal((db.prepare("SELECT published_at FROM suggestions WHERE video_id='v1'").get() as { published_at: string }).published_at, "2026-11-03");

  insertSuggestions(db, topic.id, [result({ videoId: "v2", title: "Two" })], NOW);
  insertSuggestions(db, topic.id, [result({ videoId: "v2", title: "Two" })], NOW);
  assert.equal((db.prepare("SELECT published_at FROM suggestions WHERE video_id='v2'").get() as { published_at: string | null }).published_at, null);
});

test("backfill does not bypass the exclusions of insertSuggestions", () => {
  const db = freshDb();
  const { topic } = activateQuery(db, "viajes", NOW);
  insertSuggestions(db, topic.id, [result({ videoId: "v1", title: "One", duration: 300 })], NOW);
  // A short version of the same id is still skipped and does not fill the date.
  insertSuggestions(db, topic.id, [result({ videoId: "v1", title: "One", duration: 30, publishedAt: "2026-11-03" })], NOW);
  assert.equal((db.prepare("SELECT published_at FROM suggestions WHERE video_id='v1'").get() as { published_at: string | null }).published_at, null);
});

test("listSuggestions orders newest first, undated last, then found_at DESC and rank ASC", () => {
  const db = freshDb();
  const { topic } = activateQuery(db, "viajes", NOW);
  const day1 = new Date("2026-11-01T00:00:00Z");
  const day2 = new Date("2026-11-02T00:00:00Z");
  insertSuggestions(db, topic.id, [
    result({ videoId: "oldUndated", title: "u1" }),
    result({ videoId: "old", title: "old", publishedAt: "2026-01-01" }),
  ], day1);
  insertSuggestions(db, topic.id, [
    result({ videoId: "newUndated", title: "u2" }),
    result({ videoId: "newest", title: "newest", publishedAt: "2026-11-20" }),
    result({ videoId: "sameDayB", title: "b", publishedAt: "2026-06-01" }),
    result({ videoId: "sameDayA", title: "a", publishedAt: "2026-06-01" }),
  ], day2);
  const ids = listSuggestions(db)[0].items.map((i) => i.videoId);
  // sameDayB has rank 2 and sameDayA rank 3 in the second batch, so B comes first.
  assert.deepEqual(ids, ["newest", "sameDayB", "sameDayA", "old", "newUndated", "oldUndated"]);
});

test("listSuggestions caps after ordering by date", () => {
  const db = freshDb();
  const { topic } = activateQuery(db, "viajes", NOW);
  const total = SUGGESTIONS_PER_TOPIC + 5;
  const batch: SearchResult[] = [];
  for (let i = 0; i < total; i++) {
    // later ranks are newer, so they only survive the cap when ordering runs first
    const day = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
    batch.push(result({ videoId: `v${i}`, title: `V${i}`, publishedAt: day }));
  }
  insertSuggestions(db, topic.id, batch, NOW);
  const items = listSuggestions(db)[0].items;
  assert.equal(items.length, SUGGESTIONS_PER_TOPIC);
  assert.equal(items[0].videoId, `v${total - 1}`);
  assert.equal(items.at(-1)?.videoId, `v${total - SUGGESTIONS_PER_TOPIC}`);
});
