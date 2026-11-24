import type { DatabaseSync } from "node:sqlite";
import { listVideosMissingTags, setVideoTags } from "../store/video-tags.ts";
import { parseTagsLine, type RunYtDlp } from "./ytdlp.ts";

/** Pause between backfilled videos so yt-dlp does not hammer YouTube. */
export const BACKFILL_PAUSE_MS = 2000;

/** yt-dlp arguments that fetch a single video's metadata and print its tags. */
export function buildTagFetchArgs(url: string, s: { cookiesBrowser: string }): string[] {
  return [
    "--skip-download",
    "--no-playlist",
    // Let yt-dlp fetch its JS challenge solver (run with deno).
    "--remote-components",
    "ejs:github",
    ...(s.cookiesBrowser === "none" ? [] : ["--cookies-from-browser", s.cookiesBrowser]),
    "--print",
    "MIYUTU_TAGS %(tags)j",
    url,
  ];
}

export type BackfillDeps = {
  db: DatabaseSync;
  run: RunYtDlp;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  log: (m: string) => void;
  cookiesBrowser: string;
  isStopped?: () => boolean;
};

/**
 * Fetch and store tags for done jobs that have none yet, one video at a time.
 * A failed video is logged and left unchecked so the next run retries it.
 * Returns how many videos got their tags stored.
 */
export async function backfillTags(deps: BackfillDeps): Promise<number> {
  const { db, run, now, sleep, log, cookiesBrowser, isStopped } = deps;
  let stored = 0;
  let first = true;
  for (const video of listVideosMissingTags(db)) {
    if (isStopped?.()) break;
    if (!first) await sleep(BACKFILL_PAUSE_MS);
    first = false;

    let tags: string[] | null = null;
    let code: number;
    try {
      const result = await run(buildTagFetchArgs(video.url, { cookiesBrowser }), (line) => {
        const parsed = parseTagsLine(line);
        if (parsed !== null) {
          tags = parsed;
        }
      });
      code = result.code;
    } catch (err) {
      log(`tag backfill failed for ${video.videoId}: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }

    if (code !== 0) {
      log(`tag backfill failed for ${video.videoId}: yt-dlp exited with code ${code}`);
      continue;
    }

    setVideoTags(db, video.videoId, tags ?? [], now());
    stored += 1;
  }
  return stored;
}
