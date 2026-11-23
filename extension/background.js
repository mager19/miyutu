// MV3 service worker: context-menu item, notifications, and the POST to the
// local miYutu API (`POST /api/jobs` with { url, source: "extension" }).
import { apiBase, isYouTubeVideoUrl } from "./lib.js";

const DEFAULT_PORT = 8765;
const ICON_URL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAQUlEQVR42mNgQAJncAAGTHCGCECaahQ9pGnAKvEfFaDoIaiagIb/2ABODf9xAOppINlJ5HiacLDSPqbJSXwkJW8Ai4c2s3b89tUAAAAASUVORK5CYII=";
const MENU_LINK = "miyutu-send-link";
const MENU_PAGE = "miyutu-send-page";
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
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const url =
    info.menuItemId === MENU_PAGE ? (tab?.url ?? info.pageUrl) : (info.linkUrl ?? info.srcUrl);
  if (typeof url === "string" && isYouTubeVideoUrl(url)) {
    sendJob(url);
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (typeof message?.url !== "string") return false;
  if (!isYouTubeVideoUrl(message.url)) {
    sendResponse({ ok: false, error: "Not a YouTube video URL" });
    return false;
  }
  sendJob(message.url)
    .then(() => sendResponse({ ok: true }))
    .catch((err) => sendResponse({ ok: false, error: String(err) }));
  return true; // keep the channel open for the async response
});
