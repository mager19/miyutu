import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test, describe } from "node:test";
import { createContext, runInContext, runInNewContext } from "node:vm";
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
    for (const label of ['"Descargar"', '"En cola"', "`Descargando ${Math.round(job.progress)} %`", '"Descargado"', '"Reintentar descarga"']) {
      assert.ok(js.includes(label), `label ${label} present`);
    }
  });

  test("panel is in Spanish", async () => {
    const app = makePanelApp();
    const r = await app.inject({ method: "GET", url: "/" });
    assert.match(r.body, /<html lang="es">/);
    for (const text of ["Videos", "Sugeridos", "Descargas", "Cola", "Canales", "Ajustes", "Todos los canales", "7 días", "Solo destacados",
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

  test("settings options keep their values with readable labels", async () => {
    const app = makePanelApp();
    const r = await app.inject({ method: "GET", url: "/" });
    for (const [value, label] of [["chrome", "Chrome"], ["safari", "Safari"], ["firefox", "Firefox"], ["brave", "Brave"],
      ["edge", "Edge"], ["chromium", "Chromium"], ["none", "Ninguno (solo videos públicos)"], ["480", "480p"], ["1080", "1080p"], ["2160", "2160p"]]) {
      assert.ok(r.body.includes(`<option value="${value}">${label}</option>`), `option ${value} -> ${label}`);
    }
  });

  test("errors use the error style and role=alert; info stays a status", () => {
    const js = appJs();
    const fn = js.match(/function showMessage[\s\S]*?\n}/);
    assert.ok(fn, "showMessage found");
    const showMessage = new Function(`${fn[0]}\nreturn showMessage;`)() as (n: unknown, t: string, k?: string) => void;
    const fakeNode = () => {
      const attrs: Record<string, string> = {};
      const classes = new Set<string>();
      return {
        attrs, classes, textContent: "", hidden: true,
        setAttribute: (k: string, v: string) => { attrs[k] = v; },
        classList: { toggle: (c: string, on: boolean) => { if (on) classes.add(c); else classes.delete(c); } },
      };
    };
    const err = fakeNode();
    showMessage(err, "boom", "error");
    assert.equal(err.attrs.role, "alert");
    assert.ok(err.classes.has("is-error"));
    assert.equal(err.textContent, "boom");
    assert.equal(err.hidden, false);
    const info = fakeNode();
    showMessage(info, "ok");
    assert.equal(info.attrs.role, "status");
    assert.ok(!info.classes.has("is-error"));
    // Every caught API error is shown as an error.
    assert.doesNotMatch(js, /showMessage\([^)]*err\.message\)/);
    const css = readFileSync(join(import.meta.dirname, "..", "public", "styles.css"), "utf8");
    assert.match(css, /\.message\.is-error\s*\{/);
  });

  test("in-progress download buttons use aria-disabled and ignore clicks", () => {
    const js = appJs();
    const fn = js.match(/function downloadButton[\s\S]*?\n}/);
    assert.ok(fn, "downloadButton found");
    const body = fn[0];
    assert.doesNotMatch(body, /\.disabled\s*=/);
    for (const state of ['"pending"', '"downloading"', '"done"']) {
      const branch = body.split(`case ${state}:`)[1].split("break;")[0];
      assert.match(branch, /setInert\(button, true\)/, `${state} is aria-disabled`);
    }
    assert.match(body, /if \(isInert\(button\)\) return;/);
    assert.match(body, /setAttribute\("aria-label", `\$\{text\}: \$\{video\.title\}`\)/);
    assert.match(js, /const isInert = \(button\) => button\.getAttribute\("aria-disabled"\) === "true"/);
  });

  test("refresh and the topbar add form act on the active view", () => {
    const js = appJs();
    const refresh = js.match(/getElementById\("refresh-btn"\)\.addEventListener[\s\S]*?\n}\);/);
    assert.ok(refresh, "refresh handler found");
    assert.match(refresh[0], /reloadActiveView\(\)/);
    assert.match(refresh[0], /activeMessageNode\(\)/);
    assert.doesNotMatch(refresh[0], /loadVideos|videosMessage/);
    const add = js.match(/getElementById\("add-video-form"\)\.addEventListener[\s\S]*?\n}\);/);
    assert.ok(add, "add handler found");
    assert.match(add[0], /reloadActiveView\(\)/);
    assert.doesNotMatch(add[0], /loadVideos|videosMessage/);
  });

  test("job progress polls only while jobs are active and stops on view change", () => {
    const js = appJs();
    const has = js.match(/function hasActiveJobs[\s\S]*?\n}/);
    assert.ok(has, "hasActiveJobs found");
    const hasActiveJobs = new Function(`${has[0]}\nreturn hasActiveJobs;`)() as (jobs: { status: string }[]) => boolean;
    assert.equal(hasActiveJobs([{ status: "done" }, { status: "failed" }]), false);
    assert.equal(hasActiveJobs([{ status: "done" }, { status: "pending" }]), true);
    assert.equal(hasActiveJobs([{ status: "downloading" }]), true);
    assert.equal(hasActiveJobs([]), false);
    const sync = js.match(/function syncJobsPoll[\s\S]*?\n}/);
    assert.ok(sync, "syncJobsPoll found");
    assert.match(sync[0], /hasActiveJobs\(jobs\)/);
    assert.match(sync[0], /stopJobsPoll\(\)/);
    assert.match(js, /clearInterval\(jobsPollTimer\)/);
    const showView = js.match(/function showView[\s\S]*?\n}/);
    assert.ok(showView && /stopJobsPoll\(\)/.test(showView[0]), "view change stops the poll");
  });

  test("removing a channel asks inline, not with confirm()", () => {
    const js = appJs();
    assert.doesNotMatch(js, /\bconfirm\(/);
    assert.match(js, /setTimeout\(disarm, 4000\)/);
  });

  test("queue retry reloads the queue and polling stops on leave", () => {
    const js = appJs();
    const jobRow = js.match(/function jobRow[\s\S]*?\n}/);
    assert.ok(jobRow, "jobRow found");
    assert.match(jobRow[0], /loadQueue\(\)/);
    assert.match(js, /clearInterval\(/);
  });

  test("nav links to #saved between Descargas and Canales, with a saved section", async () => {
    const app = makePanelApp();
    const r = await app.inject({ method: "GET", url: "/" });
    const html = r.body;
    assert.match(html, /<a href="#saved" data-view="saved">Guardados<\/a>/);
    assert.match(html, /<section id="view-saved" class="view" hidden>/);
    const nav = html.match(/<nav class="tabs"[\s\S]*?<\/nav>/);
    assert.ok(nav, "tabs nav found");
    assert.ok(nav[0].indexOf('href="#queue"') < nav[0].indexOf('href="#saved"'), "Guardados after Descargas");
    assert.ok(nav[0].indexOf('href="#saved"') < nav[0].indexOf('href="#channels"'), "Guardados before Canales");
  });

  test("saved view has tag filter, search, grid, empty state and the shared Guardar form", async () => {
    const app = makePanelApp();
    const r = await app.inject({ method: "GET", url: "/" });
    const html = r.body;
    for (const id of ["saved-tag-filter", "saved-search", "saved-grid", "saved-empty", "saved-message",
      "saved-form-panel", "saved-form", "saved-form-title", "saved-form-video", "saved-form-message",
      "saved-tags", "saved-comment", "saved-tag-options", "saved-cancel", "queue-form-slot", "saved-form-slot"]) {
      assert.match(html, new RegExp(`id="${id}"`), `#${id} present`);
    }
    assert.match(html, /<option value="">Todas las etiquetas<\/option>/);
    assert.match(html, /placeholder="Buscar en título y comentario"/);
    assert.match(html, /Aún no hay videos guardados\./);
    assert.match(html, /<textarea[^>]*id="saved-comment"/);
    assert.match(html, /<input[^>]*id="saved-tags"[^>]*list="saved-tag-options"|<input[^>]*list="saved-tag-options"[^>]*id="saved-tags"/);
    // Guardar (primary) and Cancelar actions live in the shared form.
    const form = html.match(/<form id="saved-form"[\s\S]*?<\/form>/);
    assert.ok(form, "saved form found");
    assert.match(form[0], /type="submit"[^>]*>Guardar<\/button>/);
    assert.match(form[0], /id="saved-cancel"[^>]*>Cancelar<\/button>/);
    // The form starts inside Descargas, next to the job list it saves from.
    const queue = html.match(/<section id="view-queue"[\s\S]*?<\/section>/);
    assert.ok(queue, "queue section found");
    assert.match(queue[0], /id="saved-form-panel"/);
  });

  test("app.js registers the saved view, its loader and its message line", () => {
    const js = appJs();
    assert.match(js, /const VIEWS = \["videos", "suggestions", "queue", "saved", "channels", "settings"\];/);
    assert.match(js, /if \(name === "saved"\) loadSaved\(\)/);
    assert.match(js, /saved: \(\) => loadSaved\(\)/);
  });

  test("translateError maps the saved-route errors to Spanish", () => {
    const js = appJs();
    const table = js.match(/const SERVER_MESSAGES = \[[\s\S]*?\n\];/);
    const fn = js.match(/function translateError[\s\S]*?\n}/);
    assert.ok(table && fn, "translateError found");
    const translateError = new Function(`${table[0]}\n${fn[0]}\nreturn translateError;`)() as (m: string) => string;
    assert.equal(translateError("file not found"), "El archivo ya no existe");
    assert.equal(translateError("already saved"), "Este video ya está guardado");
    assert.equal(translateError("target exists"), "Ya existe un archivo con ese nombre en Guardados");
    assert.equal(translateError("original path occupied"), "Ya existe un archivo en la carpeta original");
  });

  test("done jobs show Guardar or a Guardado badge in Descargas", () => {
    const js = appJs();
    const row = js.match(/function jobRow[\s\S]*?\n}/);
    assert.ok(row, "jobRow found");
    assert.match(row[0], /job\.status === "done"/);
    assert.match(row[0], /job\.savedId/);
    assert.match(row[0], /"Guardar"/);
    assert.match(row[0], /"Guardado"/);
    assert.match(row[0], /setAttribute\("href", "#saved"\)/);
  });

  test("saved cards edit and unsave inline, like channels", () => {
    const js = appJs();
    const card = js.match(/function savedCard[\s\S]*?\n}/);
    assert.ok(card, "savedCard found");
    assert.match(card[0], /"Editar"/);
    assert.match(card[0], /"Quitar de guardados"/);
    assert.match(card[0], /setTimeout\(disarm, 4000\)/);
    assert.match(card[0], /timeAgo\(item\.savedAt\)/);
    // Thumbnails go through thumbNode; the raw video id never becomes an img.
    assert.match(card[0], /thumbNode\(ytThumbUrl\(item\.videoId\)\)/);
    // Missing files are reported on the card and via the error table.
    assert.match(js, /"El archivo ya no existe"/);
    assert.doesNotMatch(js, /\bconfirm\(/);
  });

  test("the Guardar form saves with POST, edits with PATCH and unsaves with DELETE", () => {
    const js = appJs();
    assert.match(js, /postJson\("\/api\/saved", \{ jobId:/);
    assert.match(js, /`\/api\/saved\/\$\{[^}]+\}`/);
    assert.match(js, /method: "PATCH"/);
    assert.match(js, /method: "DELETE"/);
    // Tag suggestions and the tag filter both come from /api/tags.
    assert.match(js, /api\("\/api\/tags"\)/);
    // Both list filters flow into the /api/saved query.
    assert.match(js, /params\.set\("tag"/);
    assert.match(js, /params\.set\("q"/);
  });

  test("watch view has a hidden section with a video player, Volver and saved meta slots", async () => {
    const app = makePanelApp();
    const r = await app.inject({ method: "GET", url: "/" });
    const html = r.body;
    assert.match(html, /<section id="view-watch" class="view" hidden>/);
    assert.match(html, /<video id="watch-video" controls preload="metadata"><\/video>/);
    assert.match(html, /id="watch-back"[^>]*>Volver<\/button>/);
    for (const id of ["watch-message", "watch-title", "watch-channel", "watch-tags", "watch-comment"]) {
      assert.match(html, new RegExp(`id="${id}"`), `#${id} present`);
    }
    // The watch view has no nav tab of its own.
    const nav = html.match(/<nav class="tabs"[\s\S]*?<\/nav>/);
    assert.ok(nav && !nav[0].includes("watch"), "no watch tab in the nav");
  });

  test("watch route: app.js opens #watch/<id>, streams /media and saves /playback", () => {
    const js = appJs();
    for (const text of ["#watch/", "/api/jobs/", "/media", "/playback", "keepalive", "Continuar viendo", "Visto", "Volver"]) {
      assert.ok(js.includes(text), `app.js contains ${text}`);
    }
  });

  test("currentHashView and showView handle the parameterized watch hash", () => {
    const js = appJs();
    const hash = js.match(/function currentHashView[\s\S]*?\n}/);
    assert.ok(hash, "currentHashView found");
    assert.match(hash[0], /watch\\\/\\d\+/);
    const show = js.match(/function showView[\s\S]*?\n}/);
    assert.ok(show, "showView found");
    assert.match(show[0], /watch\\\/\(\\d\+\)\$/);
    assert.match(show[0], /openWatch\(/);
    assert.match(show[0], /closeWatch\(\)/);
    assert.match(show[0], /document\.getElementById\("view-watch"\)/);
  });

  test("watch view saves progress: interval, pause, ended, pagehide keepalive, resume seek", () => {
    const js = appJs();
    assert.match(js, /const SAVE_INTERVAL_MS = 5000;/);
    assert.match(js, /watchVideo\.addEventListener\("play", startWatchSaveTimer\)/);
    assert.match(js, /watchVideo\.addEventListener\("pause"/);
    assert.match(js, /watchVideo\.addEventListener\("ended"/);
    assert.match(js, /if \(ended\) payload\.ended = true;/);
    assert.match(js, /window\.addEventListener\("pagehide"/);
    assert.match(js, /clearInterval\(watchSaveTimer\)/);
    assert.match(js, /keepalive: true/);
    assert.match(js, /watchVideo\.addEventListener\("loadedmetadata"/);
    assert.match(js, /watchResumeAt = job\.resumeAt;/);
    assert.match(js, /if \(watchResumeAt > 0\) watchVideo\.currentTime = watchResumeAt;/);
    // Media errors surface through the <video> error event.
    assert.match(js, /watchVideo\.addEventListener\("error"/);
  });

  test("Volver returns to the last in-app view instead of browser history", () => {
    const js = appJs();
    assert.doesNotMatch(js, /history\.back\(\)/);
    assert.match(js, /if \(previous && !previous\.startsWith\("#watch\/"\)\) lastAppHash = previous;/);
    assert.match(js, /location\.hash = lastAppHash;/);
  });

  test("served HTML loads watch-text.js before app.js, and watch-text.js is served", async () => {
    const app = makePanelApp();
    const r = await app.inject({ method: "GET", url: "/" });
    assert.match(r.body, /<script src="watch-text\.js" defer><\/script>/);
    const watchText = r.body.indexOf("watch-text.js");
    const appJsIndex = r.body.indexOf("app.js");
    assert.ok(watchText >= 0 && appJsIndex >= 0 && watchText < appJsIndex, "watch-text.js loads before app.js");
    const w = await app.inject({ method: "GET", url: "/watch-text.js" });
    assert.equal(w.statusCode, 200);
    assert.match(w.body, /WatchText/);
  });

  test("watch view holds chapters and description sections", async () => {
    const app = makePanelApp();
    const r = await app.inject({ method: "GET", url: "/" });
    assert.match(r.body, /<section id="watch-chapters" hidden>/);
    assert.match(r.body, /<section id="watch-description" hidden>/);
    assert.match(r.body, />Capítulos<\/h3>/);
    assert.match(r.body, />Descripción<\/h3>/);
    assert.match(r.body, /id="watch-description-toggle"/);
  });

  test("app.js renders the watch details without innerHTML", () => {
    const js = appJs();
    const watch = js.slice(js.indexOf("const watchBack"), js.indexOf("const channelList"));
    assert.ok(watch.length > 0, "watch section found");
    assert.doesNotMatch(watch, /\.innerHTML|insertAdjacentHTML|outerHTML/);
    assert.match(watch, /WatchText\.splitDescription/);
    assert.match(watch, /WatchText\.currentChapterIndex/);
    assert.match(watch, /renderWatchChapters\(/);
    assert.match(watch, /renderWatchDescription\(/);
    assert.match(watch, /noopener noreferrer/);
    assert.match(watch, /DESCRIPTION_COLLAPSED_LINES = 6/);
  });

  test("a failing continue-watching request does not break the Videos view", () => {
    assert.match(appJs(), /api\("\/api\/continue-watching"\)\.catch\(\(\) => \(\{ items: \[\] \}\)\)/);
  });

  test("Ver buttons open the watch view from Descargas, Guardados and Videos", () => {
    const js = appJs();
    const link = js.match(/function watchLink[\s\S]*?\n}/);
    assert.ok(link, "watchLink found");
    assert.match(link[0], /setAttribute\("href", `#watch\/\$\{jobId\}`\)/);
    const row = js.match(/function jobRow[\s\S]*?\n}/);
    assert.ok(row, "jobRow found");
    assert.match(row[0], /watchLink\(job\.id/);
    const card = js.match(/function savedCard[\s\S]*?\n}/);
    assert.ok(card, "savedCard found");
    assert.match(card[0], /watchLink\(item\.jobId/);
    for (const name of ["videoCard", "featuredCard"]) {
      const fn = js.match(new RegExp(`function ${name}[\\s\\S]*?\\n}`));
      assert.ok(fn, `${name} found`);
      assert.match(fn[0], /job\.status === "done"/);
      assert.match(fn[0], /watchLink\(job\.id/);
    }
  });

  test("cards with playback data show a progress bar or a Visto badge", () => {
    const js = appJs();
    const fn = js.match(/function playbackIndicator[\s\S]*?\n}/);
    assert.ok(fn, "playbackIndicator found");
    assert.match(fn[0], /"Visto"/);
    assert.match(fn[0], /formatTime\(playback\.position\)/);
    assert.match(fn[0], /formatTime\(playback\.duration\)/);
    // Job, video and saved cards render it whenever the API has playback data.
    assert.match(js, /playbackIndicator\(job\.playback\)/);
    assert.match(js, /playbackIndicator\(job\?\.playback\)/);
    assert.match(js, /playbackIndicator\(playback\)/);
  });

  test("Continuar viendo sits above Destacados and is driven by /api/continue-watching", async () => {
    const app = makePanelApp();
    const r = await app.inject({ method: "GET", url: "/" });
    const html = r.body;
    assert.ok(html.indexOf('id="view-videos"') < html.indexOf('id="continue-block"'), "row inside Videos");
    assert.ok(html.indexOf('id="continue-block"') < html.indexOf('id="featured-block"'), "row before Destacados");
    assert.match(html, />Continuar viendo<\/h2>/);
    assert.match(html, /id="continue-list"/);
    const js = appJs();
    assert.match(js, /api\("\/api\/continue-watching"\)/);
    assert.match(js, /continueBlock\.hidden = /);
    const card = js.match(/function continueCard[\s\S]*?\n}/);
    assert.ok(card, "continueCard found");
    assert.match(card[0], /thumbNode\(ytThumbUrl\(item\.videoId\)\)/);
    assert.match(card[0], /item\.channelTitle/);
    assert.match(card[0], /playbackIndicator\(/);
  });

  test("nav links to #suggestions between Videos and Descargas, with its own section", async () => {
    const app = makePanelApp();
    const r = await app.inject({ method: "GET", url: "/" });
    const html = r.body;
    assert.match(html, /<a href="#suggestions" data-view="suggestions">Sugeridos<\/a>/);
    assert.match(html, /<section id="view-suggestions" class="view" hidden>/);
    const nav = html.match(/<nav class="tabs"[\s\S]*?<\/nav>/);
    assert.ok(nav, "tabs nav found");
    assert.ok(nav[0].indexOf('href="#videos"') < nav[0].indexOf('href="#suggestions"'), "Sugeridos after Videos");
    assert.ok(nav[0].indexOf('href="#suggestions"') < nav[0].indexOf('href="#queue"'), "Sugeridos before Descargas");
    // Slice by index: the section contains nested <section> topic groups.
    const start = html.indexOf('<section id="view-suggestions"');
    const end = html.indexOf('<section id="view-queue"');
    assert.ok(start >= 0 && end > start, "suggestions section found, before Descargas");
    const section = html.slice(start, end);
    for (const id of ["add-topic-form", "add-topic-query", "proposed-topics",
      "active-topics", "suggestions-message", "suggestions-empty", "suggestion-groups"]) {
      assert.match(section, new RegExp(`id="${id}"`), `#${id} present`);
    }
    assert.match(section, /placeholder="Escribe un tema"/);
  });

  test("app.js wires the Sugeridos tab to the topics and suggestions routes", () => {
    const js = appJs();
    for (const text of ["/api/topics", "/api/suggestions", "/dismiss", '"suggestion"', "Temas propuestos", "Temas activos",
      "Agregar tema", "Activar", "Descartar", "Editar", "Apagar", "Seguir canal", "Ese tema ya existe",
      "Escribe un tema válido", "Aún no tienes temas activos", "Buscando videos para este tema…"]) {
      assert.ok(js.includes(text), `app.js contains ${text}`);
    }
    assert.match(js, /const VIEWS = \["videos", "suggestions", "queue", "saved", "channels", "settings"\];/);
    assert.match(js, /if \(name === "suggestions"\) loadSuggestions\(\)/);
    assert.match(js, /suggestions: \(\) => loadSuggestions\(\)/);
    assert.match(js, /postJson\("\/api\/topics", \{ query:/);
    assert.match(js, /source: "suggestion"/);
    assert.match(js, /postJson\(`\/api\/suggestions\/\$\{[^}]+\}\/dismiss`/);
    assert.match(js, /postJson\("\/api\/channels", \{ url: ytChannelUrl\(item\.channelId\) \}\)/);
    assert.match(js, /method: "PATCH"/);
  });

  test("suggestion cards show thumbnail, title, channel, duration and views", () => {
    const js = appJs();
    const card = js.match(/function suggestionCard[\s\S]*?\n}/);
    assert.ok(card, "suggestionCard found");
    assert.match(card[0], /thumbNode\(ytThumbUrl\(item\.videoId\)\)/);
    assert.match(card[0], /item\.title/);
    assert.match(card[0], /item\.channelTitle/);
    assert.match(card[0], /formatTime\(item\.duration\)/);
    assert.match(card[0], /formatViews\(item\.viewCount\)/);
    // The card thumbnail goes through thumbNode; no other <img> factory exists.
    assert.equal(js.match(/createElement\("img"\)/g)?.length, 1);
  });

  test("topic chips mutate through PATCH and warn on lastError", () => {
    const js = appJs();
    const proposed = js.match(/function proposedChip[\s\S]*?\n}/);
    assert.ok(proposed, "proposedChip found");
    assert.match(proposed[0], /"Activar"/);
    assert.match(proposed[0], /"Descartar"/);
    assert.match(proposed[0], /status: "active"/);
    assert.match(proposed[0], /status: "dismissed"/);
    const active = js.match(/function activeChip[\s\S]*?\n}/);
    assert.ok(active, "activeChip found");
    assert.match(active[0], /"Editar"/);
    assert.match(active[0], /"Apagar"/);
    assert.match(active[0], /status: "proposed"/);
    assert.match(active[0], /query: value/);
    assert.match(active[0], /setAttribute\("title", topic\.lastError\)/);
  });

  test("translateError maps the topic-route errors to Spanish", () => {
    const js = appJs();
    const table = js.match(/const SERVER_MESSAGES = \[[\s\S]*?\n\];/);
    const fn = js.match(/function translateError[\s\S]*?\n}/);
    assert.ok(table && fn, "translateError found");
    const translateError = new Function(`${table[0]}\n${fn[0]}\nreturn translateError;`)() as (m: string) => string;
    assert.equal(translateError("topic exists"), "Ese tema ya existe");
    assert.equal(translateError("invalid query"), "Escribe un tema válido");
  });

  test("the Sugeridos empty states live in the view and the loader", () => {
    const js = appJs();
    assert.match(js, /suggestionsEmpty\.hidden = active\.length > 0/);
    assert.match(js, /"Buscando videos para este tema…"/);
  });

  test("removing a topic's last suggestion card leaves an empty state", () => {
    const js = appJs();
    assert.match(js, /function removeSuggestionCard\(card\)/);
    assert.match(js, /"No hay más sugerencias por ahora\."/);
    assert.equal(js.match(/removeSuggestionCard\(card\);/g)?.length, 2, "Descargar and Descartar both use it");
  });

  test("the suggestion groups gap targets the container id", () => {
    const css = readFileSync(join(import.meta.dirname, "..", "public", "styles.css"), "utf8");
    assert.match(css, /#suggestion-groups \{/);
  });
});

test("settings form has the 'mark as watched on YouTube' switch wired to markWatched", () => {
  const html = readFileSync(join(import.meta.dirname, "..", "public", "index.html"), "utf8");
  assert.match(html, /<input[^>]*type="checkbox"[^>]*id="set-mark-watched"|<input[^>]*id="set-mark-watched"[^>]*type="checkbox"/);
  assert.match(html, /Marcar como visto en YouTube/);
  const js = appJs();
  assert.match(js, /getElementById\("set-mark-watched"\)\.checked = .*markWatched/);
  assert.match(js, /markWatched: document\.getElementById\("set-mark-watched"\)\.checked/);
});

test("Descargas cards offer a two-step Eliminar that deletes the file, except for saved videos", () => {
  const js = appJs();
  assert.match(js, /actions\.append\(\.\.\.deleteFileControls\(job\)\);/);
  assert.match(js, /api\(`\/api\/jobs\/\$\{job\.id\}\/file`, \{ method: "DELETE" \}\)/);
  assert.match(js, /hint\.textContent = "Se borra del disco para siempre";/);
  const saveBranch = js.match(/if \(job\.savedId\) \{[\s\S]*?\} else \{[\s\S]*?\n    \}/);
  assert.ok(saveBranch, "done job actions branch on savedId");
  assert.doesNotMatch(saveBranch[0].split("} else {")[0], /deleteFileControls/);
});

test("Descargas refreshes every 30 s only while something is queued or downloading, and skips unchanged redraws", () => {
  const js = appJs();
  assert.match(js, /const QUEUE_POLL_MS = 30_000;/);
  assert.match(js, /document\.visibilityState === "visible" && queueHasActive/);
  assert.match(js, /job\.status === "pending" \|\| job\.status === "downloading"/);
  assert.match(js, /if \(signature !== queueSignature\)/);
});

test("Sugeridos titles the home feed group Para ti and explains feed errors", () => {
  const js = appJs();
  assert.match(js, /const isFeed = topic\.origin === "feed";/);
  assert.match(js, /isFeed \? "Para ti" : topic\.query/);
  assert.match(js, /No se pudo leer tu inicio de YouTube/);
});

test("panel links a local SVG favicon that is served as image/svg+xml", async () => {
  const html = readFileSync(join(import.meta.dirname, "..", "public", "index.html"), "utf8");
  assert.match(html, /<link rel="icon" href="favicon\.svg" type="image\/svg\+xml">/);
  const r = await makePanelApp().inject({ method: "GET", url: "/favicon.svg" });
  assert.equal(r.statusCode, 200);
  assert.match(String(r.headers["content-type"]), /image\/svg\+xml/);
});

test("Descargas hides downloads whose file is gone and shows the publish age", () => {
  const html = readFileSync(join(import.meta.dirname, "..", "public", "index.html"), "utf8");
  assert.doesNotMatch(html, /queue-clear/);
  const js = appJs();
  assert.match(js, /jobs\.filter\(\(job\) => !job\.fileMissing\)/);
  assert.match(js, /`Publicado \$\{timeAgo\(job\.publishedAt\)\}`/);
});

test("watch chapters list is width-bounded and the highlight runs on render", () => {
  const css = readFileSync(join(import.meta.dirname, "..", "public", "styles.css"), "utf8");
  assert.match(css, /#watch-chapters ol \{[^}]*grid-template-columns: minmax\(0, 1fr\);/);
  const js = appJs();
  assert.match(js, /function updateWatchChapterHighlight\(\)/);
  assert.match(js, /watchChapters\.hidden = false;\s*updateWatchChapterHighlight\(\);/);
  assert.match(js, /addEventListener\("timeupdate", updateWatchChapterHighlight\)/);
});

test("chapter highlight passes {start} objects to WatchText.currentChapterIndex", () => {
  const source = readFileSync(join(import.meta.dirname, "..", "public", "watch-text.js"), "utf8");
  const sandbox: Record<string, unknown> = {};
  runInContext(source, createContext(sandbox));
  const wt = sandbox.WatchText as { currentChapterIndex(c: unknown[], t: number): number };
  // The contract: bare numbers are not chapters; objects with a numeric start are.
  assert.equal(wt.currentChapterIndex([1, 80], 0), -1);
  assert.equal(wt.currentChapterIndex([{ start: 0 }, { start: 80 }], 0), 0);
  const js = appJs();
  assert.match(js, /watchChapterEntries\.push\(\{ start: chapter\.start \}\)/);
  assert.match(js, /currentChapterIndex\(watchChapterEntries,/);
});

test("suggestion cards put the publish age first, only when publishedAt is set", () => {
  const js = appJs();
  const card = js.match(/function suggestionCard[\s\S]*?\n}/);
  assert.ok(card, "suggestionCard found");
  const age = card[0].indexOf("if (item.publishedAt) parts.push(timeAgo(item.publishedAt));");
  const channel = card[0].indexOf("if (item.channelTitle) parts.push(item.channelTitle);");
  assert.ok(age >= 0, "age is pushed only when publishedAt is set");
  assert.ok(channel >= 0 && age < channel, "age comes before the channel");
});

test("timeAgo has a years branch", () => {
  const js = appJs();
  assert.match(js, /hace 1 año/);
  assert.match(js, /hace \$\{years\} años/);
});

test("timeAgo reports years from 12 months on", () => {
  const src = appJs().match(/function timeAgo\(iso\) \{[\s\S]*?\n\}/);
  assert.ok(src, "timeAgo found");
  const timeAgo = runInNewContext(`${src[0]}; timeAgo`, { Date }) as (iso: string) => string;
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  assert.equal(timeAgo(daysAgo(400)), "hace 1 año");
  assert.equal(timeAgo(daysAgo(800)), "hace 2 años");
  assert.equal(timeAgo(daysAgo(45)), "hace 1 mes");
  assert.equal(timeAgo(daysAgo(5)), "hace 5 d");
});
