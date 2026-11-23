import assert from "node:assert/strict";
import test from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { openDb } from "../db.ts";
import { getSettings, updateSettings } from "../settings.ts";
import { enqueue, getJob } from "../store/jobs.ts";
import { startWorker } from "./worker.ts";
import { buildYtDlpArgs, isCookieError, type RunYtDlp } from "./ytdlp.ts";

const NOW = new Date("2026-11-23T00:00:00Z");
const FILE = "/Lib/Ch/Season 2026/Ch - 2026-11-20 - T [v1].mp4";

// Real yt-dlp messages observed on macOS (2026-11-23).
const CHROME_MISSING = 'ERROR: could not find chrome cookies database in "/Users/x/Library/Application Support/Google/Chrome"';
const SAFARI_DENIED =
  "ERROR: [Errno 1] Operation not permitted: '/Users/x/Library/Containers/com.apple.Safari/Data/Library/Cookies/Cookies.binarycookies'";
const BRAVE_MISSING =
  'ERROR: could not find brave cookies database in "/Users/x/Library/Application Support/BraveSoftware/Brave-Browser"';

function waitFor(predicate: () => boolean, timeout = 2000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      if (predicate()) return resolve();
      if (Date.now() - start > timeout) return reject(new Error("timeout waiting for condition"));
      setTimeout(check, 10);
    };
    check();
  });
}

type Spec = { code: number; lines: string[]; stderrTail: string[] };

function recordingRun(specs: Spec[]): { run: RunYtDlp; calls: string[][] } {
  const calls: string[][] = [];
  const run: RunYtDlp = async (args, onLine) => {
    calls.push(args);
    const spec = specs[calls.length - 1];
    if (spec === undefined) throw new Error("unexpected run call");
    await Promise.resolve();
    for (const line of spec.lines) onLine(line);
    return { code: spec.code, stderrTail: spec.stderrTail };
  };
  return { run, calls };
}

function setup(cookiesBrowser: string): { db: DatabaseSync; jobId: number } {
  const db = openDb(":memory:");
  updateSettings(db, { libraryRoot: "/Lib", cookiesBrowser });
  const { job } = enqueue(db, { videoId: "v1", url: "https://youtu.be/v1", source: "panel" }, NOW);
  return { db, jobId: job.id };
}

function start(db: DatabaseSync, run: RunYtDlp, logs: string[] = []) {
  return startWorker({
    db,
    run,
    now: () => NOW,
    isWritableDir: async () => true,
    writePoster: async () => {},
    log: (m) => logs.push(m),
  });
}

test('settings accept cookiesBrowser "none"', () => {
  const db = openDb(":memory:");
  updateSettings(db, { cookiesBrowser: "none" });
  assert.equal(getSettings(db).cookiesBrowser, "none");
});

test('buildYtDlpArgs omits --cookies-from-browser when cookiesBrowser is "none"', () => {
  const args = buildYtDlpArgs({ url: "https://youtu.be/x" }, { libraryRoot: "/Lib", maxHeight: 1080, cookiesBrowser: "none" });
  assert.equal(args.includes("--cookies-from-browser"), false);
  assert.equal(args.at(-1), "https://youtu.be/x");
});

test("isCookieError recognises unreadable browser cookies, not other failures", () => {
  assert.equal(isCookieError([CHROME_MISSING]), true);
  assert.equal(isCookieError([SAFARI_DENIED]), true);
  assert.equal(isCookieError(["WARNING: something", BRAVE_MISSING]), true);
  assert.equal(isCookieError(["ERROR: Sign in to confirm you are not a bot"]), false);
  assert.equal(isCookieError(["ERROR: unable to download video data: HTTP Error 403: Forbidden"]), false);
  assert.equal(isCookieError([]), false);
});

test("cookie error → retries once without cookies and succeeds", async () => {
  const { db, jobId } = setup("brave");
  const { run, calls } = recordingRun([
    { code: 1, lines: [], stderrTail: [BRAVE_MISSING] },
    { code: 0, lines: [`MIYUTU_FILE ${FILE}`], stderrTail: [] },
  ]);
  const logs: string[] = [];
  const worker = start(db, run, logs);

  await waitFor(() => getJob(db, jobId)?.status === "done");
  worker.stop();

  assert.equal(calls.length, 2);
  assert.ok(calls[0].includes("--cookies-from-browser"));
  assert.equal(calls[1].includes("--cookies-from-browser"), false);
  assert.equal(getJob(db, jobId)?.filePath, FILE);
  assert.ok(logs.some((m) => /without cookies/.test(m)), logs.join(" | "));
});

test("cookie error and the retry also fails → failed with both reasons", async () => {
  const { db, jobId } = setup("chrome");
  const { run, calls } = recordingRun([
    { code: 1, lines: [], stderrTail: [CHROME_MISSING] },
    { code: 1, lines: [], stderrTail: ["ERROR: This video is private"] },
  ]);
  const worker = start(db, run);

  await waitFor(() => getJob(db, jobId)?.status === "failed");
  worker.stop();

  assert.equal(calls.length, 2);
  const error = getJob(db, jobId)?.error ?? "";
  assert.match(error, /could not find chrome cookies database/);
  assert.match(error, /retried without cookies/);
  assert.match(error, /This video is private/);
});

test("non-cookie failure is not retried", async () => {
  const { db, jobId } = setup("brave");
  const { run, calls } = recordingRun([{ code: 1, lines: [], stderrTail: ["ERROR: Sign in to confirm you are not a bot"] }]);
  const worker = start(db, run);

  await waitFor(() => getJob(db, jobId)?.status === "failed");
  worker.stop();
  assert.equal(calls.length, 1);
});

test('cookiesBrowser "none" never passes cookies and never retries', async () => {
  const { db, jobId } = setup("none");
  const { run, calls } = recordingRun([{ code: 1, lines: [], stderrTail: [CHROME_MISSING] }]);
  const worker = start(db, run);

  await waitFor(() => getJob(db, jobId)?.status === "failed");
  worker.stop();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].includes("--cookies-from-browser"), false);
});
