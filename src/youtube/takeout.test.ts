import assert from "node:assert/strict";
import test from "node:test";
import { parseTakeoutCsv } from "./takeout.ts";

test("parseTakeoutCsv handles quoted commas and blanks", () => {
  const rows = parseTakeoutCsv(
    'Channel Id,Channel Url,Channel Title\nUCa,http://www.youtube.com/channel/UCa,"Hello, World"\n\nbad,x,y\n',
  );
  assert.deepEqual(rows, [{ channelId: "UCa", url: "http://www.youtube.com/channel/UCa", title: "Hello, World" }]);
});

test("parseTakeoutCsv handles CRLF and escaped quotes", () => {
  const rows = parseTakeoutCsv(
    'Channel Id,Channel Url,Channel Title\r\nUCa,https://www.youtube.com/channel/UCa,"The ""Big"" Shop"\r\n',
  );
  assert.deepEqual(rows, [{ channelId: "UCa", url: "https://www.youtube.com/channel/UCa", title: 'The "Big" Shop' }]);
});

test("parseTakeoutCsv keeps newlines inside quoted fields", () => {
  const rows = parseTakeoutCsv(
    'Channel Id,Channel Url,Channel Title\nUCa,https://www.youtube.com/channel/UCa,"two\nlines"\n',
  );
  assert.deepEqual(rows, [{ channelId: "UCa", url: "https://www.youtube.com/channel/UCa", title: "two\nlines" }]);
});

test("parseTakeoutCsv skips the header alone and non-UC rows", () => {
  assert.deepEqual(parseTakeoutCsv("Channel Id,Channel Url,Channel Title\n"), []);
  assert.deepEqual(
    parseTakeoutCsv("Channel Id,Channel Url,Channel Title\nx,https://example.com,Not a channel\n"),
    [],
  );
});

test("parseTakeoutCsv tolerates a missing trailing newline and short rows", () => {
  const rows = parseTakeoutCsv("Channel Id,Channel Url,Channel Title\nUCa,https://www.youtube.com/channel/UCa,Shop");
  assert.deepEqual(rows, [{ channelId: "UCa", url: "https://www.youtube.com/channel/UCa", title: "Shop" }]);
  const short = parseTakeoutCsv("Channel Id,Channel Url,Channel Title\nUCb");
  assert.deepEqual(short, [{ channelId: "UCb", url: "", title: "" }]);
});
