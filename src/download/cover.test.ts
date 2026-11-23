import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { HttpError } from "../youtube/feed.ts";
import { backfillCovers, buildCoverArgs, resolveChannelImage, writeCoversIfMissing, type CoverDeps } from "./cover.ts";

test("backfillCovers only handles channel folders without a show poster, using a video id from their files", async () => {
  const root = await mkdtemp(join(tmpdir(), "miyutu-backfill-"));
  try {
    const done = join(root, "Has Poster");
    const todo = join(root, "Needs Poster");
    await mkdir(join(done, "Season 2026"), { recursive: true });
    await writeFile(join(done, "poster.jpg"), "x");
    await mkdir(join(todo, "Season 2026"), { recursive: true });
    await writeFile(join(todo, "Season 2026", "Needs Poster - 2026-10-08 - Title [lDrAZ1wAyVs].mp4"), "");
    await mkdir(join(root, "Empty Channel"), { recursive: true });

    const resolved: string[] = [];
    const written: [string, string][] = [];
    const count = await backfillCovers(
      root,
      async (id) => {
        resolved.push(id);
        return `https://img/${id}`;
      },
      async (dir, url) => {
        written.push([dir, url]);
      },
      () => {},
    );

    assert.equal(count, 1);
    assert.deepEqual(resolved, ["lDrAZ1wAyVs"]);
    assert.deepEqual(written, [[todo, "https://img/lDrAZ1wAyVs"]]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("backfillCovers skips the Guardados folder entirely", async () => {
  const root = await mkdtemp(join(tmpdir(), "miyutu-backfill-"));
  try {
    const savedChannel = join(root, "Guardados", "Saved Channel");
    await mkdir(savedChannel, { recursive: true });
    await writeFile(join(savedChannel, "Saved Channel - 2026-11-20 - Title [lDrAZ1wAyVs].mp4"), "");

    const resolved: string[] = [];
    const written: [string, string][] = [];
    const count = await backfillCovers(
      root,
      async (id) => {
        resolved.push(id);
        return `https://img/${id}`;
      },
      async (dir, url) => {
        written.push([dir, url]);
      },
      () => {},
    );

    assert.equal(count, 0);
    assert.deepEqual(resolved, []);
    assert.deepEqual(written, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const AVATAR = Buffer.from("avatar-bytes");

async function tempLibrary(): Promise<{ root: string; channelDir: string }> {
  const root = await mkdtemp(join(tmpdir(), "miyutu-cover-"));
  const channelDir = join(root, "Some Channel");
  await mkdir(join(channelDir, "Season 2025"), { recursive: true });
  await mkdir(join(channelDir, "Season 2026"), { recursive: true });
  return { root, channelDir };
}

function fakeDeps(opts: { ffmpegFails?: boolean } = {}): CoverDeps & { ffmpegCalls: string[][] } {
  const ffmpegCalls: string[][] = [];
  return {
    ffmpegCalls,
    download: async () => AVATAR,
    runFfmpeg: async (args) => {
      ffmpegCalls.push(args);
      if (opts.ffmpegFails) throw new Error("ffmpeg exited with code 1");
      await writeFile(args[args.length - 1], "cover-bytes");
    },
  };
}

test("buildCoverArgs renders a 1000x1500 blurred-background cover from the avatar", () => {
  const args = buildCoverArgs("/tmp/avatar.jpg", "/tmp/out.jpg");
  assert.deepEqual(args.slice(0, 3), ["-y", "-i", "/tmp/avatar.jpg"]);
  assert.equal(args.at(-1), "/tmp/out.jpg");
  const graph = args[args.indexOf("-filter_complex") + 1];
  assert.match(graph, /crop=1000:1500/);
  assert.match(graph, /gblur/);
  assert.match(graph, /overlay/);
  assert.deepEqual(args.slice(args.indexOf("-frames:v"), args.indexOf("-frames:v") + 2), ["-frames:v", "1"]);
});

test("writeCoversIfMissing writes the show poster and one per season", async () => {
  const { root, channelDir } = await tempLibrary();
  try {
    const deps = fakeDeps();
    await writeCoversIfMissing(channelDir, "https://yt3.example/avatar", deps);
    assert.equal(await readFile(join(channelDir, "poster.jpg"), "utf8"), "cover-bytes");
    assert.equal(await readFile(join(channelDir, "Season 2025", "poster.jpg"), "utf8"), "cover-bytes");
    assert.equal(await readFile(join(channelDir, "Season 2026", "poster.jpg"), "utf8"), "cover-bytes");
    assert.equal(deps.ffmpegCalls.length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("writeCoversIfMissing never overwrites an existing poster and skips work when nothing is missing", async () => {
  const { root, channelDir } = await tempLibrary();
  try {
    await writeFile(join(channelDir, "poster.jpg"), "manual");
    const deps = fakeDeps();
    await writeCoversIfMissing(channelDir, "https://yt3.example/avatar", deps);
    assert.equal(await readFile(join(channelDir, "poster.jpg"), "utf8"), "manual");
    assert.equal(await readFile(join(channelDir, "Season 2026", "poster.jpg"), "utf8"), "cover-bytes");

    const again = fakeDeps();
    await writeCoversIfMissing(channelDir, "https://yt3.example/avatar", again);
    assert.equal(again.ffmpegCalls.length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("writeCoversIfMissing falls back to the raw avatar when ffmpeg fails", async () => {
  const { root, channelDir } = await tempLibrary();
  try {
    await writeCoversIfMissing(channelDir, "https://yt3.example/avatar", fakeDeps({ ffmpegFails: true }));
    assert.equal(await readFile(join(channelDir, "poster.jpg"), "utf8"), "avatar-bytes");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("resolveChannelImage follows oEmbed author_url to the channel page avatar", async () => {
  const pages: Record<string, string> = {
    "https://www.youtube.com/oembed?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3Dabc&format=json": JSON.stringify({
      title: "T",
      author_name: "Some Channel",
      author_url: "https://www.youtube.com/@some",
    }),
    "https://www.youtube.com/@some":
      '<link rel="canonical" href="https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv"><meta property="og:title" content="Some Channel"><meta property="og:image" content="https://yt3.example/avatar=s900">',
  };
  const fetchText = async (url: string) => {
    const body = pages[url];
    if (body === undefined) throw new HttpError(404);
    return body;
  };
  assert.equal(await resolveChannelImage(fetchText, "abc"), "https://yt3.example/avatar=s900");
  assert.equal(await resolveChannelImage(fetchText, "missing"), null);
});
