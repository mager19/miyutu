import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";

const MAX_LOG_BYTES = 5 * 1024 * 1024;

export type Logger = {
  /** Info line: appended to miyutu.log and mirrored to stdout. */
  log(msg: string): void;
  /** Error line: appended to miyutu.log and mirrored to stderr. */
  error(msg: string): void;
};

/**
 * File logger: appends "<ISO time> <msg>" lines to <dir>/miyutu.log and mirrors
 * each line to the terminal (stdout for log(), stderr for error()), so
 * `npm start` is not silent. Once the file reaches 5 MB it is rotated to
 * miyutu.log.1 (replacing any previous rotation).
 *
 * Under launchd, stdout/stderr go to the separate launchd.out.log /
 * launchd.err.log files, so lines are never written twice into miyutu.log.
 */
export function createLogger(dir: string): Logger {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "miyutu.log");
  const rotated = join(dir, "miyutu.log.1");

  const append = (line: string): void => {
    try {
      if (statSync(file).size >= MAX_LOG_BYTES) {
        renameSync(file, rotated);
      }
    } catch {
      // miyutu.log does not exist yet; nothing to rotate.
    }
    appendFileSync(file, line);
  };

  const write = (msg: string, stream: NodeJS.WriteStream): void => {
    const line = `${new Date().toISOString()} ${msg}\n`;
    append(line);
    stream.write(line);
  };

  return {
    log(msg: string): void {
      write(msg, process.stdout);
    },
    error(msg: string): void {
      write(msg, process.stderr);
    },
  };
}
