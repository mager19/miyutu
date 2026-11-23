import assert from "node:assert";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, describe, beforeEach } from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { buildServer } from "./server.ts";
import { openDb } from "./db.ts";
import { addChannel } from "./store/channels.ts";
import { upsertFeedEntry } from "./store/videos.ts";
import { enqueue, markDone, markFailed } from "./store/jobs.ts";
import type { FeedEntry } from "./youtube/feed.ts";

function channelFeedXml(title: string, channelId: string, entries: FeedEntry[] = []): string {
  const entryXml = entries
    .map(
      (e) => `
    <entry>
      <id>yt:video:${e.videoId}</id>
      <yt:videoId>${e.videoId}</yt:videoId>
      <yt:channelId>${e.channelId}</yt:channelId>
      <title>${e.title}</title>
      <published>${e.publishedAt}</published>
      <link rel="alternate" href="https://www.youtube.com/watch?v=${e.videoId}"/>
      <media:group>
        <media:thumbnail url="${e.thumbnailUrl ?? ""}" width="120" height="90"/>
        <media:community>
          <media:statistics views="${e.views}"/>
        </media:community>
      </media:group>
    </entry>
  `,
    )
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
  <title>${title}</title>
  <link rel="self" href="https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}"/>
  ${entryXml}
</feed>`;
}

function channelPageHtml(channelId: string, title: string, thumbnailUrl?: string): string {
  const imageMeta = thumbnailUrl ? `<meta property="og:image" content="${thumbnailUrl}">` : "";
  return `<html><head>
    <link rel="canonical" href="https://www.youtube.com/channel/${channelId}">
    <meta property="og:title" content="${title}">
    ${imageMeta}
  </head><body></body></html>`;
}

function makeFetchText(responses: Record<string, string | Error> = {}) {
  return async (url: string): Promise<string> => {
    for (const [pattern, value] of Object.entries(responses)) {
      if (url === pattern || url.startsWith(pattern)) {
        if (value instanceof Error) throw value;
        return value;
      }
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
}

function makeApp(db: DatabaseSync, fetchTextResponses: Record<string, string | Error> = {}) {
  const publicDir = mkdtempSync(join(tmpdir(), "miyutu-server-test-"));
  writeFileSync(join(publicDir, "index.html"), "<html><script src=\"/app.js\"></script></html>");

  let kickCount = 0;
  let workerPaused: string | null = null;
  let workerCurrent: number | null = null;

  let refreshCalls = 0;
  let refreshResult: unknown = { channelsOk: 0, channelsFailed: 0, inboxQueued: 0 };
  let refreshShouldReject: Error | null = null;

  const app = buildServer({
    db,
    fetchText: makeFetchText(fetchTextResponses),
    poller: {
      refreshNow: () => {
        refreshCalls++;
        if (refreshShouldReject) return Promise.reject(refreshShouldReject);
        return Promise.resolve(refreshResult);
      },
    },
    worker: {
      status: () => ({ paused: workerPaused, current: workerCurrent }),
      kick: () => {
        kickCount++;
      },
    },
    now: () => new Date("2026-11-23T00:00:00Z"),
    publicDir,
  });

  return {
    app,
    publicDir,
    get kickCount() {
      return kickCount;
    },
    set workerStatus(status: { paused: string | null; current: number | null }) {
      workerPaused = status.paused;
      workerCurrent = status.current;
    },
    get refreshCalls() {
      return refreshCalls;
    },
    set refreshResult(value: unknown) {
      refreshResult = value;
      refreshShouldReject = null;
    },
    set refreshError(err: Error | null) {
      refreshShouldReject = err;
    },
  };
}

describe("buildServer", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = openDb(":memory:");
  });

  test("GET / serves static index.html", async () => {
    const harness = makeApp(db);
    const r = await harness.app.inject({ method: "GET", url: "/" });
    assert.equal(r.statusCode, 200);
    assert.match(r.body, /<script src="\/?app\.js"/);
  });

  test("POST /api/jobs rejects non-YouTube URLs", async () => {
    const harness = makeApp(db);
    const r = await harness.app.inject({
      method: "POST",
      url: "/api/jobs",
      payload: { url: "https://vimeo.com/1" },
    });
    assert.equal(r.statusCode, 400);
    assert.equal(r.json().error, "Not a YouTube video URL");
  });

  test("POST /api/jobs twice returns the same job (201 then 200) and kicks worker", async () => {
    const harness = makeApp(db);

    const first = await harness.app.inject({
      method: "POST",
      url: "/api/jobs",
      payload: { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", source: "panel" },
    });
    assert.equal(first.statusCode, 201);
    const job = first.json();
    assert.equal(job.videoId, "dQw4w9WgXcQ");

    const second = await harness.app.inject({
      method: "POST",
      url: "/api/jobs",
      payload: { url: "https://youtu.be/dQw4w9WgXcQ", source: "extension" },
    });
    assert.equal(second.statusCode, 200);
    assert.equal(second.json().id, job.id);

    assert.equal(harness.kickCount, 2);
  });

  test("PUT /api/settings is 403 from a LAN address", async () => {
    const harness = makeApp(db);
    const r = await harness.app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { featuredThreshold: 2 },
      remoteAddress: "192.168.1.20",
    });
    assert.equal(r.statusCode, 403);
    assert.equal(r.json().error, "Settings can only be changed from this Mac");
  });

  test("PUT /api/settings from loopback validates and rejects unknown keys", async () => {
    const harness = makeApp(db);

    const valid = await harness.app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { featuredThreshold: 2 },
      remoteAddress: "127.0.0.1",
    });
    assert.equal(valid.statusCode, 200);
    assert.equal(valid.json().featuredThreshold, 2);

    const markWatched = await harness.app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { markWatched: false },
      remoteAddress: "127.0.0.1",
    });
    assert.equal(markWatched.statusCode, 200);
    assert.equal(markWatched.json().markWatched, false);

    const invalid = await harness.app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { pollIntervalMinutes: 0 },
      remoteAddress: "127.0.0.1",
    });
    assert.equal(invalid.statusCode, 400);
    assert.match(invalid.json().error, /pollIntervalMinutes/);

    const unknown = await harness.app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { featuredThreshold: 2, notARealKey: true },
      remoteAddress: "127.0.0.1",
    });
    assert.equal(unknown.statusCode, 400);
    assert.match(unknown.json().error, /unknown setting keys/);
    assert.match(unknown.json().error, /notARealKey/);
  });

  test("CORS allows chrome-extension origins only", async () => {
    const harness = makeApp(db);

    const allowed = await harness.app.inject({
      method: "OPTIONS",
      url: "/api/jobs",
      headers: { origin: "chrome-extension://abc123" },
    });
    assert.equal(allowed.statusCode, 204);
    assert.equal(allowed.headers["access-control-allow-origin"], "chrome-extension://abc123");

    const blocked = await harness.app.inject({
      method: "OPTIONS",
      url: "/api/jobs",
      headers: { origin: "https://evil.com" },
    });
    assert.equal(blocked.statusCode, 204);
    assert.equal(blocked.headers["access-control-allow-origin"], undefined);
  });

  test("channels import counts added and skipped", async () => {
    const harness = makeApp(db);
    const csv = "Channel Id,Channel Url,Channel Title\nUCa,http://www.youtube.com/channel/UCa,Alpha\nUCa,http://www.youtube.com/channel/UCa,Alpha\nUCb,http://www.youtube.com/channel/UCb,Beta\n";

    const r = await harness.app.inject({
      method: "POST",
      url: "/api/channels/import",
      headers: { "content-type": "text/csv" },
      payload: csv,
    });
    assert.equal(r.statusCode, 200);
    assert.deepEqual(r.json(), { added: 2, skipped: 1 });
  });

  test("GET /api/videos featuredOnly and hideDownloaded filters", async () => {
    const harness = makeApp(db);
    const channelId = "UCchannel";
    addChannel(
      db,
      { id: channelId, title: "Channel", url: "https://www.youtube.com/channel/UCchannel", thumbnailUrl: null },
      new Date("2026-11-23T00:00:00Z"),
    );

    const base = new Date("2026-11-23T00:00:00Z").getTime();
    const day = 86_400_000;
    const peers: FeedEntry[] = [
      { videoId: "p1", channelId, title: "Peer 1", publishedAt: new Date(base - 10 * day).toISOString(), thumbnailUrl: null, views: 1_000, isShort: false },
      { videoId: "p2", channelId, title: "Peer 2", publishedAt: new Date(base - 10 * day).toISOString(), thumbnailUrl: null, views: 1_000, isShort: false },
      { videoId: "p3", channelId, title: "Peer 3", publishedAt: new Date(base - 10 * day).toISOString(), thumbnailUrl: null, views: 1_000, isShort: false },
    ];
    for (const e of peers) upsertFeedEntry(db, e, new Date("2026-11-23T00:00:00Z"));

    const featured: FeedEntry = {
      videoId: "hot",
      channelId,
      title: "Hot",
      publishedAt: new Date(base - 1 * day).toISOString(),
      thumbnailUrl: null,
      views: 600_000,
      isShort: false,
    };
    upsertFeedEntry(db, featured, new Date("2026-11-23T00:00:00Z"));

    const normal: FeedEntry = {
      videoId: "cold",
      channelId,
      title: "Cold",
      publishedAt: new Date(base - 1 * day).toISOString(),
      thumbnailUrl: null,
      views: 100,
      isShort: false,
    };
    upsertFeedEntry(db, normal, new Date("2026-11-23T00:00:00Z"));

    const { job: hotJob } = enqueue(
      db,
      { videoId: "hot", url: "https://youtu.be/hot", source: "panel" },
      new Date("2026-11-23T00:00:00Z"),
    );
    markDone(db, hotJob.id, "/Lib/Channel/Season 2026/Channel - 2026-11-22 - Hot [hot].mp4", new Date("2026-11-23T00:00:00Z"));

    const all = await harness.app.inject({ method: "GET", url: "/api/videos?days=30&includeShorts=true" });
    assert.equal(all.json().length, 5);

    const featuredOnly = await harness.app.inject({ method: "GET", url: "/api/videos?days=30&featuredOnly=true&includeShorts=true" });
    assert.equal(featuredOnly.json().length, 1);
    assert.equal(featuredOnly.json()[0].id, "hot");

    const hideDownloaded = await harness.app.inject({ method: "GET", url: "/api/videos?days=30&hideDownloaded=true&includeShorts=true" });
    const ids = hideDownloaded.json().map((v: { id: string }) => v.id);
    assert.ok(!ids.includes("hot"));
  });

  test("POST /api/jobs/:id/retry 404 and 400 cases", async () => {
    const harness = makeApp(db);
    const { job } = enqueue(db, { videoId: "v1", url: "https://youtu.be/v1", source: "panel" }, new Date("2026-11-23T00:00:00Z"));

    const notFailed = await harness.app.inject({ method: "POST", url: `/api/jobs/${job.id}/retry` });
    assert.equal(notFailed.statusCode, 400);
    assert.match(notFailed.json().error, /only failed jobs/);

    const missing = await harness.app.inject({ method: "POST", url: "/api/jobs/999/retry" });
    assert.equal(missing.statusCode, 404);
    assert.match(missing.json().error, /not found/);

    markFailed(db, job.id, "network error", new Date("2026-11-23T00:00:00Z"));
    const retried = await harness.app.inject({ method: "POST", url: `/api/jobs/${job.id}/retry` });
    assert.equal(retried.statusCode, 200);
    assert.equal(retried.json().status, "pending");
  });

  test("POST /api/refresh returns result and 500 on poller rejection", async () => {
    const harness = makeApp(db);
    harness.refreshResult = { channelsOk: 3, channelsFailed: 1, inboxQueued: 2 };

    const ok = await harness.app.inject({ method: "POST", url: "/api/refresh" });
    assert.equal(ok.statusCode, 200);
    assert.deepEqual(ok.json(), { channelsOk: 3, channelsFailed: 1, inboxQueued: 2 });

    harness.refreshError = new Error("database is locked");
    const fail = await harness.app.inject({ method: "POST", url: "/api/refresh" });
    assert.equal(fail.statusCode, 500);
    assert.equal(fail.json().error, "database is locked");
  });

  test("POST /api/channels resolves handle URL and triggers refresh", async () => {
    const channelId = "UCabc";
    const url = "https://www.youtube.com/@testchannel";
    const harness = makeApp(db, {
      [url]: channelPageHtml(channelId, "Test Channel", "https://example.com/thumb.jpg"),
    });

    const r = await harness.app.inject({ method: "POST", url: "/api/channels", payload: { url } });
    assert.equal(r.statusCode, 201);
    assert.equal(r.json().id, channelId);
    assert.equal(harness.refreshCalls, 1);
  });

  test("POST /api/channels resolves video URL via oEmbed", async () => {
    const channelId = "UCvideo";
    const videoUrl = "https://www.youtube.com/watch?v=xyz";
    const authorUrl = `https://www.youtube.com/channel/${channelId}`;
    const harness = makeApp(db, {
      [`https://www.youtube.com/oembed?url=${encodeURIComponent(videoUrl)}&format=json`]: JSON.stringify({
        title: "Video Title",
        author_name: "Channel From Video",
        author_url: authorUrl,
      }),
      [authorUrl]: channelPageHtml(channelId, "Channel From Video"),
    });

    const r = await harness.app.inject({ method: "POST", url: "/api/channels", payload: { url: videoUrl } });
    assert.equal(r.statusCode, 201);
    assert.equal(r.json().id, channelId);
  });

  test("POST /api/channels resolves /channel/UC URL", async () => {
    const channelId = "UCdirect";
    const harness = makeApp(db, {
      [`https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`]: channelFeedXml("Direct Channel", channelId),
      [`https://www.youtube.com/channel/${channelId}`]: channelPageHtml(channelId, "Direct Channel", "https://example.com/direct.jpg"),
    });

    const r = await harness.app.inject({
      method: "POST",
      url: "/api/channels",
      payload: { url: `https://www.youtube.com/channel/${channelId}` },
    });
    assert.equal(r.statusCode, 201);
    assert.equal(r.json().id, channelId);
    assert.equal(r.json().title, "Direct Channel");
  });

  test("POST /api/channels swallows background refresh rejection", async () => {
    const channelId = "UCswallow";
    const harness = makeApp(db, {
      [`https://www.youtube.com/channel/${channelId}`]: channelPageHtml(channelId, "Swallow"),
    });
    harness.refreshError = new Error("refresh failed");

    const r = await harness.app.inject({
      method: "POST",
      url: "/api/channels",
      payload: { url: `https://www.youtube.com/channel/${channelId}` },
    });
    assert.equal(r.statusCode, 201);
  });

  test("PATCH /api/channels/:id and DELETE /api/channels/:id", async () => {
    const harness = makeApp(db);
    const channelId = "UCpatch";
    addChannel(
      db,
      { id: channelId, title: "Patch", url: "https://www.youtube.com/channel/UCpatch", thumbnailUrl: null },
      new Date("2026-11-23T00:00:00Z"),
    );

    const patched = await harness.app.inject({
      method: "PATCH",
      url: `/api/channels/${channelId}`,
      payload: { active: false },
    });
    assert.equal(patched.statusCode, 200);
    assert.equal(patched.json().active, false);

    const removed = await harness.app.inject({ method: "DELETE", url: `/api/channels/${channelId}` });
    assert.equal(removed.statusCode, 204);
  });

  test("GET /api/status", async () => {
    const harness = makeApp(db);
    harness.workerStatus = { paused: "library root not set", current: null };

    const r = await harness.app.inject({ method: "GET", url: "/api/status" });
    assert.equal(r.statusCode, 200);
    assert.equal(r.json().downloadsPaused, "library root not set");
    assert.equal(r.json().currentJobId, null);
    assert.equal(r.json().pendingCount, 0);
  });
});
