// Options page: stores the local API port in chrome.storage.sync.
const DEFAULT_PORT = 8765;

const form = document.getElementById("form");
const portInput = document.getElementById("port");
const status = document.getElementById("status");

document.getElementById("version").textContent = `miYutu extension v${chrome.runtime.getManifest().version}`;

chrome.storage.sync.get({ port: DEFAULT_PORT }).then((items) => {
  portInput.value = String(items.port);
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const port = Number.parseInt(portInput.value, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    status.textContent = "Port must be a number between 1 and 65535.";
    return;
  }
  await chrome.storage.sync.set({ port });
  status.textContent = `Saved. The extension will post to http://localhost:${port}.`;
});
