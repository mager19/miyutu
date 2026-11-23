import assert from "node:assert/strict";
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
