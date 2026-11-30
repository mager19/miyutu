// Permanently deleting a downloaded video (and its yt-dlp .jpg thumbnail) from
// the library. This cannot be undone, so the path is checked first: after
// resolving symlinks it must be a regular file inside the library root and
// outside Guardados, which holds videos the owner chose to keep.
import { realpath, stat, unlink } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import { SAVED_DIR, thumbnailSibling } from "./saved-files.ts";

export class DeleteDownloadError extends Error {
  code: "missing" | "outside" | "saved" | "not-file";

  constructor(code: "missing" | "outside" | "saved" | "not-file", message: string) {
    super(message);
    this.name = "DeleteDownloadError";
    this.code = code;
  }
}

function isNotFound(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "ENOENT";
}

/** Delete a downloaded video and its thumbnail for good; throws DeleteDownloadError when refused. */
export async function deleteDownload(libraryRoot: string, videoPath: string): Promise<void> {
  const root = await realpath(libraryRoot);
  let real: string;
  try {
    real = await realpath(videoPath);
  } catch (err) {
    if (isNotFound(err)) throw new DeleteDownloadError("missing", `file not found: ${videoPath}`);
    throw err;
  }

  const rel = relative(root, real);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new DeleteDownloadError("outside", `not inside the library: ${videoPath}`);
  }
  if (rel.split(sep)[0] === SAVED_DIR) {
    throw new DeleteDownloadError("saved", `video is in Guardados: ${videoPath}`);
  }
  if (!(await stat(real)).isFile()) {
    throw new DeleteDownloadError("not-file", `not a file: ${videoPath}`);
  }

  await unlink(real);
  try {
    await unlink(thumbnailSibling(real));
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
}
