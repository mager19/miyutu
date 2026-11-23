// Moving downloaded videos into and out of the Guardados library folder.
//
// Guardados is a Plex show per channel: `<libraryRoot>/Guardados/<Channel>/<file>`,
// fronted by a bundled `<libraryRoot>/Guardados/poster.jpg` so Plex never needs
// an avatar for it. Moves never overwrite an existing file: the caller decides
// what to do with a `FileMoveError`. The video's `.jpg` thumbnail (yt-dlp writes
// it next to the video) travels with it.
import { copyFile, mkdir, readdir, rename, rmdir, stat } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";

export const SAVED_DIR = "Guardados";

const POSTER_NAME = "poster.jpg";

export class FileMoveError extends Error {
  code: "missing" | "exists";

  constructor(code: "missing" | "exists", message: string) {
    super(message);
    this.name = "FileMoveError";
    this.code = code;
  }
}

/** Target path of a downloaded video inside Guardados; the channel folder is the file's grandparent, since its parent is `Season YYYY`. */
export function savedTargetPath(libraryRoot: string, filePath: string): string {
  const channelDir = basename(dirname(dirname(filePath)));
  return join(libraryRoot, SAVED_DIR, channelDir, basename(filePath));
}

/** The video's path with its extension replaced by `.jpg` (the yt-dlp thumbnail sibling). */
export function thumbnailSibling(videoPath: string): string {
  return join(dirname(videoPath), basename(videoPath, extname(videoPath)) + ".jpg");
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

// True when some ancestor of `dir` (never `dir` itself) is named `Guardados`.
function isInsideSaved(dir: string): boolean {
  let parent = dirname(dir);
  for (;;) {
    if (basename(parent) === SAVED_DIR) return true;
    const next = dirname(parent);
    if (next === parent) return false;
    parent = next;
  }
}

// Unsaving strands an empty `<libraryRoot>/Guardados/<Channel>` folder; that is
// the only directory worth cleaning, so empty `Season YYYY` dirs survive.
async function removeDirIfEmptyInsideSaved(dir: string): Promise<void> {
  if (!isInsideSaved(dir)) return;
  if ((await readdir(dir)).length > 0) return;
  await rmdir(dir);
}

export async function moveWithThumbnail(from: string, to: string): Promise<void> {
  const thumbFrom = thumbnailSibling(from);
  const thumbTo = thumbnailSibling(to);
  if (!(await exists(from))) throw new FileMoveError("missing", `file not found: ${from}`);
  if (await exists(to)) throw new FileMoveError("exists", `file already exists: ${to}`);
  const hasThumb = await exists(thumbFrom);
  if (hasThumb && (await exists(thumbTo))) throw new FileMoveError("exists", `file already exists: ${thumbTo}`);

  await mkdir(dirname(to), { recursive: true });
  await rename(from, to);
  if (hasThumb) await rename(thumbFrom, thumbTo);
  await removeDirIfEmptyInsideSaved(dirname(from));
}

/** Copies the bundled poster to `<libraryRoot>/Guardados/poster.jpg` when missing; never overwrites. */
export async function ensureSavedPoster(libraryRoot: string, assetPath: string): Promise<void> {
  const target = join(libraryRoot, SAVED_DIR, POSTER_NAME);
  if (await exists(target)) return;
  await mkdir(dirname(target), { recursive: true });
  await copyFile(assetPath, target);
}
