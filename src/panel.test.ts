import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test, describe } from "node:test";
import { buildServer } from "./server.ts";
import { openDb } from "./db.ts";

const appJs = () => readFileSync(join(import.meta.dirname, "..", "public", "app.js"), "utf8");

function makePanelApp() {
  return buildServer({
    db: openDb(":memory:"),
    fetchText: async (url: string) => {
      throw new Error(`unexpected fetch: ${url}`);
    },
    poller: {
      refreshNow: async () => ({ channelsOk: 0, channelsFailed: 0, inboxQueued: 0 }),
    },
    worker: {
      status: () => ({ paused: null, current: null }),
      kick: () => {},
    },
    now: () => new Date("2026-11-23T00:00:00Z"),
    publicDir: join(import.meta.dirname, "..", "public"),
  });
}

describe("panel", () => {
  test("panel is served and references only local assets", async () => {
    const app = makePanelApp();
    const r = await app.inject({ method: "GET", url: "/" });
    assert.equal(r.statusCode, 200);
    assert.match(r.body, /<script src="\/?app\.js"/);
    assert.doesNotMatch(r.body, /https?:\/\//); // no CDN
  });

  test("app.js and styles.css are served as local assets", async () => {
    const app = makePanelApp();
    const js = await app.inject({ method: "GET", url: "/app.js" });
    const css = await app.inject({ method: "GET", url: "/styles.css" });
    assert.equal(js.statusCode, 200);
    assert.equal(css.statusCode, 200);
    assert.match(js.body, /\/api\/videos/);
    assert.match(css.body, /video-card/);
  });

  test("app.js never assigns a raw API URL to href/src", () => {
    const js = appJs();
    // Channel links are rebuilt from the channel id; the stored url (unchecked
    // Takeout CSV import) is never used as a link target.
    assert.doesNotMatch(js, /\.href\s*=\s*channel\.url\b/);
    for (const match of js.matchAll(/\.href\s*=\s*([^;\n]+);/g)) {
      assert.match(match[1], /^(ytWatchUrl\(|ytChannelUrl\()/);
    }
    // Thumbnails are only used after an https:// guard; the raw field never
    // reaches an src assignment directly.
    assert.doesNotMatch(js, /\.src\s*=\s*[^\n]*thumbnailUrl/);
    assert.match(js, /startsWith\("https:\/\/"\)/);
  });

  test("All channels option has an empty value", () => {
    const js = appJs();
    const rebuild = js.match(/function loadChannelsSelect[\s\S]*?\n}/);
    assert.ok(rebuild, "loadChannelsSelect found");
    assert.match(rebuild[0], /option\.value = ""/);
    // An empty channel selection must omit channelId from the videos query.
    assert.match(js, /if \(filterChannel\.value\) params\.set\("channelId"/);
  });

  test("period and sort chips keep the API values and defaults", async () => {
    const app = makePanelApp();
    const r = await app.inject({ method: "GET", url: "/" });
    for (const days of ["1", "7", "30", "90"]) {
      assert.match(r.body, new RegExp(`name="filter-days" value="${days}"`));
    }
    assert.match(r.body, /name="filter-days" value="7" checked/);
    assert.match(r.body, /name="filter-sort" value="newest" checked/);
    assert.match(r.body, /name="filter-sort" value="ratio"/);
    for (const id of ["filter-channel", "filter-featured", "filter-hide-downloaded", "filter-shorts", "add-video-url", "refresh-btn"]) {
      assert.match(r.body, new RegExp(`id="${id}"`));
    }
  });

  test("download button keeps its status labels", () => {
    const js = appJs();
    for (const label of ['"Download"', '"Queued"', "`Downloading ${", '"Downloaded"', '"Failed – retry"']) {
      assert.ok(js.includes(label), `label ${label} present`);
    }
  });

  test("queue retry reloads the queue and polling stops on leave", () => {
    const js = appJs();
    const jobRow = js.match(/function jobRow[\s\S]*?\n}/);
    assert.ok(jobRow, "jobRow found");
    assert.match(jobRow[0], /loadQueue\(\)/);
    assert.match(js, /clearInterval\(/);
  });
});
