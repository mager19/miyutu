# miYutu

miYutu is a local, single-user macOS service that tracks YouTube channels over RSS, flags unusually well-performing videos, and downloads the ones you pick with `yt-dlp` into a Plex TV Shows library (one show per channel, date-based episodes).

One Node.js process does everything: a poller fetches channel and playlist feeds into SQLite, a web panel exposes the JSON API and UI, and a download worker drains a job queue by spawning `yt-dlp`. A launchd LaunchAgent keeps it running.

> For personal use only. miYutu uses no paid APIs, no YouTube Data API key and no Google OAuth — everything comes from public RSS feeds, channel pages and oEmbed. Only download content you are allowed to keep.

## Requirements

- macOS with **Node.js ≥ 22.18** (`node --version` to check). TypeScript runs natively — no build step.
- `yt-dlp` and `ffmpeg` on PATH:

  ```bash
  brew install yt-dlp ffmpeg
  ```

- Keep `yt-dlp` current; YouTube changes break old versions often:

  ```bash
  brew upgrade yt-dlp   # or: yt-dlp -U
  ```

## First run

```bash
npm install
npm start
```

Open **http://localhost:8765**. On first start miYutu creates its data dir at `~/Library/Application Support/miYutu/` (override with `MIYUTU_DATA_DIR`); it holds `miyutu.db`, the settings and the logs. The port defaults to `8765` (override with `MIYUTU_PORT`).

If `yt-dlp` or `ffmpeg` are not on PATH, the panel keeps working but the log shows `yt-dlp not found on PATH: downloads will fail. Install with: brew install yt-dlp ffmpeg` and every download fails until both are installed. See [Troubleshooting](#troubleshooting).

### Set the library root (from the Mac)

Open the panel **on the Mac itself**, go to **Settings**, and set **library root** to an absolute path: the folder your Plex TV Shows library lives in, e.g. `/Volumes/Media/YouTube Shows`. While it is unset (or the folder is missing/unmounted), the queue shows `Downloads paused: library root not set` / `not available` and nothing is written anywhere else; downloads resume automatically when the folder is back.

Settings changes are accepted only from the Mac (loopback). From other devices the API answers `Settings can only be changed from this Mac`.

### macOS Keychain prompt

The first download reads cookies from your browser (default: Chrome). macOS will ask whether `node` may access the browser's Keychain item — choose **Always Allow**. If the browser's cookies cannot be read (browser not installed, access denied, Keychain refused), miYutu logs the reason and retries the download once without cookies, so public videos still download; age-restricted or members-only videos then fail with both reasons in the queue. Set the cookies browser to `none` in Settings to never use cookies.

## Run as a service (LaunchAgent)

Install miYutu as a per-user LaunchAgent that starts at login and is restarted if it exits:

```bash
scripts/install-launchd.sh
```

The script renders `scripts/com.miyutu.agent.plist.template` into `~/Library/LaunchAgents/com.miyutu.agent.plist` using the absolute `node` path (`command -v node`), the repo path and the log dir, with `PATH` including `/opt/homebrew/bin` so `yt-dlp`/`ffmpeg` resolve, `RunAtLoad` and `KeepAlive` enabled, and stdout/stderr pointed at the separate `launchd.out.log` / `launchd.err.log` files in the log dir (so no log line is written twice into `miyutu.log`). It then loads the agent with `launchctl bootstrap gui/$(id -u)` (any previously loaded copy is booted out first).

To use a different port or data dir under launchd, set them before installing; the values are baked into the plist's environment:

```bash
MIYUTU_PORT=8766 scripts/install-launchd.sh
MIYUTU_DATA_DIR=/path/to/data scripts/install-launchd.sh
```

Uninstall:

```bash
scripts/uninstall-launchd.sh
```

## Using miYutu

- **Videos** — recent uploads per channel with a featured ratio badge; paste any YouTube URL and press **Add** to queue it.
- **Channels** — add a channel by URL (or import a Google Takeout CSV), pause/resume, remove.
- **Queue** — download progress, errors and retry.
- **Inbox playlist** — create an **unlisted** YouTube playlist (for example "Inbox"), paste its URL (`…list=PL…`) into Settings → `inboxPlaylistUrl`, and every video you add to that playlist is queued automatically on the next poll.

The server binds `0.0.0.0`, so from any device on the same network you can open `http://<your-mac-ip>:8765` to browse videos and the queue. The LAN URL is printed in the log at startup.

## Chrome extension

The `extension/` folder holds an unpacked Chrome (MV3) extension (works in Chromium browsers such as Brave) that queues videos and follows channels from youtube.com:

- **Send to miYutu**: context-menu item on video links (thumbnails, titles) and a button next to the title on watch pages.
- **Follow channel in miYutu**: context-menu item on channel links (avatar, `@handle`, channel name) and on any channel page, plus a **Follow in miYutu** button next to the Subscribe button on channel pages. It posts `{ url }` to `POST /api/channels` and confirms with `Following in miYutu: <channel>`.

1. Have miYutu running (`npm start`, or the LaunchAgent).
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and select the repo's `extension/` folder.
3. If miYutu does not run on the default port `8765`, open the extension's details → **Extension options** and set the port.

**Updating:** keep the extension loaded from this repo's `extension/` folder. After pulling changes, open `brave://extensions` (or `chrome://extensions`), press the **reload (↻)** icon on the miYutu card and reload open YouTube tabs; there is no need to remove it. The card and the options page show the installed version (`manifest.json` → `version`), which is bumped on every extension change (0.2.0: follow channels).

The extension posts `{ url, source: "extension" }` to `POST /api/jobs` on `http://localhost:<port>` and confirms with a notification: `Added to miYutu: <title>` (queued), `Already in miYutu` (already queued), `miYutu: <error>` (rejected) or `miYutu is not running` (service unreachable).

## Plex setup

1. In Plex, add a new library of type **TV Shows** pointing at the same folder as miYutu's library root.
2. Pick the **Personal Media Shows** agent and enable local media assets.
3. In the library's agent settings, prefer **local metadata** so the downloaded files and the `poster.jpg` written per show are used as-is.

**Covers:** after each download miYutu writes a 2:3 cover built from the channel avatar (blurred avatar background, sharp avatar centred) as `<Channel>/poster.jpg` and `<Channel>/Season <year>/poster.jpg`, for followed channels and for videos sent by URL or from the extension. Existing posters, including ones you place by hand, are never overwritten. On startup it also creates covers for channel folders that have none. Needs `ffmpeg`; without it the square avatar is used. If Plex still shows a blank poster, use **Refresh Metadata** on that show.

miYutu writes `<Channel>/Season <year>/<Channel> - <date> - <title>.mp4`, which Plex maps to one show per channel with date-based episodes.

## Logs

- App log: `~/Library/Application Support/miYutu/logs/miyutu.log` — rotated to `miyutu.log.1` above 5 MB. Every line is also mirrored to stdout (errors to stderr), so `npm start` shows the panel URL and errors in the terminal.
- LaunchAgent console output: `launchd.out.log` / `launchd.err.log` in the same folder.

## Troubleshooting

- **Downloads fail; log says `yt-dlp not found on PATH`** — install the missing tools and restart the service: `brew install yt-dlp ffmpeg`. The panel keeps working while they are missing, but every download fails. Also keep `yt-dlp` updated (`brew upgrade yt-dlp` or `yt-dlp -U`).
- **`Port 8765 is already in use; set MIYUTU_PORT to another port`** — another program is using the port. Run `MIYUTU_PORT=8766 npm start` (the process exits with an error otherwise), or reinstall the agent with `MIYUTU_PORT=8766 scripts/install-launchd.sh`.
- **`Downloads paused: library root not available`** — the drive holding the library root is unmounted or the folder is gone; downloads resume when it is back.
- **Cookies/Keychain errors** — see the Keychain section above; allow access with **Always Allow**.
- **Downloads stuck as `downloading`** — jobs interrupted by a crash or kill return to `pending` the next time the service starts.

## Development

```bash
npm test           # node --test over src/**/*.test.ts and extension/**/*.test.mjs
npm run typecheck  # tsc --noEmit
npm start          # node src/main.ts
```
