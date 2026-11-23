# miYutu — Design

Date: 2026-11-23
Status: draft, pending owner approval

## Intent

miYutu is a personal, single-user tool that runs on the owner's Mac. It watches the YouTube channels the owner follows, surfaces new videos that are performing well, lets the owner pick which ones to download, and saves them into a folder that the owner's Plex server (on the same Mac) reads. Videos end up organized one folder per channel, in chronological order, so they can be watched later in Plex.

Why: the owner wants to keep up with their favorite channels and watch the good videos on Plex, without hunting through the YouTube feed and without paying for anything.

## Goals

1. Track a list of YouTube channels and show their recent videos in a local web panel.
2. Flag videos that are doing well relative to their channel ("featured") and let the owner filter by that.
3. Let the owner add videos to a download queue from:
   - the panel (one click per video),
   - a pasted YouTube URL in the panel,
   - a YouTube playlist the owner controls (anything added to it is queued automatically),
   - a Chrome extension (right-click on a video link or thumbnail in the YouTube feed, or a button while watching a video). Delivered after the panel.
4. Download queued videos with `yt-dlp` into `<library root>/<Channel name>/` using Plex-friendly names, so Plex shows them per channel in chronological order.

## Non-goals

- Multiple users, accounts, or login.
- Access from outside the owner's home network (if needed later, Tailscale is the path, not a redesign).
- Cloud hosting of any part. Everything runs locally.
- Automatically downloading without the owner choosing (except the "inbox" playlist, which is the owner's explicit choice).
- Custom cross-channel watch orders or Plex playlists. Per channel and chronological order is enough.
- Managing Plex itself (library creation, scanning schedules). The owner points a Plex library at the library root once.

## Anti-goals (would make it a failure even if it works)

- Costing money (paid APIs, hosting, subscriptions).
- Requiring the owner to grant Google account access. Channels are added by URL or imported from a Google Takeout file instead.
- Being fragile to run: it must start on its own when the Mac boots and keep working without babysitting.
- Downloads that Plex can't show nicely (missing titles, wrong order, no thumbnail).

## Constraints

- Runs on macOS, on the same machine as the Plex server and the video storage.
- Free only. No YouTube Data API key required; use YouTube's public RSS feeds:
  - channel: `https://www.youtube.com/feeds/videos.xml?channel_id=<id>`
  - playlist: `https://www.youtube.com/feeds/videos.xml?playlist_id=<id>`
  These return the latest ~15 entries with title, publish date, thumbnail and view count (`media:statistics views`).
- Downloads use `yt-dlp` (plus `ffmpeg` for merging), installed on the Mac. YouTube blocks datacenter IPs often; running locally on a home IP avoids that.
- The owner's "Watch later" list is not exposed by YouTube feeds; the inbox must be a regular playlist the owner creates, set to public or unlisted.
- Personal use only. Downloading YouTube videos goes against YouTube's terms; the tool is not meant to be shared or published as a service.

## Approaches considered

- **A. Everything on the Mac (chosen).** One local program polls feeds, serves the panel, and downloads with `yt-dlp` straight into the Plex folder. One piece, zero cost, nothing to deploy. Downside: panel and extension only work while the Mac is on and the owner is on the home network. The owner confirmed they only add videos from home; when away, they add to the inbox playlist, which is picked up later.
- **B. Hybrid: panel and queue on Cloudflare Workers + D1, small download agent on the Mac.** Allows adding videos from anywhere with the Mac off. Rejected: twice the pieces, needs auth, and the inbox playlist already covers the away-from-home case.
- **C. GitHub Actions doing the downloads.** Rejected: datacenter IPs are frequently blocked by YouTube, and files would land in the cloud and need a second hop to the Mac.

## How it works (decided)

### Sources

- **Channels**: added in the panel by pasting a channel URL (`/@handle`, `/channel/UC...`, or a video URL from that channel); the app resolves the channel ID. Channels can be removed or paused.
- **Takeout import**: the panel accepts the `subscriptions.csv` file from Google Takeout (columns: Channel Id, Channel Url, Channel Title) and adds all channels in one go, skipping duplicates.
- **Inbox playlist**: the owner sets one playlist URL in settings. Every new entry in it is queued for download automatically, once. Removing it from the playlist later does not delete the file.

### Polling

- A background job fetches every active channel feed and the inbox playlist on an interval (default every 60 minutes, configurable), and on demand with a "Refresh" button.
- Each fetch stores the video (ID, channel, title, publish date, thumbnail URL, duration if known) and a view count snapshot with timestamp. Snapshots accumulate over time.

### "Featured" score

- Goal: a video is featured when it is doing clearly better than that channel usually does, accounting for how long it has been out.
- Starting formula: views per day since publishing for this video, divided by the median views per day of the channel's other recent videos. Shown in the panel as e.g. "3.1× its usual". Featured when the ratio is at or above a threshold (default 1.5, configurable).
- The exact formula (e.g. using accumulated snapshots to compare at equal age, handling videos under a few hours old) is the builder's call, as long as it stays explainable in one line in the UI and the threshold is configurable.

### Panel (local web page)

- Served by the local program, reachable at `http://localhost:<port>` and from other devices on the home network at `http://<mac-name>.local:<port>`.
- Main view: a grid or list of recent videos across all channels, each with thumbnail, title, channel, age, views, featured ratio, and an "Add to downloads" button. The button state reflects whether the video is queued, downloading, downloaded, or failed.
- Filters: channel, time window (e.g. last 24 h / 7 days / 30 days), "featured only", hide already downloaded. Sort by newest or by featured ratio.
- A box to paste any YouTube video URL and queue it (works for videos from channels not being tracked; those land in a folder for their own channel).
- Queue view: pending, in progress (with progress), done, failed (with error and a retry button).
- Channels view: list, add by URL, import Takeout CSV, pause/remove.
- Settings: library root folder, polling interval, featured threshold, inbox playlist URL, max video quality.

Rough layout:

```
┌ miYutu ──────────────────────────────────────────────────┐
│ Filters: [Channel ▾] [Last 7 days ▾] [☑ Featured only]    │
│ Paste URL: [_______________________________] [Add]        │
├───────────────────────────────────────────────────────────┤
│ [thumb] Video title                  Channel A · 2 d      │
│         120k views · 3.1× its usual       [+ Download]    │
│ [thumb] Another video                Channel B · 5 h      │
│         18k views · 1.4×                  [✓ Queued]      │
├───────────────────────────────────────────────────────────┤
│ Queue: 2 downloading · 5 done → /path/to/library          │
└───────────────────────────────────────────────────────────┘
```

### Downloads

- One worker processes the queue, one or two downloads at a time (builder's call), using `yt-dlp`.
- Plex library type (designer's call, after builder check): a **TV Shows** library where each channel is a "show" and each video is a date-based episode. This gives one entry per channel, episodes ordered by upload date, and clean titles; an "Other Videos" library would put the date and ID into the displayed title and sort by title. No third-party Plex plugins.
- Output: `<library root>/<Channel name>/Season <YYYY>/<Channel name> - <YYYY-MM-DD> - <Title> [<videoId>].<ext>` (Plex date-based episode naming), where the date is the YouTube upload date. File names are sanitized for macOS. The builder verifies against current Plex naming docs that this pattern is recognized and that titles display without the date/ID; if the current Plex agent needs a variation, the builder adapts the pattern keeping "per channel, chronological, clean title".
- Alongside each video: the thumbnail as a sidecar image Plex uses as the episode poster, and a channel image for the show poster when available. Descriptions are a nice-to-have, only if Plex reads them without plugins.
- The worker writes only when the library root folder exists and is writable. It never creates the root itself; if the root is missing (e.g. an external drive not mounted), downloads pause with a clear message in the panel and resume when it is back.
- Default quality: best available up to 1080p, merged to MP4 (H.264/AAC preferred for Plex direct play when available). Max quality configurable.
- Browser cookies (owner decision): `yt-dlp` uses the owner's YouTube session cookies from a local browser (`--cookies-from-browser`), so age-restricted, members-only and "sign in to confirm you're not a bot" videos can download. The browser is a setting (default Chrome). This does not grant Google account access and stays on the Mac; cookies are read at download time, never copied into the app's storage or logs. If cookies are unavailable or rejected, the video fails with a clear reason in the panel.
- A video already downloaded (by ID) is never downloaded twice.
- Failures are recorded with the error message and can be retried from the panel.
- The library root is a setting; the owner will provide the actual folder path.

### Chrome extension (second delivery)

- Manifest V3 extension, loaded unpacked (not published to the store).
- Adds a context-menu item "Send to miYutu" on links and thumbnails pointing to YouTube videos, and a small button on the watch page.
- Sends the video URL to the local program's API (`http://localhost:<port>`), shows success or failure as a short notification. Port configurable in the extension options.

### Running

- Starts automatically when the owner logs in, via a macOS `launchd` LaunchAgent (user-level, no root), and restarts if it crashes. Designer's call: Plex on a Mac also runs within the user session, so starting at login is enough; a boot-time LaunchDaemon is not needed.
- Network access (designer's call): the panel is open without login to the home network for browsing and queueing. Changing settings (library root, inbox playlist, intervals) is only accepted from `localhost`. The API allows cross-origin calls from the Chrome extension.
- Logs to a file the owner can find from the panel or a documented path.
- A short README covers: installing `yt-dlp` and `ffmpeg`, setting the library root, installing the `launchd` agent, creating the Plex library pointing at the library root, and loading the extension.

## Left to the builder

- Language, framework, and storage. Suggested: Node.js 22 + TypeScript, a small HTTP server, SQLite for channels/videos/snapshots/queue, and a lightweight front end without a heavy build step. Any choice is fine if it stays simple to run on a Mac and costs nothing.
- Exact featured formula within the rules above.
- How the channel ID is resolved from handle URLs (e.g. fetching the channel page, or `yt-dlp` metadata).
- Download concurrency, retry/backoff details, and how `yt-dlp` gets kept up to date (it breaks when YouTube changes; at minimum the README must say how to update it, and the panel should surface a clear error).
- Port number default.
- Whether Shorts appear in the panel by default (a filter to hide them is welcome).

## Delivery order

1. Core: channels (URL add + Takeout import), polling, storage, featured score.
2. Panel: video list with filters, paste-URL, queue view, settings.
3. Downloads: queue worker with `yt-dlp`, Plex naming and sidecars.
4. Inbox playlist auto-queue.
5. `launchd` service + README.
6. Chrome extension.
