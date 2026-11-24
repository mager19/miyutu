import { spawn } from "node:child_process";
import { Readable } from "node:stream";

interface SpawnLike {
  stdout: Readable;
  stderr: Readable;
  on(event: "error", listener: (err: Error) => void): this;
  on(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  on(event: "close", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
}

export const OUTPUT_TEMPLATE =
  "%(channel)s/Season %(upload_date>%Y)s/%(channel)s - %(upload_date>%Y-%m-%d)s - %(title)s [%(id)s].%(ext)s";

export function buildYtDlpArgs(
  job: { url: string },
  s: { libraryRoot: string; maxHeight: number; cookiesBrowser: string; markWatched?: boolean },
): string[] {
  const height = s.maxHeight;
  const format = `bv*[height<=${height}][vcodec^=avc1]+ba[ext=m4a]/bv*[height<=${height}]+ba/b[height<=${height}]`;
  return [
    "--newline",
    // --print (below) implies --quiet, which hides progress unless forced.
    "--progress",
    "--no-playlist",
    // Let yt-dlp fetch its JS challenge solver (run with deno). Without it,
    // accounts in YouTube's SABR-only experiment get "Only images are available".
    "--remote-components",
    "ejs:github",
    // Watch history needs the signed-in session, so only with browser cookies.
    ...(s.markWatched === true && s.cookiesBrowser !== "none" ? ["--mark-watched"] : []),
    "--progress-template",
    "download:MIYUTU_PROGRESS %(progress._percent_str)s",
    "-f",
    format,
    "--merge-output-format",
    "mp4",
    "--write-thumbnail",
    "--convert-thumbnails",
    "jpg",
    ...(s.cookiesBrowser === "none" ? [] : ["--cookies-from-browser", s.cookiesBrowser]),
    "-P",
    s.libraryRoot,
    "-o",
    OUTPUT_TEMPLATE,
    "--print",
    "after_move:MIYUTU_TAGS %(tags)j",
    "--print",
    "after_move:MIYUTU_FILE %(filepath)s",
    job.url,
  ];
}

// yt-dlp errors that mean the browser's cookie store could not be read
// (browser not installed, no profile, macOS privacy denial, keychain refusal).
const COOKIE_ERROR_PATTERNS = [
  /could not find \S+ cookies database/i,
  /Operation not permitted: .*cookies/i,
  /failed to (?:decrypt|read|load) .*cookie/i,
  /cannot (?:extract|decrypt) .*cookies/i,
];

export function isCookieError(stderrTail: string[]): boolean {
  return stderrTail.some((line) => /^ERROR:/.test(line) && COOKIE_ERROR_PATTERNS.some((re) => re.test(line)));
}

export function parseProgressLine(line: string): number | null {
  const prefix = "MIYUTU_PROGRESS";
  if (!line.startsWith(prefix)) return null;
  const raw = line.slice(prefix.length).trim();
  const pct = Number(raw.replace("%", ""));
  return Number.isFinite(pct) ? pct : null;
}

export function parseFinalPath(line: string): string | null {
  const prefix = "MIYUTU_FILE ";
  if (!line.startsWith(prefix)) return null;
  return line.slice(prefix.length);
}

/**
 * Parse a MIYUTU_TAGS line. yt-dlp prints `NA` or `null` instead of JSON when the
 * field is missing, so anything that is not a JSON array of strings becomes [].
 */
export function parseTagsLine(line: string): string[] | null {
  const prefix = "MIYUTU_TAGS ";
  if (!line.startsWith(prefix)) return null;
  const payload = line.slice(prefix.length).trim();
  try {
    const parsed: unknown = JSON.parse(payload);
    if (Array.isArray(parsed) && parsed.every((t) => typeof t === "string")) {
      return parsed as string[];
    }
  } catch {
    // Not JSON (NA, garbage): treated as "no tags" below.
  }
  return [];
}

export type RunYtDlp = (
  args: string[],
  onLine: (line: string) => void,
) => Promise<{ code: number; stderrTail: string[] }>;

function bufferLines(stream: Readable, onLine: (line: string) => void): Promise<void> {
  return new Promise((resolve) => {
    let remainder = "";
    stream.on("data", (chunk: unknown) => {
      const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
      remainder += text;
      const parts = remainder.split(/\r?\n/);
      remainder = parts.pop() ?? "";
      for (const part of parts) {
        onLine(part);
      }
    });
    stream.on("end", () => {
      if (remainder.length > 0) {
        onLine(remainder);
        remainder = "";
      }
      resolve();
    });
    stream.on("error", () => {
      resolve();
    });
  });
}

export function createYtDlpRunner(spawnChild: (cmd: string, args: string[]) => SpawnLike): RunYtDlp {
  return async (args, onLine) => {
    const stderrTail: string[] = [];
    let exitCode = 0;
    let exitSignal: NodeJS.Signals | null = null;
    let spawnError: Error | null = null;

    const child = spawnChild("yt-dlp", args);

    const stdoutDone = bufferLines(child.stdout as Readable, (line) => {
      onLine(line);
    });
    const stderrDone = bufferLines(child.stderr as Readable, (line) => {
      stderrTail.push(line);
      if (stderrTail.length > 20) stderrTail.shift();
      onLine(line);
    });

    child.on("error", (err) => {
      spawnError = err;
    });
    child.on("exit", (code, signal) => {
      exitCode = code ?? 0;
      exitSignal = signal ?? null;
    });

    await new Promise<void>((resolve) => {
      child.on("close", () => resolve());
    });

    await stdoutDone;
    await stderrDone;

    if (spawnError && stderrTail.length === 0) {
      stderrTail.push(String(spawnError));
    }

    if (exitCode === 0 && exitSignal !== null) {
      // Process terminated by a signal after a normal-looking code path should not report 0.
      exitCode = 1;
    }

    if (exitCode === null || exitCode === undefined) {
      exitCode = 0;
    }

    if (exitSignal !== null) {
      stderrTail.push(`yt-dlp terminated by signal ${exitSignal}`);
      if (stderrTail.length > 20) stderrTail.shift();
      exitCode = exitCode || 1;
    }

    return { code: exitCode, stderrTail };
  };
}

export const spawnYtDlp: RunYtDlp = createYtDlpRunner(
  (cmd, args) => spawn(cmd, args) as unknown as SpawnLike,
);
