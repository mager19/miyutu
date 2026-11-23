import assert from "node:assert/strict";
import test from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { openDb } from "../db.ts";
import { addChannel } from "./channels.ts";
import { enqueue } from "./jobs.ts";
import type { FeedEntry } from "../youtube/feed.ts";
import { listRecentVideos, upsertFeedEntry } from "./videos.ts";

const NOW = new Date("2026-11-23T00:00:00Z");

function entry(overrides: Partial<FeedEntry> = {}): FeedEntry {
  return {
    videoId: "v1",
    channelId: "UCa",
    title: "Video one",
    publishedAt: "2026-11-20T00:00:00Z",
    thumbnailUrl: "https://i.ytimg.com/vi/v1/hq.jpg",
    views: 10,
    isShort: false,
    ...overrides,
  };
}

function freshDb(): DatabaseSync {
  const db = openDb(":memory:");
  addChannel(db, { id: "UCa", title: "Alpha", url: "https://www.youtube.com/channel/UCa", thumbnailUrl: null }, NOW);
  addChannel(db, { id: "UCb", title: "Beta", url: "https://www.youtube.com/channel/UCb", thumbnailUrl: null }, NOW);
  return db;
}

test("upsertFeedEntry inserts a new video, updates the title and appends a snapshot every time", () => {
  const db = freshDb();
  const t1 = new Date("2026-11-23T00:00:00Z");
  const t2 = new Date("2026-11-23T01:00:00Z");
  upsertFeedEntry(db, entry({ views: 10 }), t1);
  upsertFeedEntry(db, entry({ views: 50, title: "Video one (renamed)" }), t2);

  const video = db.prepare("SELECT * FROM videos WHERE id = 'v1'").get() as {
    title: string;
    channel_id: string;
    published_at: string;
    is_short: number;
    first_seen_at: string;
  };
  assert.equal(video.title, "Video one (renamed)");
  assert.equal(video.channel_id, "UCa");
  assert.equal(video.published_at, "2026-11-20T00:00:00Z");
  assert.equal(video.is_short, 0);
  assert.equal(video.first_seen_at, t1.toISOString());
  const snapshots = db.prepare("SELECT views FROM snapshots WHERE video_id = 'v1' ORDER BY taken_at").all() as { views: number }[];
  assert.deepEqual(snapshots.map((s) => s.views), [10, 50]);
});

test("listRecentVideos uses the latest snapshot views", () => {
  const db = freshDb();
  upsertFeedEntry(db, entry({ views: 10 }), new Date("2026-11-23T00:00:00Z"));
  upsertFeedEntry(db, entry({ views: 50 }), new Date("2026-11-23T01:00:00Z"));
  const rows = listRecentVideos(db, { sinceDays: 30, includeShorts: true }, NOW);
  assert.equal(rows[0].views, 50);
});

test("listRecentVideos orders newest first", () => {
  const db = freshDb();
  upsertFeedEntry(db, entry({ videoId: "old", publishedAt: "2026-11-01T00:00:00Z" }), NOW);
  upsertFeedEntry(db, entry({ videoId: "new", publishedAt: "2026-11-19T00:00:00Z" }), NOW);
  assert.deepEqual(
    listRecentVideos(db, { sinceDays: 30, includeShorts: true }, NOW).map((v) => v.id),
    ["new", "old"],
  );
});

test("listRecentVideos filters by sinceDays, channelId and shorts, and joins job status", () => {
  const db = freshDb();
  upsertFeedEntry(db, entry({ videoId: "recent" }), NOW);
  upsertFeedEntry(db, entry({ videoId: "ancient", publishedAt: "2026-01-01T00:00:00Z" }), NOW);
  upsertFeedEntry(db, entry({ videoId: "short", isShort: true, publishedAt: "2026-11-21T00:00:00Z" }), NOW);
  upsertFeedEntry(db, entry({ videoId: "other-channel", channelId: "UCb", publishedAt: "2026-11-22T00:00:00Z" }), NOW);
  enqueue(db, { videoId: "recent", url: "u", source: "panel" }, NOW);

  const all = listRecentVideos(db, { sinceDays: 7, includeShorts: true }, NOW);
  assert.deepEqual(
    all.map((v) => v.id),
    ["other-channel", "short", "recent"],
  );

  const noShorts = listRecentVideos(db, { sinceDays: 7, includeShorts: false }, NOW);
  assert.deepEqual(noShorts.map((v) => v.id), ["other-channel", "recent"]);

  const onlyAlpha = listRecentVideos(db, { channelId: "UCa", sinceDays: 7, includeShorts: true }, NOW);
  assert.deepEqual(onlyAlpha.map((v) => v.id), ["short", "recent"]);

  const recent = all.find((v) => v.id === "recent");
  assert.ok(recent);
  assert.equal(recent.jobStatus, "pending");
  assert.equal(recent.channelTitle, "Alpha");
  assert.equal(recent.isShort, false);
});

test("listRecentVideos reports job status null for videos without a job", () => {
  const db = freshDb();
  upsertFeedEntry(db, entry(), NOW);
  const [row] = listRecentVideos(db, { sinceDays: 30, includeShorts: true }, NOW);
  assert.equal(row.jobStatus, null);
});
