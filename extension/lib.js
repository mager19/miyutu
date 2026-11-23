// Shared helpers for the miYutu extension (ES module, no dependencies).

const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtube-nocookie.com",
]);

function parseUrl(url) {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

// Mirrors the accepted shapes of src/youtube/urls.ts parseVideoId.
export function isYouTubeVideoUrl(url) {
  const parsed = parseUrl(url);
  if (!parsed) return false;
  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname.split("/").filter((s) => s !== "");
  if (host === "youtu.be") {
    return segments[0] !== undefined;
  }
  if (!YOUTUBE_HOSTS.has(host)) return false;
  if (segments[0] === "watch") {
    const v = parsed.searchParams.get("v");
    return v !== null && v !== "";
  }
  if (segments[0] === "shorts" || segments[0] === "live" || segments[0] === "embed") {
    return segments[1] !== undefined;
  }
  return false;
}

export function apiBase(port) {
  return `http://localhost:${port}`;
}
