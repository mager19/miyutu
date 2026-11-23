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

// Channel root URL ("https://www.youtube.com/@handle", /channel/UC…, /c/…, /user/…)
// for any page of a channel, or null when the URL is not a channel URL.
// Mirrors the channel shapes accepted by src/youtube/urls.ts parseChannelRef.
export function channelRootUrl(url) {
  const parsed = parseUrl(url);
  if (!parsed || !YOUTUBE_HOSTS.has(parsed.hostname.toLowerCase())) return null;
  const [first, second] = parsed.pathname.split("/").filter((s) => s !== "");
  if (first === undefined) return null;
  if (first.startsWith("@") && first.length > 1) {
    return `https://www.youtube.com/${first}`;
  }
  if (first === "channel" && second !== undefined && second.startsWith("UC") && second.length > 2) {
    return `https://www.youtube.com/channel/${second}`;
  }
  if ((first === "c" || first === "user") && second !== undefined) {
    return `https://www.youtube.com/${first}/${second}`;
  }
  return null;
}

export function apiBase(port) {
  return `http://localhost:${port}`;
}
