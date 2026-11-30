import assert from "node:assert/strict";
import test from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { openDb } from "../db.ts";
import { enqueue, markDone } from "../store/jobs.ts";
import { getVideoDetails, listVideosMissingDetails } from "../store/video-details.ts";
import { DETAILS_BACKFILL_PAUSE_MS, backfillDetails, buildDetailsFetchArgs } from "./details-backfill.ts";
import type { RunYtDlp } from "./ytdlp.ts";

const NOW = new Date("2026-11-23T00:00:00Z");

const DETAILS_LINE =
  'MIYUTU_DETAILS {"description":"Un viaje por Brasil","chapters":[{"start_time":0,"end_time":12,"title":"Intro"}]}';

function freshDb(): DatabaseSync {
  return openDb(":memory:");
}

test("buildDetailsFetchArgs fetches metadata only and prints description and chapters", () => {
  const args = buildDetailsFetchArgs("https://youtu.be/v1", { cookiesBrowser: "brave" });
  assert.deepEqual(args, [
    "--skip-download",
    "--no-playlist",
    "--remote-components",
    "ejs:github",
    "--cookies-from-browser",
    "brave",
    "--print",
    "MIYUTU_DETAILS %(.{description,chapters})j",
    "https://youtu.be/v1",
  ]);

  const withoutCookies = buildDetailsFetchArgs("https://youtu.be/v1", { cookiesBrowser: "none" });
  assert.ok(!withoutCookies.includes("--cookies-from-browser"));
  assert.equal(withoutCookies.at(-1), "https://youtu.be/v1");
});

test("backfillDetails stores details for successes, skips failures, and pauses between videos", async () => {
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
      onLine(DETAILS_LINE);
      return { code: 0, stderrTail: [] };
    }
    return { code: 1, stderrTail: ["ERROR: boom"] };
  };

  const stored = await backfillDetails({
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
  assert.deepEqual(getVideoDetails(db, "v1"), {
    description: "Un viaje por Brasil",
    chapters: [{ start: 0, end: 12, title: "Intro" }],
  });
  // The failed video is left unchecked so the next run retries it.
  assert.deepEqual(listVideosMissingDetails(db).map((v) => v.videoId), ["v2"]);
  // The fetch used the details print and no cookies.
  assert.ok(calls[0].includes("MIYUTU_DETAILS %(.{description,chapters})j"));
  assert.ok(!calls[0].includes("--cookies-from-browser"));
  // The pause sits between videos, never before the first one.
  assert.deepEqual(sleeps, [DETAILS_BACKFILL_PAUSE_MS]);
});

test("backfillDetails logs and skips a run that throws", async () => {
  const db = freshDb();
  const { job } = enqueue(db, { videoId: "v1", url: "https://youtu.be/v1", source: "panel" }, NOW);
  markDone(db, job.id, "/Lib/v1.mp4", NOW);

  const logs: string[] = [];
  const run: RunYtDlp = async () => {
    throw new Error("spawn failed");
  };

  const stored = await backfillDetails({
    db,
    run,
    now: () => NOW,
    sleep: async () => {},
    log: (m) => {
      logs.push(m);
    },
    cookiesBrowser: "none",
  });

  assert.equal(stored, 0);
  assert.equal(getVideoDetails(db, "v1"), null);
  assert.deepEqual(listVideosMissingDetails(db).map((v) => v.videoId), ["v1"]);
  assert.ok(logs.some((m) => m.includes("details backfill failed for v1") && m.includes("spawn failed")));
});

test("backfillDetails stores empty details for a success without a details line", async () => {
  const db = freshDb();
  const { job } = enqueue(db, { videoId: "v1", url: "https://youtu.be/v1", source: "panel" }, NOW);
  markDone(db, job.id, "/Lib/v1.mp4", NOW);

  const run: RunYtDlp = async () => ({ code: 0, stderrTail: [] });

  const stored = await backfillDetails({
    db,
    run,
    now: () => NOW,
    sleep: async () => {},
    log: () => {},
    cookiesBrowser: "none",
  });

  assert.equal(stored, 1);
  assert.deepEqual(getVideoDetails(db, "v1"), { description: null, chapters: [] });
  assert.deepEqual(listVideosMissingDetails(db), []);
});

test("backfillDetails stops when isStopped is true", async () => {
  const db = freshDb();
  const { job } = enqueue(db, { videoId: "v1", url: "https://youtu.be/v1", source: "panel" }, NOW);
  markDone(db, job.id, "/Lib/v1.mp4", NOW);

  const run: RunYtDlp = async () => {
    throw new Error("unexpected run call");
  };

  const stored = await backfillDetails({
    db,
    run,
    now: () => NOW,
    sleep: async () => {},
    log: () => {},
    cookiesBrowser: "none",
    isStopped: () => true,
  });

  assert.equal(stored, 0);
  assert.deepEqual(listVideosMissingDetails(db).map((v) => v.videoId), ["v1"]);
});
