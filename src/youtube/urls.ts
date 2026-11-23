const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtube-nocookie.com",
]);

function parseUrl(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

export function parseVideoId(url: string): string | null {
  const parsed = parseUrl(url);
  if (!parsed) return null;
  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname.split("/").filter((s) => s !== "");
  if (host === "youtu.be") {
    return segments[0] ?? null;
  }
  if (!YOUTUBE_HOSTS.has(host)) return null;
  if (segments[0] === "watch") {
    const v = parsed.searchParams.get("v");
    return v !== null && v !== "" ? v : null;
  }
  if (segments[0] === "shorts" || segments[0] === "live" || segments[0] === "embed") {
    return segments[1] ?? null;
  }
  return null;
}

export function parsePlaylistId(url: string): string | null {
  const parsed = parseUrl(url);
  if (!parsed) return null;
  const list = parsed.searchParams.get("list");
  return list !== null && list !== "" ? list : null;
}

export type ChannelRef =
  | { kind: "id"; channelId: string }
  | { kind: "page"; url: string }
  | { kind: "video"; url: string };

export function parseChannelRef(url: string): ChannelRef | null {
  const parsed = parseUrl(url);
  if (!parsed) return null;
  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname.split("/").filter((s) => s !== "");
  const [first, second] = segments;
  if (YOUTUBE_HOSTS.has(host)) {
    if (first === "channel" && second !== undefined && second.startsWith("UC") && second.length > 2) {
      return { kind: "id", channelId: second };
    }
    if (first !== undefined && (first.startsWith("@") || first === "c" || first === "user")) {
      return { kind: "page", url };
    }
  }
  if (parseVideoId(url) !== null) {
    return { kind: "video", url };
  }
  return null;
}
