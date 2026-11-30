import { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import { XMLParser } from "fast-xml-parser";
import type { DatabaseSync } from "node:sqlite";
import { createReadStream, existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import {
  deleteSaved,
  getSaved,
  getSavedByJobId,
  insertSaved,
  listSaved,
  listTags,
  normalizeTags,
  updateSaved,
  type SavedRow,
} from "./store/saved.ts";
import {
  getPlayback,
  listContinueWatching,
  listPlayback,
  recordPlayback,
  resumePosition,
  type Playback,
} from "./store/playback.ts";
import { parseRange, contentTypeFor } from "./http/range.ts";
import { ensureSavedPoster, FileMoveError, moveWithThumbnail, savedTargetPath } from "./library/saved-files.ts";
import { DeleteDownloadError, deleteDownload } from "./library/delete-download.ts";
import type { FetchText } from "./youtube/feed.ts";
import { channelFeedUrl, HttpError } from "./youtube/feed.ts";
import { parseChannelPage } from "./youtube/channel-page.ts";
import { fetchOEmbed } from "./youtube/oembed.ts";
import { parseChannelRef, parseVideoId } from "./youtube/urls.ts";
import { parseTakeoutCsv } from "./youtube/takeout.ts";
import { addChannel, listChannels, removeChannel, setChannelActive } from "./store/channels.ts";
import { enqueue, getJob, listJobs, retryJob, setJobFilePath, type JobSource } from "./store/jobs.ts";
import { listRecentVideos, type RecentVideosFilter, type VideoRow } from "./store/videos.ts";
import { getSettings, SettingsError, updateSettings, type Settings } from "./settings.ts";
import { withFeatured } from "./featured.ts";
import {
  getTopic,
  listTopics,
  activateQuery,
  updateTopic,
  proposeTopics,
  TopicExistsError,
  type TopicStatus,
} from "./store/topics.ts";
import { dismissSuggestion, listSuggestions } from "./store/suggestions.ts";
import { getVideoDetails } from "./store/video-details.ts";

export type ServerDeps = {
  db: DatabaseSync;
  fetchText: FetchText;
  poller: { refreshNow(): Promise<unknown> };
  worker: { status(): { paused: string | null; current: number | null }; kick(): void };
  now: () => Date;
  publicDir: string;
  savedPosterAsset?: string;
  suggestions?: { seed(topicId: number): void };
};

const ALLOWED_DAYS = [1, 7, 30, 90] as const;
const PEER_DAYS = 60;
const ALLOWED_SETTINGS_KEYS: (keyof Settings)[] = [
  "libraryRoot",
  "pollIntervalMinutes",
  "featuredThreshold",
  "inboxPlaylistUrl",
  "maxHeight",
  "cookiesBrowser",
  "markWatched",
];
const JOB_SOURCES = new Set<JobSource>(["panel", "url", "extension", "suggestion"]);

function isLoopback(address: string | undefined): boolean {
  if (!address) return false;
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function setCors(reply: FastifyReply, request: FastifyRequest): void {
  const origin = request.headers.origin;
  if (typeof origin === "string" && origin.startsWith("chrome-extension://")) {
    reply.header("access-control-allow-origin", origin);
  }
}

function badRequest(reply: FastifyReply, message: string): FastifyReply {
  return reply.status(400).send({ error: message });
}

function clientIp(request: FastifyRequest): string | undefined {
  return request.socket.remoteAddress;
}

function parseBoolean(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    return value === "true" || value === "1";
  }
  return false;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

async function fileExists(path: string | null): Promise<boolean> {
  if (!path) return false;
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function playbackPayload(p: Playback | null): { position: number; duration: number; watched: boolean } | null {
  if (!p) return null;
  return { position: p.position, duration: p.duration, watched: p.watched };
}

function savedIdsByJobId(db: DatabaseSync): Map<number, number> {
  const rows = db.prepare("SELECT id, job_id FROM saved").all() as { id: number; job_id: number }[];
  const map = new Map<number, number>();
  for (const row of rows) {
    map.set(Number(row.job_id), Number(row.id));
  }
  return map;
}

type VideosQuery = {
  channelId?: string;
  days: number;
  featuredOnly: boolean;
  hideDownloaded: boolean;
  includeShorts: boolean;
  sort: "newest" | "ratio";
};

function parseVideosQuery(query: Record<string, unknown>): VideosQuery {
  const rawDays = typeof query.days === "string" ? Number.parseInt(query.days, 10) : Number(query.days);
  const days = ALLOWED_DAYS.includes(rawDays as (typeof ALLOWED_DAYS)[number]) ? rawDays : 7;
  const sort = query.sort === "ratio" ? "ratio" : "newest";
  return {
    channelId: typeof query.channelId === "string" && query.channelId !== "" ? query.channelId : undefined,
    days,
    featuredOnly: parseBoolean(query.featuredOnly),
    hideDownloaded: parseBoolean(query.hideDownloaded),
    includeShorts: parseBoolean(query.includeShorts),
    sort,
  };
}

function asObject(body: unknown): Record<string, unknown> | null {
  if (body && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  return null;
}

type SavedPayload = { tags?: string[]; comment?: string };

function validateSavedPayload(body: Record<string, unknown>): SavedPayload | { error: string } {
  const result: SavedPayload = {};
  if (body.tags !== undefined) {
    if (!Array.isArray(body.tags) || !body.tags.every((t) => typeof t === "string")) {
      return { error: "invalid tags" };
    }
    result.tags = body.tags as string[];
  }
  if (body.comment !== undefined) {
    if (typeof body.comment !== "string" || body.comment.length > 5000) {
      return { error: "invalid comment" };
    }
    result.comment = body.comment;
  }
  return result;
}

export function buildServer(deps: ServerDeps): FastifyInstance {
  const { db, fetchText, poller, worker, now, publicDir, savedPosterAsset = "" } = deps;

  const app = Fastify({ logger: false });

  app.addContentTypeParser("text/csv", { parseAs: "string" }, (_request, body, done) => {
    done(null, body);
  });
  app.addContentTypeParser("text/plain", { parseAs: "string" }, (_request, body, done) => {
    done(null, body);
  });

  app.addHook("onSend", async (_request, reply, payload) => {
    setCors(reply, _request);
    return payload;
  });

  app.get("/api/videos", async (request, reply) => {
    const q = parseVideosQuery(request.query as Record<string, unknown>);
    const settings = getSettings(db);

    const filter: RecentVideosFilter = {
      channelId: q.channelId,
      sinceDays: q.days,
      includeShorts: q.includeShorts,
    };
    const rows = listRecentVideos(db, filter, now());

    const peerFilter: RecentVideosFilter = {
      sinceDays: PEER_DAYS,
      includeShorts: true,
    };
    const allChannelRows = listRecentVideos(db, peerFilter, now());

    let scored = withFeatured(rows, allChannelRows, settings.featuredThreshold, now());

    if (q.featuredOnly) {
      scored = scored.filter((r) => r.featured);
    }
    if (q.hideDownloaded) {
      scored = scored.filter((r) => r.jobStatus !== "done");
    }

    if (q.sort === "ratio") {
      scored.sort((a, b) => (b.ratio ?? -Infinity) - (a.ratio ?? -Infinity));
    }

    return reply.send(scored);
  });

  app.post("/api/jobs", async (request, reply) => {
    const body = asObject(request.body);
    if (!body || typeof body.url !== "string") {
      return badRequest(reply, "url is required");
    }

    const rawSource = body.source ?? "url";
    if (typeof rawSource !== "string" || !JOB_SOURCES.has(rawSource as JobSource)) {
      return badRequest(reply, "source must be one of panel, url, extension, suggestion");
    }
    const source = rawSource as JobSource;

    const videoId = parseVideoId(body.url);
    if (videoId === null) {
      return badRequest(reply, "Not a YouTube video URL");
    }

    let title: string | null = null;
    let channelTitle: string | null = null;

    const existingVideo = listRecentVideos(
      db,
      { sinceDays: 3650, includeShorts: true },
      now(),
    ).find((v) => v.id === videoId);

    if (existingVideo) {
      title = existingVideo.title;
      channelTitle = existingVideo.channelTitle;
    } else {
      const meta = await fetchOEmbed(fetchText, body.url);
      if (meta) {
        title = meta.title;
        channelTitle = meta.authorName;
      }
    }

    const result = enqueue(
      db,
      { videoId, url: body.url, title, channelTitle, source },
      now(),
    );
    worker.kick();

    const statusCode = result.created ? 201 : 200;
    return reply.status(statusCode).send(result.job);
  });

  app.get("/api/jobs", async (_request, reply) => {
    const savedIds = savedIdsByJobId(db);
    const playbackMap = listPlayback(db);
    return reply.send(
      listJobs(db).map((job) => ({
        ...job,
        savedId: savedIds.get(job.id) ?? null,
        playback: playbackPayload(playbackMap.get(job.id) ?? null),
        // A done download whose file the owner deleted from disk.
        fileMissing: job.status === "done" && (job.filePath === null || !existsSync(job.filePath)),
      })),
    );
  });

  // Permanently deletes a downloaded video and its thumbnail. The job row stays,
  // so the video is never downloaded again; Descargas hides it as fileMissing.
  app.delete("/api/jobs/:id/file", async (request, reply) => {
    const address = clientIp(request);
    if (!isLoopback(address)) {
      return reply.status(403).send({ error: "forbidden" });
    }

    const idParam = (request.params as { id: string }).id;
    if (!/^\d+$/.test(idParam)) {
      return reply.status(404).send({ error: "not found" });
    }
    const job = getJob(db, Number(idParam));
    if (!job) {
      return reply.status(404).send({ error: "not found" });
    }
    if (job.status !== "done" || job.filePath === null) {
      return badRequest(reply, "video not downloaded");
    }
    if (savedIdsByJobId(db).has(job.id)) {
      return reply.status(409).send({ error: "video is saved" });
    }
    const libraryRoot = getSettings(db).libraryRoot;
    if (!libraryRoot) {
      return badRequest(reply, "library root not set");
    }

    try {
      await deleteDownload(libraryRoot, job.filePath);
    } catch (err) {
      if (err instanceof DeleteDownloadError) {
        if (err.code === "missing") return reply.send({ ok: true });
        if (err.code === "saved") return reply.status(409).send({ error: "video is saved" });
        return badRequest(reply, "file is outside the library");
      }
      throw err;
    }
    return reply.send({ ok: true });
  });

  app.get("/api/jobs/:id", async (request, reply) => {
    const idParam = (request.params as { id: string }).id;
    if (!/^\d+$/.test(idParam)) {
      return reply.status(404).send({ error: "not found" });
    }
    const id = Number(idParam);

    const job = getJob(db, id);
    if (!job) {
      return reply.status(404).send({ error: "not found" });
    }

    const playback = getPlayback(db, id);
    const saved = getSavedByJobId(db, id);

    return reply.send({
      job: {
        ...job,
        playback: playbackPayload(playback),
        resumeAt: resumePosition(playback),
        saved: saved ? { id: saved.id, tags: saved.tags, comment: saved.comment } : null,
        fileExists: await fileExists(job.filePath),
        details: getVideoDetails(db, job.videoId),
      },
    });
  });

  app.get("/api/jobs/:id/media", async (request, reply) => {
    const idParam = (request.params as { id: string }).id;
    if (!/^\d+$/.test(idParam)) {
      return reply.status(404).send({ error: "not found" });
    }
    const id = Number(idParam);

    const job = getJob(db, id);
    if (!job) {
      return reply.status(404).send({ error: "not found" });
    }

    const path = job.filePath;
    if (!path || !(await fileExists(path))) {
      return reply.status(404).send({ error: "file not found" });
    }

    const { size } = await stat(path);
    const range = parseRange(request.headers.range, size);
    const type = contentTypeFor(path);

    reply.header("accept-ranges", "bytes");
    reply.header("content-type", type);

    if (range.kind === "full") {
      reply.header("content-length", String(size));
      return reply.status(200).send(createReadStream(path));
    }

    if (range.kind === "unsatisfiable") {
      reply.header("content-range", `bytes */${size}`);
      return reply.status(416).send();
    }

    const { start, end } = range;
    const length = end - start + 1;
    reply.header("content-length", String(length));
    reply.header("content-range", `bytes ${start}-${end}/${size}`);
    return reply.status(206).send(createReadStream(path, { start, end }));
  });

  app.put("/api/jobs/:id/playback", async (request, reply) => {
    const address = clientIp(request);
    if (!isLoopback(address)) {
      return reply.status(403).send({ error: "forbidden" });
    }

    const idParam = (request.params as { id: string }).id;
    if (!/^\d+$/.test(idParam)) {
      return reply.status(404).send({ error: "not found" });
    }
    const id = Number(idParam);

    const job = getJob(db, id);
    if (!job) {
      return reply.status(404).send({ error: "not found" });
    }

    const body = asObject(request.body);
    if (
      !body ||
      typeof body.position !== "number" ||
      typeof body.duration !== "number" ||
      !Number.isFinite(body.position) ||
      !Number.isFinite(body.duration) ||
      body.position < 0 ||
      body.duration < 0
    ) {
      return reply.status(400).send({ error: "invalid playback" });
    }

    const ended = body.ended === true;

    try {
      const playback = recordPlayback(
        db,
        id,
        { position: body.position, duration: body.duration, ended },
        now(),
      );
      return reply.send({ playback });
    } catch (err) {
      if (err instanceof RangeError) {
        return reply.status(400).send({ error: "invalid playback" });
      }
      throw err;
    }
  });

  app.get("/api/continue-watching", async (_request, reply) => {
    const rows = listContinueWatching(db);
    const withExists = await Promise.all(
      rows.map(async (row) => ({ row, exists: await fileExists(row.filePath) })),
    );
    return reply.send({ items: withExists.filter(({ exists }) => exists).map(({ row }) => row) });
  });

  app.post("/api/jobs/:id/retry", async (request, reply) => {
    const id = Number.parseInt((request.params as { id: string }).id, 10);
    if (!Number.isFinite(id)) {
      return badRequest(reply, "invalid job id");
    }

    try {
      const job = retryJob(db, id, now());
      worker.kick();
      return reply.send(job);
    } catch (err) {
      const message = errorMessage(err);
      if (message.includes("not found")) {
        return reply.status(404).send({ error: message });
      }
      if (message.includes("only failed jobs")) {
        return reply.status(400).send({ error: message });
      }
      throw err;
    }
  });

  app.get("/api/channels", async (_request, reply) => {
    return reply.send(listChannels(db));
  });

  app.post("/api/channels", async (request, reply) => {
    const body = asObject(request.body);
    if (!body || typeof body.url !== "string") {
      return badRequest(reply, "url is required");
    }

    const ref = parseChannelRef(body.url);
    if (ref === null) {
      return badRequest(reply, "Not a YouTube channel URL");
    }

    let info: { channelId: string; title: string; thumbnailUrl: string | null } | null = null;

    try {
      if (ref.kind === "page") {
        const html = await fetchText(ref.url);
        const page = parseChannelPage(html);
        info = { channelId: page.channelId, title: page.title, thumbnailUrl: page.thumbnailUrl };
      } else if (ref.kind === "video") {
        const meta = await fetchOEmbed(fetchText, ref.url);
        if (!meta) {
          return badRequest(reply, "Not a YouTube channel URL");
        }
        const html = await fetchText(meta.authorUrl);
        const page = parseChannelPage(html);
        info = { channelId: page.channelId, title: page.title, thumbnailUrl: page.thumbnailUrl };
      } else {
        let title: string | null = null;
        try {
          const xml = await fetchText(channelFeedUrl(ref.channelId));
          const parsed = new XMLParser({
            ignoreAttributes: false,
            parseTagValue: false,
            htmlEntities: true,
          }).parse(xml) as Record<string, unknown>;
          const feed = parsed?.feed;
          if (feed && typeof feed === "object") {
            const feedTitle = (feed as Record<string, unknown>).title;
            if (typeof feedTitle === "string") title = feedTitle;
          }
        } catch {
          // fall through to page fetch for title
        }

        let thumbnailUrl: string | null = null;
        try {
          const pageUrl = `https://www.youtube.com/channel/${ref.channelId}`;
          const html = await fetchText(pageUrl);
          const page = parseChannelPage(html);
          title = title ?? page.title;
          thumbnailUrl = page.thumbnailUrl;
        } catch {
          // thumbnail is best-effort
        }

        info = {
          channelId: ref.channelId,
          title: title || ref.channelId,
          thumbnailUrl,
        };
      }
    } catch (err) {
      const message = errorMessage(err);
      if (err instanceof HttpError || err instanceof Error) {
        return badRequest(reply, message || "Not a YouTube channel URL");
      }
      return badRequest(reply, "Not a YouTube channel URL");
    }

    if (!info || info.title === "") {
      return badRequest(reply, "Not a YouTube channel URL");
    }

    const result = addChannel(
      db,
      {
        id: info.channelId,
        title: info.title,
        url: `https://www.youtube.com/channel/${info.channelId}`,
        thumbnailUrl: info.thumbnailUrl,
      },
      now(),
    );

    poller.refreshNow().catch((err: unknown) => {
      // Intentionally ignore: refresh is a background best-effort call.
      void err;
    });

    return reply.status(201).send(result.channel);
  });

  app.post("/api/channels/import", async (request, reply) => {
    const csv = typeof request.body === "string" ? request.body : "";
    const rows = parseTakeoutCsv(csv);
    let added = 0;
    let skipped = 0;
    for (const row of rows) {
      const result = addChannel(
        db,
        {
          id: row.channelId,
          title: row.title,
          url: row.url,
          thumbnailUrl: null,
        },
        now(),
      );
      if (result.created) added++;
      else skipped++;
    }
    return reply.send({ added, skipped });
  });

  app.patch("/api/channels/:id", async (request, reply) => {
    const id = (request.params as { id: string }).id;
    const body = asObject(request.body);
    if (!body || typeof body.active !== "boolean") {
      return badRequest(reply, "active boolean is required");
    }
    setChannelActive(db, id, body.active);
    return reply.send({ id, active: body.active });
  });

  app.delete("/api/channels/:id", async (request, reply) => {
    const id = (request.params as { id: string }).id;
    removeChannel(db, id);
    return reply.status(204).send();
  });

  app.get("/api/settings", async (_request, reply) => {
    return reply.send(getSettings(db));
  });

  app.put("/api/settings", async (request, reply) => {
    const address = clientIp(request);
    if (!isLoopback(address)) {
      return reply.status(403).send({ error: "Settings can only be changed from this Mac" });
    }

    const body = asObject(request.body);
    if (!body) {
      return badRequest(reply, "settings object is required");
    }

    const keys = Object.keys(body);
    const unknown = keys.filter((k) => !ALLOWED_SETTINGS_KEYS.includes(k as keyof Settings));
    if (unknown.length > 0) {
      return badRequest(reply, `unknown setting keys: ${unknown.join(", ")}`);
    }

    try {
      const settings = updateSettings(db, body as Partial<Settings>);
      return reply.send(settings);
    } catch (err) {
      if (err instanceof SettingsError) {
        return badRequest(reply, err.message);
      }
      throw err;
    }
  });

  app.post("/api/refresh", async (_request, reply) => {
    try {
      const result = await poller.refreshNow();
      return reply.send(result);
    } catch (err) {
      return reply.status(500).send({ error: errorMessage(err) });
    }
  });

  app.get("/api/status", async (_request, reply) => {
    const status = worker.status();
    const pendingCount = listJobs(db).filter((j) => j.status === "pending").length;
    return reply.send({
      downloadsPaused: status.paused,
      currentJobId: status.current,
      pendingCount,
    });
  });

  app.get("/api/saved", async (request, reply) => {
    const query = request.query as Record<string, unknown>;
    const rows = listSaved(db, {
      tag: typeof query.tag === "string" ? query.tag : undefined,
      q: typeof query.q === "string" ? query.q : undefined,
    });
    const saved = await Promise.all(
      rows.map(async (row) => ({ ...row, fileExists: await fileExists(row.filePath) })),
    );
    return reply.send({ saved });
  });

  app.post("/api/saved", async (request, reply) => {
    const address = clientIp(request);
    if (!isLoopback(address)) {
      return reply.status(403).send({ error: "forbidden" });
    }

    const body = asObject(request.body);
    if (!body) {
      return badRequest(reply, "body required");
    }

    const rawJobId = body.jobId;
    if (typeof rawJobId !== "number" || !Number.isInteger(rawJobId) || rawJobId <= 0) {
      return badRequest(reply, "invalid jobId");
    }
    const jobId = rawJobId;

    const payload = validateSavedPayload(body);
    if ("error" in payload) {
      return badRequest(reply, payload.error);
    }
    const tags = payload.tags ?? [];
    const comment = payload.comment ?? "";

    const job = getJob(db, jobId);
    if (!job) {
      return reply.status(404).send({ error: "job not found" });
    }
    if (job.status !== "done") {
      return badRequest(reply, "job not done");
    }
    if (getSavedByJobId(db, jobId)) {
      return reply.status(409).send({ error: "already saved" });
    }

    const originalPath = job.filePath;
    if (!originalPath || !(await fileExists(originalPath))) {
      return reply.status(404).send({ error: "file not found" });
    }

    const settings = getSettings(db);
    const libraryRoot = settings.libraryRoot;
    if (!libraryRoot) {
      return badRequest(reply, "library root not set");
    }

    const targetPath = savedTargetPath(libraryRoot, originalPath);
    try {
      await moveWithThumbnail(originalPath, targetPath);
    } catch (err) {
      if (err instanceof FileMoveError) {
        if (err.code === "missing") {
          return reply.status(404).send({ error: "file not found" });
        }
        if (err.code === "exists") {
          return reply.status(409).send({ error: "target exists" });
        }
      }
      throw err;
    }

    try {
      setJobFilePath(db, jobId, targetPath, now());
      const saved = insertSaved(
        db,
        { jobId, videoId: job.videoId, originalPath, comment, tags },
        now(),
      );

      await ensureSavedPoster(libraryRoot, savedPosterAsset).catch((err: unknown) => {
        console.error(`ensure saved poster failed: ${err instanceof Error ? err.message : String(err)}`);
      });

      return reply.status(201).send({ saved });
    } catch (err) {
      try {
        await moveWithThumbnail(targetPath, originalPath);
      } catch (rollbackErr) {
        console.error(
          `rollback saved move failed: ${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}`,
        );
      }
      return reply.status(500).send({ error: "internal server error" });
    }
  });

  app.patch("/api/saved/:id", async (request, reply) => {
    const address = clientIp(request);
    if (!isLoopback(address)) {
      return reply.status(403).send({ error: "forbidden" });
    }

    const idParam = (request.params as { id: string }).id;
    if (!/^\d+$/.test(idParam)) {
      return reply.status(404).send({ error: "not found" });
    }
    const id = Number(idParam);

    const body = asObject(request.body);
    if (!body) {
      return badRequest(reply, "body required");
    }

    const payload = validateSavedPayload(body);
    if ("error" in payload) {
      return badRequest(reply, payload.error);
    }
    const patch: { tags?: string[]; comment?: string } = {};
    if (payload.tags !== undefined) patch.tags = payload.tags;
    if (payload.comment !== undefined) patch.comment = payload.comment;

    const saved = updateSaved(db, id, patch, now());
    if (!saved) {
      return reply.status(404).send({ error: "not found" });
    }
    return reply.send({ saved });
  });

  app.delete("/api/saved/:id", async (request, reply) => {
    const address = clientIp(request);
    if (!isLoopback(address)) {
      return reply.status(403).send({ error: "forbidden" });
    }

    const idParam = (request.params as { id: string }).id;
    if (!/^\d+$/.test(idParam)) {
      return reply.status(404).send({ error: "not found" });
    }
    const id = Number(idParam);

    const saved = getSaved(db, id);
    if (!saved) {
      return reply.status(404).send({ error: "not found" });
    }

    if (saved.filePath && (await fileExists(saved.filePath))) {
      try {
        await moveWithThumbnail(saved.filePath, saved.originalPath);
      } catch (err) {
        if (err instanceof FileMoveError && err.code === "exists") {
          return reply.status(409).send({ error: "original path occupied" });
        }
        throw err;
      }
      setJobFilePath(db, saved.jobId, saved.originalPath, now());
    }

    deleteSaved(db, id);
    return reply.send({ ok: true });
  });

  app.get("/api/tags", async (_request, reply) => {
    return reply.send({ tags: listTags(db) });
  });

  app.get("/api/topics", async (_request, reply) => {
    proposeTopics(db, now());
    // The internal feed topic is not a topic the owner manages.
    return reply.send({ topics: listTopics(db).filter((t) => t.origin !== "feed") });
  });

  app.post("/api/topics", async (request, reply) => {
    const address = clientIp(request);
    if (!isLoopback(address)) {
      return reply.status(403).send({ error: "forbidden" });
    }

    const body = asObject(request.body);
    if (!body || typeof body.query !== "string") {
      return badRequest(reply, "invalid query");
    }

    try {
      const { topic, created } = activateQuery(db, body.query, now());
      if (topic.status === "active" && topic.seededAt === null) {
        deps.suggestions?.seed(topic.id);
      }
      return reply.status(created ? 201 : 200).send({ topic });
    } catch (err) {
      if (err instanceof RangeError) {
        return badRequest(reply, "invalid query");
      }
      throw err;
    }
  });

  app.patch("/api/topics/:id", async (request, reply) => {
    const address = clientIp(request);
    if (!isLoopback(address)) {
      return reply.status(403).send({ error: "forbidden" });
    }

    const idParam = (request.params as { id: string }).id;
    if (!/^\d+$/.test(idParam)) {
      return reply.status(404).send({ error: "not found" });
    }
    const id = Number(idParam);

    const body = asObject(request.body);
    if (!body) {
      return badRequest(reply, "invalid topic");
    }

    const patch: { status?: TopicStatus; query?: string } = {};
    if (body.status !== undefined) {
      if (typeof body.status !== "string" || !["proposed", "active", "dismissed"].includes(body.status)) {
        return badRequest(reply, "invalid topic");
      }
      patch.status = body.status as TopicStatus;
    }
    if (body.query !== undefined) {
      if (typeof body.query !== "string") {
        return badRequest(reply, "invalid topic");
      }
      patch.query = body.query;
    }

    try {
      const topic = updateTopic(db, id, patch, now());
      if (!topic) {
        return reply.status(404).send({ error: "not found" });
      }
      if (topic.status === "active" && topic.seededAt === null) {
        deps.suggestions?.seed(topic.id);
      }
      return reply.send({ topic });
    } catch (err) {
      if (err instanceof RangeError) {
        return badRequest(reply, "invalid topic");
      }
      if (err instanceof TopicExistsError) {
        return reply.status(409).send({ error: "topic exists" });
      }
      throw err;
    }
  });

  app.get("/api/suggestions", async (_request, reply) => {
    return reply.send({ groups: listSuggestions(db) });
  });

  app.post("/api/suggestions/:videoId/dismiss", async (request, reply) => {
    const address = clientIp(request);
    if (!isLoopback(address)) {
      return reply.status(403).send({ error: "forbidden" });
    }

    const videoId = (request.params as { videoId: string }).videoId;
    const ok = dismissSuggestion(db, videoId);
    if (!ok) {
      return reply.status(404).send({ error: "not found" });
    }
    return reply.send({ ok: true });
  });

  app.options("/api/jobs", async (request, reply) => {
    setCors(reply, request);
    reply.header("access-control-allow-methods", "GET, POST, OPTIONS");
    reply.header("access-control-allow-headers", "Content-Type");
    return reply.status(204).send();
  });

  app.register(fastifyStatic, {
    root: publicDir,
    prefix: "/",
    wildcard: true,
  });

  return app;
}
