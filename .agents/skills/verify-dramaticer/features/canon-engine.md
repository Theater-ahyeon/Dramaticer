# Canon engine & anti-spoiler cursor

Canon engine & anti-spoiler cursor (Wave 3 on-demand module `native.canon`, default OFF) lets a user import long-form `.epub` / `.txt` source texts into the Canon library (`CanonShelfPanel`), browse chapters and paragraph slices (`CanonChapterPreview`), start a story anchored to any chapter/paragraph, and control the anti-spoiler canon cursor (`CanonCursorBar`) with butterfly-deviation tracking inside Play.

## Sub-features

- `canon-zero-overhead-when-off` hides `next-shelf-tab-canon` and makes zero `/api/canon/*` requests while `native.canon` is disabled.
- `canon-shelf-import-and-preview` enables `native.canon`, opens `/canon` (`canon-shelf-panel`), imports a synthetic `.txt`/`.epub` via `canon-import-input`, lists books (`canon-book-item-<id>`) and chapters (`canon-chapters-list` → `canon-chapter-item-<ordinal>`), renders `canon-chapter-preview`, and lets the user edit a chapter's title/kind in the preview (`canon-chapter-title-input`, `canon-chapter-kind-select`, `canon-chapter-save-btn`; PATCH `/api/canon/books/<bookId>/chapters/<chapterId>`).
- `canon-start-and-cursor-bar` starts from a chapter via `canon-start-from-chapter-btn` (`CanonChapterPreview.tsx:59-110`). When the book has a completed compilation and a matching non-interlude event, it calls `api.startCanonStory({ bookId, startEventId })` (server-bound `story_canon` + cursor); otherwise it calls `api.createStory` and writes a local cursor with `saveLocalCanonCursor` (no server binding). Both paths navigate to `/stories/<id>/play` and render `canon-cursor-bar`, `canon-anti-spoiler-toggle`, and `canon-butterfly-deviation`; only a server-bound story replaces `next-branch-dropdown-btn` with `next-canon-track-badge` (`原著轨` / `蝴蝶轨·已改写`, `NextPlayView.tsx:294-300`).

## How to get to it (user POV)

- Enable `原著同人引擎` (`next-settings-module-toggle-native.canon`) on `/settings`, or drop an `.epub`/`.txt` onto `/` and accept `next-shelf-canon-prompt`.
- Open `原著库` (`next-shelf-tab-canon`) on `/` or navigate directly to `/canon`.
- Select a book and chapter, adjust paragraph slice/title/identity if desired, and click `从该章切入开局` (`canon-start-from-chapter-btn`).

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) and logged in.
- A small synthetic `.txt` file with 2 chapters (e.g., `第一章 ...` / `第二章 ...`) written inside `.tmp-verify-dramaticer/runs/<runId>/` (never use copyrighted or private books per I2).
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.

- **Verify default-OFF zero overhead.** On `/`, assert `browser wait --testid "next-shelf-tab-canon" --state hidden`.
- **Enable `native.canon` & import synthetic book.** On `/settings`, click `next-settings-module-toggle-native.canon`. Navigate `browser goto /canon`, wait for `canon-shelf-panel`, upload the synthetic `.txt` via `browser upload --testid "canon-import-input" --file <tmpCanon>`, wait for `[data-testid^="canon-book-item-"]`, click the book, wait for `canon-chapters-list`, click the first `[data-testid^="canon-chapter-item-"]`, and wait for `canon-chapter-preview`. Capture `canon-engine/canon-shelf.png`.
- **Edit chapter title/kind & verify reload read-back.** With `canon-chapter-preview` open, fill `canon-chapter-title-input`, select `canon-chapter-kind-select` (`chapter` / `prologue` / `epilogue` / `extra`), click `canon-chapter-save-btn`, wait for the chapter list to show the new title, `browser reload`, reselect the chapter, and assert the input/select values match.
- **Start canon story & verify Play cursor bar.** Click `canon-start-from-chapter-btn`, wait for `/stories/<id>/play`, and wait for `canon-cursor-bar`, `canon-anti-spoiler-toggle`, and `canon-butterfly-deviation`. A freshly imported synthetic `.txt` has no completed compilation, so expect the local-cursor path: assert `next-branch-dropdown-btn` is still present and `next-canon-track-badge` has count `0`; only assert `next-canon-track-badge` on a server-bound Canon story. Capture `canon-engine/canon-cursor-play.png`.
- **Proof.** Check `browser state` (`overflowPx: 0`, `pageErrors: []`).

## Gotchas

- `native.canon` defaults to OFF; enable it through the server plugin scope (`next-settings-module-toggle-native.canon` on `/settings`, which writes the plugin switch). Navigating to `/canon` before enabling it falls back to the Stories tab; the frontend treats the plugin manifest as tri-state (`enabled | disabled | unknown`) and hides the entry when unknown.
- When `native.canon` is enabled, `next-shelf-tab-canon`'s accessible name is `原著库` (no `(N)` count), and navigating directly to `/canon` opens the Canon tab immediately.
- On server-bound Canon stories (`story_canon` binding present and `direction.canon` non-null), `next-branch-dropdown-btn` is replaced by `next-canon-track-badge`. Stories opened through the uncompiled local-cursor path (`createStory` + `saveLocalCanonCursor`) show `canon-cursor-bar` from localStorage but keep `next-branch-dropdown-btn`.
- Chapter title/kind editing is wired in `CanonChapterPreview`; merge-next and split UI controls remain paused pending the canon deletion-boundary ruling, so this recipe covers chapter-preview start paths and title/kind editing only.
