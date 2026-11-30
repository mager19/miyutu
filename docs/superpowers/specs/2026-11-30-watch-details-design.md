# Watch Details Design

**Date:** 2026-11-30
**Status:** Draft, pending owner review

## Problem

The built-in player (`#watch/<jobId>`) shows only the video, title, channel, saved tags and comment.
The owner wants three changes:

1. Show the YouTube **description** of the video.
2. Show the **chapters** of the video and jump to them.
3. Make the player use the **full width** of the view instead of the current 960px cap.

The owner's request, verbatim: "cuando estoy en la vista de visualización, podemos tener la descripción? los capitulos? podemos poner el reproductor en el ancho completo?"

## Where the data comes from

miYutu stores nothing about the description or the chapters today. yt-dlp already knows both:

- `description`: a string, or missing.
- `chapters`: a list of `{ start_time, end_time, title }`, or `null`. yt-dlp also builds it from the timestamps written in the description.

miYutu already captures tags the same way:

- The download prints a `MIYUTU_TAGS` line.
- A backfill fetches tags for videos downloaded before the feature existed.

Watch details follow that pattern:

- New downloads add `--print "after_move:MIYUTU_DETAILS %(.{description,chapters})j"`. The worker stores the parsed result.
- A details backfill runs `yt-dlp --skip-download` once per done job that has no details yet. It pauses 2s between videos and retries failures on the next start.

## Storage

A new table, keyed by video id like `video_tags`:

```sql
CREATE TABLE IF NOT EXISTS video_details (
  video_id TEXT PRIMARY KEY,
  description TEXT,            -- NULL when YouTube has none
  chapters_json TEXT NOT NULL, -- JSON array of { start, end, title }, '[]' when none
  fetched_at TEXT NOT NULL
);
```

A row means "checked". An empty description or `[]` chapters is a valid stored answer, and the backfill does not retry it.

Chapter normalization rules, applied before storing:

- Keep only entries where `start_time` is a finite number ≥ 0 and `title` is a non-empty string after trimming.
- `end` is the next chapter's start. The last chapter's `end` comes from `end_time` when it is finite, or `null` otherwise.
- Sort by `start`.

## API

`GET /api/jobs/:id` gains one field:

```json
"details": { "description": "string or null", "chapters": [{ "start": 0, "end": 95, "title": "Intro" }] }
```

`details` is `null` when the video has no row yet (backfill pending). No other route changes.

## Panel

**Layout.** The `<video>` takes the full width of the view. Its height is capped at `calc(100vh - 220px)` so the native controls stay on screen, and it keeps 16:9. The info block below also drops the 960px cap. Below the title, channel, tags and comment comes a details area:

- At ≥ 1100px wide: two columns, description on the left (flexible) and chapters on the right (fixed ~340px).
- Below 1100px: one column, chapters first, then the description.

**Chapters ("Capítulos").**

- A list of buttons, each showing `formatTime(start)` and the title.
- Clicking a chapter seeks the video to `start` and plays it.
- The chapter under the playhead gets `aria-current="true"` and a highlight, updated on `timeupdate`.
- The section is hidden when there are no chapters.

**Description ("Descripción").**

- Plain text with line breaks preserved.
- Collapsed to about 6 lines, with a "Mostrar más" / "Mostrar menos" toggle shown only when the text overflows.
- URLs (`http://`, `https://`) become links that open in a new tab with `rel="noopener noreferrer"`.
- Timestamps (`m:ss`, `mm:ss`, `h:mm:ss`) become buttons that seek the video.
- All nodes are built with DOM APIs, never `innerHTML`, because the description is untrusted text.
- The section is hidden when the description is null or empty.
- When `details` is `null`, both sections stay hidden and nothing else changes.

The pure text helpers live in a new classic script, `public/watch-text.js`, exposed as `globalThis.WatchText`. They can be unit tested in Node with `node:vm`.

## Out of scope

- Chapter markers drawn on the native progress bar. The native `<video>` controls cannot show them.
- Translating or summarizing the description.
- Refreshing details after they are stored.

## Risks

- **Untrusted text.** The description is rendered as text nodes. Links only allow `http` and `https` schemes.
- **Backfill load.** One yt-dlp call per old video, once, serial, with a 2s pause. This is the same load profile as the tag backfill.
