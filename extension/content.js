// "Send to miYutu" button next to the watch-page title.
// Classic content script (no imports): it only decides where the button goes;
// the background worker validates the URL and talks to the API.
const BUTTON_ID = "miyutu-send-button";
const TITLE_SELECTORS = ["ytd-watch-metadata #title h1", "ytd-watch-metadata h1", "h1.title"];
const RETRY_DELAY_MS = 400;
const MAX_RETRIES = 10;

let retries = 0;

function isWatchPage() {
  if (location.pathname === "/watch") {
    return (new URLSearchParams(location.search).get("v") ?? "") !== "";
  }
  return /^\/(shorts|live|embed)\//.test(location.pathname);
}

function createButton() {
  const button = document.createElement("button");
  button.id = BUTTON_ID;
  button.type = "button";
  button.textContent = "Send to miYutu";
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
  button.addEventListener("click", () => {
    chrome.runtime
      .sendMessage({ type: "miyutu-send", url: location.href })
      .catch(() => {}); // ignore: the notification carries the result
  });
  return button;
}

function inject() {
  if (!isWatchPage() || document.getElementById(BUTTON_ID) !== null) return;
  const title = TITLE_SELECTORS.map((s) => document.querySelector(s)).find(
    (el) => el !== null,
  );
  if (title === undefined) {
    if (retries < MAX_RETRIES) {
      retries += 1;
      setTimeout(inject, RETRY_DELAY_MS);
    }
    return;
  }
  retries = 0;
  title.insertAdjacentElement("afterend", createButton());
}

inject();
window.addEventListener("yt-navigate-finish", () => {
  retries = 0;
  inject();
});
