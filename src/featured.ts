import type { VideoRow } from "./store/videos.ts";

const MS_PER_DAY = 86_400_000;
const MIN_AGE_DAYS = 0.25;

type Scored = { views: number; publishedAt: string };

function ageDays(video: Scored, now: Date): number {
  const published = new Date(video.publishedAt).getTime();
  const days = (now.getTime() - published) / MS_PER_DAY;
  return Math.max(days, MIN_AGE_DAYS);
}

function viewsPerDay(video: Scored, now: Date): number {
  return video.views / ageDays(video, now);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] as number;
  return ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

function roundToOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Ratio between a video's views per day and the median views per day of its
 * peers (other videos of the same channel). `null` when there are fewer than
 * three peers or when the peer median is zero.
 */
export function featuredRatio(video: Scored, peers: Scored[], now: Date): number | null {
  if (peers.length < 3) return null;
  const peerMedian = median(peers.map((peer) => viewsPerDay(peer, now)));
  if (peerMedian === 0) return null;
  return roundToOneDecimal(viewsPerDay(video, now) / peerMedian);
}

/**
 * Annotate each row with its ratio against the other videos of its channel
 * (drawn from `allChannelRows`) and whether it reaches `threshold`.
 */
export function withFeatured(
  rows: VideoRow[],
  allChannelRows: VideoRow[],
  threshold: number,
  now: Date,
): (VideoRow & { ratio: number | null; featured: boolean })[] {
  const byChannel = new Map<string, VideoRow[]>();
  for (const row of allChannelRows) {
    const group = byChannel.get(row.channelId);
    if (group === undefined) {
      byChannel.set(row.channelId, [row]);
    } else {
      group.push(row);
    }
  }

  return rows.map((row) => {
    const channelRows = byChannel.get(row.channelId) ?? [];
    const peers = channelRows.filter((candidate) => candidate.id !== row.id);
    const ratio = featuredRatio(row, peers, now);
    return { ...row, ratio, featured: ratio !== null && ratio >= threshold };
  });
}
