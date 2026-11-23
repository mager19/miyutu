import { extname } from "node:path";

export type RangeResult =
  | { kind: "full" }
  | { kind: "partial"; start: number; end: number }
  | { kind: "unsatisfiable" };

type ParsedSingle =
  | { kind: "range"; start: number; end: number }
  | { kind: "unsatisfiable" }
  | null;

function parseSingleRange(text: string, size: number): ParsedSingle {
  text = text.trim();
  if (text === "") return null;

  const dashIndex = text.indexOf("-");
  if (dashIndex === -1) return null;

  const left = text.slice(0, dashIndex);
  const right = text.slice(dashIndex + 1);

  // Suffix range: bytes=-n
  if (left === "") {
    if (right === "") return null;
    const suffix = Number(right);
    if (!Number.isFinite(suffix) || suffix < 0 || !Number.isInteger(suffix)) return null;
    if (suffix === 0) return { kind: "unsatisfiable" };
    const start = Math.max(0, size - suffix);
    return { kind: "range", start, end: size - 1 };
  }

  const start = Number(left);
  if (!Number.isFinite(start) || start < 0 || !Number.isInteger(start)) return null;

  // Open-ended range: bytes=a-
  if (right === "") {
    if (start >= size) return { kind: "unsatisfiable" };
    return { kind: "range", start, end: size - 1 };
  }

  // Closed range: bytes=a-b
  const end = Number(right);
  if (!Number.isFinite(end) || end < 0 || !Number.isInteger(end)) return null;
  if (start > end) return null;
  if (start >= size) return { kind: "unsatisfiable" };
  return { kind: "range", start, end: Math.min(end, size - 1) };
}

/**
 * Parse an HTTP Range header for byte ranges.
 *
 * Only a single `bytes=` range is handled as a partial response. Multi-range
 * and malformed headers fall back to `full`. A syntactically valid range that
 * does not overlap the resource returns `unsatisfiable`.
 */
export function parseRange(header: string | undefined, size: number): RangeResult {
  if (!header) return { kind: "full" };
  if (size < 0) return { kind: "full" };

  const match = header.match(/^bytes=(.+)$/i);
  if (!match) return { kind: "full" };

  const parts = match[1].split(",");
  if (parts.length !== 1) return { kind: "full" };

  const parsed = parseSingleRange(parts[0], size);
  if (parsed === null) {
    // A malformed `bytes=` value is treated as if no Range header was sent.
    return { kind: "full" };
  }
  if (parsed.kind === "unsatisfiable") {
    return { kind: "unsatisfiable" };
  }

  if (parsed.start >= size || parsed.end < parsed.start) {
    return { kind: "unsatisfiable" };
  }

  return { kind: "partial", start: parsed.start, end: parsed.end };
}

/** Pick a MIME type for a media file based on its extension. */
export function contentTypeFor(path: string): string {
  switch (extname(path).toLowerCase()) {
    case ".mp4":
      return "video/mp4";
    case ".webm":
      return "video/webm";
    case ".mkv":
      return "video/x-matroska";
    default:
      return "application/octet-stream";
  }
}
