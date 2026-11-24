import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { PassThrough } from "node:stream";
import {
  buildYtDlpArgs,
  createYtDlpRunner,
  OUTPUT_TEMPLATE,
  parseFinalPath,
  parseProgressLine,
  parseTagsLine,
} from "./ytdlp.ts";

test("buildYtDlpArgs adds --mark-watched only when enabled and cookies are in use", () => {
  const base = { libraryRoot: "/Lib", maxHeight: 1080 };
  const url = { url: "https://youtu.be/x" };
  assert.ok(buildYtDlpArgs(url, { ...base, cookiesBrowser: "brave", markWatched: true }).includes("--mark-watched"));
  assert.ok(!buildYtDlpArgs(url, { ...base, cookiesBrowser: "brave", markWatched: false }).includes("--mark-watched"));
  assert.ok(!buildYtDlpArgs(url, { ...base, cookiesBrowser: "none", markWatched: true }).includes("--mark-watched"));
  assert.ok(!buildYtDlpArgs(url, { ...base, cookiesBrowser: "brave" }).includes("--mark-watched"));
});

test("buildYtDlpArgs forces progress output, which --print would otherwise silence", () => {
  const a = buildYtDlpArgs({ url: "https://youtu.be/x" }, { libraryRoot: "/Lib", maxHeight: 1080, cookiesBrowser: "none" });
  assert.ok(a.includes("--print"));
  assert.ok(a.includes("--progress"), "missing --progress: yt-dlp hides progress when --print is used");
});

test("buildYtDlpArgs enables the remote JS challenge solver (needed for SABR-only accounts)", () => {
  const a = buildYtDlpArgs({ url: "https://youtu.be/x" }, { libraryRoot: "/Lib", maxHeight: 1080, cookiesBrowser: "brave" });
  const i = a.indexOf("--remote-components");
  assert.ok(i >= 0, "missing --remote-components");
  assert.equal(a[i + 1], "ejs:github");
  assert.equal(a.at(-1), "https://youtu.be/x");
});

test("buildYtDlpArgs", () => {
  const a = buildYtDlpArgs(
    { url: "https://youtu.be/x" },
    { libraryRoot: "/Lib", maxHeight: 720, cookiesBrowser: "safari" },
  );
  assert.equal(a.at(-1), "https://youtu.be/x");
  assert.deepEqual(
    a.slice(a.indexOf("--cookies-from-browser"), a.indexOf("--cookies-from-browser") + 2),
    ["--cookies-from-browser", "safari"],
  );
  assert.ok(a.includes("bv*[height<=720][vcodec^=avc1]+ba[ext=m4a]/bv*[height<=720]+ba/b[height<=720]"));
  assert.deepEqual(a.slice(a.indexOf("-P"), a.indexOf("-P") + 2), ["-P", "/Lib"]);
  assert.ok(a.includes(OUTPUT_TEMPLATE));
});

test("parse progress and final path", () => {
  assert.equal(parseProgressLine("MIYUTU_PROGRESS  42.5%"), 42.5);
  assert.equal(
    parseFinalPath("MIYUTU_FILE /Lib/Ch/Season 2026/Ch - 2026-11-20 - T [x].mp4"),
    "/Lib/Ch/Season 2026/Ch - 2026-11-20 - T [x].mp4",
  );
  assert.equal(parseProgressLine("[youtube] x: Downloading webpage"), null);
});

test("parseTagsLine parses the JSON array of tags", () => {
  assert.deepEqual(parseTagsLine('MIYUTU_TAGS ["x","y"]'), ["x", "y"]);
});

test("parseTagsLine returns [] on NA, null or any non-array payload instead of throwing", () => {
  assert.deepEqual(parseTagsLine("MIYUTU_TAGS NA"), []);
  assert.deepEqual(parseTagsLine("MIYUTU_TAGS null"), []);
  assert.deepEqual(parseTagsLine("MIYUTU_TAGS {\"a\":1}"), []);
  assert.deepEqual(parseTagsLine("MIYUTU_TAGS "), []);
});

test("parseTagsLine returns null when the line has no MIYUTU_TAGS prefix", () => {
  assert.equal(parseTagsLine("other"), null);
  assert.equal(parseTagsLine("MIYUTU_FILE /Lib/x.mp4"), null);
});

test("buildYtDlpArgs prints tags before the file path", () => {
  const a = buildYtDlpArgs(
    { url: "https://youtu.be/x" },
    { libraryRoot: "/Lib", maxHeight: 1080, cookiesBrowser: "none" },
  );
  assert.ok(a.includes("after_move:MIYUTU_TAGS %(tags)j"));
  const tagsIdx = a.indexOf("after_move:MIYUTU_TAGS %(tags)j");
  const fileIdx = a.indexOf("after_move:MIYUTU_FILE %(filepath)s");
  assert.ok(tagsIdx >= 0, "missing tags print");
  assert.ok(fileIdx > tagsIdx, "tags print must come before the file print");
});

function fakeChild() {
  const child = new EventEmitter() as EventEmitter & {
    stdout: PassThrough;
    stderr: PassThrough;
  };
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  return {
    child,
    close(code: number | null, signal: NodeJS.Signals | null) {
      child.emit("exit", code, signal);
      child.emit("close", code, signal);
    },
  };
}

test("line buffering preserves a line split across stdout chunks", async () => {
  const { child, close } = fakeChild();
  const run = createYtDlpRunner(() => child);
  const lines: string[] = [];

  const promise = run([], (line) => lines.push(line));

  child.stdout.write("MIYUTU_FILE /Lib/Ch/Season 2026/Ch - 2026-11-20 - ");
  child.stdout.write("T [x].mp4\n");
  child.stdout.end();
  child.stderr.end();
  close(0, null);

  const result = await promise;
  assert.equal(result.code, 0);
  assert.deepEqual(lines, ["MIYUTU_FILE /Lib/Ch/Season 2026/Ch - 2026-11-20 - T [x].mp4"]);
});

test("signal termination reports a non-zero code and appends signal to stderr tail", async () => {
  const { child, close } = fakeChild();
  const run = createYtDlpRunner(() => child);

  const promise = run([], () => {});
  child.stderr.write("first error\n");
  child.stderr.end();
  child.stdout.end();
  close(null, "SIGTERM");

  const result = await promise;
  assert.notEqual(result.code, 0);
  assert.ok(result.stderrTail.some((line) => line.includes("SIGTERM")));
});
