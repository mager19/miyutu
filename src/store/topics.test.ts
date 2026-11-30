import assert from "node:assert/strict";
import test from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { openDb } from "../db.ts";
import { enqueue, markDone } from "./jobs.ts";
import { insertSaved } from "./saved.ts";
import { setVideoTags } from "./video-tags.ts";
import {
  activateQuery,
  ensureFeedTopic,
  FEED_QUERY,
  getTopic,
  listDueTopics,
  listTopics,
  markTopicSearched,
  proposeTopics,
  TopicExistsError,
  updateTopic,
} from "./topics.ts";
import { insertSuggestions, listSuggestions } from "./suggestions.ts";

const NOW = new Date("2026-11-23T00:00:00Z");

function freshDb(): DatabaseSync {
  return openDb(":memory:");
}

function doneJob(db: DatabaseSync, videoId: string, channelTitle: string): void {
  const { job } = enqueue(db, { videoId, url: `https://youtu.be/${videoId}`, channelTitle, source: "panel" }, NOW);
  markDone(db, job.id, `/Lib/${videoId}.mp4`, NOW);
}

test("listTopics orders active, proposed, dismissed, each by created_at", () => {
  const db = freshDb();
  const dismissed = activateQuery(db, "dismissed one", NOW);
  updateTopic(db, dismissed.topic.id, { status: "dismissed" }, NOW);
  const proposed = activateQuery(db, "proposed one", NOW);
  updateTopic(db, proposed.topic.id, { status: "proposed" }, NOW);
  const active1 = activateQuery(db, "active one", NOW);
  const active2 = activateQuery(db, "active two", NOW);

  const ids = listTopics(db).map((t) => [t.status, t.query]);
  assert.deepEqual(ids, [
    ["active", "active one"],
    ["active", "active two"],
    ["proposed", "proposed one"],
    ["dismissed", "dismissed one"],
  ]);
});

test("getTopic returns null for unknown ids", () => {
  const db = freshDb();
  assert.equal(getTopic(db, 123), null);
});

test("activateQuery normalizes and creates an active manual topic", () => {
  const db = freshDb();
  const { topic, created } = activateQuery(db, "  Viajes  Brasil ", NOW);
  assert.equal(created, true);
  assert.equal(topic.query, "viajes brasil");
  assert.equal(topic.status, "active");
  assert.equal(topic.origin, "manual");
  assert.equal(topic.seededAt, null);
});

test("activateQuery reactivates a dismissed topic without resetting it", () => {
  const db = freshDb();
  const first = activateQuery(db, "viajes brasil", NOW);
  updateTopic(db, first.topic.id, { status: "dismissed" }, NOW);
  const second = activateQuery(db, "Viajes Brasil", NOW);
  assert.equal(second.created, false);
  assert.equal(second.topic.id, first.topic.id);
  assert.equal(second.topic.status, "active");
});

test("activateQuery throws RangeError for empty or too-long queries", () => {
  const db = freshDb();
  assert.throws(() => activateQuery(db, "", NOW), RangeError);
  assert.throws(() => activateQuery(db, "x".repeat(101), NOW), RangeError);
});

test("updateTopic renames a topic and resets seededAt", () => {
  const db = freshDb();
  const { topic } = activateQuery(db, "old name", NOW);
  markTopicSearched(db, topic.id, { seeded: true, error: null }, NOW);
  const seeded = getTopic(db, topic.id);
  assert.notEqual(seeded?.seededAt, null);

  const updated = updateTopic(db, topic.id, { query: "new name" }, NOW);
  assert.equal(updated?.query, "new name");
  assert.equal(updated?.seededAt, null);
});

test("updateTopic throws TopicExistsError on a query collision", () => {
  const db = freshDb();
  const a = activateQuery(db, "first", NOW);
  activateQuery(db, "second", NOW);
  assert.throws(() => updateTopic(db, a.topic.id, { query: "second" }, NOW), TopicExistsError);
});

test("updateTopic returns null for unknown ids", () => {
  const db = freshDb();
  assert.equal(updateTopic(db, 999, { status: "active" }, NOW), null);
});

test("markTopicSearched records last_searched_at and seeded_at for a seed search", () => {
  const db = freshDb();
  const { topic } = activateQuery(db, "t", NOW);
  markTopicSearched(db, topic.id, { seeded: true, error: null }, NOW);
  const updated = getTopic(db, topic.id);
  assert.equal(updated?.lastSearchedAt, NOW.toISOString());
  assert.equal(updated?.seededAt, NOW.toISOString());
  assert.equal(updated?.lastError, null);
});

test("markTopicSearched does not set seeded_at when there is an error", () => {
  const db = freshDb();
  const { topic } = activateQuery(db, "t", NOW);
  markTopicSearched(db, topic.id, { seeded: true, error: "boom" }, NOW);
  const updated = getTopic(db, topic.id);
  assert.equal(updated?.seededAt, null);
  assert.equal(updated?.lastError, "boom");
});

test("listDueTopics picks unseeded active topics as relevance and stale ones as date", () => {
  const db = freshDb();
  const relevance = activateQuery(db, "relevance", NOW);

  const date = activateQuery(db, "date", NOW);
  markTopicSearched(db, date.topic.id, { seeded: true, error: null }, new Date(NOW.getTime() - 25 * 60 * 60 * 1000));

  const fresh = activateQuery(db, "fresh", NOW);
  markTopicSearched(db, fresh.topic.id, { seeded: true, error: null }, new Date(NOW.getTime() - 60 * 60 * 1000));

  const proposed = activateQuery(db, "proposed", NOW);
  updateTopic(db, proposed.topic.id, { status: "proposed" }, NOW);

  const due = listDueTopics(db, NOW);
  assert.deepEqual(
    due.map((d) => [d.topic.query, d.mode]),
    [
      ["relevance", "relevance"],
      ["date", "date"],
    ],
  );
});

test("proposeTopics scores tags and respects exclusions", () => {
  const db = freshDb();

  doneJob(db, "v1", "Diego Andariego");
  doneJob(db, "v2", "Diego Andariego");
  doneJob(db, "v3", "Diego Andariego");

  setVideoTags(db, "v1", ["subastas colombia", "diego andariego vlog", "diego", "uno", "ok"], NOW);
  setVideoTags(db, "v2", ["subastas colombia", "diego andariego vlog", "diego", "ok"], NOW);
  setVideoTags(db, "v3", ["diego andariego vlog", "ok"], NOW);

  const { job } = enqueue(db, { videoId: "saved", url: "https://youtu.be/saved", source: "panel" }, NOW);
  markDone(db, job.id, "/Lib/saved.mp4", NOW);
  insertSaved(db, { jobId: job.id, videoId: "saved", originalPath: "/Lib/saved.mp4", comment: "", tags: ["favoritos"] }, NOW);

  assert.equal(proposeTopics(db, NOW), 3);
  assert.equal(proposeTopics(db, NOW), 0);

  const queries = listTopics(db)
    .filter((t) => t.status === "proposed")
    .map((t) => t.query)
    .sort();
  assert.deepEqual(queries, ["diego", "favoritos", "subastas colombia"]);
});

test("proposeTopics fills up to PROPOSAL_LIMIT", () => {
  const db = freshDb();
  for (let i = 0; i < 12; i++) {
    const idA = `v${i}a`;
    const idB = `v${i}b`;
    doneJob(db, idA, "Channel");
    doneJob(db, idB, "Channel");
    setVideoTags(db, idA, [`tag${i}`], NOW);
    setVideoTags(db, idB, [`tag${i}`], NOW);
  }
  assert.equal(proposeTopics(db, NOW), 10);
  assert.equal(listTopics(db).filter((t) => t.status === "proposed").length, 10);
});

test("proposeTopics returns 0 when already at the limit", () => {
  const db = freshDb();
  for (let i = 0; i < 12; i++) {
    const idA = `v${i}a`;
    const idB = `v${i}b`;
    doneJob(db, idA, "Channel");
    doneJob(db, idB, "Channel");
    setVideoTags(db, idA, [`tag${i}`], NOW);
    setVideoTags(db, idB, [`tag${i}`], NOW);
  }
  proposeTopics(db, NOW);
  assert.equal(proposeTopics(db, NOW), 0);
});

test("a dismissed proposal is not proposed again", () => {
  const db = freshDb();
  doneJob(db, "v1", "Channel");
  doneJob(db, "v2", "Channel");
  setVideoTags(db, "v1", ["subastas"], NOW);
  setVideoTags(db, "v2", ["subastas"], NOW);
  proposeTopics(db, NOW);

  const topic = listTopics(db)[0];
  updateTopic(db, topic.id, { status: "dismissed" }, NOW);
  assert.equal(proposeTopics(db, NOW), 0);
});

test("reactivating a turned-off topic brings its suggestions back", () => {
  const db = freshDb();
  const { topic } = activateQuery(db, "viajes", NOW);
  insertSuggestions(db, topic.id, [
    { videoId: "v1", title: "One", channelId: null, channelTitle: null, duration: null, viewCount: null, url: "https://www.youtube.com/watch?v=v1" },
  ], NOW);
  assert.equal(listSuggestions(db)[0].items.length, 1);

  updateTopic(db, topic.id, { status: "proposed" }, NOW);
  assert.equal(listSuggestions(db).length, 0);

  updateTopic(db, topic.id, { status: "active" }, NOW);
  assert.equal(listSuggestions(db)[0].items.length, 1);
});

test("ensureFeedTopic creates one active feed topic and is idempotent", () => {
  const db = openDb(":memory:");
  const a = ensureFeedTopic(db, new Date("2026-11-26T00:00:00Z"));
  const b = ensureFeedTopic(db, new Date("2026-11-27T00:00:00Z"));
  assert.equal(a.id, b.id);
  assert.equal(a.origin, "feed");
  assert.equal(a.status, "active");
  assert.equal(a.query, FEED_QUERY);
  assert.equal(listTopics(db).filter((t) => t.origin === "feed").length, 1);
});

test("listDueTopics never returns the feed topic; the feed has its own refresh", () => {
  const db = openDb(":memory:");
  ensureFeedTopic(db, new Date("2026-11-26T00:00:00Z"));
  activateQuery(db, "tema", new Date("2026-11-26T00:00:00Z"));
  const due = listDueTopics(db, new Date("2026-11-28T00:00:00Z"));
  assert.deepEqual(due.map((d) => d.topic.query), ["tema"]);
});

