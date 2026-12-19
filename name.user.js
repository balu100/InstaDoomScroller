// ==UserScript==
// @name         InstagramReeler
// @namespace    local.ig.reels.autonext.clean.stats.urlqueue
// @version      11.0.0
// @description  Reliable Instagram Reels auto-next, long-video skipping, queue navigation, controls, and viewing stats.
// @match        https://www.instagram.com/*
// @homepageURL  https://git.ebalazs.com/root/InstagramReeler
// @supportURL   https://git.ebalazs.com/root/InstagramReeler/issues
// @downloadURL  https://git.ebalazs.com/root/InstagramReeler/raw/branch/main/instareeler.user.js
// @updateURL    https://git.ebalazs.com/root/InstagramReeler/raw/branch/main/instareeler.user.js
// @run-at       document-start
// @grant        none
// ==/UserScript==

(() => {
  "use strict";

  const VERSION = "11.0.0";
  // Keep the legacy keys so existing installations retain their settings/stats.
  const CFG_KEY = "igReelsAutoNext.v8.config";
  const STATS_KEY = "igReelsAutoNext.v8.stats";
  const SESSION_STATS_KEY = "igReelsAutoNext.v10.sessionStats";
  const QUEUE_SESSION_KEY = "igReelsAutoNext.v10.queueSession";
  const CONTROL_SESSION_KEY = "igReelsAutoNext.v11.controls";
  const PENDING_NAV_KEY = "igReelsAutoNext.v11.pendingNavigation";
  const CODE_RE = /^[A-Za-z0-9_-]{8,24}$/;
  const PUBLIC_NEXT_MODES = new Set(["url", "auto", "button", "feed"]);
  const QUEUE_TTL_MS = 2 * 60 * 60 * 1000;
  const QUEUE_SCAN_MIN_MS = 15000;
  const QUEUE_MAX_CODES = 500;
  const VISITED_MAX_CODES = 600;
  const MAX_NETWORK_TEXT_BYTES = 5 * 1024 * 1024;
  const NAVIGATION_WAIT_MS = 2600;
  const URL_LOAD_WAIT_MS = 20000;
  const NAVIGATION_STABLE_MS = 350;
  const MAX_INSPECTIONS = 2;
  const MAX_PAYLOAD_NODES = 30000;
  const UI_ROOT_ID = "instagram-reeler-v10";
  const REEL_PAYLOAD_MARKERS = [
    "xdt_api__v1__clips__home__connection_v2",
    "PolarisClips",
    "clips__home",
    "clips_home",
    '"product_type":"clips"',
    '\\"product_type\\":\\"clips\\"',
    '"reels_media"',
    '\\"reels_media\\"',
  ];

  const DEFAULT_CFG = {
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
    autoNextEnd: 0,
    manualNext: 0,
    urlNext: 0,
    resetAt: Date.now(),
  };

  let cfg = normalizeCfg(readJson("localStorage", CFG_KEY, DEFAULT_CFG));
  let stats = normalizeStats(readJson("localStorage", STATS_KEY, DEFAULT_STATS));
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
  let networkHooksInstalled = false;
  let processedScripts = new WeakSet();
  let nextVideoElementId = 1;
  let queueCodes = [];
  let queueSeen = new Set();
  let visitedOrder = [];
  let visitedCodes = new Set();
  let currentReel = null;
  let inspectionCount = 0;
  let actionsRevision = 0;
  let retryAfterAt = 0;
  let runtimeError = null;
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
  const inspectionReaders = new Set();
  const XHR_META = Symbol("instagramReelerXhrMeta");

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
    startSrc: null,
    targetCode: null,
    candidateId: null,
    candidateSince: 0,
    restored: false,
    createdAt: 0,
    failure: null,
  };

  function log(...args) {
    if (cfg.debug) console.log(`[InstagramReeler v${VERSION}]`, ...args);
  }

  function readJson(storageName, key, fallback) {
    try {
      const storage = window[storageName];
      const raw = storage.getItem(key);
      return raw ? { ...fallback, ...JSON.parse(raw) } : { ...fallback };
    } catch (err) {
      console.warn(`[InstagramReeler] Could not read ${key}`, err);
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
    if (["keyboard", "wheel", "scroll"].includes(nextMode)) nextMode = "auto";
    if (!PUBLIC_NEXT_MODES.has(nextMode)) nextMode = DEFAULT_CFG.nextMode;

    return {
      ...DEFAULT_CFG,
      ...value,
      enabled: Boolean(value.enabled),
      nextOnEnd: Boolean(value.nextOnEnd),
      skipLong: Boolean(value.skipLong),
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
    if (!cfg.enabled) {
      if (navigation.type !== "manual") cancelNavigation("Automation disabled");
      cancelInspections();
      resetEndProbe();
    }
    updateUI();
    if (reschedulePoll && appStarted) schedulePoll(true);
  }

  function saveStats(force = false) {
    const now = Date.now();
    if (!force && now - lastStatsSaveAt < 5000) return;
    lastStatsSaveAt = now;
    writeJson("localStorage", STATS_KEY, stats);
    writeJson("sessionStorage", SESSION_STATS_KEY, sessionStats);
  }

  function incrementStat(key) {
    stats[key] = Number(stats[key] || 0) + 1;
    sessionStats[key] = Number(sessionStats[key] || 0) + 1;
  }

  function resetStats() {
    stats = freshStats();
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
    const match = String(path || "").match(/^\/reels?\/([^/?#]+)(?:\/|$)/);
    if (!match || !CODE_RE.test(match[1])) return null;
    return match[1];
  }

  function reelCodeFromUrlLike(value) {
    if (!value) return null;
    try {
      return reelCodeFromPath(new URL(value, location.origin).pathname);
    } catch {
      return reelCodeFromPath(value);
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

  function rectVisibility(el) {
    if (!el?.isConnected) return null;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
      return null;
    }

    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const visibleWidth = Math.max(0, Math.min(rect.right, innerWidth) - Math.max(rect.left, 0));
    const visibleHeight = Math.max(0, Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0));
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

    const candidates = [...document.querySelectorAll("video")]
      .map(video => {
        const visibility = rectVisibility(video);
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
      code = previous.code || (routeCode !== previous.routeCode ? routeCode : null);
    } else if (!code && (!previous || previous.readyState < 2 || routeCode !== previous.routeCode)) {
      code = routeCode;
    }
    if (!linkCode && currentReel?.video !== video && currentReel?.code === routeCode &&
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

  function restoreQueueSession() {
    const saved = readJson("sessionStorage", QUEUE_SESSION_KEY, {});
    if (!saved.savedAt || Date.now() - saved.savedAt > QUEUE_TTL_MS) return;

    queueCodes = Array.isArray(saved.codes)
      ? saved.codes.filter(code => typeof code === "string" && CODE_RE.test(code)).slice(-QUEUE_MAX_CODES)
      : [];
    queueSeen = new Set(queueCodes);
    visitedOrder = Array.isArray(saved.visited)
      ? saved.visited.filter(code => typeof code === "string" && CODE_RE.test(code)).slice(-VISITED_MAX_CODES)
      : [];
    visitedCodes = new Set(visitedOrder);
    lastActiveCode = CODE_RE.test(saved.lastActiveCode || "") ? saved.lastActiveCode : null;
  }

  function persistQueueSession() {
    writeJson("sessionStorage", QUEUE_SESSION_KEY, {
      savedAt: Date.now(),
      codes: queueCodes,
      visited: visitedOrder,
      lastActiveCode,
    });
  }

  function clearQueueSession() {
    queueCodes = [];
    queueSeen = new Set();
    visitedOrder = [];
    visitedCodes = new Set();
    lastActiveCode = null;
    processedScripts = new WeakSet();
    persistQueueSession();
    recordAction("Queue and visited history cleared");
    updateUI();
  }

  function hasReelPayloadMarker(text) {
    return REEL_PAYLOAD_MARKERS.some(marker => text.includes(marker));
  }

  function collectShortcodes(text) {
    const matches = [];
    const seen = new Set();
    const codePattern = /\\?"code\\?"\s*:\s*\\?"([A-Za-z0-9_-]+)\\?"/g;
    const linkPattern = /\/reels?\/([A-Za-z0-9_-]{8,24})(?:\/|\\?"|[?#])/g;

    for (const pattern of [codePattern, linkPattern]) {
      for (const match of text.matchAll(pattern)) {
        const code = match[1];
        if (CODE_RE.test(code)) matches.push({ code, index: match.index });
      }
    }

    return matches
      .sort((a, b) => a.index - b.index)
      .filter(({ code }) => {
        if (seen.has(code)) return false;
        seen.add(code);
        return true;
      })
      .map(({ code }) => code);
  }

  function mergeQueueCodes(codes, source) {
    let added = 0;
    for (const code of codes) {
      if (!CODE_RE.test(code) || queueSeen.has(code)) continue;
      queueSeen.add(code);
      queueCodes.push(code);
      added++;
    }

    while (queueCodes.length > QUEUE_MAX_CODES) {
      queueSeen.delete(queueCodes.shift());
    }

    if (added) {
      persistQueueSession();
      log("queue added", { source, added, total: queueCodes.length });
    }
    return added;
  }

  function isReelConnectionKey(key) {
    return /^(?:xdt_api__v1__clips__[A-Za-z0-9_]+|clips_home|clips__home|reels_media)$/.test(key);
  }

  function codesFromPayload(payload, rootScoped = false) {
    const codes = [];
    let nodes = 0;
    function visit(value, scoped, depth, key = "") {
      if (++nodes > MAX_PAYLOAD_NODES || depth > 45 || value == null) return;
      if (typeof value === "string") {
        if (value.length <= MAX_NETWORK_TEXT_BYTES && hasReelPayloadMarker(value)) {
          try { visit(JSON.parse(value), false, depth + 1); } catch {}
        }
        return;
      }
      if (typeof value !== "object") return;
      if (Array.isArray(value)) {
        for (const item of value) {
          if (nodes >= MAX_PAYLOAD_NODES) break;
          visit(item, scoped, depth + 1, key);
        }
        return;
      }
      const isClip = value.product_type === "clips" || Boolean(value.clips_metadata);
      const isOtherMedia = value.product_type && value.product_type !== "clips";
      const mediaPosition = ["media", "node", "items", "reels_media", ""].includes(key);
      if ((isClip || (scoped && mediaPosition && !isOtherMedia)) && typeof value.code === "string" && CODE_RE.test(value.code)) {
        codes.push(value.code);
      }
      for (const childKey in value) {
        if (nodes >= MAX_PAYLOAD_NODES) break;
        if (!Object.hasOwn(value, childKey)) continue;
        const child = value[childKey];
        const childScoped = isReelConnectionKey(childKey) || (scoped && !isOtherMedia);
        visit(child, childScoped, depth + 1, childKey);
      }
    }
    visit(payload, rootScoped, 0);
    return [...new Set(codes)];
  }

  function jsonContainerAt(text, start) {
    const opening = text[start];
    if (opening !== "{" && opening !== "[") return null;
    const stack = [];
    let quoted = false;
    let escaped = false;
    for (let index = start; index < text.length; index++) {
      const char = text[index];
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') quoted = false;
      } else if (char === '"') quoted = true;
      else if (char === "{" || char === "[") stack.push(char);
      else if (char === "}" || char === "]") {
        if (stack.pop() !== (char === "}" ? "{" : "[")) return null;
        if (!stack.length) return text.slice(start, index + 1);
      }
    }
    return null;
  }

  function harvestTrustedQueueText(text, source) {
    if (typeof text !== "string" || !text || text.length > MAX_NETWORK_TEXT_BYTES) return 0;
    const clean = text.trim().replace(/^for\s*\(\s*;\s*;\s*\)\s*;/, "").trim();
    try {
      return mergeQueueCodes(codesFromPayload(JSON.parse(clean)), source);
    } catch {}
    let codes = [];
    // Relay streams may contain separate JSON records or JSON inside executable script tags.
    for (const line of clean.split("\n").slice(0, 150)) {
      if (!hasReelPayloadMarker(line)) continue;
      try { codes.push(...codesFromPayload(JSON.parse(line))); } catch {}
    }
    const variants = [clean];
    if (clean.includes('\\"')) variants.push(clean.replace(/\\"/g, '"'));
    for (const variant of variants) {
      const fields = /"(xdt_api__v1__clips__[A-Za-z0-9_]+|clips_home|clips__home|reels_media)"\s*:\s*([\[{])/g;
      for (const match of variant.matchAll(fields)) {
        const fragment = jsonContainerAt(variant, match.index + match[0].length - 1);
        if (!fragment) continue;
        try { codes.push(...codesFromPayload(JSON.parse(fragment), true)); } catch {}
      }
    }
    return mergeQueueCodes([...new Set(codes)], source);
  }

  function collectDomReelLinks() {
    const codes = [...document.querySelectorAll("video")]
      .map(video => nearestReelLink(video))
      .map(link => reelCodeFromUrlLike(link?.href))
      .filter(Boolean);
    return mergeQueueCodes(codes, "dom");
  }

  function extractPreloadedReelCodes(force = false) {
    if (force) processedScripts = new WeakSet();

    for (const script of document.scripts) {
      if (processedScripts.has(script)) continue;
      processedScripts.add(script);
      const text = script.textContent || "";
      if (text.length <= MAX_NETWORK_TEXT_BYTES && hasReelPayloadMarker(text)) harvestTrustedQueueText(text, "script");
    }

    collectDomReelLinks();
    lastQueueScanAt = Date.now();
    return queueCodes;
  }

  function refreshQueueIfStale() {
    if (Date.now() - lastQueueScanAt >= QUEUE_SCAN_MIN_MS) extractPreloadedReelCodes();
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
    return ordered.find(code => code !== current && !visitedCodes.has(code)) || null;
  }

  function queueStatusText() {
    const current = currentReelCode() || lastActiveCode;
    const index = current ? queueCodes.indexOf(current) : -1;
    const position = index >= 0 ? `${index + 1}/${queueCodes.length}` : `?/${queueCodes.length}`;
    return `Queue ${queueCodes.length} · pos ${position} · next ${pickNextQueuedCode(current) || "none"} · visited ${visitedCodes.size}`;
  }

  function bodyHint(body) {
    try {
      if (!body) return "";
      if (typeof body === "string") return body.slice(0, 20000);
      if (body instanceof URLSearchParams) return body.toString().slice(0, 20000);
      if (body instanceof FormData) {
        return [...body.entries()]
          .map(([key, value]) => `${key}=${typeof value === "string" ? value : "[file]"}`)
          .join("&")
          .slice(0, 20000);
      }
    } catch {
      return "";
    }
    return "";
  }

  function headersHint(headers) {
    try {
      const normalized = new Headers(headers || {});
      return [
        normalized.get("x-fb-friendly-name"),
        normalized.get("x-root-field-name"),
        normalized.get("x-instagram-ajax"),
      ].filter(Boolean).join(" ");
    } catch {
      return "";
    }
  }

  function requestLooksLikeReels(url, body = "", headers = "") {
    let hostname = "";
    try {
      hostname = new URL(url, location.origin).hostname;
    } catch {
      return false;
    }
    if (!/(^|\.)instagram\.com$/i.test(hostname)) return false;
    const hint = `${url} ${body} ${headers}`.toLowerCase();
    return ["clips", "reels", "polarisclips", "xdt_api__v1__clips"].some(token => hint.includes(token));
  }

  function fetchRequestInfo(input, init) {
    const request = typeof Request !== "undefined" && input instanceof Request ? input : null;
    const url = request?.url || String(input || "");
    const body = bodyHint(init?.body);
    const headers = `${headersHint(request?.headers)} ${headersHint(init?.headers)}`;
    return { url, isReel: requestLooksLikeReels(url, body, headers) };
  }

  function responseCanBeInspected(response) {
    const type = response.headers?.get("content-type")?.toLowerCase() || "";
    if (type && !/(json|javascript|text|html|x-www-form-urlencoded)/.test(type)) return false;
    const length = Number(response.headers?.get("content-length") || 0);
    return !length || length <= MAX_NETWORK_TEXT_BYTES;
  }

  function canHarvestNetwork() {
    return cfg.enabled && isReelsPage() && !document.hidden;
  }

  function cancelInspections() {
    for (const reader of inspectionReaders) reader.cancel().catch(() => {});
  }

  async function readBoundedResponse(response, limit = MAX_NETWORK_TEXT_BYTES) {
    const reader = response.body?.getReader();
    if (!reader) return null;
    const decoder = new TextDecoder();
    const chunks = [];
    let bytes = 0;
    let expired = false;
    inspectionReaders.add(reader);
    const timeout = setTimeout(() => {
      expired = true;
      reader.cancel().catch(() => {});
    }, 8000);
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (expired || !canHarvestNetwork()) return null;
        if (done) break;
        bytes += value.byteLength;
        if (bytes > limit) return null;
        chunks.push(decoder.decode(value, { stream: true }));
      }
      chunks.push(decoder.decode());
      return chunks.join("");
    } finally {
      clearTimeout(timeout);
      inspectionReaders.delete(reader);
      if (expired || bytes > limit || !canHarvestNetwork()) reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  async function inspectFetchResponse(response, info) {
    if (!canHarvestNetwork() || !info.isReel || inspectionCount >= MAX_INSPECTIONS || !responseCanBeInspected(response)) return;
    inspectionCount++;
    try {
      const text = await readBoundedResponse(response.clone());
      if (text && canHarvestNetwork()) {
        const added = harvestTrustedQueueText(text, "fetch");
        if (added) {
          recordAction(`Queue received ${added} new Reels`, "info", "fetch");
          updateUI();
        }
      }
    } catch (err) {
      log("fetch inspection failed", err);
    } finally {
      inspectionCount--;
    }
  }

  function installNetworkQueueHarvesting() {
    if (networkHooksInstalled) return;
    networkHooksInstalled = true;

    try {
      const originalFetch = window.fetch;
      if (typeof originalFetch === "function") {
        window.fetch = function instagramReelerFetch(...args) {
          const info = canHarvestNetwork() ? fetchRequestInfo(args[0], args[1]) : { isReel: false };
          const result = originalFetch.apply(this, args);
          if (info.isReel) {
            Promise.resolve(result).then(response => inspectFetchResponse(response, info)).catch(() => {});
          }
          return result;
        };
      }
    } catch (err) {
      console.warn("[InstagramReeler] Fetch queue harvesting unavailable", err);
    }

    try {
      const originalOpen = XMLHttpRequest.prototype.open;
      const originalSetRequestHeader = XMLHttpRequest.prototype.setRequestHeader;
      const originalSend = XMLHttpRequest.prototype.send;

      XMLHttpRequest.prototype.open = function instagramReelerOpen(method, url, ...rest) {
        this[XHR_META] = { url: String(url || ""), headers: "" };
        return originalOpen.call(this, method, url, ...rest);
      };

      XMLHttpRequest.prototype.setRequestHeader = function instagramReelerHeader(name, value) {
        if (this[XHR_META] && /friendly|root-field|instagram/i.test(String(name))) {
          this[XHR_META].headers += ` ${value}`;
        }
        return originalSetRequestHeader.call(this, name, value);
      };

      XMLHttpRequest.prototype.send = function instagramReelerSend(body) {
        const meta = this[XHR_META] || { url: "", headers: "" };
        const isReel = canHarvestNetwork() && requestLooksLikeReels(meta.url, bodyHint(body), meta.headers);
        if (isReel) {
          this.addEventListener("loadend", () => {
            try {
              if (!canHarvestNetwork()) return;
              const contentType = this.getResponseHeader("content-type")?.toLowerCase() || "";
              const contentLength = Number(this.getResponseHeader("content-length") || 0);
              if (contentType && !/(json|javascript|text|html)/.test(contentType)) return;
              if (contentLength > MAX_NETWORK_TEXT_BYTES) return;
              let added = 0;
              if (!this.responseType || this.responseType === "text") {
                const text = this.responseText || "";
                if (text.length <= MAX_NETWORK_TEXT_BYTES) added = harvestTrustedQueueText(text, "xhr");
              } else if (this.responseType === "json" && this.response) {
                added = mergeQueueCodes(codesFromPayload(this.response), "xhr");
              }
              if (added) {
                recordAction(`Queue received ${added} new Reels`, "info", "xhr");
                updateUI();
              }
            } catch (err) {
              log("xhr inspection failed", err);
            }
          }, { once: true });
        }
        return originalSend.call(this, body);
      };
    } catch (err) {
      console.warn("[InstagramReeler] XHR queue harvesting unavailable", err);
    }
  }

  function elementIsVisible(el) {
    const visibility = rectVisibility(el);
    return Boolean(visibility && visibility.visibleArea > 64);
  }

  function clickExactNextButton() {
    const reel = getActiveReel();
    const scope = reel?.video.closest('main, [role="dialog"]') || document.querySelector("main") || document;
    const elements = scope.querySelectorAll('button, div[role="button"], a[role="button"]');
    for (const el of elements) {
      if (ui.root?.contains(el) || el.getAttribute("aria-disabled") === "true" || el.disabled) continue;
      const labels = [el.getAttribute("aria-label"), el.getAttribute("title")].filter(Boolean);
      const matches = labels.some(label => /^(?:(?:go|scroll|move)\s+(?:to\s+)?(?:the\s+)?)?(?:next(?:\s+(?:reel|video))?|down|következő(?:\s+(?:reel|videó))?|tovább)$/i.test(label.trim()));
      if (!matches || !elementIsVisible(el)) continue;
      el.click();
      return true;
    }
    return false;
  }

  function dispatchKey(key, code, keyCode) {
    const options = { key, code, keyCode, which: keyCode, bubbles: true, cancelable: true, composed: true };
    const target = document.querySelector("main") || document.body || document.documentElement;
    target.dispatchEvent(new KeyboardEvent("keydown", options));
    target.dispatchEvent(new KeyboardEvent("keyup", options));
  }

  function nextKeyboard() {
    dispatchKey("ArrowDown", "ArrowDown", 40);
    return true;
  }

  function findBestScrollContainer(reel) {
    const candidates = [document.scrollingElement];
    let ancestor = reel?.video.parentElement;
    for (let depth = 0; ancestor && depth < 12; depth++, ancestor = ancestor.parentElement) candidates.push(ancestor);

    return candidates
      .filter(el => el instanceof Element && el.scrollHeight > el.clientHeight + 100)
      .map(el => {
        const rect = el.getBoundingClientRect();
        let score = Math.min(rect.height, innerHeight) / 10;
        if (reel?.video && el.contains(reel.video)) score += 100;
        if (el === document.scrollingElement) score += 50;
        if (el.tagName === "MAIN") score += 30;
        return { el, score };
      })
      .sort((a, b) => b.score - a.score)[0]?.el || document.scrollingElement || document.documentElement;
  }

  function nextScroll(reel) {
    const container = findBestScrollContainer(reel);
    if (!container) return false;
    const amount = Math.max(500, innerHeight * 0.92);
    if ([document.documentElement, document.body, document.scrollingElement].includes(container)) {
      window.scrollBy({ top: amount, behavior: "smooth" });
    } else {
      container.scrollBy({ top: amount, behavior: "smooth" });
    }
    return true;
  }

  function nextWheel(reel) {
    const target = findBestScrollContainer(reel) || reel?.video || document.body;
    target.dispatchEvent(new WheelEvent("wheel", {
      deltaY: Math.max(700, innerHeight),
      deltaMode: 0,
      bubbles: true,
      cancelable: true,
      view: window,
    }));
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
    refreshQueueIfStale();
    const current = reel?.code || currentReelCode() || lastActiveCode;
    if (current) markVisitedCode(current);
    const nextCode = pickNextQueuedCode(current);
    if (!nextCode) {
      statusText = queueCodes.length ? "No unvisited Reels in queue" : "Queue empty";
      return false;
    }
    navigateTo(`/reels/${nextCode}/`);
    return true;
  }

  function nextFeedFallback() {
    if (!isDirectReelPage()) return false;
    navigateTo("/reels/");
    return true;
  }

  function navigationMethodsForMode(mode) {
    if (mode === "url") return ["url", ...(cfg.feedFallback ? ["feed"] : [])];
    if (mode === "button") return ["button"];
    if (mode === "feed") return ["feed"];
    return ["button", "url", "scroll", "keyboard", "wheel", ...(cfg.feedFallback ? ["feed"] : [])];
  }

  function executeNavigationMethod(method, reel) {
    if (method === "button") return clickExactNextButton();
    if (method === "url") return nextByPreloadedUrl(reel);
    if (method === "scroll") return nextScroll(reel);
    if (method === "keyboard") return nextKeyboard();
    if (method === "wheel") return nextWheel(reel);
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
        !["url", "feed"].includes(pending.method) || !["end", "long", "manual"].includes(pending.type)) {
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
    retryAfterAt = Date.now() + Math.max(10000, cfg.cooldownMs);
    recordAction(message, "failed", navigation.method);
    clearNavigationState(message);
  }

  function confirmNavigation(reel) {
    if (navigation.type === "manual") incrementStat("manualNext");
    else if (navigation.type === "long" && activeTracker.lastLongCountedId !== navigation.startId) {
      incrementStat("skippedLong");
      activeTracker.lastLongCountedId = navigation.startId;
    } else if (navigation.type === "end" && activeTracker.lastEndCountedId !== navigation.startId) {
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
    const reel = getActiveReel();
    while (navigation.index < navigation.methods.length) {
      const method = navigation.methods[navigation.index++];
      navigation.method = method;
      statusText = `next: ${navigation.reason} via ${method}`;
      recordAction(`Trying next via ${method}`, "attempt", method);
      updateUI();
      const started = executeNavigationMethod(method, reel);
      if (started) {
        if (navigation.state !== "loading") {
          navigation.state = "waiting";
          navigation.deadline = Date.now() + NAVIGATION_WAIT_MS;
        }
        return;
      }
    }
    failNavigation(cfg.nextMode === "url" && !pickNextQueuedCode(reel?.code)
      ? (queueCodes.length ? "No unvisited Reels in queue" : "Queue empty") : "Next unavailable");
  }

  function navigationChanged(reel) {
    if (!reel || reel.video.readyState < 2) return false;
    if (navigation.targetCode && reel.code !== navigation.targetCode) return false;
    if (navigation.startCode && reel.code && navigation.startCode !== reel.code && reel.codeSource === "link") return true;
    if (navigation.startSrc && reel.src === navigation.startSrc) return false;
    if (navigation.startCode && reel.code && navigation.startCode !== reel.code) return true;
    if (navigation.startCode && reel.code === navigation.startCode) return false;
    if (navigation.startSrc && reel.src && navigation.startSrc !== reel.src) return true;
    return false;
  }

  function updateNavigation(reel) {
    if (navigation.state === "watching") return false;
    if (navigationChanged(reel)) {
      const identity = `${reel.code || reel.id}|${reel.src}`;
      if (navigation.candidateId !== identity) {
        navigation.candidateId = identity;
        navigation.candidateSince = Date.now();
      } else if (Date.now() - navigation.candidateSince >= NAVIGATION_STABLE_MS) {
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
      const blocked = automationBlockReason(reel, navigation.type);
      if (blocked || !isReelsPage() || !cfg.enabled) {
        cancelNavigation(blocked || "Automation stopped");
        return true;
      }
      navigation.state = "advancing";
      runNextNavigationAttempt();
    }
    return true;
  }

  function requestAdvance(reason, type, manual = false) {
    if ((!manual && !cfg.enabled) || !isReelsPage() || (document.hidden && (manual || cfg.foregroundOnly))) return false;
    if (navigation.state !== "watching") {
      if (manual) {
        statusText = `already advancing via ${navigation.method || "next"}`;
        updateUI();
      }
      return false;
    }

    const now = Date.now();
    if (!manual && (now - lastActionAt < cfg.cooldownMs || now < retryAfterAt)) return false;
    const reel = getActiveReel();
    if (!reel) return false;
    if (!manual) {
      const blocked = automationBlockReason(reel, type);
      if (blocked) {
        statusText = `paused: ${blocked}`;
        updateUI();
        return false;
      }
    }

    lastActionAt = now;
    persistControls();
    navigation.state = "advancing";
    navigation.methods = navigationMethodsForMode(cfg.nextMode);
    navigation.index = 0;
    navigation.reason = reason;
    navigation.type = type;
    navigation.startId = reel?.id || null;
    navigation.startCode = reel?.code || currentReelCode();
    navigation.startHref = location.href;
    navigation.startVideo = reel?.video || null;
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
    if (!reel) return "Waiting for video";
    const playback = videoPlayback.get(reel.video);
    if (reel.video.seeking || playback?.userSeekUntil > Date.now()) return "Seeking";
    if (cfg.respectPaused && reel.video.paused && !reel.video.ended) return "Video paused";
    if (type === "long" && sessionControl.protectedId === reel.id) return "Watching in full";
    if (!cfg.pauseOnDialogs) return null;
    const active = deepActiveElement();
    if (active && isEditableTarget(active)) return ui.shadow?.contains(active) ? "Editing settings" : "Typing";

    const blockingDialog = [...document.querySelectorAll('[role="dialog"]')]
      .find(dialog => !ui.root?.contains(dialog) && !dialog.contains(reel?.video) && elementIsVisible(dialog));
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
      if (!cfg.enabled || !cfg.nextOnEnd || active?.video !== video) return;
      videoPlayback.get(video).pendingEnd = true;
      requestAdvance("ended event", "end");
    });
    video.addEventListener("seeking", () => {
      const playback = videoPlayback.get(video);
      if (playback.interactionUntil > Date.now() || video.paused) {
        playback.userSeekUntil = Date.now() + 1800;
        playback.pendingEnd = false;
        playback.pendingLoop = false;
        if (endProbe.video === video) resetEndProbe();
        if (navigation.type !== "manual" && navigation.state !== "loading" && navigation.startVideo === video) cancelNavigation("Playback seek cancelled auto-next");
      }
    });
    video.addEventListener("pause", () => {
      if (!video.ended && cfg.respectPaused && videoPlayback.get(video).interactionUntil > Date.now() && navigation.startVideo === video &&
          navigation.type !== "manual" && navigation.state !== "loading") cancelNavigation("Video paused");
    });
    video.addEventListener("emptied", () => {
      if (endProbe.video === video) resetEndProbe();
      Object.assign(videoPlayback.get(video), { pendingEnd: false, pendingLoop: false });
    });
    video.addEventListener("timeupdate", () => {
      if (!cfg.enabled || !cfg.nextOnEnd || currentReel?.video !== video || navigation.state !== "watching" ||
          (cfg.foregroundOnly && document.hidden) || (video.currentSrc || video.src || "") !== currentReel.src) return;
      const reelNow = { ...currentReel, currentTime: video.currentTime, duration: Number.isFinite(video.duration) ? video.duration : null };
      const reason = detectVideoEnd(reelNow);
      if (reason) {
        videoPlayback.get(video).pendingLoop = true;
        requestAdvance(reason, "end");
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
    if (!cfg.nextOnEnd || !reel || reel.duration === null || reel.duration <= 0) return null;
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
    if (!reel || document.hidden || reel.video.readyState < 2) {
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
      cancelNavigation("Left Reels");
      resetEndProbe();
      activeTracker.wasCounting = false;
      pillMiddleText = "not reels";
      statusText = "not reels";
      updateUI();
      return;
    }
    if (!cfg.enabled) {
      activeTracker.wasCounting = false;
      currentReel = cfg.panelOpen || navigation.state !== "watching" ? getActiveReel() : null;
      if (navigation.state !== "watching") updateNavigation(currentReel);
      pillMiddleText = `max ${cfg.maxSeconds}s`;
      statusText = "off";
      updateUI();
      return;
    }

    const reel = getActiveReel();
    currentReel = reel;
    if (document.hidden && cfg.foregroundOnly) {
      activeTracker.wasCounting = false;
      resetEndProbe();
      statusText = "Background tab";
      updateUI();
      return;
    }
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

    const endReason = detectVideoEnd(reel);
    if (endReason) videoPlayback.get(reel.video).pendingLoop = true;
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
      requestAdvance(endReason || "completed playback", "end");
      return;
    }
    if (cfg.skipLong && isLong && reel.currentTime >= cfg.skipAfterSeconds && !isLongSkipExempt(reel)) {
      requestAdvance(`${reel.duration.toFixed(1)}s > ${cfg.maxSeconds}s`, "long");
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
      console.error("[InstagramReeler] Poll failed", err);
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
    group.setAttribute("aria-label", "Next mode");
    ui.nextModeButtons = new Map();
    for (const mode of PUBLIC_NEXT_MODES) {
      const button = element("button", "segment", mode.toUpperCase());
      button.type = "button";
      button.title = {
        url: "Next Reel from the preloaded URL queue",
        auto: "Verified Next control, then URL queue and fallback methods",
        button: "Explicit Next Reel control only",
        feed: "Return to the Reels feed",
      }[mode];
      button.addEventListener("click", () => {
        cancelNavigation("Navigation mode changed");
        cfg.nextMode = mode;
        saveCfg();
      });
      ui.nextModeButtons.set(mode, button);
      group.append(button);
    }
    field.append(element("span", "field-label", "Next mode"), group);
    return field;
  }

  function deepActiveElement() {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    return active;
  }

  function closePanel() {
    cfg.panelOpen = false;
    ui.confirmation.hidden = true;
    saveCfg();
    ui.pill.focus();
  }

  function requestConfirmation(message, callback, label) {
    setText(ui.confirmMessage, message);
    setText(ui.confirmButton.label, label);
    ui.confirmCallback = callback;
    ui.confirmation.hidden = false;
    ui.confirmButton.focus();
  }

  function viewState() {
    const reel = currentReel;
    if (!cfg.enabled) return { kind: "off", label: "Automation off" };
    if (runtimeError) return { kind: "error", label: runtimeError };
    if (!isReelsPage()) return { kind: "off", label: "Outside Reels" };
    if (document.hidden && cfg.foregroundOnly) return { kind: "paused", label: "Background tab" };
    if (sessionControl.pausedUntil > Date.now()) return { kind: "paused", label: "Automation paused" };
    if (navigation.state !== "watching") return { kind: "busy", label: navigation.state === "loading" ? "Loading next Reel" : "Advancing to next Reel" };
    if (!reel) return { kind: "busy", label: "Waiting for video" };
    const blocked = automationBlockReason(reel);
    if (blocked === "Watching in full") return { kind: "protected", label: blocked };
    if (blocked) return { kind: "paused", label: blocked };
    if (navigation.failure && Date.now() < retryAfterAt) return { kind: "warning", label: navigation.failure };
    if (reel.video.readyState < 3 && !reel.video.ended) return { kind: "busy", label: "Buffering" };
    if (cfg.nextMode === "url" && !pickNextQueuedCode(reel.code)) return { kind: "warning", label: queueCodes.length ? "Queue exhausted" : "Queue empty" };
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
      .button.primary:hover:not(:disabled) { background: #218dcc; }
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
      .segments { display: grid; grid-template-columns: repeat(4, minmax(0,1fr)); height: 35px; padding: 3px; border: 1px solid #444b56; border-radius: 6px; background: #111316; }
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
    pill.setAttribute("aria-label", "InstagramReeler settings");
    pill.setAttribute("aria-controls", "ir-panel");
    const pillMode = element("span", "pill-mode");
    const pillProgress = element("span", "pill-progress");
    const pillWatched = element("span");
    const count = element("span", "pill-count");
    count.append(icon("check"), pillWatched);
    pill.append(element("span", "dot"), element("span", "pill-brand", "IG"), pillMode,
      element("span", "separator"), pillProgress, element("span", "separator"), count);
    pill.addEventListener("click", () => {
      cfg.panelOpen = !cfg.panelOpen;
      if (!cfg.panelOpen) ui.confirmation.hidden = true;
      saveCfg();
    });
    const panel = element("div", "panel");
    panel.id = "ir-panel";
    panel.setAttribute("role", "region");
    panel.setAttribute("aria-label", "InstagramReeler");
    const close = makeButton("Close settings", "close", "icon-button");
    close.label.hidden = true;
    close.setAttribute("aria-label", "Close settings");
    close.addEventListener("click", closePanel);
    const header = element("header", "header");
    header.append(element("span", "brand-mark", "IR"), element("span", "brand-name", "InstagramReeler"),
      makeToggle("On", "enabled", true), close);
    const statusBlock = element("div", "status");
    const statusLine = element("div", "status-line");
    const status = element("span", "status-name");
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
    protect.title = "Keep this Reel until it ends, regardless of the duration limit";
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
        ui.confirmation.hidden = true;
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
    ui.views.get("controls").append(
      makeSection("Playback", makeToggle("Next when finished", "nextOnEnd"), makeToggle("Skip long Reels", "skipLong"),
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
        makeToggle("Feed fallback", "feedFallback"),
        makeToggle("Replace history", "urlReplaceHistory"),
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
      ["skippedLong", "Long skipped"], ["autoNextEnd", "Finished next"], ["manualNext", "Manual next"], ["urlNext", "URL next"],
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
    reset.addEventListener("click", () => requestConfirmation("Reset lifetime and session statistics?", resetStats, "Reset"));
    const resetRow = element("div", "section-action");
    resetRow.append(reset);
    ui.views.get("statistics").append(makeSection("Viewing totals", statsTable, resetRow));
    ui.diagnosticValues = new Map();
    const diagnostics = makeSection("Current session");
    for (const [key, label] of [["version", "Version"], ["state", "Navigation"], ["code", "Active Reel"], ["queue", "Queue"], ["nextCode", "Next Reel"]]) {
      const row = element("div", "diagnostic-row");
      const value = element("span", "diagnostic-value");
      row.append(element("span", "diagnostic-key", label), value);
      diagnostics.append(row);
      ui.diagnosticValues.set(key, value);
    }
    const refresh = makeButton("Refresh queue", "refresh");
    refresh.addEventListener("click", () => {
      const before = queueCodes.length;
      extractPreloadedReelCodes(true);
      recordAction("Queue refreshed; " + Math.max(0, queueCodes.length - before) + " new Reels");
      retryAfterAt = 0;
      navigation.failure = null;
      updateUI();
    });
    const clear = makeButton("Clear queue", "trash", "danger");
    clear.addEventListener("click", () => requestConfirmation("Clear this tab's queue and visited history?", clearQueueSession, "Clear"));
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
    cancel.addEventListener("click", () => { confirmation.hidden = true; });
    const confirmButton = makeButton("Confirm", "check", "danger");
    confirmButton.addEventListener("click", () => {
      const callback = ui.confirmCallback;
      confirmation.hidden = true;
      ui.confirmCallback = null;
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
      progress, progressFill, next, protect, pause, pauseSelect, confirmation, confirmMessage, confirmButton,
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
    const reel = currentReel;
    const state = viewState();
    const timedPause = sessionControl.pausedUntil > Date.now();
    const pauseLeft = fmtTime(Math.max(0, sessionControl.pausedUntil - Date.now()));
    const progressText = reel ? Math.floor(reel.video.currentTime) + "/" + (Number.isFinite(reel.video.duration) ? Math.ceil(reel.video.duration) : "?") + "s" : "--";
    setText(ui.pillMode, cfg.enabled ? cfg.nextMode : "off");
    setText(ui.pillProgress, !cfg.enabled ? "Off" : timedPause ? pauseLeft : state.kind === "paused" ? "Paused" : progressText);
    setText(ui.pillWatched, stats.videosWatched);
    ui.pill.dataset.state = state.kind;
    ui.statusBlock.dataset.state = state.kind;
    ui.pill.title = state.label + " · " + stats.videosWatched + " watched total · " + sessionStats.videosWatched + " this session";
    ui.pill.setAttribute("aria-expanded", String(cfg.panelOpen));
    ui.panel.hidden = !cfg.panelOpen;
    if (!cfg.panelOpen) return;
    setText(ui.enabledLabel, cfg.enabled ? "On" : "Off");
    setText(ui.status, state.label);
    setText(ui.statusTime, reel ? progressText.replace("/", " / ") : "");
    setText(ui.statusDetail, timedPause ? "Resumes in " + pauseLeft :
      (reel?.owner ? "@" + reel.owner + " · " : "") + "Limit " + cfg.maxSeconds + "s · " + cfg.nextMode.toUpperCase());
    const ratio = reel && Number.isFinite(reel.video.duration) && reel.video.duration > 0 ? Math.min(1, reel.video.currentTime / reel.video.duration) : 0;
    ui.progressFill.style.width = (ratio * 100).toFixed(1) + "%";
    ui.progress.setAttribute("aria-valuemin", "0");
    ui.progress.setAttribute("aria-valuemax", "100");
    ui.progress.setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
    ui.next.disabled = !reel || !isReelsPage() || navigation.state !== "watching";
    ui.protect.disabled = !reel || !isReelsPage();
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
    for (const key of ["enabled", "nextOnEnd", "skipLong", "foregroundOnly", "respectPaused", "pauseOnDialogs", "countOnlyPlaying", "feedFallback", "urlReplaceHistory", "debug"]) {
      if (ui[key] && active !== ui[key]) ui[key].checked = Boolean(cfg[key]);
    }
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
        queue: queueCodes.length + " total · " + visitedCodes.size + " visited", nextCode: pickNextQueuedCode(reel?.code) || "None" };
      for (const [key, node] of ui.diagnosticValues) setText(node, values[key]);
      drawActivity();
    }
    const available = queueCodes.filter(code => code !== reel?.code && !visitedCodes.has(code)).length;
    setText(ui.queueSummary, available + " queued");
    setText(ui.sessionSummary, sessionStats.videosWatched + " watched this session");
  }

  function handleHotkey(event) {
    const originalTarget = event.composedPath?.()[0] || event.target;
    if (event.key === "Escape" && ui.shadow?.contains(originalTarget)) {
      event.preventDefault();
      event.stopPropagation();
      if (!ui.confirmation.hidden) ui.confirmation.hidden = true;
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
      extractPreloadedReelCodes(true);
      recordAction("Queue refreshed from keyboard");
      statusText = `queue: ${queueCodes.length}`;
      updateUI();
      console.log(`[InstagramReeler v${VERSION}] queue`, [...queueCodes], {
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
    extractPreloadedReelCodes();
    statusText = `ready · queue ${queueCodes.length}`;
    updateUI();
    schedulePoll(true);
  }

  restoreQueueSession();
  restorePendingNavigation();
  installNetworkQueueHarvesting();
  window.addEventListener("keydown", handleHotkey, true);
  window.addEventListener("pointerdown", notePlaybackInteraction, true);
  window.addEventListener("pointerup", notePlaybackInteraction, true);
  window.addEventListener("keydown", notePlaybackInteraction, true);
  document.addEventListener("visibilitychange", () => {
    lastTickAt = Date.now();
    activeTracker.wasCounting = false;
    resetEndProbe();
    if (document.hidden) {
      cancelInspections();
      if (navigation.state !== "loading") cancelNavigation("Background tab");
      saveStats(true);
    }
    if (appStarted) schedulePoll(true);
    updateUI();
  });
  window.addEventListener("pagehide", () => {
    cancelInspections();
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
