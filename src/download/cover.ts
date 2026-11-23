// Plex show and season covers, built from the channel avatar.
//
// Plex (TV Shows library, local media assets) uses `<show>/poster.jpg` as the
// show poster and `<show>/Season NNNN/poster.jpg` as the season poster. YouTube
// avatars are square, so the cover is a 2:3 image: the avatar zoomed and
// blurred as background, with the sharp avatar centred on top. Existing
// posters (including ones placed by hand) are never overwritten.
import { spawn } from "node:child_process";
import { copyFile, mkdtemp, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FetchText } from "../youtube/feed.ts";
import { parseChannelPage } from "../youtube/channel-page.ts";
import { fetchOEmbed } from "../youtube/oembed.ts";
import { SAVED_DIR } from "../library/saved-files.ts";

export type CoverDeps = {
  download: (url: string) => Promise<Buffer>;
  runFfmpeg: (args: string[]) => Promise<void>;
};

export function buildCoverArgs(avatarPath: string, outPath: string): string[] {
  const graph = [
    "[0:v]scale=1500:1500,crop=1000:1500,gblur=sigma=40,eq=brightness=-0.12[bg]",
    "[0:v]scale=640:640[fg]",
    "[bg][fg]overlay=(W-w)/2:(H-h)/2-60",
  ].join(";");
  return ["-y", "-i", avatarPath, "-filter_complex", graph, "-frames:v", "1", "-q:v", "3", outPath];
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function missingTargets(channelDir: string): Promise<string[]> {
  const targets = [join(channelDir, "poster.jpg")];
  for (const entry of await readdir(channelDir, { withFileTypes: true })) {
    if (entry.isDirectory() && /^Season /.test(entry.name)) {
      targets.push(join(channelDir, entry.name, "poster.jpg"));
    }
  }
  const missing: string[] = [];
  for (const t of targets) if (!(await exists(t))) missing.push(t);
  return missing;
}

// Writes via a temp name + rename so Plex never reads a half-written file.
async function place(source: string, target: string): Promise<void> {
  const partial = `${target}.miyutu-partial`;
  await copyFile(source, partial);
  await rename(partial, target);
}

export async function writeCoversIfMissing(
  channelDir: string,
  imageUrl: string,
  deps: CoverDeps = defaultCoverDeps,
): Promise<void> {
  const targets = await missingTargets(channelDir);
  if (targets.length === 0) return;

  const work = await mkdtemp(join(tmpdir(), "miyutu-cover-"));
  try {
    const avatarPath = join(work, "avatar.img");
    await writeFile(avatarPath, await deps.download(imageUrl));

    let source = join(work, "cover.jpg");
    try {
      await deps.runFfmpeg(buildCoverArgs(avatarPath, source));
    } catch {
      source = avatarPath; // no ffmpeg or a bad image: a square poster beats none
    }
    for (const t of targets) await place(source, t);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

// Avatar URL of a video's channel, via oEmbed author_url → channel page og:image.
export async function resolveChannelImage(fetchText: FetchText, videoId: string): Promise<string | null> {
  const meta = await fetchOEmbed(fetchText, `https://www.youtube.com/watch?v=${videoId}`);
  if (!meta?.authorUrl) return null;
  try {
    return parseChannelPage(await fetchText(meta.authorUrl)).thumbnailUrl;
  } catch {
    return null;
  }
}

const VIDEO_ID_IN_NAME = /\[([A-Za-z0-9_-]{11})\]\.[A-Za-z0-9]+$/;

async function firstVideoId(channelDir: string): Promise<string | null> {
  for (const entry of await readdir(channelDir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const match = VIDEO_ID_IN_NAME.exec(entry.name);
    if (match && !entry.name.endsWith(".jpg")) return match[1];
  }
  return null;
}

// For every channel folder in the library without a show poster, resolve the
// channel image from one of its videos and write the covers. Returns how many
// folders got covers. Errors are logged per folder and never thrown.
export async function backfillCovers(
  libraryRoot: string,
  resolve: (videoId: string) => Promise<string | null>,
  write: (channelDir: string, imageUrl: string) => Promise<void>,
  log: (msg: string) => void,
): Promise<number> {
  let written = 0;
  for (const entry of await readdir(libraryRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    // Guardados is not a channel: its show poster is the bundled asset placed
    // by ensureSavedPoster, so it must never get a channel avatar.
    if (entry.name === SAVED_DIR) continue;
    const channelDir = join(libraryRoot, entry.name);
    if (await exists(join(channelDir, "poster.jpg"))) continue;
    try {
      const videoId = await firstVideoId(channelDir);
      if (videoId === null) continue;
      const imageUrl = await resolve(videoId);
      if (imageUrl === null) continue;
      await write(channelDir, imageUrl);
      written += 1;
    } catch (err) {
      log(`cover backfill failed for ${entry.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return written;
}

export const defaultCoverDeps: CoverDeps = {
  download: async (url) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`failed to download channel image: HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  },
  runFfmpeg: (args) =>
    new Promise((resolve, reject) => {
      const child = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", ...args], { stdio: "ignore" });
      child.on("error", reject);
      child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited with code ${code}`))));
    }),
};
