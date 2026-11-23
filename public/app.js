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

async function api(path, options = {}) {
  const res = await fetch(path, options);
  const raw = await res.text();
  let body = null;
  if (raw) {
    try { body = JSON.parse(raw); } catch { body = raw; }
  }
  if (!res.ok) {
    const message = (body && typeof body === "object" && body.error) || `Request failed (${res.status})`;
    const err = new Error(message);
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

function showMessage(node, text) {
  node.textContent = text;
  node.hidden = false;
}

function clearMessage(node) {
  node.textContent = "";
  node.hidden = true;
}

function timeAgo(iso) {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "just now";
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} d ago`;
  const months = Math.floor(days / 30);
  return `${months} mo ago`;
}

// Thumbnail <img> only from an https:// URL; otherwise a neutral placeholder.
function thumbNode(raw, className) {
  const src = safeHttpsUrl(raw);
  if (!src) return el("span", className ? `${className} thumb-placeholder` : "thumb-placeholder");
  const img = document.createElement("img");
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

function formatViews(views) {
  if (views >= 1_000_000) return `${(views / 1_000_000).toFixed(1)}M views`;
  if (views >= 1_000) return `${(views / 1_000).toFixed(1)}k views`;
  return `${views} views`;
}

// ---------------------------------------------------------------- routing

const VIEWS = ["videos", "queue", "channels", "settings"];
let activeView = null;

function currentHashView() {
  const name = location.hash.replace(/^#/, "");
  return VIEWS.includes(name) ? name : "videos";
}

function showView(name) {
  activeView = name;
  for (const view of VIEWS) {
    document.getElementById(`view-${view}`).hidden = view !== name;
  }
  for (const tab of document.querySelectorAll("#tabs a")) {
    tab.classList.toggle("active", tab.dataset.view === name);
  }
  if (name === "videos") loadVideos().catch(() => {});
  if (name === "queue") {
    loadQueue().catch(() => {});
    startQueuePolling();
  } else {
    stopQueuePolling();
  }
  if (name === "channels") loadChannels().catch(() => {});
  if (name === "settings") loadSettings().catch(() => {});
}

window.addEventListener("hashchange", () => showView(currentHashView()));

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
const nowDownloading = document.getElementById("now-downloading");
const sideQueue = document.getElementById("side-queue");
const videosMessage = document.getElementById("videos-message");
const videosEmpty = document.getElementById("videos-empty");

async function loadChannelsSelect() {
  const channels = await api("/api/channels");
  const previous = filterChannel.value;
  const option = el("option", null, "All channels");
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
  if (ratio === null || ratio === undefined) return "—";
  return `${ratio}× usual`;
}

function downloadButton(video, job) {
  const button = el("button", "btn btn-download");
  const refresh = () => loadVideos().catch(() => {});
  if (!job) {
    button.textContent = "Download";
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await postJson("/api/jobs", { url: ytWatchUrl(video.id), source: "panel" });
        refresh();
      } catch (err) {
        showMessage(videosMessage, err.message);
        button.disabled = false;
      }
    });
    return button;
  }
  switch (job.status) {
    case "pending":
      button.textContent = "Queued";
      button.classList.add("is-queued");
      button.disabled = true;
      break;
    case "downloading":
      button.textContent = `Downloading ${Math.round(job.progress)}%`;
      button.classList.add("is-downloading");
      button.style.setProperty("--progress", `${Math.round(job.progress)}%`);
      button.disabled = true;
      break;
    case "done":
      button.textContent = "Downloaded";
      button.classList.add("is-done");
      button.disabled = true;
      break;
    case "failed":
      button.textContent = "Failed – retry";
      button.classList.add("is-failed");
      button.addEventListener("click", async () => {
        button.disabled = true;
        try {
          await postJson(`/api/jobs/${job.id}/retry`, {});
          refresh();
        } catch (err) {
          showMessage(videosMessage, err.message);
          button.disabled = false;
        }
      });
      break;
    default:
      button.textContent = job.status;
      button.disabled = true;
  }
  return button;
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
  const badge = el("span", "ratio-badge");
  badge.append(trendIcon(), el("span", null, ratioLabel(video.ratio)));
  link.append(badge);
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
  body.append(metaLine("meta", [video.channelTitle ?? "Unknown channel", formatViews(video.views)], video.isShort));

  const foot = el("div", "card-foot");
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
  overlay.append(metaLine("meta", [video.channelTitle ?? "Unknown channel", timeAgo(video.publishedAt), formatViews(video.views)], video.isShort));
  link.append(overlay);
  card.append(link);

  const foot = el("div", "tile-foot");
  foot.append(el("span", "ratio" + (video.featured ? " hot" : ""), ratioLabel(video.ratio)));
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
    row.append(bar, el("span", "now-pct", `${pct}%`));
    box.append(row);
    if (current.channelTitle) box.append(el("p", "meta", current.channelTitle));
    nowDownloading.replaceChildren(box);
  } else {
    nowDownloading.replaceChildren(el("p", "side-empty", "Nothing downloading."));
  }

  const waiting = jobs.filter((job) => job.status === "pending" || job.status === "failed").slice(0, 6);
  if (waiting.length === 0) {
    sideQueue.replaceChildren(el("li", "side-empty", "The queue is empty."));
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
    parts.push(job.status === "failed" ? "Failed" : `Added ${timeAgo(job.createdAt)}`);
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

    const [videos, jobs] = await Promise.all([
      api(`/api/videos?${params}`),
      api("/api/jobs"),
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
    renderSide(jobs, videosById);
  } catch (err) {
    videosEmpty.hidden = true;
    featuredBlock.hidden = true;
    latestBlock.hidden = true;
    featuredList.replaceChildren();
    videoList.replaceChildren();
    showMessage(videosMessage, err.message);
  }
}

const filterRadios = document.querySelectorAll('input[name="filter-days"], input[name="filter-sort"]');
for (const control of [filterChannel, ...filterRadios, filterFeatured, filterHideDownloaded, filterShorts]) {
  control.addEventListener("change", () => loadVideos().catch(() => {}));
}

document.getElementById("add-video-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  clearMessage(videosMessage);
  const input = document.getElementById("add-video-url");
  try {
    await postJson("/api/jobs", { url: input.value.trim(), source: "panel" });
    input.value = "";
    loadVideos().catch(() => {});
  } catch (err) {
    showMessage(videosMessage, err.message);
  }
});

document.getElementById("refresh-btn").addEventListener("click", async () => {
  const button = document.getElementById("refresh-btn");
  clearMessage(videosMessage);
  button.disabled = true;
  button.classList.add("is-busy");
  try {
    await postJson("/api/refresh", {});
    await loadVideos();
  } catch (err) {
    showMessage(videosMessage, err.message);
  } finally {
    button.disabled = false;
    button.classList.remove("is-busy");
  }
});

// ---------------------------------------------------------------- queue

const jobList = document.getElementById("job-list");
const queueBanner = document.getElementById("queue-banner");
const queueEmpty = document.getElementById("queue-empty");

function statusChip(status) {
  return el("span", `chip chip-${status}`, status);
}

function jobRow(job) {
  const row = el("article", `job job-${job.status}`);

  const media = el("span", "job-thumb");
  media.append(thumbNode(ytThumbUrl(job.videoId)));
  row.append(media);

  const head = el("div", "job-head");
  head.append(el("span", "job-title", job.title ?? job.videoId));
  head.append(statusChip(job.status));
  row.append(head);

  if (job.channelTitle) row.append(el("p", "job-channel", job.channelTitle));

  const bar = el("div", "progress");
  const fill = el("div", "progress-fill");
  fill.style.width = `${Math.round(job.progress)}%`;
  bar.append(fill);
  row.append(bar);

  if (job.error) row.append(el("pre", "job-error", job.error));

  if (job.status === "failed") {
    const button = el("button", "btn", "Retry");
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

  return row;
}

async function loadQueue() {
  try {
    const [jobs, status] = await Promise.all([api("/api/jobs"), api("/api/status")]);
    if (status.downloadsPaused !== null && status.downloadsPaused !== undefined) {
      queueBanner.textContent = `Downloads paused: ${status.downloadsPaused}`;
      queueBanner.hidden = false;
    } else {
      queueBanner.hidden = true;
    }
    jobList.replaceChildren(...jobs.map(jobRow));
    queueEmpty.hidden = jobs.length > 0;
  } catch {
    // Transient polling errors are silently ignored; the next tick retries.
  }
}

// Poll every 3 s while the queue tab is open and the tab is visible.
// The timer is created on entry and cleared on leave, not just skipped.
let queueTimer = null;

function startQueuePolling() {
  if (queueTimer === null) {
    queueTimer = setInterval(() => {
      if (document.visibilityState === "visible") {
        loadQueue();
      }
    }, 3000);
  }
}

function stopQueuePolling() {
  if (queueTimer !== null) {
    clearInterval(queueTimer);
    queueTimer = null;
  }
}

// ---------------------------------------------------------------- channels

const channelList = document.getElementById("channel-list");
const channelsMessage = document.getElementById("channels-message");
const channelsEmpty = document.getElementById("channels-empty");

function channelRow(channel) {
  const row = el("article", "channel" + (channel.active ? "" : " is-paused"));

  const link = el("a", "channel-link");
  link.href = ytChannelUrl(channel.id);
  link.target = "_blank";
  link.rel = "noreferrer";
  link.append(thumbNode(channel.thumbnailUrl, "avatar"));
  link.append(el("span", "channel-title", channel.title));
  row.append(link);

  const info = el("div", "channel-info");
  if (!channel.active) info.append(el("span", "tag", "Paused"));
  if (channel.lastError) info.append(el("span", "channel-error", `Last error: ${channel.lastError}`));
  if (channel.lastPolledAt) info.append(el("span", "channel-polled", `Last checked ${timeAgo(channel.lastPolledAt)}`));
  row.append(info);

  const actions = el("div", "channel-actions");

  const toggle = el("button", "btn btn-quiet", channel.active ? "Pause" : "Resume");
  toggle.addEventListener("click", async () => {
    toggle.disabled = true;
    try {
      await api(`/api/channels/${encodeURIComponent(channel.id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ active: !channel.active }),
      });
      loadChannels().catch(() => {});
    } catch (err) {
      showMessage(channelsMessage, err.message);
      toggle.disabled = false;
    }
  });
  actions.append(toggle);

  const remove = el("button", "btn btn-danger", "Remove");
  remove.addEventListener("click", async () => {
    if (!confirm(`Remove channel "${channel.title}" and its videos?`)) return;
    remove.disabled = true;
    try {
      await api(`/api/channels/${encodeURIComponent(channel.id)}`, { method: "DELETE" });
      loadChannels().catch(() => {});
    } catch (err) {
      showMessage(channelsMessage, err.message);
      remove.disabled = false;
    }
  });
  actions.append(remove);

  row.append(actions);
  return row;
}

async function loadChannels() {
  clearMessage(channelsMessage);
  try {
    const channels = await api("/api/channels");
    channelList.replaceChildren(...channels.map(channelRow));
    channelsEmpty.hidden = channels.length > 0;
  } catch (err) {
    channelsEmpty.hidden = true;
    channelList.replaceChildren();
    showMessage(channelsMessage, err.message);
  }
}

document.getElementById("add-channel-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  clearMessage(channelsMessage);
  const input = document.getElementById("add-channel-url");
  try {
    await postJson("/api/channels", { url: input.value.trim() });
    input.value = "";
    loadChannels().catch(() => {});
  } catch (err) {
    showMessage(channelsMessage, err.message);
  }
});

const takeoutFile = document.getElementById("takeout-file");
const takeoutFileName = document.getElementById("takeout-file-name");
const importButton = document.getElementById("import-btn");

takeoutFile.addEventListener("change", () => {
  const file = takeoutFile.files[0];
  takeoutFileName.textContent = file ? file.name : "Takeout CSV";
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
    showMessage(channelsMessage, `Imported ${result.added} channel(s), ${result.skipped} already tracked.`);
    loadChannels().catch(() => {});
  } catch (err) {
    showMessage(channelsMessage, err.message);
  } finally {
    importButton.disabled = false;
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
  } catch (err) {
    showMessage(settingsMessage, err.message);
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
  };

  try {
    await api("/api/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    showMessage(settingsMessage, "Settings saved.");
  } catch (err) {
    showMessage(settingsMessage, err.message);
  }
});

// ---------------------------------------------------------------- boot

showView(currentHashView());
