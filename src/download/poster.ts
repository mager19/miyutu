import { mkdir } from "node:fs/promises";
import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function writePosterIfMissing(channelDir: string, imageUrl: string): Promise<void> {
  const outPath = join(channelDir, "poster.jpg");
  try {
    await stat(outPath);
    return;
  } catch {
    // file does not exist; proceed to download
  }

  await mkdir(channelDir, { recursive: true });

  const res = await fetch(imageUrl);
  if (!res.ok) {
    throw new Error(`failed to download poster: HTTP ${res.status}`);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  await writeFile(outPath, buffer);
}
