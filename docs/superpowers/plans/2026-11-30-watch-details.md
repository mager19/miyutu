# Watch Details Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The watch view (`#watch/<jobId>`) shows the video's YouTube description and chapters, and the player uses the full width of the view.

**Architecture:**
- yt-dlp prints a `MIYUTU_DETAILS` JSON line at download time.
- A pure parser normalizes that line, and a `video_details` SQLite store holds the result.
- A serial backfill fills the store for older downloads.
- `GET /api/jobs/:id` returns the stored `details`.
- The vanilla JS panel renders a chapters list and a linkified description, using pure helpers from `public/watch-text.js`.

**Tech Stack:** Node 22.20 TypeScript run directly (erasable syntax, `.ts` imports), `node:sqlite`, `node:test`, Fastify 5, vanilla JS.

**Spec:** `docs/superpowers/specs/2026-11-30-watch-details-design.md`

## Global Constraints

- No new npm dependencies.
- Use `.ts` imports and erasable TypeScript only.
- UI copy is Spanish. Code, identifiers, comments and tests are English.
- Constants, written exactly:
  - `DETAILS_PREFIX = "MIYUTU_DETAILS "`
  - `DETAILS_BACKFILL_PAUSE_MS = 2000`
  - `DESCRIPTION_COLLAPSED_LINES = 6`
- Chapter shape everywhere: `{ start: number; end: number | null; title: string }`.
- The description is untrusted. The panel never uses `innerHTML` with it, and links only accept `http:` and `https:`.
- Run tests with `npm test`. Run a single file with `node --test <file>`.

## Review Focus

1. **The yt-dlp payload comes in many shapes.**
   - Inputs to handle: `NA`, `null`, `{"description": null, "chapters": null}`, chapters with missing or `NaN` `start_time`, blank titles, unsorted chapters, and a description containing `\n`, quotes and emoji.
   - The parser never throws, and it returns a normalized value or `null` only when the prefix is absent.
   - Owner: T1.
2. **Detail storage must never fail a download.** A store error is logged and the job stays `done`. Owner: T1.
3. **The backfill stops cleanly.** It honors `isStopped` and skips failed videos without writing a row, so the next start retries them. Owner: T2.
4. **XSS through the description.** Inputs like `<img onerror>`, `javascript:alert(1)` and `data:` URLs must render as plain text and never as links. Owner: T4.
5. **Timestamp detection.** It must not match times inside URLs, ratios like `16:9` (a seconds part needs two digits), or out-of-range values like `1:75`. Owner: T4.

---

### Task 1: Details parser, store and capture on download

**Level:** n2

**Files:**
- Modify: `src/download/ytdlp.ts` (add the print flag, `parseDetailsLine`, the `Chapter` type)
- Modify: `src/db.ts` (add the `video_details` table)
- Create: `src/store/video-details.ts`
- Modify: `src/download/worker.ts` (capture and store details when a job finishes)
- Test: `src/download/ytdlp.test.ts`, `src/store/video-details.test.ts`, `src/download/worker.test.ts`

**Interfaces:**
- Produces:
  - `parseDetailsLine(line: string): { description: string | null; chapters: Chapter[] } | null`
  - `setVideoDetails(db, videoId, details, now: Date): void` (upsert)
  - `getVideoDetails(db, videoId): { description: string | null; chapters: Chapter[] } | null`
  - `listVideosMissingDetails(db): { videoId: string; url: string }[]`, which covers done jobs with no `video_details` row. Mirror `listVideosMissingTags`.

**Steps:**
- [ ] RED: parser tests for every shape in Review Focus 1. Normalization follows the spec:
  - drop invalid entries
  - sort by `start`
  - `end` = the next chapter's `start`; the last one uses its finite `end_time` or `null`
  - an empty or whitespace-only description becomes `null`
- [ ] RED: a `buildYtDlpArgs` test asserts `--print` `after_move:MIYUTU_DETAILS %(.{description,chapters})j` is present, and that the existing args are unchanged.
- [ ] RED: store tests:
  - round trip
  - an upsert overwrites the row
  - `[]` chapters and a `null` description are stored and count as checked
  - `listVideosMissingDetails` excludes videos that have a row and jobs that are not done
- [ ] RED: worker test. A run whose fake yt-dlp emits a `MIYUTU_DETAILS` line stores the details. A throwing store does not change the job's `done` state.
- [ ] GREEN: implement. In the worker, collect the line inside `attempt()` the same way as `tags`. Store it next to `setVideoTags` in its own try/catch.
- [ ] `npm test` passes.

**Acceptance:** `node --test src/download/ytdlp.test.ts src/store/video-details.test.ts src/download/worker.test.ts` passes, and so does `npm test`.

---

### Task 2: Details backfill

**Level:** n1
**Depends on:** T1

**Files:**
- Create: `src/download/details-backfill.ts`
- Modify: `src/main.ts` (start it after the tag backfill, same deps and logging style)
- Test: `src/download/details-backfill.test.ts`

**Interfaces:**
- Consumes: `parseDetailsLine`, `setVideoDetails`, `listVideosMissingDetails` from T1.
- Produces:
  - `buildDetailsFetchArgs(url, { cookiesBrowser }): string[]`, the same as `buildTagFetchArgs` except for the print template, `MIYUTU_DETAILS %(.{description,chapters})j`.
  - `backfillDetails(deps: BackfillDeps): Promise<number>`

**Steps:**
- [ ] RED: tests copied in structure from `src/download/tag-backfill.test.ts`:
  - stores the parsed details
  - pauses `DETAILS_BACKFILL_PAUSE_MS` between videos, never before the first
  - a non-zero exit or a thrown run writes no row and logs
  - `isStopped` stops the loop
  - the return value counts stored videos
- [ ] GREEN: implement by mirroring `backfillTags`, then wire it in `main.ts`. Errors are caught and logged as `details backfill failed: ...`.
- [ ] `npm test` passes.

**Acceptance:** `node --test src/download/details-backfill.test.ts` passes, and so does `npm test`.

---

### Task 3: Expose details in the job API

**Level:** n1
**Depends on:** T1

**Files:**
- Modify: `src/server.ts` (the `GET /api/jobs/:id` handler)
- Test: `src/server.test.ts`

**Interfaces:**
- Consumes: `getVideoDetails` from T1.
- Produces: `job.details: { description: string | null; chapters: Chapter[] } | null` in the `GET /api/jobs/:id` response.

**Steps:**
- [ ] RED: three cases:
  - A job whose video has a details row returns that row.
  - A job without a row returns `details: null`.
  - All existing fields of the response are unchanged.
- [ ] GREEN: add `details: getVideoDetails(db, job.videoId)` to the payload.
- [ ] `npm test` passes.

**Acceptance:** `node --test src/server.test.ts` passes, and so does `npm test`.

---

### Task 4: Full-width player, chapters and description in the panel

**Level:** n3
**Depends on:** T3 (API contract only)

**Files:**
- Create: `public/watch-text.js`
- Modify:
  - `public/index.html` (load `watch-text.js` with `defer` before `app.js`; add the details markup inside `#view-watch`)
  - `public/app.js` (the watch section: render, seek, current chapter, collapse toggle)
  - `public/styles.css` (the watch view section)
- Test: `src/watch-text.test.ts`, `src/panel.test.ts`

**Interfaces:**
- Consumes: `job.details` from T3. The existing `formatTime` and `el` helpers in `app.js`.
- Produces: `globalThis.WatchText` with these pure functions:
  - `parseTimestamp(text: string): number | null`, which accepts `m:ss`, `mm:ss` and `h:mm:ss`, needs two-digit seconds and minutes under 60 when hours are present, and otherwise returns `null`.
  - `splitDescription(text: string): Array<{ type: "text", value } | { type: "link", href, value } | { type: "time", seconds, value }>`
    - Links are only `http://` and `https://` URLs, with trailing punctuation `.,;:!?)` excluded.
    - Timestamps are matched only on word boundaries outside links.
  - `currentChapterIndex(chapters, t: number): number`, which returns -1 before the first chapter.

**Steps:**
- [ ] RED: `src/watch-text.test.ts` loads `public/watch-text.js` with `node:vm` and reads `context.WatchText`. Its cases:
  - every case in Review Focus 4 and 5
  - mixed text with a link and a timestamp on the same line
  - `currentChapterIndex` at a boundary, before the first chapter and after the last
- [ ] RED: `panel.test.ts` additions:
  - the served HTML loads `watch-text.js` before `app.js`
  - `#watch-chapters` and `#watch-description` exist
  - `app.js` contains no `innerHTML` assignment in the watch section
- [ ] GREEN `watch-text.js`: a classic script that only assigns `globalThis.WatchText`. No DOM access.
- [ ] GREEN markup: inside `#view-watch`, after `.watch-info`, add a `.watch-details` wrapper with two parts:
  - `<section id="watch-chapters" hidden>` holding an `<h3>Capítulos</h3>` and an `<ol>`
  - `<section id="watch-description" hidden>` holding an `<h3>Descripción</h3>`, a text container, and a `Mostrar más` button
- [ ] GREEN `app.js` (`openWatch` / `closeWatch`):
  - Reset both sections on open.
  - Render chapters as buttons that show `formatTime(start)` and the title. A click sets `watchVideo.currentTime` and calls `play()`.
  - A `timeupdate` listener updates `aria-current` using `currentChapterIndex`, and writes to the DOM only when the index changes.
  - Render the description segments as text nodes, `<a target="_blank" rel="noopener noreferrer">` links, and seek buttons.
  - The collapse toggle is shown only when `scrollHeight > clientHeight`. It switches the text between "Mostrar más" and "Mostrar menos" and updates `aria-expanded`.
  - `details === null` leaves both sections hidden.
- [ ] GREEN `styles.css`:
  - `#watch-video`: drop `max-width`, add `max-height: calc(100vh - 220px)`, and keep `width: 100%` and 16:9.
  - `.watch-info` and `#watch-message`: drop `max-width: 960px`.
  - `.watch-details`: a grid with `1fr 340px` at `min-width: 1100px`, one column below that with chapters first.
  - The description is clamped to `DESCRIPTION_COLLAPSED_LINES` lines when collapsed.
  - Use the existing design tokens (`--r-lg`, the colors) and add no new fonts.
- [ ] `npm test` passes.
- [ ] Manual check in the browser on a downloaded video:
  - the video spans the full width
  - chapters seek and highlight
  - description links open in a new tab
  - timestamps seek
  - a video with no details shows no empty sections

**Acceptance:** `node --test src/watch-text.test.ts src/panel.test.ts` passes, `npm test` passes, and the manual check passes.
