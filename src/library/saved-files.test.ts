import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  FileMoveError,
  SAVED_DIR,
  ensureSavedPoster,
  moveWithThumbnail,
  savedTargetPath,
  thumbnailSibling,
} from "./saved-files.ts";

async function tempLibrary(): Promise<string> {
  return mkdtemp(join(tmpdir(), "miyutu-saved-"));
}

// A downloaded video lives at <root>/<Channel>/Season YYYY/<file>, so the
// channel folder is the file's grandparent.
async function seedDownloaded(
  root: string,
  channel: string,
  name: string,
): Promise<{ video: string; thumb: string }> {
  const seasonDir = join(root, channel, "Season 2026");
  await mkdir(seasonDir, { recursive: true });
  const video = join(seasonDir, `${name}.mp4`);
  const thumb = join(seasonDir, `${name}.jpg`);
  await writeFile(video, "video-bytes");
  await writeFile(thumb, "thumb-bytes");
  return { video, thumb };
}

test("savedTargetPath maps a downloaded video to Guardados using the channel folder (the grandparent)", () => {
  assert.equal(SAVED_DIR, "Guardados");
  assert.equal(
    savedTargetPath("/lib", "/lib/Jay E ｜ RoboNuggets/Season 2026/Jay E ｜ RoboNuggets - 2026-11-20 - T [abc].mp4"),
    "/lib/Guardados/Jay E ｜ RoboNuggets/Jay E ｜ RoboNuggets - 2026-11-20 - T [abc].mp4",
  );
});

test("thumbnailSibling replaces the video extension with .jpg", () => {
  assert.equal(
    thumbnailSibling("/lib/Chan/Season 2026/Chan - 2026-11-20 - T [abc].mp4"),
    "/lib/Chan/Season 2026/Chan - 2026-11-20 - T [abc].jpg",
  );
});

test("moveWithThumbnail moves the video and its .jpg sibling, and the sources are gone", async () => {
  const root = await tempLibrary();
  try {
    const { video, thumb } = await seedDownloaded(root, "Jay E ｜ RoboNuggets", "Jay E ｜ RoboNuggets - 2026-11-20 - T [abc]");

    const to = savedTargetPath(root, video);
    await moveWithThumbnail(video, to);

    assert.equal(await readFile(to, "utf8"), "video-bytes");
    assert.equal(await readFile(thumbnailSibling(to), "utf8"), "thumb-bytes");
    await assert.rejects(() => stat(video));
    await assert.rejects(() => stat(thumb));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("moveWithThumbnail moves a video without a .jpg sibling", async () => {
  const root = await tempLibrary();
  try {
    const seasonDir = join(root, "Chan", "Season 2026");
    await mkdir(seasonDir, { recursive: true });
    const video = join(seasonDir, "Chan - 2026-11-20 - T [abc].mp4");
    await writeFile(video, "video-bytes");

    const to = savedTargetPath(root, video);
    await moveWithThumbnail(video, to);

    assert.equal(await readFile(to, "utf8"), "video-bytes");
    await assert.rejects(() => stat(thumbnailSibling(to)));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("moveWithThumbnail rejects a missing source with code 'missing'", async () => {
  const root = await tempLibrary();
  try {
    await assert.rejects(
      () => moveWithThumbnail(join(root, "gone.mp4"), join(root, "Guardados", "Chan", "gone.mp4")),
      (error: unknown) => error instanceof FileMoveError && (error as FileMoveError).code === "missing",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("moveWithThumbnail rejects an existing target with code 'exists' and leaves both files where they were", async () => {
  const root = await tempLibrary();
  try {
    const { video, thumb } = await seedDownloaded(root, "Chan", "Chan - 2026-11-20 - T [abc]");
    const to = savedTargetPath(root, video);
    await mkdir(dirname(to), { recursive: true });
    await writeFile(to, "target-video");
    await writeFile(thumbnailSibling(to), "target-thumb");

    await assert.rejects(
      () => moveWithThumbnail(video, to),
      (error: unknown) => error instanceof FileMoveError && (error as FileMoveError).code === "exists",
    );
    assert.equal(await readFile(video, "utf8"), "video-bytes");
    assert.equal(await readFile(thumb, "utf8"), "thumb-bytes");
    assert.equal(await readFile(to, "utf8"), "target-video");
    assert.equal(await readFile(thumbnailSibling(to), "utf8"), "target-thumb");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("moving back out of Guardados leaves no empty channel dir, and the Season dir is never deleted", async () => {
  const root = await tempLibrary();
  try {
    const { video, thumb } = await seedDownloaded(root, "Chan", "Chan - 2026-11-20 - T [abc]");
    const saved = savedTargetPath(root, video);

    await moveWithThumbnail(video, saved);
    // The emptied Season dir is left in place: only dirs inside Guardados are cleaned up.
    assert.ok((await stat(dirname(video))).isDirectory());

    await moveWithThumbnail(saved, video);

    await assert.rejects(() => stat(dirname(saved))); // no empty Guardados/Chan
    assert.equal(await readFile(video, "utf8"), "video-bytes");
    assert.equal(await readFile(thumb, "utf8"), "thumb-bytes");
    assert.ok((await stat(dirname(video))).isDirectory());
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("ensureSavedPoster copies the bundled poster once and a later call never overwrites it", async () => {
  const root = await tempLibrary();
  try {
    const asset = join(root, "bundled.jpg");
    await writeFile(asset, "poster-v1");
    const other = join(root, "other.jpg");
    await writeFile(other, "poster-v2");

    await ensureSavedPoster(root, asset);
    const target = join(root, "Guardados", "poster.jpg");
    assert.equal(await readFile(target, "utf8"), "poster-v1");

    await ensureSavedPoster(root, other);
    assert.equal(await readFile(target, "utf8"), "poster-v1");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
