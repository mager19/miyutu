import type { FetchText } from "./feed.ts";

export type OEmbed = { title: string; authorName: string; authorUrl: string };

export function oembedUrl(videoUrl: string): string {
  return `https://www.youtube.com/oembed?url=${encodeURIComponent(videoUrl)}&format=json`;
}

export async function fetchOEmbed(fetchText: FetchText, videoUrl: string): Promise<OEmbed | null> {
  let body: string;
  try {
    body = await fetchText(oembedUrl(videoUrl));
  } catch {
    return null; // HTTP errors, network errors and timeouts all mean "no metadata"
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null; // not JSON
  }
  if (!parsed || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  const { title, author_name: authorName, author_url: authorUrl } = record;
  if (typeof title !== "string" || typeof authorName !== "string" || typeof authorUrl !== "string") {
    return null;
  }
  return { title, authorName, authorUrl };
}
