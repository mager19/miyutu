# Guardados (saved videos) — design

Status: approved by the owner on 2026-11-23.

## Intent

The owner watches downloaded videos in Plex and cleans the `yutu` folder by hand. Some videos are worth keeping after watching them. Today they would be lost in the cleanup.

"Guardados" lets the owner mark a downloaded video as saved and add free tags and a comment, so it is easy to find again. Saving moves the file out of the channel folder so manual cleanup never touches it.

## Goals

- Save any video that miYutu downloaded (job status `done`) and that is still on disk.
- Moving the file:
  - Saving moves the video and its sidecar thumbnail to `<libraryRoot>/Guardados/<Channel>/`.
  - Plex shows that folder as one more "show" named **Guardados**.
  - No new Plex library is needed.
- Each saved video has:
  - free tags, with suggestions taken from the tags already in use;
  - one free-text comment.
- A new **Guardados** view in the panel:
  - a grid of saved videos;
  - filter by tag;
  - text search over title and comment;
  - editing of tags and comment.
- **Quitar de guardados** moves the files back to their original path and removes the saved record.

## Non-goals

- A built-in video player. This is the next spec.
- Saving videos that miYutu did not download, or that are no longer on disk.
- A separate Plex library.
- Syncing tags or comments to Plex.

## Approaches considered

1. **Inside `yutu/Guardados/` (chosen by the owner).** Nothing changes in Plex. The trade-off is that Plex lists "Guardados" as a show next to the real channels.
2. A separate folder and a separate Plex library. It is cleaner in Plex but needs one-time Plex setup, and the owner rejected it.
3. Outside Plex entirely. The files are kept but are not watchable on the TV.

## Behavior

### Saving: from Descargas

- Every `done` job in the Descargas view gets a **Guardar** button.
- A job that is already saved shows a **Guardado** badge instead.
- The button opens a small form with two fields: tags (free text with suggestions) and a comment. Both fields are optional.
- On submit, the server:
  1. Checks that the job exists and its status is `done`. Otherwise it rejects the request.
  2. Checks that the job is not already saved. Otherwise it answers 409.
  3. Checks that `file_path` exists on disk. If not, it answers 404 and the panel shows "El archivo ya no existe".
  4. Computes the target path `<libraryRoot>/Guardados/<Channel>/<same file name>`, where `<Channel>` is the name of the original channel folder (the parent of `Season YYYY`).
  5. Refuses with 409 if a file already exists at the target.
  6. Creates the directory and moves the video with `rename`. Then it moves the sibling thumbnail (same base name, `.jpg`) if it exists.
  7. Updates `jobs.file_path` to the new path and inserts the saved record, which stores `original_path`.

### Tags

- Normalization: trim, collapse inner whitespace, lowercase.
- Duplicate tags on one video are removed.
- An empty tag is dropped.
- Suggestions come from every distinct tag in use.

### Guardados view

- New nav tab **Guardados**, placed between Descargas and Canales.
- Grid cards show the thumbnail, title, channel, tags as chips, the start of the comment, and the save date.
- Filter by one tag. The view also has a text search, matched case-insensitively against title and comment.
- Editing tags and the comment works inline on the card or in the same form used for saving.
- **Quitar de guardados** asks for inline confirmation, then:
  - moves the video and thumbnail back to `original_path`;
  - updates `jobs.file_path`;
  - deletes the saved record.
- If `original_path` is occupied, the panel shows an error and nothing moves.
- If the saved file was deleted by hand:
  - the card shows "El archivo ya no existe";
  - **Quitar de guardados** then just deletes the record.

### Plex poster for Guardados

- `<libraryRoot>/Guardados/poster.jpg` comes from a static image bundled in the repo.
- It is copied only if missing, the same "never overwrite" rule as the channel covers.
- The startup cover backfill must skip the `Guardados` folder so it never receives a channel avatar.

## Data

New tables, created with `CREATE TABLE IF NOT EXISTS` in `src/db.ts`:

- `saved`:
  - `id` INTEGER PK;
  - `job_id` INTEGER UNIQUE NOT NULL;
  - `video_id` TEXT NOT NULL;
  - `original_path` TEXT NOT NULL;
  - `comment` TEXT NOT NULL DEFAULT '';
  - `saved_at` TEXT;
  - `updated_at` TEXT.
- `saved_tags`:
  - `saved_id` INTEGER NOT NULL;
  - `tag` TEXT NOT NULL;
  - PRIMARY KEY on `(saved_id, tag)`.

## API

All mutating routes are accepted from loopback only, like `PUT /api/settings`, because they move files.

| Route | Purpose |
|---|---|
| `GET /api/saved?tag=&q=` | List saved videos with tags, comment, title, channel and file status |
| `POST /api/saved` `{ jobId, tags, comment }` | Save: validate, move, record |
| `PATCH /api/saved/:id` `{ tags?, comment? }` | Edit tags or comment |
| `DELETE /api/saved/:id` | Unsave: move back, delete record |
| `GET /api/tags` | Distinct tags, for suggestions |

`GET /api/jobs` adds a `savedId` field (`null` when the job is not saved), so Descargas can show the badge.

## Left to the builder

- The exact card layout and form styling. Follow the current dark design and Spanish copy.
- The bundled poster image.
- Whether the tag input is chips or a comma-separated text field.
