import { spawn } from "node:child_process";
import { stat, access } from "node:fs/promises";
import { constants as FS_CONSTANTS } from "node:fs";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";
import { openDb } from "./db.ts";
import { dbPath, logDir, serverPort } from "./paths.ts";
import { createLogger } from "./logger.ts";
import { getSettings } from "./settings.ts";
import { defaultFetchText } from "./youtube/feed.ts";
import { startPoller } from "./poller.ts";
import { spawnYtDlp } from "./download/ytdlp.ts";
import { startWorker } from "./download/worker.ts";
import { backfillCovers, resolveChannelImage, writeCoversIfMissing } from "./download/cover.ts";
import { backfillTags } from "./download/tag-backfill.ts";
import { backfillDetails } from "./download/details-backfill.ts";
import { startSuggestionScheduler } from "./suggestions/scheduler.ts";
import { buildServer } from "./server.ts";

const { log, error } = createLogger(logDir());

const now = (): Date => new Date();

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function isAddrInUse(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as NodeJS.ErrnoException).code === "EADDRINUSE";
}

function lanUrl(port: number): string | null {
  for (const list of Object.values(networkInterfaces())) {
    for (const net of list ?? []) {
      if (net.family === "IPv4" && !net.internal) {
        return `http://${net.address}:${port}`;
      }
    }
  }
  return null;
}

async function isWritableDir(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    if (!info.isDirectory()) return false;
    await access(path, FS_CONSTANTS.W_OK);
    return true;
  } catch {
    return false;
  }
}

function commandAvailable(cmd: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: "ignore", signal: AbortSignal.timeout(10_000) });
    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 0));
  });
}

/** Warn about missing external binaries but keep the panel working. */
async function checkBinaries(): Promise<void> {
  const [ytdlp, ffmpeg] = await Promise.all([
    commandAvailable("yt-dlp", ["--version"]),
    commandAvailable("ffmpeg", ["-version"]),
  ]);
  if (!ytdlp) {
    log("yt-dlp not found on PATH: downloads will fail. Install with: brew install yt-dlp ffmpeg");
  }
  if (!ffmpeg) {
    log("ffmpeg not found on PATH: downloads will fail. Install with: brew install yt-dlp ffmpeg");
  }
}

process.on("unhandledRejection", (reason: unknown) => {
  error(`unhandled rejection: ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`);
});

const db = openDb(dbPath());

// The poller and worker are created only after the server is listening, but the
// server needs their handles up front, so pass lazy indirections. No request can
// arrive before listen() resolves, and a second instance that fails with
// EADDRINUSE exits below without ever starting them.
type PollerHandle = ReturnType<typeof startPoller>;
type WorkerHandle = ReturnType<typeof startWorker>;
type SchedulerHandle = ReturnType<typeof startSuggestionScheduler>;

let poller: PollerHandle | null = null;
let worker: WorkerHandle | null = null;
let scheduler: SchedulerHandle | null = null;

const savedPosterAsset = fileURLToPath(new URL("../assets/guardados-poster.jpg", import.meta.url));

const app = buildServer({
  db,
  fetchText: defaultFetchText,
  poller: {
    refreshNow: () =>
      poller?.refreshNow() ?? Promise.resolve({ channelsOk: 0, channelsFailed: 0, inboxQueued: 0 }),
  },
  worker: {
    status: () => worker?.status() ?? { paused: null, current: null },
    kick: () => worker?.kick(),
  },
  suggestions: {
    // The scheduler is only created after listen(), so a seed can arrive before
    // it exists. A rejected or throwing seed must never crash the process
    // (Node 22 exits on unhandled rejections), so both are logged and absorbed.
    seed: (id) => {
      try {
        scheduler?.seed(id)?.catch((err: unknown) =>
          log(`seed failed: ${err instanceof Error ? err.message : String(err)}`),
        );
      } catch (err: unknown) {
        log(`seed failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  },
  now,
  publicDir: fileURLToPath(new URL("../public", import.meta.url)),
  savedPosterAsset,
});

const port = serverPort();

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`received ${signal}, shutting down`);
  poller?.stop();
  worker?.stop();
  scheduler?.stop();
  try {
    await app.close();
  } catch {
    // server may already be closed
  }
  process.exit(0);
}

process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
process.on("SIGINT", () => {
  void shutdown("SIGINT");
});

async function main(): Promise<void> {
  try {
    await app.listen({ port, host: "0.0.0.0" });
  } catch (err) {
    if (isAddrInUse(err)) {
      error(`Port ${port} is already in use; set MIYUTU_PORT to another port`);
      process.exit(1);
    }
    throw err;
  }

  // Only after a successful listen do we touch the job queue: starting the
  // worker calls resetInterrupted (downloading -> pending), which must not run
  // for a second instance that is about to exit with EADDRINUSE.
  poller = startPoller({
    db,
    fetchText: defaultFetchText,
    now,
    log,
    intervalMinutes: () => getSettings(db).pollIntervalMinutes,
  });

  worker = startWorker({
    db,
    run: spawnYtDlp,
    now,
    isWritableDir,
    writePoster: (dir, url) => writeCoversIfMissing(dir, url),
    resolvePosterImage: (videoId) => resolveChannelImage(defaultFetchText, videoId),
    log,
  });

  // Searches due topics now and then checks every hour (the scheduler default).
  // Its per-topic errors are logged and recorded, never thrown.
  scheduler = startSuggestionScheduler({
    db,
    run: spawnYtDlp,
    now,
    log,
    cookiesBrowser: () => getSettings(db).cookiesBrowser,
  });

  const settings = getSettings(db);

  // Plex covers for channel folders downloaded before covers existed (best effort).
  const libraryRoot = settings.libraryRoot;
  if (libraryRoot !== null && (await isWritableDir(libraryRoot))) {
    backfillCovers(
      libraryRoot,
      (videoId) => resolveChannelImage(defaultFetchText, videoId),
      (dir, url) => writeCoversIfMissing(dir, url),
      log,
    )
      .then((n) => {
        if (n > 0) log(`wrote Plex covers for ${n} channel folder(s)`);
      })
      .catch((err: unknown) => log(`cover backfill failed: ${err instanceof Error ? err.message : String(err)}`));
  }

  // Tags for videos downloaded before tags existed (best effort). It runs in
  // the background, pauses between videos, and stops on shutdown.
  backfillTags({
    db,
    run: spawnYtDlp,
    now,
    sleep,
    log,
    cookiesBrowser: settings.cookiesBrowser,
    isStopped: () => shuttingDown,
  })
    .then((n) => {
      if (n > 0) log(`stored tags for ${n} video(s)`);
    })
    .catch((err: unknown) => log(`tag backfill failed: ${err instanceof Error ? err.message : String(err)}`))
    // Details for videos downloaded before details existed. It starts after the
    // tag backfill so both do not hammer YouTube at once, pauses between videos,
    // and stops on shutdown.
    .then(() =>
      backfillDetails({
        db,
        run: spawnYtDlp,
        now,
        sleep,
        log,
        cookiesBrowser: settings.cookiesBrowser,
        isStopped: () => shuttingDown,
      }),
    )
    .then((n) => {
      if (n > 0) log(`stored details for ${n} video(s)`);
    })
    .catch((err: unknown) => log(`details backfill failed: ${err instanceof Error ? err.message : String(err)}`));

  log(`miYutu listening on port ${port}`);
  log(`Panel: http://localhost:${port}`);
  const lan = lanUrl(port);
  if (lan) {
    log(`LAN URL: ${lan}`);
  }

  void checkBinaries();
}

main().catch((err: unknown) => {
  error(`fatal: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  process.exit(1);
});
