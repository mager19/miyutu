// In-page buttons on YouTube:
// - "Send to miYutu" next to the watch-page title (queues the video);
// - "Follow in miYutu" next to the Subscribe button on a channel page.
// Classic content script (no imports): it only decides where the buttons go;
// the background worker validates URLs and talks to the API.
const SEND_BUTTON_ID = "miyutu-send-button";
const FOLLOW_BUTTON_ID = "miyutu-follow-button";
const TITLE_SELECTORS = ["ytd-watch-metadata #title h1", "ytd-watch-metadata h1", "h1.title"];
// Channel header action rows, newest layout first; the last ones are fallbacks.
const CHANNEL_ACTION_SELECTORS = [
  "yt-page-header-renderer yt-flexible-actions-view-model",
  "#page-header yt-flexible-actions-view-model",
  "ytd-c4-tabbed-header-renderer #buttons",
  "#channel-header #buttons",
  "yt-page-header-renderer h1",
  "#page-header h1",
];
const RETRY_DELAY_MS = 400;
const MAX_RETRIES = 10;

let retries = 0;

function isWatchPage() {
  if (location.pathname === "/watch") {
    return (new URLSearchParams(location.search).get("v") ?? "") !== "";
  }
  return /^\/(shorts|live|embed)\//.test(location.pathname);
}

function isChannelPage() {
  return /^\/(@[^/]+|channel\/UC[^/]+|c\/[^/]+|user\/[^/]+)(\/|$)/.test(location.pathname);
}

function styledButton(id, label) {
  const button = document.createElement("button");
  button.id = id;
  button.type = "button";
  button.textContent = label;
  button.style.marginLeft = "12px";
  button.style.padding = "8px 16px";
  button.style.border = "none";
  button.style.borderRadius = "18px";
  button.style.backgroundColor = "#c00";
  button.style.color = "#fff";
  button.style.font = "inherit";
  button.style.fontSize = "14px";
  button.style.verticalAlign = "middle";
  button.style.cursor = "pointer";
  return button;
}

function createSendButton() {
  const button = styledButton(SEND_BUTTON_ID, "Send to miYutu");
  button.addEventListener("click", () => {
    chrome.runtime
      .sendMessage({ type: "miyutu-send", url: location.href })
      .catch(() => {}); // ignore: the notification carries the result
  });
  return button;
}

function createFollowButton() {
  const button = styledButton(FOLLOW_BUTTON_ID, "Follow in miYutu");
  button.addEventListener("click", () => {
    button.disabled = true;
    button.textContent = "Following…";
    chrome.runtime
      .sendMessage({ type: "miyutu-follow", url: location.href })
      .then((result) => {
        button.textContent = result?.ok ? "Following in miYutu" : "Follow in miYutu";
        button.disabled = Boolean(result?.ok);
        if (result?.ok) button.style.backgroundColor = "#2e7d32";
      })
      .catch(() => {
        button.textContent = "Follow in miYutu";
        button.disabled = false;
      });
  });
  return button;
}

function firstMatch(selectors) {
  return selectors.map((s) => document.querySelector(s)).find((el) => el !== null);
}

function removeStale() {
  // YouTube is a single-page app: drop buttons that belong to the previous page.
  if (!isWatchPage()) document.getElementById(SEND_BUTTON_ID)?.remove();
  if (!isChannelPage()) document.getElementById(FOLLOW_BUTTON_ID)?.remove();
}

function inject() {
  removeStale();
  let missing = false;

  if (isWatchPage() && document.getElementById(SEND_BUTTON_ID) === null) {
    const title = firstMatch(TITLE_SELECTORS);
    if (title === undefined) missing = true;
    else title.insertAdjacentElement("afterend", createSendButton());
  }

  if (isChannelPage() && document.getElementById(FOLLOW_BUTTON_ID) === null) {
    const anchor = firstMatch(CHANNEL_ACTION_SELECTORS);
    if (anchor === undefined) missing = true;
    else if (anchor.tagName === "H1") anchor.insertAdjacentElement("afterend", createFollowButton());
    else anchor.appendChild(createFollowButton());
  }

  if (missing && retries < MAX_RETRIES) {
    retries += 1;
    setTimeout(inject, RETRY_DELAY_MS);
    return;
  }
  retries = 0;
}

inject();
window.addEventListener("yt-navigate-finish", () => {
  // A follow button from another channel must not carry over its state.
  document.getElementById(FOLLOW_BUTTON_ID)?.remove();
  retries = 0;
  inject();
});
