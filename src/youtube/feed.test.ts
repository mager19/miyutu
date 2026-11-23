import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FEED_TIMEOUT_MS,
  FEED_USER_AGENT,
  FeedParseError,
  HttpError,
  channelFeedUrl,
  defaultFetchText,
  parseFeed,
  playlistFeedUrl,
} from "./feed.ts";

const here = dirname(fileURLToPath(import.meta.url));
const readFixture = (name: string): string => readFileSync(join(here, "fixtures", name), "utf8");

test("parseFeed reads entries, views and shorts", () => {
  const e = parseFeed(readFixture("channel-feed.xml"));
  assert.equal(e.length, 3);
  assert.deepEqual(
    Object.keys(e[0]).sort(),
    ["channelId", "isShort", "publishedAt", "thumbnailUrl", "title", "videoId", "views"],
  );
  assert.equal(typeof e[0].views, "number");
  assert.equal(e.filter((x) => x.isShort).length, 1);
});

test("parseFeed maps fields from the fixture", () => {
  const [first, second, third] = parseFeed(readFixture("channel-feed.xml"));
  assert.deepEqual(first, {
    videoId: "dQw4w9WgXcQ",
    channelId: "UCxxxxxxxxxxxxxxxxxxxxxx",
    title: "Restoring a 1959 hand plane & why they last forever",
    publishedAt: "2026-11-20T10:00:00+00:00",
    thumbnailUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
    views: 123456,
    isShort: false,
  });
  assert.equal(second?.isShort, true);
  assert.equal(second?.videoId, "abc_Short12");
  assert.equal(second?.views, 4200);
  assert.equal(third?.views, 0); // no media:statistics in the entry
  assert.equal(third?.title, "Sharpening 101: it's all about the angle"); // &#39; decoded
});

test("parseFeed preserves digits-only and leading-zero ids and titles", () => {
  // Regression: numeric-looking text must stay text. Video IDs are passed to yt-dlp,
  // so "00000000012" becoming 12 would silently download the wrong video.
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
  <entry>
    <yt:videoId>00000000012</yt:videoId>
    <yt:channelId>UCabcdefghijklmnopqrstuv</yt:channelId>
    <title>007</title>
    <link rel="alternate" href="https://www.youtube.com/watch?v=00000000012"/>
    <published>2026-11-20T10:00:00+00:00</published>
    <media:group>
      <media:thumbnail url="https://i.ytimg.com/vi/00000000012/hqdefault.jpg" width="480" height="360"/>
      <media:community><media:statistics views="0042"/></media:community>
    </media:group>
  </entry>
</feed>`;
  const [entry] = parseFeed(xml);
  assert.equal(entry?.videoId, "00000000012");
  assert.equal(entry?.title, "007");
  assert.equal(entry?.views, 42);
});

test("parseFeed throws on non-feed", () => {
  assert.throws(() => parseFeed("<html/>"), FeedParseError);
});

test("parseFeed throws on garbage", () => {
  assert.throws(() => parseFeed("this is not xml at all"), FeedParseError);
});

test("parseFeed returns [] for a feed without entries", () => {
  const xml = `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015">
  <id>yt:channel:UCxxxxxxxxxxxxxxxxxxxxxx</id>
  <title>Empty</title>
</feed>`;
  assert.deepEqual(parseFeed(xml), []);
});

test("channelFeedUrl and playlistFeedUrl", () => {
  assert.equal(
    channelFeedUrl("UCabcdefghijklmnopqrstuv"),
    "https://www.youtube.com/feeds/videos.xml?channel_id=UCabcdefghijklmnopqrstuv",
  );
  assert.equal(
    playlistFeedUrl("PLabcdefghijklmnop"),
    "https://www.youtube.com/feeds/videos.xml?playlist_id=PLabcdefghijklmnop",
  );
});

test("defaultFetchText sends UA and timeout, and throws HttpError on non-2xx", async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; headers: Record<string, string>; signal: unknown }> = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url: String(url), headers, signal: init?.signal });
    if (String(url).includes("bad")) return new Response("gone", { status: 404 });
    return new Response("<feed/>", { status: 200 });
  }) as typeof fetch;
  try {
    const body = await defaultFetchText("https://example.com/feed");
    assert.equal(body, "<feed/>");
    assert.equal(calls[0]?.headers["User-Agent"], FEED_USER_AGENT);
    assert.equal(calls[0]?.headers["User-Agent"], "Mozilla/5.0 (Macintosh) miYutu");
    assert.ok(calls[0]?.signal instanceof AbortSignal);
    assert.equal(calls[0]?.url, "https://example.com/feed");
    await assert.rejects(
      () => defaultFetchText("https://example.com/bad"),
      (error: unknown) => error instanceof HttpError && (error as HttpError).status === 404,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("FEED_TIMEOUT_MS is 15 seconds", () => {
  assert.equal(FEED_TIMEOUT_MS, 15_000);
});
