# Topic-based Suggestions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** miYutu proposes topics from the tags of the owner's videos. The owner confirms them, and miYutu searches YouTube with yt-dlp for videos from other channels on those topics, shown in a new Sugeridos tab.

**Architecture:**
- yt-dlp tags are captured at download time, plus a one-time backfill, into a `video_tags` table.
- A `topics` store and a `suggestions` store hold topics, the proposal algorithm and the exclusion rules.
- A serial scheduler runs yt-dlp flat searches. Each topic gets one relevance search when it is activated, then one date search a day.
- Fastify routes and a vanilla JS tab expose all of it.

**Tech Stack:** Node 22.20 TypeScript run directly (erasable syntax, `.ts` imports), `node:sqlite`, `node:test`, Fastify 5, vanilla JS, yt-dlp.

**Spec:** `docs/superpowers/specs/2026-11-23-suggestions-design.md`

## Global Constraints

- No new npm dependencies. Use `.ts` imports and erasable TypeScript only.
- UI copy is Spanish. Code, identifiers, comments and tests are English.
- **Constants**, exact values:

  | Constant | Value |
  |---|---|
  | `PROPOSAL_LIMIT` | `10` |
  | `MIN_TAG_VIDEOS` | `2` |
  | `MIN_TAG_LENGTH` | `3` |
  | `SAVED_TAG_BONUS` | `2` |
  | `SEARCH_RESULTS` | `10` |
  | `SHORT_MAX_SECONDS` | `60` |
  | `DAILY_MS` | `24 * 60 * 60 * 1000` |
  | `SCHEDULER_CHECK_MS` | `60 * 60 * 1000` |
  | `BACKFILL_PAUSE_MS` | `2000` |
  | `SUGGESTIONS_PER_TOPIC` | `30` |
  | `MAX_QUERY_LENGTH` | `100` |

- **Normalization**, used for tags, topic queries and channel titles: `s.trim().toLowerCase().replace(/\s+/g, " ")`. It is exported once as `normalizeTag` from `src/store/video-tags.ts`; every other module imports it.
- **Searches** always pass `--extractor-args youtube:lang=es`.
- **A followed channel** is any row in `channels`, active or paused.
- **Mutating routes** are loopback-only and return 403 `"forbidden"` otherwise. Reuse the existing loopback check in `src/server.ts`.
- **Tests:** `npm test`. Run a single file with `node --test <file>`. `yt-dlp` is never spawned in tests: inject a fake `RunYtDlp`.

## Review Focus

1. **yt-dlp prints `NA` or `null` instead of JSON for missing fields.** For example, a video with no tags prints `MIYUTU_TAGS NA`. The parsers must return `[]` or `null` and never throw. Owner: T1 (tags) and T3 (search lines).
2. **A tag that is part of a channel name versus one that contains it.**
   - "diego andariego vlog" is excluded when the channel is "Diego Andariego".
   - "diego" is kept.
   - Owner: T2.
3. **A turned-off topic and then reactivated.**
   - Its old suggestions come back.
   - A rename resets `seeded_at`, so the next activation seeds it again.
   - A dismissed proposal is never proposed again.
   - Owner: T2/T4.
4. **A search failing on one topic** (non-zero exit, or a spawn error) records `last_error` on that topic only. The scheduler keeps going with the next topic and never throws. Owner: T3.
5. **The seed and the daily run happening at the same time.** Searches never overlap: seed calls are queued behind a running daily pass. Owner: T3.

---

### Task 1: Video tags — capture, store, backfill

**Files:**
- Create: `src/store/video-tags.ts`
- Create: `src/download/tag-backfill.ts`
- Modify: `src/db.ts`
- Modify: `src/download/ytdlp.ts`
- Modify: `src/download/worker.ts`
- Test: `src/store/video-tags.test.ts`
- Test: `src/download/tag-backfill.test.ts`
- Test: `src/download/ytdlp.test.ts`
- Test: `src/download/worker.test.ts`

**Interfaces:**
- Consumes: the `jobs` table, `RunYtDlp`, and `buildYtDlpArgs` in `src/download/ytdlp.ts`.
- Produces:
  - **Schema:** `video_tags(video_id TEXT NOT NULL, tag TEXT NOT NULL, PRIMARY KEY(video_id, tag))`, plus a marker table `video_tags_checked(video_id TEXT PRIMARY KEY, checked_at TEXT NOT NULL)`. The marker table records that a video's tags were fetched, even when it has none, so the backfill never refetches it.
  - **`src/store/video-tags.ts`:**
    - `normalizeTag(s: string): string`
    - `setVideoTags(db, videoId: string, tags: string[], now: Date): void`
      - Replaces the video's tags with the normalized, deduplicated, non-empty tags.
      - Upserts `video_tags_checked`.
    - `getVideoTags(db, videoId: string): string[]`, sorted.
    - `listVideosMissingTags(db): { videoId: string; url: string }[]`
      - Returns `done` jobs whose `video_id` is not in `video_tags_checked`, ordered by job id.
  - **`src/download/ytdlp.ts`:**
    - `buildYtDlpArgs` also emits `--print`, `after_move:MIYUTU_TAGS %(tags)j`, placed before the existing `MIYUTU_FILE` print.
    - `parseTagsLine(line: string): string[] | null`
      - Returns null when the line doesn't start with `MIYUTU_TAGS `.
      - Returns `[]` when the payload is not a JSON array of strings, for example `NA` or `null`.
  - **Worker:** after `markDone`, it calls `setVideoTags(db, job.videoId, tags ?? [], now())` with the tags parsed from the run.
    - A thrown error is logged and never fails the job.
  - **`src/download/tag-backfill.ts`:**
    - `buildTagFetchArgs(url: string, s: { cookiesBrowser: string }): string[]`
      - Arguments: `--skip-download --no-playlist --remote-components ejs:github`.
      - Adds `--cookies-from-browser <b>` unless the browser is `none`.
      - Then `--print`, `MIYUTU_TAGS %(tags)j`, and the url.
    - `backfillTags(deps: { db; run: RunYtDlp; now: () => Date; sleep: (ms: number) => Promise<void>; log: (m: string) => void; cookiesBrowser: string; isStopped?: () => boolean }): Promise<number>`
      - Processes `listVideosMissingTags` sequentially, waiting `BACKFILL_PAUSE_MS` between videos.
      - On exit code 0 it stores the parsed tags, or `[]` when there is no tags line.
      - On failure it logs and skips the video without marking it checked.
      - Returns the number of videos stored.

- [ ] **Step 1: Write failing tests.**
  - `normalizeTag("  Viajes   BRASIL ")` → `"viajes brasil"`.
  - `setVideoTags` with `["A", "a", " ", "Río"]` → `getVideoTags` returns `["a", "río"]`. A second call replaces the tags.
  - `listVideosMissingTags`:
    - excludes jobs that are not `done`;
    - excludes videos already checked, including ones with zero tags.
  - `parseTagsLine`:
    - `'MIYUTU_TAGS ["x","y"]'` → `["x", "y"]`;
    - `"MIYUTU_TAGS NA"` → `[]`;
    - `"MIYUTU_TAGS null"` → `[]`;
    - `"other"` → `null`.
  - `buildYtDlpArgs(...)` contains `"after_move:MIYUTU_TAGS %(tags)j"`.
  - Worker test, with a fake run that prints a `MIYUTU_TAGS` line and `MIYUTU_FILE` → the job is done and the tags are stored.
  - `backfillTags`, with a fake run (exit 0 with tags for video 1, exit 1 for video 2) and a fake `sleep` that records its calls:
    - it returns `1`;
    - video 2 is still missing;
    - `sleep` was called with `2000`.
- [ ] **Step 2: RED.** Run `node --test src/store/video-tags.test.ts src/download/tag-backfill.test.ts src/download/ytdlp.test.ts src/download/worker.test.ts`. It must FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: GREEN.** `npm test` passes.

### Task 2: Topics and suggestions stores

**Files:**
- Create: `src/store/topics.ts`
- Create: `src/store/suggestions.ts`
- Modify: `src/db.ts`
- Modify: `src/store/jobs.ts`
- Test: `src/store/topics.test.ts`
- Test: `src/store/suggestions.test.ts`

**Interfaces:**
- Consumes from T1: `normalizeTag`, and the `video_tags` table. Also uses the existing `jobs`, `channels`, `saved` and `saved_tags` tables.
- Produces:
  - **Schema** (`CREATE TABLE IF NOT EXISTS`):
    - `topics(id INTEGER PRIMARY KEY AUTOINCREMENT, query TEXT NOT NULL UNIQUE, status TEXT NOT NULL, origin TEXT NOT NULL, seeded_at TEXT, last_searched_at TEXT, last_error TEXT, created_at TEXT NOT NULL)`
    - `suggestions(video_id TEXT PRIMARY KEY, topic_id INTEGER NOT NULL, title TEXT NOT NULL, channel_id TEXT, channel_title TEXT, duration REAL, view_count INTEGER, rank INTEGER NOT NULL, found_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'new')`
  - **`src/store/jobs.ts`:** `JobSource` gains `"suggestion"`.
  - **`src/store/topics.ts`:**
    - **Types:**
      - `TopicStatus = "proposed" | "active" | "dismissed"`
      - `Topic = { id: number; query: string; status: TopicStatus; origin: "auto" | "manual"; seededAt: string | null; lastSearchedAt: string | null; lastError: string | null; createdAt: string }`
      - `class TopicExistsError extends Error`
    - `listTopics(db): Topic[]`: active first, then proposed, then dismissed; within each status, by `created_at`.
    - `getTopic(db, id: number): Topic | null`
    - `activateQuery(db, rawQuery: string, now: Date): { topic: Topic; created: boolean }`
      - Normalizes the query.
      - Throws `RangeError` when the query is empty or longer than `MAX_QUERY_LENGTH`.
      - If the query exists in any status, it sets it `active`. Otherwise it inserts it as `active` with origin `manual`.
    - `updateTopic(db, id: number, patch: { status?: TopicStatus; query?: string }, now: Date): Topic | null`
      - Returns null when the topic is unknown.
      - A `query` change is normalized and validated like above, throws `TopicExistsError` on a collision, and sets `seeded_at = NULL`.
    - `markTopicSearched(db, id: number, r: { seeded: boolean; error: string | null }, now: Date): void`
      - Sets `last_searched_at` and `last_error`.
      - Sets `seeded_at` when `seeded` is true and there is no error.
    - `listDueTopics(db, now: Date): { topic: Topic; mode: "relevance" | "date" }[]`
      - Active topics with `seeded_at` null → `relevance`.
      - Active topics with `last_searched_at` older than `DAILY_MS` → `date`.
    - `proposeTopics(db, now: Date): number`
      - Implements the spec's algorithm with the constants.
      - The score of a tag is the number of distinct `done`-job videos carrying it, plus `SAVED_TAG_BONUS` for each saved video whose `saved_tags` contains it.
      - A Guardados tag bypasses `MIN_TAG_VIDEOS`.
      - A tag is excluded when:
        - its length is below `MIN_TAG_LENGTH`;
        - it contains (`tag.includes(title)`) the normalized `jobs.channel_title` or `channels.title`;
        - it already exists as a topic in any status.
      - It inserts up to `PROPOSAL_LIMIT − (count of proposed topics)` proposals, highest score first, ties broken alphabetically, with origin `auto`.
      - Returns the number inserted.
  - **`src/store/suggestions.ts`:**
    - **Types:**
      - `SearchResult = { videoId: string; title: string; channelId: string | null; channelTitle: string | null; duration: number | null; viewCount: number | null; url: string }`
      - `Suggestion = SearchResult & { topicId: number; rank: number; foundAt: string }`
    - `isShortResult(r: SearchResult): boolean`: `duration !== null && duration < SHORT_MAX_SECONDS`, or the url contains `/shorts/`.
    - `insertSuggestions(db, topicId: number, results: SearchResult[], now: Date): number`
      - `rank` is the array index.
      - Skips a result when it is a Short, its channel is followed, it has a job, or its video already exists in `suggestions` in any status.
      - Returns the number inserted.
    - `listSuggestions(db): { topic: Topic; items: Suggestion[] }[]`
      - One group per active topic, in `listTopics` order.
      - Items have status `new` and pass the read-time exclusions: no job, channel not followed, not a Short.
      - Ordered by `found_at DESC, rank ASC`, up to `SUGGESTIONS_PER_TOPIC`.
    - `dismissSuggestion(db, videoId: string): boolean`

- [ ] **Step 1: Write failing tests.**
  - **Proposals**, with `done` jobs on channel "Diego Andariego" and these tags:
    - `subastas colombia` on 2 videos → proposed;
    - `diego andariego vlog` on 3 videos → excluded;
    - `diego` on 2 videos → proposed;
    - `uno` on 1 video → excluded;
    - `ok` on 3 videos → excluded, too short;
    - Guardados tag `favoritos` on 1 saved video → proposed.
    - Calling `proposeTopics` again inserts 0.
    - A dismissed proposal is not re-proposed.
    - With 12 eligible tags, only 10 are inserted.
  - **`activateQuery`:**
    - `" Viajes  Brasil "` creates `"viajes brasil"` as `active`/`manual`;
    - the same query on a dismissed topic reactivates it with `created: false`;
    - an empty string throws `RangeError`.
  - **`updateTopic`:**
    - a rename resets `seededAt`;
    - a rename to an existing query throws `TopicExistsError`.
  - **`listDueTopics`:**
    - unseeded → `relevance`;
    - searched 25 h ago → `date`;
    - searched 1 h ago → absent;
    - proposed → absent.
  - **`insertSuggestions`** skips a Short (`duration: 30`), a followed-channel result, a video with a job, and a duplicate. It keeps a result with `duration: null`.
  - **`listSuggestions`:**
    - hides dismissed suggestions, and topics that are not active;
    - hides an item once a job exists for it, or its channel is followed after insertion;
    - orders newer `found_at` first, then `rank`.
- [ ] **Step 2: RED.** Run `node --test src/store/topics.test.ts src/store/suggestions.test.ts`. It must FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: GREEN.** `npm test` passes.

### Task 3: Search runner and scheduler

**Files:**
- Create: `src/suggestions/search.ts`
- Create: `src/suggestions/scheduler.ts`
- Test: `src/suggestions/search.test.ts`
- Test: `src/suggestions/scheduler.test.ts`

**Interfaces:**
- Consumes from T2: `listDueTopics`, `getTopic`, `markTopicSearched`, `insertSuggestions`, `SearchResult`. Also `RunYtDlp`.
- Produces:
  - **`src/suggestions/search.ts`:**
    - `buildSearchArgs(query: string, mode: "relevance" | "date"): string[]`
      - Arguments: `--flat-playlist --extractor-args youtube:lang=es --print "MIYUTU_RESULT %(.{id,title,channel,channel_id,duration,view_count,url})j"`.
      - Then `ytsearch10:<query>` for relevance, or `ytsearchdate10:<query>` for date.
    - `parseResultLine(line: string): SearchResult | null`
      - Returns null when the line has no prefix, the JSON is invalid, or the `id` or `title` is missing.
      - Non-numeric `duration` or `view_count` becomes null. An empty `channel_id` becomes null.
    - `searchTopic(run: RunYtDlp, query: string, mode): Promise<{ results: SearchResult[]; error: string | null }>`
      - On a non-zero exit, `error` is the last `ERROR:` line, or `yt-dlp exited <code>`.
      - A rejected `run` becomes an error too; it never throws.
  - **`src/suggestions/scheduler.ts`:**
    - `startSuggestionScheduler(deps: { db; run: RunYtDlp; now: () => Date; log: (m: string) => void; checkEveryMs?: number }): { seed(topicId: number): Promise<void>; runDue(): Promise<void>; stop(): void }`
    - Runs every search on one serial promise chain, so no two searches ever overlap.
    - `seed(id)` runs a relevance search for that topic when it is active.
    - `runDue()` runs `listDueTopics` in order.
    - Each search calls `insertSuggestions` on success, then `markTopicSearched` with `seeded: mode === "relevance"`.
    - Per-topic errors are logged and recorded, never thrown.
    - It calls `runDue()` once at start, then every `checkEveryMs` (default `SCHEDULER_CHECK_MS`).
    - `stop()` clears the timer.

- [ ] **Step 1: Write failing tests.**
  - `buildSearchArgs("viajes brasil", "date")`:
    - ends with `"ytsearchdate10:viajes brasil"`;
    - contains `"youtube:lang=es"`.
  - `parseResultLine`:
    - a valid line → the mapped object;
    - `'MIYUTU_RESULT {"id":"a","title":"t","duration":"NA"}'` → duration null;
    - `"MIYUTU_RESULT NA"` → null.
  - `searchTopic`, with a fake run that exits 1 with `ERROR: boom` → `{ results: [], error: "ERROR: boom" }`.
  - **Scheduler**, with a fake run that records its args and stays pending until released:
    - calling `seed(1)` while `runDue` is in flight does not start a second run until the first resolves;
    - after a relevance success, the topic is seeded and suggestions are inserted;
    - a failing topic gets `lastError` and the next topic is still searched.
- [ ] **Step 2: RED.** Run `node --test src/suggestions/search.test.ts src/suggestions/scheduler.test.ts`. It must FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: GREEN.** `npm test` passes.

### Task 4: Topics and suggestions API

**Files:**
- Modify: `src/server.ts`
- Test: `src/server.test.ts`

**Interfaces:**
- Consumes from T2:
  - `listTopics`, `getTopic`, `activateQuery`, `updateTopic`, `proposeTopics`, `TopicExistsError`;
  - `listSuggestions`, `dismissSuggestion`.
- Produces:
  - **`ServerDeps`** gains an optional `suggestions?: { seed(topicId: number): void }`. Routes call it fire-and-forget whenever a topic becomes active with `seededAt === null`.
  - **`JOB_SOURCES`** gains `"suggestion"`. The 400 message becomes `"source must be one of panel, url, extension, suggestion"`.
  - **Routes:**
    - `GET /api/topics` → `200 { topics }`. It calls `proposeTopics` first.
    - `POST /api/topics { query }` → returns `{ topic }`: 201 when created, 200 when reactivated. A non-string or a `RangeError` returns 400 `"invalid query"`.
    - `PATCH /api/topics/:id { status?, query? }` → `200 { topic }`.
      - A non-integer id or an unknown topic returns 404 `"not found"`.
      - A bad status (not one of `TopicStatus`) or a bad query returns 400 `"invalid topic"`.
      - A collision (`TopicExistsError`) returns 409 `"topic exists"`.
    - `GET /api/suggestions` → `200 { groups }`, from `listSuggestions`.
    - `POST /api/suggestions/:videoId/dismiss` → `200 { ok: true }`, or 404 `"not found"`.
  - POST, PATCH and dismiss are loopback-only and return 403 `"forbidden"` otherwise.

- [ ] **Step 1: Write failing tests** with `app.inject` and a fake `suggestions.seed` that records ids:
  - POST `{ query: "Viajes Brasil" }` → 201, `topic.query === "viajes brasil"`, and seed was called with its id;
  - a second POST → 200;
  - POST `{ query: "" }` → 400;
  - a non-loopback POST → 403;
  - PATCH a rename that collides → 409;
  - PATCH `{ status: "nope" }` → 400;
  - PATCH an unknown id → 404;
  - PATCH `{ status: "proposed" }` turns the topic off;
  - GET `/api/topics` includes the proposals computed from seeded `video_tags`;
  - GET `/api/suggestions` returns the groups;
  - dismiss → 200, and the suggestion is gone from the next GET; dismissing an unknown id → 404;
  - POST `/api/jobs` with `source: "suggestion"` → accepted.
- [ ] **Step 2: RED.** Run `node --test src/server.test.ts`. It must FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: GREEN.** `npm test` passes.

### Task 5: Panel — Sugeridos tab

**Files:**
- Modify: `public/index.html`
- Modify: `public/app.js`
- Modify: `public/styles.css`
- Test: `src/panel.test.ts`

**Interfaces:**
- Consumes the T4 routes. Shapes:
  - `Topic` is as defined in T2.
  - `groups` is `{ topic, items: Suggestion[] }[]`.
  - `Suggestion` has `videoId, title, channelId, channelTitle, duration, viewCount, url, topicId, rank, foundAt`.
- Produces:
  - **Nav tab** `<a href="#suggestions" data-view="suggestions">Sugeridos</a>`, placed between Videos and Descargas, and `section#view-suggestions`.
  - **Topic bar:**
    - **Proposed topics**, under the heading `Temas propuestos`: chips with `Activar`, which sends PATCH `status: "active"`, and `Descartar`, which sends PATCH `status: "dismissed"`.
    - **Active topics**, under the heading `Temas activos`:
      - chips with `Editar`, an inline rename that sends PATCH `query`, and `Apagar`, which sends PATCH `status: "proposed"`;
      - a warning mark whose `title` is `lastError` when the topic has one.
    - **A form** with an input (placeholder `Escribe un tema`) and the button `Agregar tema`, which sends POST `/api/topics`.
  - **One section per group**, headed by the topic query. Each card shows:
    - the thumbnail `https://i.ytimg.com/vi/<videoId>/mqdefault.jpg`, the title, the channel, the duration and the views;
    - `Descargar`, which sends POST `/api/jobs` `{ url, source: "suggestion" }`, then removes the card;
    - `Seguir canal`, only when `channelId` is set, which sends POST `/api/channels` `{ url: "https://www.youtube.com/channel/<channelId>" }`, then reloads;
    - `Descartar`, which sends POST `/api/suggestions/<videoId>/dismiss`, then removes the card.
  - **Empty states:**
    - no active topics: `Aún no tienes temas activos. Activa uno de los propuestos o escribe el tuyo.`
    - a group with no items: `Buscando videos para este tema…`
  - **`translateError`** gains `"topic exists"` → `"Ese tema ya existe"` and `"invalid query"` → `"Escribe un tema válido"`.

- [ ] **Step 1: Write failing tests** in the existing static style of `src/panel.test.ts`:
  - `index.html` contains `data-view="suggestions"` and `section id="view-suggestions"`;
  - `app.js` contains `/api/topics`, `/api/suggestions`, `/dismiss`, `"suggestion"`, `Temas propuestos`, `Temas activos`, `Agregar tema`, `Seguir canal`, `Ese tema ya existe`, `Aún no tienes temas activos`.
- [ ] **Step 2: RED.** Run `node --test src/panel.test.ts`. It must FAIL.
- [ ] **Step 3: Implement**, reusing `el`, `api`, the card styles and the chips.
- [ ] **Step 4: GREEN.** `npm test` passes.

### Task 6: Wire the scheduler and tag backfill into the service

**Files:**
- Modify: `src/main.ts`
- Test: `src/main.test.ts`

**Interfaces:**
- Consumes:
  - `startSuggestionScheduler` (T3);
  - `backfillTags` (T1);
  - `ServerDeps.suggestions` (T4).
- Produces, in `main()` after the worker starts:
  - **The scheduler** starts with `run: spawnYtDlp`.
  - **The tag backfill** runs in the background:
    - with `sleep` built on `setTimeout`, `cookiesBrowser` taken from settings, and `isStopped` tied to shutdown;
    - its completion is logged as `stored tags for <n> video(s)` when n > 0;
    - its failures are logged and never crash the process.
  - **`buildServer`** receives `suggestions: { seed: (id) => void scheduler?.seed(id) }`.
  - **`shutdown()`** calls `scheduler?.stop()`.
  - `main.ts` has side effects on import, so the test is static: it reads the source of `src/main.ts`.

- [ ] **Step 1: Write failing test** in `src/main.test.ts`, reading `src/main.ts` as text. It asserts the text contains `startSuggestionScheduler`, `backfillTags`, `suggestions:` and `scheduler?.stop()`.
- [ ] **Step 2: RED.** Run `node --test src/main.test.ts`. It must FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: GREEN.** `npm test` passes, and `npm run typecheck` passes.
