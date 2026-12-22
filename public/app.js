import { verifyGeminiKey, translateChatImage, translateReplyText } from "./gemini.js";

// Calibrated for MapleStory Classic 16:9 UI Size = Ideal Ratio.
const PRESETS = {
  default16x9: { x0: 0.188, y0: 0.773, x1: 0.618, y1: 0.906 },
  tall16x9: { x0: 0.188, y0: 0.655, x1: 0.618, y1: 0.906 },
};

function safeStorageGet(key, fallback = "") {
  try {
    const val = localStorage.getItem(key);
    return val === null ? fallback : val;
  } catch {
    return fallback;
  }
}

function safeStorageSet(key, val) {
  try {
    localStorage.setItem(key, val);
  } catch {}
}

function safeStorageRemove(key) {
  try {
    localStorage.removeItem(key);
  } catch {}
}

const STORAGE_KEYS = {
  crop: "mc_translator_crop_v1",
  apiKey: "mc_translator_api_key_v1",
  pollMs: "mc_translator_poll_ms_v1",
  introSeen: "mc_translator_intro_seen_v1",
  myLang: "mc_translator_my_lang_v1",
  alsoEnglish: "mc_translator_also_en_v1",
  replyHistory: "mc_translator_reply_history_v1",
};

const MAX_REPLY_HISTORY = 8;

const DIFF_W = 96;
const DIFF_H = 32;

const state = {
  stream: null,
  streamOwnerWin: null, // Tracks whether the stream was requested from opener or PiP
  staticImage: null,
  activeTestSet: null,
  tempCrop: null,
  captureGen: 0,
  abortController: null,
  captureMode: "paused", // "paused" | "live" | "auto"
  live: false, // true when captureMode === "auto"
  retrying: false,
  inFlight: false,
  ocrInFlight: false,
  ocrWorker: null,
  ocrLoadPromise: null,
  timerId: null,
  backoffTimerId: null,
  hiddenAutoTimerId: null,
  previewLoopGen: 0,
  crop: loadCrop(),
  draftCrop: null,
  pollMs: Number(safeStorageGet(STORAGE_KEYS.pollMs, "700")) || 700,
  myLang: safeStorageGet(STORAGE_KEYS.myLang, "EN") || "EN",
  alsoEnglish: safeStorageGet(STORAGE_KEYS.alsoEnglish, "0") === "1",
  customApiKey: safeStorageGet(STORAGE_KEYS.apiKey, ""),
  hasServerKey: false,
  activeTab: "all",
  showOriginal: true,
  showNotices: false,
  messages: [],
  seenIndex: new Map(),
  dismissedKeys: new Set(),
  lastDiffSnap: null, // { grid: Uint8Array, totalPlayerPx: number }
  lastScanAt: 0,
  scanCount: 0,
  backoffCount: 0,
  parseErrorCount: 0,
  pendingRelabel: false,
  keyVerifyGen: 0,
  pipWindow: null,
  pipEls: null,
  lastDetectedLang: "ZH-Pinyin",
  replyGen: 0,
  replyInFlight: false,
  replyHistory: loadReplyHistory(),
};

const el = {
  keyStatusBadge: document.getElementById("keyStatusBadge"),
  captureBtn: document.getElementById("captureBtn"),
  captureBtnLabel: document.getElementById("captureBtnLabel"),
  modeSwitch: document.getElementById("modeSwitch"),
  scanOnceBtn: document.getElementById("scanOnceBtn"),
  scanOnceLabel: document.getElementById("scanOnceLabel"),
  ocrReadBtn: document.getElementById("ocrReadBtn"),
  ocrReadLabel: document.getElementById("ocrReadLabel"),
  stopCaptureBtn: document.getElementById("stopCaptureBtn"),
  pipBtn: document.getElementById("pipBtn"),
  pipBtnLabel: document.getElementById("pipBtnLabel"),
  drawerBtn: document.getElementById("drawerBtn"),
  settingsDrawer: document.getElementById("settingsDrawer"),
  closeSettingsBtn: document.getElementById("closeSettingsBtn"),
  openPrivacyBtn: document.getElementById("openPrivacyBtn"),
  privacyModal: document.getElementById("privacyModal"),
  closePrivacyBtn: document.getElementById("closePrivacyBtn"),
  introBanner: document.getElementById("introBanner"),
  dismissIntroBtn: document.getElementById("dismissIntroBtn"),
  reopenIntroBtn: document.getElementById("reopenIntroBtn"),
  chatShell: document.getElementById("chatShell"),
  liveStatePill: document.getElementById("liveStatePill"),
  chatLog: document.getElementById("chatLog"),
  emptyState: document.getElementById("emptyState"),
  emptyMsg: document.getElementById("emptyMsg"),
  statusText: document.getElementById("statusText"),
  metricsText: document.getElementById("metricsText"),
  myLangSelect: document.getElementById("myLangSelect"),
  pipCaptureBtn: document.getElementById("pipCaptureBtn"),
  pipModeSwitch: document.getElementById("pipModeSwitch"),
  pipScanOnceBtn: document.getElementById("pipScanOnceBtn"),
  pipOcrReadBtn: document.getElementById("pipOcrReadBtn"),
  pipStopBtn: document.getElementById("pipStopBtn"),
  autoBanner: document.getElementById("autoBanner"),
  pauseAutoBannerBtn: document.getElementById("pauseAutoBannerBtn"),
  livePreviewWrap: document.getElementById("livePreviewWrap"),
  livePreviewBtn: document.getElementById("livePreviewBtn"),
  livePreviewCanvas: document.getElementById("livePreviewCanvas"),
  livePreviewBadge: document.getElementById("livePreviewBadge"),
  livePreviewMetaText: document.getElementById("livePreviewMetaText"),
  adjustCropInlineBtn: document.getElementById("adjustCropInlineBtn"),
  showNoticesChk: document.getElementById("showNoticesChk"),
  alsoEnglishChk: document.getElementById("alsoEnglishChk"),
  clearChatBtn: document.getElementById("clearChatBtn"),
  previewWrap: document.getElementById("previewWrap"),
  previewCanvas: document.getElementById("previewCanvas"),
  cropRect: document.getElementById("cropRect"),
  cropPreviewCanvas: document.getElementById("cropPreviewCanvas"),
  presetDefaultBtn: document.getElementById("presetDefaultBtn"),
  presetTallBtn: document.getElementById("presetTallBtn"),
  testImageInput: document.getElementById("testImageInput"),
  pollIntervalSelect: document.getElementById("pollIntervalSelect"),
  apiKeyInput: document.getElementById("apiKeyInput"),
  saveKeyBtn: document.getElementById("saveKeyBtn"),
  clearKeyBtn: document.getElementById("clearKeyBtn"),
  keyFeedback: document.getElementById("keyFeedback"),
  replyLangSelect: document.getElementById("replyLangSelect"),
  replyInput: document.getElementById("replyInput"),
  replyBtn: document.getElementById("replyBtn"),
  replyOutputRow: document.getElementById("replyOutputRow"),
  replyHistoryList: document.getElementById("replyHistoryList"),
  video: document.getElementById("captureVideo"),
  workCanvas: document.getElementById("workCanvas"),
  stickToBottom: true,
  isPip: false,
};

function loadReplyHistory() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.replyHistory);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x) => x && typeof x.pasteText === "string" && x.pasteText.trim())
      .slice(0, MAX_REPLY_HISTORY);
  } catch {
    return [];
  }
}

function saveReplyHistory() {
  try {
    localStorage.setItem(STORAGE_KEYS.replyHistory, JSON.stringify(state.replyHistory.slice(0, MAX_REPLY_HISTORY)));
  } catch {}
}

function loadCrop() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.crop);
    if (!raw) return { ...PRESETS.default16x9 };
    const parsed = JSON.parse(raw);
    if (
      typeof parsed.x0 === "number" &&
      typeof parsed.y0 === "number" &&
      typeof parsed.x1 === "number" &&
      typeof parsed.y1 === "number" &&
      parsed.x1 > parsed.x0 + 0.05 &&
      parsed.y1 > parsed.y0 + 0.03
    ) {
      return parsed;
    }
  } catch {
    // ignore
  }
  return { ...PRESETS.default16x9 };
}

function getActiveCrop() {
  return state.tempCrop || state.crop;
}

function saveCrop() {
  state.tempCrop = null;
  safeStorageSet(STORAGE_KEYS.crop, JSON.stringify(state.crop));
  updateCropOverlay();
  renderCroppedPreview();
  renderLivePreview();
}

function hasSource() {
  return Boolean(
    (state.stream && el.video.videoWidth > 0) ||
      (state.staticImage && state.staticImage.naturalWidth > 0)
  );
}

function getSourceDimensions() {
  if (state.stream && el.video.videoWidth > 0) {
    return { source: el.video, width: el.video.videoWidth, height: el.video.videoHeight };
  }
  if (state.staticImage && state.staticImage.naturalWidth > 0) {
    return {
      source: state.staticImage,
      width: state.staticImage.naturalWidth,
      height: state.staticImage.naturalHeight,
    };
  }
  return null;
}

function getAllShells() {
  return state.pipEls ? [el, state.pipEls] : [el];
}

function setStatus(text, isError = false) {
  const showInline = Boolean(isError && text);
  for (const s of getAllShells()) {
    s.statusText.textContent = showInline ? `· ${text}` : "";
    s.statusText.classList.toggle("hidden", !showInline);
    s.statusText.classList.toggle("error", isError);
    pinToBottomIfSticky(s);
  }
}

function updateEmptyMessage(shellRefs) {
  if (!shellRefs.emptyMsg) return;
  if (state.activeTab === "translated" && state.messages.length > 0) {
    shellRefs.emptyMsg.textContent = "No translated messages yet.";
  } else if (state.stream && state.captureMode === "auto") {
    shellRefs.emptyMsg.textContent = "Auto ON — waiting for new player chat…";
  } else if (state.stream && state.captureMode === "paused") {
    shellRefs.emptyMsg.textContent = "Paused — window connected, no scanning. Switch to Live or Auto.";
  } else if (state.stream) {
    shellRefs.emptyMsg.textContent = shellRefs.isPip
      ? "Live preview (0 API calls) — click the preview or Scan to translate."
      : "Live preview (0 API calls) — click the preview or Scan Chat to translate.";
  } else if (state.staticImage) {
    shellRefs.emptyMsg.textContent = shellRefs.isPip
      ? "Test screenshot loaded — click the preview or Scan."
      : "Test screenshot loaded — click the preview or Scan Chat.";
  } else {
    shellRefs.emptyMsg.textContent = shellRefs.isPip
      ? "Click Watch to pick MapleStory Classic (Windowed or Borderless)."
      : "Click Watch Window to pick MapleStory Classic (Windowed or Borderless).";
  }
}

function updateControlsUI() {
  const ready = hasSource();
  const watching = Boolean(state.stream);
  const isPaused = watching && state.captureMode === "paused";
  const canScan = ready && !isPaused;

  // Topbar: Watch Window when disconnected; Scan Chat + [Paused|Live|Auto] + Stop Sharing when connected
  el.captureBtn.classList.toggle("hidden", watching);
  el.scanOnceBtn.classList.toggle("hidden", !ready);
  el.ocrReadBtn?.classList.toggle("hidden", !ready);
  el.modeSwitch?.classList.toggle("hidden", !watching);
  el.stopCaptureBtn.classList.toggle("hidden", !watching);

  el.scanOnceBtn.disabled = !canScan;
  el.scanOnceBtn.setAttribute("aria-disabled", String(!canScan || state.inFlight));
  el.scanOnceBtn.setAttribute("aria-busy", String(state.inFlight));
  if (el.scanOnceLabel) {
    el.scanOnceLabel.textContent = state.inFlight ? "Scanning…" : "Scan Chat";
  }
  if (el.ocrReadBtn) {
    el.ocrReadBtn.disabled = !canScan;
    el.ocrReadBtn.setAttribute("aria-disabled", String(!canScan || state.ocrInFlight));
    el.ocrReadBtn.setAttribute("aria-busy", String(state.ocrInFlight));
  }
  if (el.ocrReadLabel) {
    el.ocrReadLabel.textContent = state.ocrInFlight ? "Reading…" : "Read Text";
  }
  el.modeSwitch?.querySelectorAll("[data-mode]").forEach((btn) => {
    const active = watching && btn.dataset.mode === state.captureMode;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });

  const visualState = state.retrying
    ? "retrying"
    : watching
      ? state.captureMode === "auto"
        ? "live"
        : state.captureMode === "paused"
          ? "paused"
          : "ready"
      : state.staticImage
        ? "test"
        : "off";
  const pillText =
    visualState === "retrying"
      ? "RETRYING"
      : visualState === "live"
        ? "AUTO"
        : visualState === "paused"
          ? "PAUSED"
          : visualState === "ready"
            ? "LIVE"
            : visualState === "test"
              ? "TEST"
              : "OFF";
  const metricsStr = `${state.scanCount} scan${state.scanCount === 1 ? "" : "s"}`;

  for (const s of getAllShells()) {
    s.chatShell.classList.remove("state-off", "state-ready", "state-paused", "state-live", "state-retrying", "state-test");
    s.chatShell.classList.add(`state-${visualState}`);
    if (s.liveStatePill) {
      s.liveStatePill.className = `live-state-pill ${visualState}${state.inFlight ? " busy" : ""}`;
      const lbl = s.liveStatePill.querySelector(".pill-label");
      if (lbl) lbl.textContent = pillText;
    }
    s.pipCaptureBtn.classList.toggle("hidden", watching);
    s.pipScanOnceBtn.classList.toggle("hidden", !ready);
    s.pipOcrReadBtn?.classList.toggle("hidden", !ready);
    s.pipModeSwitch?.classList.toggle("hidden", !watching);
    s.pipStopBtn.classList.toggle("hidden", !watching);

    s.pipScanOnceBtn.disabled = !canScan;
    s.pipScanOnceBtn.setAttribute("aria-disabled", String(!canScan || state.inFlight));
    s.pipScanOnceBtn.setAttribute("aria-busy", String(state.inFlight));
    s.pipScanOnceBtn.textContent = state.inFlight ? "…" : "Scan";
    if (s.pipOcrReadBtn) {
      s.pipOcrReadBtn.disabled = !canScan;
      s.pipOcrReadBtn.setAttribute("aria-disabled", String(!canScan || state.ocrInFlight));
      s.pipOcrReadBtn.setAttribute("aria-busy", String(state.ocrInFlight));
      s.pipOcrReadBtn.textContent = state.ocrInFlight ? "…" : "Text";
    }
    s.pipModeSwitch?.querySelectorAll("[data-mode]").forEach((btn) => {
      const active = watching && btn.dataset.mode === state.captureMode;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    });

    if (s.autoBanner) {
      s.autoBanner.classList.toggle("hidden", !(watching && state.captureMode === "auto"));
    }
    if (s.livePreviewWrap) {
      s.livePreviewWrap.classList.toggle("hidden", !ready);
    }
    if (s.livePreviewBtn) {
      s.livePreviewBtn.disabled = !canScan;
      s.livePreviewBtn.setAttribute("aria-disabled", String(!canScan || state.inFlight));
      s.livePreviewBtn.setAttribute("aria-busy", String(state.inFlight));
      s.livePreviewBtn.setAttribute(
        "aria-label",
        isPaused
          ? "Preview paused"
          : state.inFlight
            ? "Scanning chat box…"
            : "Click to scan chat box"
      );
      s.livePreviewBtn.classList.toggle("scanning", state.inFlight);
    }
    if (s.livePreviewBadge) {
      s.livePreviewBadge.textContent = isPaused
        ? "Paused"
        : state.inFlight
          ? "Scanning…"
          : "Click to scan";
    }
    if (s.livePreviewMetaText) {
      s.livePreviewMetaText.textContent = isPaused
        ? "Paused · window connected, 0 API calls"
        : state.captureMode === "auto"
          ? "Live preview · Auto-translating new player chat"
          : "Live preview · 0 API calls until you scan";
    }

    s.metricsText.textContent = metricsStr;
    updateEmptyMessage(s);
  }
}

function isSettingsOpen() {
  return Boolean(el.settingsDrawer.open);
}

function closeSettings() {
  if (el.settingsDrawer.open) el.settingsDrawer.close();
  el.drawerBtn.setAttribute("aria-expanded", "false");
}

function openSettingsTab(tabName) {
  if (!el.settingsDrawer.open) {
    el.settingsDrawer.showModal();
  }
  el.drawerBtn.setAttribute("aria-expanded", "true");
  document.querySelectorAll(".drawer-tab").forEach((btn) => {
    const active = btn.dataset.dtab === tabName;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  document.querySelectorAll(".drawer-pane").forEach((pane) => {
    pane.classList.toggle("hidden", pane.id !== `pane-${tabName}`);
  });
  if (tabName === "crop") {
    updateCropOverlay();
    drawPreviewFrame();
  }
}

function updateKeyBadge() {
  // Never clutter the title with a "Your key" pill; only show when action is needed
  if (state.customApiKey) {
    el.keyStatusBadge.className = "key-pill hidden";
    el.clearKeyBtn.classList.remove("hidden");
  } else {
    el.keyStatusBadge.textContent = "Add API Key";
    el.keyStatusBadge.className = "key-pill warn";
    el.clearKeyBtn.classList.add("hidden");
  }
}

function setKeyFeedback(text, kind = "") {
  el.keyFeedback.textContent = text;
  el.keyFeedback.className = kind ? `key-feedback ${kind}` : "key-feedback";
}

// --- Screen capture (Window/Screen only; rejects browser tabs) ---
function waitForVideoReady(videoEl) {
  if (videoEl.videoWidth > 0) return Promise.resolve();
  return new Promise((resolve) => {
    const onReady = () => {
      videoEl.removeEventListener("loadedmetadata", onReady);
      videoEl.removeEventListener("resize", onReady);
      resolve();
    };
    videoEl.addEventListener("loadedmetadata", onReady);
    videoEl.addEventListener("resize", onReady);
    setTimeout(onReady, 2000);
  });
}

async function startCapture(evt) {
  const callerWin = evt?.view || window;
  const mediaDevices = callerWin.navigator?.mediaDevices || navigator.mediaDevices;
  if (!mediaDevices?.getDisplayMedia) {
    setStatus("Screen capture requires Chrome, Edge, or Brave desktop.", true);
    return;
  }

  let stream;
  try {
    stream = await mediaDevices.getDisplayMedia({
      video: {
        displaySurface: "window",
        frameRate: { ideal: 30, max: 60 },
        cursor: "never",
      },
      audio: false,
      preferCurrentTab: false,
      selfBrowserSurface: "exclude",
      surfaceSwitching: "exclude",
      monitorTypeSurfaces: "include",
    });
  } catch (err) {
    if (err.name === "NotAllowedError") {
      setStatus("Window selection cancelled or blocked by browser.", false);
    } else {
      setStatus(`Capture error: ${err.message}`, true);
    }
    return;
  }

  const [track] = stream.getVideoTracks();
  const surface = track.getSettings?.().displaySurface;
  if (surface === "browser") {
    stream.getTracks().forEach((t) => t.stop());
    setStatus("Please select your MapleStory PC Window or Screen (not a browser tab).", true);
    return;
  }

  const hadPriorSource = Boolean(state.activeTestSet || state.staticImage);
  stopCapture();
  state.staticImage = null;
  state.activeTestSet = null;
  state.tempCrop = null;
  if (hadPriorSource) {
    state.messages = [];
    state.seenIndex.clear();
    state.dismissedKeys.clear();
    state.lastDetectedLang = state.myLang !== "EN" ? "EN" : "ZH-Pinyin";
    updateAutoOptionLabel();
    renderChat();
  }
  state.stream = stream;
  state.streamOwnerWin = callerWin;
  state.lastDiffSnap = null;

  track.addEventListener("ended", () => {
    stopCapture();
    setStatus("Stopped sharing");
  });

  try {
    el.video.srcObject = stream;
    await el.video.play();
    await waitForVideoReady(el.video);
  } catch (err) {
    stream.getTracks().forEach((t) => t.stop());
    if (state.stream === stream) {
      state.stream = null;
      el.video.srcObject = null;
    }
    setStatus(`Could not start video preview: ${err.message}`, true);
    updateControlsUI();
    return;
  }

  if (state.stream !== stream) return;
  setCaptureMode("live");
}

function stopCapture() {
  state.captureGen++;
  state.previewLoopGen++;
  if (state.abortController) {
    state.abortController.abort();
    state.abortController = null;
  }
  state.inFlight = false;
  state.retrying = false;
  state.captureMode = "paused";
  state.live = false;
  if (state.timerId) {
    clearInterval(state.timerId);
    state.timerId = null;
  }
  if (state.backoffTimerId) {
    clearTimeout(state.backoffTimerId);
    state.backoffTimerId = null;
  }
  if (state.hiddenAutoTimerId) {
    clearTimeout(state.hiddenAutoTimerId);
    state.hiddenAutoTimerId = null;
  }
  if (state.stream) {
    state.stream.getTracks().forEach((t) => t.stop());
    state.stream = null;
  }
  state.streamOwnerWin = null;
  el.video.srcObject = null;
  clearLivePreview();
  updateControlsUI();
}

function setCaptureMode(mode) {
  if (!state.stream) {
    state.captureMode = "paused";
    state.live = false;
    updateControlsUI();
    return;
  }
  const next = mode === "paused" || mode === "auto" ? mode : "live";
  state.captureMode = next;
  state.live = next === "auto";
  state.retrying = false;
  if (state.timerId) {
    clearInterval(state.timerId);
    state.timerId = null;
  }
  if (state.backoffTimerId) {
    clearTimeout(state.backoffTimerId);
    state.backoffTimerId = null;
  }
  if (state.hiddenAutoTimerId) {
    clearTimeout(state.hiddenAutoTimerId);
    state.hiddenAutoTimerId = null;
  }

  if (next === "paused") {
    state.previewLoopGen++;
    setStatus("Paused — window connected, 0 API calls");
  } else if (next === "live") {
    setStatus("Live preview — click Scan Chat to translate");
    renderLivePreview();
    startPreviewLoop();
  } else if (next === "auto") {
    setStatus("Auto ON — watching player chat");
    renderLivePreview();
    startPreviewLoop();
    scanFrame({ force: true, allowUpdate: state.pendingRelabel });
    if (state.live) {
      state.timerId = setInterval(() => scanFrame({ force: false }), state.pollMs);
    }
  }
  updateControlsUI();
}

function setLive(on) {
  setCaptureMode(on ? "auto" : "live");
}

// --- Full-resolution color-aware pixel diff (max-pooled to 96x32 so 1-2px text never washes out) ---
function drawCroppedToCanvas(targetCanvas, maxWidth = 760, { readback = true, cropOverride = null } = {}) {
  const src = getSourceDimensions();
  if (!src || !targetCanvas) return false;
  const crop = cropOverride || getActiveCrop();

  const sx = Math.round(crop.x0 * src.width);
  const sy = Math.round(crop.y0 * src.height);
  const sw = Math.max(16, Math.round((crop.x1 - crop.x0) * src.width));
  const sh = Math.max(16, Math.round((crop.y1 - crop.y0) * src.height));

  const scale = sw > maxWidth ? maxWidth / sw : 1;
  const nextW = Math.max(16, Math.round(sw * scale));
  const nextH = Math.max(16, Math.round(sh * scale));
  if (targetCanvas.width !== nextW || targetCanvas.height !== nextH) {
    targetCanvas.width = nextW;
    targetCanvas.height = nextH;
  }

  const ctx = readback
    ? targetCanvas.getContext("2d", { willReadFrequently: true })
    : targetCanvas.getContext("2d");
  if (!ctx) return false;
  ctx.clearRect(0, 0, targetCanvas.width, targetCanvas.height);
  ctx.drawImage(src.source, sx, sy, sw, sh, 0, 0, targetCanvas.width, targetCanvas.height);
  return true;
}

function renderLivePreview({ useDraft = false } = {}) {
  if (!hasSource()) return;
  const d = state.draftCrop;
  const validDraft = d && d.x1 - d.x0 >= 0.05 && d.y1 - d.y0 >= 0.03 ? d : null;
  const cropOverride = useDraft && validDraft ? validDraft : null;
  const drewMain = drawCroppedToCanvas(el.livePreviewCanvas, 1024, {
    readback: false,
    cropOverride,
  });
  if (!drewMain) return;
  const pipCanvas = state.pipEls?.livePreviewCanvas;
  if (pipCanvas && state.pipWindow && !state.pipWindow.closed) {
    if (pipCanvas.width !== el.livePreviewCanvas.width || pipCanvas.height !== el.livePreviewCanvas.height) {
      pipCanvas.width = el.livePreviewCanvas.width;
      pipCanvas.height = el.livePreviewCanvas.height;
    }
    const pctx = pipCanvas.getContext("2d");
    if (pctx) {
      pctx.clearRect(0, 0, pipCanvas.width, pipCanvas.height);
      pctx.drawImage(el.livePreviewCanvas, 0, 0);
    }
  }
}

function clearLivePreview() {
  for (const s of getAllShells()) {
    const c = s.livePreviewCanvas;
    if (!c) continue;
    const ctx = c.getContext("2d");
    if (ctx) ctx.clearRect(0, 0, c.width, c.height);
  }
}

/**
 * Classifies a bright pixel at full workCanvas resolution (no bilinear washout):
 *   0 = dim background / translucent scenery
 *   1 = player chat ink (white, orange buddy, purple party, lavender guild #e1acfe, green whisper)
 *   2 = yellow [Notice] (255, 255, 0)
 *   3 = salmon system message (255, 175, 175)
 */
function classifyMaplePixel(r, g, b) {
  const mx = Math.max(r, g, b);
  if (mx < 165) return 0;
  const mn = Math.min(r, g, b);
  const chroma = mx - mn;

  // White normal chat
  if (mn >= 180 && chroma <= 45) return 1;

  // Yellow [Notice]
  if (r >= 180 && g >= 180 && b <= 105 && Math.abs(r - g) <= 45) return 2;

  // Green whisper
  if (g >= 180 && r <= 105 && b <= 105) return 1;

  // Orange buddy
  if (r >= 180 && g >= 95 && g <= 195 && b <= 90) return 1;

  // Purple party (255, 153, 204) & lavender guild (225, 172, 254)
  if (r >= 160 && b >= 155 && g >= 95 && g <= 200 && b - g >= 20) return 1;

  // Salmon system message (255, 175, 175)
  if (r >= 180 && g >= 125 && b >= 125 && Math.abs(g - b) <= 24 && r - g >= 35) return 3;

  return 0;
}

function captureDiffSnapshot() {
  const w = el.workCanvas.width;
  const h = el.workCanvas.height;
  const ctx = el.workCanvas.getContext("2d", { willReadFrequently: true });
  const rgba = ctx.getImageData(0, 0, w, h).data;

  // Max-pool player ink into a 96x32 grid + track per-row player/system counts at full height
  const grid = new Uint8Array(DIFF_W * DIFF_H);
  const playerRowCounts = new Uint16Array(h);
  const sysRowCounts = new Uint16Array(h);
  let totalPlayerPx = 0;

  for (let y = 0; y < h; y++) {
    const gy = Math.min(DIFF_H - 1, Math.floor((y * DIFF_H) / h));
    const rowOff = y * w * 4;
    for (let x = 0; x < w; x++) {
      const i = rowOff + x * 4;
      const cls = classifyMaplePixel(rgba[i], rgba[i + 1], rgba[i + 2]);
      if (cls === 0) continue;

      const isPlayer = cls === 1 || (cls === 2 && state.showNotices);
      if (isPlayer) {
        totalPlayerPx++;
        playerRowCounts[y]++;
        const gx = Math.min(DIFF_W - 1, Math.floor((x * DIFF_W) / w));
        grid[gy * DIFF_W + gx] = 1;
      } else {
        sysRowCounts[y]++;
      }
    }
  }

  // Find the exact bottom-most text row band separated by blank gaps (works for both Default & Tall crops)
  let bandEnd = -1;
  for (let y = h - 1; y >= 0; y--) {
    if (playerRowCounts[y] + sysRowCounts[y] >= 4) {
      bandEnd = y;
      break;
    }
  }

  let newestIsSystemOnly = false;
  if (bandEnd >= 0) {
    let bandStart = bandEnd;
    let emptyRun = 0;
    for (let y = bandEnd - 1; y >= Math.max(0, bandEnd - 24); y--) {
      if (playerRowCounts[y] + sysRowCounts[y] < 3) {
        emptyRun++;
        if (emptyRun >= 2) break;
      } else {
        emptyRun = 0;
        bandStart = y;
      }
    }
    let bandPlayer = 0;
    let bandSys = 0;
    for (let y = bandStart; y <= bandEnd; y++) {
      bandPlayer += playerRowCounts[y];
      bandSys += sysRowCounts[y];
    }
    if (bandSys >= 20 && bandPlayer <= Math.floor(bandSys * 0.12)) {
      newestIsSystemOnly = true;
    }
  }

  // Build a horizontal signature (48 buckets) of the newest (bottom-most) PLAYER text row.
  // Even when a full chat box scrolls upward on a yellow/salmon notice, the newest player row
  // stays identical — whereas if a new player message also arrived, its signature changes!
  const SIG_W = 48;
  const newestPlayerRowSig = new Uint8Array(SIG_W);
  let pBandEnd = -1;
  for (let y = h - 1; y >= 0; y--) {
    if (playerRowCounts[y] >= 4) {
      pBandEnd = y;
      break;
    }
  }
  if (pBandEnd >= 0) {
    let pBandStart = pBandEnd;
    let emptyRun = 0;
    for (let y = pBandEnd - 1; y >= Math.max(0, pBandEnd - 22); y--) {
      if (playerRowCounts[y] < 3) {
        emptyRun++;
        if (emptyRun >= 2) break;
      } else {
        emptyRun = 0;
        pBandStart = y;
      }
    }
    for (let y = pBandStart; y <= pBandEnd; y++) {
      const rowOff = y * w * 4;
      for (let x = 0; x < w; x++) {
        const i = rowOff + x * 4;
        const cls = classifyMaplePixel(rgba[i], rgba[i + 1], rgba[i + 2]);
        if (cls === 1 || (cls === 2 && state.showNotices)) {
          const bx = Math.min(SIG_W - 1, Math.floor((x * SIG_W) / w));
          newestPlayerRowSig[bx] = 1;
        }
      }
    }
  }

  return { grid, totalPlayerPx, newestIsSystemOnly, newestPlayerRowSig };
}

function sameNewestPlayerRow(prevSig, currSig) {
  if (!prevSig || !currSig || prevSig.length !== currSig.length) return false;
  let union = 0;
  let same = 0;
  for (let i = 0; i < currSig.length; i++) {
    if (prevSig[i] || currSig[i]) {
      union++;
      if (prevSig[i] === currSig[i]) same++;
    }
  }
  if (union === 0) return true;
  return same / union >= 0.9;
}

function hasPixelsChanged(currSnap) {
  if (!state.lastDiffSnap || state.lastDiffSnap.grid.length !== currSnap.grid.length) {
    return true;
  }
  let changedCells = 0;
  const prev = state.lastDiffSnap.grid;
  const curr = currSnap.grid;
  for (let i = 0; i < curr.length; i++) {
    if (prev[i] !== curr[i]) changedCells++;
  }
  // Even a very short message ("ty", "hs") lights up >= 3 cells in the max-pooled 96x32 grid
  return changedCells >= 3;
}

function encodeCrispImage(canvas) {
  const webp = canvas.toDataURL("image/webp", 0.82);
  if (webp.startsWith("data:image/webp")) return webp;
  return canvas.toDataURL("image/jpeg", 0.85);
}

function scheduleLiveBackoff(gen, statusPrefix, isRateLimit = false) {
  if (state.timerId) {
    clearInterval(state.timerId);
    state.timerId = null;
  }
  if (state.backoffTimerId) {
    clearTimeout(state.backoffTimerId);
    state.backoffTimerId = null;
  }
  state.retrying = true;
  const baseMs = isRateLimit ? 8000 : 6000;
  const expMs = Math.min(60_000, baseMs * Math.pow(2, Math.min(state.backoffCount, 3)));
  const waitMs = Math.round(expMs + Math.random() * 1500);
  state.backoffCount++;
  setStatus(`${statusPrefix} — retrying in ${Math.round(waitMs / 1000)}s…`, true);
  updateControlsUI();
  state.backoffTimerId = setTimeout(() => {
    state.backoffTimerId = null;
    state.retrying = false;
    if (state.live && gen === state.captureGen) {
      if (state.timerId) clearInterval(state.timerId);
      state.timerId = setInterval(() => scanFrame({ force: false }), state.pollMs);
      scanFrame({ force: false });
    }
    updateControlsUI();
  }, waitMs);
}

const MIN_LIVE_SCAN_GAP_MS = 4000;

async function scanFrame({ force = false, allowUpdate = false } = {}) {
  if (state.stream) {
    const track = state.stream.getVideoTracks()[0];
    if (!track || track.readyState === "ended") {
      stopCapture();
      setStatus("Stopped sharing");
      return;
    }
  }
  if (!hasSource() || state.inFlight) return;
  if (state.stream && state.captureMode === "paused") return;
  if (!force && !state.live) return;
  if (!force && Date.now() - state.lastScanAt < MIN_LIVE_SCAN_GAP_MS) return;
  if (!state.customApiKey) {
    setLive(false);
    openSettingsTab("apikey");
    setStatus("Add your Gemini API key in Settings → API Key & Guide", true);
    return;
  }

  if (!drawCroppedToCanvas(el.workCanvas, 680)) return;
  const currSnap = captureDiffSnapshot();
  if (!force) {
    if (!hasPixelsChanged(currSnap)) return;
    // Only skip a system/notice-only update when the newest PLAYER text row is unchanged
    // (works even when the chat box is 100% full and old lines scroll off!)
    if (
      currSnap.newestIsSystemOnly &&
      sameNewestPlayerRow(state.lastDiffSnap?.newestPlayerRowSig, currSnap.newestPlayerRowSig)
    ) {
      state.lastDiffSnap = currSnap;
      return;
    }
  }

  const gen = state.captureGen;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort("timeout"), 20_000);
  state.abortController = controller;
  state.inFlight = true;
  state.retrying = false;
  state.lastScanAt = Date.now();
  updateControlsUI();
  renderCroppedPreview();
  setStatus("Translating…");

  try {
    const image = encodeCrispImage(el.workCanvas);
    const recentLines = state.messages
      .filter((m) => !m.isOcr)
      .slice(-5)
      .map((m) => `${m.sender ? m.sender + ": " : ""}${m.original}${m.translation ? " => " + m.translation : ""}`);

    const data = await translateChatImage({
      apiKey: state.customApiKey,
      image,
      targetLang: state.myLang,
      alsoEnglish: state.alsoEnglish,
      recentLines,
      signal: controller.signal,
    });

    if (gen !== state.captureGen) return;

    if (!data.ok) {
      if (data.code === "NO_API_KEY" || data.code === "INVALID_KEY" || data.status === 401) {
        setLive(false);
        openSettingsTab("apikey");
        setStatus(data.error || "API key invalid or missing.", true);
        return;
      }
      if (data.code === "PARSE_ERROR" || data.code === "BLOCKED") {
        state.parseErrorCount++;
        if (state.parseErrorCount >= 2) {
          // Avoid looping forever on an unparseable/blocked frame
          state.lastDiffSnap = currSnap;
          state.parseErrorCount = 0;
        }
      }
      if (state.live) {
        const isRl = data.status === 429 || data.code === "RATE_LIMITED" || data.code === "GEMINI_RATE_LIMITED";
        const label = isRl ? "Gemini limit reached" : data.error || `Error HTTP ${data.status}`;
        scheduleLiveBackoff(gen, label, isRl);
        return;
      }
      setStatus(data.error || `Error HTTP ${data.status}`, true);
      return;
    }

    state.backoffCount = 0;
    state.parseErrorCount = 0;
    state.lastDiffSnap = currSnap;
    state.scanCount++;
    // If a manual scan succeeded during an Auto backoff, clear backoff and resume polling
    if (state.live) {
      if (state.backoffTimerId) {
        clearTimeout(state.backoffTimerId);
        state.backoffTimerId = null;
      }
      if (!state.timerId) {
        state.timerId = setInterval(() => scanFrame({ force: false }), state.pollMs);
      }
    }
    const shouldUpdate = allowUpdate || state.pendingRelabel;
    state.pendingRelabel = false;
    ingestMessages(data.messages || [], { allowUpdate: shouldUpdate });
    const nowLabel = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    setStatus(state.live ? `Auto ON • ${nowLabel}` : `Scanned at ${nowLabel}`);
    updateControlsUI();
  } catch (err) {
    if (gen !== state.captureGen) return;
    const isTimeout = controller.signal.reason === "timeout";
    if (err.name === "AbortError" && !isTimeout) return;
    const msg = isTimeout ? "Request timed out" : `Network error: ${err.message}`;
    if (state.live) {
      scheduleLiveBackoff(gen, msg, false);
      return;
    }
    setStatus(msg, true);
  } finally {
    clearTimeout(timeoutId);
    if (state.abortController === controller) {
      state.abortController = null;
      state.inFlight = false;
      updateControlsUI();
    }
  }
}

function messageKey(m) {
  const normOrig = m.original
    .toLowerCase()
    .replace(/(?<=\d)\.(?=\d)/g, "DECIMALDOT")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .replace(/DECIMALDOT/g, ".");
  const normSender = m.sender.toLowerCase().replace(/[^\p{L}\p{N}_]+/gu, "");
  return `${m.timestamp}|${normSender}|${normOrig}`;
}

function normalizeDetectedLang(lang) {
  if (!lang) return null;
  const upper = lang.toUpperCase();
  if (upper === "EN") return state.myLang === "EN" ? null : "EN";
  if (
    upper.startsWith("ZH") ||
    upper.includes("PINYIN") ||
    upper === "YUE" ||
    upper === "CN" ||
    upper.includes("MANDARIN") ||
    upper.includes("CANTONESE")
  ) {
    return "ZH-Pinyin";
  }
  if (upper.startsWith("VI") || upper === "VN") return "VI";
  if (upper.startsWith("KO") || upper === "KR") return "KO";
  if (upper.startsWith("ID")) return "ID";
  if (upper.startsWith("MS")) return "MS";
  if (upper.startsWith("TL") || upper.startsWith("FIL")) return "TL";
  if (upper.startsWith("JA") || upper === "JP") return "JA";
  if (upper.startsWith("TH")) return "TH";
  if (upper.startsWith("HE") || upper.startsWith("IW")) return "HE";
  if (upper.startsWith("AR")) return "AR";
  if (upper.startsWith("TR")) return "TR";
  if (upper.startsWith("FA") || upper.startsWith("PER")) return "FA";
  if (upper.startsWith("ES")) return "ES";
  if (upper.startsWith("PT")) return "PT";
  if (upper.startsWith("FR")) return "FR";
  if (upper.startsWith("IT")) return "IT";
  if (upper.startsWith("DE")) return "DE";
  if (upper.startsWith("NL")) return "NL";
  if (upper.startsWith("PL")) return "PL";
  if (upper.startsWith("RU")) return "RU";
  return null;
}

function updateAutoOptionLabel() {
  for (const s of getAllShells()) {
    const autoOpt = s.replyLangSelect.querySelector('option[value="AUTO"]');
    if (autoOpt) {
      autoOpt.textContent = `Auto (${state.lastDetectedLang})`;
    }
  }
}

function findExpectedReference(msg) {
  if (!state.activeTestSet) return "";
  const norm = msg.original.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const match = state.activeTestSet.lines.find((l) => {
    const ln = l.text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
    const probe = Math.min(10, norm.length, ln.length);
    return probe >= 4 && (norm.includes(ln.slice(0, probe)) || ln.includes(norm.slice(0, probe)));
  });
  return match?.expected || "";
}

function ingestMessages(incoming, { allowUpdate = false } = {}) {
  let changed = false;
  let newestLang = null;

  for (const m of incoming) {
    const key = messageKey(m);
    if (!allowUpdate && state.dismissedKeys.has(key)) continue;
    state.dismissedKeys.delete(key);

    const existingIdx = state.seenIndex.get(key);
    if (existingIdx !== undefined) {
      if (allowUpdate && state.messages[existingIdx]) {
        state.messages[existingIdx] = m;
        changed = true;
      }
      continue;
    }
    state.seenIndex.set(key, state.messages.length);
    state.messages.push(m);
    if (!m.isEnglish && m.lang) {
      const norm = normalizeDetectedLang(m.lang);
      if (norm) newestLang = norm;
    }
    changed = true;
  }

  // Update Auto target for the NEXT reply without wiping an already-finished reply!
  if (newestLang && newestLang !== state.lastDetectedLang) {
    state.lastDetectedLang = newestLang;
    updateAutoOptionLabel();
  }

  if (state.messages.length > 200) {
    state.messages = state.messages.slice(-200);
    state.seenIndex.clear();
    state.messages.forEach((msg, i) => state.seenIndex.set(messageKey(msg), i));
  }
  if (changed) {
    renderChat();
  }
}

function pinToBottomIfSticky(shellRefs) {
  if (shellRefs.stickToBottom) {
    shellRefs.chatLog.scrollTop = shellRefs.chatLog.scrollHeight;
  }
}

function renderChatInto(shellRefs, visible) {
  const logEl = shellRefs.chatLog;
  const doc = logEl.ownerDocument;
  const win = doc.defaultView || window;
  const prevScrollTop = logEl.scrollTop;

  if (visible.length === 0) {
    updateEmptyMessage(shellRefs);
    logEl.innerHTML = "";
    logEl.appendChild(shellRefs.emptyState);
    return;
  }

  const frag = doc.createDocumentFragment();
  for (const m of visible) {
    const ch = ["white", "purple", "guild", "orange", "green", "salmon", "yellow"].includes(m.channel)
      ? m.channel
      : "white";

    const row = doc.createElement("div");
    row.className = `ms-line ch-${ch}`;

    const ts = m.timestamp ? `[${m.timestamp}] ` : "";
    const sender = m.sender ? (ch === "green" ? `${m.sender}>> ` : `${m.sender} : `) : "";

    if (!m.isEnglish && m.translation) {
      const normLang = normalizeDetectedLang(m.lang);
      if (normLang) {
        row.classList.add("clickable");
        row.title = `Click to reply in ${normLang}`;
        row.addEventListener("click", () => {
          if (win.getSelection?.()?.toString()) return; // Don't hijack text selection
          selectReplyLanguage(normLang);
          shellRefs.replyInput.focus();
        });
      }

      // Default view: Original line first (matches in-game chat), translation clearly underneath
      const origLine = doc.createElement("span");
      origLine.className = "ms-original-line";
      origLine.dir = "auto";
      origLine.textContent = `${ts}${sender}${m.original}`;
      row.appendChild(origLine);

      const transLine = doc.createElement("span");
      transLine.className = "ms-translation-line";
      const pill = doc.createElement("span");
      pill.className = "ms-lang-pill";
      pill.textContent = m.lang || "TR";
      transLine.appendChild(pill);
      const transText = doc.createElement("span");
      transText.dir = "auto";
      transText.textContent = m.translation;
      transLine.appendChild(transText);
      row.appendChild(transLine);

      if (m.englishTranslation && m.englishTranslation !== m.original && state.alsoEnglish && state.myLang !== "EN") {
        const enLine = doc.createElement("span");
        enLine.className = "ms-en-secondary";
        enLine.textContent = `EN: ${m.englishTranslation}`;
        row.appendChild(enLine);
      }

      // Compact view (when Original is unchecked): translated line only with sender/timestamp
      const compactLine = doc.createElement("span");
      compactLine.className = "ms-translation-compact";
      const compactPill = doc.createElement("span");
      compactPill.className = "ms-lang-pill";
      compactPill.textContent = m.lang || "TR";
      compactLine.appendChild(compactPill);
      compactLine.appendChild(doc.createTextNode(`${ts}${sender}${m.translation}`));
      row.appendChild(compactLine);
    } else if (m.isOcr) {
      row.classList.add("ms-line-ocr");
      const textSpan = doc.createElement("span");
      textSpan.className = "ms-line-ocr-text";
      textSpan.textContent = `${ts}${sender}${m.original}`;
      row.appendChild(textSpan);

      const copyBtn = doc.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "mini-btn ms-line-copy-btn";
      copyBtn.textContent = "Copy";
      copyBtn.title = "Copy text";
      copyBtn.addEventListener("click", () => copyReplyText(copyBtn, m.original));
      row.appendChild(copyBtn);
    } else {
      row.textContent = `${ts}${sender}${m.original}`;
    }

    frag.appendChild(row);
  }

  logEl.innerHTML = "";
  logEl.appendChild(frag);

  if (shellRefs.stickToBottom) {
    logEl.scrollTop = logEl.scrollHeight;
  } else {
    logEl.scrollTop = prevScrollTop;
  }
}

function renderChat() {
  const visible = state.messages.filter((m) => {
    if (m.isNotice && !state.showNotices) return false;
    if (state.activeTab === "translated" && (m.isEnglish || !m.translation)) return false;
    return true;
  });

  for (const s of getAllShells()) {
    renderChatInto(s, visible);
  }
}

function selectReplyLanguage(lang) {
  if (!lang) return;
  const hasOption = Array.from(el.replyLangSelect.options).some((o) => o.value === lang);
  if (!hasOption) return;
  const changed = el.replyLangSelect.value !== lang;
  for (const s of getAllShells()) {
    s.replyLangSelect.value = lang;
  }
  if (changed) cancelReplyInFlight();
}

// --- Preview & Interactive Crop Calibrator ---
function updateCropOverlay() {
  const { x0, y0, x1, y1 } = state.draftCrop || getActiveCrop();
  el.cropRect.style.left = `${x0 * 100}%`;
  el.cropRect.style.top = `${y0 * 100}%`;
  el.cropRect.style.width = `${(x1 - x0) * 100}%`;
  el.cropRect.style.height = `${(y1 - y0) * 100}%`;
}

function renderCroppedPreview() {
  if (!hasSource()) return;
  drawCroppedToCanvas(el.cropPreviewCanvas, 600);
}

function drawPreviewFrame() {
  const src = getSourceDimensions();
  const ctx = el.previewCanvas.getContext("2d");
  if (!src) {
    ctx.fillStyle = "#0b0e14";
    ctx.fillRect(0, 0, el.previewCanvas.width, el.previewCanvas.height);
    ctx.fillStyle = "#64748b";
    ctx.font = "13px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(
      "Click Watch Window or load a Test Screenshot to preview crop",
      el.previewCanvas.width / 2,
      el.previewCanvas.height / 2
    );
    return;
  }
  ctx.drawImage(src.source, 0, 0, el.previewCanvas.width, el.previewCanvas.height);
  renderCroppedPreview();
}

function startPreviewLoop() {
  const loopGen = ++state.previewLoopGen;
  let lastSettingsDraw = 0;

  const scheduleNext = () => {
    if (loopGen !== state.previewLoopGen || !state.stream || state.captureMode === "paused") return;
    const activeWin = state.pipWindow && !state.pipWindow.closed ? state.pipWindow : window;
    activeWin.requestAnimationFrame(tick);
  };

  const tick = (now) => {
    if (loopGen !== state.previewLoopGen || !state.stream || state.captureMode === "paused") return;
    const pipActive = Boolean(state.pipWindow && !state.pipWindow.closed);
    const visible = pipActive || !document.hidden;
    if (visible) {
      renderLivePreview({ useDraft: Boolean(state.draftCrop) });
      if (isSettingsOpen() && now - lastSettingsDraw >= 250) {
        drawPreviewFrame();
        lastSettingsDraw = now;
      }
    }
    scheduleNext();
  };

  scheduleNext();
}

function initCropDragging() {
  let dragStart = null;

  function pointToFrac(evt) {
    const rect = el.previewWrap.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (evt.clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (evt.clientY - rect.top) / rect.height));
    return { x, y };
  }

  el.previewWrap.addEventListener("pointerdown", (evt) => {
    el.previewWrap.setPointerCapture(evt.pointerId);
    dragStart = pointToFrac(evt);
    state.draftCrop = { ...state.crop };
  });

  el.previewWrap.addEventListener("pointermove", (evt) => {
    if (!dragStart) return;
    const curr = pointToFrac(evt);
    state.draftCrop = {
      x0: Math.min(dragStart.x, curr.x),
      y0: Math.min(dragStart.y, curr.y),
      x1: Math.max(dragStart.x, curr.x),
      y1: Math.max(dragStart.y, curr.y),
    };
    updateCropOverlay();
    renderLivePreview({ useDraft: true });
  });

  function cancelDrag() {
    dragStart = null;
    state.draftCrop = null;
    updateCropOverlay();
    renderLivePreview();
  }

  el.previewWrap.addEventListener("pointercancel", cancelDrag);

  el.previewWrap.addEventListener("pointerup", () => {
    if (!dragStart) return;
    const finished = state.draftCrop;
    dragStart = null;
    state.draftCrop = null;
    if (!finished || finished.x1 - finished.x0 < 0.05 || finished.y1 - finished.y0 < 0.03) {
      updateCropOverlay();
      renderLivePreview();
    } else {
      state.tempCrop = null;
      state.crop = finished;
      state.lastDiffSnap = null;
      saveCrop();
    }
  });
}

function triggerLiveLanguageRescan() {
  state.lastDiffSnap = null;
  state.pendingRelabel = true;
  if (!state.live || !hasSource()) return;
  // Abort any in-flight scan for the previous language and rescan immediately
  state.captureGen++;
  if (state.abortController) {
    state.abortController.abort();
    state.abortController = null;
  }
  state.inFlight = false;
  if (state.backoffTimerId) {
    clearTimeout(state.backoffTimerId);
    state.backoffTimerId = null;
    state.retrying = false;
  }
  if (!state.timerId) {
    state.timerId = setInterval(() => scanFrame({ force: false }), state.pollMs);
  }
  scanFrame({ force: true, allowUpdate: true });
}

// --- Floating Overlay (Document Picture-in-Picture — mirrors UI so main website stays intact) ---
function setMyLang(lang) {
  state.myLang = lang || "EN";
  safeStorageSet(STORAGE_KEYS.myLang, state.myLang);
  for (const s of getAllShells()) {
    if (s.myLangSelect) s.myLangSelect.value = state.myLang;
  }

  if (state.myLang !== "EN") {
    state.lastDetectedLang = "EN";
    selectReplyLanguage("EN");
  } else {
    state.lastDetectedLang = "ZH-Pinyin";
    selectReplyLanguage("AUTO");
  }
  updateAutoOptionLabel();
  triggerLiveLanguageRescan();
}

function wireChatShellEvents(refs) {
  refs.chatLog.addEventListener("scroll", () => {
    const gap = refs.chatLog.scrollHeight - refs.chatLog.scrollTop - refs.chatLog.clientHeight;
    refs.stickToBottom = gap < 36;
  });

  refs.myLangSelect?.addEventListener("change", () => setMyLang(refs.myLangSelect.value));

  refs.pipCaptureBtn.addEventListener("click", startCapture);
  refs.pipStopBtn.addEventListener("click", handleDisconnect);
  refs.pipModeSwitch?.querySelectorAll("[data-mode]").forEach((btn) => {
    btn.addEventListener("click", () => setCaptureMode(btn.dataset.mode));
  });
  refs.pipScanOnceBtn.addEventListener("click", () => scanFrame({ force: true, allowUpdate: true }));
  refs.pipOcrReadBtn?.addEventListener("click", readTextLocally);
  refs.livePreviewBtn?.addEventListener("click", () => scanFrame({ force: true, allowUpdate: true }));
  refs.adjustCropInlineBtn?.addEventListener("click", () => openSettingsTab("crop"));
  refs.pauseAutoBannerBtn?.addEventListener("click", () => setCaptureMode("paused"));

  refs.chatShell.querySelectorAll(".ms-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeTab = btn.dataset.tab;
      for (const s of getAllShells()) {
        s.chatShell.querySelectorAll(".ms-tab").forEach((b) => {
          const isAct = b.dataset.tab === state.activeTab;
          b.classList.toggle("active", isAct);
          b.setAttribute("aria-selected", String(isAct));
        });
      }
      renderChat();
    });
  });

  refs.clearChatBtn.addEventListener("click", handleClearChat);

  refs.replyInput.addEventListener("input", () => {
    const val = refs.replyInput.value;
    for (const s of getAllShells()) {
      if (s.replyInput !== refs.replyInput) s.replyInput.value = val;
    }
    cancelReplyInFlight();
  });

  refs.replyLangSelect.addEventListener("change", () => {
    const val = refs.replyLangSelect.value;
    for (const s of getAllShells()) {
      if (s.replyLangSelect !== refs.replyLangSelect) s.replyLangSelect.value = val;
    }
    cancelReplyInFlight();
  });

  refs.replyBtn.addEventListener("click", translateReply);
  refs.replyInput.addEventListener("keydown", (evt) => {
    if (evt.key === "Enter" && !evt.isComposing && evt.keyCode !== 229) {
      evt.preventDefault();
      translateReply();
    }
  });
}

async function togglePopOutOverlay() {
  if (state.pipWindow && !state.pipWindow.closed) {
    state.pipWindow.close();
    return;
  }
  if (!("documentPictureInPicture" in window)) {
    setStatus("Pop-out overlay requires Chrome, Edge, or Brave desktop.", true);
    return;
  }

  try {
    const pipWin = await window.documentPictureInPicture.requestWindow({
      width: 580,
      height: 380,
    });
    state.pipWindow = pipWin;

    const clone = pipWin.document.importNode(el.chatShell, true);
    const clonedEmpty =
      clone.querySelector("#emptyState") || pipWin.document.importNode(el.emptyState, true);

    const pipRefs = {
      chatShell: clone,
      liveStatePill: clone.querySelector("#liveStatePill"),
      chatLog: clone.querySelector("#chatLog"),
      emptyState: clonedEmpty,
      emptyMsg: clonedEmpty.querySelector("#emptyMsg"),
      statusText: clone.querySelector("#statusText"),
      metricsText: clone.querySelector("#metricsText"),
      myLangSelect: clone.querySelector("#myLangSelect"),
      pipCaptureBtn: clone.querySelector("#pipCaptureBtn"),
      pipModeSwitch: clone.querySelector("#pipModeSwitch"),
      pipScanOnceBtn: clone.querySelector("#pipScanOnceBtn"),
      pipOcrReadBtn: clone.querySelector("#pipOcrReadBtn"),
      pipStopBtn: clone.querySelector("#pipStopBtn"),
      autoBanner: clone.querySelector("#autoBanner"),
      pauseAutoBannerBtn: clone.querySelector("#pauseAutoBannerBtn"),
      livePreviewWrap: clone.querySelector("#livePreviewWrap"),
      livePreviewBtn: clone.querySelector("#livePreviewBtn"),
      livePreviewCanvas: clone.querySelector("#livePreviewCanvas"),
      livePreviewBadge: clone.querySelector("#livePreviewBadge"),
      livePreviewMetaText: clone.querySelector("#livePreviewMetaText"),
      adjustCropInlineBtn: clone.querySelector("#adjustCropInlineBtn"),
      clearChatBtn: clone.querySelector("#clearChatBtn"),
      replyLangSelect: clone.querySelector("#replyLangSelect"),
      replyInput: clone.querySelector("#replyInput"),
      replyBtn: clone.querySelector("#replyBtn"),
      replyOutputRow: clone.querySelector("#replyOutputRow"),
      replyHistoryList: clone.querySelector("#replyHistoryList"),
      stickToBottom: true,
      isPip: true,
    };
    state.pipEls = pipRefs;

    // Load stylesheets and re-pin scroll once layout finishes
    document.querySelectorAll('link[rel="stylesheet"]').forEach((sheetLink) => {
      const link = pipWin.document.createElement("link");
      link.rel = "stylesheet";
      link.href = sheetLink.href;
      link.addEventListener("load", () => {
        pipWin.requestAnimationFrame(() => pinToBottomIfSticky(pipRefs));
      });
      pipWin.document.head.appendChild(link);
    });
    pipWin.document.title = "MC Chat Translator";
    pipWin.document.body.classList.add("pip-mode");
    pipWin.document.body.appendChild(clone);

    if (pipRefs.myLangSelect) pipRefs.myLangSelect.value = state.myLang;
    pipRefs.replyLangSelect.value = el.replyLangSelect.value;
    pipRefs.replyInput.value = el.replyInput.value;
    wireChatShellEvents(pipRefs);
    updateAutoOptionLabel();
    updateControlsUI();
    renderChat();
    renderReplyHistory();
    renderLivePreview();
    if (state.stream) startPreviewLoop();

    pipWin.addEventListener("resize", () => pinToBottomIfSticky(pipRefs));
    pipWin.document.addEventListener("visibilitychange", checkAutoVisibility);
    pipWin.requestAnimationFrame(() => pinToBottomIfSticky(pipRefs));
    checkAutoVisibility();

    el.pipBtnLabel.textContent = "Close Overlay";

    pipWin.addEventListener("pagehide", () => {
      if (state.pipWindow !== pipWin) return;
      state.pipWindow = null;
      state.pipEls = null;
      el.pipBtnLabel.textContent = "Pop Out";
      if (state.stream && state.streamOwnerWin === pipWin) {
        stopCapture();
        setStatus("Stopped sharing (overlay closed)");
      } else if (state.stream) {
        startPreviewLoop();
        checkAutoVisibility();
      }
    });
  } catch (err) {
    setStatus(`Could not open overlay: ${err.message}`, true);
  }
}

// --- Events ---
function handleDisconnect() {
  stopCapture();
  setStatus("Stopped sharing");
}

function handleClearChat() {
  for (const key of state.seenIndex.keys()) {
    state.dismissedKeys.add(key);
  }
  state.messages = [];
  state.seenIndex.clear();
  renderChat();
}

el.captureBtn.addEventListener("click", startCapture);
el.stopCaptureBtn.addEventListener("click", handleDisconnect);
el.modeSwitch?.querySelectorAll("[data-mode]").forEach((btn) => {
  btn.addEventListener("click", () => setCaptureMode(btn.dataset.mode));
});
el.scanOnceBtn.addEventListener("click", () => scanFrame({ force: true, allowUpdate: true }));
el.ocrReadBtn?.addEventListener("click", readTextLocally);
el.pipBtn.addEventListener("click", togglePopOutOverlay);

wireChatShellEvents(el);

el.drawerBtn.addEventListener("click", () => {
  if (isSettingsOpen()) {
    closeSettings();
  } else {
    const activeTab = document.querySelector(".drawer-tab.active")?.dataset.dtab || "general";
    openSettingsTab(activeTab);
  }
});

el.closeSettingsBtn.addEventListener("click", closeSettings);
el.settingsDrawer.addEventListener("close", () => {
  el.drawerBtn.setAttribute("aria-expanded", "false");
});
// Close popup when clicking the dimmed backdrop outside the dialog box
el.settingsDrawer.addEventListener("click", (evt) => {
  if (evt.target === el.settingsDrawer) closeSettings();
});

el.openPrivacyBtn.addEventListener("click", () => {
  if (!el.privacyModal.open) el.privacyModal.showModal();
});
el.closePrivacyBtn.addEventListener("click", () => el.privacyModal.close());
el.privacyModal.addEventListener("click", (evt) => {
  if (evt.target === el.privacyModal) el.privacyModal.close();
});

// First-visit intro banner (dismissible, remembered in localStorage)
function initIntroBanner() {
  const seen = safeStorageGet(STORAGE_KEYS.introSeen, "0") === "1";
  el.introBanner.classList.toggle("hidden", seen);
}

el.dismissIntroBtn.addEventListener("click", () => {
  safeStorageSet(STORAGE_KEYS.introSeen, "1");
  el.introBanner.classList.add("hidden");
});

el.reopenIntroBtn.addEventListener("click", () => {
  el.introBanner.classList.remove("hidden");
  el.introBanner.scrollIntoView({ behavior: "smooth", block: "nearest" });
});

el.keyStatusBadge.addEventListener("click", () => {
  openSettingsTab("apikey");
  el.apiKeyInput.focus();
});

document.querySelectorAll(".drawer-tab").forEach((btn) => {
  btn.addEventListener("click", () => openSettingsTab(btn.dataset.dtab));
});

el.showNoticesChk.addEventListener("change", () => {
  state.showNotices = el.showNoticesChk.checked;
  renderChat();
});

el.alsoEnglishChk.checked = state.alsoEnglish;
el.alsoEnglishChk.addEventListener("change", () => {
  state.alsoEnglish = el.alsoEnglishChk.checked;
  safeStorageSet(STORAGE_KEYS.alsoEnglish, state.alsoEnglish ? "1" : "0");
  if (state.myLang !== "EN") {
    triggerLiveLanguageRescan();
  }
  renderChat();
});

el.presetDefaultBtn.addEventListener("click", () => {
  state.crop = { ...PRESETS.default16x9 };
  state.lastDiffSnap = null;
  saveCrop();
});

el.presetTallBtn.addEventListener("click", () => {
  state.crop = { ...PRESETS.tall16x9 };
  state.lastDiffSnap = null;
  saveCrop();
});

el.testImageInput.addEventListener("change", () => {
  const file = el.testImageInput.files?.[0];
  el.testImageInput.value = "";
  if (!file) return;
  const objUrl = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    URL.revokeObjectURL(objUrl);
    stopCapture();
    state.activeTestSet = null;
    state.tempCrop = null;
    state.messages = [];
    state.seenIndex.clear();
    state.dismissedKeys.clear();
    renderChat();
    state.staticImage = img;
    state.lastDiffSnap = null;
    updateControlsUI();
    drawPreviewFrame();
    renderLivePreview();
    setStatus(`Loaded screenshot (${img.naturalWidth}x${img.naturalHeight}) — click Scan Chat`);
  };
  img.onerror = () => {
    URL.revokeObjectURL(objUrl);
    setStatus("Could not load that image file.", true);
  };
  img.src = objUrl;
});

el.pollIntervalSelect.value = String(state.pollMs);
if (!el.pollIntervalSelect.value) {
  state.pollMs = 700;
  el.pollIntervalSelect.value = "700";
}
el.pollIntervalSelect.addEventListener("change", () => {
  state.pollMs = Number(el.pollIntervalSelect.value) || 700;
  safeStorageSet(STORAGE_KEYS.pollMs, String(state.pollMs));
  if (state.live) setLive(true);
});

el.apiKeyInput.value = state.customApiKey;

async function saveAndVerifyKey() {
  if (el.saveKeyBtn.disabled) return;
  const candidate = el.apiKeyInput.value.trim();
  if (!candidate) {
    setKeyFeedback("Paste your Gemini API key (starts with AIza...).", "error");
    return;
  }

  const verifyGen = ++state.keyVerifyGen;
  el.saveKeyBtn.disabled = true;
  el.saveKeyBtn.textContent = "Verifying…";
  setKeyFeedback("Checking key with Google Gemini…");

  try {
    const data = await verifyGeminiKey(candidate);
    if (verifyGen !== state.keyVerifyGen) return;
    if (!data.ok) {
      setKeyFeedback(data.error || "Key check failed. Double-check you copied the full AIza... key.", "error");
      return;
    }

    state.customApiKey = candidate;
    safeStorageSet(STORAGE_KEYS.apiKey, candidate);
    updateKeyBadge();
    setKeyFeedback("Verified & saved in your browser!", "ok");
    setStatus("Your Gemini key is active");
  } catch (err) {
    if (verifyGen !== state.keyVerifyGen) return;
    setKeyFeedback(`Network error: ${err.message}`, "error");
  } finally {
    if (verifyGen === state.keyVerifyGen) {
      el.saveKeyBtn.disabled = false;
      el.saveKeyBtn.textContent = "Save & Verify";
    }
  }
}

el.saveKeyBtn.addEventListener("click", saveAndVerifyKey);
el.apiKeyInput.addEventListener("input", () => {
  state.keyVerifyGen++;
  el.saveKeyBtn.disabled = false;
  el.saveKeyBtn.textContent = "Save & Verify";
});
el.apiKeyInput.addEventListener("keydown", (evt) => {
  if (evt.key === "Enter") saveAndVerifyKey();
});

el.clearKeyBtn.addEventListener("click", () => {
  state.keyVerifyGen++;
  el.saveKeyBtn.disabled = false;
  el.saveKeyBtn.textContent = "Save & Verify";
  state.customApiKey = "";
  el.apiKeyInput.value = "";
  safeStorageRemove(STORAGE_KEYS.apiKey);
  updateKeyBadge();
  setKeyFeedback(state.hasServerKey ? "Removed — using server key." : "Key removed.");
});

// --- Reply Translator (synced across main page & floating PiP overlay) ---
function cancelReplyInFlight() {
  state.replyGen++;
  if (!state.replyInFlight) return;
  state.replyInFlight = false;
  for (const s of getAllShells()) {
    s.replyBtn.disabled = false;
    s.replyBtn.textContent = "Translate";
  }
}

function renderReplyHistory() {
  for (const s of getAllShells()) {
    if (!s.replyOutputRow || !s.replyHistoryList) continue;
    const doc = s.replyHistoryList.ownerDocument;
    s.replyHistoryList.innerHTML = "";

    if (!state.replyHistory.length) {
      s.replyOutputRow.classList.add("hidden");
      pinToBottomIfSticky(s);
      continue;
    }

    s.replyOutputRow.classList.remove("hidden");
    const frag = doc.createDocumentFragment();

    state.replyHistory.forEach((item, idx) => {
      const row = doc.createElement("div");
      row.className = "ms-reply-item";

      const textWrap = doc.createElement("div");
      textWrap.className = "ms-reply-text-wrap";

      const pasteEl = doc.createElement("span");
      pasteEl.className = "ms-reply-paste";
      pasteEl.textContent = item.pasteText;
      textWrap.appendChild(pasteEl);

      const nativeEl = doc.createElement("span");
      nativeEl.className = "ms-reply-native";
      nativeEl.dir = "auto";
      nativeEl.textContent = item.nativeLabel;
      textWrap.appendChild(nativeEl);

      const actions = doc.createElement("div");
      actions.className = "ms-reply-actions";

      const copyBtn = doc.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "mini-btn ms-copy-btn";
      copyBtn.textContent = "Copy";
      copyBtn.addEventListener("click", () => copyReplyText(copyBtn, item.pasteText));
      actions.appendChild(copyBtn);

      const delBtn = doc.createElement("button");
      delBtn.type = "button";
      delBtn.className = "mini-btn ms-reply-del-btn";
      delBtn.title = "Remove";
      delBtn.setAttribute("aria-label", "Remove saved reply");
      delBtn.textContent = "×";
      delBtn.addEventListener("click", () => {
        state.replyHistory.splice(idx, 1);
        saveReplyHistory();
        renderReplyHistory();
      });
      actions.appendChild(delBtn);

      row.appendChild(textWrap);
      row.appendChild(actions);
      frag.appendChild(row);
    });

    s.replyHistoryList.appendChild(frag);
    pinToBottomIfSticky(s);
  }
}

async function translateReply() {
  if (state.replyInFlight) return;
  const text = el.replyInput.value.trim();
  if (!text) return;
  if (!state.customApiKey) {
    openSettingsTab("apikey");
    setStatus("Add your Gemini API key first", true);
    return;
  }

  const selected = el.replyLangSelect.value;
  const targetLang = selected === "AUTO" ? state.lastDetectedLang : selected;
  const reqGen = ++state.replyGen;
  state.replyInFlight = true;

  for (const s of getAllShells()) {
    s.replyBtn.disabled = true;
    s.replyBtn.textContent = "…";
  }

  try {
    const recentLines = state.messages
      .slice(-4)
      .map((m) => `${m.sender ? m.sender + ": " : ""}${m.original}${m.translation ? " => " + m.translation : ""}`);

    const data = await translateReplyText({
      apiKey: state.customApiKey,
      text,
      targetLang,
      recentLines,
    });
    if (reqGen !== state.replyGen) return;

    if (!data.ok || !data.pasteText) {
      setStatus(data.error || `Reply translation failed (HTTP ${data.status})`, true);
      return;
    }

    const nativeLabel =
      data.nativeText && data.nativeText !== data.pasteText
        ? `→ ${targetLang} · ${data.nativeText}`
        : `→ ${targetLang}`;

    // Move duplicate to top or prepend new item, capping at MAX_REPLY_HISTORY
    state.replyHistory = [
      { pasteText: data.pasteText, nativeLabel, targetLang },
      ...state.replyHistory.filter(
        (item) => !(item.pasteText === data.pasteText && item.targetLang === targetLang)
      ),
    ].slice(0, MAX_REPLY_HISTORY);
    saveReplyHistory();
    renderReplyHistory();
    for (const s of getAllShells()) {
      if (s.replyOutputRow) s.replyOutputRow.scrollTop = 0;
    }
    setStatus("");
  } catch (err) {
    if (reqGen !== state.replyGen) return;
    setStatus(`Network error: ${err.message}`, true);
  } finally {
    if (reqGen === state.replyGen) {
      state.replyInFlight = false;
      for (const s of getAllShells()) {
        s.replyBtn.disabled = false;
        s.replyBtn.textContent = "Translate";
      }
    }
  }
}

async function copyReplyText(btnEl, text) {
  if (!text) return;
  const doc = btnEl.ownerDocument;
  const win = doc.defaultView || window;

  let copied = false;
  try {
    if (win.navigator?.clipboard?.writeText) {
      await win.navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch {
    copied = false;
  }

  if (!copied) {
    try {
      const ta = doc.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      doc.body.appendChild(ta);
      ta.focus();
      ta.select();
      copied = Boolean(doc.execCommand("copy"));
      ta.remove();
    } catch {
      copied = false;
    }
  }

  btnEl.textContent = copied ? "Copied!" : "Copy failed";
  setTimeout(() => {
    btnEl.textContent = "Copy";
  }, 1600);
}

// --- 100% Free Local Browser OCR (Tesseract.js — 0 Gemini API calls) ---
function loadTesseractScript() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  if (state.ocrLoadPromise) return state.ocrLoadPromise;
  state.ocrLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
    script.async = true;
    script.onload = () => {
      if (window.Tesseract) resolve(window.Tesseract);
      else reject(new Error("OCR library loaded without Tesseract global"));
    };
    script.onerror = () => {
      state.ocrLoadPromise = null;
      reject(new Error("Could not load local OCR library"));
    };
    document.head.appendChild(script);
  });
  return state.ocrLoadPromise;
}

async function getOcrWorker() {
  if (state.ocrWorker) return state.ocrWorker;
  const Tesseract = await loadTesseractScript();
  const worker = await Tesseract.createWorker("eng");
  state.ocrWorker = worker;
  return worker;
}

function buildOcrCanvas() {
  const src = getSourceDimensions();
  if (!src) return null;
  const crop = getActiveCrop();
  const sx = Math.round(crop.x0 * src.width);
  const sy = Math.round(crop.y0 * src.height);
  const sw = Math.max(16, Math.round((crop.x1 - crop.x0) * src.width));
  const sh = Math.max(16, Math.round((crop.y1 - crop.y0) * src.height));

  // Upscale 2.5x with crisp nearest-neighbor edges, then threshold bright MapleStory text to black-on-white
  const scale = Math.min(2.5, 1800 / sw);
  const w = Math.max(32, Math.round(sw * scale));
  const h = Math.max(32, Math.round(sh * scale));

  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(src.source, sx, sy, sw, sh, 0, 0, w, h);

  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;
  for (let i = 0; i < d.length; i += 4) {
    const mx = Math.max(d[i], d[i + 1], d[i + 2]);
    const v = mx >= 155 ? 0 : 255;
    d[i] = v;
    d[i + 1] = v;
    d[i + 2] = v;
    d[i + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);
  return c;
}

async function readTextLocally() {
  if (!hasSource() || state.ocrInFlight) return;
  if (state.stream && state.captureMode === "paused") return;

  state.ocrInFlight = true;
  updateControlsUI();
  setStatus(state.ocrWorker ? "Reading text locally…" : "Loading local OCR (first time only)…");

  try {
    const ocrCanvas = buildOcrCanvas();
    if (!ocrCanvas) return;
    const worker = await getOcrWorker();
    const { data } = await worker.recognize(ocrCanvas);
    const rawLines = (data?.text || "")
      .split(/\r?\n/)
      .map((l) => l.replace(/\s+/g, " ").trim())
      .filter((l) => l.length >= 2);

    if (!rawLines.length) {
      setStatus("No readable text found in preview", true);
      return;
    }

    const parsed = rawLines.map((line) => {
      const m = line.match(/^\[?(\d{1,2}:\d{2})\]?\s+([^:>]{1,20})\s*(?::|>>)\s*(.+)$/);
      if (m) {
        return {
          timestamp: m[1],
          sender: m[2].trim(),
          channel: "white",
          original: m[3].trim(),
          lang: "OCR",
          isEnglish: true,
          isNotice: false,
          isOcr: true,
          translation: "",
        };
      }
      return {
        timestamp: "",
        sender: "",
        channel: "white",
        original: line,
        lang: "OCR",
        isEnglish: true,
        isNotice: false,
        isOcr: true,
        translation: "",
      };
    });

    ingestMessages(parsed, { allowUpdate: true });
    setStatus(`Read ${parsed.length} line${parsed.length === 1 ? "" : "s"} locally (0 API calls)`);
  } catch (err) {
    setStatus(`Local OCR error: ${err.message}`, true);
  } finally {
    state.ocrInFlight = false;
    updateControlsUI();
  }
}

// Auto-pause Auto mode if neither the main tab nor the PiP overlay is visible for 5s
function isTranslatorVisible() {
  const pipVisible = Boolean(
    state.pipWindow && !state.pipWindow.closed && !state.pipWindow.document?.hidden
  );
  return !document.hidden || pipVisible;
}

function checkAutoVisibility() {
  if (state.hiddenAutoTimerId) {
    clearTimeout(state.hiddenAutoTimerId);
    state.hiddenAutoTimerId = null;
  }
  if (!state.stream || state.captureMode !== "auto" || isTranslatorVisible()) return;
  state.hiddenAutoTimerId = setTimeout(() => {
    state.hiddenAutoTimerId = null;
    if (state.stream && state.captureMode === "auto" && !isTranslatorVisible()) {
      setCaptureMode("paused");
      setStatus("Auto paused — tab hidden (0 API calls)");
    }
  }, 5000);
}

// Resume live preview immediately if video metadata arrives late or tab becomes visible
el.video.addEventListener("resize", () => {
  if (!state.stream) return;
  updateControlsUI();
  if (state.captureMode !== "paused") renderLivePreview();
});
document.addEventListener("visibilitychange", () => {
  checkAutoVisibility();
  if (!document.hidden && state.stream && state.captureMode !== "paused") {
    renderLivePreview();
    startPreviewLoop();
  }
});

// Init
initIntroBanner();
renderReplyHistory();
if (el.myLangSelect) el.myLangSelect.value = state.myLang;
if (state.myLang !== "EN") {
  state.lastDetectedLang = "EN";
  el.replyLangSelect.value = "EN";
}
updateAutoOptionLabel();
initCropDragging();
updateCropOverlay();
updateKeyBadge();
updateControlsUI();
