// MV3 service worker: context-menu items, notifications, and the calls to the
// local miYutu API (`POST /api/jobs` with { url, source: "extension" } for
// videos, `POST /api/channels` with { url } to follow a channel).
import { apiBase, channelRootUrl, isYouTubeVideoUrl } from "./lib.js";

const DEFAULT_PORT = 8765;
const ICON_URL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAQUlEQVR42mNgQAJncAAGTHCGCECaahQ9pGnAKvEfFaDoIaiagIb/2ABODf9xAOppINlJ5HiacLDSPqbJSXwkJW8Ai4c2s3b89tUAAAAASUVORK5CYII=";
const MENU_LINK = "miyutu-send-link";
const MENU_PAGE = "miyutu-send-page";
const MENU_CHANNEL_LINK = "miyutu-follow-channel-link";
const MENU_CHANNEL_PAGE = "miyutu-follow-channel-page";
const CHANNEL_URL_PATTERNS = [
  "https://www.youtube.com/@*",
  "https://www.youtube.com/channel/*",
  "https://www.youtube.com/c/*",
  "https://www.youtube.com/user/*",
];
const TARGET_URL_PATTERNS = [
  "https://www.youtube.com/watch*",
  "https://www.youtube.com/shorts/*",
  "https://youtu.be/*",
];

function notify(message) {
  chrome.notifications.create({
    type: "basic",
    iconUrl: ICON_URL,
    title: "miYutu",
    message,
  });
}

async function currentPort() {
  const items = await chrome.storage.sync.get({ port: DEFAULT_PORT });
  return items.port;
}

async function sendJob(url) {
  const base = apiBase(await currentPort());
  try {
    const response = await fetch(`${base}/api/jobs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, source: "extension" }),
    });
    if (response.status === 201) {
      const job = await response.json().catch(() => null);
      notify(`Added to miYutu: ${job?.title || url}`);
      return;
    }
    if (response.status === 200) {
      notify("Already in miYutu");
      return;
    }
    const body = await response.json().catch(() => null);
    notify(`miYutu: ${body?.error ?? `HTTP ${response.status}`}`);
  } catch {
    notify("miYutu is not running");
  }
}

// Follows a channel. Resolves to { ok, title?, error? } so the in-page button
// can show the outcome; the notification is always shown too.
async function followChannel(url) {
  const base = apiBase(await currentPort());
  try {
    const response = await fetch(`${base}/api/channels`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    });
    const body = await response.json().catch(() => null);
    if (response.ok) {
      const title = body?.title || url;
      notify(`Following in miYutu: ${title}`);
      return { ok: true, title };
    }
    const error = body?.error ?? `HTTP ${response.status}`;
    notify(`miYutu: ${error}`);
    return { ok: false, error };
  } catch {
    notify("miYutu is not running");
    return { ok: false, error: "miYutu is not running" };
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_LINK,
      title: "Send to miYutu",
      contexts: ["link", "video"],
      targetUrlPatterns: TARGET_URL_PATTERNS,
    });
    chrome.contextMenus.create({
      id: MENU_PAGE,
      title: "Send to miYutu",
      contexts: ["page"],
      documentUrlPatterns: ["https://www.youtube.com/watch*", "https://www.youtube.com/shorts/*"],
    });
    chrome.contextMenus.create({
      id: MENU_CHANNEL_LINK,
      title: "Follow channel in miYutu",
      contexts: ["link"],
      targetUrlPatterns: CHANNEL_URL_PATTERNS,
    });
    chrome.contextMenus.create({
      id: MENU_CHANNEL_PAGE,
      title: "Follow channel in miYutu",
      contexts: ["page"],
      documentUrlPatterns: CHANNEL_URL_PATTERNS,
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === MENU_CHANNEL_LINK || info.menuItemId === MENU_CHANNEL_PAGE) {
    const raw = info.menuItemId === MENU_CHANNEL_PAGE ? (tab?.url ?? info.pageUrl) : info.linkUrl;
    const root = typeof raw === "string" ? channelRootUrl(raw) : null;
    if (root !== null) followChannel(root);
    return;
  }
  const url =
    info.menuItemId === MENU_PAGE ? (tab?.url ?? info.pageUrl) : (info.linkUrl ?? info.srcUrl);
  if (typeof url === "string" && isYouTubeVideoUrl(url)) {
    sendJob(url);
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (typeof message?.url !== "string") return false;
  if (message.type === "miyutu-follow") {
    const root = channelRootUrl(message.url);
    if (root === null) {
      sendResponse({ ok: false, error: "Not a YouTube channel URL" });
      return false;
    }
    followChannel(root).then(sendResponse);
    return true; // async response
  }
  if (!isYouTubeVideoUrl(message.url)) {
    sendResponse({ ok: false, error: "Not a YouTube video URL" });
    return false;
  }
  sendJob(message.url)
    .then(() => sendResponse({ ok: true }))
    .catch((err) => sendResponse({ ok: false, error: String(err) }));
  return true; // keep the channel open for the async response
});
