
# Instareeler

A Tampermonkey/Violentmonkey userscript for automating Instagram Reels viewing.

Instareeler watches the active Reel, skips long videos, moves to the next Reel when the current one ends, and keeps lightweight viewing statistics. Its default navigation mode uses Instagram's preloaded Reel shortcodes and opens the next Reel URL directly, which is usually more reliable than synthetic keyboard, wheel, or scroll events.

## Features

- Detects the currently visible/active Instagram Reel video.
- Advances when the active Reel ends.
- Skips Reels longer than a configurable threshold, default `30` seconds.
- Uses URL-based navigation from preloaded Reel queues when possible.
- Harvests Reel shortcodes from hydration scripts and Instagram network responses.
- Tracks viewing stats in `localStorage`.
- Provides a compact top-right control panel.
- Avoids full-page `MutationObserver` usage and heavy DOM rescans.
- Supports fallback next modes: button, keyboard, wheel, scroll, and feed reset.

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/) or [Violentmonkey](https://violentmonkey.github.io/).
2. https://git.ebalazs.com/root/InstagramReeler/raw/branch/main/instareeler.user.js
3. Your userscript manager should prompt you to install it.
4. Open Instagram Reels:
   - `https://www.instagram.com/reels/`
   - `https://www.instagram.com/reel/<code>/`
   - `https://www.instagram.com/reels/<code>/`

![Screenshot](https://git.ebalazs.com/root/InstagramReeler/raw/branch/main/InstagramReeler.png)

## GitHub Update URLs

```js
// @homepageURL  https://git.ebalazs.com/root/InstagramReeler
// @supportURL   https://git.ebalazs.com/root/InstagramReeler/issues
// @downloadURL  https://git.ebalazs.com/root/InstagramReeler/raw/branch/main/instareeler.user.js
// @updateURL    https://git.ebalazs.com/root/InstagramReeler/raw/branch/main/instareeler.user.js
```

## Controls

The script adds a compact pill in the top-right corner:

- Enabled: `IG <mode> · <maxSeconds>s · <videosWatched>`
- Disabled: `IG off`

Click the pill to open the settings panel.

Panel actions:

- `Next now`: manually advances to the next Reel.
- `Refresh queue`: rescans script hydration blobs for Reel shortcodes.
- `Reset stats`: clears stored viewing statistics.

Hotkeys:

- `Alt+I`: toggle the panel.
- `Alt+N`: manually advance to the next Reel.
- `Alt+Q`: refresh and log the queue state to the console.

## Default Config

```js
{
  enabled: true,
  nextOnEnd: true,
  skipLong: true,
  maxSeconds: 30,
  skipAfterSeconds: 2,
  watchedAfterSeconds: 3,
  cooldownMs: 3000,
  pollMs: 900,
  nextMode: "url",
  feedFallback: true,
  urlReplaceHistory: true,
  panelOpen: false,
  debug: false
}
```

Config is persisted in `localStorage` under `igReelsAutoNext.v8.config`.

Stats are persisted in `localStorage` under `igReelsAutoNext.v8.stats`.

## Next Modes

- `url`: navigate to the next shortcode from the preloaded queue. This is the default.
- `auto`: try explicit next button, keyboard, wheel, scroll, URL queue, then feed fallback.
- `button`: click only a visible button with an explicit next/down label.
- `keyboard`: dispatch synthetic `ArrowDown`/`PageDown` events.
- `wheel`: dispatch synthetic wheel events.
- `scroll`: scroll the best detected scroll container.
- `feed`: navigate back to `/reels/` when on a direct Reel URL.

Synthetic events may be ignored by Instagram because script-dispatched events are not trusted by the browser. URL mode is preferred for that reason.

## Stats

Tracked stats:

- Time spent
- Videos seen
- Videos watched
- Skipped over max duration
- Auto-next ended
- Manual next
- URL next

Watch time only increases when:

- an active video exists,
- the document is visible,
- the current page is a Reel page,
- and the script is enabled.

Each polling tick is capped to `2000ms` to avoid large jumps after sleep or tab suspension.

## Reliability Notes

Instagram's Reels DOM and hydration data change frequently. This script intentionally avoids brittle selectors where possible and relies on:

- visible video scoring,
- URL shortcode detection,
- preloaded Relay/hydration queue extraction,
- fetch/XHR queue harvesting,
- and conservative fallback navigation.

End-of-video handling waits for a real `ended` event or a detected loop/reset. It does not jump just because the video is near the end, so final punchlines and audio beats are preserved.

## Development

Syntax check:

```powershell
node --check .\instareeler.user.js
```

The repository includes a captured Instagram source sample that can be used to test shortcode extraction locally.

## Disclaimer

This is an unofficial userscript and is not affiliated with Instagram or Meta. Instagram may change its frontend behavior at any time, which can require script updates.
