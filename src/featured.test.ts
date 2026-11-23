import assert from "node:assert/strict";
import test from "node:test";
import { featuredRatio, withFeatured } from "./featured.ts";
import type { VideoRow } from "./store/videos.ts";

const NOW = new Date("2026-11-23T00:00:00Z");

function daysAgo(days: number): string {
  return new Date(NOW.getTime() - days * 86_400_000).toISOString();
}

function row(overrides: Partial<VideoRow> = {}): VideoRow {
  return {
    id: "v1",
    channelId: "UCa",
    channelTitle: "Alpha",
    title: "Video",
    publishedAt: daysAgo(10),
    thumbnailUrl: null,
    isShort: false,
    views: 1000,
    jobStatus: null,
    ...overrides,
  };
}

// Three peers with vpd 100, 200, 300 → median 200.
const PEERS = [
  { views: 1000, publishedAt: daysAgo(10) },
  { views: 2000, publishedAt: daysAgo(10) },
  { views: 3000, publishedAt: daysAgo(10) },
];

test("ratio vs median views/day", () => {
  assert.equal(featuredRatio({ views: 600, publishedAt: daysAgo(1) }, PEERS, NOW), 3);
});

test("fewer than 3 peers → null", () => {
  const video = { views: 600, publishedAt: daysAgo(1) };
  assert.equal(featuredRatio(video, PEERS.slice(0, 2), NOW), null);
  assert.equal(featuredRatio(video, [], NOW), null);
});

test("age floored at 6 hours", () => {
  const peers = [
    { views: 2000, publishedAt: daysAgo(10) },
    { views: 2000, publishedAt: daysAgo(10) },
    { views: 2000, publishedAt: daysAgo(10) },
  ];
  const oneMinuteAgo = new Date(NOW.getTime() - 60_000).toISOString();
  // 50 views in 0.25 days → vpd 200 → ratio 1
  assert.equal(featuredRatio({ views: 50, publishedAt: oneMinuteAgo }, peers, NOW), 1);
});

test("zero peer median → null", () => {
  const peers = [
    { views: 0, publishedAt: daysAgo(10) },
    { views: 0, publishedAt: daysAgo(10) },
    { views: 0, publishedAt: daysAgo(10) },
  ];
  assert.equal(featuredRatio({ views: 600, publishedAt: daysAgo(1) }, peers, NOW), null);
});

test("ratio is rounded to one decimal", () => {
  // peer vpd 100, 100, 200 → median 100; video 1000 views 7 days ago → vpd ≈ 142.857 → 1.4
  const peers = [
    { views: 1000, publishedAt: daysAgo(10) },
    { views: 1000, publishedAt: daysAgo(10) },
    { views: 2000, publishedAt: daysAgo(10) },
  ];
  assert.equal(featuredRatio({ views: 1000, publishedAt: daysAgo(7) }, peers, NOW), 1.4);
});

test("withFeatured flags >= threshold", () => {
  const peerRows = PEERS.map((peer, i) => row({ id: `p${i}`, views: peer.views }));

  const atThreshold = row({ id: "v1", views: 3000 });
  const [featured] = withFeatured([atThreshold], [atThreshold, ...peerRows], 1.5, NOW);
  assert.equal(featured!.ratio, 1.5);
  assert.equal(featured!.featured, true);
  assert.equal(featured!.title, "Video");

  const belowThreshold = row({ id: "v2", views: 2800 });
  const [notFeatured] = withFeatured([belowThreshold], [belowThreshold, ...peerRows], 1.5, NOW);
  assert.equal(notFeatured!.ratio, 1.4);
  assert.equal(notFeatured!.featured, false);
});

test("withFeatured excludes the video itself and other channels from its peers", () => {
  const target = row({ id: "v1", views: 3000 });
  const ownPeers = [1, 2, 3].map((i) => row({ id: `p${i}`, views: 1000 }));
  const otherChannel = [1, 2, 3].map((i) =>
    row({ id: `o${i}`, channelId: "UCb", channelTitle: "Beta", views: 9000 }),
  );

  const result = withFeatured([target], [target, ...ownPeers, ...otherChannel], 1.5, NOW);
  // median of own peers (all vpd 100) → 300 / 100 → 3
  assert.equal(result[0]!.ratio, 3);
  assert.equal(result[0]!.featured, true);
});

test("withFeatured yields null ratio with too few peers", () => {
  const rows = [row({ id: "v1" }), row({ id: "v2" })];
  const result = withFeatured(rows, rows, 1.5, NOW);
  assert.equal(result[0]!.ratio, null);
  assert.equal(result[0]!.featured, false);
});
