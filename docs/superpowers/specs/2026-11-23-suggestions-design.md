# Topic-based suggestions — design

Status: approved by the owner on 2026-11-23. Calls marked *(Builder's call.)* were settled by the designer after the builder check.

## Intent

Today miYutu only knows the channels the owner follows. The owner wants to discover **similar videos from other channels**, grouped by the themes they actually watch. For example, if they watch travel guides about the United States or Brazil, miYutu should find more videos on those themes.

The themes are **proposed by miYutu and confirmed by the owner**. miYutu proposes topics from what the owner downloads, watches and saves. The owner activates, edits or writes topics, and only active topics are searched.

## Goals

- **Capture video tags.** miYutu stores the YouTube tags of every downloaded video, and backfills them once for downloads that already exist.
- **Propose topics** by counting local tags. The owner activates, edits or dismisses each proposal, or writes a topic by hand.
- **Search each active topic with yt-dlp**, with no API key, in Spanish:
  - **On activation:** one "best of" search by relevance (`ytsearch10:<query>`).
  - **Afterwards:** once a day, one search for new videos by date (`ytsearchdate10:<query>`).
- **A new Sugeridos tab:**
  - the topic list at the top: proposed topics, and active topics with edit and turn-off controls, plus a field to write a topic;
  - below it, suggested videos grouped by topic.
- **Each suggestion has three actions:**
  - **Descargar** queues the video like any other download.
  - **Seguir canal** follows its channel.
  - **Descartar** hides it for good.
- **A suggestion is never shown when:**
  - its channel is followed;
  - it was already downloaded;
  - it was dismissed;
  - it is a Short.

## Non-goals

- AI or LLM-based topic detection. The owner chose local counting (option A).
- The YouTube Data API, or anything that needs an API key.
- YouTube's own personalized recommendations, read through the owner's cookies.
- A search schedule per topic, or a configurable result count.
- Suggesting Shorts.

## Anti-goals

- Suggestions that repeat what Destacados already shows, which happens if videos from followed channels leak through.
- A dismissed video, or a dismissed topic proposal, coming back.
- Titles arriving auto-translated to English.
- Search failures that break the poller, the download worker or the panel.

## Approaches considered

1. **Local tag counting (chosen).** miYutu counts tags repeated across the owner's videos and adds their Guardados tags. Proposals are a bit raw (for example "subastas colombia"), but the owner confirms and edits every topic. It is free, deterministic and has no external dependency.
2. **An LLM (the Claude API) reads titles and tags.** Its topics are better worded, such as "viajes por Brasil". It was rejected: it needs an API key, costs money per run and adds an external dependency. Because the owner confirms every topic anyway, its advantage is small.

## Decisions

### Mode

The search mode is **mixed**:
- when a topic is activated, miYutu runs one relevance search, "lo mejor del tema";
- after that, it runs only daily date searches, "novedades".

### Data

**`video_tags(video_id TEXT, tag TEXT, PRIMARY KEY(video_id, tag))`**
- It stores the normalized tags of downloaded videos: trimmed, lowercased, inner whitespace collapsed.
- Tags are captured at download time with an extra yt-dlp `--print`.
- A one-time backfill fills them for existing `done` jobs that have no tags yet. It runs yt-dlp `--skip-download` once per video, sequentially, at startup.
- The backfill is best effort: a failure is logged and skipped.
- *(Builder's call.)* The backfill runs in the background after startup, with a 2 s pause between videos. It reuses the existing yt-dlp settings (cookies, `--remote-components`).

**`topics`** columns:
- `id` INTEGER PK;
- `query` TEXT NOT NULL UNIQUE, normalized;
- `status`: `proposed`, `active` or `dismissed`;
- `origin`: `auto` or `manual`;
- `seeded_at` TEXT NULL: when the relevance search ran;
- `last_searched_at` TEXT NULL;
- `last_error` TEXT NULL;
- `created_at` TEXT NOT NULL.

**`suggestions`** columns:
- `video_id` TEXT PK;
- `topic_id` INTEGER NOT NULL;
- `title` TEXT NOT NULL;
- `channel_id` TEXT;
- `channel_title` TEXT;
- `duration` REAL NULL;
- `view_count` INTEGER NULL;
- `rank` INTEGER NOT NULL: the position in the yt-dlp results. *(Builder's call.)*
- `found_at` TEXT NOT NULL;
- `status`: `new` or `dismissed`.

### Topic proposal (algorithm)

The tag sources are:
- the tags of every video with a `done` job;
- the owner's Guardados tags.

The score of a tag is the number of distinct videos that carry it, plus 2 for each saved video that has it as a Guardados tag. Guardados tags are normalized the same way as video tags. *(Builder's call.)*

A tag is **excluded** when:
- it appears in fewer than 2 videos, unless it is a Guardados tag;
- it equals or contains the normalized title of a channel of any of the owner's jobs or followed channels (for example "diego andariego"). The match is one-directional: the tag contains the channel title. A tag that is only part of a channel title is kept. *(Builder's call.)*
- it is shorter than 3 characters;
- a topic with that query already exists in any status. This is what keeps dismissed proposals from coming back.

YouTube categories, such as "People & Blogs", are not used.

The top 10 tags by score become `proposed` topics. Proposals are recomputed when the Sugeridos tab loads and after each backfill.

### Search

- **Command:** `yt-dlp --flat-playlist --extractor-args youtube:lang=es --print <fields> "ytsearch10:<query>"`, or `ytsearchdate10:` for the daily search.
- **Fields read:** id, title, channel, channel_id, duration, view_count.
- **Activating a topic** runs its relevance search immediately, then sets `seeded_at`.
- **The daily scheduler** runs one search per active topic whose `last_searched_at` is older than 24 h. It runs sequentially, one topic at a time, and never in parallel with itself.
- **A failed search** records `last_error` on the topic, which the panel shows. It never throws out of the scheduler.
- **Each result is skipped** when:
  - it is a Short: duration < 60 s, or a `/shorts/` URL;
  - its channel is followed;
  - it has a job;
  - it is already in `suggestions`, in any status.
- **Ranking within a topic:**
  - relevance results keep yt-dlp's order, through `rank`;
  - date results are newest first, by `found_at`, then `rank`.
- **"Followed" means a row exists in `channels`, active or paused.** *(Builder's call.)* Paused channels are still the owner's channels, so their videos are excluded too.

### API

All mutating routes are loopback-only and return 403 `"forbidden"` otherwise, the same as the saved routes.

| Route | Purpose |
|---|---|
| `GET /api/topics` | List topics by status. Computes proposals first |
| `POST /api/topics` `{ query }` | Create a manual topic as `active`, and seed it |
| `PATCH /api/topics/:id` `{ status?, query? }` | Activate (which seeds it), turn off, dismiss, or rename |
| `GET /api/suggestions` | List `new` suggestions of active topics, grouped by topic, with the exclusions applied at read time too |
| `POST /api/suggestions/:videoId/dismiss` | Mark a suggestion `dismissed` |

- **Exclusions at read time:** they apply to stored rows. If a job is deleted or a channel is unfollowed, its suggestions can reappear. *(Builder's call.)*
- **POST a query that already exists:** the topic is set to `active` and seeded, whatever its previous status, and the route returns 200. A rename that collides with an existing query returns 409 `"topic exists"`. *(Builder's call.)*
- **Turning off** a topic sets it back to `proposed`. A turned-off topic stops being searched; its suggestions stay hidden until it is reactivated.
- **Renaming** a topic resets `seeded_at`, so the next activation or search re-seeds it.
- **Descargar** reuses `POST /api/jobs` with a new job source, `suggestion`. The source is added to `JobSource` and to the route's accepted values; nothing else depends on it.
- **Seguir canal** reuses `POST /api/channels` with `https://www.youtube.com/channel/<channel_id>`. When a result has no `channel_id`, the card hides Seguir canal. *(Builder's call.)*

### Panel

- A new **Sugeridos** tab.
- **Topic bar:**
  - proposed topics as chips with **Activar** and **Descartar**;
  - active topics as chips with edit and **Apagar**;
  - a text field to add a topic;
  - an error indicator on topics with `last_error`.
- **Suggestion grid**, with one section per active topic. Each card has the thumbnail, title, channel, duration and views, plus **Descargar**, **Seguir canal** and **Descartar**.
- **Empty states**, in Spanish: no active topics, and a topic with no results yet.

## Left to the builder

- Layout and styling of the Sugeridos tab, following the current dark design.
- The exact yt-dlp `--print` field syntax, and how the download run captures tags alongside `MIYUTU_FILE`.
- Where the daily scheduler lives, for example a module beside the poller with its own timer that checks hourly.
