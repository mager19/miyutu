import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DeleteDownloadError, deleteDownload } from "./delete-download.ts";

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function withLibrary(fn: (root: string, outside: string) => Promise<void>): Promise<void> {
  const base = await mkdtemp(join(tmpdir(), "miyutu-delete-"));
  const root = join(base, "library");
  const outside = join(base, "outside");
  await mkdir(root, { recursive: true });
  await mkdir(outside, { recursive: true });
  try {
    await fn(root, outside);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

async function seed(dir: string, name: string): Promise<{ video: string; thumb: string }> {
  await mkdir(dir, { recursive: true });
  const video = join(dir, `${name}.mp4`);
  const thumb = join(dir, `${name}.jpg`);
  await writeFile(video, "video-bytes");
  await writeFile(thumb, "thumb-bytes");
  return { video, thumb };
}

test("deleteDownload removes the video and its .jpg thumbnail, keeping the folder and its poster", async () => {
  await withLibrary(async (root) => {
    const season = join(root, "Chan", "Season 2026");
    const { video, thumb } = await seed(season, "Chan - 2026-11-20 - T [v1]");
    const other = join(season, "Chan - 2026-11-21 - Other [v2].mp4");
    await writeFile(other, "x");
    await writeFile(join(season, "poster.jpg"), "poster");

    await deleteDownload(root, video);

    assert.equal(await exists(video), false);
    assert.equal(await exists(thumb), false);
    assert.equal(await exists(other), true);
    assert.equal(await exists(join(season, "poster.jpg")), true);
  });
});

test("deleteDownload works when the video has no thumbnail", async () => {
  await withLibrary(async (root) => {
    const season = join(root, "Chan", "Season 2026");
    await mkdir(season, { recursive: true });
    const video = join(season, "Chan - 2026-11-20 - T [v1].mp4");
    await writeFile(video, "x");
    await deleteDownload(root, video);
    assert.equal(await exists(video), false);
  });
});

test("deleteDownload refuses files outside the library and leaves them untouched", async () => {
  await withLibrary(async (root, outside) => {
    const { video, thumb } = await seed(outside, "Elsewhere [v1]");
    await assert.rejects(deleteDownload(root, video), (err: unknown) => {
      assert.ok(err instanceof DeleteDownloadError);
      assert.equal(err.code, "outside");
      return true;
    });
    await assert.rejects(deleteDownload(root, join(root, "..", "outside", "Elsewhere [v1].mp4")), DeleteDownloadError);
    assert.equal(await exists(video), true);
    assert.equal(await exists(thumb), true);
  });
});

test("deleteDownload refuses a library path that is a symlink to a file outside the library", async () => {
  await withLibrary(async (root, outside) => {
    const { video: target } = await seed(outside, "Real [v1]");
    const season = join(root, "Chan", "Season 2026");
    await mkdir(season, { recursive: true });
    const link = join(season, "Chan - 2026-11-20 - Link [v1].mp4");
    await symlink(target, link);
    await assert.rejects(deleteDownload(root, link), DeleteDownloadError);
    assert.equal(await exists(target), true);
  });
});

test("deleteDownload deletes a library file whose name starts with two dots", async () => {
  await withLibrary(async (root) => {
    const video = join(root, "..odd name [v3].mp4");
    await writeFile(video, "x");
    await deleteDownload(root, video);
    assert.equal(await exists(video), false);
  });
});

test("deleteDownload refuses videos in Guardados", async () => {
  await withLibrary(async (root) => {
    const { video, thumb } = await seed(join(root, "Guardados", "Chan"), "Chan - 2026-11-20 - T [v1]");
    await assert.rejects(deleteDownload(root, video), (err: unknown) => {
      assert.ok(err instanceof DeleteDownloadError);
      assert.equal(err.code, "saved");
      return true;
    });
    assert.equal(await exists(video), true);
    assert.equal(await exists(thumb), true);
  });
});

test("deleteDownload refuses the library root itself and folders", async () => {
  await withLibrary(async (root) => {
    const season = join(root, "Chan", "Season 2026");
    await mkdir(season, { recursive: true });
    await assert.rejects(deleteDownload(root, root), DeleteDownloadError);
    await assert.rejects(deleteDownload(root, season), DeleteDownloadError);
    assert.equal(await exists(season), true);
  });
});

test("deleteDownload reports a missing file as code missing", async () => {
  await withLibrary(async (root) => {
    await assert.rejects(deleteDownload(root, join(root, "Chan", "Season 2026", "gone.mp4")), (err: unknown) => {
      assert.ok(err instanceof DeleteDownloadError);
      assert.equal(err.code, "missing");
      return true;
    });
  });
});
