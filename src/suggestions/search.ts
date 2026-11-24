import type { RunYtDlp } from "../download/ytdlp.ts";
import type { SearchResult } from "../store/suggestions.ts";

const RESULT_PREFIX = "MIYUTU_RESULT ";

/** yt-dlp arguments for a flat YouTube search that prints one MIYUTU_RESULT line per video. */
export function buildSearchArgs(query: string, mode: "relevance" | "date"): string[] {
  const source = mode === "relevance" ? `ytsearch10:${query}` : `ytsearchdate10:${query}`;
  return [
    "--flat-playlist",
    "--extractor-args",
    "youtube:lang=es",
    "--print",
    "MIYUTU_RESULT %(.{id,title,channel,channel_id,duration,view_count,url})j",
    source,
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

/**
 * Run one flat yt-dlp search and collect its results. It never throws: a
 * non-zero exit or a rejected run is reported as a string error instead.
 */
export async function searchTopic(
  run: RunYtDlp,
  query: string,
  mode: "relevance" | "date",
): Promise<{ results: SearchResult[]; error: string | null }> {
  const results: SearchResult[] = [];
  let code: number;
  let stderrTail: string[];
  try {
    const outcome = await run(buildSearchArgs(query, mode), (line) => {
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
