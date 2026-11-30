import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { PassThrough } from "node:stream";
import {
  buildYtDlpArgs,
  createYtDlpRunner,
  OUTPUT_TEMPLATE,
  parseDetailsLine,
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

test("parseDetailsLine returns null only when the prefix is absent", () => {
  assert.equal(parseDetailsLine("other"), null);
  assert.equal(parseDetailsLine("MIYUTU_FILE /Lib/x.mp4"), null);
  // Cross-check: the tags parser must not consume a details line.
  assert.equal(parseTagsLine("MIYUTU_DETAILS {}"), null);
  assert.notEqual(parseDetailsLine("MIYUTU_DETAILS {}"), null);
});

test("parseDetailsLine turns NA, null and non-object payloads into an empty answer", () => {
  assert.deepEqual(parseDetailsLine("MIYUTU_DETAILS NA"), { description: null, chapters: [] });
  assert.deepEqual(parseDetailsLine("MIYUTU_DETAILS null"), { description: null, chapters: [] });
  assert.deepEqual(parseDetailsLine('MIYUTU_DETAILS {"description":null,"chapters":null}'), {
    description: null,
    chapters: [],
  });
  assert.deepEqual(parseDetailsLine("MIYUTU_DETAILS {}"), { description: null, chapters: [] });
  assert.deepEqual(parseDetailsLine("MIYUTU_DETAILS [1,2,3]"), { description: null, chapters: [] });
  assert.deepEqual(parseDetailsLine("MIYUTU_DETAILS garbage"), { description: null, chapters: [] });
});

test("parseDetailsLine keeps the description with newlines, quotes and emoji", () => {
  const payload = 'MIYUTU_DETAILS {"description":"Línea 1\\n\\"quote\\" 🎬\\nfin","chapters":null}';
  assert.deepEqual(parseDetailsLine(payload), { description: 'Línea 1\n"quote" 🎬\nfin', chapters: [] });
});

test("parseDetailsLine turns an empty or whitespace-only description into null", () => {
  assert.equal(parseDetailsLine('MIYUTU_DETAILS {"description":"","chapters":[]}')?.description, null);
  assert.equal(parseDetailsLine('MIYUTU_DETAILS {"description":"  \\n ", "chapters":[]}')?.description, null);
});

test("parseDetailsLine normalizes chapters: drop invalid, sort by start, end from the next start", () => {
  const payload =
    'MIYUTU_DETAILS {"description":"d","chapters":[' +
    '{"start_time":95,"title":"Parte 2"},' +
    '{"start_time":0,"title":" Intro "},' +
    '{"start_time":5,"title":""},' + // blank title after trimming
    '{"start_time":10,"title":"   "},' + // whitespace-only title
    '{"title":"no start"},' +
    '{"start_time":null,"title":"null start"},' +
    '{"start_time":NaN,"title":"NaN start"},' +
    '{"start_time":-3,"title":"negative"},' +
    'null,' +
    '"text"' +
    "]}";
  assert.deepEqual(parseDetailsLine(payload), {
    description: "d",
    chapters: [
      { start: 0, end: 95, title: "Intro" },
      { start: 95, end: null, title: "Parte 2" },
    ],
  });
});

test("parseDetailsLine keeps the payload when a bare NaN appears inside a chapter", () => {
  // Python's json.dumps prints non-finite floats as bare NaN, which JSON.parse rejects.
  const payload =
    'MIYUTU_DETAILS {"description": "Keep me", "chapters": [{"start_time": NaN, "title": "bad"}, {"start_time": 5, "title": "ok"}]}';
  assert.deepEqual(parseDetailsLine(payload), {
    description: "Keep me",
    chapters: [{ start: 5, end: null, title: "ok" }],
  });
});

test("parseDetailsLine does not replace NaN-like text inside string literals", () => {
  const payload = 'MIYUTU_DETAILS {"description":"NaN Infinity -Infinity stay","chapters":[]}';
  assert.deepEqual(parseDetailsLine(payload), { description: "NaN Infinity -Infinity stay", chapters: [] });
});

test("parseDetailsLine uses the last chapter's finite end_time", () => {
  const payload = 'MIYUTU_DETAILS {"description":"d","chapters":[{"start_time":0,"end_time":30,"title":"a"},{"start_time":30,"end_time":null,"title":"b"}]}';
  assert.deepEqual(parseDetailsLine(payload), {
    description: "d",
    chapters: [
      { start: 0, end: 30, title: "a" },
      { start: 30, end: null, title: "b" },
    ],
  });
  // An Infinity end_time on the last chapter still ends up null.
  const infinite = 'MIYUTU_DETAILS {"description":"d","chapters":[{"start_time":0,"end_time":Infinity,"title":"a"}]}';
  assert.deepEqual(parseDetailsLine(infinite), {
    description: "d",
    chapters: [{ start: 0, end: null, title: "a" }],
  });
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

test("buildYtDlpArgs prints details before the tags and file prints, and keeps every existing arg", () => {
  const a = buildYtDlpArgs({ url: "https://youtu.be/x" }, { libraryRoot: "/Lib", maxHeight: 1080, cookiesBrowser: "none" });
  assert.deepEqual(a, [
    "--newline",
    "--progress",
    "--no-playlist",
    "--remote-components",
    "ejs:github",
    "--progress-template",
    "download:MIYUTU_PROGRESS %(progress._percent_str)s",
    "-f",
    "bv*[height<=1080][vcodec^=avc1]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080]",
    "--merge-output-format",
    "mp4",
    "--write-thumbnail",
    "--convert-thumbnails",
    "jpg",
    "-P",
    "/Lib",
    "-o",
    OUTPUT_TEMPLATE,
    "--print",
    "after_move:MIYUTU_DETAILS %(.{description,chapters})j",
    "--print",
    "after_move:MIYUTU_TAGS %(tags)j",
    "--print",
    "after_move:MIYUTU_FILE %(filepath)s",
    "https://youtu.be/x",
  ]);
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
