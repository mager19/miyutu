import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ChannelPageError, parseChannelPage } from "./channel-page.ts";

const here = dirname(fileURLToPath(import.meta.url));
const readFixture = (name: string): string => readFileSync(join(here, "fixtures", name), "utf8");

test("parseChannelPage reads canonical, og:title and og:image", () => {
  const page = parseChannelPage(readFixture("channel-page.html"));
  assert.equal(page.channelId, "UCxxxxxxxxxxxxxxxxxxxxxx");
  assert.equal(page.title, "Walter & Sons Workshop"); // &amp; decoded
  assert.equal(page.thumbnailUrl, "https://yt3.googleusercontent.com/UCxxxxxxxxxxxxxxxxxxxxxx=176-c-k-c0x00ffffff-no-rj");
});

test("parseChannelPage falls back to og:url when there is no canonical link", () => {
  const page = parseChannelPage(
    `<html><head>
      <meta property="og:url" content="https://www.youtube.com/channel/UCfallbackid0000000000">
    </head></html>`,
  );
  assert.equal(page.channelId, "UCfallbackid0000000000");
  assert.equal(page.title, "");
  assert.equal(page.thumbnailUrl, null);
});

test("parseChannelPage throws when there is no channel id", () => {
  assert.throws(
    () => parseChannelPage('<html><head><meta property="og:title" content="Nope"></head></html>'),
    ChannelPageError,
  );
});
