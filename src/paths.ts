import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const DEFAULT_PORT = 8765;

/** Data dir: $MIYUTU_DATA_DIR or ~/Library/Application Support/miYutu/. */
export function dataDir(): string {
  const dir = process.env.MIYUTU_DATA_DIR ?? join(homedir(), "Library", "Application Support", "miYutu");
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Path of the SQLite database inside the data dir. */
export function dbPath(): string {
  return join(dataDir(), "miyutu.db");
}

/** Log directory inside the data dir. */
export function logDir(): string {
  const dir = join(dataDir(), "logs");
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Server port: $MIYUTU_PORT or 8765. */
export function serverPort(): number {
  const raw = process.env.MIYUTU_PORT;
  if (raw !== undefined) {
    const port = Number.parseInt(raw, 10);
    if (Number.isInteger(port) && port > 0 && port <= 65535) return port;
  }
  return DEFAULT_PORT;
}
