import assert from "node:assert/strict";
import test from "node:test";
import { openDb } from "../db.ts";
import type { RunYtDlp } from "../download/ytdlp.ts";
import { listSuggestions } from "../store/suggestions.ts";
import { activateQuery, FEED_QUERY, FEED_REFRESH_MS, getTopic, listTopics, updateTopic } from "../store/topics.ts";
import { startSuggestionScheduler } from "./scheduler.ts";

const NOW = new Date("2026-11-23T00:00:00Z");
const LATER = new Date("2026-11-23T00:00:01Z");
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test("seed ignores topics that are not active or unknown", async () => {
  const db = openDb(":memory:");
  const { topic } = activateQuery(db, "tema apagado", NOW);
  updateTopic(db, topic.id, { status: "proposed" }, NOW);

  let runs = 0;
  const run: RunYtDlp = async () => {
    runs += 1;
    return { code: 0, stderrTail: [] };
  };
  const scheduler = startSuggestionScheduler({
    db,
    run,
    now: () => NOW,
    log: () => {},
    checkEveryMs: 3_600_000,
  });

  await scheduler.seed(topic.id);
  await scheduler.seed(999);
  assert.equal(runs, 0);
  scheduler.stop();
});

test("searches never overlap: a seed waits for the in-flight pass to resolve", async () => {
  const db = openDb(":memory:");
  const { topic } = activateQuery(db, "tema uno", NOW);

  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: string[][] = [];
  const run: RunYtDlp = async (args) => {
    calls.push(args);
    await gate;
    return { code: 0, stderrTail: [] };
  };
  const scheduler = startSuggestionScheduler({
    db,
    run,
    now: () => NOW,
    log: () => {},
    checkEveryMs: 3_600_000,
  });
  await delay(0);
  assert.equal(calls.length, 1, "the initial runDue search is in flight");

  const seeded = scheduler.seed(topic.id);
  await delay(0);
  assert.equal(calls.length, 1, "the seed does not start a second run yet");

  release();
  await seeded;
  assert.equal(calls.length, 2);
  assert.equal(calls[1].at(-1), "https://www.youtube.com/results?search_query=tema%20uno");

  const t = getTopic(db, topic.id);
  assert.ok(t?.seededAt !== null);
  assert.equal(t?.lastError, null);
  scheduler.stop();
});

test("a relevance success seeds the topic and stores suggestions", async () => {
  const db = openDb(":memory:");
  const { topic } = activateQuery(db, "viajes brasil", NOW);
  const run: RunYtDlp = async (_args, onLine) => {
    onLine(
      'MIYUTU_RESULT {"id":"vid1","title":"Un viaje","channel":"Otro canal","channel_id":"UCother","duration":600,"view_count":1234,"url":"https://www.youtube.com/watch?v=vid1"}',
    );
    return { code: 0, stderrTail: [] };
  };
  const scheduler = startSuggestionScheduler({
    db,
    run,
    now: () => NOW,
    log: () => {},
    checkEveryMs: 3_600_000,
  });

  await scheduler.seed(topic.id);

  const t = getTopic(db, topic.id);
  assert.ok(t?.seededAt !== null);
  assert.ok(t?.lastSearchedAt !== null);
  assert.equal(t?.lastError, null);

  const groups = listSuggestions(db);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].topic.id, topic.id);
  assert.equal(groups[0].items.length, 1);
  assert.equal(groups[0].items[0].videoId, "vid1");
  scheduler.stop();
});

test("a failing topic records last_error and the next topic is still searched", async () => {
  const db = openDb(":memory:");
  const { topic: failing } = activateQuery(db, "tema falla", NOW);
  const { topic: working } = activateQuery(db, "tema ok", LATER);

  const run: RunYtDlp = async (args, onLine) => {
    if (args.at(-1) === "https://www.youtube.com/results?search_query=tema%20falla") {
      return { code: 1, stderrTail: ["ERROR: boom"] };
    }
    onLine('MIYUTU_RESULT {"id":"vid2","title":"Otro","duration":300}');
    return { code: 0, stderrTail: [] };
  };
  const scheduler = startSuggestionScheduler({
    db,
    run,
    now: () => NOW,
    log: () => {},
    checkEveryMs: 3_600_000,
  });

  await scheduler.runDue();

  const bad = getTopic(db, failing.id);
  assert.equal(bad?.lastError, "ERROR: boom");
  assert.equal(bad?.seededAt, null, "an unseeded topic is retried on a later pass");
  assert.ok(bad?.lastSearchedAt !== null);

  const good = getTopic(db, working.id);
  assert.equal(good?.lastError, null);
  assert.ok(good?.seededAt !== null);

  const group = listSuggestions(db).find((g) => g.topic.id === working.id);
  assert.equal(group?.items.length, 1);
  assert.equal(group?.items[0].videoId, "vid2");
  scheduler.stop();
});

test("the scheduler runs periodically and stop() clears the timer", async () => {
  const db = openDb(":memory:");
  // A topic that never seeds stays due, so every pass performs one search.
  activateQuery(db, "tema roto", NOW);
  let runs = 0;
  const run: RunYtDlp = async () => {
    runs += 1;
    return { code: 1, stderrTail: ["ERROR: boom"] };
  };
  const scheduler = startSuggestionScheduler({
    db,
    run,
    now: () => NOW,
    log: () => {},
    checkEveryMs: 10,
  });

  await delay(40);
  assert.ok(runs >= 2, `expected at least 2 runs, got ${runs}`);

  scheduler.stop();
  const atStop = runs;
  await delay(50);
  assert.equal(runs, atStop, "no more runs after stop()");
});

test("with cookies, the scheduler fills the Para ti feed group first and refreshes it every 6 hours", async () => {
  const db = openDb(":memory:");
  activateQuery(db, "tema uno", NOW);
  let clock = NOW;
  const calls: string[][] = [];
  const run: RunYtDlp = async (args, onLine) => {
    calls.push(args);
    if (args.at(-1) === ":ytrec") onLine('MIYUTU_RESULT {"id":"feed1","title":"Del feed","duration":900}');
    return { code: 0, stderrTail: [] };
  };
  const scheduler = startSuggestionScheduler({
    db,
    run,
    now: () => clock,
    log: () => {},
    checkEveryMs: 3_600_000,
    cookiesBrowser: () => "brave",
  });
  await scheduler.runDue();

  const feedCalls = () => calls.filter((a) => a.at(-1) === ":ytrec").length;
  assert.equal(feedCalls(), 1);
  const groups = listSuggestions(db);
  assert.equal(groups[0].topic.origin, "feed");
  assert.equal(groups[0].topic.query, FEED_QUERY);
  assert.deepEqual(groups[0].items.map((i) => i.videoId), ["feed1"]);

  clock = new Date(NOW.getTime() + FEED_REFRESH_MS - 1000);
  await scheduler.runDue();
  assert.equal(feedCalls(), 1, "not due before 6 hours");

  clock = new Date(NOW.getTime() + FEED_REFRESH_MS + 1000);
  await scheduler.runDue();
  assert.equal(feedCalls(), 2, "due again after 6 hours");
  scheduler.stop();
});

test("with cookies set to none, the feed is not fetched and its topic records why", async () => {
  const db = openDb(":memory:");
  const calls: string[][] = [];
  const run: RunYtDlp = async (args) => {
    calls.push(args);
    return { code: 0, stderrTail: [] };
  };
  const scheduler = startSuggestionScheduler({
    db,
    run,
    now: () => NOW,
    log: () => {},
    checkEveryMs: 3_600_000,
    cookiesBrowser: () => "none",
  });
  await scheduler.runDue();
  assert.equal(calls.filter((a) => a.at(-1) === ":ytrec").length, 0);
  const feed = listTopics(db).find((t) => t.origin === "feed");
  assert.match(feed?.lastError ?? "", /cookies/);
  scheduler.stop();
});

test("a failing feed fetch is logged and stored on the feed topic", async () => {
  const db = openDb(":memory:");
  const logs: string[] = [];
  const run: RunYtDlp = async () => ({ code: 1, stderrTail: ["ERROR: Sign in to confirm"] });
  const scheduler = startSuggestionScheduler({
    db,
    run,
    now: () => NOW,
    log: (m) => logs.push(m),
    checkEveryMs: 3_600_000,
    cookiesBrowser: () => "brave",
  });
  await scheduler.runDue();
  const feed = listTopics(db).find((t) => t.origin === "feed");
  assert.equal(feed?.lastError, "ERROR: Sign in to confirm");
  assert.ok(logs.some((m) => m.includes("feed") && m.includes("Sign in to confirm")));
  scheduler.stop();
});
