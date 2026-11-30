import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";

const source = readFileSync(join(import.meta.dirname, "..", "public", "watch-text.js"), "utf8");

// watch-text.js is a classic script that only assigns globalThis.WatchText, so
// it can be loaded into a bare VM context and read back without a DOM.
function loadWatchText() {
  const sandbox: Record<string, unknown> = {};
  const context = createContext(sandbox);
  runInContext(source, context);
  return sandbox.WatchText as {
    parseTimestamp: (text: string) => number | null;
    splitDescription: (text: string) => Array<
      | { type: "text"; value: string }
      | { type: "link"; href: string; value: string }
      | { type: "time"; seconds: number; value: string }
    >;
    currentChapterIndex: (chapters: Array<{ start: number }>, t: number) => number;
  };
}

test("parseTimestamp accepts m:ss, mm:ss and h:mm:ss", () => {
  const { parseTimestamp } = loadWatchText();
  assert.equal(parseTimestamp("1:23"), 83);
  assert.equal(parseTimestamp("01:23"), 83);
  assert.equal(parseTimestamp("1:02:03"), 3723);
  assert.equal(parseTimestamp("1:23:45"), 5025);
  assert.equal(parseTimestamp("00:00:00"), 0);
  assert.equal(parseTimestamp("10:00:00"), 36000);
  assert.equal(parseTimestamp("0:00"), 0);
});

test("parseTimestamp rejects ratios, out-of-range and malformed values", () => {
  const { parseTimestamp } = loadWatchText();
  assert.equal(parseTimestamp("16:9"), null);
  assert.equal(parseTimestamp("1:75"), null);
  assert.equal(parseTimestamp("0:60"), null);
  assert.equal(parseTimestamp("1:60:00"), null);
  assert.equal(parseTimestamp("123:45"), null);
  assert.equal(parseTimestamp("1:2:03"), null);
  assert.equal(parseTimestamp(""), null);
  assert.equal(parseTimestamp("a:bc"), null);
  assert.equal(parseTimestamp("100:00"), null);
});

test("splitDescription renders XSS payloads as plain text", () => {
  const { splitDescription } = loadWatchText();
  assert.deepEqual(splitDescription('<img src=x onerror=alert(1)>'), [
    { type: "text", value: '<img src=x onerror=alert(1)>' },
  ]);
  assert.deepEqual(splitDescription("javascript:alert(1)"), [
    { type: "text", value: "javascript:alert(1)" },
  ]);
  assert.deepEqual(splitDescription("data:text/html,<script>alert(1)</script>"), [
    { type: "text", value: "data:text/html,<script>alert(1)</script>" },
  ]);
});

test("splitDescription only links http and https URLs", () => {
  const { splitDescription } = loadWatchText();
  assert.deepEqual(splitDescription("javascript:https://evil.com"), [
    { type: "text", value: "javascript:" },
    { type: "link", href: "https://evil.com", value: "https://evil.com" },
  ]);
  assert.deepEqual(splitDescription("(see https://x.com)"), [
    { type: "text", value: "(see " },
    { type: "link", href: "https://x.com", value: "https://x.com" },
    { type: "text", value: ")" },
  ]);
  // Trailing punctuation stays out of the link.
  assert.deepEqual(splitDescription("https://example.com/a?t=1:23."), [
    { type: "link", href: "https://example.com/a?t=1:23", value: "https://example.com/a?t=1:23" },
    { type: "text", value: "." },
  ]);
  // An angle bracket ends the URL.
  assert.deepEqual(splitDescription("https://a.com/x<b>"), [
    { type: "link", href: "https://a.com/x", value: "https://a.com/x" },
    { type: "text", value: "<b>" },
  ]);
});

test("splitDescription finds timestamps only on word boundaries", () => {
  const { splitDescription } = loadWatchText();
  assert.deepEqual(splitDescription("Intro 0:00\nPart 1:23"), [
    { type: "text", value: "Intro " },
    { type: "time", seconds: 0, value: "0:00" },
    { type: "text", value: "\nPart " },
    { type: "time", seconds: 83, value: "1:23" },
  ]);
  // Ratios (single-digit seconds) are not timestamps.
  assert.deepEqual(splitDescription("ratio 16:9"), [{ type: "text", value: "ratio 16:9" }]);
  // A timestamp must start and end on a word boundary.
  assert.deepEqual(splitDescription("abc1:23"), [{ type: "text", value: "abc1:23" }]);
  assert.deepEqual(splitDescription("1:23abc"), [{ type: "text", value: "1:23abc" }]);
  assert.deepEqual(splitDescription("foo1:02:03"), [{ type: "text", value: "foo1:02:03" }]);
  assert.deepEqual(splitDescription("100:00 long"), [{ type: "text", value: "100:00 long" }]);
  assert.deepEqual(splitDescription("1:2:03"), [{ type: "text", value: "1:2:03" }]);
  // Non-alphanumeric neighbours count as boundaries.
  assert.deepEqual(splitDescription("t=1:23"), [
    { type: "text", value: "t=" },
    { type: "time", seconds: 83, value: "1:23" },
  ]);
  assert.deepEqual(splitDescription("x:1:23"), [
    { type: "text", value: "x:" },
    { type: "time", seconds: 83, value: "1:23" },
  ]);
  assert.deepEqual(splitDescription("e-1:23"), [
    { type: "text", value: "e-" },
    { type: "time", seconds: 83, value: "1:23" },
  ]);
  assert.deepEqual(splitDescription("1:23-2:45"), [
    { type: "time", seconds: 83, value: "1:23" },
    { type: "text", value: "-" },
    { type: "time", seconds: 165, value: "2:45" },
  ]);
  assert.deepEqual(splitDescription("a 1:23. b"), [
    { type: "text", value: "a " },
    { type: "time", seconds: 83, value: "1:23" },
    { type: "text", value: ". b" },
  ]);
});

test("splitDescription handles a link and a timestamp on the same line", () => {
  const { splitDescription } = loadWatchText();
  assert.deepEqual(splitDescription("Watch https://x.com at 1:23"), [
    { type: "text", value: "Watch " },
    { type: "link", href: "https://x.com", value: "https://x.com" },
    { type: "text", value: " at " },
    { type: "time", seconds: 83, value: "1:23" },
  ]);
});

test("splitDescription reconstructs the input from segment values", () => {
  const { splitDescription } = loadWatchText();
  const text = "Intro 0:00. See https://example.com/a?t=1:23 and Part 1:23 (http://x.com). ratio 16:9";
  assert.equal(splitDescription(text).map((segment) => segment.value).join(""), text);
});

test("currentChapterIndex returns the chapter under the playhead", () => {
  const { currentChapterIndex } = loadWatchText();
  const chapters = [{ start: 0 }, { start: 95 }, { start: 200 }];
  assert.equal(currentChapterIndex(chapters, -1), -1);
  assert.equal(currentChapterIndex(chapters, 0), 0);
  assert.equal(currentChapterIndex(chapters, 94.9), 0);
  assert.equal(currentChapterIndex(chapters, 95), 1);
  assert.equal(currentChapterIndex(chapters, 1e6), 2);
});

test("currentChapterIndex handles empty, before-first and malformed input", () => {
  const { currentChapterIndex } = loadWatchText();
  assert.equal(currentChapterIndex([], 0), -1);
  assert.equal(currentChapterIndex([{ start: 10 }], 5), -1);
  assert.equal(currentChapterIndex([{ start: 10 }], NaN), -1);
  assert.equal(currentChapterIndex([{ start: 10 }], Number.POSITIVE_INFINITY), -1);
  // Unsorted chapters are treated as invalid rather than guessed.
  assert.equal(currentChapterIndex([{ start: 100 }, { start: 0 }, { start: 50 }], 60), -1);
});
