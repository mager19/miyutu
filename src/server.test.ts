import assert from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, describe, beforeEach } from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { buildServer } from "./server.ts";
import { openDb } from "./db.ts";
import { addChannel } from "./store/channels.ts";
import { upsertFeedEntry } from "./store/videos.ts";
import { enqueue, markDone, markFailed } from "./store/jobs.ts";
import { setVideoTags } from "./store/video-tags.ts";
import { setVideoDetails } from "./store/video-details.ts";
import { insertSuggestions, type SearchResult } from "./store/suggestions.ts";
import { activateQuery, ensureFeedTopic } from "./store/topics.ts";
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
  const savedPosterAsset = join(publicDir, "guardados-poster.jpg");
  writeFileSync(savedPosterAsset, "poster");

  let kickCount = 0;
  let workerPaused: string | null = null;
  let workerCurrent: number | null = null;

  let refreshCalls = 0;
  let refreshResult: unknown = { channelsOk: 0, channelsFailed: 0, inboxQueued: 0 };
  let refreshShouldReject: Error | null = null;

  const seededIds: number[] = [];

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
    savedPosterAsset,
    suggestions: {
      seed: (id: number) => {
        seededIds.push(id);
      },
    },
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
    get seededIds() {
      return seededIds;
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

  test("GET /api/jobs flags done jobs whose file was deleted from disk", async () => {
    const harness = makeApp(db);
    const t = new Date("2026-11-23T00:00:00Z");
    const dir = mkdtempSync(join(tmpdir(), "miyutu-jobs-"));
    try {
      const kept = join(dir, "C - 2026-11-20 - Kept [k1].mp4");
      writeFileSync(kept, "x");
      const keptJob = enqueue(db, { videoId: "k1", url: "https://youtu.be/k1", source: "panel" }, t).job;
      const goneJob = enqueue(db, { videoId: "g1", url: "https://youtu.be/g1", source: "panel" }, t).job;
      const pendingJob = enqueue(db, { videoId: "p1", url: "https://youtu.be/p1", source: "panel" }, t).job;
      markDone(db, keptJob.id, kept, t);
      markDone(db, goneJob.id, join(dir, "C - 2026-11-19 - Gone [g1].mp4"), t);

      const jobs = (await harness.app.inject({ method: "GET", url: "/api/jobs" })).json() as Array<{
        id: number;
        fileMissing: boolean;
        publishedAt: string | null;
      }>;
      const byId = new Map(jobs.map((j) => [j.id, j]));
      assert.equal(byId.get(keptJob.id)?.fileMissing, false);
      assert.equal(byId.get(keptJob.id)?.publishedAt, "2026-11-20");
      assert.equal(byId.get(goneJob.id)?.fileMissing, true);
      assert.equal(byId.get(pendingJob.id)?.fileMissing, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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

  test("DELETE /api/jobs/:id/file deletes a downloaded video for good and keeps the job row", async () => {
    const harness = makeApp(db);
    const libraryRoot = mkdtempSync(join(tmpdir(), "miyutu-lib-"));
    try {
      const put = await harness.app.inject({
        method: "PUT",
        url: "/api/settings",
        payload: { libraryRoot },
        remoteAddress: "127.0.0.1",
      });
      assert.equal(put.statusCode, 200);

      const season = join(libraryRoot, "Chan", "Season 2026");
      mkdirSync(season, { recursive: true });
      const video = join(season, "Chan - 2026-11-20 - T [del1].mp4");
      const thumb = join(season, "Chan - 2026-11-20 - T [del1].jpg");
      writeFileSync(video, "video");
      writeFileSync(thumb, "thumb");
      const t = new Date("2026-11-23T00:00:00Z");
      const { job } = enqueue(db, { videoId: "del1", url: "https://youtu.be/del1", source: "panel" }, t);
      markDone(db, job.id, video, t);

      const remote = await harness.app.inject({
        method: "DELETE",
        url: `/api/jobs/${job.id}/file`,
        remoteAddress: "192.168.1.50",
      });
      assert.equal(remote.statusCode, 403);
      assert.ok(existsSync(video), "a request from another device deletes nothing");

      const ok = await harness.app.inject({
        method: "DELETE",
        url: `/api/jobs/${job.id}/file`,
        remoteAddress: "127.0.0.1",
      });
      assert.equal(ok.statusCode, 200);
      assert.deepEqual(ok.json(), { ok: true });
      assert.ok(!existsSync(video));
      assert.ok(!existsSync(thumb));

      const listed = (await harness.app.inject({ method: "GET", url: "/api/jobs" })).json() as Array<{
        id: number;
        fileMissing: boolean;
      }>;
      assert.equal(listed.find((j) => j.id === job.id)?.fileMissing, true, "the row stays so it is never re-downloaded");

      const again = await harness.app.inject({
        method: "DELETE",
        url: `/api/jobs/${job.id}/file`,
        remoteAddress: "127.0.0.1",
      });
      assert.equal(again.statusCode, 200, "deleting an already deleted file is a no-op");
    } finally {
      rmSync(libraryRoot, { recursive: true, force: true });
    }
  });

  test("DELETE /api/jobs/:id/file refuses unknown, unfinished, saved and out-of-library jobs", async () => {
    const harness = makeApp(db);
    const libraryRoot = mkdtempSync(join(tmpdir(), "miyutu-lib-"));
    const outside = mkdtempSync(join(tmpdir(), "miyutu-outside-"));
    try {
      await harness.app.inject({ method: "PUT", url: "/api/settings", payload: { libraryRoot }, remoteAddress: "127.0.0.1" });
      const t = new Date("2026-11-23T00:00:00Z");
      const del = (id: number | string) =>
        harness.app.inject({ method: "DELETE", url: `/api/jobs/${id}/file`, remoteAddress: "127.0.0.1" });

      assert.equal((await del(999)).statusCode, 404);
      assert.equal((await del("abc")).statusCode, 404);

      const pending = enqueue(db, { videoId: "p9", url: "https://youtu.be/p9", source: "panel" }, t).job;
      const notDone = await del(pending.id);
      assert.equal(notDone.statusCode, 400);
      assert.match(notDone.json().error, /not downloaded/);

      const savedDir = join(libraryRoot, "Guardados", "Chan");
      mkdirSync(savedDir, { recursive: true });
      const savedVideo = join(savedDir, "Chan - 2026-11-20 - S [s9].mp4");
      writeFileSync(savedVideo, "video");
      const savedJob = enqueue(db, { videoId: "s9", url: "https://youtu.be/s9", source: "panel" }, t).job;
      markDone(db, savedJob.id, savedVideo, t);
      const saved = await del(savedJob.id);
      assert.equal(saved.statusCode, 409);
      assert.match(saved.json().error, /video is saved/);
      assert.ok(existsSync(savedVideo));

      const strayVideo = join(outside, "Stray [o9].mp4");
      writeFileSync(strayVideo, "video");
      const strayJob = enqueue(db, { videoId: "o9", url: "https://youtu.be/o9", source: "panel" }, t).job;
      markDone(db, strayJob.id, strayVideo, t);
      const stray = await del(strayJob.id);
      assert.equal(stray.statusCode, 400);
      assert.match(stray.json().error, /outside the library/);
      assert.ok(existsSync(strayVideo));
    } finally {
      rmSync(libraryRoot, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("POST /api/saved saves a done job and GET /api/jobs shows savedId", async () => {
    const harness = makeApp(db);
    const libraryRoot = mkdtempSync(join(tmpdir(), "miyutu-lib-"));

    const settings = await harness.app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { libraryRoot },
      remoteAddress: "127.0.0.1",
    });
    assert.equal(settings.statusCode, 200);

    const channelDir = join(libraryRoot, "Jay E ｜ RoboNuggets", "Season 2026");
    mkdirSync(channelDir, { recursive: true });
    const originalPath = join(channelDir, "Jay E ｜ RoboNuggets - 2026-11-20 - T [abc].mp4");
    writeFileSync(originalPath, "video");
    const originalThumb = join(channelDir, "Jay E ｜ RoboNuggets - 2026-11-20 - T [abc].jpg");
    writeFileSync(originalThumb, "thumb");

    const { job } = enqueue(
      db,
      { videoId: "abc123", url: "https://youtu.be/abc123", source: "panel" },
      new Date("2026-11-23T00:00:00Z"),
    );
    markDone(db, job.id, originalPath, new Date("2026-11-23T00:00:00Z"));

    const save = await harness.app.inject({
      method: "POST",
      url: "/api/saved",
      payload: { jobId: job.id, tags: ["Recetas", "recetas"], comment: "Great" },
      remoteAddress: "127.0.0.1",
    });
    assert.equal(save.statusCode, 201);
    const saved = save.json().saved;
    assert.equal(saved.jobId, job.id);
    assert.deepEqual(saved.tags, ["recetas"]);
    assert.equal(saved.comment, "Great");

    const targetDir = join(libraryRoot, "Guardados", "Jay E ｜ RoboNuggets");
    const targetPath = join(targetDir, "Jay E ｜ RoboNuggets - 2026-11-20 - T [abc].mp4");
    const targetThumb = join(targetDir, "Jay E ｜ RoboNuggets - 2026-11-20 - T [abc].jpg");
    assert.ok(existsSync(targetPath));
    assert.ok(existsSync(targetThumb));
    assert.ok(!existsSync(originalPath));
    assert.ok(!existsSync(originalThumb));

    const jobs = await harness.app.inject({ method: "GET", url: "/api/jobs" });
    const item = jobs.json().find((j: { id: number }) => j.id === job.id);
    assert.equal(item.savedId, saved.id);
    assert.equal(item.filePath, targetPath);

    const list = await harness.app.inject({ method: "GET", url: "/api/saved" });
    assert.equal(list.json().saved.length, 1);
    assert.equal(list.json().saved[0].fileExists, true);

    rmSync(libraryRoot, { recursive: true, force: true });
  });

  test("POST /api/saved twice for the same job returns 409 already saved", async () => {
    const harness = makeApp(db);
    const libraryRoot = mkdtempSync(join(tmpdir(), "miyutu-lib-"));

    await harness.app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { libraryRoot },
      remoteAddress: "127.0.0.1",
    });

    const channelDir = join(libraryRoot, "Channel", "Season 2026");
    mkdirSync(channelDir, { recursive: true });
    const originalPath = join(channelDir, "video.mp4");
    writeFileSync(originalPath, "video");

    const { job } = enqueue(
      db,
      { videoId: "v1", url: "https://youtu.be/v1", source: "panel" },
      new Date("2026-11-23T00:00:00Z"),
    );
    markDone(db, job.id, originalPath, new Date("2026-11-23T00:00:00Z"));

    const first = await harness.app.inject({
      method: "POST",
      url: "/api/saved",
      payload: { jobId: job.id },
      remoteAddress: "127.0.0.1",
    });
    assert.equal(first.statusCode, 201);

    const second = await harness.app.inject({
      method: "POST",
      url: "/api/saved",
      payload: { jobId: job.id },
      remoteAddress: "127.0.0.1",
    });
    assert.equal(second.statusCode, 409);
    assert.equal(second.json().error, "already saved");

    const targetPath = join(libraryRoot, "Guardados", "Channel", "video.mp4");
    assert.ok(existsSync(targetPath));
    assert.ok(!existsSync(originalPath));

    rmSync(libraryRoot, { recursive: true, force: true });
  });

  test("POST /api/saved with missing file returns 404 file not found", async () => {
    const harness = makeApp(db);
    const libraryRoot = mkdtempSync(join(tmpdir(), "miyutu-lib-"));

    await harness.app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { libraryRoot },
      remoteAddress: "127.0.0.1",
    });

    const channelDir = join(libraryRoot, "Channel", "Season 2026");
    mkdirSync(channelDir, { recursive: true });
    const originalPath = join(channelDir, "video.mp4");
    writeFileSync(originalPath, "video");

    const { job } = enqueue(
      db,
      { videoId: "v2", url: "https://youtu.be/v2", source: "panel" },
      new Date("2026-11-23T00:00:00Z"),
    );
    markDone(db, job.id, originalPath, new Date("2026-11-23T00:00:00Z"));
    rmSync(originalPath, { force: true });

    const r = await harness.app.inject({
      method: "POST",
      url: "/api/saved",
      payload: { jobId: job.id },
      remoteAddress: "127.0.0.1",
    });
    assert.equal(r.statusCode, 404);
    assert.equal(r.json().error, "file not found");

    rmSync(libraryRoot, { recursive: true, force: true });
  });

  test("POST /api/saved from a LAN address returns 403 forbidden", async () => {
    const harness = makeApp(db);
    const libraryRoot = mkdtempSync(join(tmpdir(), "miyutu-lib-"));

    await harness.app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { libraryRoot },
      remoteAddress: "127.0.0.1",
    });

    const channelDir = join(libraryRoot, "Channel", "Season 2026");
    mkdirSync(channelDir, { recursive: true });
    const originalPath = join(channelDir, "video.mp4");
    writeFileSync(originalPath, "video");

    const { job } = enqueue(
      db,
      { videoId: "v3", url: "https://youtu.be/v3", source: "panel" },
      new Date("2026-11-23T00:00:00Z"),
    );
    markDone(db, job.id, originalPath, new Date("2026-11-23T00:00:00Z"));

    const r = await harness.app.inject({
      method: "POST",
      url: "/api/saved",
      payload: { jobId: job.id },
      remoteAddress: "192.168.1.5",
    });
    assert.equal(r.statusCode, 403);
    assert.equal(r.json().error, "forbidden");

    rmSync(libraryRoot, { recursive: true, force: true });
  });

  test("PATCH /api/saved normalizes tags and GET /api/tags lists them", async () => {
    const harness = makeApp(db);
    const libraryRoot = mkdtempSync(join(tmpdir(), "miyutu-lib-"));

    await harness.app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { libraryRoot },
      remoteAddress: "127.0.0.1",
    });

    const channelDir = join(libraryRoot, "Channel", "Season 2026");
    mkdirSync(channelDir, { recursive: true });
    const originalPath = join(channelDir, "video.mp4");
    writeFileSync(originalPath, "video");

    const { job } = enqueue(
      db,
      { videoId: "v4", url: "https://youtu.be/v4", source: "panel" },
      new Date("2026-11-23T00:00:00Z"),
    );
    markDone(db, job.id, originalPath, new Date("2026-11-23T00:00:00Z"));

    const save = await harness.app.inject({
      method: "POST",
      url: "/api/saved",
      payload: { jobId: job.id, tags: ["old"] },
      remoteAddress: "127.0.0.1",
    });
    const savedId = save.json().saved.id;

    const patch = await harness.app.inject({
      method: "PATCH",
      url: `/api/saved/${savedId}`,
      payload: { tags: ["  VEGAN  ", "vegan"], comment: "updated" },
      remoteAddress: "127.0.0.1",
    });
    assert.equal(patch.statusCode, 200);
    assert.deepEqual(patch.json().saved.tags, ["vegan"]);
    assert.equal(patch.json().saved.comment, "updated");

    const tags = await harness.app.inject({ method: "GET", url: "/api/tags" });
    assert.deepEqual(tags.json().tags, ["vegan"]);

    rmSync(libraryRoot, { recursive: true, force: true });
  });

  test("DELETE /api/saved moves the file back and removes the record", async () => {
    const harness = makeApp(db);
    const libraryRoot = mkdtempSync(join(tmpdir(), "miyutu-lib-"));

    await harness.app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { libraryRoot },
      remoteAddress: "127.0.0.1",
    });

    const channelDir = join(libraryRoot, "Channel", "Season 2026");
    mkdirSync(channelDir, { recursive: true });
    const originalPath = join(channelDir, "video.mp4");
    writeFileSync(originalPath, "video");

    const { job } = enqueue(
      db,
      { videoId: "v5", url: "https://youtu.be/v5", source: "panel" },
      new Date("2026-11-23T00:00:00Z"),
    );
    markDone(db, job.id, originalPath, new Date("2026-11-23T00:00:00Z"));

    const save = await harness.app.inject({
      method: "POST",
      url: "/api/saved",
      payload: { jobId: job.id },
      remoteAddress: "127.0.0.1",
    });
    const savedId = save.json().saved.id;
    const targetPath = save.json().saved.filePath;

    const del = await harness.app.inject({
      method: "DELETE",
      url: `/api/saved/${savedId}`,
      remoteAddress: "127.0.0.1",
    });
    assert.equal(del.statusCode, 200);
    assert.equal(del.json().ok, true);

    assert.ok(existsSync(originalPath));
    assert.ok(!existsSync(targetPath));

    const list = await harness.app.inject({ method: "GET", url: "/api/saved" });
    assert.equal(list.json().saved.length, 0);

    const jobs = await harness.app.inject({ method: "GET", url: "/api/jobs" });
    const item = jobs.json().find((j: { id: number }) => j.id === job.id);
    assert.equal(item.savedId, null);
    assert.equal(item.filePath, originalPath);

    rmSync(libraryRoot, { recursive: true, force: true });
  });

  test("DELETE /api/saved after the saved file is deleted by hand removes the record", async () => {
    const harness = makeApp(db);
    const libraryRoot = mkdtempSync(join(tmpdir(), "miyutu-lib-"));

    await harness.app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { libraryRoot },
      remoteAddress: "127.0.0.1",
    });

    const channelDir = join(libraryRoot, "Channel", "Season 2026");
    mkdirSync(channelDir, { recursive: true });
    const originalPath = join(channelDir, "video.mp4");
    writeFileSync(originalPath, "video");

    const { job } = enqueue(
      db,
      { videoId: "v6", url: "https://youtu.be/v6", source: "panel" },
      new Date("2026-11-23T00:00:00Z"),
    );
    markDone(db, job.id, originalPath, new Date("2026-11-23T00:00:00Z"));

    const save = await harness.app.inject({
      method: "POST",
      url: "/api/saved",
      payload: { jobId: job.id },
      remoteAddress: "127.0.0.1",
    });
    const savedId = save.json().saved.id;
    const targetPath = save.json().saved.filePath;
    rmSync(targetPath, { force: true });

    const del = await harness.app.inject({
      method: "DELETE",
      url: `/api/saved/${savedId}`,
      remoteAddress: "127.0.0.1",
    });
    assert.equal(del.statusCode, 200);

    const list = await harness.app.inject({ method: "GET", url: "/api/saved" });
    assert.equal(list.json().saved.length, 0);

    rmSync(libraryRoot, { recursive: true, force: true });
  });

  test("DELETE /api/saved when original path is occupied returns 409", async () => {
    const harness = makeApp(db);
    const libraryRoot = mkdtempSync(join(tmpdir(), "miyutu-lib-"));

    await harness.app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { libraryRoot },
      remoteAddress: "127.0.0.1",
    });

    const channelDir = join(libraryRoot, "Channel", "Season 2026");
    mkdirSync(channelDir, { recursive: true });
    const originalPath = join(channelDir, "video.mp4");
    writeFileSync(originalPath, "video");

    const { job } = enqueue(
      db,
      { videoId: "v7", url: "https://youtu.be/v7", source: "panel" },
      new Date("2026-11-23T00:00:00Z"),
    );
    markDone(db, job.id, originalPath, new Date("2026-11-23T00:00:00Z"));

    const save = await harness.app.inject({
      method: "POST",
      url: "/api/saved",
      payload: { jobId: job.id },
      remoteAddress: "127.0.0.1",
    });
    const savedId = save.json().saved.id;
    const targetPath = save.json().saved.filePath;

    writeFileSync(originalPath, "occupied");

    const del = await harness.app.inject({
      method: "DELETE",
      url: `/api/saved/${savedId}`,
      remoteAddress: "127.0.0.1",
    });
    assert.equal(del.statusCode, 409);
    assert.equal(del.json().error, "original path occupied");
    assert.ok(existsSync(targetPath));

    const list = await harness.app.inject({ method: "GET", url: "/api/saved" });
    assert.equal(list.json().saved.length, 1);

    rmSync(libraryRoot, { recursive: true, force: true });
  });

  test("GET /api/saved reports fileExists false after the saved file is deleted by hand and DELETE removes the record", async () => {
    const harness = makeApp(db);
    const libraryRoot = mkdtempSync(join(tmpdir(), "miyutu-lib-"));

    await harness.app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { libraryRoot },
      remoteAddress: "127.0.0.1",
    });

    const channelDir = join(libraryRoot, "Channel", "Season 2026");
    mkdirSync(channelDir, { recursive: true });
    const originalPath = join(channelDir, "video.mp4");
    writeFileSync(originalPath, "video");

    const { job } = enqueue(
      db,
      { videoId: "v8", url: "https://youtu.be/v8", source: "panel" },
      new Date("2026-11-23T00:00:00Z"),
    );
    markDone(db, job.id, originalPath, new Date("2026-11-23T00:00:00Z"));

    const save = await harness.app.inject({
      method: "POST",
      url: "/api/saved",
      payload: { jobId: job.id },
      remoteAddress: "127.0.0.1",
    });
    const savedId = save.json().saved.id;
    const targetPath = save.json().saved.filePath;
    rmSync(targetPath, { force: true });

    const list = await harness.app.inject({ method: "GET", url: "/api/saved" });
    assert.equal(list.statusCode, 200);
    assert.equal(list.json().saved.length, 1);
    assert.equal(list.json().saved[0].fileExists, false);

    const del = await harness.app.inject({
      method: "DELETE",
      url: `/api/saved/${savedId}`,
      remoteAddress: "127.0.0.1",
    });
    assert.equal(del.statusCode, 200);
    assert.equal(del.json().ok, true);

    const after = await harness.app.inject({ method: "GET", url: "/api/saved" });
    assert.equal(after.json().saved.length, 0);

    rmSync(libraryRoot, { recursive: true, force: true });
  });

  test("POST /api/saved with invalid jobId returns 400 and does not move the file", async () => {
    const harness = makeApp(db);
    const libraryRoot = mkdtempSync(join(tmpdir(), "miyutu-lib-"));

    await harness.app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { libraryRoot },
      remoteAddress: "127.0.0.1",
    });

    const channelDir = join(libraryRoot, "Channel", "Season 2026");
    mkdirSync(channelDir, { recursive: true });
    const originalPath = join(channelDir, "video.mp4");
    writeFileSync(originalPath, "video");

    const { job } = enqueue(
      db,
      { videoId: "v11", url: "https://youtu.be/v11", source: "panel" },
      new Date("2026-11-23T00:00:00Z"),
    );
    markDone(db, job.id, originalPath, new Date("2026-11-23T00:00:00Z"));

    const r = await harness.app.inject({
      method: "POST",
      url: "/api/saved",
      payload: { jobId: 0 },
      remoteAddress: "127.0.0.1",
    });
    assert.equal(r.statusCode, 400);
    assert.equal(r.json().error, "invalid jobId");
    assert.ok(existsSync(originalPath));
    assert.ok(!existsSync(join(libraryRoot, "Guardados", "Channel", "video.mp4")));

    rmSync(libraryRoot, { recursive: true, force: true });
  });

  test("POST /api/saved with invalid tags returns 400 and does not move the file", async () => {
    const harness = makeApp(db);
    const libraryRoot = mkdtempSync(join(tmpdir(), "miyutu-lib-"));

    await harness.app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { libraryRoot },
      remoteAddress: "127.0.0.1",
    });

    const channelDir = join(libraryRoot, "Channel", "Season 2026");
    mkdirSync(channelDir, { recursive: true });
    const originalPath = join(channelDir, "video.mp4");
    writeFileSync(originalPath, "video");

    const { job } = enqueue(
      db,
      { videoId: "v12", url: "https://youtu.be/v12", source: "panel" },
      new Date("2026-11-23T00:00:00Z"),
    );
    markDone(db, job.id, originalPath, new Date("2026-11-23T00:00:00Z"));

    const r = await harness.app.inject({
      method: "POST",
      url: "/api/saved",
      payload: { jobId: job.id, tags: ["ok", 123] },
      remoteAddress: "127.0.0.1",
    });
    assert.equal(r.statusCode, 400);
    assert.equal(r.json().error, "invalid tags");
    assert.ok(existsSync(originalPath));
    assert.ok(!existsSync(join(libraryRoot, "Guardados", "Channel", "video.mp4")));

    rmSync(libraryRoot, { recursive: true, force: true });
  });

  test("POST /api/saved with invalid comment returns 400 and does not move the file", async () => {
    const harness = makeApp(db);
    const libraryRoot = mkdtempSync(join(tmpdir(), "miyutu-lib-"));

    await harness.app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { libraryRoot },
      remoteAddress: "127.0.0.1",
    });

    const channelDir = join(libraryRoot, "Channel", "Season 2026");
    mkdirSync(channelDir, { recursive: true });
    const originalPath = join(channelDir, "video.mp4");
    writeFileSync(originalPath, "video");

    const { job } = enqueue(
      db,
      { videoId: "v13", url: "https://youtu.be/v13", source: "panel" },
      new Date("2026-11-23T00:00:00Z"),
    );
    markDone(db, job.id, originalPath, new Date("2026-11-23T00:00:00Z"));

    const r = await harness.app.inject({
      method: "POST",
      url: "/api/saved",
      payload: { jobId: job.id, comment: "x".repeat(5001) },
      remoteAddress: "127.0.0.1",
    });
    assert.equal(r.statusCode, 400);
    assert.equal(r.json().error, "invalid comment");
    assert.ok(existsSync(originalPath));
    assert.ok(!existsSync(join(libraryRoot, "Guardados", "Channel", "video.mp4")));

    rmSync(libraryRoot, { recursive: true, force: true });
  });

  test("PATCH /api/saved from a LAN address returns 403", async () => {
    const harness = makeApp(db);
    const libraryRoot = mkdtempSync(join(tmpdir(), "miyutu-lib-"));

    await harness.app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { libraryRoot },
      remoteAddress: "127.0.0.1",
    });

    const channelDir = join(libraryRoot, "Channel", "Season 2026");
    mkdirSync(channelDir, { recursive: true });
    const originalPath = join(channelDir, "video.mp4");
    writeFileSync(originalPath, "video");

    const { job } = enqueue(
      db,
      { videoId: "v9", url: "https://youtu.be/v9", source: "panel" },
      new Date("2026-11-23T00:00:00Z"),
    );
    markDone(db, job.id, originalPath, new Date("2026-11-23T00:00:00Z"));

    const save = await harness.app.inject({
      method: "POST",
      url: "/api/saved",
      payload: { jobId: job.id },
      remoteAddress: "127.0.0.1",
    });
    const savedId = save.json().saved.id;

    const r = await harness.app.inject({
      method: "PATCH",
      url: `/api/saved/${savedId}`,
      payload: { comment: "x" },
      remoteAddress: "192.168.1.5",
    });
    assert.equal(r.statusCode, 403);
    assert.equal(r.json().error, "forbidden");

    rmSync(libraryRoot, { recursive: true, force: true });
  });

  test("DELETE /api/saved from a LAN address returns 403", async () => {
    const harness = makeApp(db);
    const libraryRoot = mkdtempSync(join(tmpdir(), "miyutu-lib-"));

    await harness.app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { libraryRoot },
      remoteAddress: "127.0.0.1",
    });

    const channelDir = join(libraryRoot, "Channel", "Season 2026");
    mkdirSync(channelDir, { recursive: true });
    const originalPath = join(channelDir, "video.mp4");
    writeFileSync(originalPath, "video");

    const { job } = enqueue(
      db,
      { videoId: "v10", url: "https://youtu.be/v10", source: "panel" },
      new Date("2026-11-23T00:00:00Z"),
    );
    markDone(db, job.id, originalPath, new Date("2026-11-23T00:00:00Z"));

    const save = await harness.app.inject({
      method: "POST",
      url: "/api/saved",
      payload: { jobId: job.id },
      remoteAddress: "127.0.0.1",
    });
    const savedId = save.json().saved.id;

    const r = await harness.app.inject({
      method: "DELETE",
      url: `/api/saved/${savedId}`,
      remoteAddress: "192.168.1.5",
    });
    assert.equal(r.statusCode, 403);
    assert.equal(r.json().error, "forbidden");

    rmSync(libraryRoot, { recursive: true, force: true });
  });

  test("PATCH /api/saved with a non-numeric id returns 404", async () => {
    const harness = makeApp(db);
    const r = await harness.app.inject({
      method: "PATCH",
      url: "/api/saved/abc",
      payload: { comment: "x" },
      remoteAddress: "127.0.0.1",
    });
    assert.equal(r.statusCode, 404);
    assert.equal(r.json().error, "not found");
  });

  test("DELETE /api/saved with a non-numeric id returns 404", async () => {
    const harness = makeApp(db);
    const r = await harness.app.inject({
      method: "DELETE",
      url: "/api/saved/abc",
      remoteAddress: "127.0.0.1",
    });
    assert.equal(r.statusCode, 404);
    assert.equal(r.json().error, "not found");
  });
});

describe("media and playback routes", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = openDb(":memory:");
  });

  function makeDoneJobWithFile(harness: ReturnType<typeof makeApp>, content: Buffer) {
    const libraryRoot = mkdtempSync(join(tmpdir(), "miyutu-media-"));
    const channelDir = join(libraryRoot, "Jay E ｜ RoboNuggets", "Season 2026");
    mkdirSync(channelDir, { recursive: true });
    const filePath = join(channelDir, "Jay E ｜ RoboNuggets - 2026-11-20 - Question？ [abc].mp4");
    writeFileSync(filePath, content);

    const { job } = enqueue(
      db,
      { videoId: "abc", url: "https://youtu.be/abc", source: "panel" },
      new Date("2026-11-23T00:00:00Z"),
    );
    markDone(db, job.id, filePath, new Date("2026-11-23T00:00:00Z"));

    return { job, filePath, libraryRoot };
  }

  test("GET /api/jobs/:id returns playback, resumeAt, saved and fileExists", async () => {
    const harness = makeApp(db);
    const libraryRoot = mkdtempSync(join(tmpdir(), "miyutu-detail-"));
    const channelDir = join(libraryRoot, "Channel", "Season 2026");
    mkdirSync(channelDir, { recursive: true });
    const filePath = join(channelDir, "video.mp4");
    writeFileSync(filePath, "video");

    const { job } = enqueue(
      db,
      { videoId: "detail", url: "https://youtu.be/detail", source: "panel" },
      new Date("2026-11-23T00:00:00Z"),
    );
    markDone(db, job.id, filePath, new Date("2026-11-23T00:00:00Z"));

    const r = await harness.app.inject({ method: "GET", url: `/api/jobs/${job.id}` });
    assert.equal(r.statusCode, 200);
    const body = r.json();
    assert.equal(body.job.id, job.id);
    assert.equal(body.job.playback, null);
    assert.equal(body.job.resumeAt, 0);
    assert.equal(body.job.saved, null);
    assert.equal(body.job.fileExists, true);

    const notFound = await harness.app.inject({ method: "GET", url: "/api/jobs/999" });
    assert.equal(notFound.statusCode, 404);
    assert.equal(notFound.json().error, "not found");

    const badId = await harness.app.inject({ method: "GET", url: "/api/jobs/abc" });
    assert.equal(badId.statusCode, 404);
    assert.equal(badId.json().error, "not found");

    rmSync(libraryRoot, { recursive: true, force: true });
  });

  test("GET /api/jobs/:id returns the stored details of the video", async () => {
    const harness = makeApp(db);
    const t = new Date("2026-11-23T00:00:00Z");
    const { job } = enqueue(
      db,
      { videoId: "details", url: "https://youtu.be/details", source: "panel" },
      t,
    );

    const stored = {
      description: "Intro\n00:05 Chapter one with a \"quote\"",
      chapters: [
        { start: 5, end: 70, title: "Chapter one" },
        { start: 70, end: null, title: "Chapter two" },
      ],
    };
    setVideoDetails(db, job.videoId, stored, t);

    const r = await harness.app.inject({ method: "GET", url: `/api/jobs/${job.id}` });
    assert.equal(r.statusCode, 200);
    assert.deepStrictEqual(r.json().job.details, stored);
  });

  test("GET /api/jobs/:id returns details null when the video has no details row", async () => {
    const harness = makeApp(db);
    const t = new Date("2026-11-23T00:00:00Z");
    const { job: withDetails } = enqueue(
      db,
      { videoId: "has-details", url: "https://youtu.be/has-details", source: "panel" },
      t,
    );
    const { job: withoutDetails } = enqueue(
      db,
      { videoId: "no-details", url: "https://youtu.be/no-details", source: "panel" },
      t,
    );
    setVideoDetails(db, withDetails.videoId, { description: "text", chapters: [] }, t);

    const r = await harness.app.inject({ method: "GET", url: `/api/jobs/${withoutDetails.id}` });
    assert.equal(r.statusCode, 200);
    assert.equal(r.json().job.details, null);
  });

  test("GET /api/jobs/:id keeps every existing field unchanged", async () => {
    const harness = makeApp(db);
    const libraryRoot = mkdtempSync(join(tmpdir(), "miyutu-details-"));
    const channelDir = join(libraryRoot, "Channel", "Season 2026");
    mkdirSync(channelDir, { recursive: true });
    const filePath = join(channelDir, "video.mp4");
    writeFileSync(filePath, "video");
    const t = new Date("2026-11-23T00:00:00Z");

    try {
      const { job } = enqueue(
        db,
        { videoId: "unchanged", url: "https://youtu.be/unchanged", source: "panel" },
        t,
      );
      markDone(db, job.id, filePath, t);
      setVideoDetails(db, job.videoId, { description: "text", chapters: [] }, t);

      const body = (await harness.app.inject({ method: "GET", url: `/api/jobs/${job.id}` })).json().job;
      const { details, ...rest } = body;

      assert.deepStrictEqual(details, { description: "text", chapters: [] });
      assert.deepStrictEqual(rest, {
        id: job.id,
        videoId: "unchanged",
        url: "https://youtu.be/unchanged",
        title: null,
        channelTitle: null,
        source: "panel",
        status: "done",
        progress: 100,
        error: null,
        filePath,
        publishedAt: null,
        createdAt: t.toISOString(),
        updatedAt: t.toISOString(),
        playback: null,
        resumeAt: 0,
        saved: null,
        fileExists: true,
      });
      assert.deepStrictEqual(
        Object.keys(body).sort(),
        [
          "channelTitle",
          "createdAt",
          "details",
          "error",
          "fileExists",
          "filePath",
          "id",
          "playback",
          "progress",
          "publishedAt",
          "resumeAt",
          "saved",
          "source",
          "status",
          "title",
          "updatedAt",
          "url",
          "videoId",
        ],
      );
    } finally {
      rmSync(libraryRoot, { recursive: true, force: true });
    }
  });

  test("GET /api/jobs includes playback for each job", async () => {
    const harness = makeApp(db);
    const { job } = enqueue(
      db,
      { videoId: "playback-list", url: "https://youtu.be/playback-list", source: "panel" },
      new Date("2026-11-23T00:00:00Z"),
    );

    await harness.app.inject({
      method: "PUT",
      url: `/api/jobs/${job.id}/playback`,
      payload: { position: 30, duration: 100 },
      remoteAddress: "127.0.0.1",
    });

    const r = await harness.app.inject({ method: "GET", url: "/api/jobs" });
    const item = r.json().find((j: { id: number }) => j.id === job.id);
    assert.deepStrictEqual(item.playback, { position: 30, duration: 100, watched: false });
  });

  test("GET /api/jobs/:id/media streams the file with range support", async () => {
    const harness = makeApp(db);
    const content = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
    const { job, filePath, libraryRoot } = makeDoneJobWithFile(harness, content);

    const full = await harness.app.inject({ method: "GET", url: `/api/jobs/${job.id}/media` });
    assert.equal(full.statusCode, 200);
    assert.equal(full.headers["content-length"], "1000");
    assert.equal(full.headers["accept-ranges"], "bytes");
    assert.equal(full.headers["content-type"], "video/mp4");
    assert.ok(full.rawPayload.equals(content));

    const partial = await harness.app.inject({
      method: "GET",
      url: `/api/jobs/${job.id}/media`,
      headers: { range: "bytes=100-199" },
    });
    assert.equal(partial.statusCode, 206);
    assert.equal(partial.headers["content-length"], "100");
    assert.equal(partial.headers["content-range"], "bytes 100-199/1000");
    assert.ok(partial.rawPayload.equals(content.slice(100, 200)));

    const unsatisfiable = await harness.app.inject({
      method: "GET",
      url: `/api/jobs/${job.id}/media`,
      headers: { range: "bytes=2000-" },
    });
    assert.equal(unsatisfiable.statusCode, 416);
    assert.equal(unsatisfiable.headers["content-range"], "bytes */1000");

    rmSync(libraryRoot, { recursive: true, force: true });
  });

  test("GET /api/jobs/:id/media returns file not found when the file is missing", async () => {
    const harness = makeApp(db);
    const content = Buffer.from("video");
    const { job, filePath, libraryRoot } = makeDoneJobWithFile(harness, content);
    rmSync(filePath, { force: true });

    const r = await harness.app.inject({ method: "GET", url: `/api/jobs/${job.id}/media` });
    assert.equal(r.statusCode, 404);
    assert.equal(r.json().error, "file not found");

    rmSync(libraryRoot, { recursive: true, force: true });
  });

  test("PUT /api/jobs/:id/playback records progress and GET exposes resumeAt", async () => {
    const harness = makeApp(db);
    const { job } = enqueue(
      db,
      { videoId: "playback", url: "https://youtu.be/playback", source: "panel" },
      new Date("2026-11-23T00:00:00Z"),
    );

    const put = await harness.app.inject({
      method: "PUT",
      url: `/api/jobs/${job.id}/playback`,
      payload: { position: 60, duration: 100 },
      remoteAddress: "127.0.0.1",
    });
    assert.equal(put.statusCode, 200);
    assert.deepStrictEqual(put.json().playback, {
      jobId: job.id,
      position: 60,
      duration: 100,
      watched: false,
      updatedAt: put.json().playback.updatedAt,
    });

    const detail = await harness.app.inject({ method: "GET", url: `/api/jobs/${job.id}` });
    assert.equal(detail.json().job.resumeAt, 57);

    const invalid = await harness.app.inject({
      method: "PUT",
      url: `/api/jobs/${job.id}/playback`,
      payload: { position: "x", duration: 100 },
      remoteAddress: "127.0.0.1",
    });
    assert.equal(invalid.statusCode, 400);
    assert.equal(invalid.json().error, "invalid playback");
  });

  test("PUT /api/jobs/:id/playback rejects non-loopback requests", async () => {
    const harness = makeApp(db);
    const { job } = enqueue(
      db,
      { videoId: "playback-forbidden", url: "https://youtu.be/playback-forbidden", source: "panel" },
      new Date("2026-11-23T00:00:00Z"),
    );

    const r = await harness.app.inject({
      method: "PUT",
      url: `/api/jobs/${job.id}/playback`,
      payload: { position: 10, duration: 100 },
      remoteAddress: "192.168.1.5",
    });
    assert.equal(r.statusCode, 403);
    assert.equal(r.json().error, "forbidden");
  });

  test("GET /api/continue-watching filters out missing files", async () => {
    const harness = makeApp(db);
    const content = Buffer.from("video");
    const { job, filePath, libraryRoot } = makeDoneJobWithFile(harness, content);

    await harness.app.inject({
      method: "PUT",
      url: `/api/jobs/${job.id}/playback`,
      payload: { position: 60, duration: 100 },
      remoteAddress: "127.0.0.1",
    });

    const list = await harness.app.inject({ method: "GET", url: "/api/continue-watching" });
    assert.equal(list.statusCode, 200);
    assert.equal(list.json().items.length, 1);
    assert.equal(list.json().items[0].jobId, job.id);

    rmSync(filePath, { force: true });

    const empty = await harness.app.inject({ method: "GET", url: "/api/continue-watching" });
    assert.equal(empty.json().items.length, 0);

    rmSync(libraryRoot, { recursive: true, force: true });
  });
});

describe("topics and suggestions routes", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = openDb(":memory:");
  });

  test("POST /api/topics creates and normalizes a topic and seeds it", async () => {
    const harness = makeApp(db);
    const r = await harness.app.inject({
      method: "POST",
      url: "/api/topics",
      payload: { query: "Viajes  Brasil" },
      remoteAddress: "127.0.0.1",
    });
    assert.equal(r.statusCode, 201);
    assert.equal(r.json().topic.query, "viajes brasil");
    assert.equal(r.json().topic.status, "active");
    assert.deepEqual(harness.seededIds, [r.json().topic.id]);
  });

  test("POST /api/topics twice for the same query returns 200 and seeds again", async () => {
    const harness = makeApp(db);
    const first = await harness.app.inject({
      method: "POST",
      url: "/api/topics",
      payload: { query: "Viajes Brasil" },
      remoteAddress: "127.0.0.1",
    });
    assert.equal(first.statusCode, 201);
    const id = first.json().topic.id;

    const second = await harness.app.inject({
      method: "POST",
      url: "/api/topics",
      payload: { query: "viajes brasil" },
      remoteAddress: "127.0.0.1",
    });
    assert.equal(second.statusCode, 200);
    assert.equal(second.json().topic.id, id);
    assert.deepEqual(harness.seededIds, [id, id]);
  });

  test("POST /api/topics with empty query returns 400", async () => {
    const harness = makeApp(db);
    const r = await harness.app.inject({
      method: "POST",
      url: "/api/topics",
      payload: { query: "" },
      remoteAddress: "127.0.0.1",
    });
    assert.equal(r.statusCode, 400);
    assert.equal(r.json().error, "invalid query");
  });

  test("POST /api/topics from a non-loopback address returns 403", async () => {
    const harness = makeApp(db);
    const r = await harness.app.inject({
      method: "POST",
      url: "/api/topics",
      payload: { query: "viajes brasil" },
      remoteAddress: "192.168.1.5",
    });
    assert.equal(r.statusCode, 403);
    assert.equal(r.json().error, "forbidden");
  });

  test("PATCH /api/topics/:id handles rename collision, bad status and unknown id", async () => {
    const harness = makeApp(db);
    const a = await harness.app.inject({
      method: "POST",
      url: "/api/topics",
      payload: { query: "viajes brasil" },
      remoteAddress: "127.0.0.1",
    });
    const b = await harness.app.inject({
      method: "POST",
      url: "/api/topics",
      payload: { query: "recetas veganas" },
      remoteAddress: "127.0.0.1",
    });

    const collision = await harness.app.inject({
      method: "PATCH",
      url: `/api/topics/${a.json().topic.id}`,
      payload: { query: "recetas veganas" },
      remoteAddress: "127.0.0.1",
    });
    assert.equal(collision.statusCode, 409);
    assert.equal(collision.json().error, "topic exists");

    const badStatus = await harness.app.inject({
      method: "PATCH",
      url: `/api/topics/${a.json().topic.id}`,
      payload: { status: "nope" },
      remoteAddress: "127.0.0.1",
    });
    assert.equal(badStatus.statusCode, 400);
    assert.equal(badStatus.json().error, "invalid topic");

    const unknown = await harness.app.inject({
      method: "PATCH",
      url: "/api/topics/999",
      payload: { status: "dismissed" },
      remoteAddress: "127.0.0.1",
    });
    assert.equal(unknown.statusCode, 404);
    assert.equal(unknown.json().error, "not found");
  });

  test("PATCH /api/topics/:id from a non-loopback address returns 403", async () => {
    const harness = makeApp(db);
    const created = await harness.app.inject({
      method: "POST",
      url: "/api/topics",
      payload: { query: "viajes brasil" },
      remoteAddress: "127.0.0.1",
    });
    const r = await harness.app.inject({
      method: "PATCH",
      url: `/api/topics/${created.json().topic.id}`,
      payload: { status: "proposed" },
      remoteAddress: "192.168.1.5",
    });
    assert.equal(r.statusCode, 403);
    assert.equal(r.json().error, "forbidden");
  });

  test("PATCH /api/topics/:id turns an active topic off", async () => {
    const harness = makeApp(db);
    const created = await harness.app.inject({
      method: "POST",
      url: "/api/topics",
      payload: { query: "viajes brasil" },
      remoteAddress: "127.0.0.1",
    });
    const id = created.json().topic.id;

    const off = await harness.app.inject({
      method: "PATCH",
      url: `/api/topics/${id}`,
      payload: { status: "proposed" },
      remoteAddress: "127.0.0.1",
    });
    assert.equal(off.statusCode, 200);
    assert.equal(off.json().topic.status, "proposed");

    const list = await harness.app.inject({ method: "GET", url: "/api/topics" });
    const found = list.json().topics.find((t: { id: number }) => t.id === id);
    assert.equal(found.status, "proposed");
  });

  test("GET /api/topics hides the internal Para ti feed topic, GET /api/suggestions lists it first", async () => {
    const harness = makeApp(db);
    activateQuery(db, "tema visible", new Date("2026-11-23T00:00:00Z"));
    ensureFeedTopic(db, new Date("2026-11-23T00:00:01Z"));

    const topics = (await harness.app.inject({ method: "GET", url: "/api/topics" })).json().topics as Array<{ origin: string }>;
    assert.ok(topics.length > 0);
    assert.ok(topics.every((t) => t.origin !== "feed"));

    const groups = (await harness.app.inject({ method: "GET", url: "/api/suggestions" })).json().groups as Array<{
      topic: { origin: string };
    }>;
    assert.equal(groups[0].topic.origin, "feed");
    assert.equal(groups.length, 2);
  });

  test("GET /api/topics includes proposals computed from seeded video_tags", async () => {
    const harness = makeApp(db);
    addChannel(
      db,
      { id: "UCchannel", title: "Channel", url: "https://www.youtube.com/channel/UCchannel", thumbnailUrl: null },
      new Date("2026-11-23T00:00:00Z"),
    );
    const { job: job1 } = enqueue(
      db,
      { videoId: "v1", url: "https://youtu.be/v1", source: "panel" },
      new Date("2026-11-23T00:00:00Z"),
    );
    markDone(db, job1.id, "/Channel/Season 2026/Channel - 2026-11-22 - V1 [v1].mp4", new Date("2026-11-23T00:00:00Z"));
    setVideoTags(db, "v1", ["subastas colombia"], new Date("2026-11-23T00:00:00Z"));

    const { job: job2 } = enqueue(
      db,
      { videoId: "v2", url: "https://youtu.be/v2", source: "panel" },
      new Date("2026-11-23T00:00:00Z"),
    );
    markDone(db, job2.id, "/Channel/Season 2026/Channel - 2026-11-22 - V2 [v2].mp4", new Date("2026-11-23T00:00:00Z"));
    setVideoTags(db, "v2", ["subastas colombia"], new Date("2026-11-23T00:00:00Z"));

    const r = await harness.app.inject({ method: "GET", url: "/api/topics" });
    assert.equal(r.statusCode, 200);
    const queries = r.json().topics.map((t: { query: string }) => t.query);
    assert.ok(queries.includes("subastas colombia"));
    const proposed = r.json().topics.find((t: { query: string }) => t.query === "subastas colombia");
    assert.equal(proposed.status, "proposed");
    assert.equal(proposed.origin, "auto");
  });

  test("GET /api/suggestions returns groups and dismiss removes an item", async () => {
    const harness = makeApp(db);
    const created = await harness.app.inject({
      method: "POST",
      url: "/api/topics",
      payload: { query: "viajes brasil" },
      remoteAddress: "127.0.0.1",
    });
    const topicId = created.json().topic.id;

    const results: SearchResult[] = [
      {
        videoId: "s1",
        title: "Suggestion one",
        channelId: "UCs1",
        channelTitle: "Channel One",
        duration: 120,
        viewCount: 1000,
        url: "https://www.youtube.com/watch?v=s1",
        publishedAt: "2026-11-03",
      },
      {
        videoId: "s2",
        title: "Suggestion two",
        channelId: "UCs2",
        channelTitle: "Channel Two",
        duration: 180,
        viewCount: 2000,
        url: "https://www.youtube.com/watch?v=s2",
        publishedAt: null,
      },
    ];
    insertSuggestions(db, topicId, results, new Date("2026-11-23T00:00:00Z"));

    const list = await harness.app.inject({ method: "GET", url: "/api/suggestions" });
    assert.equal(list.statusCode, 200);
    const groups = list.json().groups;
    assert.equal(groups.length, 1);
    assert.equal(groups[0].topic.id, topicId);
    assert.equal(groups[0].items.length, 2);
    assert.deepEqual(groups[0].items.map((i: { videoId: string; publishedAt: string | null }) => [i.videoId, i.publishedAt]), [
      ["s1", "2026-11-03"],
      ["s2", null],
    ]);

    const dismiss = await harness.app.inject({
      method: "POST",
      url: "/api/suggestions/s1/dismiss",
      remoteAddress: "127.0.0.1",
    });
    assert.equal(dismiss.statusCode, 200);
    assert.equal(dismiss.json().ok, true);

    const after = await harness.app.inject({ method: "GET", url: "/api/suggestions" });
    assert.equal(after.json().groups[0].items.length, 1);
    assert.equal(after.json().groups[0].items[0].videoId, "s2");
  });

  test("POST /api/suggestions/:videoId/dismiss returns 404 for unknown id", async () => {
    const harness = makeApp(db);
    const r = await harness.app.inject({
      method: "POST",
      url: "/api/suggestions/unknown/dismiss",
      remoteAddress: "127.0.0.1",
    });
    assert.equal(r.statusCode, 404);
    assert.equal(r.json().error, "not found");
  });

  test("POST /api/suggestions/:videoId/dismiss from a non-loopback address returns 403", async () => {
    const harness = makeApp(db);
    const r = await harness.app.inject({
      method: "POST",
      url: "/api/suggestions/s1/dismiss",
      remoteAddress: "192.168.1.5",
    });
    assert.equal(r.statusCode, 403);
    assert.equal(r.json().error, "forbidden");
  });

  test("POST /api/jobs accepts source suggestion", async () => {
    const harness = makeApp(db);
    const r = await harness.app.inject({
      method: "POST",
      url: "/api/jobs",
      payload: { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", source: "suggestion" },
    });
    assert.equal(r.statusCode, 201);
    assert.equal(r.json().source, "suggestion");
  });
});
