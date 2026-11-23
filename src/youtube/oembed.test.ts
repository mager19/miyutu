import assert from "node:assert/strict";
import test from "node:test";
import { HttpError } from "./feed.ts";
import { fetchOEmbed, oembedUrl } from "./oembed.ts";

test("fetchOEmbed returns null on HTTP error", async () => {
  assert.equal(
    await fetchOEmbed(async () => {
      throw new HttpError(404);
    }, "https://youtu.be/x"),
    null,
  );
});

test("fetchOEmbed returns null on network and JSON errors", async () => {
  assert.equal(
    await fetchOEmbed(async () => {
      throw new Error("connection reset");
    }, "https://youtu.be/x"),
    null,
  );
  assert.equal(await fetchOEmbed(async () => "<html>not json</html>", "https://youtu.be/x"), null);
  assert.equal(await fetchOEmbed(async () => '{"title": 3}', "https://youtu.be/x"), null);
});

test("fetchOEmbed maps the fields and requests the right URL", async () => {
  const seen: string[] = [];
  const result = await fetchOEmbed(async (url) => {
    seen.push(url);
    return JSON.stringify({
      title: "Restoring a hand plane",
      author_name: "Walter & Sons Workshop",
      author_url: "https://www.youtube.com/@walterandsons",
      width: 480,
      height: 270,
    });
  }, "https://youtu.be/dQw4w9WgXcQ");
  assert.deepEqual(result, {
    title: "Restoring a hand plane",
    authorName: "Walter & Sons Workshop",
    authorUrl: "https://www.youtube.com/@walterandsons",
  });
  assert.deepEqual(seen, [
    "https://www.youtube.com/oembed?url=https%3A%2F%2Fyoutu.be%2FdQw4w9WgXcQ&format=json",
  ]);
});

test("oembedUrl encodes the video url", () => {
  assert.equal(
    oembedUrl("https://www.youtube.com/watch?v=dQ w&x=1"),
    "https://www.youtube.com/oembed?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DdQ%20w%26x%3D1&format=json",
  );
});
