import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { getSettings } from "../settings.ts";
import { listChannels } from "../store/channels.ts";
import {
  markDone,
  markDownloading,
  markFailed,
  nextPending,
  resetInterrupted,
  setProgress,
} from "../store/jobs.ts";
import {
  buildYtDlpArgs,
  isCookieError,
  parseDetailsLine,
  parseFinalPath,
  parseProgressLine,
  parseTagsLine,
  type RunYtDlp,
  type VideoDetails,
} from "./ytdlp.ts";
import { setVideoTags } from "../store/video-tags.ts";
import { setVideoDetails } from "../store/video-details.ts";

export type WorkerDeps = {
  db: DatabaseSync;
  run: RunYtDlp;
  now: () => Date;
  isWritableDir: (p: string) => Promise<boolean>;
  writePoster: (channelDir: string, imageUrl: string) => Promise<void>;
  // Channel image for videos whose channel is not followed (e.g. sent from
  // the extension). Optional: without it only followed channels get a poster.
  resolvePosterImage?: (videoId: string) => Promise<string | null>;
  log: (msg: string) => void;
};

export type WorkerStatus = {
  paused: string | null;
  current: number | null;
};

const PAUSE_CHECK_MS = 30_000;

export function startWorker(deps: WorkerDeps): { status(): WorkerStatus; kick(): void; stop(): void } {
  const { db, run, now, isWritableDir, writePoster, resolvePosterImage, log } = deps;

  resetInterrupted(db, now());

  let stopped = false;
  let paused: string | null = null;
  let currentJobId: number | null = null;
  let wake: (() => void) | null = null;
  let wakeTimer: ReturnType<typeof setTimeout> | null = null;

  function status(): WorkerStatus {
    return { paused, current: currentJobId };
  }

  function resolveWake(): void {
    if (wakeTimer) {
      clearTimeout(wakeTimer);
      wakeTimer = null;
    }
    if (wake) {
      const w = wake;
      wake = null;
      w();
    }
  }

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      wake = resolve;
      wakeTimer = setTimeout(() => {
        wakeTimer = null;
        wake = null;
        resolve();
      }, ms);
    });
  }

  function kick(): void {
    resolveWake();
  }

  function stop(): void {
    stopped = true;
    resolveWake();
  }

  function getChannelThumbnail(videoId: string): string | null {
    const row = db.prepare("SELECT channel_id FROM videos WHERE id = ?").get(videoId) as
      | { channel_id: string }
      | undefined;
    if (!row) return null;
    const channel = listChannels(db).find((c) => c.id === row.channel_id);
    return channel?.thumbnailUrl ?? null;
  }

  async function loop(): Promise<void> {
    while (!stopped) {
      if (stopped) break;

      const settings = getSettings(db);

      if (!settings.libraryRoot) {
        paused = "library root not set";
        currentJobId = null;
        if (stopped) break;
        await sleep(PAUSE_CHECK_MS);
        continue;
      }

      if (stopped) break;

      const writable = await isWritableDir(settings.libraryRoot);

      if (stopped) break;

      if (!writable) {
        paused = "library root not available";
        currentJobId = null;
        if (stopped) break;
        await sleep(PAUSE_CHECK_MS);
        continue;
      }

      paused = null;

      const job = nextPending(db);

      if (!job) {
        currentJobId = null;
        if (stopped) break;
        await sleep(PAUSE_CHECK_MS);
        continue;
      }

      if (stopped) break;

      currentJobId = job.id;
      markDownloading(db, job.id, now());

      if (stopped) break;

      const baseArgs = settings as { libraryRoot: string; maxHeight: number; cookiesBrowser: string; markWatched: boolean };

      const attempt = async (cookiesBrowser: string) => {
        let finalPath: string | null = null;
        let tags: string[] | null = null;
        let details: VideoDetails | null = null;
        let lastProgressAt = 0;
        const result = await run(buildYtDlpArgs(job, { ...baseArgs, cookiesBrowser }), (line) => {
          const progress = parseProgressLine(line);
          if (progress !== null) {
            const t = now().getTime();
            if (t - lastProgressAt >= 1000) {
              setProgress(db, job.id, progress);
              lastProgressAt = t;
            }
          }
          const tagsLine = parseTagsLine(line);
          if (tagsLine !== null) {
            tags = tagsLine;
          }
          const detailsLine = parseDetailsLine(line);
          if (detailsLine !== null) {
            details = detailsLine;
          }
          const fp = parseFinalPath(line);
          if (fp !== null) {
            finalPath = fp;
          }
        });
        return {
          result,
          finalPath: finalPath as string | null,
          tags: tags as string[] | null,
          details: details as VideoDetails | null,
        };
      };

      try {
        let { result, finalPath, tags, details } = await attempt(baseArgs.cookiesBrowser);
        let cookieNote = "";

        // Browser cookies unreadable (browser missing, privacy denial, keychain):
        // retry once without cookies so public videos still download.
        const failed = !(result.code === 0 && finalPath !== null);
        if (failed && baseArgs.cookiesBrowser !== "none" && isCookieError(result.stderrTail) && !stopped) {
          const reason = result.stderrTail.find((l) => /^ERROR:/.test(l)) ?? "cookies unavailable";
          log(`job ${job.id}: ${baseArgs.cookiesBrowser} cookies unavailable, retrying without cookies (${reason})`);
          cookieNote = `${reason}\nretried without cookies:\n`;
          ({ result, finalPath, tags, details } = await attempt("none"));
        }

        if (result.code === 0 && finalPath !== null) {
          markDone(db, job.id, finalPath, now());
          // Tag storage must never fail the job.
          try {
            setVideoTags(db, job.videoId, tags ?? [], now());
          } catch (err) {
            log(`tags failed for job ${job.id}: ${err instanceof Error ? err.message : String(err)}`);
          }
          // Details storage must never fail the job either.
          try {
            setVideoDetails(db, job.videoId, details ?? { description: null, chapters: [] }, now());
          } catch (err) {
            log(`details failed for job ${job.id}: ${err instanceof Error ? err.message : String(err)}`);
          }
          // Poster work runs in the background and never affects the job.
          const channelDir = dirname(dirname(finalPath));
          const jobId = job.id;
          const videoId = job.videoId;
          (async () => {
            const imageUrl =
              getChannelThumbnail(videoId) ?? (resolvePosterImage ? await resolvePosterImage(videoId) : null);
            if (imageUrl) await writePoster(channelDir, imageUrl);
          })().catch((err: unknown) => {
            log(`poster failed for job ${jobId}: ${err instanceof Error ? err.message : String(err)}`);
          });
        } else {
          const message = result.stderrTail.join("\n") || `yt-dlp exited with code ${result.code}`;
          markFailed(db, job.id, cookieNote + message, now());
        }
      } catch (err) {
        markFailed(db, job.id, err instanceof Error ? err.message : String(err), now());
      }

      currentJobId = null;
    }
  }

  loop().catch((err) => {
    log(`worker loop crashed: ${err instanceof Error ? err.message : String(err)}`);
  });

  return { status, kick, stop };
}
