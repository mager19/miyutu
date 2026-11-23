import assert from "node:assert/strict";
import test from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { openDb } from "../db.ts";
import { upsertFeedEntry } from "./videos.ts";
import { enqueue } from "./jobs.ts";
import { addChannel, listChannels, markPolled, removeChannel, setChannelActive } from "./channels.ts";

const NOW = new Date("2026-11-23T00:00:00Z");

function channel(
  id: string,
  title: string,
): { id: string; title: string; url: string; thumbnailUrl: string | null } {
  return { id, title, url: `https://www.youtube.com/channel/${id}`, thumbnailUrl: null };
}

function freshDb(): DatabaseSync {
  return openDb(":memory:");
}

test("addChannel inserts and returns the created channel", () => {
  const db = freshDb();
  const { channel: c, created } = addChannel(db, channel("UCa", "Alpha"), NOW);
  assert.equal(created, true);
  assert.deepEqual(c, {
    id: "UCa",
    title: "Alpha",
    url: "https://www.youtube.com/channel/UCa",
    thumbnailUrl: null,
    active: true,
    lastError: null,
    lastPolledAt: null,
  });
});

test("addChannel with an existing id leaves the channel unchanged", () => {
  const db = freshDb();
  addChannel(db, channel("UCa", "Alpha"), NOW);
  const { channel: c, created } = addChannel(db, { ...channel("UCa", "Renamed"), thumbnailUrl: "x.png" }, NOW);
  assert.equal(created, false);
  assert.equal(c.title, "Alpha");
  assert.equal(c.thumbnailUrl, null);
});

test("listChannels sorts by title, case-insensitive", () => {
  const db = freshDb();
  addChannel(db, channel("UCb", "beta"), NOW);
  addChannel(db, channel("UCd", "Delta"), NOW);
  addChannel(db, channel("UCa", "alpha"), NOW);
  assert.deepEqual(
    listChannels(db).map((c) => c.title),
    ["alpha", "beta", "Delta"],
  );
});

test("setChannelActive pauses and resumes a channel", () => {
  const db = freshDb();
  addChannel(db, channel("UCa", "Alpha"), NOW);
  setChannelActive(db, "UCa", false);
  assert.equal(listChannels(db)[0].active, false);
  setChannelActive(db, "UCa", true);
  assert.equal(listChannels(db)[0].active, true);
});

test("markPolled records the error and time, and clears it on success", () => {
  const db = freshDb();
  addChannel(db, channel("UCa", "Alpha"), NOW);
  const later = new Date("2026-11-23T01:00:00Z");
  markPolled(db, "UCa", "HTTP 404 for feed", later);
  let c = listChannels(db)[0];
  assert.equal(c.lastError, "HTTP 404 for feed");
  assert.equal(c.lastPolledAt, later.toISOString());
  const success = new Date("2026-11-23T02:00:00Z");
  markPolled(db, "UCa", null, success);
  c = listChannels(db)[0];
  assert.equal(c.lastError, null);
  assert.equal(c.lastPolledAt, success.toISOString());
});

test("removeChannel deletes its videos and snapshots but keeps jobs", () => {
  const db = freshDb();
  addChannel(db, channel("UCa", "Alpha"), NOW);
  upsertFeedEntry(
    db,
    { videoId: "v1", channelId: "UCa", title: "T", publishedAt: "2026-11-20T00:00:00Z", thumbnailUrl: null, views: 10, isShort: false },
    NOW,
  );
  const { job } = enqueue(db, { videoId: "v1", url: "u", source: "panel" }, NOW);

  removeChannel(db, "UCa");

  assert.deepEqual(listChannels(db), []);
  const videos = db.prepare("SELECT COUNT(*) AS n FROM videos").get() as { n: number };
  const snapshots = db.prepare("SELECT COUNT(*) AS n FROM snapshots").get() as { n: number };
  const jobs = db.prepare("SELECT COUNT(*) AS n FROM jobs").get() as { n: number };
  assert.equal(videos.n, 0);
  assert.equal(snapshots.n, 0);
  assert.equal(jobs.n, 1);
  assert.equal(job.videoId, "v1");
});
