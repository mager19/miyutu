import assert from "node:assert/strict";
import test from "node:test";
import { parseChannelRef, parsePlaylistId, parseVideoId } from "./urls.ts";

test("parseVideoId variants", () => {
  for (const u of [
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1",
    "https://youtu.be/dQw4w9WgXcQ",
    "https://www.youtube.com/shorts/dQw4w9WgXcQ",
    "https://m.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://music.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://www.youtube.com/live/dQw4w9WgXcQ",
    "https://www.youtube.com/embed/dQw4w9WgXcQ",
  ]) {
    assert.equal(parseVideoId(u), "dQw4w9WgXcQ", u);
  }
  assert.equal(parseVideoId("https://example.com/watch?v=x"), null);
  assert.equal(parseVideoId("not a url"), null);
  assert.equal(parseVideoId("https://www.youtube.com/"), null);
  assert.equal(parseVideoId("https://www.youtube.com/watch"), null);
});

test("parsePlaylistId reads the list param", () => {
  assert.equal(
    parsePlaylistId("https://www.youtube.com/playlist?list=PLabcdefghijklmnop"),
    "PLabcdefghijklmnop",
  );
  assert.equal(parsePlaylistId("https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLabc123"), "PLabc123");
  assert.equal(parsePlaylistId("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), null);
  assert.equal(parsePlaylistId("not a url"), null);
});

test("parseChannelRef", () => {
  assert.deepEqual(parseChannelRef("https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv"), {
    kind: "id",
    channelId: "UCabcdefghijklmnopqrstuv",
  });
  assert.equal(parseChannelRef("https://www.youtube.com/@somehandle")?.kind, "page");
  assert.deepEqual(parseChannelRef("https://www.youtube.com/@somehandle"), {
    kind: "page",
    url: "https://www.youtube.com/@somehandle",
  });
  assert.equal(parseChannelRef("https://www.youtube.com/c/SomeName")?.kind, "page");
  assert.equal(parseChannelRef("https://www.youtube.com/user/SomeName")?.kind, "page");
  assert.deepEqual(parseChannelRef("https://youtu.be/dQw4w9WgXcQ"), {
    kind: "video",
    url: "https://youtu.be/dQw4w9WgXcQ",
  });
  assert.deepEqual(parseChannelRef("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), {
    kind: "video",
    url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  });
  assert.equal(parseChannelRef("https://example.com/@x"), null);
  assert.equal(parseChannelRef("https://www.youtube.com/"), null);
  assert.equal(parseChannelRef("not a url"), null);
});
