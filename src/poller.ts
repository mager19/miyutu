import type { DatabaseSync } from "node:sqlite";
import type { FetchText, FeedEntry } from "./youtube/feed.ts";
import { HttpError, parseFeed, channelFeedUrl, playlistFeedUrl } from "./youtube/feed.ts";
import { parsePlaylistId } from "./youtube/urls.ts";
import { fetchOEmbed } from "./youtube/oembed.ts";
import { listChannels, markPolled } from "./store/channels.ts";
import { upsertFeedEntry } from "./store/videos.ts";
import { enqueue } from "./store/jobs.ts";
import { getSettings } from "./settings.ts";

export type PollResult = {
  channelsOk: number;
  channelsFailed: number;
  inboxQueued: number;
};

export type PollOnceDeps = {
  db: DatabaseSync;
  fetchText: FetchText;
  now: () => Date;
  log: (msg: string) => void;
};

const CHANNEL_CONCURRENCY = 4;

function errorMessage(err: unknown): string {
  if (err instanceof HttpError) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

async function pollSingleChannel(
  db: DatabaseSync,
  fetchText: FetchText,
  channelId: string,
  now: Date,
): Promise<boolean> {
  try {
    const xml = await fetchText(channelFeedUrl(channelId));
    const entries = parseFeed(xml);
    for (const entry of entries) {
      upsertFeedEntry(db, entry, now);
    }
    markPolled(db, channelId, null, now);
    return true;
  } catch (err) {
    markPolled(db, channelId, errorMessage(err), now);
    return false;
  }
}

async function pollChannels(
  db: DatabaseSync,
  fetchText: FetchText,
  now: Date,
): Promise<{ ok: number; failed: number }> {
  const active = listChannels(db).filter((c) => c.active);
  let ok = 0;
  let failed = 0;

  for (let i = 0; i < active.length; i += CHANNEL_CONCURRENCY) {
    const batch = active.slice(i, i + CHANNEL_CONCURRENCY);
    const results = await Promise.all(
      batch.map((channel) => pollSingleChannel(db, fetchText, channel.id, now)),
    );
    for (const success of results) {
      if (success) ok++;
      else failed++;
    }
  }

  return { ok, failed };
}

async function pollInbox(
  db: DatabaseSync,
  fetchText: FetchText,
  now: Date,
  log: (msg: string) => void,
): Promise<number> {
  const { inboxPlaylistUrl } = getSettings(db);
  if (!inboxPlaylistUrl) return 0;

  const playlistId = parsePlaylistId(inboxPlaylistUrl);
  if (!playlistId) {
    log(`inbox playlist URL has no playlist id: ${inboxPlaylistUrl}`);
    return 0;
  }

  let entries: FeedEntry[];
  try {
    const xml = await fetchText(playlistFeedUrl(playlistId));
    entries = parseFeed(xml);
  } catch (err) {
    log(`inbox poll failed: ${errorMessage(err)}`);
    return 0;
  }

  let queued = 0;
  const updateChannelTitle = db.prepare("UPDATE jobs SET channel_title = ? WHERE id = ?");

  for (const entry of entries) {
    const url = `https://www.youtube.com/watch?v=${entry.videoId}`;
    const result = enqueue(
      db,
      { videoId: entry.videoId, url, title: entry.title, source: "inbox" },
      now,
    );

    if (result.created) {
      queued++;
      const meta = await fetchOEmbed(fetchText, url);
      if (meta) {
        updateChannelTitle.run(meta.authorName, result.job.id);
      }
    }
  }

  return queued;
}

export async function pollOnce(deps: PollOnceDeps): Promise<PollResult> {
  const { db, fetchText, now, log } = deps;
  const { ok, failed } = await pollChannels(db, fetchText, now());
  const inboxQueued = await pollInbox(db, fetchText, now(), log);
  return { channelsOk: ok, channelsFailed: failed, inboxQueued };
}

export type StartPollerDeps = PollOnceDeps & {
  intervalMinutes: () => number;
};

export function startPoller(deps: StartPollerDeps): {
  refreshNow(): Promise<PollResult>;
  stop(): void;
} {
  let current: Promise<PollResult> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const run = (): Promise<PollResult> => {
    if (current) return current;
    current = pollOnce(deps).finally(() => {
      current = null;
    });
    return current;
  };

  // pollOnce isolates per-feed errors; a rejected run means a whole-poll failure
  // (for example a locked database). Log it and keep the loop alive: an unhandled
  // rejection would terminate the process.
  const runSafely = (): void => {
    run().catch((err: unknown) => {
      deps.log(`poll failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  };

  const schedule = (): void => {
    if (stopped) return;
    const ms = deps.intervalMinutes() * 60 * 1000;
    timer = setTimeout(() => {
      if (!stopped) runSafely();
      schedule();
    }, ms);
  };

  runSafely();
  schedule();

  return {
    refreshNow: () => run(),
    stop: () => {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}
