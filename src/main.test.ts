import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// main.ts has side effects on import (it opens the database and builds the
// server), so these tests only read its source as text.
const mainSource = () => readFileSync(join(import.meta.dirname, "main.ts"), "utf8");

test("main starts the suggestion scheduler, the tag backfill and stops the scheduler on shutdown", () => {
  const src = mainSource();
  assert.match(src, /import \{ startSuggestionScheduler \} from "\.\/suggestions\/scheduler\.ts"/);
  assert.match(src, /import \{ backfillTags \} from "\.\/download\/tag-backfill\.ts"/);
  assert.match(
    src,
    /scheduler = startSuggestionScheduler\(\{\s*db,\s*run: spawnYtDlp,\s*now,\s*log,\s*cookiesBrowser: \(\) => getSettings\(db\)\.cookiesBrowser,\s*\}\)/,
  );
  assert.match(src, /suggestions: \{/);
  assert.match(src, /scheduler\?\.stop\(\)/);
});

test("the seed hook catches both a synchronous throw and a rejection", () => {
  const src = mainSource();
  const seedLine = src.split("\n").find((line) => line.includes(".seed("));
  assert.ok(seedLine !== undefined, "seed wiring line found");
  assert.match(seedLine, /\.catch\(/, "seed wiring line has .catch()");

  const seedBlock = src.match(/seed: \(id\) => \{[\s\S]*?\n    \},/);
  assert.ok(seedBlock !== null, "seed wiring block found");
  assert.match(seedBlock[0], /try \{/, "seed wiring has a try block");
  assert.match(seedBlock[0], /catch \(err: unknown\)/, "seed wiring has a catch block");
  assert.match(seedBlock[0], /seed failed/, "seed failures are logged");
});

test("the scheduler uses its default check interval", () => {
  const src = mainSource();
  assert.doesNotMatch(src, /checkEveryMs/);
  assert.doesNotMatch(src, /SCHEDULER_CHECK_MS/);
});

test("the tag backfill runs in the background, stops on shutdown and never throws", () => {
  const src = mainSource();
  assert.match(src, /backfillTags\(\{[\s\S]*?isStopped: \(\) => shuttingDown/);
  assert.match(src, /sleep/);
  assert.match(src, /cookiesBrowser: settings\.cookiesBrowser/);
  assert.match(src, /stored tags for \$\{n\} video\(s\)/);
  assert.match(src, /backfillTags\(\{[\s\S]*?\.catch\(/, "tag backfill failures are caught");
});
