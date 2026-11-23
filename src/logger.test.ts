import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawn } from "node:child_process";
import net from "node:net";
import { createLogger } from "./logger.ts";
import { openDb } from "./db.ts";
import { enqueue, getJob, markDownloading } from "./store/jobs.ts";

const MAX_LOG_BYTES = 5 * 1024 * 1024;

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "miyutu-logger-"));
}

test("logger appends ISO-timestamped lines", () => {
  const dir = tempDir();
  try {
    const { log } = createLogger(dir);
    log("first message");
    log("second message");

    const content = readFileSync(join(dir, "miyutu.log"), "utf8");
    const lines = content.trimEnd().split("\n");
    assert.equal(lines.length, 2);
    for (const line of lines) {
      assert.match(line, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z /);
    }
    assert.match(lines[0]!, / first message$/);
    assert.match(lines[1]!, / second message$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("logger writes and rotates above 5 MB", () => {
  const dir = tempDir();
  try {
    const { log } = createLogger(dir);
    log("hello");

    // Each line is a 64 KiB message plus timestamp; crossing the 5 MB limit
    // rotates the current file to miyutu.log.1 and starts a fresh one.
    const chunk = "x".repeat(64 * 1024);
    for (let i = 0; i < 81; i++) {
      log(chunk);
    }

    const rotatedPath = join(dir, "miyutu.log.1");
    assert.ok(existsSync(rotatedPath), "miyutu.log.1 must exist after rotation");
    assert.ok(statSync(rotatedPath).size >= MAX_LOG_BYTES - 128 * 1024);
    assert.ok(statSync(rotatedPath).size <= MAX_LOG_BYTES + 128 * 1024);
    assert.match(readFileSync(rotatedPath, "utf8"), /hello/);

    const currentSize = statSync(join(dir, "miyutu.log")).size;
    assert.ok(currentSize < MAX_LOG_BYTES, "current log must be small after rotation");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("logger creates the directory when missing", () => {
  const dir = join(tempDir(), "nested", "logs");
  try {
    const { log } = createLogger(dir);
    log("created");
    assert.ok(existsSync(join(dir, "miyutu.log")));
    assert.match(readFileSync(join(dir, "miyutu.log"), "utf8").trimEnd(), / created$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The plist check lives in this file because `npm test` only globs src/**/*.test.ts.
test("plist template has required keys and placeholders", () => {
  const template = readFileSync(
    fileURLToPath(new URL("../scripts/com.miyutu.agent.plist.template", import.meta.url)),
    "utf8",
  );
  const required = [
    "RunAtLoad",
    "KeepAlive",
    "ProgramArguments",
    "EnvironmentVariables",
    "__NODE__",
    "__REPO__",
    "__LOGDIR__",
  ];
  for (const key of required) {
    assert.ok(template.includes(key), `plist template must contain ${key}`);
  }
});

function captureStream(stream: NodeJS.WriteStream): { captured(): string; restore(): void } {
  const original = stream.write.bind(stream);
  let captured = "";
  stream.write = ((chunk: unknown) => {
    captured += String(chunk);
    return true;
  }) as typeof stream.write;
  return {
    captured: () => captured,
    restore: () => {
      stream.write = original;
    },
  };
}

test("logger mirrors info lines to stdout", () => {
  const dir = tempDir();
  const stdout = captureStream(process.stdout);
  try {
    const { log } = createLogger(dir);
    log("stdout mirror");
    assert.match(stdout.captured(), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z stdout mirror\n$/);
  } finally {
    stdout.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("logger mirrors error lines to stderr", () => {
  const dir = tempDir();
  const stderr = captureStream(process.stderr);
  try {
    const { error } = createLogger(dir);
    error("boom");
    assert.match(stderr.captured(), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z boom\n$/);
    // The file still receives the error line exactly once.
    assert.match(readFileSync(join(dir, "miyutu.log"), "utf8").trimEnd(), / boom$/);
  } finally {
    stderr.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

// Spawned main.ts checks live in this file for the same reason as the plist test.
test("second instance on a busy port exits non-zero and leaves jobs untouched", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "miyutu-main-"));
  // Occupy a wildcard port: a 0.0.0.0 bind in the child must then fail with
  // EADDRINUSE on every platform regardless of SO_REUSEADDR semantics.
  const blocker = net.createServer();
  await new Promise<void>((resolve) => blocker.listen(0, resolve));
  const busyPort = (blocker.address() as net.AddressInfo).port;

  try {
    // Seed the database the child will open with a job currently downloading.
    const createdAt = new Date("2026-11-23T00:00:00Z");
    const db = openDb(join(dataDir, "miyutu.db"));
    const { job } = enqueue(
      db,
      { videoId: "v_busy", url: "https://www.youtube.com/watch?v=v_busy", source: "panel" },
      createdAt,
    );
    markDownloading(db, job.id, createdAt);
    db.close();

    const mainPath = fileURLToPath(new URL("./main.ts", import.meta.url));
    const child = spawn(process.execPath, [mainPath], {
      env: { ...process.env, MIYUTU_PORT: String(busyPort), MIYUTU_DATA_DIR: dataDir },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`second instance did not exit; stdout=${stdout} stderr=${stderr}`));
      }, 30_000);
      child.on("error", reject);
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });

    assert.equal(exitCode, 1);
    assert.match(stdout + stderr, /already in use/);

    // resetInterrupted must not have run: the second instance never reached the
    // point where it starts the worker.
    const after = openDb(join(dataDir, "miyutu.db"));
    assert.equal(getJob(after, job.id)?.status, "downloading");
    after.close();
  } finally {
    blocker.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("install script xml-escapes substituted values", () => {
  const scriptPath = fileURLToPath(new URL("../scripts/install-launchd.sh", import.meta.url));
  // Extract only the xml_escape function from the script and exercise it.
  const script = `eval "$(sed -n '/^xml_escape()/,/^}/p' '${scriptPath}')"\nxml_escape 'a&b<c>d'\n`;
  const out = execFileSync("/bin/bash", ["-c", script], { encoding: "utf8" });
  assert.equal(out, "a&amp;b&lt;c&gt;d");
});
