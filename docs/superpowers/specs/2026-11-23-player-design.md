# Built-in player — design

Status: approved by the owner on 2026-11-23.

## Intent

On the Mac, the owner wants to watch downloaded videos straight from the miYutu panel. Today that means opening Plex, then its player. Plex remains the path for the TV and the tablet.

Long videos are often left half-watched, so the player remembers the position.

## Goals

- A watch view at `#watch/<jobId>` that uses the browser's native `<video controls>`. That gives fullscreen, speed and picture-in-picture for free, and the browser Back button returns to the previous view.
- The view shows the title and channel below the video. If the video is saved, it also shows its tags and comment.
- A **Ver** button opens the player from:
  - every `done` job in Descargas;
  - every card in Guardados;
  - every Videos card whose video has a `done` job.
- Memory:
  - Save the position every 5 s while playing, on pause, and when leaving the page (`pagehide`).
  - When opening a video whose saved position is past 10 s and that is not watched, resume at `position - 3 s`.
  - When playback reaches 90 % of the duration, or the video ends, mark it **Visto**.
  - Opening a watched video starts from 0. It stays watched.
- A **Continuar viendo** row at the top of the Videos view:
  - up to 6 videos;
  - each one has a position past 10 s, is not watched, and has a `done` job;
  - the most recently touched comes first;
  - each card has a progress bar.
- Cards show a progress bar, or a **Visto** badge.
- The server streams the file with HTTP Range support so seeking works. It only serves the `file_path` of a known job, never an arbitrary path.
- When the file is missing, the view shows "El archivo ya no existe".

## Non-goals

- Syncing watched state with Plex.
- Subtitles.
- Autoplaying the next video.
- Transcoding. Downloads are H.264/AAC MP4, which every target browser plays natively.

## Approaches considered

1. **Native `<video>` with a Range-capable endpoint (chosen).** No dependencies, and the browser provides every control.
2. A JS player library (Plyr, Video.js). It brings nicer skins, but it adds a dependency without changing what the owner can do.
3. Opening the file in QuickTime or IINA through the OS. It has no memory, and the browser can't launch it cleanly.

## Data

Add a `playback` table:

| Column | Type | Constraints |
|---|---|---|
| `job_id` | INTEGER | PK |
| `position` | REAL | NOT NULL |
| `duration` | REAL | NOT NULL |
| `watched` | INTEGER | NOT NULL DEFAULT 0 |
| `updated_at` | TEXT | NOT NULL |

## API

| Route | Purpose |
|---|---|
| `GET /api/jobs/:id` | Get one job, with `playback` and, if saved, `saved { id, tags, comment }` |
| `GET /api/jobs/:id/media` | Stream the file. Range requests get 206; an invalid range gets 416; a missing file gets 404 |
| `PUT /api/jobs/:id/playback` `{ position, duration, ended? }` | Record progress and apply the watched rule |
| `GET /api/continue-watching` | Return the Continuar viendo list |

`GET /api/jobs` items gain `playback: { position, duration, watched } | null`.

## Left to the builder

- Layout and styling of the watch view and the progress bars. Follow the current dark design.
- The exact placement of the Ver buttons.
