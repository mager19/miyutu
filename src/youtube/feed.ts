import { XMLParser } from "fast-xml-parser";

export type FetchText = (url: string) => Promise<string>;

export class HttpError extends Error {
  status: number;

  constructor(status: number, message?: string) {
    super(message ?? `HTTP ${status}`);
    this.name = "HttpError";
    this.status = status;
  }
}

export const FEED_USER_AGENT = "Mozilla/5.0 (Macintosh) miYutu";
export const FEED_TIMEOUT_MS = 15_000;

export const defaultFetchText: FetchText = async (url: string): Promise<string> => {
  const response = await fetch(url, {
    headers: { "User-Agent": FEED_USER_AGENT },
    signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new HttpError(response.status, `HTTP ${response.status} for ${url}`);
  }
  return response.text();
};

export type FeedEntry = {
  videoId: string;
  channelId: string;
  title: string;
  publishedAt: string;
  thumbnailUrl: string | null;
  views: number;
  isShort: boolean;
};

export class FeedParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FeedParseError";
  }
}

type XmlNode = Record<string, unknown>;

// parseTagValue: false keeps digits-only text ("00000000012", "007") as strings instead of
// corrupting video IDs and titles into numbers; htmlEntities decodes &#39;-style references.
const PARSER_OPTIONS = {
  ignoreAttributes: false,
  parseTagValue: false,
  htmlEntities: true,
};

function asArray(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function child(node: unknown, name: string): XmlNode | undefined {
  if (!node || typeof node !== "object") return undefined;
  const value = (node as XmlNode)[name];
  const first = asArray(value)[0];
  return first && typeof first === "object" ? (first as XmlNode) : undefined;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function attribute(node: unknown, name: string): string | undefined {
  if (!node || typeof node !== "object") return undefined;
  const value = (node as XmlNode)[`@_${name}`];
  return typeof value === "string" ? value : undefined;
}

function entryVideoId(entry: XmlNode): string | null {
  const direct = text(entry["yt:videoId"]);
  if (direct !== "") return direct;
  const id = text(entry["id"]); // fallback: "yt:video:<id>"
  const suffix = id.startsWith("yt:video:") ? id.slice("yt:video:".length) : "";
  return suffix !== "" ? suffix : null;
}

function entryChannelId(entry: XmlNode, feed: XmlNode): string {
  const direct = text(entry["yt:channelId"]);
  if (direct !== "") return direct;
  const feedId = text(feed["id"]); // fallback: "yt:channel:<id>"
  return feedId.startsWith("yt:channel:") ? feedId.slice("yt:channel:".length) : "";
}

function entryViews(entry: XmlNode): number {
  const stats = child(child(child(entry, "media:group"), "media:community"), "media:statistics");
  const raw = attribute(stats, "views");
  const views = raw === undefined ? Number.NaN : Number.parseInt(raw, 10);
  return Number.isFinite(views) ? views : 0;
}

function entryThumbnailUrl(entry: XmlNode): string | null {
  const thumbnail = child(child(entry, "media:group"), "media:thumbnail");
  return attribute(thumbnail, "url") ?? null;
}

function entryIsShort(entry: XmlNode): boolean {
  return asArray(entry["link"]).some((link) => {
    const href = attribute(link, "href");
    return href !== undefined && href.includes("/shorts/");
  });
}

export function parseFeed(xml: string): FeedEntry[] {
  let parsed: unknown;
  try {
    parsed = new XMLParser(PARSER_OPTIONS).parse(xml);
  } catch (cause) {
    throw new FeedParseError(`not parseable XML: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
  if (!parsed || typeof parsed !== "object" || !("feed" in parsed)) {
    throw new FeedParseError("XML is not an Atom feed");
  }
  const feedValue = (parsed as XmlNode)["feed"];
  if (!feedValue || typeof feedValue !== "object") {
    return []; // an (empty) <feed/> element: no entries
  }
  const feed = feedValue as XmlNode;
  const entries: FeedEntry[] = [];
  for (const entryValue of asArray(feed["entry"])) {
    if (!entryValue || typeof entryValue !== "object") continue;
    const entry = entryValue as XmlNode;
    const videoId = entryVideoId(entry);
    if (videoId === null) continue;
    entries.push({
      videoId,
      channelId: entryChannelId(entry, feed),
      title: text(entry["title"]),
      publishedAt: text(entry["published"]),
      thumbnailUrl: entryThumbnailUrl(entry),
      views: entryViews(entry),
      isShort: entryIsShort(entry),
    });
  }
  return entries;
}

export function channelFeedUrl(channelId: string): string {
  return `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`;
}

export function playlistFeedUrl(playlistId: string): string {
  return `https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(playlistId)}`;
}
