import type { RunYtDlp } from "../download/ytdlp.ts";
import type { SearchResult } from "../store/suggestions.ts";

const RESULT_PREFIX = "MIYUTU_RESULT ";
const RESULT_PRINT = "MIYUTU_RESULT %(.{id,title,channel,channel_id,duration,view_count,url})j";
const SEARCH_RESULTS = 10;
/** How many home-feed entries are read per fetch. */
export const FEED_MAX_ITEMS = 40;

/** yt-dlp arguments for a flat YouTube search that prints one MIYUTU_RESULT line per video. */
export function buildSearchArgs(query: string, mode: "relevance" | "date"): string[] {
  const base = ["--flat-playlist", "--extractor-args", "youtube:lang=es", "--print", RESULT_PRINT];
  if (mode === "relevance") {
    return [...base, `ytsearch${SEARCH_RESULTS}:${query}`];
  }
  // yt-dlp removed the ytsearchdate extractor; YouTube's results page sorted
  // by upload date (sp=CAI%3D) gives the same newest-first list.
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=CAI%3D`;
  return [...base, "--playlist-end", String(SEARCH_RESULTS), url];
}

/** yt-dlp arguments that read the signed-in YouTube home feed (recommendations). */
export function buildFeedArgs(cookiesBrowser: string): string[] {
  return [
    "--flat-playlist",
    "--playlist-end",
    String(FEED_MAX_ITEMS),
    "--cookies-from-browser",
    cookiesBrowser,
    "--extractor-args",
    "youtube:lang=es",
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
