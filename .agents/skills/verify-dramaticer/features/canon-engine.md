# Canon engine & anti-spoiler cursor

Canon engine & anti-spoiler cursor (Wave 3 on-demand module `native.canon`, default OFF) lets a user import long-form `.epub` / `.txt` source texts into the Canon library (`CanonShelfPanel`), browse chapters and paragraph slices (`CanonChapterPreview`), start a story anchored to any chapter/paragraph, and control the anti-spoiler canon cursor (`CanonCursorBar`) with butterfly-deviation tracking inside Play.

## Sub-features

- `canon-zero-overhead-when-off` hides `next-shelf-tab-canon` and makes zero `/api/canon/*` requests while `native.canon` is disabled.
- `canon-shelf-import-and-preview` enables `native.canon`, opens `/canon` (`canon-shelf-panel`), imports a synthetic `.txt`/`.epub` via `canon-import-input`, lists books (`canon-book-item-<id>`) and chapters (`canon-chapters-list` → `canon-chapter-item-<ordinal>`), and renders `canon-chapter-preview`.
- `canon-start-and-cursor-bar` creates a canon-bound story via `canon-start-from-chapter-btn`, navigates to `/stories/<id>/play`, and renders `canon-cursor-bar`, `canon-anti-spoiler-toggle`, `canon-butterfly-deviation`, and `next-canon-track-badge` (`原著轨` / `蝴蝶轨·已改写`).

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
- **Start canon story & verify Play cursor bar.** Click `canon-start-from-chapter-btn`, wait for `/stories/<id>/play`, and wait for `canon-cursor-bar` and `canon-anti-spoiler-toggle`. Capture `canon-engine/canon-cursor-play.png`.
- **Proof.** Check `browser state` (`overflowPx: 0`, `pageErrors: []`).

## Gotchas

- `native.canon` defaults to OFF in `localStorage["dramaticer.onDemandModules"]`; navigating to `/canon` before enabling it falls back to the Stories tab.
- When `native.canon` is enabled, `next-shelf-tab-canon`'s accessible name is `原著库` (no `(N)` count), and navigating directly to `/canon` opens the Canon tab immediately.
- On Canon-bound stories, `next-branch-dropdown-btn` is replaced by `next-canon-track-badge`.
