# Suggestion Dates Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sugeridos cards show how long ago each video was published, and each group lists the newest videos first.

**Architecture:**
- yt-dlp flat listings switch to the results page with `youtubetab:approximate_date` and print `upload_date` and `timestamp`.
- The parser maps them to `publishedAt`.
- A new nullable `suggestions.published_at` column, added by an in-place migration, stores the date, and `listSuggestions` orders by it.
- The vanilla JS card prints the age with `timeAgo`.

**Tech Stack:** Node 22.20 TypeScript run directly (erasable syntax, `.ts` imports), `node:sqlite`, `node:test`, Fastify 5, vanilla JS.

**Spec:** `docs/superpowers/specs/2026-11-30-suggestion-dates-design.md`

## Global Constraints

- No new npm dependencies.
- Use `.ts` imports and erasable TypeScript only.
- UI copy is Spanish. Code, identifiers, comments and tests are English.
- `published_at` is an ISO date string `YYYY-MM-DD` or `NULL`. Never store a full timestamp.
- The migration must keep every existing row and column. It adds the column only when it is missing, so `openDb` on an already-migrated database is a no-op.
- Run tests with `npm test`. Run a single file with `node --test <file>`.

## Review Focus

1. **Migration safety:**
   - A database created by the old schema, with rows in it, opens, gains the column, and keeps its rows.
   - Opening it twice does not fail.
   - A fresh database has the column.
   - Owner: T1.
2. **Date parsing:**
   - Inputs to handle: `upload_date` `"20261103"`, `NA`, `null`, a malformed string like `"2026113"`, a valid `timestamp` only, a non-finite `timestamp`, and both present (`upload_date` wins).
   - The parser never throws.
   - Owner: T1.
3. **Search args:**
   - No listing passes `youtube:lang=es` any more.
   - Every listing passes `youtubetab:approximate_date`.
   - Relevance mode uses the results URL without `sp`.
   - Date mode keeps `sp=CAI%3D`.
   - Both modes cap at 10 results.
   - Owner: T1.
4. **Order and backfill:**
   - Dated rows come before undated ones, newest first.
   - Re-finding a stored video fills a `NULL` date without changing anything else.
   - Exclusions and the per-topic cap still work.
   - Owner: T1.
5. **Panel:**
   - The age is the first meta part only when `publishedAt` is set.
   - `timeAgo` returns `hace 1 año` at 12 months and `hace N años` beyond that.
   - Owner: T2.

---

### Task 1: Published date from search to storage and order

**Files:**
- Modify:
  - `src/suggestions/search.ts`
  - `src/store/suggestions.ts`
  - `src/db.ts`
- Test:
  - `src/suggestions/search.test.ts`
  - `src/store/suggestions.test.ts`
  - `src/db.test.ts`
  - `src/server.test.ts`

**Interfaces:**
- Produces:
  - `SearchResult.publishedAt: string | null`
  - `Suggestion.publishedAt: string | null`
  - `GET /api/suggestions` items carrying `publishedAt`

**Steps:**
- [ ] RED `search.test.ts`, args:
  - `buildSearchArgs(q, "relevance")` uses `https://www.youtube.com/results?search_query=<encoded q>` with `--playlist-end 10`.
  - `buildSearchArgs(q, "date")` uses the same URL plus `&sp=CAI%3D`.
  - `buildFeedArgs` keeps `:ytrec` and the cookies flag.
  - All three pass `--extractor-args youtubetab:approximate_date` and never `youtube:lang=es`.
  - The print template includes `upload_date` and `timestamp`.
- [ ] RED `search.test.ts`, parser: every date case in Review Focus 2, using the rule "upload_date `YYYYMMDD` → `YYYY-MM-DD`, else finite timestamp → UTC `YYYY-MM-DD`, else null".
- [ ] RED `db.test.ts`, migration. Create a database file with the OLD `suggestions` DDL (copied into the test) and insert one row. Then check:
  - `openDb` on that file adds `published_at` and keeps the row.
  - A second `openDb` does not throw.
  - Use a `mktemp`-style directory under `os.tmpdir()`, never the repo.
- [ ] RED `suggestions.test.ts`:
  - `insertSuggestions` stores `publishedAt`.
  - Re-inserting an existing video with a date fills a `NULL` `published_at`, leaves title, rank and status unchanged, and is not counted as inserted.
  - It never overwrites an existing non-null date.
  - `listSuggestions` orders newest first, undated last, then `found_at DESC, rank ASC`.
  - `listSuggestions` still applies the cap and exclusions.
- [ ] RED `server.test.ts`: `GET /api/suggestions` items include `publishedAt`.
- [ ] GREEN: implement in `search.ts`, `suggestions.ts` and `db.ts`. Put the column in the `CREATE TABLE` for fresh databases, and add the guarded `ALTER TABLE` for old ones.
- [ ] `npm test` passes.

**Acceptance:** `node --test src/suggestions/search.test.ts src/store/suggestions.test.ts src/db.test.ts src/server.test.ts` passes, and so does `npm test`.

---

### Task 2: Show the age on suggestion cards

**Depends on:** T1 (API contract only)

**Files:**
- Modify: `public/app.js` (the `suggestionCard` meta line and `timeAgo`)
- Test: `src/panel.test.ts`

**Interfaces:**
- Consumes: `item.publishedAt` from T1.

**Steps:**
- [ ] RED `panel.test.ts`. In the existing regex-over-source style, assert that:
  - `suggestionCard` pushes `timeAgo(item.publishedAt)` as the first meta part, guarded by `item.publishedAt`;
  - `timeAgo` has a years branch that produces `hace 1 año` and `hace ${years} años`.
- [ ] RED `panel.test.ts`, behaviour. Extract `timeAgo` from `public/app.js` source with a regex and evaluate it in `node:vm`, then check:
  - 400 days ago → `hace 1 año`
  - 800 days ago → `hace 2 años`
  - 45 days ago → `hace 1 mes`
  - 5 days ago → `hace 5 d`
- [ ] GREEN:
  - Add the age as the first meta part when `item.publishedAt` is set.
  - Add the years branch to `timeAgo` (`months >= 12` → years = `Math.floor(days / 365)`, at least 1).
- [ ] `npm test` passes.

**Acceptance:** `node --test src/panel.test.ts` passes, and so does `npm test`.
