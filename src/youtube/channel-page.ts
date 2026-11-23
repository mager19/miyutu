export class ChannelPageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChannelPageError";
  }
}

export type ChannelPage = { channelId: string; title: string; thumbnailUrl: string | null };

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decodeEntities(value: string): string {
  return value.replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (entity, code: string) => {
    try {
      if (code[0] === "#") {
        const numeric = code[1] === "x" || code[1] === "X"
          ? Number.parseInt(code.slice(2), 16)
          : Number.parseInt(code.slice(1), 10);
        return String.fromCodePoint(numeric);
      }
    } catch {
      return entity; // invalid code point: keep the reference as written
    }
    return NAMED_ENTITIES[code] ?? entity;
  });
}

function metaContent(html: string, property: string): string | null {
  const propertyRe = new RegExp(`(?:property|name)\\s*=\\s*["']${property}["']`, "i");
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = match[0];
    if (!propertyRe.test(tag)) continue;
    const content = /content\s*=\s*["']([^"']*)["']/i.exec(tag);
    if (content) return decodeEntities(content[1]);
  }
  return null;
}

function canonicalHref(html: string): string | null {
  for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = match[0];
    if (!/rel\s*=\s*["']canonical["']/i.test(tag)) continue;
    const href = /href\s*=\s*["']([^"']*)["']/i.exec(tag);
    if (href) return decodeEntities(href[1]);
  }
  return null;
}

function channelIdFromUrl(url: string): string | null {
  const match = /youtube\.com\/channel\/(UC[A-Za-z0-9_-]+)/i.exec(url);
  return match ? match[1] : null;
}

export function parseChannelPage(html: string): ChannelPage {
  const canonical = canonicalHref(html);
  const ogUrl = metaContent(html, "og:url");
  const channelId = (canonical !== null ? channelIdFromUrl(canonical) : null)
    ?? (ogUrl !== null ? channelIdFromUrl(ogUrl) : null);
  if (channelId === null) {
    throw new ChannelPageError("no channel id in canonical link or og:url");
  }
  return {
    channelId,
    title: metaContent(html, "og:title") ?? "",
    thumbnailUrl: metaContent(html, "og:image"),
  };
}
