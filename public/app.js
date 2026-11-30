// miYutu panel: vanilla JS, no CDN, no build step.
// Every API-derived string is inserted with textContent, never as HTML.

"use strict";

const ytWatchUrl = (videoId) => "https://www.youtube.com/watch?v=" + encodeURIComponent(videoId);
const ytChannelUrl = (channelId) => "https://www.youtube.com/channel/" + encodeURIComponent(channelId);
// Job rows carry no thumbnail, so it is rebuilt from the video id.
const ytThumbUrl = (videoId) => "https://i.ytimg.com/vi/" + encodeURIComponent(videoId) + "/mqdefault.jpg";

// API-provided URLs (imported CSVs, feed data) are only trusted over https.
function safeHttpsUrl(raw) {
  return typeof raw === "string" && raw.startsWith("https://") ? raw : null;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// The server answers in English; known messages are shown in Spanish and
// anything else is shown as-is.
const SERVER_MESSAGES = [
  ["Settings can only be changed from this Mac", "La configuración solo se puede cambiar desde este Mac"],
  ["Not a YouTube video URL", "No es una URL de video de YouTube"],
  ["Not a YouTube channel URL", "No es una URL de canal de YouTube"],
  ["library root not set", "no hay carpeta de biblioteca configurada"],
  ["library root not available", "la carpeta de la biblioteca no está disponible"],
  ["url is required", "La URL es obligatoria"],
  ["file not found", "El archivo ya no existe"],
  ["already saved", "Este video ya está guardado"],
  ["target exists", "Ya existe un archivo con ese nombre en Guardados"],
  ["original path occupied", "Ya existe un archivo en la carpeta original"],
  ["topic exists", "Ese tema ya existe"],
  ["invalid query", "Escribe un tema válido"],
  ["video is saved", "Este video está en Guardados; quítalo de Guardados antes de eliminarlo"],
  ["video not downloaded", "El video todavía no se ha descargado"],
  ["file is outside the library", "El archivo está fuera de la carpeta de la biblioteca; no se borró"],
  ["the home feed needs browser cookies (set them in Ajustes)", "hace falta leer las cookies del navegador (configúralo en Ajustes)"],
];

function translateError(message) {
  if (typeof message !== "string") return message;
  let out = message;
  for (const [en, es] of SERVER_MESSAGES) out = out.split(en).join(es);
  return out;
}

async function api(path, options = {}) {
  const res = await fetch(path, options);
  const raw = await res.text();
  let body = null;
  if (raw) {
    try { body = JSON.parse(raw); } catch { body = raw; }
  }
  if (!res.ok) {
    const message = (body && typeof body === "object" && body.error) || `La solicitud falló (${res.status})`;
    const err = new Error(translateError(message));
    err.status = res.status;
    throw err;
  }
  return body;
}

function postJson(path, payload) {
  return api(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}

// kind "error" uses the danger style and role="alert" so it is announced at once;
// "info" stays a polite status.
function showMessage(node, text, kind = "info") {
  const isError = kind === "error";
  node.textContent = text;
  node.classList.toggle("is-error", isError);
  node.setAttribute("role", isError ? "alert" : "status");
  node.hidden = false;
}

function clearMessage(node) {
  node.textContent = "";
  node.classList.remove("is-error");
  node.setAttribute("role", "status");
  node.hidden = true;
}

// Dims a region and marks it busy while a view reloads.
function setBusy(node, busy) {
  node.classList.toggle("is-loading", busy);
  if (busy) node.setAttribute("aria-busy", "true");
  else node.removeAttribute("aria-busy");
}

function timeAgo(iso) {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "hace un momento";
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "hace un momento";
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `hace ${hours} h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `hace ${days} d`;
  const months = Math.floor(days / 30);
  if (months >= 12) {
    const years = Math.max(1, Math.floor(days / 365));
    return years === 1 ? "hace 1 año" : `hace ${years} años`;
  }
  return months === 1 ? "hace 1 mes" : `hace ${months} meses`;
}

const decimal = (n) => n.toFixed(1).replace(".", ",");

function formatViews(views) {
  if (views >= 1_000_000) return `${decimal(views / 1_000_000)} M vistas`;
  if (views >= 1_000) return `${decimal(views / 1_000)} mil vistas`;
  return views === 1 ? "1 vista" : `${views} vistas`;
}

// Thumbnail <img> only from an https:// URL; otherwise a neutral placeholder.
// No Referer: Google image hosts (yt3.googleusercontent.com) refuse
// hotlinked requests that carry a foreign Referer.
function thumbNode(raw, className) {
  const src = safeHttpsUrl(raw);
  if (!src) return el("span", className ? `${className} thumb-placeholder` : "thumb-placeholder");
  const img = document.createElement("img");
  img.referrerPolicy = "no-referrer";
  img.src = src;
  img.alt = "";
  img.loading = "lazy";
  img.decoding = "async";
  if (className) img.className = className;
  return img;
}

const ICON_NS = "http://www.w3.org/2000/svg";

// Small static trend icon for the featured ratio badge (no API data inside).
function trendIcon() {
  const svg = document.createElementNS(ICON_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = document.createElementNS(ICON_NS, "path");
  path.setAttribute("d", "M3 17l6-6 4 4 8-8M15 7h6v6");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "2");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  return svg;
}

// ---------------------------------------------------------------- routing

const VIEWS = ["videos", "suggestions", "queue", "saved", "channels", "settings"];
let activeView = null;

function currentHashView() {
  const name = location.hash.replace(/^#/, "");
  // The built-in player lives at the parameterized hash #watch/<jobId>.
  if (/^watch\/\d+$/.test(name)) return name;
  return VIEWS.includes(name) ? name : "videos";
}

function showView(name) {
  const watch = name.match(/^watch\/(\d+)$/);
  activeView = watch ? "watch" : name;
  stopJobsPoll();
  for (const view of VIEWS) {
    document.getElementById(`view-${view}`).hidden = view !== activeView;
  }
  document.getElementById("view-watch").hidden = !watch;
  // The watch view has no nav tab: the previous tab keeps its highlight.
  if (!watch) {
    for (const tab of document.querySelectorAll("#tabs a")) {
      tab.classList.toggle("active", tab.dataset.view === name);
      if (tab.dataset.view === name) tab.setAttribute("aria-current", "page");
      else tab.removeAttribute("aria-current");
    }
  }
  if (watch) {
    // Same-job re-entries cannot happen (the hash would not change), so an
    // open player always belongs to another job and must be closed first.
    if (watchJobId !== null && watchJobId !== Number(watch[1])) closeWatch();
    openWatch(Number(watch[1]));
  } else {
    closeWatch();
  }
  if (name === "videos") loadVideos().catch(() => {});
  if (name === "suggestions") loadSuggestions().catch(() => {});
  if (name === "queue") {
    loadQueue().catch(() => {});
    startQueuePolling();
  } else {
    stopQueuePolling();
  }
  if (name === "saved") loadSaved().catch(() => {});
  if (name === "channels") loadChannels().catch(() => {});
  if (name === "settings") loadSettings().catch(() => {});
}

window.addEventListener("hashchange", () => showView(currentHashView()));

const VIEW_LOADERS = {
  videos: () => loadVideos(),
  suggestions: () => loadSuggestions(),
  queue: () => loadQueue(),
  saved: () => loadSaved(),
  channels: () => loadChannels(),
  // Reloading settings would discard unsaved edits, so it is left alone.
  settings: async () => {},
  // Watching continues untouched; the player reloads its own data.
  watch: async () => {},
};

function reloadActiveView() {
  return VIEW_LOADERS[activeView]();
}

function activeMessageNode() {
  return document.getElementById(`${activeView}-message`);
}

// ---------------------------------------------------------------- videos

const filterChannel = document.getElementById("filter-channel");
// Period and sort are radio chip groups; read the checked value.
const filterDays = { get value() { return document.querySelector('input[name="filter-days"]:checked').value; } };
const filterSort = { get value() { return document.querySelector('input[name="filter-sort"]:checked').value; } };
const filterFeatured = document.getElementById("filter-featured");
const filterHideDownloaded = document.getElementById("filter-hide-downloaded");
const filterShorts = document.getElementById("filter-shorts");
const videoList = document.getElementById("video-list");
const featuredList = document.getElementById("featured-list");
const featuredBlock = document.getElementById("featured-block");
const featuredCount = document.getElementById("featured-count");
const latestBlock = document.getElementById("latest-block");
const latestCount = document.getElementById("latest-count");
const continueBlock = document.getElementById("continue-block");
const continueList = document.getElementById("continue-list");
const nowDownloading = document.getElementById("now-downloading");
const sideQueue = document.getElementById("side-queue");
const nowPanel = document.getElementById("now-panel");
const sideQueuePanel = document.getElementById("side-queue-panel");
const videosLayout = document.getElementById("videos-layout");
const videosMessage = document.getElementById("videos-message");
const videosEmpty = document.getElementById("videos-empty");

async function loadChannelsSelect() {
  const channels = await api("/api/channels");
  const previous = filterChannel.value;
  const option = el("option", null, "Todos los canales");
  option.value = "";
  filterChannel.replaceChildren(option);
  for (const channel of channels) {
    const option = el("option", null, channel.title);
    option.value = channel.id;
    filterChannel.append(option);
  }
  if (previous) filterChannel.value = previous;
}

function ratioLabel(ratio) {
  if (ratio === null || ratio === undefined) return null;
  return `${String(ratio).replace(".", ",")}× lo usual`;
}

// The same button and states serve the Videos and Channels views; `onChange`
// reloads whichever view owns it and `messageNode` shows its errors.
// In-progress states use aria-disabled (not disabled) so the button stays
// focusable and its state is announced; clicks on it do nothing.
const isInert = (button) => button.getAttribute("aria-disabled") === "true";

function setInert(button, inert) {
  if (inert) button.setAttribute("aria-disabled", "true");
  else button.removeAttribute("aria-disabled");
}

// One string per job state, so the poll can skip unchanged buttons.
function jobStateKey(job) {
  return job ? `${job.status}:${Math.round(job.progress)}` : "none";
}

function downloadButton(video, job, { onChange = () => loadVideos().catch(() => {}), messageNode = videosMessage } = {}) {
  const button = el("button", "btn btn-download");
  button.type = "button";
  button.dataset.videoId = video.id;
  button.dataset.state = jobStateKey(job);
  const label = (text) => {
    button.textContent = text;
    button.setAttribute("aria-label", `${text}: ${video.title}`);
  };
  const act = (request) => async () => {
    if (isInert(button)) return;
    setInert(button, true);
    try {
      await request();
      onChange();
    } catch (err) {
      showMessage(messageNode, err.message, "error");
      setInert(button, false);
    }
  };

  if (!job) {
    label("Descargar");
    button.addEventListener("click", act(() => postJson("/api/jobs", { url: ytWatchUrl(video.id), source: "panel" })));
    return button;
  }
  switch (job.status) {
    case "pending":
      label("En cola");
      button.classList.add("is-queued");
      setInert(button, true);
      break;
    case "downloading":
      label(`Descargando ${Math.round(job.progress)} %`);
      button.classList.add("is-downloading");
      button.style.setProperty("--progress", `${Math.round(job.progress)}%`);
      setInert(button, true);
      break;
    case "done":
      label("Descargado");
      button.classList.add("is-done");
      setInert(button, true);
      break;
    case "failed":
      label("Reintentar descarga");
      button.classList.add("is-failed");
      button.addEventListener("click", act(() => postJson(`/api/jobs/${job.id}/retry`, {})));
      break;
    default:
      label(job.status);
      setInert(button, true);
  }
  return button;
}

// ---------------------------------------------------------------- live job progress

// While any job is pending or downloading, poll /api/jobs every 3 s on the
// Videos and Canales views and swap only the download buttons (and the side
// panel). The timer stops as soon as nothing is active or the view changes.
let jobsPollTimer = null;
// videoId -> video for the buttons currently on screen.
let renderedVideos = new Map();

function hasActiveJobs(jobs) {
  return jobs.some((job) => job.status === "pending" || job.status === "downloading");
}

function stopJobsPoll() {
  if (jobsPollTimer !== null) {
    clearInterval(jobsPollTimer);
    jobsPollTimer = null;
  }
}

function syncJobsPoll(jobs) {
  const pollable = activeView === "videos" || activeView === "channels";
  if (pollable && hasActiveJobs(jobs)) {
    if (jobsPollTimer === null) jobsPollTimer = setInterval(pollJobs, 3000);
  } else {
    stopJobsPoll();
  }
}

function buttonOptions(view) {
  return view === "channels"
    ? { onChange: reloadChannels, messageNode: channelsMessage }
    : { onChange: () => loadVideos().catch(() => {}), messageNode: videosMessage };
}

function updateDownloadButtons(view, jobs) {
  const jobByVideo = new Map(jobs.map((job) => [job.videoId, job]));
  for (const old of document.querySelectorAll(`#view-${view} .btn-download`)) {
    const video = renderedVideos.get(old.dataset.videoId);
    if (!video) continue;
    const job = jobByVideo.get(video.id);
    if (old.dataset.state === jobStateKey(job)) continue;
    const hadFocus = document.activeElement === old;
    const fresh = downloadButton(video, job, buttonOptions(view));
    old.replaceWith(fresh);
    if (hadFocus) fresh.focus();
  }
}

async function pollJobs() {
  if (document.visibilityState !== "visible") return;
  const view = activeView;
  let jobs;
  try {
    jobs = await api("/api/jobs");
  } catch {
    return; // transient; the next tick retries
  }
  if (view !== activeView) return;
  updateDownloadButtons(view, jobs);
  if (view === "videos") renderSide(jobs, renderedVideos);
  syncJobsPoll(jobs);
}

function metaLine(className, parts, isShort) {
  const meta = el("p", className);
  parts.forEach((part, i) => {
    if (i > 0) meta.append(el("span", "dot", "•"));
    meta.append(el("span", null, part));
  });
  if (isShort) meta.append(el("span", "tag", "Short"));
  return meta;
}

// Large card for featured videos: 16:9 image with the ratio badge, title row, button.
function featuredCard(video, job) {
  const card = el("article", "video-card feature-card featured");

  const link = el("a", "thumb");
  link.href = ytWatchUrl(video.id);
  link.target = "_blank";
  link.rel = "noreferrer";
  link.tabIndex = -1;
  link.setAttribute("aria-hidden", "true");
  link.append(thumbNode(video.thumbnailUrl));
  const ratio = ratioLabel(video.ratio);
  if (ratio) {
    const badge = el("span", "ratio-badge");
    badge.append(trendIcon(), el("span", null, ratio));
    link.append(badge);
  }
  card.append(link);

  const body = el("div", "card-body");
  const head = el("div", "card-title-row");
  const title = el("a", "title", video.title);
  title.href = ytWatchUrl(video.id);
  title.target = "_blank";
  title.rel = "noreferrer";
  head.append(title);
  head.append(el("span", "card-age", timeAgo(video.publishedAt)));
  body.append(head);
  body.append(metaLine("meta", [video.channelTitle ?? "Canal desconocido", formatViews(video.views)], video.isShort));

  const indicator = playbackIndicator(job?.playback);
  if (indicator) body.append(indicator);

  const foot = el("div", "card-foot");
  if (job && job.status === "done") foot.append(watchLink(job.id, video.title));
  foot.append(downloadButton(video, job));
  body.append(foot);
  card.append(body);
  return card;
}

// Compact 16:9 tile with title and meta over a bottom gradient.
function videoCard(video, job) {
  const card = el("article", "video-card tile" + (video.featured ? " featured" : ""));

  const link = el("a", "thumb tile-media");
  link.href = ytWatchUrl(video.id);
  link.target = "_blank";
  link.rel = "noreferrer";
  link.append(thumbNode(video.thumbnailUrl));
  const overlay = el("span", "tile-overlay");
  overlay.append(el("span", "title", video.title));
  overlay.append(metaLine("meta", [video.channelTitle ?? "Canal desconocido", timeAgo(video.publishedAt), formatViews(video.views)], video.isShort));
  link.append(overlay);
  card.append(link);

  const indicator = playbackIndicator(job?.playback);
  if (indicator) card.append(indicator);

  const foot = el("div", "tile-foot");
  const ratio = ratioLabel(video.ratio);
  if (ratio) foot.append(el("span", "ratio" + (video.featured ? " hot" : ""), ratio));
  if (job && job.status === "done") foot.append(watchLink(job.id, video.title));
  foot.append(downloadButton(video, job));
  card.append(foot);
  return card;
}

function jobTitle(job, videosById) {
  return job.title ?? videosById.get(job.videoId)?.title ?? job.videoId;
}

function renderSide(jobs, videosById) {
  const current = jobs.find((job) => job.status === "downloading");
  if (current) {
    const box = el("div", "now-card");
    const media = el("div", "now-media");
    media.append(thumbNode(ytThumbUrl(current.videoId)));
    box.append(media);
    box.append(el("p", "now-title", jobTitle(current, videosById)));
    const pct = Math.round(current.progress);
    const row = el("div", "now-progress");
    const bar = el("div", "progress");
    const fill = el("div", "progress-fill");
    fill.style.width = `${pct}%`;
    bar.append(fill);
    row.append(bar, el("span", "now-pct", `${pct} %`));
    box.append(row);
    if (current.channelTitle) box.append(el("p", "meta", current.channelTitle));
    nowDownloading.replaceChildren(box);
    nowPanel.classList.remove("is-empty");
  } else {
    nowDownloading.replaceChildren(el("p", "side-empty", "No hay descargas en curso."));
    nowPanel.classList.add("is-empty");
  }

  const waiting = jobs.filter((job) => job.status === "pending" || job.status === "failed").slice(0, 6);
  sideQueuePanel.classList.toggle("is-empty", waiting.length === 0);
  if (waiting.length === 0) {
    sideQueue.replaceChildren(el("li", "side-empty", "La cola está vacía."));
    return;
  }
  sideQueue.replaceChildren(...waiting.map((job) => {
    const item = el("li", "compact-item");
    const media = el("span", "compact-thumb");
    media.append(thumbNode(ytThumbUrl(job.videoId)));
    item.append(media);
    const text = el("div", "compact-text");
    text.append(el("span", "compact-title", jobTitle(job, videosById)));
    const parts = [];
    if (job.channelTitle) parts.push(job.channelTitle);
    parts.push(job.status === "failed" ? "Falló" : `Agregado ${timeAgo(job.createdAt)}`);
    text.append(metaLine("meta" + (job.status === "failed" ? " is-failed" : ""), parts, false));
    item.append(text);
    return item;
  }));
}

function countLabel(n) {
  return n === 1 ? "1 video" : `${n} videos`;
}

async function loadVideos() {
  clearMessage(videosMessage);
  setBusy(videosLayout, true);
  try {
    await loadChannelsSelect();
    const params = new URLSearchParams({
      days: filterDays.value,
      sort: filterSort.value,
    });
    if (filterChannel.value) params.set("channelId", filterChannel.value);
    if (filterFeatured.checked) params.set("featuredOnly", "true");
    if (filterHideDownloaded.checked) params.set("hideDownloaded", "true");
    if (filterShorts.checked) params.set("includeShorts", "true");

    // "Continuar viendo" is optional: if it fails, the rest of the view still loads.
    const [videos, jobs, continueWatching] = await Promise.all([
      api(`/api/videos?${params}`),
      api("/api/jobs"),
      api("/api/continue-watching").catch(() => ({ items: [] })),
    ]);
    const jobByVideo = new Map(jobs.map((job) => [job.videoId, job]));
    const videosById = new Map(videos.map((video) => [video.id, video]));

    const featured = videos.filter((video) => video.featured);
    const latest = videos.filter((video) => !video.featured);
    featuredList.replaceChildren(...featured.map((video) => featuredCard(video, jobByVideo.get(video.id))));
    videoList.replaceChildren(...latest.map((video) => videoCard(video, jobByVideo.get(video.id))));
    featuredBlock.hidden = featured.length === 0;
    latestBlock.hidden = latest.length === 0;
    featuredCount.textContent = countLabel(featured.length);
    latestCount.textContent = countLabel(latest.length);
    videosEmpty.hidden = videos.length > 0;
    continueList.replaceChildren(...continueWatching.items.map(continueCard));
    continueBlock.hidden = continueWatching.items.length === 0;
    renderSide(jobs, videosById);
    if (activeView === "videos") {
      renderedVideos = videosById;
      syncJobsPoll(jobs);
    }
  } catch (err) {
    videosEmpty.hidden = true;
    featuredBlock.hidden = true;
    latestBlock.hidden = true;
    continueBlock.hidden = true;
    featuredList.replaceChildren();
    videoList.replaceChildren();
    continueList.replaceChildren();
    showMessage(videosMessage, err.message, "error");
  } finally {
    setBusy(videosLayout, false);
  }
}

const filterRadios = document.querySelectorAll('input[name="filter-days"], input[name="filter-sort"]');
for (const control of [filterChannel, ...filterRadios, filterFeatured, filterHideDownloaded, filterShorts]) {
  control.addEventListener("change", () => loadVideos().catch(() => {}));
}

// The paste-URL form lives in the topbar: it queues the video, reloads the
// active view and reports in that view's message line.
document.getElementById("add-video-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = document.getElementById("add-video-url");
  const message = activeMessageNode();
  clearMessage(message);
  try {
    await postJson("/api/jobs", { url: input.value.trim(), source: "panel" });
    input.value = "";
    await reloadActiveView().catch(() => {});
    showMessage(activeMessageNode(), "Video agregado a las descargas.");
  } catch (err) {
    showMessage(message, err.message, "error");
  }
});

// Refresh polls the feeds, then reloads whichever view is open.
document.getElementById("refresh-btn").addEventListener("click", async () => {
  const button = document.getElementById("refresh-btn");
  const message = activeMessageNode();
  clearMessage(message);
  button.disabled = true;
  button.classList.add("is-busy");
  button.setAttribute("aria-busy", "true");
  try {
    await postJson("/api/refresh", {});
    await reloadActiveView();
    if (activeView === "settings") showMessage(message, "Canales actualizados.");
  } catch (err) {
    showMessage(activeMessageNode(), err.message, "error");
  } finally {
    button.disabled = false;
    button.classList.remove("is-busy");
    button.removeAttribute("aria-busy");
  }
});

// ---------------------------------------------------------------- queue

const jobList = document.getElementById("job-list");
const queueMessage = document.getElementById("queue-message");
const queueBanner = document.getElementById("queue-banner");
const queueEmpty = document.getElementById("queue-empty");
// Last rendered job list and whether it had queued or downloading jobs.
let queueSignature = null;
let queueHasActive = false;

const STATUS_LABELS = {
  pending: "En cola",
  downloading: "Descargando",
  done: "Descargado",
  failed: "Falló",
};

function statusChip(status) {
  return el("span", `chip chip-${status}`, STATUS_LABELS[status] ?? status);
}

function jobRow(job) {
  const row = el("article", `job job-${job.status}`);

  // Done is the normal state of this list, so only the other states get a
  // badge, over the thumbnail.
  const media = el("span", "job-thumb");
  media.append(thumbNode(ytThumbUrl(job.videoId)));
  if (job.status !== "done") media.append(statusChip(job.status));
  row.append(media);

  const head = el("div", "job-head");
  const title = el("span", "job-title", job.title ?? job.videoId);
  title.setAttribute("title", job.title ?? job.videoId);
  head.append(title);
  row.append(head);

  // Channel and how long ago the video was published, so old videos stand out.
  const details = [job.channelTitle, job.publishedAt ? `Publicado ${timeAgo(job.publishedAt)}` : null].filter(Boolean);
  if (details.length > 0) row.append(el("p", "job-channel", details.join(" · ")));

  const bar = el("div", "progress");
  const fill = el("div", "progress-fill");
  fill.style.width = `${Math.round(job.progress)}%`;
  bar.append(fill);
  row.append(bar);

  // How far the built-in player got, next to the download progress.
  const indicator = playbackIndicator(job.playback);
  if (indicator) row.append(indicator);

  if (job.error) row.append(el("pre", "job-error", translateError(job.error)));

  if (job.status === "failed") {
    const button = el("button", "btn", "Reintentar descarga");
    button.type = "button";
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await postJson(`/api/jobs/${job.id}/retry`, {});
        loadQueue().catch(() => {});
      } catch (err) {
        row.append(el("pre", "job-error", err.message));
        button.disabled = false;
      }
    });
    row.append(button);
  }

  // Done jobs either still need saving (Guardar opens the form) or are already
  // in Guardados, announced by a badge that links to the saved view. Both sit
  // next to the Ver button that opens the built-in player.
  if (job.status === "done") {
    const actions = el("div", "job-actions");
    actions.append(watchLink(job.id, job.title ?? job.videoId));
    if (job.savedId) {
      const badge = el("a", "saved-badge", "Guardado");
      badge.setAttribute("href", "#saved");
      actions.append(badge);
    } else {
      const save = el("button", "btn", "Guardar");
      save.type = "button";
      save.setAttribute("aria-label", `Guardar: ${job.title ?? job.videoId}`);
      save.addEventListener("click", () => openSavedForm("save", job));
      actions.append(save);
      actions.append(...deleteFileControls(job));
    }
    row.append(actions);
  }

  return row;
}

// "Eliminar" deletes the video file for good, behind the same inline two-step
// confirmation as Guardados. Saved videos never get it: they were kept on purpose.
function deleteFileControls(job) {
  const name = job.title ?? job.videoId;
  const remove = el("button", "btn btn-danger", "Eliminar");
  remove.type = "button";
  remove.setAttribute("aria-label", `Eliminar del disco: ${name}`);
  const hint = el("span", "confirm-hint");
  hint.setAttribute("role", "status");
  let disarmTimer = null;
  const disarm = () => {
    clearTimeout(disarmTimer);
    disarmTimer = null;
    remove.classList.remove("is-confirming");
    remove.textContent = "Eliminar";
    remove.setAttribute("aria-label", `Eliminar del disco: ${name}`);
    hint.textContent = "";
  };
  remove.addEventListener("click", async () => {
    if (isInert(remove)) return;
    if (disarmTimer === null) {
      remove.classList.add("is-confirming");
      remove.textContent = "Confirmar";
      remove.setAttribute("aria-label", `Confirmar: eliminar del disco ${name}`);
      hint.textContent = "Se borra del disco para siempre";
      disarmTimer = setTimeout(disarm, 4000);
      return;
    }
    clearTimeout(disarmTimer);
    setInert(remove, true);
    try {
      await api(`/api/jobs/${job.id}/file`, { method: "DELETE" });
      loadQueue().catch(() => {});
    } catch (err) {
      disarm();
      showMessage(queueMessage, err.message, "error");
      setInert(remove, false);
    }
  });
  remove.addEventListener("blur", () => { if (disarmTimer !== null) disarm(); });
  return [hint, remove];
}

async function loadQueue() {
  try {
    const [jobs, status] = await Promise.all([api("/api/jobs"), api("/api/status")]);
    if (status.downloadsPaused !== null && status.downloadsPaused !== undefined) {
      queueBanner.textContent = `Descargas en pausa: ${translateError(status.downloadsPaused)}`;
      queueBanner.hidden = false;
    } else {
      queueBanner.hidden = true;
    }
    // Downloads whose file was deleted from disk leave the list; the job row
    // stays in the database so the video is never downloaded twice.
    const visible = jobs.filter((job) => !job.fileMissing);
    queueHasActive = visible.some((job) => job.status === "pending" || job.status === "downloading");
    // Rebuilding the cards replays their entrance animation and reloads the
    // thumbnails, so only redraw when something actually changed.
    const signature = JSON.stringify(visible);
    if (signature !== queueSignature) {
      queueSignature = signature;
      jobList.replaceChildren(...visible.map(jobRow));
    }
    queueEmpty.hidden = visible.length > 0;
  } catch {
    // Transient polling errors are silently ignored; the next tick retries.
  }
}

// While the queue tab is open and visible, refresh every 30 s, but only when
// something is queued or downloading; finished lists stay still. Entering the
// tab always loads once, which also drops downloads deleted from disk.
// The timer is created on entry and cleared on leave, not just skipped.
const QUEUE_POLL_MS = 30_000;
let queueTimer = null;

function startQueuePolling() {
  if (queueTimer === null) {
    queueTimer = setInterval(() => {
      if (document.visibilityState === "visible" && queueHasActive) {
        loadQueue();
      }
    }, QUEUE_POLL_MS);
  }
}

function stopQueuePolling() {
  if (queueTimer !== null) {
    clearInterval(queueTimer);
    queueTimer = null;
  }
}

// ---------------------------------------------------------------- saved

const savedTagFilter = document.getElementById("saved-tag-filter");
const savedSearch = document.getElementById("saved-search");
const savedGrid = document.getElementById("saved-grid");
const savedMessage = document.getElementById("saved-message");
const savedEmpty = document.getElementById("saved-empty");
const savedFormPanel = document.getElementById("saved-form-panel");
const savedForm = document.getElementById("saved-form");
const savedFormTitle = document.getElementById("saved-form-title");
const savedFormVideo = document.getElementById("saved-form-video");
const savedFormMessage = document.getElementById("saved-form-message");
const savedTagsInput = document.getElementById("saved-tags");
const savedCommentInput = document.getElementById("saved-comment");
const savedTagOptions = document.getElementById("saved-tag-options");
const queueFormSlot = document.getElementById("queue-form-slot");
const savedFormSlot = document.getElementById("saved-form-slot");

// The single shared Guardar form: { mode: "save", item: job } while saving
// from Descargas, { mode: "edit", item: savedRow } while editing in Guardados.
let savedFormContext = null;

// Tags are entered comma-separated; the server normalizes them anyway.
function parseTagsInput(raw) {
  return raw.split(",").map((tag) => tag.trim()).filter(Boolean);
}

async function loadTagSuggestions() {
  try {
    const { tags } = await api("/api/tags");
    savedTagOptions.replaceChildren(...tags.map((tag) => el("option", null, tag)));
  } catch {
    // Suggestions are optional; the form still works without them.
  }
}

function openSavedForm(mode, item) {
  savedFormContext = { mode, item };
  (mode === "edit" ? savedFormSlot : queueFormSlot).append(savedFormPanel);
  savedFormPanel.hidden = false;
  savedFormTitle.textContent = mode === "edit" ? "Editar guardado" : "Guardar video";
  savedFormVideo.textContent = item.title ?? item.videoId;
  savedTagsInput.value = mode === "edit" ? item.tags.join(", ") : "";
  savedCommentInput.value = item.comment ?? "";
  clearMessage(savedFormMessage);
  loadTagSuggestions();
  savedFormPanel.scrollIntoView({ block: "nearest" });
  savedTagsInput.focus();
}

function closeSavedForm() {
  savedFormPanel.hidden = true;
  savedFormContext = null;
  queueFormSlot.append(savedFormPanel);
}

savedForm.querySelector("#saved-cancel").addEventListener("click", closeSavedForm);

savedForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!savedFormContext) return;
  const payload = {
    tags: parseTagsInput(savedTagsInput.value),
    comment: savedCommentInput.value,
  };
  const button = savedForm.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    if (savedFormContext.mode === "edit") {
      await api(`/api/saved/${savedFormContext.item.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      closeSavedForm();
      showMessage(savedMessage, "Guardado actualizado.");
      loadSaved().catch(() => {});
    } else {
      await postJson("/api/saved", { jobId: savedFormContext.item.id, ...payload });
      closeSavedForm();
      showMessage(queueMessage, "Video guardado en Guardados.");
      loadQueue().catch(() => {});
    }
  } catch (err) {
    showMessage(savedFormMessage, err.message, "error");
  } finally {
    button.disabled = false;
  }
});

function savedQuery() {
  const params = new URLSearchParams();
  if (savedTagFilter.value) params.set("tag", savedTagFilter.value);
  const q = savedSearch.value.trim();
  if (q) params.set("q", q);
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

function renderTagFilter(tags) {
  const previous = savedTagFilter.value;
  const all = el("option", null, "Todas las etiquetas");
  all.value = "";
  savedTagFilter.replaceChildren(all);
  for (const tag of tags) {
    const option = el("option", null, tag);
    option.value = tag;
    savedTagFilter.append(option);
  }
  if (tags.includes(previous)) savedTagFilter.value = previous;
}

// Card for one saved video; `item` is a SavedRow plus `fileExists`, and
// `playback` is the job's playback entry (null when it has none).
function savedCard(item, playback) {
  const card = el("article", "video-card saved-card");

  const media = el("a", "saved-media");
  media.href = ytWatchUrl(item.videoId);
  media.target = "_blank";
  media.rel = "noreferrer";
  media.tabIndex = -1;
  media.setAttribute("aria-hidden", "true");
  media.append(thumbNode(ytThumbUrl(item.videoId)));
  card.append(media);

  const body = el("div", "card-body");

  const title = el("a", "title", item.title ?? item.videoId);
  title.href = ytWatchUrl(item.videoId);
  title.target = "_blank";
  title.rel = "noreferrer";
  body.append(title);

  if (item.channelTitle) body.append(el("p", "meta", item.channelTitle));

  const tagRow = el("div", "tag-row");
  for (const tag of item.tags) tagRow.append(el("span", "tag", tag));
  body.append(tagRow);

  if (item.comment) body.append(el("p", "saved-comment", item.comment));

  body.append(el("p", "meta card-age", timeAgo(item.savedAt)));
  if (item.fileExists === false) body.append(el("p", "saved-missing", "El archivo ya no existe"));

  const indicator = playbackIndicator(playback);
  if (indicator) body.append(indicator);

  const actions = el("div", "saved-actions");

  // Every saved card can open the built-in player for its job.
  actions.append(watchLink(item.jobId, item.title ?? item.videoId));

  const edit = el("button", "btn btn-quiet", "Editar");
  edit.type = "button";
  edit.addEventListener("click", () => openSavedForm("edit", item));
  actions.append(edit);

  // Same inline two-step confirmation as channel removal.
  const remove = el("button", "btn btn-danger", "Quitar de guardados");
  remove.type = "button";
  const savedName = item.title ?? item.videoId;
  remove.setAttribute("aria-label", `Quitar de guardados: ${savedName}`);
  const hint = el("span", "confirm-hint");
  hint.setAttribute("role", "status");
  let disarmTimer = null;
  const disarm = () => {
    clearTimeout(disarmTimer);
    disarmTimer = null;
    remove.classList.remove("is-confirming");
    remove.textContent = "Quitar de guardados";
    remove.setAttribute("aria-label", `Quitar de guardados: ${savedName}`);
    hint.textContent = "";
  };
  remove.addEventListener("click", async () => {
    if (isInert(remove)) return;
    if (disarmTimer === null) {
      remove.classList.add("is-confirming");
      remove.textContent = "Confirmar";
      remove.setAttribute("aria-label", `Confirmar: quitar de guardados ${savedName}`);
      hint.textContent = "El video vuelve a su carpeta original";
      disarmTimer = setTimeout(disarm, 4000);
      return;
    }
    clearTimeout(disarmTimer);
    setInert(remove, true);
    try {
      await api(`/api/saved/${item.id}`, { method: "DELETE" });
      loadSaved().catch(() => {});
    } catch (err) {
      disarm();
      showMessage(savedMessage, err.message, "error");
      setInert(remove, false);
    }
  });
  remove.addEventListener("blur", () => { if (disarmTimer !== null) disarm(); });
  actions.append(hint);
  actions.append(remove);

  body.append(actions);
  card.append(body);
  return card;
}

async function loadSaved() {
  clearMessage(savedMessage);
  setBusy(savedGrid, true);
  try {
    const [list, tagList, jobs] = await Promise.all([
      api(`/api/saved${savedQuery()}`),
      api("/api/tags"),
      api("/api/jobs"),
    ]);
    const playbackByJob = new Map(jobs.map((job) => [job.id, job.playback]));
    renderTagFilter(tagList.tags);
    savedGrid.replaceChildren(...list.saved.map((item) => savedCard(item, playbackByJob.get(item.jobId))));
    savedEmpty.hidden = list.saved.length > 0;
  } catch (err) {
    savedEmpty.hidden = true;
    savedGrid.replaceChildren();
    showMessage(savedMessage, err.message, "error");
  } finally {
    setBusy(savedGrid, false);
  }
}

savedTagFilter.addEventListener("change", () => loadSaved().catch(() => {}));

// Search is debounced so typing does not fire a request per keystroke.
let savedSearchTimer = null;
savedSearch.addEventListener("input", () => {
  clearTimeout(savedSearchTimer);
  savedSearchTimer = setTimeout(() => loadSaved().catch(() => {}), 250);
});

// ---------------------------------------------------------------- watch

// The built-in player: #watch/<jobId> streams the downloaded file through
// /api/jobs/<id>/media and remembers where the viewer left off.
const watchBack = document.getElementById("watch-back");
const watchMessage = document.getElementById("watch-message");
const watchVideo = document.getElementById("watch-video");
const watchTitle = document.getElementById("watch-title");
const watchChannel = document.getElementById("watch-channel");
const watchTags = document.getElementById("watch-tags");
const watchComment = document.getElementById("watch-comment");
const watchChapters = document.getElementById("watch-chapters");
const watchChaptersList = document.getElementById("watch-chapters-list");
const watchDescription = document.getElementById("watch-description");
const watchDescriptionText = document.getElementById("watch-description-text");
const watchDescriptionToggle = document.getElementById("watch-description-toggle");

// Number of description lines shown before "Mostrar más" collapses the rest.
const DESCRIPTION_COLLAPSED_LINES = 6;

const SAVE_INTERVAL_MS = 5000;

let watchJobId = null; // job id currently open in the player, or null
let watchResumeAt = 0; // position to seek to once the metadata is known
let watchSaveTimer = null;
let watchChapterEntries = []; // {start} entries of the chapters currently rendered
let watchChapterIndex = -1; // last chapter highlighted under the playhead

watchBack.setAttribute("aria-label", "Volver a la vista anterior");
// Remember the last non-watch view so "Volver" never leaves the app, even
// when the tab has history from other sites.
let lastAppHash = "#videos";
window.addEventListener("hashchange", (event) => {
  const previous = new URL(event.oldURL).hash;
  if (previous && !previous.startsWith("#watch/")) lastAppHash = previous;
});
watchBack.addEventListener("click", () => {
  location.hash = lastAppHash;
});

// One "Ver" button per card: it opens the built-in player for that job.
function watchLink(jobId, title) {
  const link = el("a", "btn btn-watch", "Ver");
  link.setAttribute("href", `#watch/${jobId}`);
  link.setAttribute("aria-label", `Ver: ${title}`);
  return link;
}

// 65 → "1:05", 3675 → "1:01:15"
function formatTime(seconds) {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const ss = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

// A card with playback data shows how far the viewer got, or a Visto badge
// once the video counts as watched.
function playbackIndicator(playback) {
  if (!playback) return null;
  const wrap = el("div", "playback-progress");
  if (playback.watched) {
    wrap.append(el("span", "watched-badge", "Visto"));
    return wrap;
  }
  if (!(playback.duration > 0) || !(playback.position > 0)) return null;
  const pct = Math.min(100, Math.round((playback.position / playback.duration) * 100));
  const fill = el("div", "playback-fill");
  fill.style.width = `${pct}%`;
  const bar = el("div", "playback-bar");
  bar.append(fill);
  wrap.append(bar, el("span", "playback-time", `${formatTime(playback.position)} / ${formatTime(playback.duration)}`));
  return wrap;
}

// One card of the "Continuar viendo" row: thumbnail, title, channel and
// progress; the whole card opens the built-in player.
function continueCard(item) {
  const card = el("a", "video-card continue-card");
  card.setAttribute("href", `#watch/${item.jobId}`);
  card.setAttribute("aria-label", `Continuar viendo: ${item.title ?? item.videoId}`);

  const media = el("span", "continue-thumb");
  media.append(thumbNode(ytThumbUrl(item.videoId)));
  card.append(media);

  card.append(el("span", "continue-title", item.title ?? item.videoId));
  card.append(el("span", "meta", item.channelTitle ?? "Canal desconocido"));

  const indicator = playbackIndicator(item);
  if (indicator) card.append(indicator);
  return card;
}

function stopWatchSaveTimer() {
  if (watchSaveTimer !== null) {
    clearInterval(watchSaveTimer);
    watchSaveTimer = null;
  }
}

function startWatchSaveTimer() {
  if (watchSaveTimer === null) {
    watchSaveTimer = setInterval(() => reportWatchProgress(), SAVE_INTERVAL_MS);
  }
}

// Best-effort progress report: transient failures are skipped and the next
// tick (or the next pause) sends fresher data anyway.
function reportWatchProgress({ ended = false, keepalive = false } = {}) {
  const id = watchJobId;
  if (id === null) return;
  const duration = watchVideo.duration;
  if (!Number.isFinite(duration) || duration <= 0) return; // no metadata yet
  const payload = { position: watchVideo.currentTime, duration };
  if (ended) payload.ended = true;
  api(`/api/jobs/${id}/playback`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    ...(keepalive ? { keepalive: true } : {}),
  }).catch(() => {});
}

// ------------------------------------------------------------ watch details

// Reset both detail sections: they start hidden and are rebuilt only from the
// job's `details` payload.
function resetWatchDetails() {
  watchChapterEntries = [];
  watchChapterIndex = -1;
  watchChapters.hidden = true;
  watchChaptersList.replaceChildren();
  watchDescription.hidden = true;
  watchDescription.classList.remove("is-expanded");
  watchDescriptionText.replaceChildren();
  watchDescriptionToggle.hidden = true;
  watchDescriptionToggle.setAttribute("aria-expanded", "false");
  watchDescriptionToggle.textContent = "Mostrar más";
}

// Each chapter is a button showing its timestamp and title; a click seeks to
// the chapter start and plays.
function renderWatchChapters(chapters) {
  watchChapterEntries = [];
  watchChapterIndex = -1;
  watchChaptersList.replaceChildren();
  if (!Array.isArray(chapters) || chapters.length === 0) {
    watchChapters.hidden = true;
    return;
  }
  for (const chapter of chapters) {
    if (!chapter || typeof chapter.start !== "number" || !Number.isFinite(chapter.start)) continue;
    const label = formatTime(chapter.start);
    const title = typeof chapter.title === "string" ? chapter.title : "";
    const button = el("button", "watch-chapter-button");
    button.type = "button";
    button.append(
      el("span", "watch-chapter-time", label),
      el("span", "watch-chapter-title", title),
    );
    button.setAttribute("aria-label", `${label}: ${title}`);
    button.addEventListener("click", () => {
      watchVideo.currentTime = chapter.start;
      watchVideo.play().catch(() => {});
    });
    const item = el("li", "watch-chapter-item");
    item.append(button);
    watchChaptersList.append(item);
    watchChapterEntries.push({ start: chapter.start });
  }
  if (watchChapterEntries.length === 0) {
    watchChapters.hidden = true;
  } else {
    watchChapters.hidden = false;
    updateWatchChapterHighlight(); // highlight the opening chapter before playback
  }
}

// Build the description as text nodes, safe http(s) links and seek buttons.
// The description is untrusted, so it never touches innerHTML.
function renderWatchDescription(description) {
  watchDescriptionText.replaceChildren();
  watchDescriptionToggle.hidden = true;
  if (typeof description !== "string" || description.trim() === "") {
    watchDescription.hidden = true;
    return;
  }
  watchDescription.hidden = false;
  const segments = globalThis.WatchText.splitDescription(description);
  for (const segment of segments) {
    if (segment.type === "text") {
      watchDescriptionText.append(document.createTextNode(segment.value));
    } else if (segment.type === "link") {
      const link = el("a", "watch-description-link", segment.value);
      link.setAttribute("href", segment.href);
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      watchDescriptionText.append(link);
    } else if (segment.type === "time") {
      const button = el("button", "watch-timestamp", segment.value);
      button.type = "button";
      button.addEventListener("click", () => {
        watchVideo.currentTime = segment.seconds;
        watchVideo.play().catch(() => {});
      });
      watchDescriptionText.append(button);
    }
  }
  updateWatchDescriptionToggle();
}

// Show "Mostrar más" only when the collapsed text actually overflows.
function updateWatchDescriptionToggle() {
  watchDescriptionText.style.setProperty("--watch-description-lines", String(DESCRIPTION_COLLAPSED_LINES));
  const overflows = watchDescriptionText.scrollHeight > watchDescriptionText.clientHeight;
  watchDescriptionToggle.hidden = !overflows;
}

function renderWatchDetails(details) {
  if (!details) return; // both sections stay hidden (the reset state)
  renderWatchChapters(details.chapters);
  renderWatchDescription(details.description);
}

// Keep the current chapter highlighted; write to the DOM only when the index
// actually changes so timeupdate does not thrash the layout.
function updateWatchChapterHighlight() {
  const index = globalThis.WatchText.currentChapterIndex(watchChapterEntries, watchVideo.currentTime);
  if (index === watchChapterIndex) return;
  watchChapterIndex = index;
  const buttons = watchChaptersList.querySelectorAll(".watch-chapter-button");
  buttons.forEach((button, i) => {
    if (i === index) button.setAttribute("aria-current", "true");
    else button.removeAttribute("aria-current");
  });
}

watchVideo.addEventListener("timeupdate", updateWatchChapterHighlight);

// "Mostrar más" / "Mostrar menos" flips the collapsed clamp on the description.
watchDescriptionToggle.addEventListener("click", () => {
  const expanded = watchDescription.classList.toggle("is-expanded");
  watchDescriptionToggle.setAttribute("aria-expanded", String(expanded));
  watchDescriptionToggle.textContent = expanded ? "Mostrar menos" : "Mostrar más";
});

async function openWatch(jobId) {
  watchJobId = jobId;
  stopWatchSaveTimer();
  clearMessage(watchMessage);
  watchTitle.textContent = "";
  watchChannel.textContent = "";
  watchTags.replaceChildren();
  watchComment.textContent = "";
  resetWatchDetails();
  watchResumeAt = 0;
  try {
    const { job } = await api(`/api/jobs/${jobId}`);
    if (watchJobId !== jobId) return; // the viewer moved on while loading
    watchTitle.textContent = job.title ?? job.videoId;
    watchChannel.textContent = job.channelTitle ?? "Canal desconocido";
    watchTags.replaceChildren(...(job.saved ? job.saved.tags.map((tag) => el("span", "tag", tag)) : []));
    watchComment.textContent = job.saved?.comment ?? "";
    renderWatchDetails(job.details);
    if (!job.fileExists) {
      showMessage(watchMessage, "El archivo ya no existe", "error");
      return;
    }
    watchResumeAt = job.resumeAt;
    watchVideo.src = `/api/jobs/${jobId}/media`;
  } catch (err) {
    if (watchJobId !== jobId) return;
    showMessage(watchMessage, err.message, "error");
  }
}

function closeWatch() {
  if (watchJobId === null) return;
  stopWatchSaveTimer();
  // The video element still carries the media: save the exact position.
  reportWatchProgress({ keepalive: true });
  watchJobId = null;
  watchResumeAt = 0;
  watchVideo.pause();
  watchVideo.removeAttribute("src");
  watchVideo.load();
}

watchVideo.addEventListener("play", startWatchSaveTimer);

watchVideo.addEventListener("pause", () => {
  stopWatchSaveTimer();
  if (watchJobId !== null) reportWatchProgress();
});

watchVideo.addEventListener("ended", () => {
  stopWatchSaveTimer();
  reportWatchProgress({ ended: true });
});

// The metadata carries the duration; seek back to the stored position once.
watchVideo.addEventListener("loadedmetadata", () => {
  if (watchResumeAt > 0) watchVideo.currentTime = watchResumeAt;
});

// A missing or unreadable file surfaces as a media error on the <video>.
watchVideo.addEventListener("error", () => {
  if (watchJobId !== null) showMessage(watchMessage, "El archivo ya no existe", "error");
});

// The tab is going away: keepalive lets the PUT outlive the page.
window.addEventListener("pagehide", () => {
  if (watchJobId !== null) reportWatchProgress({ keepalive: true });
});

// ---------------------------------------------------------------- channels

const channelList = document.getElementById("channel-list");
const channelsMessage = document.getElementById("channels-message");
const channelsEmpty = document.getElementById("channels-empty");

// "Videos per channel" preference (3 / 6 / 9), remembered per browser.
const PER_CHANNEL_KEY = "miyutu.videosPerChannel";
const PER_CHANNEL_CHOICES = ["3", "6", "9"];

function readPerChannel() {
  try {
    const stored = localStorage.getItem(PER_CHANNEL_KEY);
    if (PER_CHANNEL_CHOICES.includes(stored)) return stored;
  } catch {
    // Storage unavailable (private mode, blocked): fall back to the default.
  }
  return "3";
}

function writePerChannel(value) {
  try {
    localStorage.setItem(PER_CHANNEL_KEY, value);
  } catch {
    // Not persisted; the choice still applies to this page.
  }
}

const perChannelRadios = document.querySelectorAll('input[name="videos-per-channel"]');
const initialPerChannel = readPerChannel();
for (const radio of perChannelRadios) {
  radio.checked = radio.value === initialPerChannel;
  radio.addEventListener("change", () => {
    writePerChannel(radio.value);
    loadChannels().catch(() => {});
  });
}

function perChannelCount() {
  const checked = document.querySelector('input[name="videos-per-channel"]:checked');
  return Number.parseInt(checked ? checked.value : "3", 10);
}

const reloadChannels = () => loadChannels().catch(() => {});

function miniVideo(video, job) {
  const item = el("article", "video-card mini-video");

  const link = el("a", "mini-thumb");
  link.href = ytWatchUrl(video.id);
  link.target = "_blank";
  link.rel = "noreferrer";
  link.append(thumbNode(video.thumbnailUrl));
  link.append(el("span", "mini-title", video.title));
  item.append(link);

  item.append(el("p", "meta", timeAgo(video.publishedAt)));
  item.append(downloadButton(video, job, { onChange: reloadChannels, messageNode: channelsMessage }));
  return item;
}

function channelRow(channel, videos, jobByVideo) {
  const row = el("article", "channel channel-card" + (channel.active ? "" : " is-paused"));

  const head = el("header", "channel-head");
  const link = el("a", "channel-link");
  link.href = ytChannelUrl(channel.id);
  link.target = "_blank";
  link.rel = "noreferrer";
  link.append(thumbNode(channel.thumbnailUrl, "avatar"));
  link.append(el("span", "channel-title", channel.title));
  head.append(link);

  const actions = el("div", "channel-actions");

  const toggle = el("button", "btn btn-quiet", channel.active ? "Pausar" : "Reanudar");
  toggle.type = "button";
  toggle.addEventListener("click", async () => {
    toggle.disabled = true;
    try {
      await api(`/api/channels/${encodeURIComponent(channel.id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ active: !channel.active }),
      });
      reloadChannels();
    } catch (err) {
      showMessage(channelsMessage, err.message, "error");
      toggle.disabled = false;
    }
  });
  actions.append(toggle);

  // Inline two-step confirmation: the first click arms the button for 4 s,
  // a second click within that window removes the channel.
  const remove = el("button", "btn btn-danger", "Quitar");
  remove.type = "button";
  remove.setAttribute("aria-label", `Quitar el canal ${channel.title}`);
  const hint = el("span", "confirm-hint");
  hint.setAttribute("role", "status");
  let disarmTimer = null;
  const disarm = () => {
    clearTimeout(disarmTimer);
    disarmTimer = null;
    remove.classList.remove("is-confirming");
    remove.textContent = "Quitar";
    remove.setAttribute("aria-label", `Quitar el canal ${channel.title}`);
    hint.textContent = "";
  };
  remove.addEventListener("click", async () => {
    if (isInert(remove)) return;
    if (disarmTimer === null) {
      remove.classList.add("is-confirming");
      remove.textContent = "Confirmar";
      remove.setAttribute("aria-label", `Confirmar: quitar el canal ${channel.title} y sus videos`);
      hint.textContent = "Se quitarán sus videos";
      disarmTimer = setTimeout(disarm, 4000);
      return;
    }
    clearTimeout(disarmTimer);
    setInert(remove, true);
    try {
      await api(`/api/channels/${encodeURIComponent(channel.id)}`, { method: "DELETE" });
      reloadChannels();
    } catch (err) {
      disarm();
      showMessage(channelsMessage, err.message, "error");
      setInert(remove, false);
    }
  });
  remove.addEventListener("blur", () => { if (disarmTimer !== null) disarm(); });
  actions.append(hint);
  actions.append(remove);
  head.append(actions);
  row.append(head);

  const info = el("div", "channel-info");
  if (!channel.active) info.append(el("span", "tag", "En pausa"));
  if (channel.lastError) info.append(el("span", "channel-error", `Último error: ${translateError(channel.lastError)}`));
  if (channel.lastPolledAt) info.append(el("span", "channel-polled", `Revisado ${timeAgo(channel.lastPolledAt)}`));
  row.append(info);

  if (videos.length > 0) {
    const grid = el("div", "channel-videos");
    grid.append(...videos.map((video) => miniVideo(video, jobByVideo.get(video.id))));
    row.append(grid);
  } else {
    row.append(el("p", "channel-novideos", "Sin videos en los últimos 90 días."));
  }
  return row;
}

async function loadChannels() {
  clearMessage(channelsMessage);
  setBusy(channelList, true);
  try {
    // One videos call for all channels, grouped client-side (newest first).
    const [channels, videos, jobs] = await Promise.all([
      api("/api/channels"),
      api("/api/videos?days=90&sort=newest"),
      api("/api/jobs"),
    ]);
    const limit = perChannelCount();
    const byChannel = new Map();
    for (const video of videos) {
      const list = byChannel.get(video.channelId) ?? [];
      if (list.length < limit) list.push(video);
      byChannel.set(video.channelId, list);
    }
    const jobByVideo = new Map(jobs.map((job) => [job.videoId, job]));
    channelList.replaceChildren(...channels.map((channel) => channelRow(channel, byChannel.get(channel.id) ?? [], jobByVideo)));
    channelsEmpty.hidden = channels.length > 0;
    if (activeView === "channels") {
      renderedVideos = new Map([...byChannel.values()].flat().map((video) => [video.id, video]));
      syncJobsPoll(jobs);
    }
  } catch (err) {
    channelsEmpty.hidden = true;
    channelList.replaceChildren();
    showMessage(channelsMessage, err.message, "error");
  } finally {
    setBusy(channelList, false);
  }
}

document.getElementById("add-channel-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  clearMessage(channelsMessage);
  const input = document.getElementById("add-channel-url");
  try {
    await postJson("/api/channels", { url: input.value.trim() });
    input.value = "";
    reloadChannels();
  } catch (err) {
    showMessage(channelsMessage, err.message, "error");
  }
});

function importSummary(added, skipped) {
  const addedText = added === 1 ? "Se importó 1 canal" : `Se importaron ${added} canales`;
  const skippedText = skipped === 1 ? "1 ya estaba registrado" : `${skipped} ya estaban registrados`;
  return `${addedText}; ${skippedText}.`;
}

const takeoutFile = document.getElementById("takeout-file");
const takeoutFileName = document.getElementById("takeout-file-name");
const importButton = document.getElementById("import-btn");

takeoutFile.addEventListener("change", () => {
  const file = takeoutFile.files[0];
  takeoutFileName.textContent = file ? file.name : "CSV de Takeout";
  importButton.disabled = !file;
});

document.getElementById("import-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  clearMessage(channelsMessage);
  const file = takeoutFile.files[0];
  if (!file) return;
  importButton.disabled = true;
  try {
    const csv = await file.text();
    const result = await api("/api/channels/import", {
      method: "POST",
      headers: { "content-type": "text/csv" },
      body: csv,
    });
    showMessage(channelsMessage, importSummary(result.added, result.skipped));
    reloadChannels();
  } catch (err) {
    showMessage(channelsMessage, err.message, "error");
  } finally {
    importButton.disabled = false;
  }
});

// ---------------------------------------------------------------- suggestions

// Temas + videos propuestos por miYutu a partir de las etiquetas del dueño.
// Los temas activos buscan en YouTube con yt-dlp en el servicio; esta vista
// solo muestra lo que devuelve /api/topics y /api/suggestions.
const suggestionsMessage = document.getElementById("suggestions-message");
const suggestionsEmpty = document.getElementById("suggestions-empty");
const suggestedGroups = document.getElementById("suggestion-groups");
const proposedTopicsPanel = document.getElementById("proposed-topics");
const activeTopicsPanel = document.getElementById("active-topics");

// The Agregar tema submit button and the empty-state copy are built here, so
// every visible string of the view is owned by this file.
const addTopicForm = document.getElementById("add-topic-form");
const addTopicButton = el("button", "btn btn-primary", "Agregar tema");
addTopicButton.type = "submit";
addTopicForm.append(addTopicButton);
suggestionsEmpty.textContent = "Aún no tienes temas activos. Activa uno de los propuestos o escribe el tuyo.";

async function patchTopic(id, patch) {
  await api(`/api/topics/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  });
  loadSuggestions().catch(() => {});
}

// Chip de un tema propuesto: Activar lo enciende, Descartar lo apaga para
// siempre (una propuesta descartada no se vuelve a proponer).
function proposedChip(topic) {
  const chip = el("span", "topic-chip");
  chip.append(el("span", "topic-name", topic.query));

  const activate = el("button", "btn btn-quiet", "Activar");
  activate.type = "button";
  activate.setAttribute("aria-label", `Activar el tema ${topic.query}`);
  activate.addEventListener("click", async () => {
    if (isInert(activate)) return;
    setInert(activate, true);
    try {
      await patchTopic(topic.id, { status: "active" });
    } catch (err) {
      showMessage(suggestionsMessage, err.message, "error");
      setInert(activate, false);
    }
  });
  chip.append(activate);

  const dismiss = el("button", "btn btn-quiet", "Descartar");
  dismiss.type = "button";
  dismiss.setAttribute("aria-label", `Descartar el tema ${topic.query}`);
  dismiss.addEventListener("click", async () => {
    if (isInert(dismiss)) return;
    setInert(dismiss, true);
    try {
      await patchTopic(topic.id, { status: "dismissed" });
    } catch (err) {
      showMessage(suggestionsMessage, err.message, "error");
      setInert(dismiss, false);
    }
  });
  chip.append(dismiss);
  return chip;
}

// Chip de un tema activo: Editar abre un renombrado en línea y Apagar lo
// deja en "proposed" (se puede reactivar desde Temas propuestos).
function activeChip(topic) {
  const chip = el("span", "topic-chip");
  const name = el("span", "topic-name", topic.query);
  chip.append(name);

  if (topic.lastError) {
    const warn = el("span", "topic-warning", "⚠");
    warn.setAttribute("title", topic.lastError);
    warn.setAttribute("aria-label", `El tema registró un error: ${topic.lastError}`);
    chip.append(warn);
  }

  const edit = el("button", "btn btn-quiet", "Editar");
  edit.type = "button";
  edit.setAttribute("aria-label", `Renombrar el tema ${topic.query}`);
  const startRename = () => {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "topic-rename";
    input.value = topic.query;
    input.maxLength = 100;
    input.setAttribute("aria-label", `Nuevo nombre del tema ${topic.query}`);
    let closed = false;
    const finish = (save) => {
      if (closed) return;
      closed = true;
      const value = input.value.trim();
      chip.replaceChild(name, input);
      if (save && value && value !== topic.query) {
        patchTopic(topic.id, { query: value }).catch((err) => {
          showMessage(suggestionsMessage, err.message, "error");
        });
      }
    };
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        finish(true);
      }
      if (event.key === "Escape") finish(false);
    });
    input.addEventListener("blur", () => finish(true));
    chip.replaceChild(input, name);
    input.focus();
    input.select();
  };
  edit.addEventListener("click", startRename);
  chip.append(edit);

  const off = el("button", "btn btn-quiet", "Apagar");
  off.type = "button";
  off.setAttribute("aria-label", `Apagar el tema ${topic.query}`);
  off.addEventListener("click", async () => {
    if (isInert(off)) return;
    setInert(off, true);
    try {
      await patchTopic(topic.id, { status: "proposed" });
    } catch (err) {
      showMessage(suggestionsMessage, err.message, "error");
      setInert(off, false);
    }
  });
  chip.append(off);
  return chip;
}

// Una tarjeta de video sugerido: miniatura, título, canal, duración y vistas,
// con Descargar, Seguir canal (solo con canal conocido) y Descartar.
function suggestionCard(item) {
  const card = el("article", "video-card suggestion-card");

  const link = el("a", "thumb suggestion-thumb");
  link.href = ytWatchUrl(item.videoId);
  link.target = "_blank";
  link.rel = "noreferrer";
  link.tabIndex = -1;
  link.setAttribute("aria-hidden", "true");
  link.append(thumbNode(ytThumbUrl(item.videoId)));
  card.append(link);

  const body = el("div", "card-body");
  const title = el("a", "title", item.title);
  title.href = ytWatchUrl(item.videoId);
  title.target = "_blank";
  title.rel = "noreferrer";
  body.append(title);

  const parts = [];
  if (item.publishedAt) parts.push(timeAgo(item.publishedAt));
  if (item.channelTitle) parts.push(item.channelTitle);
  if (item.duration !== null && item.duration !== undefined) parts.push(formatTime(item.duration));
  if (item.viewCount !== null && item.viewCount !== undefined) parts.push(formatViews(item.viewCount));
  if (parts.length > 0) body.append(metaLine("meta", parts, false));

  const actions = el("div", "suggestion-actions");

  const download = el("button", "btn btn-download", "Descargar");
  download.type = "button";
  download.setAttribute("aria-label", `Descargar: ${item.title}`);
  download.addEventListener("click", async () => {
    if (isInert(download)) return;
    setInert(download, true);
    try {
      await postJson("/api/jobs", { url: ytWatchUrl(item.videoId), source: "suggestion" });
      removeSuggestionCard(card);
    } catch (err) {
      showMessage(suggestionsMessage, err.message, "error");
      setInert(download, false);
    }
  });
  actions.append(download);

  if (item.channelId) {
    const follow = el("button", "btn btn-quiet", "Seguir canal");
    follow.type = "button";
    follow.setAttribute("aria-label", `Seguir canal: ${item.channelTitle ?? item.channelId}`);
    follow.addEventListener("click", async () => {
      if (isInert(follow)) return;
      setInert(follow, true);
      try {
        await postJson("/api/channels", { url: ytChannelUrl(item.channelId) });
        loadSuggestions().catch(() => {});
      } catch (err) {
        showMessage(suggestionsMessage, err.message, "error");
        setInert(follow, false);
      }
    });
    actions.append(follow);
  }

  const discard = el("button", "btn btn-danger", "Descartar");
  discard.type = "button";
  discard.setAttribute("aria-label", `Descartar: ${item.title}`);
  discard.addEventListener("click", async () => {
    if (isInert(discard)) return;
    setInert(discard, true);
    try {
      await postJson(`/api/suggestions/${encodeURIComponent(item.videoId)}/dismiss`, {});
      removeSuggestionCard(card);
    } catch (err) {
      showMessage(suggestionsMessage, err.message, "error");
      setInert(discard, false);
    }
  });
  actions.append(discard);

  body.append(actions);
  card.append(body);
  return card;
}

// Removing the last card of a topic leaves an explicit empty state instead of a bare heading.
function removeSuggestionCard(card) {
  const grid = card.parentElement;
  card.remove();
  if (grid && grid.children.length === 0) {
    grid.append(el("p", "group-empty", "No hay más sugerencias por ahora."));
  }
}

function renderSuggestionGroups(groups) {
  suggestedGroups.replaceChildren(...groups.map(({ topic, items }) => {
    // The home feed group is the default "Para ti"; the rest are the owner's topics.
    const isFeed = topic.origin === "feed";
    const heading = isFeed ? "Para ti" : topic.query;
    const section = el("section", "suggestion-group");
    section.setAttribute("aria-label", isFeed ? "Sugerencias de tu inicio de YouTube" : `Sugerencias para ${topic.query}`);
    section.append(el("h3", "suggestion-heading", heading));
    const grid = el("div", "suggestion-grid");
    if (items.length === 0 && isFeed && topic.lastError) {
      grid.append(el("p", "group-empty", `No se pudo leer tu inicio de YouTube: ${translateError(topic.lastError)}`));
    } else if (items.length === 0 && isFeed) {
      grid.append(el("p", "group-empty", topic.lastSearchedAt ? "No hay más sugerencias de tu inicio por ahora." : "Leyendo tu inicio de YouTube…"));
    } else if (items.length === 0) {
      // The scheduler may not have run for this topic yet.
      grid.append(el("p", "group-empty", "Buscando videos para este tema…"));
    } else {
      grid.append(...items.map(suggestionCard));
    }
    section.append(grid);
    return section;
  }));
}

// Each topic panel (proposed / active) renders its own heading and chip row,
// so the panel stays hidden until there is something to show.
function renderTopicPanel(panel, heading, chips) {
  const row = el("div", "topic-chips");
  row.append(...chips);
  panel.replaceChildren(el("h3", "topics-heading", heading), row);
}

async function loadSuggestions() {
  clearMessage(suggestionsMessage);
  setBusy(suggestedGroups, true);
  try {
    const [{ topics }, { groups }] = await Promise.all([
      api("/api/topics"),
      api("/api/suggestions"),
    ]);
    const proposed = topics.filter((topic) => topic.status === "proposed");
    const active = topics.filter((topic) => topic.status === "active");
    renderTopicPanel(proposedTopicsPanel, "Temas propuestos", proposed.map(proposedChip));
    renderTopicPanel(activeTopicsPanel, "Temas activos", active.map(activeChip));
    proposedTopicsPanel.hidden = proposed.length === 0;
    activeTopicsPanel.hidden = active.length === 0;
    renderSuggestionGroups(groups);
    suggestionsEmpty.hidden = active.length > 0;
  } catch (err) {
    suggestedGroups.replaceChildren();
    proposedTopicsPanel.hidden = true;
    activeTopicsPanel.hidden = true;
    suggestionsEmpty.hidden = true;
    showMessage(suggestionsMessage, err.message, "error");
  } finally {
    setBusy(suggestedGroups, false);
  }
}

addTopicForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = document.getElementById("add-topic-query");
  clearMessage(suggestionsMessage);
  try {
    await postJson("/api/topics", { query: input.value });
    input.value = "";
    loadSuggestions().catch(() => {});
    showMessage(suggestionsMessage, "Tema agregado.");
  } catch (err) {
    showMessage(suggestionsMessage, err.message, "error");
  }
});

// ---------------------------------------------------------------- settings

const settingsForm = document.getElementById("settings-form");
const settingsMessage = document.getElementById("settings-message");

async function loadSettings() {
  clearMessage(settingsMessage);
  try {
    const settings = await api("/api/settings");
    document.getElementById("set-library-root").value = settings.libraryRoot ?? "";
    document.getElementById("set-poll-minutes").value = String(settings.pollIntervalMinutes);
    document.getElementById("set-threshold").value = String(settings.featuredThreshold);
    document.getElementById("set-inbox-url").value = settings.inboxPlaylistUrl ?? "";
    document.getElementById("set-max-height").value = String(settings.maxHeight);
    document.getElementById("set-cookies-browser").value = settings.cookiesBrowser;
    document.getElementById("set-mark-watched").checked = settings.markWatched === true;
  } catch (err) {
    showMessage(settingsMessage, err.message, "error");
  }
}

settingsForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearMessage(settingsMessage);

  const libraryRoot = document.getElementById("set-library-root").value.trim();
  const inboxUrl = document.getElementById("set-inbox-url").value.trim();
  const payload = {
    libraryRoot: libraryRoot === "" ? null : libraryRoot,
    pollIntervalMinutes: Number.parseInt(document.getElementById("set-poll-minutes").value, 10),
    featuredThreshold: Number.parseFloat(document.getElementById("set-threshold").value),
    inboxPlaylistUrl: inboxUrl === "" ? null : inboxUrl,
    maxHeight: Number.parseInt(document.getElementById("set-max-height").value, 10),
    cookiesBrowser: document.getElementById("set-cookies-browser").value,
    markWatched: document.getElementById("set-mark-watched").checked,
  };

  try {
    await api("/api/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    showMessage(settingsMessage, "Ajustes guardados.");
  } catch (err) {
    showMessage(settingsMessage, err.message, "error");
  }
});

// ---------------------------------------------------------------- boot

showView(currentHashView());
