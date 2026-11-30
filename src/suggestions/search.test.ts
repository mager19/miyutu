import assert from "node:assert/strict";
import test from "node:test";
import type { RunYtDlp } from "../download/ytdlp.ts";
import { buildFeedArgs, buildSearchArgs, fetchFeed, FEED_MAX_ITEMS, parseResultLine, searchTopic } from "./search.ts";

test("buildSearchArgs builds a flat search with the Spanish extractor arg", () => {
  const relevance = buildSearchArgs("viajes brasil", "relevance");
  assert.deepEqual(relevance, [
    "--flat-playlist",
    "--extractor-args",
    "youtube:lang=es",
    "--print",
    "MIYUTU_RESULT %(.{id,title,channel,channel_id,duration,view_count,url})j",
    "ytsearch10:viajes brasil",
  ]);

  // yt-dlp dropped the ytsearchdate extractor, so date mode uses YouTube's
  // own results page sorted by upload date (sp=CAI%3D), capped at 10.
  const date = buildSearchArgs("viajes por brasil", "date");
  assert.equal(date.at(-1), "https://www.youtube.com/results?search_query=viajes%20por%20brasil&sp=CAI%3D");
  assert.ok(date.includes("youtube:lang=es"));
  assert.deepEqual(date.slice(date.indexOf("--playlist-end"), date.indexOf("--playlist-end") + 2), ["--playlist-end", "10"]);
  assert.ok(!date.some((a) => a.startsWith("ytsearchdate")));
});

test("buildFeedArgs reads the signed-in home feed with browser cookies", () => {
  const args = buildFeedArgs("brave");
  assert.equal(args.at(-1), ":ytrec");
  assert.deepEqual(args.slice(args.indexOf("--cookies-from-browser"), args.indexOf("--cookies-from-browser") + 2), [
    "--cookies-from-browser",
    "brave",
  ]);
  assert.ok(args.includes("--flat-playlist"));
  assert.ok(args.includes("MIYUTU_RESULT %(.{id,title,channel,channel_id,duration,view_count,url})j"));
  assert.deepEqual(args.slice(args.indexOf("--playlist-end"), args.indexOf("--playlist-end") + 2), [
    "--playlist-end",
    String(FEED_MAX_ITEMS),
  ]);
});

test("fetchFeed collects results and reports errors like searchTopic", async () => {
  const seen: string[][] = [];
  const ok: RunYtDlp = async (args, onLine) => {
    seen.push(args);
    onLine('MIYUTU_RESULT {"id":"f1","title":"Feed","duration":600}');
    return { code: 0, stderrTail: [] };
  };
  const good = await fetchFeed(ok, "brave");
  assert.equal(good.error, null);
  assert.deepEqual(good.results.map((r) => r.videoId), ["f1"]);
  assert.equal(seen[0].at(-1), ":ytrec");

  const failing: RunYtDlp = async () => ({ code: 1, stderrTail: ["ERROR: login required"] });
  assert.deepEqual(await fetchFeed(failing, "brave"), { results: [], error: "ERROR: login required" });
});

test("parseResultLine maps a valid line to a SearchResult", () => {
  const line =
    'MIYUTU_RESULT {"id":"abc","title":"Un video","channel":"Alguien","channel_id":"UC123","duration":150,"view_count":4200,"url":"https://www.youtube.com/watch?v=abc"}';
  assert.deepEqual(parseResultLine(line), {
    videoId: "abc",
    title: "Un video",
    channelId: "UC123",
    channelTitle: "Alguien",
    duration: 150,
    viewCount: 4200,
    url: "https://www.youtube.com/watch?v=abc",
  });
});

test("parseResultLine turns non-numeric numbers and empty channel ids into null", () => {
  assert.deepEqual(parseResultLine('MIYUTU_RESULT {"id":"a","title":"t","duration":"NA"}'), {
    videoId: "a",
    title: "t",
    channelId: null,
    channelTitle: null,
    duration: null,
    viewCount: null,
    url: "",
  });

  assert.equal(parseResultLine('MIYUTU_RESULT {"id":"a","title":"t","channel_id":"","view_count":"NA"}')?.channelId, null);
  assert.equal(parseResultLine('MIYUTU_RESULT {"id":"a","title":"t","view_count":"NA"}')?.viewCount, null);
});

test("parseResultLine returns null for garbage, missing prefix or missing fields", () => {
  assert.equal(parseResultLine("MIYUTU_RESULT NA"), null);
  assert.equal(parseResultLine("other"), null);
  assert.equal(parseResultLine('MIYUTU_RESULT {"id": broken'), null);
  assert.equal(parseResultLine('MIYUTU_RESULT {"title":"t"}'), null);
  assert.equal(parseResultLine('MIYUTU_RESULT {"id":"a"}'), null);
});

test("searchTopic collects parsed results on success", async () => {
  const run: RunYtDlp = async (_args, onLine) => {
    onLine('MIYUTU_RESULT {"id":"a","title":"t","duration":100}');
    onLine("noise");
    return { code: 0, stderrTail: [] };
  };

  const { results, error } = await searchTopic(run, "viajes brasil", "relevance");
  assert.equal(error, null);
  assert.deepEqual(results, [
    { videoId: "a", title: "t", channelId: null, channelTitle: null, duration: 100, viewCount: null, url: "" },
  ]);
});

test("searchTopic reports the last ERROR line on a non-zero exit", async () => {
  const run: RunYtDlp = async () => ({ code: 1, stderrTail: ["WARNING: x", "ERROR: boom"] });
  const { results, error } = await searchTopic(run, "viajes brasil", "date");
  assert.deepEqual(results, []);
  assert.equal(error, "ERROR: boom");
});

test("searchTopic falls back to the exit code when there is no ERROR line", async () => {
  const run: RunYtDlp = async () => ({ code: 2, stderrTail: ["WARNING: x"] });
  const { error } = await searchTopic(run, "viajes brasil", "relevance");
  assert.equal(error, "yt-dlp exited 2");
});

test("searchTopic turns a rejected run into an error and never throws", async () => {
  const run: RunYtDlp = async () => {
    throw new Error("spawn failed");
  };
  const { results, error } = await searchTopic(run, "viajes brasil", "date");
  assert.deepEqual(results, []);
  assert.equal(error, "spawn failed");
});
