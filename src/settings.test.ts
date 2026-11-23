import assert from "node:assert/strict";
import test from "node:test";
import { openDb } from "./db.ts";
import { DEFAULT_SETTINGS, getSettings, SettingsError, updateSettings } from "./settings.ts";

test("defaults", () => {
  assert.deepEqual(getSettings(openDb(":memory:")), {
    libraryRoot: null,
    pollIntervalMinutes: 60,
    featuredThreshold: 1.5,
    inboxPlaylistUrl: null,
    maxHeight: 1080,
    cookiesBrowser: "chrome",
    markWatched: true,
  });
});

test("markWatched accepts booleans only", () => {
  const db = openDb(":memory:");
  assert.equal(updateSettings(db, { markWatched: false }).markWatched, false);
  assert.equal(getSettings(db).markWatched, false);
  assert.throws(() => updateSettings(db, { markWatched: "yes" as unknown as boolean }), SettingsError);
});

test("update persists and merges", () => {
  const db = openDb(":memory:");
  const updated = updateSettings(db, { featuredThreshold: 2 });
  assert.equal(updated.featuredThreshold, 2);
  assert.deepEqual(getSettings(db), { ...DEFAULT_SETTINGS, featuredThreshold: 2 });
});

test("rejects invalid values", () => {
  const db = openDb(":memory:");
  assert.throws(() => updateSettings(db, { pollIntervalMinutes: 0 }), SettingsError); // must be >= 5
  assert.throws(() => updateSettings(db, { featuredThreshold: 0.5 }), SettingsError); // must be >= 1
  assert.throws(() => updateSettings(db, { libraryRoot: "relative/path" }), SettingsError); // must be absolute
  assert.throws(() => updateSettings(db, { maxHeight: 999 }), SettingsError); // one of 480,720,1080,1440,2160
  assert.throws(() => updateSettings(db, { cookiesBrowser: "ie" }), SettingsError);
});

test("rejected update does not persist anything", () => {
  const db = openDb(":memory:");
  assert.throws(() => updateSettings(db, { pollIntervalMinutes: 0 }), SettingsError);
  assert.deepEqual(getSettings(db), DEFAULT_SETTINGS);
});
