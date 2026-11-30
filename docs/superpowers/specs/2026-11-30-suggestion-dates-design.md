# Suggestion Dates Design

**Date:** 2026-11-30
**Status:** Draft, pending owner review

## Problem

Sugeridos cards do not say how old a video is, and each group is listed in the order YouTube returned it. The owner's request, verbatim: "en los sugeridos, necesito primero mostrar hace cuanto se publicó, y un ordenamiento". When asked which sort orders they want, the owner chose only **"Más recientes"**.

Scope:

1. Each suggestion card shows how long ago the video was published.
2. Inside each group, suggestions are listed newest first.

There is no sort selector, because the owner asked for one order only.

## Where the date comes from

Verified with yt-dlp on 2026-11-30:

| Source | `upload_date` / `timestamp` in `--flat-playlist` |
|---|---|
| `ytsearch10:<query>` | none |
| results page URL, with `youtube:lang=es` | none |
| results page URL, without `lang=es`, with `--extractor-args youtubetab:approximate_date` | yes (approximate, e.g. `20261103`) |

The date is approximate because it is parsed from YouTube's relative text ("3 days ago", "1 year ago"). The parser only understands English text, which is why `lang=es` has to go.

Changes to the yt-dlp arguments:

- **Topic searches, both modes:** use the results page URL (`https://www.youtube.com/results?search_query=<q>`, plus `&sp=CAI%3D` in date mode) with `--playlist-end 10`. Drop `youtube:lang=es` and add `youtubetab:approximate_date`.
  - The visible change is that titles come in their original language instead of YouTube's Spanish translation.
- **Home feed (`:ytrec`):** the same extractor-arg change.
  - Not verified, because the feed needs browser cookies that this environment cannot read. If the feed brings no date, those cards simply show no age.
- **`RESULT_PRINT`:** add `upload_date` and `timestamp`.

## Storage

- Add a nullable `published_at TEXT` (ISO date `YYYY-MM-DD`) column to `suggestions`.
  - `openDb` adds it with `ALTER TABLE suggestions ADD COLUMN published_at TEXT` only when `PRAGMA table_info(suggestions)` does not list it, so existing databases migrate in place.
  - Existing rows keep their data and get `NULL`.
- `SearchResult` gains `publishedAt: string | null`, built from `upload_date` (`YYYYMMDD` → `YYYY-MM-DD`). If that is missing, it is built from a finite `timestamp` (UTC date). If neither is present, it is `null`.
- `insertSuggestions` stores `publishedAt` on new rows.
  - When a result is already stored and its row has `published_at IS NULL`, it fills the date in. Nothing else on that row changes, and the row does not count as inserted.
  - This lets rows from before this change get a date on the next search.

## Order

`listSuggestions` orders each topic's rows as follows:

- `published_at` descending, with `NULL` rows last;
- then `found_at DESC, rank ASC` as today.

The per-topic cap (`SUGGESTIONS_PER_TOPIC`) is applied after this order.

## API

`GET /api/suggestions` items gain `publishedAt: string | null`. Nothing else changes.

## Panel

- The card's meta line starts with the age, then channel, duration and views. For example: `hace 3 d · Canal · 12:34 · 42 mil vistas`.
- The age comes from the existing `timeAgo`. When `publishedAt` is `null`, the age is left out.
- `timeAgo` gains years: 12 months or more becomes `hace 1 año` / `hace N años`. This also changes the Descargas "Publicado hace …" text for old videos, which is intended.

## Out of scope

- A sort selector or other orders (views, relevance, duration).
- Exact publish dates (one extra yt-dlp call per video).
