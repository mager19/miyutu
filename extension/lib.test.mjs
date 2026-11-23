import assert from "node:assert/strict";
import test from "node:test";
import { apiBase, isYouTubeVideoUrl } from "./lib.js";

test("isYouTubeVideoUrl", () => {
  assert.equal(isYouTubeVideoUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), true);
  assert.equal(isYouTubeVideoUrl("https://youtu.be/dQw4w9WgXcQ"), true);
  assert.equal(isYouTubeVideoUrl("https://www.youtube.com/@channel"), false);
});

test("isYouTubeVideoUrl accepts the same shapes as parseVideoId", () => {
  assert.equal(isYouTubeVideoUrl("https://m.youtube.com/watch?v=abc123&t=30s"), true);
  assert.equal(isYouTubeVideoUrl("https://music.youtube.com/watch?v=abc123"), true);
  assert.equal(isYouTubeVideoUrl("https://youtube-nocookie.com/embed/abc123"), true);
  assert.equal(isYouTubeVideoUrl("https://www.youtube.com/shorts/abc123"), true);
  assert.equal(isYouTubeVideoUrl("https://www.youtube.com/live/abc123"), true);
  assert.equal(isYouTubeVideoUrl("https://www.youtube.com/embed/abc123"), true);
  assert.equal(isYouTubeVideoUrl("https://youtu.be/"), false);
  assert.equal(isYouTubeVideoUrl("https://www.youtube.com/watch?v="), false);
  assert.equal(isYouTubeVideoUrl("https://www.youtube.com/shorts/"), false);
  assert.equal(isYouTubeVideoUrl("https://www.youtube.com/"), false);
  assert.equal(isYouTubeVideoUrl("https://example.com/watch?v=abc123"), false);
  assert.equal(isYouTubeVideoUrl("not a url"), false);
});

test("apiBase", () => assert.equal(apiBase(8765), "http://localhost:8765"));
