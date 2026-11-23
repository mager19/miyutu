# Guardados Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the owner save downloaded videos with tags and a comment, moving each file to `<libraryRoot>/Guardados/<Channel>/`, and browse them in a new "Guardados" panel view.

**Architecture:**
- A new SQLite store (`saved`, `saved_tags`) holds the records.
- A file module computes target paths and moves video and thumbnail pairs.
- Fastify routes tie the two together; mutating routes are loopback only.
- The vanilla JS panel gets a Guardar form in Descargas and a Guardados view.

**Tech Stack:** Node 22.20 running TypeScript directly (erasable syntax, `.ts` imports), `node:sqlite`, `node:test`, Fastify 5, vanilla JS, ffmpeg (asset generation only).

**Spec:** `docs/superpowers/specs/2026-11-23-guardados-design.md`

## Global Constraints

- No new npm dependencies.
- Imports use the `.ts` extension. Only erasable TypeScript syntax is allowed: no enums, no parameter properties, no namespaces.
- UI copy is Spanish, matching the existing panel. Code, identifiers, comments and tests are English.
- Folder name is exactly `Guardados`. Poster file name is exactly `poster.jpg`.
- Every mutating `/api/saved` route rejects non-loopback callers with 403, the same rule `PUT /api/settings` uses (`isLoopback` in `src/server.ts`).
- Tag normalization: trim, collapse inner whitespace to one space, lowercase, drop empty values, de-duplicate.
- A move never overwrites an existing file.
- Run tests with `npm test`. Focused runs use `node --test <file>`.

## Review Focus

1. **File names with unusual characters.** Example: `Jay E ｜ RoboNuggets` (fullwidth bar), titles with `'`, `&`, emoji. Save and unsave must round-trip byte-identical paths. Owner: T2.
2. **A video with no sibling `.jpg`.** The move still succeeds and only the video moves. Owner: T2.
3. **Double-click on Guardar.** A second `POST /api/saved` for the same job answers 409 and leaves the files untouched. Owner: T3.
4. **The saved file was deleted by hand.**
   - `GET /api/saved` reports `fileExists: false`.
   - `DELETE` only removes the record and answers 200.
   - Owner: T3.
5. **The startup cover backfill on a library that already contains `Guardados/`.**
   - The `Guardados` folder must not get a channel avatar.
   - Only the bundled poster is used.
   - Owner: T2.

---

### Task 1: Saved store and tag normalization

**Files:**
- Create: `src/store/saved.ts`
- Modify: `src/db.ts`
- Modify: `src/store/jobs.ts`
- Test: `src/store/saved.test.ts`
- Test: `src/store/jobs.test.ts`

**Interfaces:**
- Consumes:
  - the `jobs` table;
  - `openDb` / the schema function in `src/db.ts`.
- Produces:
  - `normalizeTags(raw: string[]): string[]`
  - `type SavedRow = { id: number; jobId: number; videoId: string; title: string | null; channelTitle: string | null; filePath: string | null; originalPath: string; comment: string; tags: string[]; savedAt: string; updatedAt: string }`
  - `insertSaved(db, s: { jobId: number; videoId: string; originalPath: string; comment: string; tags: string[] }, now: Date): SavedRow`
  - `getSaved(db, id: number): SavedRow | null`
  - `getSavedByJobId(db, jobId: number): SavedRow | null`
  - `listSaved(db, f: { tag?: string; q?: string }): SavedRow[]`
    - Newest `savedAt` first.
    - `tag` is an exact match after normalization.
    - `q` is a case-insensitive substring match on title or comment.
  - `updateSaved(db, id: number, patch: { tags?: string[]; comment?: string }, now: Date): SavedRow | null`
  - `deleteSaved(db, id: number): void`, which also deletes its tags.
  - `listTags(db): string[]`, distinct and sorted ascending.
  - `setJobFilePath(db, jobId: number, filePath: string, now: Date): void` in `src/store/jobs.ts`.
- Schema in `src/db.ts`:
  - `saved(id INTEGER PRIMARY KEY AUTOINCREMENT, job_id INTEGER NOT NULL UNIQUE, video_id TEXT NOT NULL, original_path TEXT NOT NULL, comment TEXT NOT NULL DEFAULT '', saved_at TEXT NOT NULL, updated_at TEXT NOT NULL)`
  - `saved_tags(saved_id INTEGER NOT NULL, tag TEXT NOT NULL, PRIMARY KEY (saved_id, tag))`
  - Both use `CREATE TABLE IF NOT EXISTS`.

- [ ] **Step 1: Write failing tests.** Use an in-memory db.
  - `normalizeTags(["  Recetas ", "recetas", "", "Cocina  Fácil"])` → `["recetas", "cocina fácil"]`.
  - `insertSaved` then `getSaved` returns the tags normalized and the title and channel joined from `jobs`.
  - A second `insertSaved` with the same `jobId` throws.
  - `listSaved({ tag: "Recetas" })` returns only the rows tagged `recetas`.
  - `listSaved({ q: "PATIO" })` matches the title `"Entré a un patio de subastas"`, and also matches a comment substring.
  - `updateSaved(id, { tags: ["a"] })` replaces the tags, keeps the comment and bumps `updatedAt`.
  - `updateSaved` on an unknown id returns `null`.
  - `deleteSaved` removes the row and its tags, and `listTags` no longer lists them.
  - In `jobs.test.ts`: `setJobFilePath` changes `getJob(id).filePath`.
- [ ] **Step 2: Confirm RED.** Run `node --test src/store/saved.test.ts src/store/jobs.test.ts`. Expected: FAIL (module not found or missing export).
- [ ] **Step 3: Implement.** Write the schema, `src/store/saved.ts` and `setJobFilePath`. Insert and update run in a transaction (`BEGIN`/`COMMIT`).
- [ ] **Step 4: Confirm GREEN.** Run `npm test`. Expected: all pass.

### Task 2: File moves and the Guardados poster

**Files:**
- Create: `src/library/saved-files.ts`
- Create: `assets/guardados-poster.jpg`
- Modify: `src/download/cover.ts`
- Test: `src/library/saved-files.test.ts`
- Test: `src/download/cover.test.ts`

**Interfaces:**
- Consumes: nothing from T1.
- Produces:
  - `SAVED_DIR = "Guardados"`
  - `class FileMoveError extends Error { code: "missing" | "exists" }`
  - `savedTargetPath(libraryRoot: string, filePath: string): string`
    - Returns `join(libraryRoot, "Guardados", basename(dirname(dirname(filePath))), basename(filePath))`.
    - The channel folder is the grandparent of the file, since its parent is `Season YYYY`.
  - `thumbnailSibling(videoPath: string): string`, the same path with the extension replaced by `.jpg`.
  - `moveWithThumbnail(from: string, to: string): Promise<void>`
    - Throws `FileMoveError("missing")` if `from` does not exist.
    - Throws `FileMoveError("exists")` if `to` exists.
    - Otherwise it creates `dirname(to)` recursively, renames the video, and renames the thumbnail when it exists.
    - After moving, it removes the source directory if it is now empty and is inside a `Guardados` folder.
  - `ensureSavedPoster(libraryRoot: string, assetPath: string): Promise<void>`
    - Copies the asset to `<libraryRoot>/Guardados/poster.jpg` when that file is missing.
    - Never overwrites.
- `backfillCovers` in `cover.ts` skips the directory entry named `Guardados`.
- Asset: a 1000x1500 JPEG under 200 KB, made with an ffmpeg `lavfi` source. ffmpeg has no `drawtext`, so a dark gradient with no text is fine.

- [ ] **Step 1: Write failing tests.** Use a `mktemp`-style dir from `fs.mkdtemp(os.tmpdir())`.
  - `savedTargetPath("/lib", "/lib/Jay E ｜ RoboNuggets/Season 2026/Jay E ｜ RoboNuggets - 2026-11-20 - T [abc].mp4")` → `"/lib/Guardados/Jay E ｜ RoboNuggets/Jay E ｜ RoboNuggets - 2026-11-20 - T [abc].mp4"`.
  - Moving a video plus its `.jpg` sibling moves both, and the sources no longer exist.
  - Moving a video without a `.jpg` sibling succeeds.
  - A missing source rejects with code `missing`.
  - An existing target rejects with code `exists`, and both files remain where they were.
  - Moving back out of `Guardados/<Channel>/` leaves no empty `<Channel>` dir. The original `Season YYYY` dir is never deleted.
  - `ensureSavedPoster` copies once. A second call with a different asset does not overwrite.
  - In `cover.test.ts`: `backfillCovers` over a root containing `Guardados/` with a video never calls `resolve` for it.
- [ ] **Step 2: Confirm RED.** Run `node --test src/library/saved-files.test.ts src/download/cover.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the module, the backfill skip and the asset.
- [ ] **Step 4: Confirm GREEN.** Run `npm test`. Expected: all pass.

### Task 3: Saved API routes

**Files:**
- Modify: `src/server.ts`
- Modify: `src/main.ts`
- Test: `src/server.test.ts`

**Interfaces:**
- Consumes:
  - T1: `insertSaved`, `getSaved`, `getSavedByJobId`, `listSaved`, `updateSaved`, `deleteSaved`, `listTags`, `normalizeTags`, `setJobFilePath`.
  - T2: `savedTargetPath`, `moveWithThumbnail`, `ensureSavedPoster`, `FileMoveError`.
- Produces:
  - `ServerDeps` gains `savedPosterAsset: string`. `main.ts` passes the absolute path of `assets/guardados-poster.jpg`.
  - `GET /api/saved?tag=&q=` → `200 { saved: (SavedRow & { fileExists: boolean })[] }`
  - `POST /api/saved { jobId: number, tags?: string[], comment?: string }` → `201 { saved: SavedRow }`. Errors:
    - 403 `"forbidden"` for non-loopback;
    - 400 `"invalid jobId"`;
    - 404 `"job not found"`;
    - 400 `"job not done"`;
    - 409 `"already saved"`;
    - 404 `"file not found"`;
    - 409 `"target exists"`;
    - 400 `"library root not set"`.
  - On success: move first, then `setJobFilePath` and `insertSaved`, then `ensureSavedPoster`. Poster failure is logged and ignored.
  - `PATCH /api/saved/:id { tags?, comment? }` → `200 { saved }`. Errors: 404 `"not found"`, 403 for non-loopback. `comment` must be a string of at most 5000 chars, otherwise 400.
  - `DELETE /api/saved/:id` → `200 { ok: true }`.
    - When the saved file exists, it moves back to `originalPath` and updates `jobs.file_path`. If `originalPath` is occupied, it answers 409 `"original path occupied"` and nothing changes.
    - When the saved file is missing, it only deletes the record.
    - Non-loopback callers get 403.
  - `GET /api/tags` → `200 { tags: string[] }`
  - `GET /api/jobs` items gain `savedId: number | null`.

- [ ] **Step 1: Write failing tests** with `app.inject`, a temp library root and a `done` job whose file exists.
  - Save → 201. The file now sits under `Guardados/<Channel>/` and `GET /api/jobs` shows `savedId`.
  - Saving the same job again → 409 `"already saved"`.
  - Save with the file deleted → 404 `"file not found"`.
  - Save from `remoteAddress: "192.168.1.5"` → 403.
  - PATCH tags → normalized tags are returned. `GET /api/tags` lists them.
  - DELETE → the file is back at its original path and the record is gone.
  - DELETE after manually removing the saved file → 200 and the record is gone.
  - DELETE when the original path is occupied → 409 and the file stays in `Guardados`.
- [ ] **Step 2: Confirm RED.** Run `node --test src/server.test.ts`. Expected: FAIL (404 on the new routes).
- [ ] **Step 3: Implement** the routes and wire `savedPosterAsset` in `main.ts`.
- [ ] **Step 4: Confirm GREEN.** Run `npm test`. Expected: all pass.

### Task 4: Panel — Guardar form and Guardados view

**Files:**
- Modify: `public/index.html`
- Modify: `public/app.js`
- Modify: `public/styles.css`
- Test: `src/panel.test.ts`

**Interfaces:**
- Consumes: the T3 routes and `savedId` on jobs.
- Produces:
  - A view `saved` at hash `#saved`.
    - The nav link text is `Guardados`, placed between Descargas and Canales.
    - Add it to `VIEWS` in `app.js`.
  - In Descargas, every job with `status === "done"` shows one of two things:
    - a `Guardar` button when `savedId === null`;
    - a `Guardado` badge linking to `#saved` otherwise.
  - The Guardar form, reused for editing:
    - a tags input with suggestions from `GET /api/tags` (a `<datalist>` is acceptable);
    - a `Comentario` textarea;
    - `Guardar` and `Cancelar` buttons.
  - Guardados view:
    - a tag filter (`Todas las etiquetas` plus one option per tag);
    - a search input with placeholder `Buscar en título y comentario`;
    - a grid of cards showing thumbnail, title, channel, tag chips, the comment (clamped to 3 lines) and `timeAgo(savedAt)`;
    - per card: `Editar` and `Quitar de guardados`, the latter with an inline confirm like channel removal;
    - cards whose `fileExists` is false show `El archivo ya no existe`;
    - empty state: `Aún no hay videos guardados.`
  - `translateError` maps:
    - `file not found` → `El archivo ya no existe`;
    - `already saved` → `Este video ya está guardado`;
    - `target exists` → `Ya existe un archivo con ese nombre en Guardados`;
    - `original path occupied` → `Ya existe un archivo en la carpeta original`.

- [ ] **Step 1: Write failing tests** in `src/panel.test.ts`, following its existing static-asset style:
  - `index.html` has `a[href="#saved"]` with the text `Guardados` and a `section#view-saved`;
  - `app.js` contains `"saved"` in `VIEWS` and the four `translateError` strings.
- [ ] **Step 2: Confirm RED.** Run `node --test src/panel.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the HTML, the JS and the CSS, reusing the existing card, chip, panel, message and confirm patterns.
- [ ] **Step 4: Confirm GREEN.** Run `npm test`. Expected: all pass. Then do a manual check after `launchctl kickstart -k gui/$(id -u)/com.miyutu.agent`:
  - save one downloaded video;
  - see it in Plex under "Guardados";
  - unsave it and see it back in its channel.
