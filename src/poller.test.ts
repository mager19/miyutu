import { test } from "node:test";
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { openDb } from "./db.ts";
import { addChannel, listChannels, setChannelActive } from "./store/channels.ts";
import { listRecentVideos } from "./store/videos.ts";
import { listJobs } from "./store/jobs.ts";
import { updateSettings } from "./settings.ts";
import { channelFeedUrl, playlistFeedUrl, HttpError } from "./youtube/feed.ts";
import { pollOnce, startPoller } from "./poller.ts";

const now = new Date("2026-11-23T00:00:00Z");
const channelFixture = readFileSync(
  new URL("./youtube/fixtures/channel-feed.xml", import.meta.url),
  "utf8",
);

function makeDb() {
  return openDb(":memory:");
}

function makeFetchText(map: Record<string, string | Promise<string>>): (url: string) => Promise<string> {
  return async (url: string) => {
    const value = map[url];
    if (value === undefined) {
      throw new HttpError(404);
    }
    return value;
  };
}

function makeDeps(
  db: ReturnType<typeof makeDb>,
  fetchMap: Record<string, string | Promise<string>>,
  log: string[] = [],
) {
  return {
    db,
    fetchText: makeFetchText(fetchMap),
    now: () => now,
    log: (msg: string) => log.push(msg),
  };
}

function makePlaylistFeed(entries: { videoId: string; title: string }[]): string {
  const entryXml = entries
    .map(
      (e) => `  <entry>
    <id>yt:video:${e.videoId}</id>
    <yt:videoId>${e.videoId}</yt:videoId>
    <yt:channelId>UCplaylistowner</yt:channelId>
    <title>${e.title}</title>
    <link rel="alternate" href="https://www.youtube.com/watch?v=${e.videoId}"/>
    <published>2026-11-20T10:00:00+00:00</published>
  </entry>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
  <id>yt:channel:UCplaylistowner</id>
  <title>Inbox</title>
${entryXml}
</feed>`;
}

test("one failing channel does not stop the others", async () => {
  const db = makeDb();
  addChannel(db, { id: "UCxxxxxxxxxxxxxxxxxxxxxx", title: "A", url: "#a", thumbnailUrl: null }, now);
  addChannel(db, { id: "UCbbbbbbbbbbbbbbbbbbbbbb", title: "B", url: "#b", thumbnailUrl: null }, now);

  const fetchMap: Record<string, string> = {
    [channelFeedUrl("UCxxxxxxxxxxxxxxxxxxxxxx")]: channelFixture,
  };

  const r = await pollOnce(makeDeps(db, fetchMap));
  assert.deepEqual([r.channelsOk, r.channelsFailed], [1, 1]);
  const channelB = listChannels(db).find((c) => c.id === "UCbbbbbbbbbbbbbbbbbbbbbb")!;
  assert.ok(channelB.lastError);
  assert.match(channelB.lastError, /404/);
  assert.ok(listRecentVideos(db, { sinceDays: 3650, includeShorts: true }, now).length > 0);
});

test("malformed XML is recorded as channel error", async () => {
  const db = makeDb();
  addChannel(db, { id: "UCxxxxxxxxxxxxxxxxxxxxxx", title: "A", url: "#a", thumbnailUrl: null }, now);

  const fetchMap: Record<string, string> = {
    [channelFeedUrl("UCxxxxxxxxxxxxxxxxxxxxxx")]: "<html/>",
  };

  const r = await pollOnce(makeDeps(db, fetchMap));
  assert.equal(r.channelsFailed, 1);
  assert.equal(r.channelsOk, 0);
  const channel = listChannels(db).find((c) => c.id === "UCxxxxxxxxxxxxxxxxxxxxxx")!;
  assert.ok(channel.lastError);
  assert.match(channel.lastError, /feed/i);
});

test("paused channels are not fetched", async () => {
  const db = makeDb();
  addChannel(db, { id: "UCxxxxxxxxxxxxxxxxxxxxxx", title: "A", url: "#a", thumbnailUrl: null }, now);
  addChannel(db, { id: "UCpaused0000000000000000", title: "Paused", url: "#p", thumbnailUrl: null }, now);
  setChannelActive(db, "UCpaused0000000000000000", false);

  const fetchMap: Record<string, string> = {
    [channelFeedUrl("UCxxxxxxxxxxxxxxxxxxxxxx")]: channelFixture,
  };

  const r = await pollOnce(makeDeps(db, fetchMap));
  assert.deepEqual([r.channelsOk, r.channelsFailed], [1, 0]);
  const paused = listChannels(db).find((c) => c.id === "UCpaused0000000000000000");
  assert.equal(paused!.lastError, null);
  assert.equal(paused!.lastPolledAt, null);
});

test("inbox playlist entries are queued once", async () => {
  const db = makeDb();
  updateSettings(db, {
    inboxPlaylistUrl: "https://www.youtube.com/playlist?list=PLinbox123",
  });
  addChannel(db, { id: "UCxxxxxxxxxxxxxxxxxxxxxx", title: "A", url: "#a", thumbnailUrl: null }, now);

  const playlistXml = makePlaylistFeed([
    { videoId: "inbox_1", title: "Inbox One" },
    { videoId: "inbox_2", title: "Inbox Two" },
    { videoId: "inbox_3", title: "Inbox Three" },
  ]);

  const fetchMap: Record<string, string> = {
    [channelFeedUrl("UCxxxxxxxxxxxxxxxxxxxxxx")]: channelFixture,
    [playlistFeedUrl("PLinbox123")]: playlistXml,
  };

  const deps = makeDeps(db, fetchMap);
  const r1 = await pollOnce(deps);
  assert.equal(r1.inboxQueued, 3);
  const r2 = await pollOnce(deps);
  assert.equal(r2.inboxQueued, 0);
  assert.equal(listJobs(db).filter((j) => j.source === "inbox").length, 3);
});

test("refreshNow while running returns the same promise", async () => {
  const db = makeDb();
  addChannel(db, { id: "UCxxxxxxxxxxxxxxxxxxxxxx", title: "A", url: "#a", thumbnailUrl: null }, now);

  let resolveFeed: (value: string) => void = () => {};
  const feedPromise = new Promise<string>((resolve) => {
    resolveFeed = resolve;
  });

  const fetchMap: Record<string, Promise<string>> = {
    [channelFeedUrl("UCxxxxxxxxxxxxxxxxxxxxxx")]: feedPromise,
  };

  const poller = startPoller({
    ...makeDeps(db, fetchMap),
    intervalMinutes: () => 1000,
  });

  const p1 = poller.refreshNow();
  const p2 = poller.refreshNow();
  assert.strictEqual(p1, p2);

  resolveFeed(channelFixture);
  await p1;

  assert.equal(listChannels(db)[0].lastError, null);
  poller.stop();
});

test("inbox entry whose oEmbed fails is still queued with channelTitle null", async () => {
  const db = makeDb();
  updateSettings(db, {
    inboxPlaylistUrl: "https://www.youtube.com/playlist?list=PLinbox123",
  });
  addChannel(db, { id: "UCxxxxxxxxxxxxxxxxxxxxxx", title: "A", url: "#a", thumbnailUrl: null }, now);

  const playlistXml = makePlaylistFeed([{ videoId: "inbox_fail", title: "Inbox Fail" }]);

  const fetchMap: Record<string, string> = {
    [channelFeedUrl("UCxxxxxxxxxxxxxxxxxxxxxx")]: channelFixture,
    [playlistFeedUrl("PLinbox123")]: playlistXml,
  };

  const r = await pollOnce(makeDeps(db, fetchMap));
  assert.equal(r.inboxQueued, 1);
  const job = listJobs(db).find((j) => j.videoId === "inbox_fail");
  assert.ok(job);
  assert.equal(job!.channelTitle, null);
  assert.equal(job!.title, "Inbox Fail");
});

test("startPoller handles initial run rejection and keeps the loop alive", async () => {
  const db = makeDb();
  addChannel(db, { id: "UCxxxxxxxxxxxxxxxxxxxxxx", title: "A", url: "#a", thumbnailUrl: null }, now);

  // The first prepare() call (at the top of the first poll) fails as if the
  // database were locked, so the whole first run rejects.
  let prepareCalls = 0;
  const fragileDb = new Proxy(db, {
    get(target, prop) {
      if (prop === "prepare") {
        return (...args: unknown[]) => {
          prepareCalls++;
          if (prepareCalls === 1) throw new Error("database is locked");
          return Reflect.apply(target.prepare as (...params: unknown[]) => unknown, target, args);
        };
      }
      return Reflect.get(target, prop);
    },
  }) as ReturnType<typeof makeDb>;

  const logs: string[] = [];
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);

  const poller = startPoller({
    db: fragileDb,
    fetchText: makeFetchText({ [channelFeedUrl("UCxxxxxxxxxxxxxxxxxxxxxx")]: channelFixture }),
    now: () => now,
    log: (msg: string) => logs.push(msg),
    intervalMinutes: () => 60,
  });

  try {
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepStrictEqual(unhandled, []);
    assert.ok(logs.some((m) => m.includes("database is locked")), `logs: ${logs.join(" | ")}`);

    const result = await poller.refreshNow();
    assert.equal(result.channelsOk, 1);
    assert.equal(result.channelsFailed, 0);
  } finally {
    poller.stop();
    process.off("unhandledRejection", onUnhandled);
  }
});
