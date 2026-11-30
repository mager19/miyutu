import { listVideosMissingDetails, setVideoDetails } from "../store/video-details.ts";
import { parseDetailsLine, type RunYtDlp, type VideoDetails } from "./ytdlp.ts";
import type { BackfillDeps } from "./tag-backfill.ts";

/** Pause between backfilled videos so yt-dlp does not hammer YouTube. */
export const DETAILS_BACKFILL_PAUSE_MS = 2000;

function emptyDetails(): VideoDetails {
  return { description: null, chapters: [] };
}

/** yt-dlp arguments that fetch a single video's metadata and print its details. */
export function buildDetailsFetchArgs(url: string, s: { cookiesBrowser: string }): string[] {
  return [
    "--skip-download",
    "--no-playlist",
    // Let yt-dlp fetch its JS challenge solver (run with deno).
    "--remote-components",
    "ejs:github",
    ...(s.cookiesBrowser === "none" ? [] : ["--cookies-from-browser", s.cookiesBrowser]),
    "--print",
    "MIYUTU_DETAILS %(.{description,chapters})j",
    url,
  ];
}

/**
 * Fetch and store description and chapters for done jobs that have none yet, one
 * video at a time. A failed video is logged and left unchecked so the next run
 * retries it. Returns how many videos got their details stored.
 */
export async function backfillDetails(deps: BackfillDeps): Promise<number> {
  const { db, run, now, sleep, log, cookiesBrowser, isStopped } = deps;
  let stored = 0;
  let first = true;
  for (const video of listVideosMissingDetails(db)) {
    if (isStopped?.()) break;
    if (!first) await sleep(DETAILS_BACKFILL_PAUSE_MS);
    first = false;

    let details: VideoDetails | null = null;
    let code: number;
    try {
      const result = await run(buildDetailsFetchArgs(video.url, { cookiesBrowser }), (line) => {
        const parsed = parseDetailsLine(line);
        if (parsed !== null) {
          details = parsed;
        }
      });
      code = result.code;
    } catch (err) {
      log(
        `details backfill failed for ${video.videoId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      continue;
    }

    if (code !== 0) {
      log(`details backfill failed for ${video.videoId}: yt-dlp exited with code ${code}`);
      continue;
    }

    // A success without a details line is stored as empty so it is not retried.
    setVideoDetails(db, video.videoId, details ?? emptyDetails(), now());
    stored += 1;
  }
  return stored;
}
