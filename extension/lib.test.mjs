import assert from "node:assert/strict";
import test from "node:test";
import { apiBase, channelRootUrl, isYouTubeVideoUrl } from "./lib.js";

test("channelRootUrl returns the channel root for channel URLs", () => {
  assert.equal(channelRootUrl("https://www.youtube.com/@rawroger"), "https://www.youtube.com/@rawroger");
  assert.equal(channelRootUrl("https://www.youtube.com/@rawroger/videos?view=0"), "https://www.youtube.com/@rawroger");
  assert.equal(
    channelRootUrl("https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv/featured"),
    "https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv",
  );
  assert.equal(channelRootUrl("https://m.youtube.com/c/SomeName"), "https://www.youtube.com/c/SomeName");
  assert.equal(channelRootUrl("https://www.youtube.com/user/olduser/about"), "https://www.youtube.com/user/olduser");
});

test("channelRootUrl rejects non-channel URLs", () => {
  assert.equal(channelRootUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), null);
  assert.equal(channelRootUrl("https://www.youtube.com/feed/subscriptions"), null);
  assert.equal(channelRootUrl("https://www.youtube.com/@"), null);
  assert.equal(channelRootUrl("https://www.youtube.com/channel/notanid"), null);
  assert.equal(channelRootUrl("https://www.youtube.com/c/"), null);
  assert.equal(channelRootUrl("https://example.com/@rawroger"), null);
  assert.equal(channelRootUrl("not a url"), null);
});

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
