# InstaDoomScroller

**Auto-scroll for Instagram Reels**, with long-video skipping and local watch stats. This userscript moves through Reels on Instagram’s website, trying to stay on the page rather than reloading it.

## Install

1. Install a browser userscript manager such as [Tampermonkey](https://www.tampermonkey.net/) or [Violentmonkey](https://violentmonkey.github.io/).
2. [Install InstaDoomScroller](https://raw.githubusercontent.com/balu100/InstaDoomScroller/main/InstaDoomScroller.user.js) and confirm in your manager.
3. Open or reload [Instagram Reels](https://www.instagram.com/reels/). Click the InstaDoomScroller badge in the top-right corner to open the controls.

**Upgrading from InstagramReeler?** Disable or remove the old script before installing this one, then reload Instagram. Settings and lifetime statistics carry over in the same browser profile. Old URL-first settings switch to **Smart**.

## Controls

- **Next when finished** advances when the Reel ends or naturally loops. **Next now** advances manually, even with automation paused.
- **Skip sponsored Reels** is on by default and skips clearly labeled Reel ads, including image-only placements, independently of the duration limit or end-of-video setting. It moves past ads in the current feed without loading another page or clicking a call-to-action. Turn it off in **Controls** if you want to keep ads in the feed. For video ads, a separate Ad badge under the creator and caption can also be enough without a call-to-action. If an ad stays visible, **Diagnostics → Ad detection** shows whether its badge was recognized. A Reel opened directly may not show the same ad label as its in-feed placement. Use **Diagnostics → Copy ad diagnostics** while the missed ad is still visible to copy a report about which checks passed. It includes no Reel links, profile names, or captions, and does not send anything automatically.
- **Skip long Reels** skips videos longer than **30 seconds** once playback reaches **2 seconds** by default. Change these thresholds or turn off the rule in **Controls**.
- **Watch in full** exempts the current Reel from the length limit. **Next when finished** still applies. Use **Never skip long from** to exempt specific accounts from length-based skipping.
- **Pause automation** temporarily pauses automatic advances for **2, 5, or 15 minutes**. To keep it off until you turn it back on, use the panel’s on/off toggle.
- **Statistics** shows session and lifetime watch time, Reels watched, skips and URL fallbacks. By default, watch time counts only while a Reel is playing in a visible tab. Stats stay in your browser.

### Revisiting a Reel

Scroll back to an earlier Reel to watch it again. The length rule won’t skip it, and an old end state won’t advance it. If **Next when finished** is on, a fresh finish resumes downward in the current feed. It can pass a short run of adjacent Reels it confirmed you finished in this session. It won’t skip a Reel it cannot confirm as finished. **Next now** still advances one Reel manually.

### How it moves to the next Reel

| Next Reel method | What it tries |
| --- | --- |
| **Smart** (default) | Scroll down in the current feed, then try Instagram’s Next button. A page load is the last resort: a Reel link already shown on the page, or the Reels feed from a single Reel if that fallback is enabled. |
| **In-page** | Scroll down, then try Instagram’s Next button. No page load initiated by the script. |
| **Scroll only** | Scroll down. No button or page fallback. |

By default, automation stays in the foreground and respects paused videos and open dialogs. If the badge says **Next failed**, scroll manually or use **Next now** to try again. **Diagnostics** shows recent attempts and the queue built from rendered Reel links. The script does not use private Instagram APIs to build the queue.

| Shortcut | Action |
| --- | --- |
| `Alt+I` | Open or close the panel |
| `Alt+N` | Go to the next Reel |
| `Alt+Q` | Refresh the rendered-link queue and log it to the browser console |

## Development

Node.js and Playwright are needed only for development tests, not to use the script.

```sh
node --check InstaDoomScroller.user.js
npm install --no-save playwright
npx playwright install chromium
node --test tests/browser-fixture.cjs
```

The tests run the full userscript on simulated Reels pages in Chromium without an Instagram account. They do not verify Instagram’s live, signed-in interface. If the site layout changes or a Reel won’t advance, include your navigation mode when you [report an issue](https://github.com/balu100/InstaDoomScroller/issues). For a missed ad, use **Copy ad diagnostics** instead of sharing the full Diagnostics panel.

Unofficial userscript. Not affiliated with Instagram or Meta.
