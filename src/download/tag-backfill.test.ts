import assert from "node:assert/strict";
import test from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { openDb } from "../db.ts";
import { enqueue, markDone } from "../store/jobs.ts";
import { getVideoTags, listVideosMissingTags } from "../store/video-tags.ts";
import { BACKFILL_PAUSE_MS, backfillTags, buildTagFetchArgs } from "./tag-backfill.ts";
import type { RunYtDlp } from "./ytdlp.ts";

const NOW = new Date("2026-11-23T00:00:00Z");

function freshDb(): DatabaseSync {
  return openDb(":memory:");
}

test("buildTagFetchArgs fetches metadata only and prints tags", () => {
  const args = buildTagFetchArgs("https://youtu.be/v1", { cookiesBrowser: "brave" });
  assert.deepEqual(args, [
    "--skip-download",
    "--no-playlist",
    "--remote-components",
    "ejs:github",
    "--cookies-from-browser",
    "brave",
    "--print",
    "MIYUTU_TAGS %(tags)j",
    "https://youtu.be/v1",
  ]);

  const withoutCookies = buildTagFetchArgs("https://youtu.be/v1", { cookiesBrowser: "none" });
  assert.ok(!withoutCookies.includes("--cookies-from-browser"));
  assert.equal(withoutCookies.at(-1), "https://youtu.be/v1");
});

test("backfillTags stores tags for successes, skips failures, and pauses between videos", async () => {
  const db = freshDb();
  const { job: j1 } = enqueue(db, { videoId: "v1", url: "https://youtu.be/v1", source: "panel" }, NOW);
  const { job: j2 } = enqueue(db, { videoId: "v2", url: "https://youtu.be/v2", source: "panel" }, NOW);
  markDone(db, j1.id, "/Lib/v1.mp4", NOW);
  markDone(db, j2.id, "/Lib/v2.mp4", NOW);

  const calls: string[][] = [];
  const sleeps: number[] = [];
  const run: RunYtDlp = async (args, onLine) => {
    calls.push(args);
    const url = args.at(-1);
    if (url === "https://youtu.be/v1") {
      onLine('MIYUTU_TAGS ["Viajes","brasil"]');
      return { code: 0, stderrTail: [] };
    }
    return { code: 1, stderrTail: ["ERROR: boom"] };
  };

  const stored = await backfillTags({
    db,
    run,
    now: () => NOW,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    log: () => {},
    cookiesBrowser: "none",
  });

  assert.equal(stored, 1);
  assert.deepEqual(getVideoTags(db, "v1"), ["brasil", "viajes"]);
  // The failed video is left unchecked so the next run retries it.
  assert.deepEqual(listVideosMissingTags(db).map((v) => v.videoId), ["v2"]);
  // The fetch used the tag print and no cookies.
  assert.ok(calls[0].includes("MIYUTU_TAGS %(tags)j"));
  assert.ok(!calls[0].includes("--cookies-from-browser"));
  assert.deepEqual(sleeps, [BACKFILL_PAUSE_MS]);
});

test("backfillTags stores [] for a success without a tags line", async () => {
  const db = freshDb();
  const { job } = enqueue(db, { videoId: "v1", url: "https://youtu.be/v1", source: "panel" }, NOW);
  markDone(db, job.id, "/Lib/v1.mp4", NOW);

  const run: RunYtDlp = async () => ({ code: 0, stderrTail: [] });

  const stored = await backfillTags({
    db,
    run,
    now: () => NOW,
    sleep: async () => {},
    log: () => {},
    cookiesBrowser: "none",
  });

  assert.equal(stored, 1);
  assert.deepEqual(getVideoTags(db, "v1"), []);
  assert.deepEqual(listVideosMissingTags(db), []);
});

test("backfillTags stops when isStopped is true", async () => {
  const db = freshDb();
  const { job } = enqueue(db, { videoId: "v1", url: "https://youtu.be/v1", source: "panel" }, NOW);
  markDone(db, job.id, "/Lib/v1.mp4", NOW);

  const run: RunYtDlp = async () => {
    throw new Error("unexpected run call");
  };

  const stored = await backfillTags({
    db,
    run,
    now: () => NOW,
    sleep: async () => {},
    log: () => {},
    cookiesBrowser: "none",
    isStopped: () => true,
  });

  assert.equal(stored, 0);
  assert.deepEqual(listVideosMissingTags(db).map((v) => v.videoId), ["v1"]);
});
