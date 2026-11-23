import { isAbsolute } from "node:path";
import type { DatabaseSync } from "node:sqlite";

export type Settings = {
  libraryRoot: string | null;
  pollIntervalMinutes: number;
  featuredThreshold: number;
  inboxPlaylistUrl: string | null;
  maxHeight: number;
  cookiesBrowser: string;
  // Mark downloaded videos as watched on the YouTube account (needs cookies).
  markWatched: boolean;
};

export const DEFAULT_SETTINGS: Settings = {
  libraryRoot: null,
  pollIntervalMinutes: 60,
  featuredThreshold: 1.5,
  inboxPlaylistUrl: null,
  maxHeight: 1080,
  cookiesBrowser: "chrome",
  markWatched: true,
};

export const MAX_HEIGHTS = [480, 720, 1080, 1440, 2160] as const;

// "none" disables browser cookies entirely (public videos only).
export const COOKIE_BROWSERS = ["chrome", "safari", "firefox", "brave", "edge", "chromium", "none"] as const;

export class SettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SettingsError";
  }
}

type RawSettings = Record<string, unknown>;

function readStored(db: DatabaseSync): RawSettings {
  const rows = db.prepare("SELECT key, value FROM settings").all() as { key: string; value: string }[];
  const raw: RawSettings = {};
  for (const row of rows) {
    try {
      raw[row.key] = JSON.parse(row.value);
    } catch {
      // Ignore malformed values; defaults cover the missing key.
    }
  }
  return raw;
}

function validateField(key: keyof Settings, value: unknown): void {
  switch (key) {
    case "libraryRoot": {
      if (value === null) return;
      if (typeof value !== "string" || value.length === 0 || !isAbsolute(value)) {
        throw new SettingsError("libraryRoot must be an absolute path or null");
      }
      return;
    }
    case "pollIntervalMinutes": {
      if (typeof value !== "number" || !Number.isInteger(value) || value < 5) {
        throw new SettingsError("pollIntervalMinutes must be an integer >= 5");
      }
      return;
    }
    case "featuredThreshold": {
      if (typeof value !== "number" || !Number.isFinite(value) || value < 1) {
        throw new SettingsError("featuredThreshold must be a number >= 1");
      }
      return;
    }
    case "inboxPlaylistUrl": {
      if (value === null) return;
      if (typeof value !== "string" || value.length === 0) {
        throw new SettingsError("inboxPlaylistUrl must be a non-empty URL or null");
      }
      return;
    }
    case "maxHeight": {
      if (typeof value !== "number" || !(MAX_HEIGHTS as readonly number[]).includes(value)) {
        throw new SettingsError(`maxHeight must be one of ${MAX_HEIGHTS.join(", ")}`);
      }
      return;
    }
    case "cookiesBrowser": {
      if (typeof value !== "string" || !(COOKIE_BROWSERS as readonly string[]).includes(value)) {
        throw new SettingsError(`cookiesBrowser must be one of ${COOKIE_BROWSERS.join(", ")}`);
      }
      return;
    }
    case "markWatched": {
      if (typeof value !== "boolean") {
        throw new SettingsError("markWatched must be true or false");
      }
      return;
    }
  }
}

export function getSettings(db: DatabaseSync): Settings {
  const raw = readStored(db);
  const settings = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    if (key in raw) {
      (settings[key] as unknown) = raw[key];
    }
  }
  return settings;
}

export function updateSettings(db: DatabaseSync, patch: Partial<Settings>): Settings {
  const merged: Settings = { ...getSettings(db), ...patch };
  for (const key of Object.keys(merged) as (keyof Settings)[]) {
    validateField(key, merged[key]);
  }
  const upsert = db.prepare(
    "INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  );
  for (const key of Object.keys(merged) as (keyof Settings)[]) {
    upsert.run(key, JSON.stringify(merged[key]));
  }
  return merged;
}
