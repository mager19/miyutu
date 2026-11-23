import assert from "node:assert";
import { describe, test } from "node:test";
import { contentTypeFor, parseRange } from "./range.ts";

describe("parseRange", () => {
  const size = 1000;

  test("undefined returns full", () => {
    assert.deepStrictEqual(parseRange(undefined, size), { kind: "full" });
  });

  test("bytes=0- returns the whole resource", () => {
    assert.deepStrictEqual(parseRange("bytes=0-", size), { kind: "partial", start: 0, end: 999 });
  });

  test("bytes=100-199 returns the requested range", () => {
    assert.deepStrictEqual(parseRange("bytes=100-199", size), { kind: "partial", start: 100, end: 199 });
  });

  test("bytes=-200 returns the last 200 bytes", () => {
    assert.deepStrictEqual(parseRange("bytes=-200", size), { kind: "partial", start: 800, end: 999 });
  });

  test("bytes=500-5000 clamps to the end of the resource", () => {
    assert.deepStrictEqual(parseRange("bytes=500-5000", size), { kind: "partial", start: 500, end: 999 });
  });

  test("bytes=1000- is unsatisfiable", () => {
    assert.deepStrictEqual(parseRange("bytes=1000-", size), { kind: "unsatisfiable" });
  });

  test("multi-range requests fall back to full", () => {
    assert.deepStrictEqual(parseRange("bytes=0-1,5-6", size), { kind: "full" });
  });

  test("non-bytes units fall back to full", () => {
    assert.deepStrictEqual(parseRange("items=0-1", size), { kind: "full" });
  });

  test("malformed headers fall back to full", () => {
    assert.deepStrictEqual(parseRange("bytes=", size), { kind: "full" });
    assert.deepStrictEqual(parseRange("bytes=abc", size), { kind: "full" });
    assert.deepStrictEqual(parseRange("bytes=50-40", size), { kind: "full" });
  });
});

describe("contentTypeFor", () => {
  test("maps common video extensions", () => {
    assert.equal(contentTypeFor("video.mp4"), "video/mp4");
    assert.equal(contentTypeFor("video.webm"), "video/webm");
    assert.equal(contentTypeFor("video.mkv"), "video/x-matroska");
  });

  test("unknown extensions default to octet-stream", () => {
    assert.equal(contentTypeFor("video.avi"), "application/octet-stream");
    assert.equal(contentTypeFor("no-extension"), "application/octet-stream");
  });
});
