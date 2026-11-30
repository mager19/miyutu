import assert from "node:assert/strict";
import test from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { openDb } from "../db.ts";
import { updateSettings } from "../settings.ts";
import { addChannel } from "../store/channels.ts";
import { enqueue, getJob, markDownloading, retryJob } from "../store/jobs.ts";
import { upsertFeedEntry } from "../store/videos.ts";
import type { FeedEntry } from "../youtube/feed.ts";
import { startWorker } from "./worker.ts";
import type { RunYtDlp } from "./ytdlp.ts";
import { getVideoTags } from "../store/video-tags.ts";
import { getVideoDetails } from "../store/video-details.ts";

const NOW = new Date("2026-11-23T00:00:00Z");

function freshDb(): DatabaseSync {
  return openDb(":memory:");
}

function waitFor(db: DatabaseSync, predicate: () => boolean, timeout = 2000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      if (predicate()) {
        resolve();
        return;
      }
      if (Date.now() - start > timeout) {
        reject(new Error("timeout waiting for condition"));
        return;
      }
      setTimeout(check, 10);
    };
    check();
  });
}

function makeRun(
  calls: { code: number; lines: string[]; stderrTail: string[] }[],
): { run: RunYtDlp; callsMade: () => number } {
  let index = 0;
  const run: RunYtDlp = async (_args, onLine) => {
    const current = index;
    index += 1;
    const spec = calls[current];
    if (spec === undefined) {
      throw new Error("unexpected run call");
    }
    await Promise.resolve();
    for (const line of spec.lines) {
      onLine(line);
    }
    return { code: spec.code, stderrTail: spec.stderrTail };
  };
  return {
    run,
    callsMade: () => index,
  };
}

test("startup resets interrupted jobs", async () => {
  const db = freshDb();
  updateSettings(db, { libraryRoot: "/Lib" });
  const { job } = enqueue(db, { videoId: "v1", url: "https://youtu.be/v1", source: "panel" }, NOW);
  markDownloading(db, job.id, NOW);

  const { run } = makeRun([
    {
      code: 0,
      lines: ["MIYUTU_FILE /Lib/Ch/Season 2026/Ch - 2026-11-20 - T [v1].mp4"],
      stderrTail: [],
    },
  ]);

  const worker = startWorker({
    db,
    run,
    now: () => NOW,
    isWritableDir: async () => true,
    writePoster: async () => {},
    log: () => {},
  });

  await waitFor(db, () => getJob(db, job.id)?.status === "done");
  assert.equal(getJob(db, job.id)?.filePath, "/Lib/Ch/Season 2026/Ch - 2026-11-20 - T [v1].mp4");
  worker.stop();
});

test("pauses and writes nothing when library root unavailable", async () => {
  const db = freshDb();
  updateSettings(db, { libraryRoot: "/Lib" });
  const { job } = enqueue(db, { videoId: "v1", url: "https://youtu.be/v1", source: "panel" }, NOW);

  const { run, callsMade } = makeRun([]);
  const worker = startWorker({
    db,
    run,
    now: () => NOW,
    isWritableDir: async () => false,
    writePoster: async () => {},
    log: () => {},
  });

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(worker.status().paused, "library root not available");
  assert.equal(callsMade(), 0);
  assert.equal(getJob(db, job.id)?.status, "pending");
  worker.stop();
});

test("success marks done with file path and writes poster", async () => {
  const db = freshDb();
  updateSettings(db, { libraryRoot: "/Lib" });
  addChannel(
    db,
    {
      id: "UC1",
      title: "Channel One",
      url: "https://www.youtube.com/channel/UC1",
      thumbnailUrl: "https://example.com/thumb.jpg",
    },
    NOW,
  );
  const entry: FeedEntry = {
    videoId: "v1",
    channelId: "UC1",
    title: "Video One",
    publishedAt: NOW.toISOString(),
    thumbnailUrl: null,
    views: 100,
    isShort: false,
  };
  upsertFeedEntry(db, entry, NOW);
  const { job } = enqueue(db, { videoId: "v1", url: "https://youtu.be/v1", source: "panel" }, NOW);

  const posterCalls: { channelDir: string; imageUrl: string }[] = [];
  const { run } = makeRun([
    {
      code: 0,
      lines: [
        "MIYUTU_PROGRESS  12.3%",
        "MIYUTU_FILE /Lib/Channel One/Season 2026/Channel One - 2026-11-23 - Video One [v1].mp4",
      ],
      stderrTail: [],
    },
  ]);

  const worker = startWorker({
    db,
    run,
    now: () => NOW,
    isWritableDir: async () => true,
    writePoster: async (channelDir, imageUrl) => {
      posterCalls.push({ channelDir, imageUrl });
    },
    log: () => {},
  });

  await waitFor(db, () => getJob(db, job.id)?.status === "done");
  assert.equal(
    getJob(db, job.id)?.filePath,
    "/Lib/Channel One/Season 2026/Channel One - 2026-11-23 - Video One [v1].mp4",
  );
  assert.equal(getJob(db, job.id)?.progress, 100);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(posterCalls.length, 1);
  assert.equal(posterCalls[0].channelDir, "/Lib/Channel One");
  assert.equal(posterCalls[0].imageUrl, "https://example.com/thumb.jpg");
  worker.stop();
});

test("success marks done with file path and stores the tags printed by the run", async () => {
  const db = freshDb();
  updateSettings(db, { libraryRoot: "/Lib" });
  const { job } = enqueue(db, { videoId: "v1", url: "https://youtu.be/v1", source: "panel" }, NOW);

  const { run } = makeRun([
    {
      code: 0,
      lines: [
        "MIYUTU_PROGRESS  12.3%",
        'MIYUTU_TAGS ["Viajes","BRASIL"]',
        "MIYUTU_FILE /Lib/Ch/Season 2026/Ch - 2026-11-20 - T [v1].mp4",
      ],
      stderrTail: [],
    },
  ]);

  const worker = startWorker({
    db,
    run,
    now: () => NOW,
    isWritableDir: async () => true,
    writePoster: async () => {},
    log: () => {},
  });

  await waitFor(db, () => getJob(db, job.id)?.status === "done" && getVideoTags(db, "v1").length > 0);
  assert.equal(getJob(db, job.id)?.filePath, "/Lib/Ch/Season 2026/Ch - 2026-11-20 - T [v1].mp4");
  assert.deepEqual(getVideoTags(db, "v1"), ["brasil", "viajes"]);
  worker.stop();
});

test("success marks done with file path and stores the details printed by the run", async () => {
  const db = freshDb();
  updateSettings(db, { libraryRoot: "/Lib" });
  const { job } = enqueue(db, { videoId: "v1", url: "https://youtu.be/v1", source: "panel" }, NOW);

  const detailsPayload =
    'MIYUTU_DETAILS {"description":"Línea 1\\n🎬","chapters":[{"start_time":0,"title":"Intro"},{"start_time":95,"title":"Parte 2"}]}';
  const { run } = makeRun([
    {
      code: 0,
      lines: [
        "MIYUTU_PROGRESS  12.3%",
        'MIYUTU_TAGS ["Viajes"]',
        detailsPayload,
        "MIYUTU_FILE /Lib/Ch/Season 2026/Ch - 2026-11-20 - T [v1].mp4",
      ],
      stderrTail: [],
    },
  ]);

  const worker = startWorker({
    db,
    run,
    now: () => NOW,
    isWritableDir: async () => true,
    writePoster: async () => {},
    log: () => {},
  });

  await waitFor(db, () => getJob(db, job.id)?.status === "done");
  await waitFor(db, () => getVideoDetails(db, "v1") !== null);
  assert.equal(getJob(db, job.id)?.filePath, "/Lib/Ch/Season 2026/Ch - 2026-11-20 - T [v1].mp4");
  assert.deepEqual(getVideoDetails(db, "v1"), {
    description: "Línea 1\n🎬",
    chapters: [
      { start: 0, end: 95, title: "Intro" },
      { start: 95, end: null, title: "Parte 2" },
    ],
  });
  worker.stop();
});

test("a failing details store keeps the job done and logs, without touching tags", async () => {
  const db = freshDb();
  updateSettings(db, { libraryRoot: "/Lib" });
  const { job } = enqueue(db, { videoId: "v1", url: "https://youtu.be/v1", source: "panel" }, NOW);
  // Drop the table so every details write throws; tags keep working.
  db.exec("DROP TABLE video_details");

  const logs: string[] = [];
  const { run } = makeRun([
    {
      code: 0,
      lines: [
        'MIYUTU_TAGS ["Viajes"]',
        'MIYUTU_DETAILS {"description":"d","chapters":[{"start_time":0,"title":"Intro"}]}',
        "MIYUTU_FILE /Lib/Ch/Season 2026/Ch - 2026-11-20 - T [v1].mp4",
      ],
      stderrTail: [],
    },
  ]);

  const worker = startWorker({
    db,
    run,
    now: () => NOW,
    isWritableDir: async () => true,
    writePoster: async () => {},
    log: (msg) => logs.push(msg),
  });

  await waitFor(db, () => getJob(db, job.id)?.status === "done");
  await waitFor(db, () => logs.some((l) => l.includes(`details failed for job ${job.id}`)));
  assert.equal(getJob(db, job.id)?.status, "done");
  assert.deepEqual(getVideoTags(db, "v1"), ["viajes"]);
  worker.stop();
});

test("details printed only on the cookie retry attempt are stored", async () => {
  const db = freshDb();
  updateSettings(db, { libraryRoot: "/Lib" });
  const { job } = enqueue(db, { videoId: "v1", url: "https://youtu.be/v1", source: "panel" }, NOW);

  const { run, callsMade } = makeRun([
    {
      code: 1,
      lines: [],
      stderrTail: ["ERROR: could not find chrome cookies database"],
    },
    {
      code: 0,
      lines: [
        'MIYUTU_DETAILS {"description":"retry","chapters":[{"start_time":0,"title":"Intro"}]}',
        "MIYUTU_FILE /Lib/Ch/Season 2026/Ch - 2026-11-20 - T [v1].mp4",
      ],
      stderrTail: [],
    },
  ]);

  const worker = startWorker({
    db,
    run,
    now: () => NOW,
    isWritableDir: async () => true,
    writePoster: async () => {},
    log: () => {},
  });

  await waitFor(db, () => getJob(db, job.id)?.status === "done");
  await waitFor(db, () => getVideoDetails(db, "v1") !== null);
  assert.equal(callsMade(), 2);
  assert.deepEqual(getVideoDetails(db, "v1"), {
    description: "retry",
    chapters: [{ start: 0, end: null, title: "Intro" }],
  });
  worker.stop();
});

test("failure stores stderr tail; retry returns to pending and worker processes it again", async () => {
  const db = freshDb();
  updateSettings(db, { libraryRoot: "/Lib" });
  const { job } = enqueue(db, { videoId: "v1", url: "https://youtu.be/v1", source: "panel" }, NOW);

  const { run, callsMade } = makeRun([
    {
      code: 1,
      lines: [],
      stderrTail: ["ERROR: Sign in to confirm you are not a bot"],
    },
    {
      code: 0,
      lines: ["MIYUTU_FILE /Lib/Ch/Season 2026/Ch - 2026-11-20 - T [v1].mp4"],
      stderrTail: [],
    },
  ]);

  const worker = startWorker({
    db,
    run,
    now: () => NOW,
    isWritableDir: async () => true,
    writePoster: async () => {},
    log: () => {},
  });

  await waitFor(db, () => getJob(db, job.id)?.status === "failed");
  const failed = getJob(db, job.id);
  assert.match(failed?.error ?? "", /Sign in/);

  retryJob(db, job.id, NOW);
  worker.kick();

  await waitFor(db, () => getJob(db, job.id)?.status === "done");
  assert.equal(callsMade(), 2);
  assert.equal(getJob(db, job.id)?.filePath, "/Lib/Ch/Season 2026/Ch - 2026-11-20 - T [v1].mp4");
  worker.stop();
});

test("stop while isWritableDir is pending keeps the job pending and never calls run", async () => {
  const db = freshDb();
  updateSettings(db, { libraryRoot: "/Lib" });
  const { job } = enqueue(db, { videoId: "v1", url: "https://youtu.be/v1", source: "panel" }, NOW);

  let resolveCheck: (value: boolean) => void = () => {};
  const checkPromise = new Promise<boolean>((resolve) => {
    resolveCheck = resolve;
  });

  const { run, callsMade } = makeRun([]);
  const worker = startWorker({
    db,
    run,
    now: () => NOW,
    isWritableDir: async () => checkPromise,
    writePoster: async () => {},
    log: () => {},
  });

  await new Promise((r) => setTimeout(r, 0));
  worker.stop();
  resolveCheck(true);
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(callsMade(), 0);
  assert.equal(getJob(db, job.id)?.status, "pending");
});

test("untracked channel: poster image is resolved from the video and written to the channel folder", async () => {
  const db = freshDb();
  updateSettings(db, { libraryRoot: "/Lib" });
  const { job } = enqueue(db, { videoId: "v9", url: "https://youtu.be/v9", source: "extension" }, NOW);
  const { run } = makeRun([
    { code: 0, lines: ["MIYUTU_FILE /Lib/Other/Season 2026/Other - 2026-11-20 - T [v9].mp4"], stderrTail: [] },
  ]);
  const resolved: string[] = [];
  const posters: [string, string][] = [];

  const worker = startWorker({
    db,
    run,
    now: () => NOW,
    isWritableDir: async () => true,
    writePoster: async (dir, url) => {
      posters.push([dir, url]);
    },
    resolvePosterImage: async (videoId) => {
      resolved.push(videoId);
      return "https://yt3.example/other";
    },
    log: () => {},
  });

  await waitFor(db, () => getJob(db, job.id)?.status === "done");
  await waitFor(db, () => posters.length === 1);
  worker.stop();

  assert.deepEqual(resolved, ["v9"]);
  assert.deepEqual(posters, [["/Lib/Other", "https://yt3.example/other"]]);
});
