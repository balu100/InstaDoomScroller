// ==UserScript==
// @name         InstaDoomScroller
// @namespace    https://github.com/balu100/InstaDoomScroller
// @version      12.0.12
// @description  Scroll to the next Instagram Reel automatically, skip long videos, and track your watch time.
// @match        https://www.instagram.com/*
// @homepageURL  https://github.com/balu100/InstaDoomScroller
// @supportURL   https://github.com/balu100/InstaDoomScroller/issues
// @downloadURL  https://raw.githubusercontent.com/balu100/InstaDoomScroller/main/InstaDoomScroller.user.js
// @updateURL    https://raw.githubusercontent.com/balu100/InstaDoomScroller/main/InstaDoomScroller.user.js
// @run-at       document-start
// @noframes
// @grant        none
// ==/UserScript==

(() => {
  "use strict";

  // A repeated injection must not start a second poller or duplicate hotkeys.
  const instance = Symbol.for("balu100.InstaDoomScroller.running");
  if (window.top !== window.self || window[instance]) return;
  window[instance] = true;

  const VERSION = "12.0.12";
  // Keep the legacy keys so existing installations retain their settings/stats.
  const CFG_KEY = "igReelsAutoNext.v8.config";
  const STATS_KEY = "igReelsAutoNext.v8.stats";
  const SESSION_STATS_KEY = "igReelsAutoNext.v10.sessionStats";
  const QUEUE_SESSION_KEY = "igReelsAutoNext.v10.queueSession";
  const CONTROL_SESSION_KEY = "igReelsAutoNext.v11.controls";
  const PENDING_NAV_KEY = "igReelsAutoNext.v11.pendingNavigation";
  const CODE_RE = /^[A-Za-z0-9_-]{8,24}$/;
  const NEXT_MODES = {
    auto: ["Smart", "Scrolls down first. If that fails, tries Instagram’s Next button, then a page load."],
    "in-page": ["In-page", "Scrolls down, then tries Instagram’s Next button. Never reloads the page."],
    scroll: ["Scroll only", "Only scrolls down in the current feed. No button or page load."],
  };
  const PUBLIC_NEXT_MODES = new Set(Object.keys(NEXT_MODES));
  const QUEUE_TTL_MS = 2 * 60 * 60 * 1000;
  const QUEUE_SCAN_MIN_MS = 15000;
  const QUEUE_MAX_CODES = 500;
  const VISITED_MAX_CODES = 600;
  const NAVIGATION_WAIT_MS = 2600;
  const URL_LOAD_WAIT_MS = 20000;
  const NAVIGATION_STABLE_MS = 350;
  const REPLAY_CHAIN_LIMIT = 6;
  const REPLAY_GESTURE_MS = 2400;
  // Visible disclosure text only. "Paid partnership" is not a placement badge.
  const AD_LABELS = new Set([
    "ad", "sponsored", "advertisement", "hirdetés", "szponzorált", "gesponsert", "werbung",
    "sponsorisé", "sponsorisée", "publicité", "patrocinado", "patrocinada", "anuncio",
    "sponsorizzato", "sponsorizzata", "annuncio", "anúncio",
  ]);
  const SHORT_AD_LABELS = new Set(["ad", "anuncio", "annuncio", "anúncio", "werbung", "publicité"]);
  const FOLLOW_CONTROL_NAMES = new Set([
    "follow", "following", "követés", "követem", "követed", "követés alatt",
    "folgen", "gefolgt", "suivre", "abonné", "seguir", "siguiendo", "suivi",
  ]);
  const AD_ACTIONS = new Set([
    "learn more", "shop now", "install now", "sign up", "download", "book now", "get offer",
    "apply now", "contact us", "send message", "subscribe", "more information", "see details", "view details",
    "további információ", "tudj meg többet", "vásárlás", "regisztráció",
    "mehr dazu", "mehr erfahren", "jetzt einkaufen", "en savoir plus", "acheter",
    "más información", "comprar", "scopri di più", "saiba mais", "comprar agora",
  ]);
  const UI_ROOT_ID = "insta-doom-scroller";

  const DEFAULT_CFG = {
    enabled: true,
    nextOnEnd: true,
    skipLong: true,
    skipAds: true,
    adBadgeOnly: false,
    maxSeconds: 30,
    skipAfterSeconds: 2,
    watchedAfterSeconds: 3,
    cooldownMs: 3000,
    pollMs: 900,
    nextMode: "auto",
    feedFallback: true,
    urlReplaceHistory: true,
    pauseOnDialogs: true,
    countOnlyPlaying: true,
    foregroundOnly: true,
    respectPaused: true,
    pauseMinutes: 5,
    longSkipExemptAccounts: "",
    panelOpen: false,
    panelTab: "controls",
    debug: false,
  };

  const DEFAULT_STATS = {
    totalWatchMs: 0,
    videosSeen: 0,
    videosWatched: 0,
    skippedLong: 0,
    skippedAds: 0,
    autoNextEnd: 0,
    manualNext: 0,
    urlNext: 0,
    resetAt: 0,
  };

  let cfg = normalizeCfg(readJson("localStorage", CFG_KEY, DEFAULT_CFG));
  let stats = normalizeStats(readJson("localStorage", STATS_KEY, DEFAULT_STATS));
  let savedStats = { ...stats };
  const countedKeys = Object.keys(DEFAULT_STATS).filter(key => key !== "resetAt");
  let sessionStats = normalizeStats(readJson("sessionStorage", SESSION_STATS_KEY, freshStats()));
  let statusText = "starting";
  let pillMiddleText = "waiting";
  let lastTickAt = Date.now();
  let lastStatsSaveAt = 0;
  let lastQueueScanAt = 0;
  let lastActionAt = 0;
  let lastActiveCode = null;
  let pollTimer = null;
  let appStarted = false;
  let nextVideoElementId = 1;
  let queueCodes = [];
  let queueSeen = new Set();
  let queuePaths = new Map();
  let failedQueueUntil = new Map();
  let visitedOrder = [];
  let visitedCodes = new Set();
  let currentReel = null;
  let completedOrder = [];
  let completedCodes = new Set();
  const encounteredIds = new Set();
  let completedMedia = new WeakMap();
  let replayVisit = null;
  let freshArrival = null;
  let manualGesture = null;
  let touchStart = null;
  let actionsRevision = 0;
  let retryAfterAt = 0;
  let runtimeError = null;
  let adProbe = { method: "None", video: null, identity: "", until: 0, result: null };
  const detachedBadgeOwners = new WeakMap();
  const staticBindings = new WeakMap();
  let nextStaticGeneration = 1;
  const sessionControl = readJson("sessionStorage", CONTROL_SESSION_KEY, {
    pausedUntil: 0, protectedId: null, lastActionAt: 0, actions: [],
  });
  sessionControl.pausedUntil = numberInRange(sessionControl.pausedUntil, 0, 0, Date.now() + 60 * 60 * 1000);
  sessionControl.actions = Array.isArray(sessionControl.actions) ? sessionControl.actions.slice(-30) : [];
  sessionControl.protectedId = typeof sessionControl.protectedId === "string" ? sessionControl.protectedId : null;
  lastActionAt = numberInRange(sessionControl.lastActionAt, 0, 0, Date.now());

  const ui = {};
  const videoElementIds = new WeakMap();
  const videosWithEndListener = new WeakSet();
  const videoBindings = new WeakMap();
  const videoPlayback = new WeakMap();
  const activeTracker = {
    id: null,
    watchedMs: 0,
    countedWatched: false,
    lastLongCountedId: null,
    lastEndCountedId: null,
    video: null,
    wasCounting: false,
  };

  const endProbe = {
    video: null,
    id: null,
    lastTime: 0,
    maxTime: 0,
    sampledAt: 0,
  };

  const navigation = {
    state: "watching",
    methods: [],
    index: 0,
    method: null,
    deadline: 0,
    reason: null,
    type: null,
    startId: null,
    startCode: null,
    startHref: null,
    startVideo: null,
    startAnchor: null,
    startSrc: null,
    targetCode: null,
    candidateId: null,
    candidateSince: 0,
    restored: false,
    createdAt: 0,
    failure: null,
    replayChain: null,
  };

  function log(...args) {
    if (cfg.debug) console.log(`[InstaDoomScroller v${VERSION}]`, ...args);
  }

  function readJson(storageName, key, fallback) {
    try {
      const storage = window[storageName];
      const raw = storage.getItem(key);
      return raw ? { ...fallback, ...JSON.parse(raw) } : { ...fallback };
    } catch (err) {
      console.warn(`[InstaDoomScroller] Could not read ${key}`, err);
      return { ...fallback };
    }
  }

  function writeJson(storageName, key, value) {
    try {
      window[storageName].setItem(key, JSON.stringify(value));
      return true;
    } catch (err) {
      log(`Could not write ${key}`, err);
      return false;
    }
  }

  function numberInRange(value, fallback, min, max) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
  }

  function normalizeCfg(value) {
    let nextMode = value.nextMode;
    // Migrate old single-strategy modes; no saved setting can silently force a page load first.
    if (nextMode === "button") nextMode = "in-page";
    if (["url", "feed", "keyboard", "wheel"].includes(nextMode)) nextMode = "auto";
    if (!PUBLIC_NEXT_MODES.has(nextMode)) nextMode = DEFAULT_CFG.nextMode;

    return {
      ...DEFAULT_CFG,
      ...value,
      enabled: Boolean(value.enabled),
      nextOnEnd: Boolean(value.nextOnEnd),
      skipLong: Boolean(value.skipLong),
      skipAds: value.skipAds !== false,
      adBadgeOnly: value.adBadgeOnly === true,
      maxSeconds: numberInRange(value.maxSeconds, DEFAULT_CFG.maxSeconds, 1, 3600),
      skipAfterSeconds: numberInRange(
        value.skipAfterSeconds,
        DEFAULT_CFG.skipAfterSeconds,
        0,
        300
      ),
      watchedAfterSeconds: numberInRange(
        value.watchedAfterSeconds,
        DEFAULT_CFG.watchedAfterSeconds,
        0,
        3600
      ),
      cooldownMs: numberInRange(value.cooldownMs, DEFAULT_CFG.cooldownMs, 0, 30000),
      pollMs: numberInRange(value.pollMs, DEFAULT_CFG.pollMs, 250, 2000),
      nextMode,
      feedFallback: Boolean(value.feedFallback),
      urlReplaceHistory: Boolean(value.urlReplaceHistory),
      pauseOnDialogs: value.pauseOnDialogs !== false,
      countOnlyPlaying: value.countOnlyPlaying !== false,
      foregroundOnly: value.foregroundOnly !== false,
      respectPaused: value.respectPaused !== false,
      pauseMinutes: [2, 5, 15].includes(Number(value.pauseMinutes)) ? Number(value.pauseMinutes) : 5,
      longSkipExemptAccounts: String(value.longSkipExemptAccounts || ""),
      panelOpen: Boolean(value.panelOpen),
      panelTab: ["controls", "statistics", "diagnostics"].includes(value.panelTab) ? value.panelTab : "controls",
      debug: Boolean(value.debug),
    };
  }

  function normalizeStats(value) {
    return {
      ...DEFAULT_STATS,
      ...value,
      totalWatchMs: numberInRange(value.totalWatchMs, 0, 0, Number.MAX_SAFE_INTEGER),
      videosSeen: numberInRange(value.videosSeen, 0, 0, Number.MAX_SAFE_INTEGER),
      videosWatched: numberInRange(value.videosWatched, 0, 0, Number.MAX_SAFE_INTEGER),
      skippedLong: numberInRange(value.skippedLong, 0, 0, Number.MAX_SAFE_INTEGER),
      skippedAds: numberInRange(value.skippedAds, 0, 0, Number.MAX_SAFE_INTEGER),
      autoNextEnd: numberInRange(value.autoNextEnd, 0, 0, Number.MAX_SAFE_INTEGER),
      manualNext: numberInRange(value.manualNext, 0, 0, Number.MAX_SAFE_INTEGER),
      urlNext: numberInRange(value.urlNext, 0, 0, Number.MAX_SAFE_INTEGER),
      resetAt: numberInRange(value.resetAt, Date.now(), 0, Number.MAX_SAFE_INTEGER),
    };
  }

  function freshStats() {
    return { ...DEFAULT_STATS, resetAt: Date.now() };
  }

  function saveCfg(reschedulePoll = false) {
    cfg = normalizeCfg(cfg);
    writeJson("localStorage", CFG_KEY, cfg);
    if ((!cfg.nextOnEnd || !cfg.enabled) && currentReel) {
      const playback = videoPlayback.get(currentReel.video);
      if (playback) { playback.pendingEnd = false; playback.pendingLoop = false; }
    }
    if ((navigation.type === "ad" && !cfg.skipAds) || (navigation.type === "long" && !cfg.skipLong) ||
        (navigation.type === "end" && !cfg.nextOnEnd)) cancelNavigation("Playback setting changed");
    if (!cfg.enabled) {
      if (navigation.type !== "manual") cancelNavigation("Automation disabled");
      resetEndProbe();
    }
    updateUI();
    if (reschedulePoll && appStarted) schedulePoll(true);
  }

  function saveStats(force = false) {
    const now = Date.now();
    if (!force && now - lastStatsSaveAt < 5000) return;
    lastStatsSaveAt = now;
    // An idle tab closing must never replace a newer total with its old snapshot.
    // Merge only this tab's increments, and never resurrect totals after Reset.
    if (countedKeys.some(key => stats[key] !== savedStats[key])) {
      const latest = normalizeStats(readJson("localStorage", STATS_KEY, savedStats));
      if (latest.resetAt !== savedStats.resetAt) {
        stats = latest;
        savedStats = { ...latest };
      } else {
        const merged = { ...latest };
        for (const key of countedKeys) merged[key] += Math.max(0, stats[key] - savedStats[key]);
        if (writeJson("localStorage", STATS_KEY, merged)) {
          stats = merged;
          savedStats = { ...merged };
        }
      }
    }
    writeJson("sessionStorage", SESSION_STATS_KEY, sessionStats);
  }

  function incrementStat(key) {
    stats[key] = Number(stats[key] || 0) + 1;
    sessionStats[key] = Number(sessionStats[key] || 0) + 1;
  }

  function resetStats() {
    stats = freshStats();
    stats.resetAt = Math.max(stats.resetAt, savedStats.resetAt + 1);
    savedStats = { ...stats };
    writeJson("localStorage", STATS_KEY, stats);
    sessionStats = freshStats();
    activeTracker.id = null;
    activeTracker.watchedMs = 0;
    activeTracker.countedWatched = false;
    activeTracker.lastLongCountedId = null;
    activeTracker.lastEndCountedId = null;
    activeTracker.wasCounting = false;
    saveStats(true);
    recordAction("Statistics reset");
    updateUI();
  }

  function persistControls() {
    sessionControl.lastActionAt = lastActionAt;
    writeJson("sessionStorage", CONTROL_SESSION_KEY, sessionControl);
  }

  function recordAction(message, outcome = "info", method = null) {
    sessionControl.actions.push({ at: Date.now(), message, outcome, method });
    sessionControl.actions = sessionControl.actions.slice(-30);
    actionsRevision++;
    persistControls();
    log(message, { outcome, method });
  }

  function toggleProtection() {
    const reel = getActiveReel();
    if (!reel) return;
    sessionControl.protectedId = sessionControl.protectedId === reel.id ? null : reel.id;
    if (sessionControl.protectedId) cancelNavigation("Watching this Reel in full");
    recordAction(sessionControl.protectedId ? "Watch in full enabled for this Reel" : "Watch in full removed");
    updateUI();
  }

  function toggleTimedPause() {
    const paused = sessionControl.pausedUntil > Date.now();
    sessionControl.pausedUntil = paused ? 0 : Date.now() + cfg.pauseMinutes * 60000;
    cancelNavigation(paused ? "Automation resumed" : "Automation paused");
    resetEndProbe();
    recordAction(paused ? "Automation resumed" : `Automation paused for ${cfg.pauseMinutes} minutes`);
    updateUI();
  }

  function reelCodeFromPath(path) {
    const match = String(path || "").match(/^\/reels?\/([^/?#]+)\/?$/);
    if (!match || !CODE_RE.test(match[1])) return null;
    return match[1];
  }

  function reelCodeFromUrlLike(value) {
    if (!value) return null;
    try {
      const u = new URL(value, location.origin);
      return u.origin === location.origin ? reelCodeFromPath(u.pathname) : null;
    } catch {
      return null;
    }
  }

  function currentReelCode() {
    return reelCodeFromPath(location.pathname);
  }

  function isReelsPage() {
    return location.pathname === "/reels" || location.pathname === "/reels/" || Boolean(currentReelCode());
  }

  function isDirectReelPage() {
    return Boolean(currentReelCode());
  }

  function rectVisibility(el, clips = new Map()) {
    if (!el?.isConnected) return null;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
      return null;
    }

    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    let left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right);
    let top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
    // Viewport intersection is insufficient inside Instagram's clipped, nested feed.
    // Share ancestor geometry while ranking videos in the same pass.
    for (let ancestor = el.parentElement; ancestor && ancestor !== document.documentElement && ancestor !== document.body; ancestor = ancestor.parentElement) {
      if (!clips.has(ancestor)) {
        const aStyle = getComputedStyle(ancestor);
        const clipX = /^(auto|scroll|overlay|hidden|clip)$/.test(aStyle.overflowX);
        const clipY = /^(auto|scroll|overlay|hidden|clip)$/.test(aStyle.overflowY);
        if (!clipX && !clipY) clips.set(ancestor, null);
        else {
          const box = ancestor.getBoundingClientRect();
          const x = box.left + ancestor.clientLeft;
          const y = box.top + ancestor.clientTop;
          clips.set(ancestor, { clipX, clipY, x, y, right: x + ancestor.clientWidth, bottom: y + ancestor.clientHeight });
        }
      }
      const c = clips.get(ancestor);
      if (c?.clipX) { left = Math.max(left, c.x); right = Math.min(right, c.right); }
      if (c?.clipY) { top = Math.max(top, c.y); bottom = Math.min(bottom, c.bottom); }
      if (left >= right || top >= bottom) return null;
    }
    const visibleWidth = Math.max(0, right - left);
    const visibleHeight = Math.max(0, bottom - top);
    const visibleArea = visibleWidth * visibleHeight;
    const elementArea = rect.width * rect.height;
    const ratio = visibleArea / Math.max(1, elementArea);
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const centerDistance = Math.hypot(centerX - innerWidth / 2, centerY - innerHeight / 2);
    return { rect, visibleArea, ratio, centerDistance };
  }

  function videoIdForElement(video) {
    if (!videoElementIds.has(video)) videoElementIds.set(video, nextVideoElementId++);
    return videoElementIds.get(video);
  }

  function nearestReelLink(video) {
    const direct = video.closest('a[href*="/reel/"], a[href*="/reels/"]');
    if (reelCodeFromUrlLike(direct?.href)) return direct;

    let ancestor = video.parentElement;
    for (let depth = 0; ancestor && depth < 9; depth++, ancestor = ancestor.parentElement) {
      if (ancestor.querySelectorAll("video").length > 1) break;
      const links = [...ancestor.querySelectorAll('a[href*="/reel/"], a[href*="/reels/"]')]
        .filter(link => reelCodeFromUrlLike(link.href) && elementIsVisible(link));

      if (links.length) {
        const videoRect = video.getBoundingClientRect();
        const videoX = videoRect.left + videoRect.width / 2;
        const videoY = videoRect.top + videoRect.height / 2;
        return links
          .map(link => {
            const rect = link.getBoundingClientRect();
            const distance = link.contains(video)
              ? -1
              : Math.hypot(rect.left + rect.width / 2 - videoX, rect.top + rect.height / 2 - videoY);
            return { link, distance };
          })
          .sort((a, b) => a.distance - b.distance)[0].link;
      }

      if (ancestor === document.body || ancestor.tagName === "MAIN") break;
    }

    return null;
  }

  const RESERVED_PATHS = new Set([
    "accounts", "direct", "explore", "reel", "reels", "stories", "about", "legal", "web",
  ]);

  function accountFromUrlLike(value) {
    if (!value) return null;
    try {
      const path = new URL(value, location.origin).pathname;
      const match = path.match(/^\/([A-Za-z0-9._]+)\/?$/);
      if (!match || RESERVED_PATHS.has(match[1].toLowerCase())) return null;
      return match[1].toLowerCase();
    } catch {
      return null;
    }
  }

  function nearestOwner(video) {
    let ancestor = video.parentElement;
    for (let depth = 0; ancestor && depth < 8; depth++, ancestor = ancestor.parentElement) {
      if (ancestor.querySelectorAll("video").length > 1) break;
      const account = [...ancestor.querySelectorAll('a[href^="/"]')]
        .map(link => accountFromUrlLike(link.href))
        .find(Boolean);
      if (account) return account;
      if (ancestor === document.body || ancestor.tagName === "MAIN") break;
    }
    return null;
  }

  function getActiveReel() {
    const viewportArea = Math.max(1, innerWidth * innerHeight);
    const minVisibleArea = Math.min(12000, viewportArea * 0.02);
    const diagonal = Math.max(1, Math.hypot(innerWidth, innerHeight));

    const clips = new Map();
    const candidates = [...document.querySelectorAll("video")]
      .map(video => {
        const visibility = rectVisibility(video, clips);
        if (!visibility || visibility.ratio <= 0.25 || visibility.visibleArea < minVisibleArea) return null;
        const areaScore = (visibility.visibleArea / viewportArea) * 1000;
        const ratioScore = visibility.ratio * 120;
        const centerPenalty = (visibility.centerDistance / diagonal) * 90;
        const playingBonus = !video.paused && !video.ended ? 45 : 0;
        const readyBonus = video.readyState >= 2 ? 10 : 0;
        return { video, visibility, score: areaScore + ratioScore - centerPenalty + playingBonus + readyBonus };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);
    const previousCandidate = candidates.find(item => item.video === currentReel?.video);
    const candidate = previousCandidate && candidates[0].score - previousCandidate.score <= 35
      ? previousCandidate : candidates[0];

    if (!candidate) return null;
    const video = candidate.video;
    const routeCode = currentReelCode();
    const link = nearestReelLink(video);
    const linkCode = reelCodeFromUrlLike(link?.href);
    const src = video.currentSrc || video.src || "";
    const previous = videoBindings.get(video);
    let code = linkCode;
    if (!code && previous?.src === src) {
      code = previous.code || (!previous.routeCode && routeCode ? routeCode : null);
    } else if (!code && (!previous || previous.readyState < 2 || routeCode !== previous.routeCode)) {
      code = routeCode;
    }
    if (!linkCode && currentReel && currentReel.code === routeCode &&
        currentReel?.src && src && currentReel.src !== src) code = null;
    // A route can update before the video. Keep its identity bound to the loaded media.
    videoBindings.set(video, {
      src, code, readyState: video.readyState,
      routeCode: previous?.src === src ? previous.routeCode : routeCode,
    });
    const id = code ? `code:${code}` : src ? `src:${src}` : `video:${videoIdForElement(video)}`;

    return {
      video,
      code,
      codeSource: linkCode ? "link" : code ? "route" : "source",
      id,
      src,
      owner: nearestOwner(video),
      currentTime: Number.isFinite(video.currentTime) ? video.currentTime : 0,
      duration: Number.isFinite(video.duration) ? video.duration : null,
      visibility: candidate.visibility,
    };
  }

  function reelAnchor(reel) {
    return reel?.video || reel?.anchor || null;
  }

  function staticFrame(anchor, original, clips) {
    const source = original.rect;
    let best = original;
    for (let node = anchor.parentElement, depth = 0; node && depth < 7; node = node.parentElement, depth++) {
      if (node.matches('body, html, main, [role="main"], [role="feed"], [role="list"]') ||
          node.querySelector("video")) break;
      const v = rectVisibility(node, clips);
      if (!v || v.ratio < 0.62) continue;
      const r = v.rect, snap = getComputedStyle(node).scrollSnapAlign;
      const slide = node.matches('article, [role="article"]') || (snap && snap !== "none");
      const sameColumn = r.width >= source.width * 0.90 && r.width <= source.width * 1.26 &&
        Math.abs(r.left + r.width / 2 - (source.left + source.width / 2)) <= source.width * 0.13;
      const centeredSlide = slide && r.width >= source.width * 0.90 && r.width <= source.width * 1.8 &&
        r.left <= source.left + 12 && r.right >= source.right - 12;
      if ((!sameColumn && !centeredSlide) || r.height <= best.rect.height ||
          r.height > innerHeight * 1.12 || r.top > source.top + 10 || r.bottom < source.bottom - 10) continue;
      // Use this proven frame's vertical extent, not the letterboxed
      // bitmap's boundaries or a wider unverified neighboring column.
      best = { rect: { left: source.left, right: source.right, width: source.width,
        top: r.top, bottom: r.bottom, height: r.height },
        visibleArea: Math.min(innerHeight, r.height) * source.width * v.ratio,
        ratio: v.ratio, centerDistance: original.centerDistance };
    }
    return best;
  }

  function activeStaticAd(videoReel) {
    if (document.hidden || !isReelsPage()) return null;
    const clips = new Map();
    const images = [];
    for (const anchor of document.querySelectorAll('main img, [role="main"] img, main canvas, [role="main"] canvas')) {
      // Use only an actually visible, loaded creative, never a skeleton,
      // background resource guess, avatar, or speculative placeholder card.
      if ((anchor.tagName === "IMG" && (!anchor.complete || !(anchor.naturalWidth > 0))) ||
          (anchor.tagName === "CANVAS" && (!(anchor.width > 0) || !(anchor.height > 0))) ||
          anchor.closest(AD_EXCLUDED_REGION)) continue;
      const visibility = rectVisibility(anchor, clips);
      if (!visibility || visibility.ratio < 0.66 || visibility.visibleArea < 32000) continue;
      const { rect } = visibility;
      const cx = rect.left + rect.width * 0.5;
      if (rect.height < 270 || rect.width < 145 || rect.width > rect.height * 1.26 ||
          cx < innerWidth * 0.23 || cx > innerWidth * 0.77) continue;
      if (videoReel?.visibility.ratio >= 0.65 &&
          videoReel.visibility.visibleArea >= visibility.visibleArea * 0.78) continue;
      images.push({ anchor, visibility: staticFrame(anchor, visibility, clips) });
    }

    images.sort((a, b) => b.visibility.visibleArea - a.visibility.visibleArea ||
      a.visibility.centerDistance - b.visibility.centerDistance);
    let finalist = null;
    for (const { anchor, visibility } of images.slice(0, 3)) {
      const currentSource = anchor.tagName === "IMG" ? anchor.currentSrc || anchor.src || "" : "";
      let binding = staticBindings.get(anchor);
      if (!binding || binding.currentSource !== currentSource) {
        binding = { currentSource, generation: nextStaticGeneration++ };
        staticBindings.set(anchor, binding);
      }
      const reel = { anchor, video: null, kind: "static-ad", id: `static-ad:${binding.generation}`,
        src: "", code: null, codeSource: "static", duration: null, visibility };
      const evidence = cfg.adBadgeOnly ? dangerousAdLabel(reel) : linkedSideEvidence(reel);
      if (!evidence) continue;
      if (finalist) return null;
      finalist = { ...reel, evidence };
    }
    return finalist;
  }

  function getActiveItem() {
    const reel = getActiveReel();
    return activeStaticAd(reel) || reel;
  }

  function restoreQueueSession() {
    const saved = readJson("sessionStorage", QUEUE_SESSION_KEY, {});
    if (!saved.savedAt || Date.now() - saved.savedAt > QUEUE_TTL_MS) return;

    queueCodes = saved.source === "rendered-links" && Array.isArray(saved.codes)
      ? saved.codes.filter(code => typeof code === "string" && CODE_RE.test(code)).slice(-QUEUE_MAX_CODES)
      : [];
    queueSeen = new Set(queueCodes);
    queuePaths = new Map(Object.entries(saved.paths || {}).filter(([code, value]) =>
      queueSeen.has(code) && typeof value === "string" && renderedReelPath(value) === value && reelCodeFromPath(value) === code));
    failedQueueUntil = new Map(Object.entries(saved.failedUntil || {}).filter(([code, value]) =>
      queuePaths.has(code) && Number.isFinite(value) && value > Date.now() && value < Date.now() + 120000));
    visitedOrder = Array.isArray(saved.visited)
      ? saved.visited.filter(code => typeof code === "string" && CODE_RE.test(code)).slice(-VISITED_MAX_CODES)
      : [];
    visitedCodes = new Set(visitedOrder);
    completedOrder = Array.isArray(saved.completed)
      ? saved.completed.filter(code => typeof code === "string" && CODE_RE.test(code)).slice(-VISITED_MAX_CODES)
      : [];
    completedCodes = new Set(completedOrder);
    lastActiveCode = CODE_RE.test(saved.lastActiveCode || "") ? saved.lastActiveCode : null;
  }

  function persistQueueSession() {
    writeJson("sessionStorage", QUEUE_SESSION_KEY, {
      savedAt: Date.now(),
      source: "rendered-links",
      codes: queueCodes,
      paths: Object.fromEntries(queuePaths),
      failedUntil: Object.fromEntries(failedQueueUntil),
      visited: visitedOrder,
      completed: completedOrder,
      lastActiveCode,
    });
  }

  function clearQueueSession() {
    queueCodes = [];
    queueSeen = new Set();
    queuePaths = new Map();
    failedQueueUntil = new Map();
    visitedOrder = [];
    visitedCodes = new Set();
    completedOrder = [];
    completedCodes = new Set();
    encounteredIds.clear();
    completedMedia = new WeakMap();
    replayVisit = null;
    freshArrival = null;
    manualGesture = null;
    if (navigation.replayChain) cancelNavigation("Replay history cleared");
    lastActiveCode = null;
    persistQueueSession();
    recordAction("Queue and playback history cleared");
    updateUI();
  }

  function renderedReelPath(href) {
    try {
      const url = new URL(href, location.origin);
      return url.origin === location.origin && reelCodeFromPath(url.pathname) ? url.pathname : null;
    } catch { return null; }
  }

  function mergeQueuePaths(paths) {
    let changes = 0;
    for (const path of paths) {
      const code = reelCodeFromPath(path);
      if (!code) continue;
      if (!queueSeen.has(code)) {
        queueSeen.add(code);
        queueCodes.push(code);
      }
      if (queuePaths.get(code) !== path) {
        queuePaths.set(code, path);
        changes++;
      }
    }
    while (queueCodes.length > QUEUE_MAX_CODES) {
      const code = queueCodes.shift();
      queueSeen.delete(code);
      queuePaths.delete(code);
      failedQueueUntil.delete(code);
    }
    if (changes) persistQueueSession();
  }

  function refreshRenderedQueue() {
    // Only canonical, same-origin links already rendered by Instagram. No response
    // hooks, private API calls, synthetic gestures or requests to build the queue.
    if (!isReelsPage()) return queueCodes;
    const scope = currentReel?.video.closest('main, [role="main"], [role="dialog"]') ||
      document.querySelector('main, [role="main"]') || document.body;
    if (!scope) return queueCodes;
    const links = scope.querySelectorAll('a[href*="/reel/"], a[href*="/reels/"]');
    mergeQueuePaths(Array.from(links, a => renderedReelPath(a.href)).filter(Boolean));
    lastQueueScanAt = Date.now();
    return queueCodes;
  }

  function refreshQueueIfStale() {
    if (Date.now() - lastQueueScanAt >= QUEUE_SCAN_MIN_MS) refreshRenderedQueue();
    return queueCodes;
  }

  function markVisitedCode(code) {
    if (!code || !CODE_RE.test(code) || visitedCodes.has(code)) return;
    visitedCodes.add(code);
    visitedOrder.push(code);
    while (visitedOrder.length > VISITED_MAX_CODES) visitedCodes.delete(visitedOrder.shift());
    persistQueueSession();
  }

  function pickNextQueuedCode(current) {
    if (!queueCodes.length) return null;
    const index = current ? queueCodes.indexOf(current) : -1;
    const ordered = index >= 0
      ? [...queueCodes.slice(index + 1), ...queueCodes.slice(0, index)]
      : [...queueCodes];
    return ordered.find(code => code !== current && queuePaths.has(code) && !visitedCodes.has(code) &&
      !(failedQueueUntil.get(code) > Date.now())) || null;
  }

  function queueStatusText() {
    const current = currentReelCode() || lastActiveCode;
    const index = current ? queueCodes.indexOf(current) : -1;
    const position = index >= 0 ? `${index + 1}/${queueCodes.length}` : `?/${queueCodes.length}`;
    return `Queue ${queueCodes.length} · pos ${position} · next ${pickNextQueuedCode(current) || "none"} · visited ${visitedCodes.size}`;
  }

  function elementIsVisible(el) {
    const visibility = rectVisibility(el);
    return Boolean(visibility && visibility.visibleArea > 64);
  }

  const AD_TEXT_SELECTOR = 'span, small, div, [aria-label]';
  const AD_EXCLUDED_REGION = [
    "p", "blockquote", "figcaption", "form", "nav", "[inert]", '[aria-hidden="true"]',
    '[role="dialog"]', '[role="menu"]', '[data-caption]', '[data-comment]',
    '[data-testid*="caption" i]', '[data-testid*="comment" i]',
    '[aria-label="Comments" i]', '[aria-label="Caption" i]', ".caption", ".comment",
  ].join(", ");
  const AD_CONTROL_SELECTOR = 'a, button, [role="link"], [role="button"]';

  function labelText(value) {
    return String(value || "").trim().replace(/\s+/gu, " ").toLowerCase();
  }

  function visibleAdText(element, scope) {
    for (let node = element; node && node !== document.documentElement; node = node.parentElement) {
      if (node.matches('[inert], [aria-hidden="true"]') ||
          (scope.contains(node) && node.matches(AD_EXCLUDED_REGION))) return false;
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
    }
    return elementIsVisible(element);
  }

  function distinctAdAction(label, pane, scope, trace = null) {
    if (pane.contains(scope.querySelector("video"))) return false;
    for (const action of pane.querySelectorAll(AD_CONTROL_SELECTOR)) {
      if (action.contains(label) || label.contains(action) ||
          ![action.textContent, action.getAttribute("aria-label")].some(value => AD_ACTIONS.has(labelText(value))) ||
          !visibleAdText(action, scope)) continue;
      const a = action.getBoundingClientRect(), l = label.getBoundingClientRect();
      if (trace) {
        const word = [action.textContent, action.getAttribute("aria-label")].map(labelText).find(value => AD_ACTIONS.has(value));
        trace.candidate("Local CTA", word, action, a);
        trace.note("Local", a.bottom <= l.top + 2 ? "CTA above badge" : a.top >= l.bottom - 2 ? "CTA below badge" : "CTA overlaps badge vertically");
      }
      // A separate nearby reader-facing control, not a caption containing the words.
      if ((a.bottom <= l.top + 2 || a.top >= l.bottom - 2) &&
          Math.max(a.top - l.bottom, l.top - a.bottom) <= Math.min(300, innerHeight * 0.6)) return true;
    }
    return false;
  }

  function localSponsoredLabel(reel, trace = null) {
    if (!reel?.video || !(reel.visibility?.ratio >= 0.50)) {
      trace?.note("Local", !reel?.video ? "No video; image uses side evidence" : "Video is below the local visibility threshold");
      return null;
    }
    const video = reel.video, v = video.getBoundingClientRect();
    for (let scope = video.parentElement, depth = 0; scope && depth < 8; scope = scope.parentElement, depth++) {
      const boundary = scope.matches('body, html, main, [role="main"], [role="feed"], [role="list"]');
      const count = boundary && !trace ? 0 : scope.querySelectorAll("video").length;
      if (trace) trace.note("Local scope", "Depth " + depth + " • " + adDiagnosticTag(scope) + " • video elements " + Math.min(count, 20));
      if (boundary || count !== 1) {
        trace?.note("Local", "Stopped at feed boundary or scope without exactly one video");
        break;
      }
      if (scope.matches(AD_EXCLUDED_REGION)) {
        trace?.note("Local", "Stopped at an excluded caption, dialog, or navigation scope");
        break;
      }
      let inspected = 0;
      for (const label of scope.querySelectorAll(AD_TEXT_SELECTOR)) {
        if (++inspected > 180) break;
        // Exact visible leaf text only. Never inspect a caption's prose, an
        // account link, a button, or an adjacent/hidden card's text.
        const article = label.closest('article, [role="article"]');
        const sidebar = label.closest('aside, [role="complementary"]');
        const unsuitable = (article && !article.contains(video)) || (sidebar && !sidebar.contains(video) && !article?.contains(video)) ||
          label.children.length || label.closest(AD_CONTROL_SELECTOR);
        if (unsuitable && !trace) continue;
        const exact = labelText(label.textContent);
        if (!AD_LABELS.has(exact)) continue;
        if (trace && !label.children.length) trace.candidate("Local badge", exact, label, label.getBoundingClientRect());
        if (unsuitable) {
          trace?.note("Local", "Badge not an independent leaf in the active card");
          continue;
        }
        if (!visibleAdText(label, scope)) {
          trace?.note("Local", "Badge hidden, clipped, or inside an excluded region");
          continue;
        }
        // A two-letter badge can still occupy a full-width metadata row.
        // Measure the visible glyph bounds, not that row's layout width.
        const range = document.createRange();
        range.selectNodeContents(label);
        const glyphs = range.getBoundingClientRect();
        const r = glyphs.width && glyphs.height ? glyphs : label.getBoundingClientRect();
        if (r.height > 55 || r.width > 200 || r.bottom < v.top - 24 || r.top > v.bottom + 24 ||
            r.right < v.left - Math.min(350, innerWidth * 0.6) ||
            r.left > v.right + Math.min(350, innerWidth * 0.6)) {
          trace?.note("Local", "Visible badge outside the card's size or position limits");
          continue;
        }
        const text = exact;
        let pane = label;
        while (pane.parentElement && pane.parentElement !== scope) pane = pane.parentElement;
        if (pane.contains(video)) {
          trace?.note("Local", "Badge and video still share the same branch at this depth");
          continue;
        }
        trace?.note("Local pane", adDiagnosticTag(pane));
        const strong = labelText(label.getAttribute("aria-label")) === text ||
          Boolean(label.closest('[data-testid="ad-label"], [data-testid="sponsored-label"], [data-testid="sponsored-badge"]'));
        // Generic "Ad" could be a caption that happens to say just that.
        // Require independent badge semantics or a separate CTA in its pane.
        if (strong || !SHORT_AD_LABELS.has(text) || distinctAdAction(label, pane, scope, trace)) {
          trace?.note("Local", "Matched explicit badge or independent action");
          return { text, pane, method: "Card badge" };
        }
        trace?.note("Local", "Short badge needs more evidence: no qualifying independent CTA");
        const proof = videoFooterProof({ host: label, rect: r, value: text }, pane, reel, trace);
        if (proof) {
          const result = ownAdEvidence(reel, { text, pane, badge: label, action: proof.control, method: "Video footer badge" }, trace);
          if (result) return result;
        }
      }
    }
    return null;
  }

  const SIDE_PANE_BOUNDARY = 'body, html, main, [role="main"], [role="feed"], [role="list"], [role="dialog"], nav, header';
  const CTA_CONTROL_SELECTOR = 'button, a[href], [role="button"], [role="link"], [tabindex]';

  function screenAdText(node, trace = null, kind = "", word = "") {
    const host = node.parentElement;
    if (!host || !host.isConnected || host.closest('script, style, noscript, template') ||
        host.closest(AD_EXCLUDED_REGION) || host.closest('[aria-label*="comments" i]') ||
        labelText(host.textContent) !== labelText(node.nodeValue)) {
      trace?.note(kind, "Exact text is embedded or inside a hidden, caption, comment, or excluded host");
      return null;
    }
    const range = document.createRange();
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    trace?.candidate(kind, word, host, rect);
    if (rect.left < 0 || rect.top < 0 || rect.right > innerWidth || rect.bottom > innerHeight ||
        rect.width < 5 || rect.height < 6 || rect.height > 55) {
      trace?.note(kind, "Exact text is off-screen, clipped, or outside the glyph-size limits");
      return null;
    }
    if (!visibleAdText(host, host)) {
      trace?.note(kind, "Exact text is not visibly painted or is clipped by an ancestor");
      return null;
    }
    // A clipped caption portaled into the page can still have off-pane text
    // coordinates. Require the glyph center to actually be hit-test visible.
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    if (!hit || (!host.contains(hit) && !hit.contains(host))) {
      if (trace) trace.note(kind, hit === ui.root ? "Glyph center is covered by the settings panel" :
        "Glyph center did not hit its element; another layer or clipping intervenes");
      return null;
    }
    trace?.note(kind, "Glyph center hit its element");
    return { host, rect };
  }

  function sideForText(text, videoRect) {
    const r = text.rect;
    const gap = Math.min(440, Math.max(100, innerWidth * 0.33));
    if (r.right <= videoRect.left - 6 && videoRect.left - r.right <= gap) return "left";
    if (r.left >= videoRect.right + 6 && r.left - videoRect.right <= gap) return "right";
    return null;
  }

  function adSideAlignment(badge, action, videoRect, trace = null) {
    const side = sideForText(badge, videoRect);
    if (!side || sideForText(action, videoRect) !== side) {
      trace?.note("Side alignment", "Badge and supporting control not in the same side lane of the media");
      return null;
    }
    const b = badge.rect, a = action.rect;
    trace?.note("Side order", a.bottom < b.top ? "Supporting control above badge" : "Supporting control not above badge");
    if (b.top < videoRect.top + videoRect.height * 0.52 ||
        b.bottom > videoRect.bottom + Math.min(92, videoRect.height * 0.12) ||
        a.top < videoRect.top + videoRect.height * 0.30 ||
        b.top - a.bottom < 8 ||
        b.top - a.bottom > Math.min(330, videoRect.height * 0.50) ||
        Math.min(Math.abs(b.left - a.left), Math.abs(b.right - a.right)) > 76) {
      trace?.note("Side alignment", "Vertical band, gap, or horizontal alignment outside limits");
      return null;
    }
    trace?.note("Side alignment", "Supporting control is geometrically aligned");
    return side;
  }

  function commonMetadataPane(badge, action, video, side, videoRect, activeCode, trace = null) {
    let pane = badge.host.parentElement;
    for (let depth = 0; pane && depth < 9; depth++, pane = pane.parentElement) {
      if (pane.matches(SIDE_PANE_BOUNDARY) || pane.contains(video)) {
        trace?.note("Association", "Common scope reached the main feed or contained the media; no bounded shared pane");
        return null;
      }
      if (!pane.contains(action.host)) continue;
      const article = pane.closest('article, [role="article"]');
      if (pane.querySelector("video") || (article?.querySelector("video") && !article.contains(video)) ||
          pane.closest('[aria-label*="comments" i]')) {
        trace?.note("Association", "Common pane belongs to comments or another media card");
        return null;
      }
      const scopeBox = pane.getBoundingClientRect();
      if (scopeBox.width) {
        if (scopeBox.width > Math.max(460, innerWidth * 0.48) ||
            (side === "left" ? videoRect.left - scopeBox.right : scopeBox.left - videoRect.right) > 105) {
          trace?.note("Association", "Metadata pane is wider or farther from the media than allowed");
          return null;
        }
      } else if (getComputedStyle(pane).display !== "contents") {
        trace?.note("Association", "Metadata pane has no measurable box");
        return null;
      }
      // Guard broad, detached rails that happen to carry both words. A real
      // pane pairs a small metadata subtree, not a document-wide search hit.
      const count = pane.querySelectorAll("*").length;
      if (count > 160) {
        trace?.note("Association", "Shared pane contains too many descendant elements");
        return null;
      }
      trace?.note("Association", "Shared pane " + adDiagnosticTag(pane) + " • descendants " + count);
      for (const link of pane.querySelectorAll('a[href*="/reel/"], a[href*="/reels/"]')) {
        const linkedCode = reelCodeFromUrlLike(link.href);
        if (linkedCode && linkedCode !== activeCode) {
          trace?.note("Association", "A different Reel link conflicts with the active media");
          return null;
        }
      }
      return pane;
    }
    trace?.note("Association", "No shared metadata pane within the search depth");
    return null;
  }

  function visibleActionControl(action, pane) {
    for (let el = action.host, depth = 0; el && el !== pane && depth < 6; el = el.parentElement, depth++) {
      if (el.matches(CTA_CONTROL_SELECTOR) && (el.getAttribute("tabindex") !== "-1" ||
          el.matches('button, a[href], [role="button"], [role="link"]')) &&
          !el.disabled && el.getAttribute("aria-disabled") !== "true") return true;
      // Some rendered controls are plain React divs; for those require the
      // visible characteristics of a clickable, separately styled action.
      const style = getComputedStyle(el), r = el.getBoundingClientRect();
      const fill = style.backgroundColor;
      const painted = fill && fill !== "transparent" && !/^rgba\([^)]*,\s*0(?:\.0+)?\)$/u.test(fill);
      if (style.cursor === "pointer" && r.width >= Math.max(70, action.rect.width + 12) &&
          r.height >= Math.max(24, action.rect.height + 5) && r.width < innerWidth * 0.62 &&
          (painted || parseFloat(style.borderTopWidth) > 0)) return true;
    }
    return false;
  }

  function paneBranch(pane, node) {
    for (let branch = node; branch && branch !== pane; branch = branch.parentElement) {
      if (branch.parentElement === pane) return branch;
    }
    return null;
  }

  function dedicatedFooterRow(badge, pane) {
    let row = null;
    for (let el = badge.host, depth = 0; el && el !== pane && depth < 5; el = el.parentElement, depth++) {
      if (labelText(el.textContent) !== badge.value) break;
      if (/^(?:block|flex|grid|flow-root|list-item)$/.test(getComputedStyle(el).display)) row = el;
    }
    return row;
  }

  function displayedProfile(link, allowReelsTab = false) {
    try {
      const url = new URL(link.href, location.origin);
      if (url.origin !== location.origin) return null;
      const tab = allowReelsTab && url.pathname.match(/^\/([A-Za-z0-9._]+)\/reels\/?$/);
      const name = accountFromUrlLike(tab ? "/" + tab[1] + "/" : url.href);
      if (!name) return null;
      const label = [link, ...link.querySelectorAll('span, [dir]')].find(el =>
        labelText(el.textContent).replace(/^@/, "") === name && elementIsVisible(el));
      if (!label) return null;
      const range = document.createRange();
      range.selectNodeContents(label);
      const glyphs = range.getBoundingClientRect();
      return glyphs.width && glyphs.height ? glyphs : label.getBoundingClientRect();
    } catch { return null; }
  }

  function readableCaptionBox(el, pane, captionControl = null) {
    // Match genuine visible caption text, including paragraphs, but not a
    // comment thread, an account link, a control or navigation text.
    const mutedRegions = '[role="dialog"], nav, [aria-label*="comments" i], [data-comment], [data-testid*="comment" i], .comment, [aria-hidden="true"], [inert]';
    const control = el.closest(AD_CONTROL_SELECTOR);
    if (el.closest(mutedRegions) || (control && control !== captionControl) || el.querySelector("video")) return null;
    const value = labelText(el.textContent);
    if (value.length < 15 || value.length > 1500 || (value.match(/\p{L}{2,}/gu) || []).length < 2) return null;
    for (let node = el; node && pane.contains(node); node = node.parentElement) {
      const style = getComputedStyle(node);
      if (Number(style.opacity) === 0 || style.visibility === "hidden" || style.display === "none") return null;
      if (node === pane) break;
    }
    const visible = rectVisibility(el);
    if (!visible || visible.visibleArea < 100 || visible.ratio < 0.6) return null;
    // The full text range of a collapsed caption can extend outside its slot.
    if (captionControl) return visible.rect;
    const range = document.createRange();
    range.selectNodeContents(el);
    const box = range.getBoundingClientRect();
    return box.width > 35 && box.height >= 8 ? box : visible.rect;
  }

  function wrappedFooterCaption(badge, branch) {
    // Desktop Reels can wrap their expandable caption in a presentation
    // sibling. The exact disclosure must still occupy its own neutral row.
    if (!branch?.matches("div") || branch.children.length !== 1 ||
        branch.firstElementChild !== badge.host || !badge.host.matches('span[dir="auto"]')) return null;
    const caption = branch.previousElementSibling;
    if (!caption?.matches('div[role="presentation"]') || caption.children.length !== 1) return null;
    const control = caption.firstElementChild;
    if (!control.matches('div[role="button"][tabindex="0"]:not([aria-disabled="true"])')) return null;
    const boxes = control.querySelectorAll('div[dir="auto"]');
    const author = caption.previousElementSibling;
    return boxes.length === 1 && author ? { caption, control, box: boxes[0], author } : null;
  }

  function sameProfileAvatar(profile, author) {
    const path = new URL(profile.href).pathname.replace(/\/$/, "");
    return [...author.querySelectorAll('a[href]')].some(link => link !== profile &&
      link.origin === location.origin && link.pathname.replace(/\/$/, "") === path &&
      link.querySelector("img") && visibleAdText(link, author));
  }

  function videoFooterProof(badge, pane, reel, trace = null) {
    if (!reel?.video || !pane || pane.contains(reel.video) ||
        pane.querySelector("video") || pane.querySelectorAll("*").length > 160) {
      trace?.note("Footer", !reel?.video ? "No-CTA footer path is video-only" : "Scope contains media or is too broad");
      return null;
    }
    const row = dedicatedFooterRow(badge, pane);
    const badgeBranch = row && paneBranch(pane, row);
    trace?.note("Footer", badgeBranch ? "Independent badge row: yes" : "Independent badge row: no");
    if (!badgeBranch) return null;
    // The entire badge branch is independently dedicated to disclosure, not
    // a final line of someone's caption or account text.
    if (labelText(badgeBranch.textContent) !== badge.value) {
      trace?.note("Footer", "Badge not alone in its independent branch");
      return null;
    }
    const wrapped = wrappedFooterCaption(badge, badgeBranch);
    const activeCode = reel.code || currentReelCode();
    const authorLinks = [];
    for (const link of pane.querySelectorAll('a[href]')) {
      const code = reelCodeFromUrlLike(link.href);
      if (code && code !== activeCode) {
        trace?.note("Footer", "Another Reel link conflicts with the active media");
        return null;
      }
      // Caption @mentions are not candidate author links in this layout.
      if (badgeBranch.contains(link) || (wrapped && !wrapped.author.contains(link))) continue;
      const rect = displayedProfile(link, Boolean(wrapped));
      if (rect && visibleAdText(link, pane)) authorLinks.push({ link, rect });
    }
    trace?.note("Footer", authorLinks.length === 1 ? "One visible same-origin author profile: yes" : "One visible same-origin author profile: no");
    if (authorLinks.length !== 1) return null;
    const { link: profile, rect: a } = authorLinks[0], b = badge.rect;
    if (wrapped && !sameProfileAvatar(profile, wrapped.author)) {
      trace?.note("Footer", "Expandable caption layout has no matching author avatar");
      return null;
    }
    if (a.bottom > b.top - 18 || b.top - a.bottom > Math.min(290, innerHeight * 0.44) ||
        Math.abs(a.left - b.left) > 102) {
      trace?.note("Footer", "Author row not aligned above badge");
      return null;
    }
    const controls = [...pane.querySelectorAll(CTA_CONTROL_SELECTOR)].filter(control => {
      if ((wrapped && !wrapped.author.contains(control)) ||
          control.contains(profile) || profile.contains(control) || badgeBranch.contains(control) ||
          control.closest('a[href]') === profile ||
          !FOLLOW_CONTROL_NAMES.has(labelText(control.textContent || control.getAttribute("aria-label"))) ||
          !visibleAdText(control, pane) || control.disabled || control.getAttribute("aria-disabled") === "true") return false;
      const f = control.getBoundingClientRect();
      return Math.abs((f.top + f.bottom - a.top - a.bottom) / 2) < 27 &&
        f.left >= a.left - 10 && f.left - a.right < 155;
    });
    const distinct = controls.filter(el => !controls.some(child => child !== el && el.contains(child)));
    trace?.note("Footer", distinct.length === 1 ? "Distinct Follow or Following control: yes" : "Distinct Follow or Following control: no");
    if (distinct.length !== 1) return null;
    const control = distinct[0];
    if (wrapped) {
      const c = readableCaptionBox(wrapped.box, pane, wrapped.control);
      if (c && c.width > 35 && c.height >= 8 && c.top >= a.bottom - 3 &&
          c.bottom <= b.top - 3 && Math.abs(c.left - b.left) <= 68) {
        trace?.note("Footer", "Separate visible expandable caption between author and badge: yes");
        return { profile, control, rect: a };
      }
      trace?.note("Footer", "Separate visible expandable caption between author and badge: no");
      return null;
    }
    for (const caption of pane.querySelectorAll('p, span, [dir="auto"], div')) {
      const branch = paneBranch(pane, caption);
      if (!branch || branch === badgeBranch || branch.contains(profile) || branch.contains(control) ||
          caption.contains(row) || row.contains(caption)) continue;
      const c = readableCaptionBox(caption, pane);
      if (c && c.top >= a.bottom - 3 && c.bottom <= b.top - 3 && Math.abs(c.left - b.left) <= 68) {
        trace?.note("Footer", "Separate visible caption between author and badge: yes");
        return { profile, control, rect: a };
      }
    }
    trace?.note("Footer", "Separate visible caption between author and badge: no");
    return null;
  }

  function uniqueVideoFooterPane(badge, reel, videoRect, competingVideos, trace = null) {
    const side = sideForText(badge, videoRect);
    if (!reel?.video || !side) return null;
    for (let pane = badge.host.parentElement, depth = 0; pane && depth < 9; pane = pane.parentElement, depth++) {
      if (pane.matches(SIDE_PANE_BOUNDARY) || pane.contains(reel.video)) break;
      const proof = videoFooterProof(badge, pane, reel, trace);
      if (!proof) continue;
      const peer = { host: proof.profile, rect: proof.rect };
      if (adSideAlignment(badge, peer, videoRect, trace) !== side) return null;
      if (competingVideos.some(other => adSideAlignment(badge, peer, other.rect))) {
        trace?.note("Association", "A different visible video fits the same footer");
        return null;
      }
      const paired = commonMetadataPane(badge, peer, reel.video, side, videoRect, reel.code || currentReelCode(), trace);
      if (paired !== pane) return null;
      return { text: badge.value, pane, badge: badge.host, action: proof.control, method: "Side video footer badge" };
    }
    return null;
  }

  function sidePaneAdLabel(reel, trace = null) {
    const video = reelAnchor(reel);
    if (!isReelsPage() || !video || !(reel.visibility?.ratio >= 0.64) ||
        !document.body || !document.createTreeWalker || document.hidden) {
      trace?.note("Side", "Required active, sufficiently visible portrait media or foreground Reels page is absent");
      return null;
    }
    const videoRect = reel.kind === "static-ad" ? reel.visibility.rect : video.getBoundingClientRect();
    if (videoRect.height < 250 || videoRect.width > videoRect.height * 1.28) {
      trace?.note("Side", "Active media is too small or not portrait");
      return null;
    }
    const text = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const badges = [], actions = [];
    for (let node = text.nextNode(), n = 0; node && n < 18000; node = text.nextNode(), n++) {
      if (node.nodeValue.length > 65) continue;
      const value = labelText(node.nodeValue);
      if (!AD_LABELS.has(value) && !AD_ACTIONS.has(value)) continue;
      const item = screenAdText(node, trace, AD_LABELS.has(value) ? "Side badge" : "Side CTA", value);
      if (!item) continue;
      if (!sideForText(item, videoRect)) {
        trace?.note("Side", "Exact badge or CTA is outside the permitted lane next to active media");
        continue;
      }
      if (AD_LABELS.has(value)) {
        if (!item.host.closest(AD_CONTROL_SELECTOR)) badges.push({ ...item, value });
      } else actions.push(item);
      if (badges.length > 10 || actions.length > 10) {
        trace?.note("Side", "Too many visible candidates to associate unambiguously");
        return null;
      }
    }

    const qualifyingPanes = new Map();
    const competingVideos = [...document.querySelectorAll("video")]
      .filter(el => el !== video)
      .map(el => rectVisibility(el)).filter(item => item && item.ratio >= 0.30);
    if (trace) trace.note("Side", "Lane candidates: " + badges.length + " badges, " + actions.length +
      " CTA controls • other visible video elements " + Math.min(competingVideos.length, 20));
    if (trace && !badges.length) trace.note("Side", "No visible exact badge qualified for the side lane");
    if (trace && !actions.length) trace.note("Side", "No recognized visible CTA in the side lane");
    for (const badge of badges) {
      const footer = uniqueVideoFooterPane(badge, reel, videoRect, competingVideos, trace);
      if (footer) qualifyingPanes.set(footer.pane, footer);
      if (qualifyingPanes.size > 1) {
        trace?.note("Association", "Multiple plausible metadata panes");
        return null;
      }
      for (const action of actions) {
        const side = adSideAlignment(badge, action, videoRect, trace);
        if (!side) continue;
        if (competingVideos.some(other => adSideAlignment(badge, action, other.rect))) {
          trace?.note("Association", "A different visible video fits the same badge and CTA");
          continue;
        }
        const pane = commonMetadataPane(badge, action, video, side, videoRect, reel.code || currentReelCode(), trace);
        if (!pane) continue;
        if (!visibleActionControl(action, pane)) {
          trace?.note("Association", "Exact CTA text was not a visible, independent enabled control");
          continue;
        }
        qualifyingPanes.set(pane, { text: badge.value, pane, badge: badge.host, action: action.host, method: "Side badge + CTA" });
        if (qualifyingPanes.size > 1) {
          trace?.note("Association", "Multiple plausible metadata panes");
          return null;
        }
      }
    }
    return qualifyingPanes.values().next().value || null;
  }

  function compactPresentationButton(row) {
    return row?.matches('div[role="presentation"]') && row.children.length === 1 &&
      row.firstElementChild.matches('div[role="button"][tabindex="0"]:not([aria-disabled="true"])');
  }

  function compactDisclosureLeaf(label, boundary) {
    if (label.children.length || label.closest(AD_EXCLUDED_REGION)) return false;
    for (let el = label; el && el !== boundary; el = el.parentElement) {
      const css = getComputedStyle(el);
      if (el.hidden || css.display === "none" || css.visibility !== "visible" || Number(css.opacity) === 0) return false;
    }
    // A disclosure can be clipped by the compact caption viewport, but must
    // be a rendered row, not a dormant/template copy or hidden caption text.
    const r = label.getBoundingClientRect();
    return r.width >= 5 && r.height >= 6 && r.height <= 55;
  }

  function compactVideoByline(author, overlay, videoRect, l) {
    if (!author) return null;
    // Confirm the byline separately, even if the caption contains @mentions.
    const choices = [...author.querySelectorAll('a[href]')].filter(link =>
      link.origin === location.origin && /^\/[A-Za-z0-9._]+\/reels\/?$/.test(link.pathname) && link.querySelector("img"));
    if (choices.length !== 1) return null;
    const profile = choices[0], a = displayedProfile(profile, true);
    if (!a || !visibleAdText(profile, overlay)) return null;
    const follow = [...author.querySelectorAll('button, [role="button"]')].filter(el =>
      FOLLOW_CONTROL_NAMES.has(labelText(el.textContent || el.getAttribute("aria-label"))) &&
      !profile.contains(el) && !el.contains(profile) && !el.disabled &&
      el.getAttribute("aria-disabled") !== "true" && visibleAdText(el, overlay));
    if (follow.length !== 1) return null;
    const f = follow[0].getBoundingClientRect();
    if (Math.abs((f.top + f.bottom - a.top - a.bottom) / 2) > 30 ||
        a.left < videoRect.left - 32 || a.left > videoRect.right - 20 ||
        a.top < videoRect.top + videoRect.height * 0.38 || a.bottom > videoRect.bottom + 100 ||
        l.left < videoRect.left - 32 || l.left > videoRect.right || l.top < a.bottom - 3 ||
        l.bottom > videoRect.bottom + 125 || l.top - a.bottom > Math.min(325, videoRect.height * 0.56)) return null;
    return follow[0];
  }

  function compactFooterProof(label, overlay, videoRect, activeCode) {
    const row = label.parentElement, wrapper = row?.parentElement, pane = wrapper?.parentElement;
    if (!row?.matches("div:not([role])") || !wrapper?.matches("div:not([role])") ||
        row.children.length !== 1 || wrapper.children.length !== 1 ||
        labelText(wrapper.textContent) !== labelText(label.textContent) ||
        !pane?.matches("div:not([role])") || !overlay.contains(pane) ||
        pane.children.length < 3 || pane.children.length > 7 || pane.lastElementChild !== wrapper ||
        !compactDisclosureLeaf(label, overlay)) return null;

    // A collapsed caption and a translation row can both look like presentation
    // buttons. Prove the byline for each layout rather than guessing which is
    // which from a role or an English label.
    const adjacent = wrapper.previousElementSibling;
    const captionRows = [adjacent];
    if (compactPresentationButton(adjacent) && !adjacent.querySelector("a[href], video")) {
      captionRows.push(adjacent.previousElementSibling);
    }
    const l = label.getBoundingClientRect();
    const matches = [];
    for (const caption of captionRows) {
      if (!caption || (!compactPresentationButton(caption) &&
          (!caption.matches("div:not([role])") || !caption.querySelector("span[dir],div[dir]")))) continue;
      const follow = compactVideoByline(caption.previousElementSibling, overlay, videoRect, l);
      if (follow) matches.push(follow);
    }
    if (matches.length !== 1) return null;
    for (const link of overlay.querySelectorAll('a[href*="/reel/"], a[href*="/reels/"]')) {
      const code = reelCodeFromUrlLike(link.href);
      if (code && code !== activeCode) return null;
    }
    return { text: labelText(label.textContent), pane, badge: label, action: matches[0], method: "Compact video footer badge" };
  }

  function compactSponsoredLabel(reel, trace = null) {
    const video = reel?.video;
    if (!video || document.hidden || !isReelsPage() || !(reel.visibility?.ratio >= 0.56)) return null;
    const v = video.getBoundingClientRect();
    if (v.height < 270 || v.width > 620 || v.width > v.height * 0.94) return null;
    let scope = video.parentElement;
    // The compact overlay can be about eight ancestors away from its own
    // video. Never cross the feed boundary or another mounted video.
    for (let depth = 1; scope && depth <= 11; depth++, scope = scope.parentElement) {
      if (scope.matches(SIDE_PANE_BOUNDARY) || scope.querySelectorAll("video").length !== 1) break;
      const overlays = new Set([...scope.querySelectorAll('div[role="slider"][aria-valuemin][aria-valuemax]')]
        .map(slider => slider.parentElement)
        .filter(el => el?.matches('div[role="button"][tabindex="0"]:not([aria-disabled="true"])') &&
          el.parentElement?.matches('div[role="presentation"]') && !el.contains(video) &&
          !el.closest(AD_EXCLUDED_REGION) && !el.querySelector("video")));
      if (!overlays.size) continue;
      if (overlays.size !== 1) return null;
      const overlay = overlays.values().next().value;
      if (overlay.querySelectorAll("*").length > 180) return null;
      const candidates = [...overlay.querySelectorAll('span[dir="auto"]')].filter(label =>
        !label.children.length && AD_LABELS.has(labelText(label.textContent)) &&
        label.closest(AD_CONTROL_SELECTOR) === overlay);
      if (candidates.length !== 1) {
        trace?.note("Compact", "No unique standalone disclosure inside the active video overlay");
        return null;
      }
      const result = compactFooterProof(candidates[0], overlay, v, reel.code || currentReelCode());
      trace?.note("Compact", result ? "Separate disclosure and author verified in the active video overlay" :
        "Standalone disclosure found, but compact footer or author proof failed");
      return ownAdEvidence(reel, result, trace);
    }
    return null;
  }

  function compactStaticAdLabel(reel, trace = null) {
    const image = reel?.anchor, frame = reel?.visibility?.rect;
    if (reel?.kind !== "static-ad" || !image || !frame || document.hidden ||
        reel.visibility.ratio < 0.66 || frame.width > 620 || frame.height < 270) return null;
    const inset = Math.min(20, frame.width * 0.06);
    const inLowerLeft = r => r.left >= frame.left - inset && r.right <= frame.right + inset &&
      r.left < frame.left + frame.width * 0.48 && r.top >= frame.top + frame.height * 0.52 &&
      r.bottom <= frame.bottom + 22;
    const inspected = new Set(), clips = new Map();
    for (let scope = image.parentElement, depth = 1; scope && depth <= 12; depth++, scope = scope.parentElement) {
      if (scope.matches(SIDE_PANE_BOUNDARY) || scope.querySelector("video")) break;
      // Do not widen to a feed containing a neighboring creative, even when
      // its image is currently clipped but its controls are still mounted.
      const otherMedia = [...scope.querySelectorAll("img, canvas")].some(other => {
        if (other === image) return false;
        const r = other.getBoundingClientRect();
        return r.height >= 240 && r.width >= 135;
      });
      if (otherMedia) break;

      const confirmed = [];
      for (const label of scope.querySelectorAll('span[dir="auto"]')) {
        inspected.add(label);
        if (inspected.size > 200) return null;
        const value = labelText(label.textContent);
        if (label.children.length || label.childNodes.length !== 1 || !AD_LABELS.has(value) ||
            label.closest(AD_EXCLUDED_REGION)) continue;
        const row = label.parentElement, wrapper = row?.parentElement, pane = wrapper?.parentElement;
        if (!row?.matches("div:not([role])") || row.children.length !== 1 ||
            !wrapper?.matches("div:not([role])") || wrapper.children.length !== 1 ||
            labelText(wrapper.textContent) !== value || !pane || !scope.contains(pane) ||
            pane.lastElementChild !== wrapper || pane.children.length < 2 || pane.children.length > 9 ||
            pane.contains(image) || pane.querySelector("video") || pane.querySelectorAll("*").length > 160) continue;
        const enclosingControl = label.closest(AD_CONTROL_SELECTOR);
        if (enclosingControl && (pane.contains(enclosingControl) ||
            !scope.contains(enclosingControl) || enclosingControl.contains(image) ||
            !enclosingControl.matches('div[role="button"]'))) continue;
        let mediaBranch = image, overlayBranch = pane;
        while (mediaBranch.parentElement && mediaBranch.parentElement !== scope) mediaBranch = mediaBranch.parentElement;
        while (overlayBranch.parentElement && overlayBranch.parentElement !== scope) overlayBranch = overlayBranch.parentElement;
        if (mediaBranch === overlayBranch || mediaBranch.parentElement !== scope || overlayBranch.parentElement !== scope) continue;
        const article = pane.closest('article, [role="article"]');
        if (article && !article.contains(image)) continue;
        const badge = screenAdText(label.firstChild, trace, "Compact image badge", value);
        if (!badge || !inLowerLeft(badge.rect)) continue;
        const buttons = [];
        for (const link of pane.querySelectorAll('a[href]')) {
          const presentation = link.closest('[role="presentation"]');
          if (link.origin === location.origin || link.protocol !== "https:" ||
              link.getAttribute("aria-disabled") === "true" || !visibleAdText(link, pane) ||
              (presentation && pane.contains(presentation))) continue;
          const name = labelText(link.textContent);
          const exact = AD_ACTIONS.has(name);
          // A Meta ad redirect can put the visible CTA and auxiliary text
          // in the same anchor. Only this known endpoint can use an exact
          // visible descendant label instead of the full anchor text.
          const metaAdRedirect = link.origin === "https://www.facebook.com" &&
            /^\/ads\/ig_redirect\/?$/.test(link.pathname) && !link.username && !link.password;
          if (!exact && !metaAdRedirect) continue;
          const box = rectVisibility(link, clips);
          if (!box || box.ratio < 0.56 || box.rect.width < 45 || box.rect.height < 22) continue;
          const walker = document.createTreeWalker(link, NodeFilter.SHOW_TEXT);
          let node, matches = 0;
          while ((node = walker.nextNode())) {
            const word = labelText(node.nodeValue);
            if (exact ? word !== name : !AD_ACTIONS.has(word)) continue;
            const glyph = screenAdText(node, trace, "Compact image CTA", word);
            if (!glyph || !inLowerLeft(glyph.rect)) continue;
            const gap = badge.rect.top - glyph.rect.bottom;
            if (gap >= 10 && gap <= Math.min(310, frame.height * 0.44) &&
                Math.abs(badge.rect.left - glyph.rect.left) <= Math.min(90, frame.width * 0.24)) {
              if (++matches > 1) break;
            }
          }
          if (matches === 1) buttons.push(link);
        }
        if (buttons.length !== 1) continue;
        confirmed.push({ text: value, pane, badge: label, action: buttons[0], method: "Compact image badge + CTA" });
      }
      if (confirmed.length > 1) {
        trace?.note("Compact image", "Multiple plausible overlays for the active image");
        return null;
      }
      if (confirmed.length === 1) {
        trace?.note("Compact image", "Independent disclosure and CTA share the active image card");
        return confirmed[0];
      }
    }
    trace?.note("Compact image", "No independent disclosure and real CTA shared the active image card");
    return null;
  }

  function sameVideoPreview(video, image, v, r) {
    if (video.tagName !== "VIDEO" || image.tagName !== "IMG" ||
        !image.closest('[aria-hidden="true"]')) return false;
    const overlap = Math.max(0, Math.min(v.right, r.right) - Math.max(v.left, r.left)) *
      Math.max(0, Math.min(v.bottom, r.bottom) - Math.max(v.top, r.top));
    if (overlap < Math.max(v.width * v.height, r.width * r.height) * 0.80) return false;
    // A same-size accessibility-hidden image only counts as a preview when
    // both layers are contained by a bounded, single-video player subtree.
    for (let scope = video.parentElement, depth = 1; scope && depth <= 12; depth++, scope = scope.parentElement) {
      if (scope.matches(SIDE_PANE_BOUNDARY) || scope.querySelectorAll("video").length !== 1) break;
      if (scope.contains(image)) return true;
    }
    return false;
  }

  function dangerousAdLabel(reel, trace = null) {
    const anchor = reelAnchor(reel), frame = reel?.visibility?.rect;
    if (!anchor || !frame || !isReelsPage() || document.hidden ||
        reel.visibility.ratio < 0.60 || frame.height < 270) return null;
    const fits = (glyph, rect) => glyph.rect.top >= rect.top + rect.height * 0.42 &&
      glyph.rect.bottom <= rect.bottom + Math.min(60, rect.height * 0.12) &&
      (sideForText(glyph, rect) ||
        (glyph.rect.left >= rect.left - 10 && glyph.rect.right <= rect.right + 10));
    const tree = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const candidates = [];
    let node;
    for (let count = 0; count < 18000 && (node = tree.nextNode()); count++) {
      if (node.nodeValue.length > 12 || labelText(node.nodeValue) !== "ad") continue;
      const host = node.parentElement;
      if (!host?.matches("span, small, div") || host.children.length ||
          host.matches(AD_CONTROL_SELECTOR) || host.closest("a, button")) continue;
      const article = host.closest('article, [role="article"]');
      if (article && !article.contains(anchor)) continue;
      const glyph = screenAdText(node, trace, "Dangerous badge", "ad");
      if (glyph && fits(glyph, frame)) {
        candidates.push({ glyph, article });
        if (candidates.length > 1) return null;
      }
    }
    const match = candidates[0];
    if (!match) return null;
    // In the badge-only option there is deliberately no CTA or byline proof,
    // but do not guess which media owns an ambiguous detached badge.
    const clips = new Map();
    for (const other of document.querySelectorAll("main img, main canvas, [role=main] img, [role=main] canvas, video")) {
      if (other === anchor || (match.article && !match.article.contains(other))) continue;
      const r = other.getBoundingClientRect();
      if (r.height < 240 || r.width < 135 || !fits(match.glyph, r)) continue;
      if ((rectVisibility(other, clips)?.ratio || 0) >= 0.35) {
        if (sameVideoPreview(anchor, other, frame, r)) {
          trace?.note("Dangerous badge", "Ignored an accessibility-hidden preview of the active video");
          continue;
        }
        trace?.note("Dangerous badge", "Another visible media card fits the same badge");
        trace?.note("Dangerous badge conflict", adDiagnosticTag(other) + " • " + adDiagnosticRect(r));
        return null;
      }
    }
    const { host } = match.glyph;
    const result = ownAdEvidence(reel, { text: "ad", pane: host.parentElement || host,
      badge: host, action: host, method: "Dangerous: visible Ad only" }, trace);
    if (!trace) adProbe.method = result?.method || "None";
    return result;
  }

  function ownAdEvidence(reel, result, trace = null) {
    if (!result) return null;
    const anchor = reelAnchor(reel), identity = `${reel.id}|${reel.src}`;
    const owner = detachedBadgeOwners.get(result.badge);
    if ((owner && (owner.anchor !== anchor || owner.identity !== identity)) ||
        (!owner && navigation.state !== "watching" && navigation.startAnchor !== anchor && reel.kind !== "static-ad")) {
      trace?.note("Association", owner ? "Badge is attached to a different or previous media item" : "New badge association withheld while navigation settles");
      return null;
    }
    if (!owner && !trace) detachedBadgeOwners.set(result.badge, { anchor, identity });
    trace?.note("Association", owner ? "Badge belongs to the active media item" : "Badge could be associated with active media; read-only probe did not attach it");
    return result;
  }

  function linkedSideEvidence(reel) {
    const anchor = reelAnchor(reel);
    if (!anchor) return null;
    const now = Date.now(), identity = `${reel.id}|${reel.src}`;
    if (adProbe.video === anchor && adProbe.identity === identity && adProbe.until > now &&
        (!adProbe.result || (adProbe.result.pane.isConnected && adProbe.result.badge.isConnected && adProbe.result.action.isConnected))) {
      adProbe.method = adProbe.result?.method || "None";
      return adProbe.result;
    }
    // Portals can stay mounted after the feed moves. A disclosure that proved
    // one item can never be reused to skip a different visual item.
    const compact = compactStaticAdLabel(reel);
    const result = ownAdEvidence(reel, compact || sidePaneAdLabel(reel));
    if (result && !compact && reel.kind === "static-ad") result.method = "Static badge + CTA";
    adProbe = { method: result?.method || "None", video: anchor, identity, until: now + 240, result };
    return result;
  }

  function sponsoredLabel(reel) {
    if (cfg.adBadgeOnly) return dangerousAdLabel(reel);
    if (reel?.kind === "static-ad") return reel.evidence || null;
    const found = localSponsoredLabel(reel) || compactSponsoredLabel(reel);
    if (found) {
      adProbe.method = found.method;
      return found;
    }
    return linkedSideEvidence(reel);
  }

  function adDiagnosticTag(el) {
    const name = el?.tagName?.toLowerCase();
    const tag = ["a", "article", "aside", "body", "button", "canvas", "div", "footer", "header", "html", "img",
      "li", "main", "nav", "p", "section", "small", "span", "ul", "video"].includes(name) ? name : "element";
    const role = el?.getAttribute("role");
    return ["article", "button", "complementary", "dialog", "feed", "img", "link", "list", "main", "menu", "note",
      "region", "toolbar"].includes(role) ? `${tag} (role ${role})` : tag;
  }

  function adDiagnosticRect(rect) {
    if (!rect) return "not measurable";
    const coarse = (value, size) => `${Math.max(-100, Math.min(200,
      Math.round(value / Math.max(1, size) * 50) * 2))}%`;
    return `x ${coarse(rect.left, innerWidth)}, y ${coarse(rect.top, innerHeight)}, width ${coarse(rect.width, innerWidth)}, height ${coarse(rect.height, innerHeight)}`;
  }

  function diagnosticReelsSnapshot() {
    // Read the current selection when it still exists. Do not call the
    // operational selector, which can bind video identities to the route.
    const active = reelAnchor(currentReel);
    const clips = new Map();
    if (active && isReelsPage()) {
      const visible = rectVisibility(active, clips);
      if (visible && visible.ratio >= 0.25) return { ...currentReel, visibility:
        currentReel.video ? visible : staticFrame(active, visible, clips) };
    }
    const videos = [...document.querySelectorAll("video")].map(video => ({ video, visibility: rectVisibility(video, clips) }))
      .filter(item => item.visibility && item.visibility.ratio >= 0.25 && item.visibility.visibleArea >= 1000)
      .sort((a, b) => b.visibility.visibleArea - a.visibility.visibleArea ||
        a.visibility.centerDistance - b.visibility.centerDistance);
    if (videos.length) {
      const { video, visibility } = videos[0];
      const src = video.currentSrc || video.src || "";
      const linkCode = reelCodeFromUrlLike(nearestReelLink(video)?.href);
      const known = videoBindings.get(video);
      const code = linkCode || (known?.src === src ? known.code : null);
      const id = code ? `code:${code}` : src ? `src:${src}` : `video:${videoElementIds.get(video) || "unknown"}`;
      return { video, id, src, code, visibility, diagnosticOnly: true };
    }
    const images = [...document.querySelectorAll('main img, [role="main"] img, main canvas, [role="main"] canvas')]
      .filter(el => el.tagName === "IMG" ? el.complete && el.naturalWidth > 0 : el.width > 0 && el.height > 0)
      .filter(el => !el.closest(AD_EXCLUDED_REGION))
      .map(anchor => ({ anchor, visibility: rectVisibility(anchor, clips) }))
      .filter(item => {
        if (!item.visibility || item.visibility.ratio < 0.66 || item.visibility.visibleArea < 32000) return false;
        const r = item.visibility.rect, cx = r.left + r.width * 0.5;
        return r.height >= 270 && r.width >= 145 && r.width <= r.height * 1.26 &&
          cx >= innerWidth * 0.23 && cx <= innerWidth * 0.77;
      })
      .sort((a, b) => b.visibility.visibleArea - a.visibility.visibleArea ||
        a.visibility.centerDistance - b.visibility.centerDistance);
    if (!images.length) return null;
    const { anchor, visibility } = images[0], saved = staticBindings.get(anchor);
    return { kind: "static-ad", anchor, video: null, id: saved ? `static-ad:${saved.generation}` : "diagnostic-static",
      src: "", code: null, visibility: staticFrame(anchor, visibility, clips), diagnosticOnly: true };
  }

  function collectAdDiagnostics() {
    const title = `InstaDoomScroller ad diagnostics • v${VERSION}`;
    const bucket = size => Math.max(100, Math.round(size / 100) * 100);
    const state = [
      "automation " + (cfg.enabled ? "on" : "off"),
      "sponsored skip " + (cfg.skipAds ? "on" : "off"),
      "dangerous badge-only mode " + (cfg.adBadgeOnly ? "on" : "off"),
      "timed pause " + (sessionControl.pausedUntil > Date.now() ? "on" : "off"),
      document.hidden ? "background tab" : "visible tab",
      navigation.state === "watching" ? "no transition pending" : "transition pending",
    ];
    const header = [title, `Viewport: approximately ${bucket(innerWidth)} × ${bucket(innerHeight)} CSS px (coordinates below are rounded percentages)`,
      "State: " + state.join("; "), "Only fixed signals and coarse layout are included; not page text or identifiers."];
    if (!isReelsPage() || document.hidden) {
      return [...header, "Result: Not checked; foreground Reels view unavailable."].join("\n");
    }
    const reel = diagnosticReelsSnapshot();
    if (!reel) return [...header, "Item: No sufficiently visible video or portrait image.", "Result: No active media to examine."].join("\n");
    const anchor = reelAnchor(reel);
    const kind = reel.video ? "video" : "static image candidate";
    header.push("Item: " + kind + " • " + adDiagnosticTag(anchor) + " • " + adDiagnosticRect(reel.visibility.rect) +
      (reel.video ? " • media " + (reel.video.paused ? "paused" : "playing") + " • readyState " +
        Math.min(4, Math.max(0, Math.round(reel.video.readyState || 0))) : " • no video readiness"));
    if (reel.diagnosticOnly) header.push("Item source: visible layout snapshot; no active association was changed.");
    const block = automationBlockReason(reel, "ad");
    if (block) header.push("Ad dispatch guard: " + block);
    const lines = [], seen = new Set();
    let clipped = false;
    const trace = {
      note(stage, value) {
        const line = `${stage}: ${value}`;
        if (seen.has(line)) return;
        if (lines.length >= 68) { clipped = true; return; }
        seen.add(line);
        lines.push(line);
      },
      candidate(kind, token, element, rect) {
        // Only fixed dictionary terms can leave this inspection.
        if (!AD_LABELS.has(token) && !AD_ACTIONS.has(token)) return;
        this.note(kind, `${token} • ${adDiagnosticTag(element)} • ${adDiagnosticRect(rect)}`);
      },
    };
    let method;
    if (cfg.adBadgeOnly) {
      method = dangerousAdLabel(reel, trace)?.method;
    } else {
      const local = localSponsoredLabel(reel, trace) || compactSponsoredLabel(reel, trace);
      const compact = local ? null : compactStaticAdLabel(reel, trace);
      const side = local ? null : ownAdEvidence(reel, compact || sidePaneAdLabel(reel, trace), trace);
      const match = local || side;
      method = match && (reel.video || compact ? match.method : "Static badge + CTA");
    }
    header.push("Result: " + (method ? `Confirmed by ${method}` :
      "No confirmed badge in the bounded probe."));
    const output = [...header, "", ...lines].join("\n");
    const footer = "\nAdditional repeated or out-of-limit details omitted.";
    if (output.length > 6200) {
      const end = output.lastIndexOf("\n", 6200);
      return output.slice(0, end > 0 ? end : 6200) + footer;
    }
    return clipped ? output + footer : output;
  }

  function buildAdDiagnosticCopy() {
    const group = element("div", "ad-diagnostic-copy");
    const button = element("button", "button", "Copy ad diagnostics");
    button.type = "button";
    const hint = element("p", "empty", "Copies a read-only snapshot of the visible ad evidence. Nothing is sent.");
    const status = element("p", "ad-diagnostic-feedback");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    const output = element("textarea", "ad-diagnostic-report");
    output.readOnly = true;
    output.hidden = true;
    output.rows = 7;
    output.spellcheck = false;
    output.setAttribute("aria-label", "Ad diagnostics report");
    let pending = false;
    button.addEventListener("click", async event => {
      if (!event.isTrusted || pending) return;
      pending = true;
      output.hidden = true;
      output.value = "";
      setText(status, "");
      try {
        const report = collectAdDiagnostics();
        try {
          if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
          await navigator.clipboard.writeText(report);
          setText(status, "Ad diagnostics copied. Paste the report where you want to share it.");
        } catch {
          output.value = report;
          output.hidden = false;
          setText(status, "Clipboard unavailable. The report below is selected so you can copy it manually.");
          output.focus();
          output.select();
        }
      } catch {
        setText(status, "Couldn't inspect the current Reel. Keep it visible and try again.");
      } finally {
        pending = false;
      }
    });
    group.append(hint, button, status, output);
    return group;
  }

  function clickExactNextButton(reel) {
    const anchor = reelAnchor(reel);
    if (!anchor) return false;
    const scope = anchor.closest('[role="dialog"], main, [role="main"]') ||
      document.querySelector('main, [role="main"]') || document.body;
    if (!scope) return false;
    const explicit = /^(?:(?:go|scroll|move|navigate)\s+(?:to\s+)?(?:the\s+)?)?(?:next\s+(?:reel|video)|következő\s+(?:reel|videó))$/i;
    const generic = /^(?:next|down|scroll down|következő|lefelé)$/i;
    const area = anchor.getBoundingClientRect();
    let localButton = null;
    const adPane = sponsoredLabel(reel)?.pane;
    const buttons = new Set(scope.querySelectorAll('button, [role="button"]'));
    // Instagram can mount the dedicated navigation toolbar beside the feed.
    for (const toolbar of document.querySelectorAll('[role="toolbar"][aria-label="Reels navigation controls" i]')) {
      for (const el of toolbar.querySelectorAll('button, [role="button"]')) buttons.add(el);
    }
    for (const el of buttons) {
      if (adPane?.contains(el) || el.disabled || el.closest('[aria-disabled="true"], [aria-hidden="true"], [inert], [role="menu"], nav') ||
          !elementIsVisible(el) || (el.closest('[role="dialog"]') && !el.closest('[role="dialog"]').contains(anchor))) continue;
      const card = el.closest('article, [role="article"]');
      if (card && !card.contains(anchor)) continue;
      const icon = el.querySelector('svg[aria-label], svg title, img[alt]');
      const labels = [el.getAttribute("aria-label"), el.title, icon?.getAttribute("aria-label"),
        icon?.getAttribute("alt"), icon?.textContent, el.textContent];
      const names = labels.filter(Boolean).map(name => name.trim());
      const region = el.closest('aside, [role="complementary"], [aria-roledescription="carousel"], [role="listbox"]');
      if (region && !region.contains(anchor)) continue;
      if (names.some(name => explicit.test(name))) { el.click(); return true; }
      // A still creative can contain its own image-carousel "Next" button.
      if (reel.kind === "static-ad" || !names.some(name => generic.test(name)) || localButton) continue;
      // "Next" is also used by unrelated carousels. Only consider an unqualified
      // arrow in the Reel's own card or immediately beside the active video.
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      if ((card && card.contains(anchor)) ||
          (cx >= area.left - 80 && cx <= area.right + 80 && cy >= area.top && cy <= area.bottom &&
           (el.parentElement?.contains(anchor) || el.parentElement?.parentElement?.contains(anchor)))) localButton = el;
    }
    if (!localButton) return false;
    localButton.click();
    return true;
  }

  function scrollContainers(video) {
    // Look outward for the active Reel's actual feed. An inner overflowing
    // wrapper need not be the scroll-snap container.
    const containers = [];
    for (let el = video.parentElement; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
      if (el.clientHeight > 0 && el.scrollHeight > el.clientHeight + 2 &&
          /^(auto|scroll|overlay)$/.test(getComputedStyle(el).overflowY)) containers.push(el);
    }
    const root = document.scrollingElement;
    if (root && ![document.documentElement, document.body].some(el => el &&
        /^(hidden|clip)$/.test(getComputedStyle(el).overflowY))) containers.push(root);
    return containers;
  }

  function nextScroll(reel) {
    const video = reelAnchor(reel);
    if (!video) return false;
    const containers = scrollContainers(video);
    const v = video.getBoundingClientRect();
    const cx = v.left + v.width / 2, cy = v.top + v.height / 2;
    let knownFeed = false;
    let best = null, fallback = null;
    for (const container of containers) {
      const extent = container.scrollHeight - container.clientHeight;
      const remaining = extent - container.scrollTop;
      const page = container.clientHeight;
      const stepFloor = Math.max(12, Math.min(v.height, page) * 0.20);
      const isWindow = container === document.scrollingElement;
      const avoidWindowFallback = isWindow && knownFeed;
      if (!isWindow && extent >= stepFloor) knownFeed = true;
      if (remaining <= 2 || page <= 0) continue;
      let distance = Infinity;
      for (const other of container.querySelectorAll("video, img, canvas")) {
        if (other === video || !other.isConnected) continue;
        const style = getComputedStyle(other);
        if (style.display === "none" || style.visibility === "hidden") continue;
        const r = other.getBoundingClientRect();
        if (!r.width || !r.height || r.right <= cx || r.left >= cx) continue;
        // A portrait image can occupy the intervening feed card. Aim at it
        // before any further video, without deciding that an image is an ad.
        if (other.tagName !== "VIDEO" && (r.height < 270 || r.width < 145 || r.width > r.height * 1.26 ||
            other.closest(AD_EXCLUDED_REGION))) continue;
        const dy = r.top + r.height / 2 - cy;
        if (dy > Math.max(12, Math.min(v.height, r.height) * 0.4) &&
            dy <= page * 1.5 && remaining >= dy * 0.8) distance = Math.min(distance, dy);
      }
      if (distance < Infinity) {
        best = { container, amount: Math.min(remaining, distance) };
        break;
      }
      if (!fallback && remaining >= stepFloor && !avoidWindowFallback) {
        fallback = { container, amount: Math.min(remaining, page) };
      }
    }
    const target = best || fallback;
    if (!target) return false;
    target.container.scrollBy({
      top: target.amount,
      behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
    return true;
  }

  function navigateTo(url) {
    navigation.state = "loading";
    navigation.deadline = Date.now() + URL_LOAD_WAIT_MS;
    navigation.targetCode = reelCodeFromPath(url);
    persistPendingNavigation();
    persistQueueSession();
    if (cfg.urlReplaceHistory) location.replace(url);
    else location.href = url;
  }

  function nextByPreloadedUrl(reel) {
    refreshRenderedQueue();
    const current = reel?.code || currentReelCode() || lastActiveCode;
    if (current) markVisitedCode(current);
    const nextCode = pickNextQueuedCode(current);
    if (!nextCode) {
      statusText = queueCodes.length ? "No unvisited Reels in queue" : "Queue empty";
      return false;
    }
    navigateTo(queuePaths.get(nextCode));
    return true;
  }

  function nextFeedFallback() {
    if (!isDirectReelPage()) return false;
    navigateTo("/reels/");
    return true;
  }

  function navigationMethodsForMode(mode) {
    if (mode === "scroll") return ["scroll"];
    if (mode === "in-page") return ["scroll", "button"];
    return ["scroll", "button", "url", ...(cfg.feedFallback ? ["feed"] : [])];
  }

  function executeNavigationMethod(method, reel) {
    if (method === "scroll") return nextScroll(reel);
    if (method === "button") return clickExactNextButton(reel);
    if (method === "url") return nextByPreloadedUrl(reel);
    if (method === "feed") return nextFeedFallback();
    return false;
  }

  function clearNavigationState(message) {
    navigation.state = "watching";
    navigation.methods = [];
    navigation.index = 0;
    navigation.method = null;
    navigation.deadline = 0;
    navigation.candidateId = null;
    navigation.candidateSince = 0;
    navigation.targetCode = null;
    navigation.restored = false;
    navigation.replayChain = null;
    try { sessionStorage.removeItem(PENDING_NAV_KEY); } catch {}
    if (message) statusText = message;
    updateUI();
  }

  function persistPendingNavigation() {
    writeJson("sessionStorage", PENDING_NAV_KEY, {
      createdAt: navigation.createdAt, type: navigation.type, reason: navigation.reason,
      method: navigation.method, startId: navigation.startId, startCode: navigation.startCode,
      startSrc: navigation.startSrc, targetCode: navigation.targetCode,
    });
  }

  function restorePendingNavigation() {
    const pending = readJson("sessionStorage", PENDING_NAV_KEY, {});
    if (!pending.createdAt || Date.now() - pending.createdAt > 60000 ||
        !["url", "feed"].includes(pending.method) || !["end", "long", "ad", "manual"].includes(pending.type)) {
      try { sessionStorage.removeItem(PENDING_NAV_KEY); } catch {}
      return;
    }
    Object.assign(navigation, pending, {
      state: "loading", methods: [], index: 0, restored: true,
      deadline: Date.now() + URL_LOAD_WAIT_MS, candidateId: null, candidateSince: 0,
    });
  }

  function cancelNavigation(message) {
    if (navigation.state === "watching") return;
    recordAction(message, "cancelled", navigation.method);
    clearNavigationState(message);
  }

  function failNavigation(message) {
    navigation.failure = message;
    if (navigation.replayChain && currentReel?.video && differentCard(currentReel)) {
      freshArrival = newVisitSample(currentReel, nearTail(currentReel));
      clearCompletionFlags(currentReel);
    }
    if (navigation.method === "url" && queuePaths.has(navigation.targetCode)) {
      failedQueueUntil.set(navigation.targetCode, Date.now() + 90000);
      persistQueueSession();
    }
    retryAfterAt = Date.now() + Math.max(10000, cfg.cooldownMs);
    recordAction(message, "failed", navigation.method);
    clearNavigationState(message);
  }

  function confirmNavigation(reel) {
    const chain = navigation.replayChain;
    if (chain && !chain.moved) {
      incrementStat("autoNextEnd");
      activeTracker.lastEndCountedId = chain.origin;
      chain.moved = true;
    }
    if (chain && chain.remaining > 0 && ["scroll", "button"].includes(navigation.method) &&
        hasCompletedIdentity(reel) && !chain.seen.has(reel.id) &&
        !automationBlockReason(reel, "end") && cfg.enabled && cfg.nextOnEnd) {
      // Only chain across proven, adjacent completed cards. Never guess a distant URL
      // or issue a second input until this one settled on a ready Reel.
      chain.seen.add(reel.id);
      chain.remaining--;
      navigation.startId = reel.id;
      navigation.startCode = reel.code;
      navigation.startVideo = reel.video;
      navigation.startAnchor = reelAnchor(reel);
      navigation.startSrc = reel.src;
      navigation.methods = navigationMethodsForMode(cfg.nextMode).filter(method => method === "scroll" || method === "button");
      navigation.index = 0;
      navigation.state = "advancing";
      navigation.candidateId = null;
      navigation.settleUntil = 0;
      navigation.reason = "past a finished Reel";
      runNextNavigationAttempt();
      return;
    }
    const fromStatic = navigation.startAnchor && !navigation.startVideo;
    if ((chain || fromStatic) && reel.video) {
      freshArrival = newVisitSample(reel, nearTail(reel));
      clearCompletionFlags(reel);
    }
    if (navigation.type === "manual") incrementStat("manualNext");
    else if (navigation.type === "ad") incrementStat("skippedAds");
    else if (navigation.type === "long" && activeTracker.lastLongCountedId !== navigation.startId) {
      incrementStat("skippedLong");
      activeTracker.lastLongCountedId = navigation.startId;
    } else if (navigation.type === "end" && !chain && activeTracker.lastEndCountedId !== navigation.startId) {
      incrementStat("autoNextEnd");
      activeTracker.lastEndCountedId = navigation.startId;
    }
    if (navigation.method === "url") incrementStat("urlNext");
    if (reel?.code) markVisitedCode(reel.code);
    lastActionAt = Date.now();
    navigation.failure = null;
    recordAction(`Next Reel confirmed (${navigation.type})`, "confirmed", navigation.method);
    saveStats(true);
    clearNavigationState("Next Reel loaded");
    resetEndProbe();
  }

  function runNextNavigationAttempt() {
    const reel = getActiveItem();
    if (!reel) { failNavigation("No active Reel"); return; }
    while (navigation.index < navigation.methods.length) {
      const method = navigation.methods[navigation.index++];
      navigation.method = method;
      statusText = `next: ${navigation.reason} via ${method}`;
      recordAction(`Trying next via ${method}`, "attempt", method);
      updateUI();
      let started = false;
      try { started = executeNavigationMethod(method, reel); }
      catch (err) {
        log("Next method unavailable", method, err);
        if (navigation.state === "loading") { failNavigation("Could not open next Reel"); return; }
      }
      if (started) {
        if (navigation.state !== "loading") {
          navigation.state = "waiting";
          navigation.deadline = Date.now() + NAVIGATION_WAIT_MS;
        }
        return;
      }
    }
    failNavigation("Next Reel unavailable");
  }

  function differentCard(reel) {
    if (!reel) return false;
    if (navigation.startAnchor && reelAnchor(reel) !== navigation.startAnchor) return true;
    if (reel.kind === "static-ad" && reel.id !== navigation.startId) return true;
    // A changed visible media node/URI can precede playback readiness or the route update.
    return Boolean((navigation.startVideo && navigation.startVideo !== reel.video) ||
      // A recycled video can have acquired its first source mid-transition.
      // Delay any additional input unless a new card is actually proved.
      (navigation.type === "ad" && navigation.startVideo === reel.video && !navigation.startSrc && reel.src) ||
      (navigation.startSrc && reel.src && reel.src !== navigation.startSrc) ||
      (navigation.startCode && reel.code && reel.code !== navigation.startCode && reel.codeSource === "link"));
  }

  function navigationChanged(reel) {
    if (!reel) return false;
    if (navigation.targetCode && reel.code !== navigation.targetCode) return false;
    if (reel.kind === "static-ad") return Boolean(!navigation.targetCode &&
      (reel.anchor !== navigation.startAnchor || reel.id !== navigation.startId) && sponsoredLabel(reel));
    // A labeled adjacent placement can be accepted before its media buffers.
    // Badge text alone is never a new identity, and a still-arriving organic
    // post keeps the ordinary ready-state guard.
    const distinctVideo = navigation.startAnchor && navigation.startAnchor !== reelAnchor(reel);
    const distinctSource = navigation.startSrc && reel.src && navigation.startSrc !== reel.src;
    const distinctLink = navigation.startCode && reel.code && reel.codeSource === "link" && navigation.startCode !== reel.code;
    if (!navigation.targetCode && cfg.skipAds && (distinctVideo || distinctSource || distinctLink) && sponsoredLabel(reel)) return true;
    if (reel.video.readyState < 2) return false;
    if (navigation.startAnchor && !navigation.startVideo && distinctVideo) return true;
    if (navigation.type === "ad" && !navigation.startSrc && !navigation.startCode &&
        navigation.startVideo === reel.video && reel.src && reel.codeSource === "link" && !sponsoredLabel(reel)) return true;
    if (navigation.startCode && reel.code && navigation.startCode !== reel.code && reel.codeSource === "link") return true;
    if (navigation.startSrc && reel.src === navigation.startSrc) return false;
    if (navigation.startCode && reel.code && navigation.startCode !== reel.code) return true;
    if (navigation.startCode && reel.code === navigation.startCode) return false;
    if (navigation.startSrc && reel.src && navigation.startSrc !== reel.src) return true;
    return Boolean(navigation.startVideo && navigation.startVideo !== reel.video && (!navigation.startSrc || !reel.src));
  }

  function updateNavigation(reel) {
    if (navigation.state === "watching") return false;
    const now = Date.now();
    // Bound the entire transition even if a virtualized feed keeps changing candidates.
    if (now - navigation.createdAt > 45000) {
      failNavigation("Next Reel could not be confirmed");
      return true;
    }
    if (navigationChanged(reel)) {
      const identity = `${videoIdForElement(reelAnchor(reel))}|${reel.code || reel.id}|${reel.src}`;
      if (navigation.candidateId !== identity) {
        navigation.candidateId = identity;
        navigation.candidateSince = Date.now();
      } else if (now - navigation.candidateSince >= NAVIGATION_STABLE_MS) {
        confirmNavigation(reel);
      }
      return true;
    }
    navigation.candidateId = null;
    navigation.candidateSince = 0;
    if (navigation.state === "loading" && Date.now() >= navigation.deadline) {
      failNavigation("Reel did not finish loading");
      return true;
    }
    if (navigation.state === "waiting" && Date.now() >= navigation.deadline) {
      // Once a different card appears do not send another advance, even if its media is slow.
      if (!reel || differentCard(reel)) {
        if (!navigation.settleUntil) navigation.settleUntil = now + 6500;
        if (now < navigation.settleUntil) return true;
        failNavigation("Next Reel did not become ready");
        return true;
      }
      if (!isReelsPage() || document.hidden && (navigation.type === "manual" || cfg.foregroundOnly)) {
        cancelNavigation("Left active Reels");
        return true;
      }
      if (navigation.type !== "manual") {
        const disabled = !cfg.enabled || (navigation.type === "ad" ? !cfg.skipAds || !sponsoredLabel(reel) :
          navigation.type === "end" ? !cfg.nextOnEnd : !cfg.skipLong || isLongSkipExempt(reel));
        const blocked = disabled ? "Automation changed" : automationBlockReason(reel, navigation.type);
        if (blocked) {
          cancelNavigation(blocked);
          return true;
        }
      }
      navigation.state = "advancing";
      runNextNavigationAttempt();
    }
    return true;
  }

  function requestAdvance(reason, type, manual = false, expectedReel = null) {
    if ((!manual && !cfg.enabled) || !isReelsPage() || (document.hidden && (manual || cfg.foregroundOnly))) return false;
    if (navigation.state !== "watching") {
      if (manual) {
        statusText = `already advancing via ${navigation.method || "next"}`;
        updateUI();
      }
      return false;
    }

    const now = Date.now();
    if (!manual && (now < retryAfterAt || manualGesture?.until > now || touchStart?.until > now)) return false;
    const reel = getActiveItem();
    if (!reel || (expectedReel && (reelAnchor(reel) !== reelAnchor(expectedReel) ||
        reel.id !== expectedReel.id || reel.src !== expectedReel.src))) return false;
    if (!manual) {
      // If an end event wins the race against polling, still treat known paid
      // placements as ads, not length skips or playback completions.
      const badged = cfg.skipAds && sponsoredLabel(reel);
      if (badged) {
        type = "ad";
        reason = "sponsored Reel";
      } else if (type === "ad") return false;
      const cooldown = type === "ad" ? Math.min(650, cfg.cooldownMs) : cfg.cooldownMs;
      if (now - lastActionAt < cooldown) return false;
      if ((type === "end" && !cfg.nextOnEnd) || (type === "long" && (!cfg.skipLong || isLongSkipExempt(reel)))) return false;
      const blocked = automationBlockReason(reel, type);
      if (blocked) {
        statusText = `paused: ${blocked}`;
        updateUI();
        return false;
      }
    }

    const continuingReplay = !manual && type === "end" && sameVisit(replayVisit, reel) && replayVisit.finished;
    navigation.replayChain = continuingReplay ? {
      origin: reel.id, remaining: REPLAY_CHAIN_LIMIT, moved: false,
      seen: new Set([reel.id]),
    } : null;
    if (manual || continuingReplay || type === "ad") {
      replayVisit = null;
      freshArrival = null;
      manualGesture = null;
      clearCompletionFlags(reel);
    }

    lastActionAt = now;
    persistControls();
    navigation.state = "advancing";
    // Ads can be injected without a permalink; even when there is one, the
    // rendered URL queue does not prove which Reel immediately follows the ad.
    const inPageOnly = continuingReplay || type === "ad" || reel.kind === "static-ad";
    navigation.methods = navigationMethodsForMode(cfg.nextMode)
      .filter(method => !inPageOnly || method === "scroll" || method === "button");
    navigation.index = 0;
    navigation.settleUntil = 0;
    navigation.reason = reason;
    navigation.type = type;
    navigation.startId = reel?.id || null;
    navigation.startCode = type === "ad" && reel.codeSource !== "link" ? null : reel?.code || currentReelCode();
    navigation.startHref = location.href;
    navigation.startVideo = reel?.video || null;
    navigation.startAnchor = reelAnchor(reel);
    navigation.startSrc = reel?.src || null;
    navigation.targetCode = null;
    navigation.candidateId = null;
    navigation.createdAt = now;
    navigation.failure = null;
    navigation.restored = false;
    saveStats(true);
    runNextNavigationAttempt();
    return true;
  }

  function isEditableTarget(target) {
    return Boolean(target && (
      target.matches?.("input, textarea, select") ||
      target.isContentEditable ||
      target.closest?.('[contenteditable="true"]')
    ));
  }

  function automationBlockReason(reel, type = "long") {
    if (cfg.foregroundOnly && document.hidden) return "Background tab";
    if (sessionControl.pausedUntil > Date.now()) return "Automation paused";
    if (touchStart?.until > Date.now() || manualGesture?.until > Date.now()) return "Manual scrolling";
    if (!reel) return "Waiting for video";
    const anchor = reelAnchor(reel);
    const playback = reel.video && videoPlayback.get(reel.video);
    if (type === "ad" || reel.kind === "static-ad") {
      if (playback?.interactionUntil > Date.now() || playback?.userSeekUntil > Date.now()) return "Interacting with Reel";
    } else {
      if (reel.video.seeking || playback?.userSeekUntil > Date.now()) return "Seeking";
      if (cfg.respectPaused && reel.video.paused && !reel.video.ended) return "Video paused";
    }
    if (type === "long" && sameVisit(replayVisit, reel)) return "Replaying this Reel";
    if (type === "long" && sessionControl.protectedId === reel.id) return "Watching in full";
    if (!cfg.pauseOnDialogs) return null;
    const active = deepActiveElement();
    if (active && isEditableTarget(active)) return ui.shadow?.contains(active) ? "Editing settings" : "Typing";

    const blockingDialog = [...document.querySelectorAll('[role="dialog"]')]
      .find(dialog => !ui.root?.contains(dialog) && !dialog.contains(anchor) && elementIsVisible(dialog));
    return blockingDialog ? "Dialog open" : null;
  }

  function exemptAccounts() {
    return new Set(cfg.longSkipExemptAccounts
      .split(/[\s,]+/)
      .map(value => value.trim().replace(/^@/, "").toLowerCase())
      .filter(Boolean));
  }

  function isLongSkipExempt(reel) {
    return Boolean(reel?.owner && exemptAccounts().has(reel.owner));
  }

  function sameVisit(visit, reel) {
    return Boolean(visit && reel && visit.video === reel.video && visit.src === reel.src && visit.id === reel.id);
  }

  function newVisitSample(reel, requireRestart = false) {
    return { video: reel.video, src: reel.src, id: reel.id, code: reel.code, time: reel.currentTime,
      sampledAt: Date.now(), advanced: 0, requireRestart, finished: false };
  }

  function clearCompletionFlags(reel) {
    const playback = reel && videoPlayback.get(reel.video);
    if (playback) Object.assign(playback, { pendingEnd: false, pendingLoop: false });
    if (endProbe.video === reel?.video) resetEndProbe();
  }

  function nearTail(reel) {
    return reel.video.ended || (reel.duration > 0 &&
      reel.currentTime >= reel.duration - Math.min(1, reel.duration * 0.20));
  }

  function sampleVisit(visit, reel) {
    if (!sameVisit(visit, reel)) return;
    const now = Date.now();
    const previous = visit.time;
    const elapsed = Math.max(0, (now - visit.sampledAt) / 1000);
    visit.time = reel.currentTime;
    visit.sampledAt = now;
    if (reel.video.seeking || videoPlayback.get(reel.video)?.userSeekUntil > now) return;
    if (visit.requireRestart) {
      // A retained near-end frame must not count as a new playthrough. Arm
      // again only after the player returns to the start of this Reel.
      if (!reel.video.paused && !reel.video.ended && reel.duration > 0 &&
          reel.currentTime <= Math.min(0.75, reel.duration * 0.2)) visit.requireRestart = false;
      return;
    }
    const gain = reel.currentTime - previous;
    const rate = Math.max(0.1, reel.video.playbackRate || 1);
    if (!reel.video.paused && !reel.video.ended && elapsed > 0 && elapsed <= 3 &&
        gain > 0 && gain <= elapsed * rate + 0.2) visit.advanced += gain;
  }

  function rememberEncounter(reel) {
    encounteredIds.add(reel.id);
    if (encounteredIds.size > VISITED_MAX_CODES) encounteredIds.delete(encounteredIds.values().next().value);
  }

  function observeManualReturn(reel) {
    if (replayVisit && !sameVisit(replayVisit, reel)) {
      if (reel && (reel.video === replayVisit.video && reel.id === replayVisit.id ||
          reel.code && replayVisit.code === reel.code)) {
        replayVisit = newVisitSample(reel, nearTail(reel));
        clearCompletionFlags(reel);
      } else if (reel && reel.video.readyState >= 2 && reel.visibility.ratio >= 0.5) replayVisit = null;
    }
    if (freshArrival && !sameVisit(freshArrival, reel) && reel?.visibility.ratio >= 0.5) {
      freshArrival = reel.video === freshArrival.video || (reel.code && reel.code === freshArrival.code)
        ? newVisitSample(reel, nearTail(reel)) : null;
    }
    if (!manualGesture) return;
    if (manualGesture.until <= Date.now()) {
      manualGesture = null;
      return;
    }
    if (!reel || (!reel.code && !reel.src) || reel.id === manualGesture.from || reel.visibility.ratio < 0.5) return;
    const earlier = encounteredIds.has(reel.id) || Boolean(reel.code && visitedCodes.has(reel.code));
    if (manualGesture.up && earlier) {
      replayVisit = newVisitSample(reel, nearTail(reel));
      freshArrival = null;
      clearCompletionFlags(reel);
      recordAction("Manually returned to an earlier Reel; waiting for fresh playback");
    }
    manualGesture = null;
  }

  function isFeedInput(event) {
    if (!event.isTrusted || !isReelsPage() || !cfg.enabled || document.hidden || !currentReel) return false;
    const path = event.composedPath();
    const dialog = path[0]?.closest?.('[role="dialog"]');
    return !path.includes(ui.root) && !isEditableTarget(path[0]) && (!dialog || dialog.contains(reelAnchor(currentReel)));
  }

  function recordManualNavigation(event, up, from = currentReel?.id) {
    if (!from || !isFeedInput(event)) return;
    const now = Date.now();
    const original = manualGesture?.until > now && manualGesture.up === up ? manualGesture.from : from;
    manualGesture = { up, from: original, until: now + REPLAY_GESTURE_MS };
    if (navigation.state !== "loading") cancelNavigation("Manual scrolling");
    clearCompletionFlags(currentReel);
  }

  function noteManualNavigation(event) {
    if (event.type === "touchcancel") { touchStart = null; return; }
    if (!isFeedInput(event)) {
      if (event.type === "touchend") touchStart = null;
      return;
    }
    if (event.type === "wheel") {
      if (!event.ctrlKey && Math.abs(event.deltaY) > Math.max(2, Math.abs(event.deltaX))) recordManualNavigation(event, event.deltaY < 0);
    } else if (event.type === "keydown") {
      if (!event.altKey && !event.ctrlKey && !event.metaKey && ["ArrowUp", "PageUp", "ArrowDown", "PageDown"].includes(event.key)) {
        recordManualNavigation(event, event.key === "ArrowUp" || event.key === "PageUp");
      }
    } else if (event.type === "touchstart") {
      const touch = event.touches.length === 1 ? event.touches[0] : null;
      touchStart = touch ? { x: touch.clientX, y: touch.clientY, identifier: touch.identifier, from: currentReel.id,
        until: Date.now() + 15000 } : null;
    } else if (event.type === "touchmove" || event.type === "touchend") {
      const start = touchStart;
      if (event.type === "touchend") touchStart = null;
      const touch = start && [...event.changedTouches].find(item => item.identifier === start.identifier);
      if (touch) {
        const dy = touch.clientY - start.y;
        if (Math.abs(dy) >= 24 && Math.abs(dy) > Math.abs(touch.clientX - start.x)) recordManualNavigation(event, dy > 0, start.from);
      }
    } else if (event.type === "click") {
      const button = event.composedPath()[0].closest?.('button, [role="button"]');
      const icon = button?.querySelector("svg[aria-label], svg title");
      if (!button || sponsoredLabel(currentReel)?.pane.contains(button)) return;
      const originatedInReels = button.closest('[role="toolbar"][aria-label="Reels navigation controls" i]') ||
        button.closest('main, [role="main"], [role="dialog"]')?.contains(reelAnchor(currentReel));
      if (!originatedInReels) return;
      const labels = [button.getAttribute("aria-label"), button.title, icon?.getAttribute("aria-label"), icon?.textContent];
      if (labels.some(label => /^(?:(?:navigate\s+to\s+)?previous\s+(?:reel|video)|előző\s+(?:reel|videó))$/i.test(label?.trim() || ""))) {
        recordManualNavigation(event, true);
      }
    }
  }

  function hasCompletedIdentity(reel) {
    const observed = completedMedia.get(reel.video);
    return Boolean(reel.code && reel.codeSource === "link" && completedCodes.has(reel.code)) ||
      Boolean(reel.src && observed?.src === reel.src && observed.id === reel.id);
  }

  function rememberNaturalCompletion(reel, reason) {
    if (hasCompletedIdentity(reel) || reason === "ended flag" || document.hidden) return;
    const duration = reel.duration;
    const played = reel.video.played;
    if (!(duration > 0) || !played?.length) return;
    const epsilon = Math.min(0.55, duration * 0.04);
    let tail = 0, coverage = 0;
    for (let i = 0; i < played.length; i++) {
      const start = played.start(i), end = played.end(i);
      if (start - tail > epsilon) return;
      coverage += Math.max(0, end - Math.max(start, tail));
      tail = Math.max(tail, end);
    }
    if (tail < duration - epsilon || coverage < duration - epsilon * 2) return;
    // Keep an identical loaded media object usable in the current page; only
    // unambiguous Reel permalinks enter session storage.
    if (reel.src) completedMedia.set(reel.video, { src: reel.src, id: reel.id });
    if (reel.code && reel.codeSource === "link") {
      completedCodes.add(reel.code);
      completedOrder.push(reel.code);
      while (completedOrder.length > VISITED_MAX_CODES) completedCodes.delete(completedOrder.shift());
      persistQueueSession();
    }
  }

  function processCompletion(reel, reason) {
    if (!reason || manualGesture?.until > Date.now() || touchStart?.until > Date.now()) return false;
    if (cfg.skipAds && sponsoredLabel(reel)) {
      requestAdvance("sponsored Reel", "ad", false, reel);
      return false;
    }
    const playback = videoPlayback.get(reel.video);
    if (reel.video.seeking || playback?.userSeekUntil > Date.now()) return false;
    const visit = sameVisit(replayVisit, reel) ? replayVisit : sameVisit(freshArrival, reel) ? freshArrival : null;
    if (visit) {
      const minimum = Math.min(0.65, reel.duration * 0.23);
      if (!visit.finished && (reason === "ended flag" || visit.requireRestart ||
          !(minimum > 0) || visit.advanced < minimum)) return false;
      // Remember the fresh finish even when timed pause or a dialog blocks
      // advancing now. Stale pre-visit ended flags still cannot set this flag.
      visit.finished = true;
    }
    rememberNaturalCompletion(reel, reason);
    if (!cfg.nextOnEnd || automationBlockReason(reel, "end")) return false;
    if (reason === "ended event") playback.pendingEnd = true;
    else playback.pendingLoop = true;
    return true;
  }

  function resetEndProbe() {
    endProbe.video = null;
    endProbe.id = null;
    endProbe.lastTime = 0;
    endProbe.maxTime = 0;
    endProbe.sampledAt = 0;
  }

  function ensureEndListener(reel) {
    const video = reel?.video;
    if (!video) return;
    const mediaKey = `${reel.id}|${reel.src}`;
    const previousPlayback = videoPlayback.get(video);
    if (previousPlayback && previousPlayback.mediaKey !== mediaKey) {
      Object.assign(previousPlayback, { mediaKey, pendingEnd: false, pendingLoop: false, userSeekUntil: 0, interactionUntil: 0 });
      if (endProbe.video === video) resetEndProbe();
    }
    if (videosWithEndListener.has(video)) return;
    videosWithEndListener.add(video);
    videoPlayback.set(video, { mediaKey, interactionUntil: 0, userSeekUntil: 0, pendingEnd: false, pendingLoop: false });
    video.addEventListener("ended", () => {
      const active = getActiveReel();
      const playback = videoPlayback.get(video);
      if (!cfg.enabled || active?.video !== video || navigation.state !== "watching" ||
          playback.mediaKey !== `${active.id}|${active.src}`) return;
      if (processCompletion(active, "ended event")) requestAdvance("ended event", "end", false, active);
    });
    video.addEventListener("seeking", () => {
      const playback = videoPlayback.get(video);
      if (playback.interactionUntil > Date.now() || video.paused) {
        playback.userSeekUntil = Date.now() + 1800;
        playback.pendingEnd = false;
        playback.pendingLoop = false;
        for (const visit of [replayVisit, freshArrival]) {
          if (visit?.video !== video) continue;
          visit.advanced = 0;
          visit.finished = false;
          visit.requireRestart = video.duration > 0 && video.currentTime >= video.duration - Math.min(1, video.duration * 0.20);
        }
        if (endProbe.video === video) resetEndProbe();
        if (navigation.type !== "manual" && navigation.state !== "loading" && navigation.startVideo === video) cancelNavigation("Playback seek cancelled auto-next");
      }
    });
    video.addEventListener("pause", () => {
      if (!video.ended && cfg.respectPaused && videoPlayback.get(video).interactionUntil > Date.now()) {
        Object.assign(videoPlayback.get(video), {pendingEnd: false, pendingLoop: false});
      }
      if (!video.ended && cfg.respectPaused && videoPlayback.get(video).interactionUntil > Date.now() && navigation.startVideo === video &&
          navigation.type !== "manual" && navigation.state !== "loading") cancelNavigation("Video paused");
    });
    video.addEventListener("emptied", () => {
      if (endProbe.video === video) resetEndProbe();
      Object.assign(videoPlayback.get(video), { pendingEnd: false, pendingLoop: false });
    });
    video.addEventListener("timeupdate", () => {
      if (!cfg.enabled || currentReel?.video !== video || navigation.state !== "watching" ||
          (cfg.foregroundOnly && document.hidden) || (video.currentSrc || video.src || "") !== currentReel.src) return;
      const reelNow = { ...currentReel, currentTime: video.currentTime, duration: Number.isFinite(video.duration) ? video.duration : null };
      const reason = detectVideoEnd(reelNow);
      if (!reason) {
        sampleVisit(replayVisit, reelNow);
        sampleVisit(freshArrival, reelNow);
        return;
      }
      const active = getActiveReel();
      if (active?.video !== video || active.id !== reelNow.id || active.src !== reelNow.src) return;
      if (processCompletion(active, reason)) requestAdvance(reason, "end", false, active);
      else {
        sampleVisit(replayVisit, active);
        sampleVisit(freshArrival, active);
      }
    });
  }

  function notePlaybackInteraction(event) {
    if (!event.isTrusted || !isReelsPage()) return;
    const path = event.composedPath();
    if (path.includes(ui.root) || (isEditableTarget(path[0]) && !path[0].matches?.('input[type="range"]'))) return;
    if (event.type === "keydown" && !["ArrowLeft", "ArrowRight", "Home", "End", " "].includes(event.key)) return;
    const reel = getActiveReel();
    const playback = reel && videoPlayback.get(reel.video);
    if (playback) playback.interactionUntil = Date.now() + 2000;
  }

  function detectVideoEnd(reel) {
    if (!reel || reel.duration === null || reel.duration <= 0) return null;
    const { video, id, currentTime, duration } = reel;
    const now = Date.now();
    const playback = videoPlayback.get(video);
    if (video.seeking || playback?.userSeekUntil > now) {
      resetEndProbe();
      return null;
    }
    if (video !== endProbe.video || id !== endProbe.id) {
      endProbe.video = video;
      endProbe.id = id;
      endProbe.lastTime = currentTime;
      endProbe.maxTime = currentTime;
      endProbe.sampledAt = now;
      return video.ended ? "ended flag" : null;
    }

    const previousTime = endProbe.lastTime;
    const elapsed = Math.max(0, (now - endProbe.sampledAt) / 1000);
    const playbackRate = Math.max(0.1, video.playbackRate || 1);
    const loopWindow = Math.min(duration * 0.35, Math.max(0.3, elapsed * playbackRate + 0.15));
    endProbe.lastTime = currentTime;
    endProbe.maxTime = Math.max(endProbe.maxTime, currentTime);
    endProbe.sampledAt = now;
    if (video.ended) return "ended flag";

    const loopedAfterEnd =
      !video.paused && (playback?.interactionUntil || 0) <= now && elapsed > 0 && elapsed <= 3 &&
      previousTime >= duration - loopWindow && previousTime > currentTime + Math.min(0.5, duration * 0.25) &&
      currentTime <= loopWindow && duration - previousTime + currentTime <= elapsed * playbackRate + 0.3;
    if (previousTime > currentTime && !loopedAfterEnd) endProbe.maxTime = currentTime;
    return loopedAfterEnd ? "loop reset" : null;
  }

  function updateViewingStats(reel, delta) {
    if (!reel?.video || document.hidden || reel.video.readyState < 2) {
      activeTracker.wasCounting = false;
      return;
    }
    if (reel.code) {
      lastActiveCode = reel.code;
      markVisitedCode(reel.code);
    }

    if (activeTracker.id !== reel.id) {
      activeTracker.id = reel.id;
      activeTracker.watchedMs = 0;
      activeTracker.countedWatched = false;
      activeTracker.wasCounting = false;
      if (sessionControl.protectedId && sessionControl.protectedId !== reel.id) {
        sessionControl.protectedId = null;
        persistControls();
      }
      incrementStat("videosSeen");
    }
    activeTracker.video = reel.video;

    const playing = !reel.video.paused && !reel.video.ended && !reel.video.seeking && reel.video.readyState >= 3;
    const shouldCount = !document.hidden && cfg.enabled && isReelsPage() && (!cfg.countOnlyPlaying || playing);
    const wasCounting = activeTracker.wasCounting;
    activeTracker.wasCounting = shouldCount;
    if (!shouldCount || !wasCounting) return;

    const safeDelta = Math.min(2000, Math.max(0, delta));
    stats.totalWatchMs += safeDelta;
    sessionStats.totalWatchMs += safeDelta;
    activeTracker.watchedMs += safeDelta;

    if (!activeTracker.countedWatched && activeTracker.watchedMs >= cfg.watchedAfterSeconds * 1000) {
      activeTracker.countedWatched = true;
      incrementStat("videosWatched");
    }
    saveStats(false);
  }

  function tick() {
    runtimeError = null;
    const now = Date.now();
    const delta = now - lastTickAt;
    lastTickAt = now;
    if (sessionControl.pausedUntil && sessionControl.pausedUntil <= now) {
      sessionControl.pausedUntil = 0;
      recordAction("Timed pause ended; automation resumed");
    }

    if (!isReelsPage()) {
      currentReel = null;
      replayVisit = null;
      freshArrival = null;
      manualGesture = null;
      cancelNavigation("Left Reels");
      resetEndProbe();
      activeTracker.wasCounting = false;
      pillMiddleText = "not reels";
      statusText = "not reels";
      updateUI();
      return;
    }
    if (!cfg.enabled) {
      replayVisit = null;
      freshArrival = null;
      manualGesture = null;
      activeTracker.wasCounting = false;
      currentReel = cfg.panelOpen || navigation.state !== "watching" ? getActiveItem() : null;
      if (navigation.state !== "watching") updateNavigation(currentReel);
      pillMiddleText = `max ${cfg.maxSeconds}s`;
      statusText = "off";
      updateUI();
      return;
    }

    const reel = getActiveItem();
    currentReel = reel;
    if (document.hidden && cfg.foregroundOnly) {
      activeTracker.wasCounting = false;
      resetEndProbe();
      statusText = "Background tab";
      updateUI();
      return;
    }
    if (reel?.kind === "static-ad") {
      // This is a visible card, not a video and not a replay destination.
      activeTracker.wasCounting = false;
      replayVisit = null;
      freshArrival = null;
      resetEndProbe();
      pillMiddleText = "sponsored image";
      if (!updateNavigation(reel)) {
        statusText = automationBlockReason(reel, "ad") || "Sponsored image";
        if (cfg.skipAds) requestAdvance("sponsored image", "ad", false, reel);
      }
      updateUI();
      return;
    }
    observeManualReturn(reel);
    if (reel?.video?.readyState >= 2 && reel.visibility.ratio >= 0.5) rememberEncounter(reel);
    updateViewingStats(reel, delta);
    saveStats(false);
    refreshQueueIfStale();

    if (!reel) {
      resetEndProbe();
      pillMiddleText = `max ${cfg.maxSeconds}s`;
      statusText = navigation.state === "watching" ? "no active video" : statusText;
      updateNavigation(null);
      updateUI();
      return;
    }

    ensureEndListener(reel);
    const durationText = reel.duration === null ? "?" : String(Math.ceil(reel.duration));
    const isLong = reel.duration !== null && reel.duration > cfg.maxSeconds;
    pillMiddleText = `${Math.floor(reel.currentTime)}/${durationText}s${isLong ? " long" : ""}`;

    if (updateNavigation(reel)) {
      updateUI();
      return;
    }

    if (cfg.skipAds && sponsoredLabel(reel)) {
      statusText = automationBlockReason(reel, "ad") || "Sponsored Reel";
      requestAdvance("sponsored Reel", "ad", false, reel);
      updateUI();
      return;
    }

    const endReason = detectVideoEnd(reel);
    if (!processCompletion(reel, endReason)) {
      sampleVisit(replayVisit, reel);
      sampleVisit(freshArrival, reel);
    }
    const playback = videoPlayback.get(reel.video);
    const pendingEnd = cfg.nextOnEnd && (playback.pendingEnd || playback.pendingLoop);
    const blocked = automationBlockReason(reel, pendingEnd ? "end" : "long");
    if (blocked) {
      statusText = blocked;
      updateUI();
      return;
    }

    statusText = `${reel.currentTime.toFixed(1)} / ${reel.duration === null ? "?" : reel.duration.toFixed(1)}s` +
      `${isLong ? " long" : ""} · queue ${queueCodes.length}` +
      `${reel.owner ? ` · @${reel.owner}` : ""}`;
    updateUI();

    if (pendingEnd) {
      requestAdvance(endReason || "completed playback", "end", false, reel);
      return;
    }
    // A resumed timestamp belongs to the old visit. Let an unfinished landing
    // actually play the configured interval before the normal length rule runs.
    const skipPosition = sameVisit(freshArrival, reel) ? freshArrival.advanced : reel.currentTime;
    if (cfg.skipLong && isLong && skipPosition >= cfg.skipAfterSeconds && !isLongSkipExempt(reel)) {
      requestAdvance(`${reel.duration.toFixed(1)}s > ${cfg.maxSeconds}s`, "long", false, reel);
      return;
    }

  }

  function schedulePoll(immediate = false) {
    if (pollTimer) clearTimeout(pollTimer);
    const idle = document.hidden || !cfg.enabled || !isReelsPage();
    pollTimer = setTimeout(pollLoop, immediate ? 0 : idle ? Math.max(2000, cfg.pollMs) : cfg.pollMs);
  }

  function pollLoop() {
    try {
      tick();
    } catch (err) {
      console.error("[InstaDoomScroller] Poll failed", err);
      runtimeError = "Automation error";
      if (sessionControl.actions.at(-1)?.message !== "Automation error; see browser console") {
        recordAction("Automation error; see browser console", "failed");
      }
      statusText = "error; see console";
      updateUI();
    } finally {
      schedulePoll(false);
    }
  }

  function fmtTime(ms) {
    const total = Math.floor(ms / 1000);
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    if (hours) return `${hours}h ${minutes}m ${seconds}s`;
    if (minutes) return `${minutes}m ${seconds}s`;
    return `${seconds}s`;
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /*
   * Inline Lucide icon data. ISC License: Copyright (c) 2026 Lucide Icons and Contributors.
   * Permission to use, copy, modify, and/or distribute this software for any purpose
   * with or without fee is hereby granted, provided that the above copyright notice
   * and this permission notice appear in all copies.
   * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
   * REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
   * AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
   * INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
   * LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
   * OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
   * PERFORMANCE OF THIS SOFTWARE.
   *
   * Feather-derived icons (X, Trash2, Check): MIT License, Copyright (c) 2013-present Cole Bemis.
   * Permission is hereby granted, free of charge, to any person obtaining a copy
   * of this software and associated documentation files (the "Software"), to deal
   * in the Software without restriction, including without limitation the rights
   * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
   * copies of the Software, and to permit persons to whom the Software is
   * furnished to do so, subject to the following conditions:
   * The above copyright notice and this permission notice shall be included in
   * all copies or substantial portions of the Software.
   * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
   * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
   * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
   * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
   * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
   * FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
   * DEALINGS IN THE SOFTWARE.
   */
  const ICONS = {
    close: [["path", { d: "M18 6 6 18" }], ["path", { d: "m6 6 12 12" }]],
    next: [["path", { d: "M21 4v16" }], ["path", { d: "M6.029 4.285A2 2 0 0 0 3 6v12a2 2 0 0 0 3.029 1.715l9.997-5.998a2 2 0 0 0 .003-3.432z" }]],
    shield: [["path", { d: "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" }], ["path", { d: "m9 12 2 2 4-4" }]],
    pause: [["rect", { x: "14", y: "3", width: "5", height: "18", rx: "1" }], ["rect", { x: "5", y: "3", width: "5", height: "18", rx: "1" }]],
    play: [["path", { d: "M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z" }]],
    refresh: [["path", { d: "M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" }], ["path", { d: "M21 3v5h-5" }], ["path", { d: "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" }], ["path", { d: "M8 16H3v5" }]],
    trash: [["path", { d: "M10 11v6" }], ["path", { d: "M14 11v6" }], ["path", { d: "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" }], ["path", { d: "M3 6h18" }], ["path", { d: "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" }]],
    reset: [["path", { d: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74-2.74L3 8" }], ["path", { d: "M3 3v5h5" }]],
    check: [["path", { d: "M20 6 9 17l-5-5" }]],
  };

  function icon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    for (const [key, value] of Object.entries({
      viewBox: "0 0 24 24", width: "17", height: "17", fill: "none",
      stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round",
      "stroke-linejoin": "round", "aria-hidden": "true", focusable: "false",
    })) svg.setAttribute(key, value);
    for (const [tag, attributes] of ICONS[name] || ICONS.play) {
      const child = document.createElementNS(svg.namespaceURI, tag);
      for (const [key, value] of Object.entries(attributes)) child.setAttribute(key, value);
      svg.append(child);
    }
    return svg;
  }

  function setText(node, text) {
    if (node && node.textContent !== String(text)) node.textContent = String(text);
  }

  function makeButton(label, iconName, variant = "") {
    const button = element("button", "button " + variant);
    button.type = "button";
    button.title = label;
    button.append(icon(iconName));
    button.label = element("span", "", label);
    button.append(button.label);
    return button;
  }

  function makeToggle(label, key, compact = false) {
    const row = element("label", "toggle-row" + (compact ? " compact-toggle" : ""));
    const text = element("span", "control-label", label);
    const input = element("input", "toggle-input");
    input.type = "checkbox";
    input.checked = Boolean(cfg[key]);
    if (key === "enabled") {
      input.setAttribute("aria-label", "Automation enabled");
      ui.enabledLabel = text;
    }
    const track = element("span", "toggle-track");
    track.setAttribute("aria-hidden", "true");
    input.addEventListener("change", () => {
      cfg[key] = input.checked;
      if (key === "adBadgeOnly") {
        adProbe.until = 0;
        if (navigation.type === "ad") cancelNavigation("Ad detection mode changed");
      }
      saveCfg(true);
    });
    row.append(text, input, track);
    ui[key] = input;
    return row;
  }

  function makeNumber(label, key, min, step, max) {
    const field = element("label", "field");
    const input = element("input", "number-input");
    input.type = "number";
    input.min = min;
    input.step = step;
    if (max !== undefined) input.max = max;
    input.value = cfg[key];
    input.addEventListener("change", () => {
      const value = parseFloat(input.value);
      if (Number.isFinite(value)) cfg[key] = value;
      saveCfg(key === "pollMs");
    });
    field.append(element("span", "field-label", label), input);
    ui[key] = input;
    return field;
  }

  function makeText(label, key, placeholder) {
    const field = element("label", "field");
    const input = element("input", "text-input");
    input.type = "text";
    input.value = cfg[key];
    input.placeholder = placeholder;
    input.addEventListener("change", () => {
      cfg[key] = input.value;
      saveCfg();
    });
    field.append(element("span", "field-label", label), input);
    ui[key] = input;
    return field;
  }

  function makeFieldGrid(...fields) {
    const grid = element("div", "field-grid");
    grid.append(...fields);
    return grid;
  }

  function makeSection(title, ...children) {
    const section = element("section", "section");
    section.append(element("h3", "section-title", title), ...children);
    return section;
  }

  function makeAdvanced(...children) {
    const details = element("details", "advanced");
    const content = element("div", "advanced-content");
    content.append(...children);
    details.append(element("summary", "", "Advanced settings"), content);
    return details;
  }

  function makeModeControl() {
    const field = element("div", "field");
    const group = element("div", "segments");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", "Next Reel method");
    group.setAttribute("aria-describedby", "ir-mode-help");
    const help = element("p", "mode-help", NEXT_MODES[cfg.nextMode][1]);
    help.id = "ir-mode-help";
    help.setAttribute("aria-live", "polite");
    ui.modeHelp = help;
    ui.nextModeButtons = new Map();
    for (const mode of PUBLIC_NEXT_MODES) {
      const [label, description] = NEXT_MODES[mode];
      const button = element("button", "segment", label);
      button.type = "button";
      button.title = description;
      button.addEventListener("click", () => {
        cancelNavigation("Navigation mode changed");
        cfg.nextMode = mode;
        saveCfg();
      });
      ui.nextModeButtons.set(mode, button);
      group.append(button);
    }
    field.append(element("span", "field-label", "Next Reel method"), group, help);
    return field;
  }

  function deepActiveElement() {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    return active;
  }

  function closePanel() {
    cfg.panelOpen = false;
    dismissConfirmation(false);
    saveCfg();
    ui.pill.focus();
  }

  function requestConfirmation(message, callback, label, opener) {
    setText(ui.confirmMessage, message);
    setText(ui.confirmButton.label, label);
    ui.confirmCallback = callback;
    ui.confirmOpener = opener;
    ui.confirmation.hidden = false;
    ui.confirmCancel.focus();
  }

  function dismissConfirmation(restoreFocus = true) {
    const opener = ui.confirmOpener;
    ui.confirmation.hidden = true;
    ui.confirmOpener = null;
    ui.confirmCallback = null;
    if (restoreFocus && cfg.panelOpen && opener?.isConnected && !opener.closest("[hidden]")) opener.focus();
  }

  function viewState() {
    const reel = currentReel;
    if (!isReelsPage()) return { kind: "off", label: "Outside Reels" };
    if (runtimeError) return { kind: "error", label: runtimeError };
    if (navigation.state !== "watching") return { kind: "busy", label: navigation.state === "loading" ? "Loading next Reel" : navigation.type === "ad" ? "Skipping sponsored Reel" : "Advancing to next Reel" };
    if (navigation.failure && Date.now() < retryAfterAt) return { kind: "warning", label: navigation.failure };
    if (!cfg.enabled) return { kind: "off", label: "Automation off" };
    if (document.hidden && cfg.foregroundOnly) return { kind: "paused", label: "Background tab" };
    if (sessionControl.pausedUntil > Date.now()) return { kind: "paused", label: "Automation paused" };
    if (!reel) return { kind: "busy", label: "Waiting for video" };
    if (reel.kind === "static-ad") {
      const blocked = automationBlockReason(reel, "ad");
      return blocked ? { kind: "paused", label: blocked } : { kind: "playing", label: "Sponsored image" };
    }
    const blocked = automationBlockReason(reel);
    if (blocked === "Watching in full" || blocked === "Replaying this Reel") return { kind: "protected", label: blocked };
    if (blocked) return { kind: "paused", label: blocked };
    if (reel.video.readyState < 3 && !reel.video.ended) return { kind: "busy", label: "Buffering" };
    return { kind: "playing", label: reel.video.ended ? "Playback complete" : "Playing" };
  }

  function uiStyles() {
    return `
      :host {
        all: initial; position: fixed; top: 10px; right: 10px; z-index: 2147483647;
        font: 12px/1.45 ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        color: #f2f4f5; color-scheme: dark; letter-spacing: 0;
        --bg: #17191d; --surface: #202328; --line: #32363e; --muted: #a0a6af;
        --accent: #4ca5e1; --green: #6bceaa; --amber: #efbd71; --red: #f08792;
      }
      *, *::before, *::after { box-sizing: border-box; letter-spacing: 0; }
      button, input, select { font: inherit; color: inherit; }
      button, summary, select, label { -webkit-tap-highlight-color: transparent; }
      button { cursor: pointer; }
      button:disabled { cursor: default; opacity: .45; }
      button:focus-visible, input:focus-visible, select:focus-visible, summary:focus-visible {
        outline: 2px solid var(--accent); outline-offset: 2px;
      }
      [hidden] { display: none !important; }
      svg { display: block; flex: 0 0 auto; }
      .pill {
        display: flex; align-items: center; gap: 8px; min-height: 34px; max-width: calc(100vw - 20px);
        margin-left: auto; padding: 6px 11px; border: 1px solid #454951; border-radius: 999px;
        background: #1b1d21; box-shadow: 0 3px 12px #0004; white-space: nowrap;
      }
      .pill:hover { background: #26292e; }
      .pill-brand { font-weight: 750; }
      .pill-mode { color: var(--muted); font-size: 11px; text-transform: uppercase; }
      .pill-progress { min-width: 68px; text-align: center; font-variant-numeric: tabular-nums; }
      .pill-count { display: flex; align-items: center; gap: 3px; min-width: 35px; font-variant-numeric: tabular-nums; }
      .pill-count svg { width: 13px; height: 13px; color: var(--green); }
      .separator { width: 1px; height: 13px; background: #454951; }
      .dot { width: 7px; height: 7px; flex: 0 0 7px; border-radius: 50%; background: var(--muted); }
      [data-state="playing"] .dot, [data-state="protected"] .dot { background: var(--green); }
      [data-state="busy"] .dot { background: var(--accent); }
      [data-state="paused"] .dot, [data-state="warning"] .dot { background: var(--amber); }
      [data-state="error"] .dot { background: var(--red); }
      .panel {
        display: flex; flex-direction: column; width: 352px; max-width: calc(100vw - 20px);
        max-height: calc(100vh - 60px); max-height: calc(100dvh - 60px); margin-top: 8px;
        border: 1px solid #3c4149; border-radius: 8px; background: var(--bg);
        box-shadow: 0 14px 40px #0005; overflow: hidden;
      }
      .header { display: flex; align-items: center; gap: 9px; flex: 0 0 auto; padding: 13px 14px; }
      .brand-mark { display: grid; place-items: center; width: 29px; height: 29px; border-radius: 6px; background: #c6546c; color: white; font-weight: 800; }
      .brand-name { flex: 1; min-width: 0; font-size: 13px; font-weight: 700; }
      .icon-button { display: grid; place-items: center; width: 30px; height: 30px; padding: 0; border: 0; border-radius: 5px; background: transparent; color: var(--muted); }
      .icon-button:hover { color: white; background: var(--surface); }
      .status { flex: 0 0 auto; padding: 0 14px 12px; }
      .status-line { display: flex; align-items: center; gap: 8px; min-height: 23px; }
      .status-name { flex: 1; min-width: 0; font-size: 13px; font-weight: 650; overflow-wrap: anywhere; }
      .status-time { flex: 0 0 auto; color: var(--muted); font-variant-numeric: tabular-nums; font-size: 12px; }
      .status-detail { margin-top: 4px; color: var(--muted); font-size: 12px; min-height: 17px; overflow-wrap: anywhere; }
      .progress { height: 3px; margin-top: 10px; background: #343840; border-radius: 2px; overflow: hidden; }
      .progress-fill { height: 100%; width: 0; background: var(--green); }
      [data-state="paused"] .progress-fill, [data-state="warning"] .progress-fill { background: var(--amber); }
      .quick-actions { flex: 0 0 auto; padding: 0 14px 13px; }
      .action-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
      .button {
        display: inline-flex; align-items: center; justify-content: center; gap: 7px; min-height: 35px;
        min-width: 0; padding: 7px 9px; border: 1px solid #424751; border-radius: 6px;
        background: #22252b; color: #e6e8ec; font-size: 12px; font-weight: 600;
      }
      .button:hover:not(:disabled) { background: #2c3037; border-color: #6a727f; }
      .button.primary { border-color: #298fcf; background: #197cb8; color: white; }
      .button.primary:hover:not(:disabled) { background: #156fa5; }
      .button[aria-pressed="true"] { border-color: #529d81; background: #233b33; color: #9ce2c6; }
      .button.danger { color: var(--red); }
      .pause-row { display: grid; grid-template-columns: 1fr auto; gap: 8px; margin-top: 8px; }
      .pause-select { width: 112px; min-height: 35px; padding: 5px 8px; background: #1c1f23; border: 1px solid var(--line); border-radius: 6px; font-size: 12px; }
      .tabs { display: grid; grid-template-columns: 1fr 1fr 1fr; padding: 0 10px; border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); flex: 0 0 auto; }
      .tab { position: relative; min-height: 40px; padding: 8px 4px; border: 0; background: transparent; color: var(--muted); font-size: 12px; }
      .tab[aria-selected="true"] { color: white; font-weight: 650; }
      .tab[aria-selected="true"]::after { content: ""; position: absolute; bottom: -1px; left: 10px; right: 10px; height: 2px; background: var(--accent); }
      .body { min-height: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: #505762 transparent; }
      .section { padding: 14px; border-bottom: 1px solid #2c3037; }
      .section:last-child { border-bottom: 0; }
      .section-title { margin: 0 0 10px; color: #b4bac3; font-size: 11px; font-weight: 650; text-transform: uppercase; }
      .toggle-row { display: flex; align-items: center; gap: 12px; min-height: 34px; cursor: pointer; position: relative; }
      .control-label { flex: 1; min-width: 0; font-size: 12px; }
      .toggle-input { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
      .toggle-track { position: relative; width: 31px; height: 18px; flex: 0 0 31px; border: 1px solid #5b6370; border-radius: 999px; background: #30353d; }
      .toggle-track::after { content: ""; position: absolute; left: 2px; top: 2px; width: 12px; height: 12px; border-radius: 50%; background: #b6bdc7; }
      .toggle-input:checked + .toggle-track { background: #276f55; border-color: #68c39d; }
      .toggle-input:checked + .toggle-track::after { transform: translateX(13px); background: #d7ffed; }
      .toggle-input:focus-visible + .toggle-track { outline: 2px solid var(--accent); outline-offset: 2px; }
      .compact-toggle { min-height: 29px; gap: 6px; }
      .compact-toggle .control-label { font-size: 11px; }
      .field-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 9px; }
      .field { display: block; min-width: 0; }
      .field + .field { margin-top: 10px; }
      .field-grid .field + .field { margin-top: 0; }
      .field-label { display: block; margin-bottom: 5px; color: #b1b8c2; font-size: 12px; }
      .number-input, .text-input { width: 100%; min-height: 35px; padding: 6px 8px; border: 1px solid #444b56; border-radius: 5px; background: #111316; color: #f3f4f6; font-size: 13px; }
      .number-input:hover, .text-input:hover { border-color: #68717f; }
      .mode-help { margin: 6px 0 0; color: var(--muted); font-size: 11px; }
      .segments { display: grid; grid-template-columns: repeat(3, minmax(0,1fr)); height: 35px; padding: 3px; border: 1px solid #444b56; border-radius: 6px; background: #111316; }
      .segment { min-width: 0; padding: 0 4px; border: 0; border-radius: 4px; background: transparent; color: var(--muted); font-size: 11px; }
      .segment[aria-pressed="true"] { background: #363c46; color: white; }
      .advanced { padding: 0 14px; border-top: 1px solid #2c3037; }
      .advanced summary { min-height: 42px; padding: 11px 0; color: var(--muted); cursor: pointer; font-size: 12px; }
      .advanced-content { padding-bottom: 14px; }
      .advanced-content .field-grid { margin: 0 0 8px; }
      .stats-table { width: 100%; table-layout: fixed; border-collapse: collapse; font-size: 12px; }
      .stats-table th { padding: 0 0 9px; color: var(--muted); font-size: 11px; font-weight: 500; text-align: right; }
      .stats-table th:first-child { width: 43%; text-align: left; }
      .stats-table td { padding: 8px 0; border-top: 1px solid #2c3037; text-align: right; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
      .stats-table td:first-child { text-align: left; color: #c6ccd4; padding-right: 8px; }
      .stats-table td:last-child { color: #a5dcc6; }
      .section-action { display: flex; justify-content: flex-end; margin-top: 12px; }
      .diagnostic-row { display: grid; grid-template-columns: 86px minmax(0,1fr); gap: 8px; padding: 5px 0; }
      .diagnostic-key { color: var(--muted); }
      .diagnostic-value { min-width: 0; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
      .ad-diagnostic-copy { margin-top: 12px; }
      .ad-diagnostic-copy .button { margin-top: 6px; }
      .ad-diagnostic-feedback { margin: 5px 0; color: var(--muted); font-size: 11px; }
      .ad-diagnostic-feedback:empty { margin: 0; }
      .ad-diagnostic-report { width: 100%; margin-top: 4px; padding: 6px; border: 1px solid #444b56;
        border-radius: 5px; background: #111316; color: #e6e8ec; font: 12px/1.45 monospace; resize: vertical; }
      .queue-actions { display: flex; gap: 8px; margin-top: 12px; }
      .queue-actions .button { flex: 1; }
      .activity-list { margin: 0; padding: 0; list-style: none; }
      .activity-item { padding: 9px 0; border-bottom: 1px solid #2c3037; overflow-wrap: anywhere; }
      .activity-item:last-child { border-bottom: 0; }
      .activity-meta { display: flex; gap: 7px; color: var(--muted); font-size: 11px; margin-bottom: 3px; }
      .activity-result.confirmed { color: var(--green); }
      .activity-result.failed { color: var(--red); }
      .activity-result.cancelled { color: var(--amber); }
      .empty { color: var(--muted); margin: 4px 0; }
      .confirmation { flex: 0 0 auto; padding: 12px 14px; border-top: 1px solid #805458; background: #302127; }
      .confirm-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 9px; }
      .footer { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 37px; padding: 8px 14px; border-top: 1px solid var(--line); color: var(--muted); font-size: 11px; flex: 0 0 auto; }
      @media (max-width: 480px) {
        :host { top: 8px; right: 8px; }
        .panel, .pill { max-width: calc(100vw - 16px); }
        .panel { max-height: calc(100dvh - 58px); }
        .number-input, .text-input, .pause-select { font-size: 16px; }
      }
      @media (max-height: 520px) {
        .header { padding: 8px 12px; }
        .status { padding: 0 12px 7px; }
        .quick-actions { padding: 0 12px 8px; }
        .section { padding: 10px 12px; }
      }
    `;
  }

  function buildUI() {
    document.getElementById(UI_ROOT_ID)?.remove();
    document.getElementById("ig-autonext-v8")?.remove();
    const root = element("div");
    root.id = UI_ROOT_ID;
    const shadow = root.attachShadow({ mode: "open" });
    for (const type of ["click", "pointerdown", "keydown", "keyup"]) {
      root.addEventListener(type, event => event.stopPropagation());
    }
    const style = element("style");
    style.textContent = uiStyles();
    const pill = element("button", "pill");
    pill.type = "button";
    pill.setAttribute("aria-label", "InstaDoomScroller settings");
    pill.setAttribute("aria-controls", "ir-panel");
    const pillMode = element("span", "pill-mode");
    const pillProgress = element("span", "pill-progress");
    const pillWatched = element("span");
    const count = element("span", "pill-count");
    count.append(icon("check"), pillWatched);
    pill.append(element("span", "dot"), element("span", "pill-brand", "ID"), pillMode,
      element("span", "separator"), pillProgress, element("span", "separator"), count);
    pill.addEventListener("click", () => {
      cfg.panelOpen = !cfg.panelOpen;
      if (!cfg.panelOpen) dismissConfirmation(false);
      saveCfg();
    });
    const panel = element("div", "panel");
    panel.id = "ir-panel";
    panel.setAttribute("role", "region");
    panel.setAttribute("aria-label", "InstaDoomScroller");
    const close = makeButton("Close settings", "close", "icon-button");
    close.label.hidden = true;
    close.setAttribute("aria-label", "Close settings");
    close.addEventListener("click", closePanel);
    const header = element("header", "header");
    header.append(element("span", "brand-mark", "ID"), element("span", "brand-name", "InstaDoomScroller"),
      makeToggle("On", "enabled", true), close);
    const statusBlock = element("div", "status");
    const statusLine = element("div", "status-line");
    const status = element("span", "status-name");
    status.setAttribute("role", "status");
    const statusTime = element("span", "status-time");
    const statusDetail = element("div", "status-detail");
    statusLine.append(element("span", "dot"), status, statusTime);
    const progress = element("div", "progress");
    progress.setAttribute("role", "progressbar");
    progress.setAttribute("aria-label", "Reel playback");
    const progressFill = element("div", "progress-fill");
    progress.append(progressFill);
    statusBlock.append(statusLine, statusDetail, progress);
    const quick = element("div", "quick-actions");
    const next = makeButton("Next now", "next", "primary");
    next.addEventListener("click", () => requestAdvance("manual", "manual", true));
    const protect = makeButton("Watch in full", "shield");
    protect.title = "Don’t skip this Reel for its length. Next when finished still applies.";
    protect.addEventListener("click", toggleProtection);
    const mainActions = element("div", "action-grid");
    mainActions.append(next, protect);
    const pause = makeButton("Pause automation", "pause");
    pause.addEventListener("click", toggleTimedPause);
    const pauseSelect = element("select", "pause-select");
    pauseSelect.setAttribute("aria-label", "Pause duration");
    for (const minutes of [2, 5, 15]) {
      const option = element("option", "", minutes + " minutes");
      option.value = minutes;
      pauseSelect.append(option);
    }
    pauseSelect.addEventListener("change", () => {
      cfg.pauseMinutes = Number(pauseSelect.value);
      saveCfg();
    });
    const pauseRow = element("div", "pause-row");
    pauseRow.append(pause, pauseSelect);
    quick.append(mainActions, pauseRow);
    const tabs = element("div", "tabs");
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", "Settings views");
    const body = element("div", "body");
    ui.tabs = new Map();
    ui.views = new Map();
    for (const name of ["controls", "statistics", "diagnostics"]) {
      const button = element("button", "tab", name[0].toUpperCase() + name.slice(1));
      button.type = "button";
      button.id = "ir-tab-" + name;
      button.setAttribute("role", "tab");
      button.setAttribute("aria-controls", "ir-view-" + name);
      button.addEventListener("click", () => {
        cfg.panelTab = name;
        dismissConfirmation(false);
        saveCfg();
      });
      button.addEventListener("keydown", event => {
        const names = [...ui.tabs.keys()];
        let index = names.indexOf(name);
        if (event.key === "ArrowRight") index = (index + 1) % names.length;
        else if (event.key === "ArrowLeft") index = (index + names.length - 1) % names.length;
        else if (event.key === "Home") index = 0;
        else if (event.key === "End") index = names.length - 1;
        else return;
        event.preventDefault();
        ui.tabs.get(names[index]).click();
        ui.tabs.get(names[index]).focus();
      });
      const view = element("div", "view");
      view.id = "ir-view-" + name;
      view.setAttribute("role", "tabpanel");
      view.setAttribute("aria-labelledby", button.id);
      ui.tabs.set(name, button);
      ui.views.set(name, view);
      tabs.append(button);
      body.append(view);
    }
    const dangerToggle = makeToggle("Dangerous mode: visible ‘Ad’ only", "adBadgeOnly");
    const dangerHint = element("p", "empty", "Requires Skip sponsored Reels. An ordinary Reel with an ‘Ad’ label may be skipped.");
    dangerHint.id = "ir-dangerous-ad-warning";
    ui.adBadgeOnly.setAttribute("aria-describedby", dangerHint.id);
    ui.views.get("controls").append(
      makeSection("Playback", makeToggle("Next when finished", "nextOnEnd"), makeToggle("Skip long Reels", "skipLong"), makeToggle("Skip sponsored Reels", "skipAds"), dangerToggle, dangerHint,
        makeFieldGrid(makeNumber("Maximum length (s)", "maxSeconds", 1, 1, 3600),
          makeNumber("Skip after (s)", "skipAfterSeconds", 0, 0.5, 300))),
      makeSection("Navigation", makeModeControl(),
        makeText("Never skip long from", "longSkipExemptAccounts", "@account1, @account2")),
      makeAdvanced(
        makeFieldGrid(makeNumber("Watched after (s)", "watchedAfterSeconds", 0, 1, 3600),
          makeNumber("Cooldown (ms)", "cooldownMs", 0, 100, 30000),
          makeNumber("Polling (ms)", "pollMs", 250, 50, 2000)),
        makeToggle("Foreground tab only", "foregroundOnly"),
        makeToggle("Respect paused videos", "respectPaused"),
        makeToggle("Pause while typing or in dialogs", "pauseOnDialogs"),
        makeToggle("Count playing time only", "countOnlyPlaying"),
        makeToggle("Allow reopening the Reels feed as a last resort", "feedFallback"),
        makeToggle("Replace history on URL fallback", "urlReplaceHistory"),
        makeToggle("Debug logging", "debug")));
    const statsTable = element("table", "stats-table");
    const thead = element("thead");
    const tr = element("tr");
    for (const label of ["Metric", "Lifetime", "Session"]) {
      const th = element("th", "", label);
      th.setAttribute("scope", "col");
      tr.append(th);
    }
    thead.append(tr);
    const tbody = element("tbody");
    ui.statRows = new Map();
    for (const [key, label] of [
      ["totalWatchMs", "Time spent"], ["videosSeen", "Reels seen"], ["videosWatched", "Reels watched"],
      ["skippedLong", "Long skipped"], ["skippedAds", "Sponsored skipped"], ["autoNextEnd", "Finished next"], ["manualNext", "Manual next"], ["urlNext", "URL next"],
    ]) {
      const row = element("tr");
      const lifetime = element("td");
      const session = element("td");
      row.append(element("td", "", label), lifetime, session);
      tbody.append(row);
      ui.statRows.set(key, { lifetime, session });
    }
    statsTable.append(thead, tbody);
    const reset = makeButton("Reset statistics", "reset", "danger");
    reset.addEventListener("click", event => requestConfirmation("Reset lifetime and session statistics?", resetStats, "Reset", event.currentTarget));
    const resetRow = element("div", "section-action");
    resetRow.append(reset);
    ui.views.get("statistics").append(makeSection("Viewing totals", statsTable, resetRow));
    ui.diagnosticValues = new Map();
    const diagnostics = makeSection("Current session");
    for (const [key, label] of [["version", "Version"], ["state", "Navigation"], ["code", "Active Reel"], ["queue", "Queue"], ["nextCode", "Next Reel"], ["adDetection", "Ad detection"]]) {
      const row = element("div", "diagnostic-row");
      const value = element("span", "diagnostic-value");
      row.append(element("span", "diagnostic-key", label), value);
      diagnostics.append(row);
      ui.diagnosticValues.set(key, value);
    }
    diagnostics.append(buildAdDiagnosticCopy());
    const refresh = makeButton("Refresh queue", "refresh");
    refresh.addEventListener("click", () => {
      const before = queueCodes.length;
      refreshRenderedQueue();
      recordAction("Queue refreshed; " + Math.max(0, queueCodes.length - before) + " new Reels");
      retryAfterAt = 0;
      navigation.failure = null;
      updateUI();
    });
    const clear = makeButton("Clear queue", "trash", "danger");
    clear.addEventListener("click", event => requestConfirmation("Clear this tab's queue and playback history?", clearQueueSession, "Clear", event.currentTarget));
    const queueActions = element("div", "queue-actions");
    queueActions.append(refresh, clear);
    diagnostics.append(queueActions);
    const activity = element("ul", "activity-list");
    ui.views.get("diagnostics").append(diagnostics, makeSection("Recent activity", activity));
    const confirmation = element("div", "confirmation");
    confirmation.hidden = true;
    confirmation.setAttribute("role", "group");
    confirmation.setAttribute("aria-label", "Confirm action");
    const confirmMessage = element("div");
    const cancel = makeButton("Cancel", "close");
    cancel.addEventListener("click", () => dismissConfirmation());
    const confirmButton = makeButton("Confirm", "check", "danger");
    confirmButton.addEventListener("click", () => {
      const callback = ui.confirmCallback;
      dismissConfirmation();
      callback?.();
    });
    const confirmActions = element("div", "confirm-actions");
    confirmActions.append(cancel, confirmButton);
    confirmation.append(confirmMessage, confirmActions);
    const footer = element("footer", "footer");
    const queueSummary = element("span");
    const sessionSummary = element("span");
    footer.append(queueSummary, sessionSummary);
    panel.append(header, statusBlock, quick, tabs, body, confirmation, footer);
    shadow.append(style, pill, panel);
    document.documentElement.append(root);
    Object.assign(ui, {
      root, shadow, pill, panel, pillMode, pillProgress, pillWatched, statusBlock, status, statusTime, statusDetail,
      progress, progressFill, next, protect, pause, pauseSelect, confirmation, confirmMessage, confirmButton, confirmCancel: cancel,
      activity, activityRevision: -1, queueSummary, sessionSummary,
    });
    updateUI();
  }

  function drawActivity() {
    if (ui.activityRevision === actionsRevision) return;
    ui.activityRevision = actionsRevision;
    const fragment = document.createDocumentFragment();
    for (const action of [...sessionControl.actions].reverse()) {
      const item = element("li", "activity-item");
      const meta = element("div", "activity-meta");
      const date = new Date(action.at);
      const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(value => String(value).padStart(2, "0")).join(":");
      meta.append(element("span", "", time), element("span", "activity-result " + action.outcome, action.outcome),
        element("span", "", action.method || ""));
      item.append(meta, element("div", "", action.message));
      fragment.append(item);
    }
    if (!sessionControl.actions.length) fragment.append(element("li", "empty", "No actions this session."));
    ui.activity.replaceChildren(fragment);
  }

  function updateUI() {
    if (!ui.root) return;
    ui.root.style.display = isReelsPage() ? "" : "none";
    const reel = currentReel;
    const state = viewState();
    const timedPause = sessionControl.pausedUntil > Date.now();
    const pauseLeft = fmtTime(Math.max(0, sessionControl.pausedUntil - Date.now()));
    const progressText = reel?.video ? Math.floor(reel.video.currentTime) + "/" + (Number.isFinite(reel.video.duration) ? Math.ceil(reel.video.duration) : "?") + "s" : "--";
    const mode = NEXT_MODES[cfg.nextMode][0];
    const warning = state.kind === "warning" || state.kind === "error";
    setText(ui.pillMode, cfg.enabled ? mode : "off");
    setText(ui.pillProgress, warning ? (state.kind === "error" ? "Script error" : "Next failed") :
      state.kind === "busy" && navigation.state !== "watching" ? "Advancing…" :
      !cfg.enabled ? "Off" : timedPause ? pauseLeft : state.kind === "paused" ? "Paused" :
      state.label === "Replaying this Reel" ? "Replay" : progressText);
    setText(ui.pillWatched, stats.videosWatched);
    ui.pill.dataset.state = state.kind;
    ui.statusBlock.dataset.state = state.kind;
    ui.pill.title = state.label + " · " + stats.videosWatched + " watched total · " + sessionStats.videosWatched + " this session";
    ui.pill.setAttribute("aria-expanded", String(cfg.panelOpen));
    ui.panel.hidden = !cfg.panelOpen;
    if (!cfg.panelOpen) return;
    setText(ui.enabledLabel, cfg.enabled ? "On" : "Off");
    setText(ui.status, state.label);
    setText(ui.statusTime, reel?.video ? progressText.replace("/", " / ") : "");
    setText(ui.statusDetail, warning ? "Scroll down manually, or try Next now again." :
      state.label === "Replaying this Reel" ? "Length skip paused for this Reel. Next when finished still applies." :
      timedPause ? "Resumes in " + pauseLeft :
      (reel?.owner ? "@" + reel.owner + " · " : "") + "Limit " + cfg.maxSeconds + "s · " + mode);
    setText(ui.modeHelp, NEXT_MODES[cfg.nextMode][1]);
    ui.progress.hidden = !reel?.video;
    const ratio = reel?.video && Number.isFinite(reel.video.duration) && reel.video.duration > 0 ? Math.min(1, reel.video.currentTime / reel.video.duration) : 0;
    ui.progressFill.style.width = (ratio * 100).toFixed(1) + "%";
    ui.progress.setAttribute("aria-valuemin", "0");
    ui.progress.setAttribute("aria-valuemax", "100");
    ui.progress.setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
    ui.next.disabled = !reel || !isReelsPage() || navigation.state !== "watching";
    ui.protect.disabled = !reel?.video || !isReelsPage();
    const protectedReel = Boolean(reel && sessionControl.protectedId === reel.id);
    ui.protect.setAttribute("aria-pressed", String(protectedReel));
    setText(ui.protect.label, protectedReel ? "Watching in full" : "Watch in full");
    const pauseIcon = timedPause ? "play" : "pause";
    if (ui.pause.dataset.icon !== pauseIcon) {
      ui.pause.firstElementChild.replaceWith(icon(pauseIcon));
      ui.pause.dataset.icon = pauseIcon;
    }
    setText(ui.pause.label, timedPause ? "Resume · " + pauseLeft : "Pause automation");
    ui.pause.title = timedPause ? "Resume automation now" : "Pause automation for " + cfg.pauseMinutes + " minutes";
    ui.pause.disabled = !cfg.enabled;
    ui.pauseSelect.disabled = timedPause;
    const active = deepActiveElement();
    if (active !== ui.pauseSelect) ui.pauseSelect.value = cfg.pauseMinutes;
    for (const key of ["enabled", "nextOnEnd", "skipLong", "skipAds", "adBadgeOnly", "foregroundOnly", "respectPaused", "pauseOnDialogs", "countOnlyPlaying", "feedFallback", "urlReplaceHistory", "debug"]) {
      if (ui[key] && active !== ui[key]) ui[key].checked = Boolean(cfg[key]);
    }
    ui.adBadgeOnly.disabled = !cfg.skipAds;
    for (const key of ["maxSeconds", "skipAfterSeconds", "watchedAfterSeconds", "cooldownMs", "pollMs", "longSkipExemptAccounts"]) {
      if (ui[key] && active !== ui[key]) ui[key].value = String(cfg[key]);
    }
    for (const [mode, button] of ui.nextModeButtons) button.setAttribute("aria-pressed", String(mode === cfg.nextMode));
    for (const [name, button] of ui.tabs) {
      const selected = name === cfg.panelTab;
      button.setAttribute("aria-selected", String(selected));
      button.tabIndex = selected ? 0 : -1;
      ui.views.get(name).hidden = !selected;
    }
    if (cfg.panelTab === "statistics") {
      for (const [key, nodes] of ui.statRows) {
        setText(nodes.lifetime, key === "totalWatchMs" ? fmtTime(stats[key]) : stats[key]);
        setText(nodes.session, key === "totalWatchMs" ? fmtTime(sessionStats[key]) : sessionStats[key]);
      }
    }
    if (cfg.panelTab === "diagnostics") {
      const values = { version: VERSION, state: navigation.state, code: reel?.code || "Not available",
        queue: queueCodes.length + " total · " + visitedCodes.size + " visited", nextCode: pickNextQueuedCode(reel?.code) || "None",
        adDetection: !cfg.skipAds ? "Disabled" : adProbe.method === "None" ? "No confirmed badge" : adProbe.method };
      for (const [key, node] of ui.diagnosticValues) setText(node, values[key]);
      drawActivity();
    }
    const available = queueCodes.filter(code => code !== reel?.code && !visitedCodes.has(code)).length;
    setText(ui.queueSummary, available + " queued");
    setText(ui.sessionSummary, sessionStats.videosWatched + " watched this session");
  }

  function handleHotkey(event) {
    if (!isReelsPage()) return;
    const originalTarget = event.composedPath?.()[0] || event.target;
    if (event.key === "Escape" && ui.shadow?.contains(originalTarget)) {
      event.preventDefault();
      event.stopPropagation();
      if (!ui.confirmation.hidden) dismissConfirmation();
      else closePanel();
      return;
    }
    if (!event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
    if (isEditableTarget(originalTarget)) return;
    const key = event.key.toLowerCase();
    if (!['i', 'n', 'q'].includes(key)) return;
    event.preventDefault();
    event.stopPropagation();

    if (key === "i") {
      cfg.panelOpen = !cfg.panelOpen;
      saveCfg();
    } else if (key === "n") {
      requestAdvance("hotkey", "manual", true);
    } else if (key === "q") {
      refreshRenderedQueue();
      recordAction("Queue refreshed from keyboard");
      statusText = `queue: ${queueCodes.length}`;
      updateUI();
      console.log(`[InstaDoomScroller v${VERSION}] queue`, [...queueCodes], {
        current: currentReelCode() || lastActiveCode,
        next: pickNextQueuedCode(currentReelCode() || lastActiveCode),
        visited: [...visitedOrder],
      });
    }
  }

  function startApp() {
    if (appStarted) return;
    appStarted = true;
    buildUI();
    if (isReelsPage()) refreshRenderedQueue();
    statusText = `ready · queue ${queueCodes.length}`;
    updateUI();
    schedulePoll(true);
  }

  restoreQueueSession();
  restorePendingNavigation();
  window.addEventListener("keydown", handleHotkey, true);
  for (const type of ["wheel", "keydown", "touchstart", "touchmove", "touchend", "touchcancel", "click"]) {
    window.addEventListener(type, noteManualNavigation, { capture: true, passive: true });
  }
  window.addEventListener("pointerdown", notePlaybackInteraction, true);
  window.addEventListener("pointerup", notePlaybackInteraction, true);
  window.addEventListener("keydown", notePlaybackInteraction, true);
  document.addEventListener("visibilitychange", () => {
    lastTickAt = Date.now();
    activeTracker.wasCounting = false;
    resetEndProbe();
    if (document.hidden) {
      manualGesture = null;
      touchStart = null;
      if (navigation.state !== "loading") cancelNavigation("Background tab");
      saveStats(true);
    }
    if (appStarted) schedulePoll(true);
    updateUI();
  });
  window.addEventListener("storage", event => {
    if (event.key !== STATS_KEY || !event.newValue) return;
    try {
      // Read the latest snapshot, not an already-superseded queued event.
      const latest = normalizeStats(readJson("localStorage", STATS_KEY, savedStats));
      if (latest.resetAt === savedStats.resetAt) {
        for (const key of countedKeys) stats[key] = latest[key] + Math.max(0, stats[key] - savedStats[key]);
      } else stats = { ...latest };
      savedStats = { ...latest };
      updateUI();
    } catch (err) { log("Could not synchronize viewing totals", err); }
  });
  window.addEventListener("pagehide", () => {
    persistQueueSession();
    persistControls();
    saveStats(true);
  });
  window.addEventListener("beforeunload", () => {
    persistQueueSession();
    saveStats(true);
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startApp, { once: true });
  } else {
    startApp();
  }
})();
