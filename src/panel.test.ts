import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test, describe } from "node:test";
import { buildServer } from "./server.ts";
import { openDb } from "./db.ts";

const appJs = () => readFileSync(join(import.meta.dirname, "..", "public", "app.js"), "utf8");

function makePanelApp() {
  return buildServer({
    db: openDb(":memory:"),
    fetchText: async (url: string) => {
      throw new Error(`unexpected fetch: ${url}`);
    },
    poller: {
      refreshNow: async () => ({ channelsOk: 0, channelsFailed: 0, inboxQueued: 0 }),
    },
    worker: {
      status: () => ({ paused: null, current: null }),
      kick: () => {},
    },
    now: () => new Date("2026-11-23T00:00:00Z"),
    publicDir: join(import.meta.dirname, "..", "public"),
  });
}

describe("panel", () => {
  test("panel is served and references only local assets", async () => {
    const app = makePanelApp();
    const r = await app.inject({ method: "GET", url: "/" });
    assert.equal(r.statusCode, 200);
    assert.match(r.body, /<script src="\/?app\.js"/);
    assert.doesNotMatch(r.body, /https?:\/\//); // no CDN
  });

  test("app.js and styles.css are served as local assets", async () => {
    const app = makePanelApp();
    const js = await app.inject({ method: "GET", url: "/app.js" });
    const css = await app.inject({ method: "GET", url: "/styles.css" });
    assert.equal(js.statusCode, 200);
    assert.equal(css.statusCode, 200);
    assert.match(js.body, /\/api\/videos/);
    assert.match(css.body, /video-card/);
  });

  test("app.js never assigns a raw API URL to href/src", () => {
    const js = appJs();
    // Channel links are rebuilt from the channel id; the stored url (unchecked
    // Takeout CSV import) is never used as a link target.
    assert.doesNotMatch(js, /\.href\s*=\s*channel\.url\b/);
    for (const match of js.matchAll(/\.href\s*=\s*([^;\n]+);/g)) {
      assert.match(match[1], /^(ytWatchUrl\(|ytChannelUrl\()/);
    }
    // Thumbnails are only used after an https:// guard; the raw field never
    // reaches an src assignment directly.
    assert.doesNotMatch(js, /\.src\s*=\s*[^\n]*thumbnailUrl/);
    assert.match(js, /startsWith\("https:\/\/"\)/);
  });

  test("All channels option has an empty value", () => {
    const js = appJs();
    const rebuild = js.match(/function loadChannelsSelect[\s\S]*?\n}/);
    assert.ok(rebuild, "loadChannelsSelect found");
    assert.match(rebuild[0], /option\.value = ""/);
    // An empty channel selection must omit channelId from the videos query.
    assert.match(js, /if \(filterChannel\.value\) params\.set\("channelId"/);
  });

  test("period and sort chips keep the API values and defaults", async () => {
    const app = makePanelApp();
    const r = await app.inject({ method: "GET", url: "/" });
    for (const days of ["1", "7", "30", "90"]) {
      assert.match(r.body, new RegExp(`name="filter-days" value="${days}"`));
    }
    assert.match(r.body, /name="filter-days" value="7" checked/);
    assert.match(r.body, /name="filter-sort" value="newest" checked/);
    assert.match(r.body, /name="filter-sort" value="ratio"/);
    for (const id of ["filter-channel", "filter-featured", "filter-hide-downloaded", "filter-shorts", "add-video-url", "refresh-btn"]) {
      assert.match(r.body, new RegExp(`id="${id}"`));
    }
  });

  test("download button keeps its status labels (in Spanish)", () => {
    const js = appJs();
    for (const label of ['"Descargar"', '"En cola"', "`Descargando ${Math.round(job.progress)} %`", '"Descargado"', '"Falló – reintentar"']) {
      assert.ok(js.includes(label), `label ${label} present`);
    }
  });

  test("panel is in Spanish", async () => {
    const app = makePanelApp();
    const r = await app.inject({ method: "GET", url: "/" });
    assert.match(r.body, /<html lang="es">/);
    for (const text of ["Videos", "Cola", "Canales", "Ajustes", "Todos los canales", "7 días", "Solo destacados",
      "Ocultar descargados", "Mostrar Shorts", "Más recientes", "Más destacados", "Destacados", "Recientes",
      "Descargando ahora", "Ver todo", "Videos por canal"]) {
      assert.ok(r.body.includes(`>${text}<`), `visible text "${text}" present`);
    }
    for (const english of [">Queue<", ">Channels<", ">Settings<", ">All channels<", ">Featured only<", ">Save<", ">Add<"]) {
      assert.ok(!r.body.includes(english), `no English label ${english}`);
    }
    const js = appJs();
    assert.match(js, /`Descargas en pausa: \$\{translateError\(status\.downloadsPaused\)\}`/);
  });

  test("known server errors are shown in Spanish, unknown ones as-is", () => {
    const js = appJs();
    const table = js.match(/const SERVER_MESSAGES = \[[\s\S]*?\n\];/);
    const fn = js.match(/function translateError[\s\S]*?\n}/);
    assert.ok(table && fn, "translateError found");
    const translateError = new Function(`${table[0]}\n${fn[0]}\nreturn translateError;`)() as (m: string) => string;
    assert.equal(translateError("Settings can only be changed from this Mac"), "La configuración solo se puede cambiar desde este Mac");
    assert.equal(translateError("Not a YouTube video URL"), "No es una URL de video de YouTube");
    assert.equal(translateError("Not a YouTube channel URL"), "No es una URL de canal de YouTube");
    assert.equal(translateError("library root not set"), "no hay carpeta de biblioteca configurada");
    assert.equal(translateError("library root not available"), "la carpeta de la biblioteca no está disponible");
    assert.equal(translateError("something else broke"), "something else broke");
    // Server errors flow through api(), so every view shows the translation.
    assert.match(js, /new Error\(translateError\(message\)\)/);
  });

  test("panel images are requested without a Referer", () => {
    const js = appJs();
    const thumb = js.match(/function thumbNode[\s\S]*?\n}/);
    assert.ok(thumb, "thumbNode found");
    assert.match(thumb[0], /referrerPolicy = "no-referrer"/);
    // thumbNode is the only place that creates <img> elements.
    assert.equal(js.match(/createElement\("img"\)/g)?.length, 1);
  });

  test("channels view offers 3 / 6 / 9 videos per channel, remembered safely", async () => {
    const app = makePanelApp();
    const r = await app.inject({ method: "GET", url: "/" });
    for (const n of ["3", "6", "9"]) {
      assert.match(r.body, new RegExp(`name="videos-per-channel" value="${n}"`));
    }
    assert.match(r.body, /name="videos-per-channel" value="3" checked/);
    const js = appJs();
    const read = js.match(/function readPerChannel[\s\S]*?\n}/);
    const write = js.match(/function writePerChannel[\s\S]*?\n}/);
    assert.ok(read && write, "storage helpers found");
    assert.match(read[0], /try \{[\s\S]*localStorage\.getItem[\s\S]*\} catch/);
    assert.match(write[0], /try \{[\s\S]*localStorage\.setItem[\s\S]*\} catch/);
    // Videos come from the existing endpoint, one call for all channels.
    assert.match(js, /api\("\/api\/videos\?days=90&sort=newest"\)/);
  });

  test("queue retry reloads the queue and polling stops on leave", () => {
    const js = appJs();
    const jobRow = js.match(/function jobRow[\s\S]*?\n}/);
    assert.ok(jobRow, "jobRow found");
    assert.match(jobRow[0], /loadQueue\(\)/);
    assert.match(js, /clearInterval\(/);
  });
});
