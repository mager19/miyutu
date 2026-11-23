import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const manifest = JSON.parse(readFileSync(new URL("./manifest.json", import.meta.url), "utf8"));
const optionsHtml = readFileSync(new URL("./options.html", import.meta.url), "utf8");
const optionsJs = readFileSync(new URL("./options.js", import.meta.url), "utf8");

test("manifest version is MAJOR.MINOR.PATCH and includes the follow-channel release", () => {
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  const [major, minor] = manifest.version.split(".").map(Number);
  assert.ok(major > 0 || minor >= 2, `expected >= 0.2.0, got ${manifest.version}`);
});

test("options page shows the installed version from the manifest", () => {
  assert.match(optionsHtml, /id="version"/);
  assert.match(optionsJs, /chrome\.runtime\.getManifest\(\)\.version/);
});
