import type { RunYtDlp } from "../download/ytdlp.ts";
import type { SearchResult } from "../store/suggestions.ts";

const RESULT_PREFIX = "MIYUTU_RESULT ";
const RESULT_PRINT = "MIYUTU_RESULT %(.{id,title,channel,channel_id,duration,view_count,url,upload_date,timestamp})j";
const SEARCH_RESULTS = 10;
/** How many home-feed entries are read per fetch. */
export const FEED_MAX_ITEMS = 40;

/** Makes yt-dlp read the relative age text of flat results ("3 days ago") as an approximate date. */
const APPROXIMATE_DATE_ARGS = ["--extractor-args", "youtubetab:approximate_date"];

/** yt-dlp arguments for a flat YouTube search that prints one MIYUTU_RESULT line per video. */
export function buildSearchArgs(query: string, mode: "relevance" | "date"): string[] {
  // The results page is used in both modes because only it carries dates.
  // yt-dlp removed the ytsearchdate extractor; sp=CAI%3D sorts by upload date.
  const sort = mode === "date" ? "&sp=CAI%3D" : "";
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}${sort}`;
  return [
    "--flat-playlist",
    ...APPROXIMATE_DATE_ARGS,
    "--print",
    RESULT_PRINT,
    "--playlist-end",
    String(SEARCH_RESULTS),
    url,
  ];
}

/** yt-dlp arguments that read the signed-in YouTube home feed (recommendations). */
export function buildFeedArgs(cookiesBrowser: string): string[] {
  return [
    "--flat-playlist",
    "--playlist-end",
    String(FEED_MAX_ITEMS),
    "--cookies-from-browser",
    cookiesBrowser,
    ...APPROXIMATE_DATE_ARGS,
    "--print",
    RESULT_PRINT,
    ":ytrec",
  ];
}

function toNumberOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
}

/** `YYYY-MM-DD` for a real calendar date, or null. */
function isoDate(year: number, month: number, day: number): string | null {
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
    return null;
  }
  return d.toISOString().slice(0, 10);
}

/**
 * Publish date as `YYYY-MM-DD`: `upload_date` (`YYYYMMDD`) when valid, else a
 * finite `timestamp` as a UTC date, else null. Never throws.
 */
function parsePublishedAt(uploadDate: unknown, timestamp: unknown): string | null {
  if (typeof uploadDate === "string") {
    const m = /^(\d{4})(\d{2})(\d{2})$/.exec(uploadDate);
    if (m !== null) {
      const fromUpload = isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
      if (fromUpload !== null) return fromUpload;
    }
  }
  const ts = toNumberOrNull(timestamp);
  if (ts !== null) {
    const d = new Date(ts * 1000);
    if (Number.isFinite(d.getTime())) {
      return d.toISOString().slice(0, 10);
    }
  }
  return null;
}

/**
 * Parse a MIYUTU_RESULT line into a SearchResult, or null when the line has no
 * prefix, the JSON is invalid, or the id or title is missing. yt-dlp prints
 * `NA` or `null` for missing fields, so non-numeric numbers become null.
 */
export function parseResultLine(line: string): SearchResult | null {
  if (!line.startsWith(RESULT_PREFIX)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line.slice(RESULT_PREFIX.length));
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object") return null;
  const o = parsed as Record<string, unknown>;
  if (typeof o.id !== "string" || o.id === "" || typeof o.title !== "string" || o.title === "") {
    return null;
  }
  return {
    videoId: o.id,
    title: o.title,
    channelId: typeof o.channel_id === "string" && o.channel_id !== "" ? o.channel_id : null,
    channelTitle: typeof o.channel === "string" ? o.channel : null,
    duration: toNumberOrNull(o.duration),
    viewCount: toNumberOrNull(o.view_count),
    url: typeof o.url === "string" ? o.url : "",
    publishedAt: parsePublishedAt(o.upload_date, o.timestamp),
  };
}

type Collected = { results: SearchResult[]; error: string | null };

/** Run one flat yt-dlp search for a topic and collect its results; never throws. */
export function searchTopic(run: RunYtDlp, query: string, mode: "relevance" | "date"): Promise<Collected> {
  return collectResults(run, buildSearchArgs(query, mode));
}

/** Read the signed-in home feed and collect its results; never throws. */
export function fetchFeed(run: RunYtDlp, cookiesBrowser: string): Promise<Collected> {
  return collectResults(run, buildFeedArgs(cookiesBrowser));
}

/**
 * Run a flat yt-dlp listing and collect its MIYUTU_RESULT lines. It never
 * throws: a non-zero exit or a rejected run is reported as a string error.
 */
async function collectResults(run: RunYtDlp, args: string[]): Promise<Collected> {
  const results: SearchResult[] = [];
  let code: number;
  let stderrTail: string[];
  try {
    const outcome = await run(args, (line) => {
      const parsed = parseResultLine(line);
      if (parsed !== null) {
        results.push(parsed);
      }
    });
    code = outcome.code;
    stderrTail = outcome.stderrTail;
  } catch (err) {
    return { results: [], error: err instanceof Error ? err.message : String(err) };
  }

  if (code !== 0) {
    const errorLine = [...stderrTail].reverse().find((l) => l.startsWith("ERROR:"));
    return { results: [], error: errorLine ?? `yt-dlp exited ${code}` };
  }

  return { results, error: null };
}
