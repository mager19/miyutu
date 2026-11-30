// miYutu watch-text helpers: pure text parsing for the watch panel.
// Classic script, no DOM access, no imports. Everything is exposed through
// globalThis.WatchText so the same code can be unit tested with node:vm.

"use strict";

// `1:23`, `01:23` and `1:02:03`. Seconds must be two digits and in 0-59; the
// minutes must be < 60 when an hours part is present. Ratios like 16:9 and
// out-of-range values like 1:75 are not timestamps.
function parseTimestamp(text) {
  if (typeof text !== "string") return null;
  const m = text.match(/^(?:(\d{1,2}):(\d{2})|(\d+):(\d{2}):(\d{2}))$/);
  if (!m) return null;
  if (m[1] !== undefined) {
    const minutes = Number(m[1]);
    const seconds = Number(m[2]);
    if (seconds >= 60) return null;
    return minutes * 60 + seconds;
  }
  const hours = Number(m[3]);
  const minutes = Number(m[4]);
  const seconds = Number(m[5]);
  if (minutes >= 60 || seconds >= 60) return null;
  return hours * 3600 + minutes * 60 + seconds;
}

const TIME_HMS = /(\d+):(\d{2}):(\d{2})/y;
const TIME_MS = /(\d{1,2}):(\d{2})/y;

// Match a timestamp starting at index `i` of `text`. Returns
// { seconds, length } or null. The hours form is tried first so `1:23:45`
// is a single timestamp, not `1:23` followed by `:45`.
function matchTimestampAt(text, i) {
  TIME_HMS.lastIndex = i;
  let m = TIME_HMS.exec(text);
  if (m) {
    const hours = Number(m[1]);
    const minutes = Number(m[2]);
    const seconds = Number(m[3]);
    if (minutes < 60 && seconds < 60) {
      return { seconds: hours * 3600 + minutes * 60 + seconds, length: m[0].length };
    }
  }
  TIME_MS.lastIndex = i;
  m = TIME_MS.exec(text);
  if (m) {
    const minutes = Number(m[1]);
    const seconds = Number(m[2]);
    if (seconds < 60) return { seconds: minutes * 60 + seconds, length: m[0].length };
  }
  return null;
}

function isWordChar(ch) {
  return (ch >= "0" && ch <= "9") || (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_";
}

// A timestamp may only start on a word boundary. Also reject the `mm:ss` tail
// of a longer glued timestamp: in "foo1:02:03" the "1" is glued to "foo", so
// neither "1:02:03" (h:mm:ss) nor its "02:03" (mm:ss) tail is a timestamp.
function isTimestampStart(text, i) {
  if (i === 0) return true;
  if (isWordChar(text[i - 1])) return false;
  if (text[i - 1] === ":" && i >= 2 && text[i - 2] >= "0" && text[i - 2] <= "9") return false;
  return true;
}

// Match an http:// or https:// URL starting at index `i`. The body runs until
// whitespace, angle brackets or quotes; trailing punctuation `.,;:!?)` is left
// for the surrounding text.
function matchLinkAt(text, i) {
  if (!text.startsWith("http://", i) && !text.startsWith("https://", i)) return null;
  const len = text.length;
  let end = i;
  while (end < len) {
    const ch = text[end];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "<" || ch === ">" || ch === '"' || ch === "'") break;
    end += 1;
  }
  let stripped = end;
  while (stripped > i && /[.,;:!?)]/.test(text[stripped - 1])) stripped -= 1;
  if (stripped === i) return null;
  return { href: text.slice(i, stripped), length: stripped - i };
}

// Split a description into text, link and time segments. Links are only
// http(s); timestamps only match on word boundaries outside links, so ratios
// (16:9), trailing digits (1:23abc) and times inside URLs stay plain text.
function splitDescription(text) {
  if (typeof text !== "string") text = String(text ?? "");
  const segments = [];
  const len = text.length;
  let buf = "";
  const flush = () => {
    if (buf) {
      segments.push({ type: "text", value: buf });
      buf = "";
    }
  };
  let i = 0;
  while (i < len) {
    const link = matchLinkAt(text, i);
    if (link) {
      flush();
      segments.push({ type: "link", href: link.href, value: link.href });
      i += link.length;
      continue;
    }
    const ch = text[i];
    if (ch >= "0" && ch <= "9" && isTimestampStart(text, i)) {
      const time = matchTimestampAt(text, i);
      if (time && (i + time.length >= len || !isWordChar(text[i + time.length]))) {
        flush();
        segments.push({ type: "time", seconds: time.seconds, value: text.slice(i, i + time.length) });
        i += time.length;
        continue;
      }
    }
    buf += ch;
    i += 1;
  }
  flush();
  return segments;
}

// Index of the chapter under the playhead, or -1 before the first chapter.
// Chapters must be sorted by `start` (T1 normalization guarantees this);
// malformed or unsorted input returns -1 rather than guessing.
function currentChapterIndex(chapters, t) {
  if (!Array.isArray(chapters) || typeof t !== "number" || !Number.isFinite(t)) return -1;
  let index = -1;
  for (let i = 0; i < chapters.length; i++) {
    const chapter = chapters[i];
    if (!chapter || typeof chapter.start !== "number" || !Number.isFinite(chapter.start)) return -1;
    if (i > 0) {
      const previous = chapters[i - 1];
      if (!previous || typeof previous.start !== "number" || !Number.isFinite(previous.start) || chapter.start < previous.start) return -1;
    }
    if (t >= chapter.start) index = i;
  }
  return index;
}

globalThis.WatchText = {
  parseTimestamp,
  splitDescription,
  currentChapterIndex,
};
