import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openDb, openDbSchema } from "./db.ts";

test("openDb creates all tables idempotently", () => {
  const db = openDb(":memory:");
  openDbSchema(db); // calling schema creation twice must not throw
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[];
  const names = rows.map((r) => r.name);
  for (const t of ["channels", "videos", "snapshots", "jobs", "settings"]) {
    assert.ok(names.includes(t), `missing table ${t}`);
  }
});

test("jobs.video_id is unique", () => {
  const db = openDb(":memory:");
  const ins = db.prepare("INSERT INTO jobs(video_id,url,source,created_at,updated_at) VALUES (?,?,?,?,?)");
  ins.run("abc", "u", "panel", "t", "t");
  assert.throws(() => ins.run("abc", "u", "panel", "t", "t"));
});

const OLD_SUGGESTIONS_DDL = `
  CREATE TABLE suggestions (
    video_id TEXT PRIMARY KEY,
    topic_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    channel_id TEXT,
    channel_title TEXT,
    duration REAL,
    view_count INTEGER,
    rank INTEGER NOT NULL,
    found_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'new'
  );
`;

function columnNames(db: DatabaseSync): string[] {
  return (db.prepare("PRAGMA table_info(suggestions)").all() as { name: string }[]).map((c) => c.name);
}

test("a fresh database has suggestions.published_at", () => {
  const db = openDb(":memory:");
  assert.ok(columnNames(db).includes("published_at"));
});

test("openDb migrates an old suggestions table in place, keeps rows and is idempotent", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "miyutu-db-"));
  try {
    const file = path.join(dir, "old.db");
    const old = new DatabaseSync(file);
    old.exec(OLD_SUGGESTIONS_DDL);
    old.prepare(
      "INSERT INTO suggestions(video_id, topic_id, title, channel_id, channel_title, duration, view_count, rank, found_at, status) VALUES (?,?,?,?,?,?,?,?,?,?)",
    ).run("v1", 7, "Old row", "UC1", "Chan", 120, 55, 3, "2026-11-01T00:00:00.000Z", "new");
    assert.ok(!columnNames(old).includes("published_at"));
    old.close();

    const migrated = openDb(file);
    assert.ok(columnNames(migrated).includes("published_at"));
    const row = migrated.prepare("SELECT * FROM suggestions WHERE video_id = 'v1'").get() as Record<string, unknown>;
    assert.equal(row.title, "Old row");
    assert.equal(row.topic_id, 7);
    assert.equal(row.channel_id, "UC1");
    assert.equal(row.duration, 120);
    assert.equal(row.view_count, 55);
    assert.equal(row.rank, 3);
    assert.equal(row.found_at, "2026-11-01T00:00:00.000Z");
    assert.equal(row.status, "new");
    assert.equal(row.published_at, null);
    migrated.close();

    const again = openDb(file);
    assert.equal(columnNames(again).filter((n) => n === "published_at").length, 1);
    assert.equal((again.prepare("SELECT COUNT(*) AS n FROM suggestions").get() as { n: number }).n, 1);
    again.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
