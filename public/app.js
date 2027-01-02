import { extractBuddyListFromImage, verifyGeminiKey, translateChatImage, translateReplyText } from "./gemini.js";
import { isGuildEmblemUrl } from "./queue.js";
import {
  MAP_LABELS, MAP_HUDDLES, MAP_CROWD_START, MAP_HEADLINERS, MAP_CROWD_AVATAR_MIN, MAP_PHONE_AVATAR_MAX,
  MAP_NARROW_WIDTH, MAP_PILL_HEIGHT, MAP_PILL_WIDTH, MAP_RANGE_WIDTH,
  partySlots, mapLayout, mapPinSize, seenFirst, arrangeParty,
} from "./world-map-layout.js";
import {
  buddyBackup, parseBuddyBackup, planBuddyMerge,
  MAX_CLOCK_FRIENDS, cleanFriendName, cleanFriendText, padSocialBox, socialNameStrip, freezeSocialFrame,
  encodeSocialCrop, checkIgnSuspect, chooseSocialSpelling, reconcileSocialPage, planGuildImport,
} from "./buddy-reconcile.js";

// Calibrated for MapleStory Classic 16:9 & 4:3 UI Size = Ideal Ratio.
const PRESETS = {
  default16x9: { x0: 0.188, y0: 0.773, x1: 0.618, y1: 0.906 },
  tall16x9: { x0: 0.188, y0: 0.655, x1: 0.618, y1: 0.906 },
  wide16x9: { x0: 0.10, y0: 0.773, x1: 0.70, y1: 0.906 },
  default4x3: { x0: 0.015, y0: 0.773, x1: 0.61, y1: 0.906 },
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
    return true;
  } catch { return false; }
}

function safeStorageRemove(key) {
  try {
    localStorage.removeItem(key);
  } catch {}
}

const STORAGE_KEYS = {
  crop: "mc_translator_crop_v1",
  apiKey: "mc_translator_api_key_v1",
  geminiEligibility: "ml_gemini_eligibility_ok",
  pollMs: "mc_translator_poll_ms_v1",
  soundAlert: "mc_translator_sound_alert_v1",
  dailyUsage: "mc_translator_daily_usage_v1",
  introSeen: "mc_translator_intro_seen_v1",
  myLang: "mc_translator_my_lang_v1",
  alsoEnglish: "mc_translator_also_en_v1",
  showNotices: "mc_translator_show_notices_v1",
  compactMode: "mc_translator_compact_v1",
  chatTheme: "mc_translator_chat_theme_v1",
  pipShowPreview: "mc_translator_pip_preview_v1",
  desktopShowPreview: "mc_translator_desktop_preview_v1",
  quickGuide: "mc_translator_quick_guide_v1",
  clocks: "mc_translator_clocks_v1",
  clockView: "mc_translator_clock_view_v1",
  clock24h: "mc_translator_clock_24h_v1",
  clockFriends: "mc_translator_clock_friends_v1",
  classicRankWorld: "mc_translator_classicrank_world_v1",
  classicRankSprites: "mc_translator_classicrank_sprites_v1",
  replyHistory: "mc_translator_reply_history_v1",
};

const CHAT_THEMES = [
  { id: "henesys", label: "Henesys Meadow" },
  { id: "ellinia", label: "Ellinia Woods" },
  { id: "kerning", label: "Kerning Night" },
  { id: "orbis", label: "Orbis Clouds" },
  { id: "elnath", label: "El Nath Snow" },
  { id: "ludibrium", label: "Ludibrium" },
  { id: "classic", label: "Classic Charcoal" },
];

function normalizeChatTheme(value) {
  return CHAT_THEMES.some(({ id }) => id === value) ? value : "henesys";
}

// Pin and tag centers [x, y, tagX, tagY] in the 720 × 405 atlas.
// pickerPin separates crowded Customize targets without moving the map leaders.
const WORLD_CLOCK_ZONES = [
  { id: "us-hawaii", label: "US Hawaii", tz: "Pacific/Honolulu", fullName: "Hawaii-Aleutian Standard Time", cities: "Honolulu", langs: ["EN"], pin: [46, 193, 45, 269] },
  { id: "us-alaska", label: "US Alaska", tz: "America/Anchorage", fullName: "Alaska Time", cities: "Anchorage", langs: ["EN"], pin: [53, 85, 40, 43], mapTag: "AKT" },
  { id: "us-west", label: "US West", tz: "America/Los_Angeles", fullName: "Pacific Time", cities: "LA · SF · Vancouver", langs: ["EN"], pin: [119, 153, 76, 137], mapTag: "PT" },
  { id: "us-mountain", label: "US Mountain", tz: "America/Denver", fullName: "Mountain Time", cities: "Denver · Salt Lake · Calgary", langs: ["EN"], pin: [146, 142, 99, 83], pickerPin: [150, 130], mapTag: "MT" },
  { id: "us-central", label: "US Central", tz: "America/Chicago", fullName: "Central Time", cities: "Chicago · Dallas · Houston", langs: ["EN"], pin: [184, 138, 211, 79], pickerPin: [181, 133], mapTag: "CT" },
  { id: "mx", label: "Mexico", tz: "America/Mexico_City", fullName: "Central Standard Time", cities: "Mexico City · Monterrey", langs: ["ES"], pin: [157, 188, 143, 268], pickerPin: [157, 194] },
  { id: "us-east", label: "US East", tz: "America/New_York", fullName: "Eastern Time", cities: "NYC · Toronto · Miami", langs: ["EN"], pin: [213, 142, 282, 203], pickerPin: [207, 148], mapTag: "ET" },
  { id: "us-any", label: "US (Any)", tz: "US_RANGE", fullName: "Pacific to Eastern Time", cities: "West to East · Coast unknown", langs: ["EN"], pin: [165, 159, 100, 227], pickerPin: [150, 163], mapTag: "PT–ET" },
  { id: "ca", label: "Canada", tz: "US_RANGE", fullName: "Pacific to Eastern Time", cities: "Vancouver · Toronto · Montreal", langs: ["EN", "FR"], pin: [164, 97, 151, 29], mapTag: "PT–ET" },
  { id: "ca-atlantic", label: "Canada Atlantic", tz: "America/Halifax", fullName: "Atlantic Time", cities: "Halifax · Moncton · Charlottetown", langs: ["EN", "FR"], pin: [234, 136, 264, 82], mapTag: "AT" },
  { id: "co-pe", label: "Colombia / Peru", tz: "America/Bogota", fullName: "Colombia Time", cities: "Bogota · Lima", langs: ["ES"], pin: [211, 242, 207, 304], mapTag: "COT" },
  { id: "br", label: "Brazil / Arg", regionName: "Brazil / Argentina", tz: "America/Sao_Paulo", fullName: "Brasilia Time", cities: "Sao Paulo · Buenos Aires", langs: ["PT"], pin: [248, 265, 336, 282] },
  { id: "utc", label: "UTC (Server)", tz: "UTC", fullName: "Coordinated Universal Time", cities: "Server Time", langs: [] },
  { id: "uk", label: "UK", tz: "Europe/London", fullName: "United Kingdom Time", cities: "London · Dublin", langs: ["EN"], pin: [355, 116, 292, 141] },
  { id: "eu-central", label: "Central EU", tz: "Europe/Berlin", fullName: "Central European Time", cities: "Paris · Berlin · Madrid", langs: ["DE", "FR", "ES", "IT", "NL", "PL"], pin: [381, 122, 345, 50] },
  { id: "eu-east", label: "Eastern EU", tz: "Europe/Helsinki", fullName: "Eastern European Time", cities: "Helsinki · Athens · Bucharest", langs: ["EN"], pin: [409, 133, 419, 46] },
  { id: "il", label: "Israel", tz: "Asia/Jerusalem", fullName: "Israel Time", cities: "Tel Aviv · Jerusalem", langs: ["HE"], pin: [429, 170, 371, 218] },
  { id: "tr", label: "Turkey", tz: "Europe/Istanbul", fullName: "Turkey Time", cities: "Istanbul", langs: ["TR"], pin: [429, 151, 368, 164] },
  { id: "ru", label: "Russia", tz: "Europe/Moscow", fullName: "Moscow Time", cities: "Moscow", langs: ["RU"], pin: [475, 92, 499, 47] },
  { id: "sa", label: "Middle East", regionName: "Saudi Arabia / Kuwait / Qatar", tz: "Asia/Riyadh", fullName: "Arabia Standard Time", cities: "Riyadh · Kuwait City · Doha", langs: ["AR"], pin: [454, 190, 430, 263] },
  { id: "ir", label: "Iran", tz: "Asia/Tehran", fullName: "Iran Standard Time", cities: "Tehran", langs: ["FA"], pin: [473, 165, 526, 121], mapTag: "IRST" },
  { id: "sea-west", label: "TH / VN", regionName: "Thailand / Vietnam", tz: "Asia/Bangkok", fullName: "Indochina Time", cities: "Bangkok · Hanoi", langs: ["TH", "VI"], pin: [568, 209, 495, 211] },
  { id: "id", label: "Indonesia", tz: "Asia/Jakarta", fullName: "Western Indonesia Time", cities: "Jakarta", langs: ["ID"], pin: [587, 244, 549, 310] },
  { id: "sea-east", label: "SG / MY", regionName: "Singapore / Malaysia", tz: "Asia/Singapore", fullName: "Singapore Standard Time", cities: "Singapore · Kuala Lumpur", langs: ["EN", "MS"], pin: [565, 235, 506, 259] },
  { id: "cn-tw", label: "China / HK", regionName: "China / Hong Kong", tz: "Asia/Shanghai", fullName: "China Standard Time", cities: "Shanghai · Beijing · HK", langs: ["ZH", "ZH-TW"], pin: [564, 164, 518, 166] },
  { id: "ph", label: "Philippines", tz: "Asia/Manila", fullName: "Philippine Time", cities: "Manila", langs: ["TL"], pin: [602, 203, 660, 222] },
  { id: "kr", label: "Korea", tz: "Asia/Seoul", fullName: "Korea Standard Time", cities: "Seoul", langs: ["KO"], pin: [615, 158, 598, 81] },
  { id: "jp", label: "Japan", tz: "Asia/Tokyo", fullName: "Japan Standard Time", cities: "Tokyo", langs: ["JA"], pin: [636, 158, 675, 119] },
  { id: "au", label: "Australia", tz: "Australia/Sydney", fullName: "Australian Eastern Time", cities: "Sydney · Melbourne", langs: ["EN"], pin: [626, 304, 639, 258] },
  { id: "nz", label: "New Zealand", tz: "Pacific/Auckland", fullName: "New Zealand Time", cities: "Auckland · Wellington", langs: ["EN"], pin: [704, 344, 637, 368] },
];

const LEGACY_CLOCK_IDS = {
  fr: "eu-central", es: "eu-central", it: "eu-central", de: "eu-central", nl: "eu-central", pl: "eu-central",
  th: "sea-west", vn: "sea-west", my: "sea-east", sg: "sea-east", cn: "cn-tw",
  "kr-jp": "kr", "msk-tr": "tr",
};
const DEFAULT_CLOCK_IDS = ["us-west", "ca", "us-east", "br", "eu-central", "cn-tw", "sea-east", "jp", "au", "nz"];
const MAX_CLOCK_ZONES = 10;
const CLOCK_ZONE_VISIBLE_FRIENDS = 6;
const UNSORTED_VISIBLE_FRIENDS = 12;
const LIVE_GUILD_REFRESH_MS = 60_000;
const LIVE_GUILD_FEEDS = {
  delulu: {
    id: "delulu",
    name: "Delulu",
    url: "https://delulu.maplelounge.app/api/worldclock",
  },
};

const MAX_REPLY_HISTORY = 8;
const MAX_PINNED_REPLIES = 6;
const MAX_DISMISSED_KEYS = 500;
const AUTO_SETTLE_MS = 250;

const DIFF_W = 96;
const DIFF_H = 32;

const state = {
  stream: null,
  streamOwnerWin: null, // Tracks whether the stream was requested from opener or PiP
  staticImage: null,
  tempCrop: null,
  captureGen: 0,
  abortController: null,
  autoScanInFlight: false,
  verifyingIgn: false,
  captureMode: "manual",
  live: false, // true when captureMode === "auto"
  retrying: false,
  inFlight: false,
  timerId: null,
  backoffTimerId: null,
  settleTimerId: null,
  hiddenAutoTimerId: null,
  previewLoopGen: 0,
  crop: loadCrop(),
  draftCrop: null,
  cropZoomed: true,
  lockedCropViewport: null,
  pollMs: Number(safeStorageGet(STORAGE_KEYS.pollMs, "700")) || 700,
  soundAlert: safeStorageGet(STORAGE_KEYS.soundAlert, "off") || "off",
  audioCtx: null,
  myLang: safeStorageGet(STORAGE_KEYS.myLang, "EN") || "EN",
  alsoEnglish: safeStorageGet(STORAGE_KEYS.alsoEnglish, "0") === "1",
  provider: "",
  providerKeys: Object.create(null),
  allowPaid: false,
  customApiKey: safeStorageGet(STORAGE_KEYS.apiKey, ""),
  compactMode: safeStorageGet(STORAGE_KEYS.compactMode, "0") === "1",
  pipShowPreview: safeStorageGet(STORAGE_KEYS.pipShowPreview, "0") === "1",
  scannedSource: false,
  desktopShowPreview: safeStorageGet(STORAGE_KEYS.desktopShowPreview, "1") === "1",
  showNotices: safeStorageGet(STORAGE_KEYS.showNotices, "0") === "1",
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
  lastDetectedLang: "",
  lastReplyDraft: "",
  replyGen: 0,
  replyInFlight: false,
  replyAbortController: null,
  replyHistory: loadReplyHistory(),
  clockIds: loadClockIds(),
  clockView: loadClockView(),
  placingFriend: null,
  mapRegion: null,
  mapExpanded: false,
  draggedClock: null,
  pendingClockFriendRefresh: false,
  friendZoneChanged: false,
  friendTagChanged: false,
  initialFriendZone: "",
  friendZoneBeforeSearch: null,
  editingFriendKey: null,
  clockFriends: loadClockFriends(),
  liveGuild: null,
  liveGuildTimerId: null,
  clockFriendQuery: "",
  clockPlaceId: "",
  searchRegion: "",
  directory: null,
  clockTagFilter: "",
  unsortedExpanded: false,
  expandedClockZones: new Set(),
  classicRankWorld: normalizeClassicRankWorld(safeStorageGet(STORAGE_KEYS.classicRankWorld)),
  classicRankSprites: safeStorageGet(STORAGE_KEYS.classicRankSprites, "1") !== "0",
  spriteCache: new Map(),
  friendHover: null,
  seenSenders: new Set(),
  clock24h: safeStorageGet(STORAGE_KEYS.clock24h, "0") === "1",
  clockTimerId: null,
};

const el = {
  continueWatch: document.getElementById("continueWatch"),
  captureBtn: document.getElementById("captureBtn"),
  captureBtnLabel: document.getElementById("captureBtnLabel"),
  modeSwitch: document.getElementById("modeSwitch"),
  scanOnceBtn: document.getElementById("scanOnceBtn"),
  scanOnceLabel: document.getElementById("scanOnceLabel"),
  sharingStop: document.getElementById("sharingStop"),
  stopCaptureBtn: document.getElementById("stopCaptureBtn"),
  pipBtn: document.getElementById("pipBtn"),
  pipBtnLabel: document.getElementById("pipBtnLabel"),
  drawerBtn: document.getElementById("drawerBtn"),
  settingsDrawer: document.getElementById("settingsDrawer"),
  closeSettingsBtn: document.getElementById("closeSettingsBtn"),
  screenshotModal: document.getElementById("screenshotModal"),
  retakeScreenshot: document.getElementById("retakeScreenshot"),
  chatShell: document.getElementById("chatShell"),
  quickGuideDetails: document.getElementById("quickGuideDetails"),
  desktopPreviewToggleBtn: document.getElementById("desktopPreviewToggleBtn"),
  liveStatePill: document.getElementById("liveStatePill"),
  chatLog: document.getElementById("chatLog"),
  emptyState: document.getElementById("emptyState"),
  emptyMsg: document.getElementById("emptyMsg"),
  emptyAddKeyBtn: document.getElementById("emptyAddKeyBtn"),
  emptyWatchBtn: document.getElementById("emptyWatchBtn"),
  emptyScanBtn: document.getElementById("emptyScanBtn"),
  quickReplies: document.getElementById("quickReplies"),
  autoReplyHint: document.getElementById("autoReplyHint"),
  statusText: document.getElementById("statusText"),
  metricsText: document.getElementById("metricsText"),
  myLangSelect: document.getElementById("myLangSelect"),
  pipCaptureBtn: document.getElementById("pipCaptureBtn"),
  pipModeSwitch: document.getElementById("pipModeSwitch"),
  pipPreviewToggleBtn: document.getElementById("pipPreviewToggleBtn"),
  pipScanOnceBtn: document.getElementById("pipScanOnceBtn"),
  pipStopBtn: document.getElementById("pipStopBtn"),
  autoBanner: document.getElementById("autoBanner"),
  manualBannerBtn: document.getElementById("manualBannerBtn"),
  livePreviewWrap: document.getElementById("livePreviewWrap"),
  livePreviewBtn: document.getElementById("livePreviewBtn"),
  livePreviewCanvas: document.getElementById("livePreviewCanvas"),
  livePreviewBadge: document.getElementById("livePreviewBadge"),
  adjustCropInlineBtn: document.getElementById("adjustCropInlineBtn"),
  showNoticesChk: document.getElementById("showNoticesChk"),
  alsoEnglishChk: document.getElementById("alsoEnglishChk"),
  compactModeChk: document.getElementById("compactModeChk"),
  clearChatBtn: document.getElementById("clearChatBtn"),
  previewWrap: document.getElementById("previewWrap"),
  previewCanvas: document.getElementById("previewCanvas"),
  cropZoomBtn: document.getElementById("cropZoomBtn"),
  cropFullBtn: document.getElementById("cropFullBtn"),
  cropRect: document.getElementById("cropRect"),
  cropPreviewCanvas: document.getElementById("cropPreviewCanvas"),
  presetDefaultBtn: document.getElementById("presetDefaultBtn"),
  presetTallBtn: document.getElementById("presetTallBtn"),
  presetWideBtn: document.getElementById("presetWideBtn"),
  preset4x3Btn: document.getElementById("preset4x3Btn"),
  testImageInput: document.getElementById("testImageInput"),
  pollIntervalSelect: document.getElementById("pollIntervalSelect"),
  soundAlertSelect: document.getElementById("soundAlertSelect"),
  apiKeyInput: document.getElementById("apiKeyInput"),
  geminiEligibilityChk: document.getElementById("geminiEligibilityChk"),
  saveKeyBtn: document.getElementById("saveKeyBtn"),
  clearKeyBtn: document.getElementById("clearKeyBtn"),
  keyFeedback: document.getElementById("keyFeedback"),
  replyLangSelect: document.getElementById("replyLangSelect"),
  replyInput: document.getElementById("replyInput"),
  replyBtn: document.getElementById("replyBtn"),
  replyOutputRow: document.getElementById("replyOutputRow"),
  replyHistoryList: document.getElementById("replyHistoryList"),
  clearRepliesBtn: document.getElementById("clearRepliesBtn"),
  worldClockBar: document.getElementById("worldClockBar"),
  clockViews: document.querySelectorAll("[data-clock-view]"),
  friendsAtlas: document.getElementById("friendsAtlas"),
  clockFriendsMap: document.getElementById("clockFriendsMap"),
  mapZoomOut: document.getElementById("mapZoomOut"),
  mapZoomReset: document.getElementById("mapZoomReset"),
  mapZoomIn: document.getElementById("mapZoomIn"),
  mapPlacement: document.getElementById("mapPlacement"),
  mapPlacementText: document.getElementById("mapPlacementText"),
  mapPlaceSearch: document.getElementById("mapPlaceSearch"),
  mapPlaceSelect: document.getElementById("mapPlaceSelect"),
  mapPlaceConfirm: document.getElementById("mapPlaceConfirm"),
  mapRegionHint: document.getElementById("mapRegionHint"),
  mapCancel: document.getElementById("mapCancel"),
  mapCount: document.getElementById("mapCount"),
  mapFilterChip: document.getElementById("mapFilterChip"),
  mapRegionRoster: document.getElementById("mapRegionRoster"),
  mapRegionName: document.getElementById("mapRegionName"),
  mapRegionCities: document.getElementById("mapRegionCities"),
  mapRegionTime: document.getElementById("mapRegionTime"),
  mapRegionCount: document.getElementById("mapRegionCount"),
  mapRegionFilter: document.getElementById("mapRegionFilter"),
  mapRegionFriends: document.getElementById("mapRegionFriends"),
  mapRegionMore: document.getElementById("mapRegionMore"),
  mapRegionAdd: document.getElementById("mapRegionAdd"),
  mapRegionClose: document.getElementById("mapRegionClose"),
  mapExportModal: document.getElementById("mapExportModal"),
  clockFriendSearch: document.getElementById("clockFriendSearch"),
  clockSearchClear: document.getElementById("clockSearchClear"),
  clockSearchMeta: document.getElementById("clockSearchMeta"),
  clockTagFilter: document.getElementById("clockTagFilter"),
  pinnedClocks: document.getElementById("pinnedClocks"),
  clockGrid: document.getElementById("clockGrid"),
  clockUnsorted: document.getElementById("clockUnsorted"),
  unsortedCount: document.getElementById("unsortedCount"),
  unsortedZoneSelect: document.getElementById("unsortedZoneSelect"),
  unsortedMove: document.getElementById("unsortedMove"),
  unsortedFriends: document.getElementById("unsortedFriends"),
  unsortedMore: document.getElementById("unsortedMore"),
  clockLocalTime: document.getElementById("clockLocalTime"),
  clockLocalZone: document.getElementById("clockLocalZone"),
  clockCard: document.getElementById("clockCard"),
  clockFormats: document.querySelectorAll("[data-clock-format]"),
  clockCount: document.getElementById("clockCount"),
  clockCustomizeBtn: document.getElementById("clockCustomizeBtn"),
  liveGuildBanner: document.getElementById("liveGuildBanner"),
  liveGuildTitle: document.getElementById("liveGuildTitle"),
  liveGuildMeta: document.getElementById("liveGuildMeta"),
  liveGuildRefresh: document.getElementById("liveGuildRefresh"),
  liveGuildSync: document.getElementById("liveGuildSync"),
  liveGuildExit: document.getElementById("liveGuildExit"),
  buddyImportPanel: document.getElementById("buddyImportPanel"),
  clockCustomizeModal: document.getElementById("clockCustomizeModal"),
  clockMap: document.getElementById("clockMap"),
  clockCitySearch: document.getElementById("clockCitySearch"),
  clockCityHint: document.getElementById("clockCityHint"),
  clockSelection: document.getElementById("clockSelection"),
  clockChoose: document.getElementById("clockChoose"),
  clockInspector: document.getElementById("clockInspector"),
  clockName: document.getElementById("clockName"),
  clockCities: document.getElementById("clockCities"),
  clockReading: document.getElementById("clockReading"),
  clockCue: document.getElementById("clockCue"),
  clockResetBtn: document.getElementById("clockResetBtn"),
  clockWorlds: document.querySelectorAll("[data-clock-world]"),
  clockSpritesToggle: document.getElementById("clockSpritesToggle"),
  friendHoverCard: document.getElementById("friendHoverCard"),
  friendDialog: document.getElementById("friendDialog"),
  friendForm: document.getElementById("friendForm"),
  friendTitle: document.getElementById("friendTitle"),
  friendName: document.getElementById("friendName"),
  friendZone: document.getElementById("friendZone"),
  friendCitySearch: document.getElementById("friendCitySearch"),
  friendCityHint: document.getElementById("friendCityHint"),
  friendZoneNote: document.getElementById("friendZoneNote"),
  friendWorld: document.getElementById("friendWorld"),
  friendTag: document.getElementById("friendTag"),
  friendCancel: document.getElementById("friendCancel"),
  video: document.getElementById("captureVideo"),
  workCanvas: document.getElementById("workCanvas"),
  stickToBottom: true,
  isPip: false,
};

function normalizeReplyHistory(items) {
  const pinned = [];
  const unpinned = [];
  let latest;
  for (const x of items) {
    if (!x || typeof x.pasteText !== "string" || !x.pasteText.trim()) continue;
    const item = {
      pasteText: x.pasteText,
      nativeLabel: typeof x.nativeLabel === "string" ? x.nativeLabel : "",
      targetLang: typeof x.targetLang === "string" ? x.targetLang : "",
      sourceText: typeof x.sourceText === "string" ? x.sourceText : "",
      pinned: Boolean(x.pinned),
    };
    if (item.pinned && pinned.length >= MAX_PINNED_REPLIES) continue;
    // New translations are prepended. Keep the latest ahead of any recently unpinned replies.
    if (!latest && x.latest === true) latest = item;
    if (item.pinned) {
      pinned.push(item);
    } else if (item === latest) {
      unpinned.unshift(item);
    } else if (unpinned.length < MAX_REPLY_HISTORY) {
      unpinned.push(item);
    }
  }
  // Older saves grouped pins first and didn't record which translation was newest.
  latest ??= unpinned[0] || pinned[0];
  if (latest) latest.latest = true;
  return [...pinned, ...unpinned.slice(0, MAX_REPLY_HISTORY)];
}

function loadReplyHistory() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.replyHistory);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return normalizeReplyHistory(parsed);
  } catch {
    return [];
  }
}

function saveReplyHistory() {
  state.replyHistory = normalizeReplyHistory(state.replyHistory);
  state.repliesLocalOnly = safeStorageSet(STORAGE_KEYS.replyHistory, JSON.stringify(state.replyHistory)) === false;
}

function loadClockIds() {
  const valid = new Set(WORLD_CLOCK_ZONES.map((z) => z.id));
  try {
    const raw = safeStorageGet(STORAGE_KEYS.clocks, "");
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        // Japan keeps the old UTC+9 clock in the roomy layout. Friends retain the original Seoul assignment.
        const ids = parsed.filter((id) => typeof id === "string")
          .map((id) => id === "kr-jp" ? "jp" : LEGACY_CLOCK_IDS[id] ?? id);
        const cleaned = [...new Set(ids.filter((id) => valid.has(id)))].slice(0, MAX_CLOCK_ZONES);
        if (cleaned.length) {
          const migrated = JSON.stringify(cleaned);
          if (migrated !== raw) safeStorageSet(STORAGE_KEYS.clocks, migrated);
          return cleaned;
        }
      }
    }
  } catch {}
  return [...DEFAULT_CLOCK_IDS];
}

function saveClockIds() {
  if (state.liveGuild) return;
  safeStorageSet(STORAGE_KEYS.clocks, JSON.stringify(state.clockIds));
}

function normalizeClockFriends(items) {
  if (!Array.isArray(items)) return [];
  const friends = new Map();
  for (const item of items) {
    const name = cleanFriendName(item?.name);
    if (!name || typeof item.zoneId !== "string") continue;
    const key = name.toLowerCase();
    if (friends.size >= MAX_CLOCK_FRIENDS && !friends.has(key)) continue;
    const id = LEGACY_CLOCK_IDS[item.zoneId] ?? item.zoneId;
    // A partial duplicate in storage must not erase an earlier assignment or tag.
    const prior = friends.get(key);
    const zoneId = WORLD_CLOCK_ZONES.some(zone => zone.id === id) ? id : prior?.zoneId ?? "";
    const tag = cleanFriendText(item.tag) || prior?.tag;
    friends.set(key, tag ? { name, zoneId, tag } : { name, zoneId });
  }
  return [...friends.values()];
}

function loadClockFriends() {
  try {
    return normalizeClockFriends(JSON.parse(safeStorageGet(STORAGE_KEYS.clockFriends, "[]")));
  } catch {
    return [];
  }
}

function normalizeClassicRankWorld(world) {
  return world === "zenith" ? "zenith" : "windia";
}

function buildClassicRankProfileUrl(name, world) {
  return `https://classicrank.com/user/${normalizeClassicRankWorld(world)}/${encodeURIComponent(name)}`;
}

function buildClassicRankAvatarUrl(name, world) {
  return `https://classicrank.com/api/avatar/${normalizeClassicRankWorld(world)}/${encodeURIComponent(name)}`;
}

function suggestClockZone(lang, fallback) {
  // Reply detection suppresses EN when it is already the user's language.
  const detected = normalizeDetectedLang(lang) || lang?.toUpperCase();
  const code = detected === "ZH-Pinyin" ? "ZH" : detected;
  if (code === "EN") return "us-west";
  if (code === "FR") return "eu-central";
  return WORLD_CLOCK_ZONES.find((zone) => zone.langs.includes(code))?.id ?? fallback;
}

function suggestZoneFromBuddyGroup(group) {
  const hints = {
    "sea-east": "sg singapore singaporean my malaysia malaysian kl sgt utc+8 sea-east",
    "cn-tw": "cn china chinese shanghai beijing hk hongkong cst-cn",
    ph: "ph philippines filipino pinoy manila pht",
    "sea-west": "th thai thailand bkk bangkok vn viet vietnam vietnamese hanoi sea-west",
    id: "id indonesia indonesian indo jakarta wib",
    kr: "kr korea korean seoul kst", jp: "jp japan japanese tokyo jst",
    ca: "canada canadian canadians cad toronto montreal montréal quebec québec ottawa vancouver calgary edmonton winnipeg",
    "us-west": "usw uswest west pt pst pdt la sf cali california pacific", "us-mountain": "mt mst mdt mountain",
    "us-central": "ct cst cdt central", "us-east": "use useast east et est edt ny nyc eastern",
    "us-hawaii": "hi hawaii hst", "us-alaska": "ak alaska akt akst akdt",
    "eu-central": "eu cet cest de fr es nl pl it", uk: "uk gmt bst london",
    au: "au aus syd aest aedt", nz: "nz auckland nzst nzdt",
    "eu-east": "eu-east eet eest helsinki finland greece", "co-pe": "co-pe colombia peru bogota lima",
    br: "br brazil brt argentina arg", mx: "mx mexico", il: "il israel",
    tr: "tr turkey istanbul trt", ru: "ru russia moscow msk",
    sa: "sa saudi riyadh doha kuwait", ir: "ir iran", utc: "utc server",
  };
  // Short codes like MY and PT also occur in ordinary names like "My Guild" and "LPQ PT".
  const exactOnly = ["my", "pt", "use", "hi", "it", "id", "de", "la", "es", "et"];
  const label = group.trim().toLowerCase();
  const tokens = label.match(/(?:sea-west|sea-east|eu-east|co-pe|cst-cn)\b|utc[+-]\d+|[\p{L}\d]+/gu) ?? [];
  const social = ["guild", "friends", "friend", "bl", "buddy", "buddies", "party", "crew", "clan", "squad", "team", "maplers", "players"];
  // Prefer Atlantic even in labels like "Canada Atlantic".
  if (tokens.some(token => ["atlantic", "halifax", "maritimes", "ast", "adt"].includes(token))) return "ca-atlantic";
  if (["ca", "can"].includes(label) || (tokens.length === 2 && tokens.some(token => ["ca", "can"].includes(token))
    && tokens.some(token => social.includes(token)))) return "ca";
  const qualified = tokens.some(token => ["us", "na", "usa"].includes(token));
  const genericUS = tokens.includes("usa") || (qualified && (tokens.length === 1 || tokens.some(token => social.includes(token))));
  let america = false;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "hong" && tokens[i + 1] === "kong") return "cn-tw";
    // Skip the pair so "Central America" doesn't match US Central either.
    if (["south", "latin", "central"].includes(token) && tokens[i + 1] === "america") {
      i++;
      continue;
    }
    if (token === "america") america = true;
    if (token !== label && exactOnly.includes(token) && !(qualified && ["la", "pt", "et", "hi"].includes(token))) continue;
    for (const [id, aliases] of Object.entries(hints)) {
      if (aliases.split(" ").includes(token)) return id;
    }
  }
  return genericUS || america ? "us-any" : "";
}

function getPacificDateKey() {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function getDailyUsage() {
  const today = getPacificDateKey();
  try {
    const raw = safeStorageGet(STORAGE_KEYS.dailyUsage, "");
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.date === today) {
        return {
          date: today,
          scans: Number(parsed.scans) || 0,
          replies: Number(parsed.replies) || 0,
          attempts: Number(parsed.attempts) || 0,
        };
      }
    }
  } catch {}
  return { date: today, scans: 0, replies: 0, attempts: 0 };
}

function recordDailyUsage(kind) {
  const usage = getDailyUsage();
  if (kind === "attempt") usage.attempts++;
  else if (kind === "reply") usage.replies++;
  else usage.scans++;
  safeStorageSet(STORAGE_KEYS.dailyUsage, JSON.stringify(usage));
  return usage;
}

function playAlertChime(isWhisper) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!state.audioCtx) state.audioCtx = new AudioCtx();
    const ctx = state.audioCtx;
    if (ctx.state === "suspended") ctx.resume().catch(() => {});

    const now = ctx.currentTime;
    const playTone = (freq, start, dur, peak) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(peak, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + dur + 0.02);
    };

    if (isWhisper) {
      playTone(880, now, 0.09, 0.07);
      playTone(1174.66, now + 0.085, 0.12, 0.075);
    } else {
      playTone(659.25, now, 0.11, 0.055);
    }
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
  drawPreviewFrame();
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

function setStatus(text, isError = false, showInfo = false) {
  const showInline = Boolean((isError || showInfo) && text);
  for (const s of getAllShells()) {
    s.statusText.textContent = showInline ? `· ${text}` : "";
    s.statusText.classList.toggle("hidden", !showInline);
    s.statusText.classList.toggle("error", isError);
    pinToBottomIfSticky(s);
  }
}

function updateEmptyMessage(shell) {
  const ready = hasSource();
  if (shell.isPip) {
    shell.emptyMsg.textContent = !state.provider && !state.customApiKey ? "Choose a translator in Settings."
      : !ready ? "Watch a MapleStory window to start."
      : state.live ? "Auto is watching for new chat." : "Click Scan to translate chat.";
    return;
  }
  const step = !state.provider && !state.customApiKey ? 0 : !ready ? 1 : 2;
  [shell.emptyAddKeyBtn, shell.emptyWatchBtn, shell.emptyScanBtn].forEach((button, i) => {
    button.disabled = i !== step || (i === 2 && state.inFlight);
    button.setAttribute("aria-current", i === step ? "step" : "false");
    button.classList.toggle("done", i < step);
    button.querySelector("span").textContent = i < step ? "✓" : String(i + 1);
  });
}

function updateControlsUI() {
  const ready = hasSource();
  const watching = Boolean(state.stream);
  el.desktopPreviewToggleBtn.textContent = state.desktopShowPreview ? "Hide preview" : "Preview hidden · Click to expand";
  el.desktopPreviewToggleBtn.setAttribute("aria-expanded", String(state.desktopShowPreview));

  el.captureBtn.classList.toggle("hidden", watching);
  el.scanOnceBtn.classList.toggle("hidden", !ready);
  el.modeSwitch?.classList.toggle("hidden", !watching);
  el.sharingStop.classList.toggle("hidden", !watching);
  el.stopCaptureBtn.classList.toggle("hidden", !watching);
  el.retakeScreenshot.classList.toggle("hidden", !watching || !el.video.videoWidth);

  const primary = !!(state.provider || state.customApiKey) && !el.emptyState.isConnected;
  el.captureBtn.classList.toggle("btn-primary", primary && !ready);
  el.captureBtn.classList.toggle("btn-secondary", !primary || ready);
  el.scanOnceBtn.classList.toggle("btn-primary", primary && !state.live);
  el.scanOnceBtn.classList.toggle("btn-ghost", !primary || state.live);
  el.scanOnceBtn.disabled = !ready;
  el.scanOnceBtn.setAttribute("aria-disabled", String(!ready || state.inFlight));
  el.scanOnceBtn.setAttribute("aria-busy", String(state.inFlight));
  if (el.scanOnceLabel) {
    el.scanOnceLabel.textContent = state.inFlight ? "Scanning…" : "Scan Chat";
  }
  el.modeSwitch?.querySelectorAll("[data-mode]").forEach((btn) => {
    const active = watching && btn.dataset.mode === state.captureMode;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });

  const visualState = state.retrying ? "retrying"
    : state.live ? "live"
    : watching ? "ready"
    : state.staticImage ? "test"
    : "off";
  const pillText = { off: "OFF", ready: "MANUAL", live: "AUTO", retrying: "RETRYING", test: "TEST" }[visualState];
  updateQuotaUI();

  for (const s of getAllShells()) {
    s.chatShell.classList.remove("state-off", "state-ready", "state-live", "state-retrying", "state-test");
    s.chatShell.classList.add(`state-${visualState}`);
    if (s.liveStatePill) {
      s.liveStatePill.className = `live-state-pill ${visualState}${state.inFlight ? " busy" : ""}`;
      // Hide redundant state pill in compact PiP header when connected (mode switch + top bar show state)
      s.liveStatePill.classList.toggle("hidden", Boolean(s.isPip && watching && !state.fullScreenShare));
      const lbl = s.liveStatePill.querySelector(".pill-label");
      if (lbl) lbl.textContent = watching && state.fullScreenShare ? "FULL SCREEN · " + pillText : pillText;
    }
    s.pipCaptureBtn.classList.toggle("hidden", watching);
    s.pipScanOnceBtn.classList.toggle("hidden", !ready);
    s.pipModeSwitch?.classList.toggle("hidden", !watching);
    if (s.pipPreviewToggleBtn) {
      s.pipPreviewToggleBtn.classList.toggle("hidden", !ready);
      s.pipPreviewToggleBtn.classList.toggle("active", state.pipShowPreview);
      s.pipPreviewToggleBtn.setAttribute("aria-pressed", String(state.pipShowPreview));
    }
    s.pipStopBtn.classList.toggle("hidden", !watching);

    s.pipScanOnceBtn.classList.toggle("mini-btn-accent", !state.live);
    s.pipScanOnceBtn.disabled = !ready;
    s.pipScanOnceBtn.setAttribute("aria-disabled", String(!ready || state.inFlight));
    s.pipScanOnceBtn.setAttribute("aria-busy", String(state.inFlight));
    s.pipScanOnceBtn.textContent = state.inFlight ? "…" : "Scan";
    s.pipModeSwitch?.querySelectorAll("[data-mode]").forEach((btn) => {
      const active = watching && btn.dataset.mode === state.captureMode;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    });

    if (s.autoBanner) {
      s.autoBanner.classList.toggle("hidden", !state.live);
    }
    if (s.livePreviewWrap) {
      const showPreview = ready && (!s.isPip || state.pipShowPreview);
      s.livePreviewWrap.classList.toggle("hidden", !showPreview);
    }
    if (s.chatLog) {
      s.chatLog.classList.toggle("hide-original", state.compactMode);
    }
    if (s.livePreviewBtn) {
      // PiP clones the desktop DOM, including any hidden class on the scan button.
      s.livePreviewBtn.classList.toggle("hidden", !s.isPip && !state.desktopShowPreview);
      s.livePreviewBtn.disabled = !ready;
      s.livePreviewBtn.setAttribute("aria-disabled", String(!ready || state.inFlight));
      s.livePreviewBtn.setAttribute("aria-busy", String(state.inFlight));
      s.livePreviewBtn.setAttribute("aria-label", state.inFlight ? "Scanning chat box…" : "Click to scan chat box");
      s.livePreviewBtn.classList.toggle("scanning", state.inFlight);
    }
    if (s.livePreviewBadge) {
      s.livePreviewBadge.textContent = state.inFlight ? "Scanning…" : "Click to scan";
    }
    updateEmptyMessage(s);
  }
}

function updateQuotaUI(usage = getDailyUsage()) {
  const dailyTotal = usage.scans + usage.replies;
  const metricsTooltip = `Local estimate · ${usage.attempts || 0} translation requests attempted (includes retries and key checks). Completed today (resets midnight PT): ${usage.scans} scan${usage.scans === 1 ? "" : "s"}, ${usage.replies} repl${usage.replies === 1 ? "y" : "ies"} · This session: ${state.scanCount} scan${state.scanCount === 1 ? "" : "s"}`;
  for (const s of getAllShells()) {
    s.metricsText.textContent = (state.provider ? providerNames[state.provider] + " · " : "") + `${dailyTotal} completed · ${usage.attempts || 0} attempts`;
    s.metricsText.title = metricsTooltip;
  }
}

window.addEventListener("ml:translation-attempt", () => updateQuotaUI(recordDailyUsage("attempt")));
window.addEventListener("ml:gemini-attempt", () => updateQuotaUI(recordDailyUsage("attempt")));

function initChatThemes() {
  const grid = document.getElementById("chatThemes");
  function applyTheme(id) {
    for (const { chatShell } of getAllShells()) chatShell.dataset.chatTheme = id;
    for (const button of grid.children) {
      button.setAttribute("aria-pressed", String(button.dataset.chatTheme === id));
    }
  }

  for (const { id, label } of CHAT_THEMES) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.chatTheme = id;
    button.textContent = label;
    button.addEventListener("click", () => {
      applyTheme(id);
      safeStorageSet(STORAGE_KEYS.chatTheme, id);
    });
    grid.append(button);
  }
  applyTheme(normalizeChatTheme(safeStorageGet(STORAGE_KEYS.chatTheme)));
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
    for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close();
    el.settingsDrawer.showModal();
  }
  el.drawerBtn.setAttribute("aria-expanded", "true");
  el.settingsDrawer.querySelectorAll(".drawer-tab").forEach((btn) => {
    const active = btn.dataset.dtab === tabName;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
    btn.tabIndex = active ? 0 : -1;
  });
  el.settingsDrawer.querySelectorAll(".drawer-pane").forEach((pane) => {
    pane.classList.toggle("hidden", pane.id !== `pane-${tabName}`);
  });
  if (tabName === "crop") setCropZoom(true);
  if (tabName === "apikey") loadChatProviders();
}

function updateKeyBadge() {
  document.getElementById("buddyAddKey").hidden = !!state.customApiKey;
  el.clearKeyBtn.classList.toggle("hidden", !state.customApiKey);
  for (const s of getAllShells()) {
    updateEmptyMessage(s);
  }
}

function setKeyFeedback(text, kind = "") {
  el.continueWatch.classList.add("hidden");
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

async function startCapture(evt, signal) {
  function failed(message, cancelled = false) {
    setStatus(message, !cancelled, cancelled);
    notifyCapture(message);
  }
  const callerWin = evt?.view || window;
  const mediaDevices = callerWin.navigator?.mediaDevices || navigator.mediaDevices;
  if (!mediaDevices?.getDisplayMedia) {
    failed("Screen capture requires Chrome, Edge, or Brave desktop.");
    return;
  }

  let stream;
  try {
    stream = await mediaDevices.getDisplayMedia({
      video: {
        displaySurface: "window",
        frameRate: { ideal: 10, max: 15 },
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
      failed("Window selection cancelled or blocked by browser.", true);
    } else {
      failed(`Capture error: ${err.message}`);
    }
    return;
  }

  const [track] = stream.getVideoTracks();
  const surface = track.getSettings?.().displaySurface;
  if (signal?.aborted || surface === "browser") {
    stream.getTracks().forEach((t) => t.stop());
    if (!signal?.aborted) failed("Please select your MapleStory PC Window or Screen (not a browser tab).");
    return;
  }

  if (surface === "monitor" && !callerWin.confirm("You selected your entire screen. Other apps, messages and notifications over the game may be sent to your selected provider during scans, including automatic scans. Share only the game window for privacy. Continue sharing the entire screen?")) {
    stream.getTracks().forEach(t => t.stop());
    failed("Choose the MapleStory window to continue.", true);
    return;
  }

  const hadPriorSource = Boolean(state.staticImage);
  stopCapture();
  state.staticImage = null;
  state.tempCrop = null;
  if (hadPriorSource) {
    state.dismissedKeys.clear();
    resetChatMessages();
  } else {
    resetAutoReplyLanguage();
  }
  state.stream = stream;
  state.fullScreenShare = surface === "monitor";
  if (el.sharingStop) el.sharingStop.title = state.fullScreenShare ? "Entire screen shared. Stop sharing" : "Stop sharing window";
  state.streamOwnerWin = callerWin;
  state.lastDiffSnap = null;

  track.addEventListener("ended", () => {
    if (state.stream !== stream) return;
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
      buddyImporter.syncCapture();
    }
    failed(`Could not start video preview: ${err.message}`);
    updateControlsUI();
    return;
  }

  if (state.stream !== stream) return;
  // Auto-select 4:3 preset on first capture if user hasn't saved a custom crop yet
  if (
    !safeStorageGet(STORAGE_KEYS.crop, "") &&
    el.video.videoWidth > 0 &&
    el.video.videoHeight > 0 &&
    el.video.videoWidth / el.video.videoHeight < 1.5
  ) {
    state.crop = { ...PRESETS.default4x3 };
    updateCropOverlay();
  }
  setCaptureMode("manual");
  notifyCapture();
}

// Queue verification shares the same video, including captures started in the pop-out.
function notifyCapture(error = "") {
  el.video.dispatchEvent(new CustomEvent("capturechange", { detail: error }));
}

function cancelChatScan() {
  state.captureGen++;
  state.abortController?.abort();
  state.abortController = null;
  state.inFlight = false;
  state.autoScanInFlight = false;
}

function clearAutoTimers() {
  clearInterval(state.timerId);
  clearTimeout(state.backoffTimerId);
  clearTimeout(state.settleTimerId);
  clearTimeout(state.hiddenAutoTimerId);
  state.timerId = state.backoffTimerId = state.settleTimerId = state.hiddenAutoTimerId = null;
  state.retrying = false;
}

function stopCapture() {
  const wasSharing = Boolean(state.stream);
  cancelChatScan();
  clearAutoTimers();
  state.previewLoopGen++;
  state.scannedSource = false;
  state.desktopShowPreview = safeStorageGet(STORAGE_KEYS.desktopShowPreview, "1") === "1";
  state.captureMode = "manual";
  state.live = false;
  if (state.stream) {
    state.stream.getTracks().forEach((t) => t.stop());
    state.stream = null;
  }
  state.streamOwnerWin = null;
  el.video.srcObject = null;
  state.fullScreenShare = false;
  if (wasSharing) notifyCapture();
  buddyImporter.syncCapture();
  clearLivePreview();
  updateControlsUI();
}

function setCaptureMode(mode) {
  if (mode === "auto" && state.provider) {
    setStatus("Select Gemini in Settings for continuous Auto scans.", true);
    return;
  }
  state.captureMode = state.stream && mode === "auto" ? "auto" : "manual";
  state.live = state.captureMode === "auto";
  clearAutoTimers();
  if (!state.live && state.autoScanInFlight) cancelChatScan();
  buddyImporter.syncCapture();

  if (state.stream) {
    renderLivePreview();
    startPreviewLoop();
    if (state.live) {
      setStatus("Auto ON — watching player chat");
      state.timerId = setInterval(() => scanFrame(), state.pollMs);
      checkAutoVisibility();
      scanFrame({ refresh: !state.lastDiffSnap || state.pendingRelabel, settled: true });
    } else {
      setStatus("Manual — click Scan Chat or the preview to translate");
    }
  }
  updateControlsUI();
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
  if (!state.desktopShowPreview && !(state.pipEls && state.pipShowPreview)) return;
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
  if (pipCanvas && state.pipWindow && !state.pipWindow.closed && state.pipShowPreview) {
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

  // Cyan / aqua alliance chat
  if (g >= 180 && b >= 180 && r <= 130) return 1;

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

// Full-screen PNGs use a separate frame and never pass through the live crop or chat log.
function wrapScreenshotText(text, width, measure) {
  const lines = [];
  let line = "";
  for (const word of text.trim().split(/\s+/)) {
    const next = line ? line + " " + word : word;
    if (measure(next) <= width) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    line = word;
    if (measure(word) <= width) continue;

    // Split long tokens and unspaced scripts without breaking combining marks or emoji.
    line = "";
    for (const { segment } of new Intl.Segmenter().segment(word)) {
      if (line && measure(line + segment) > width) {
        lines.push(line);
        line = "";
      }
      line += segment;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function layoutScreenshotStrip(messages, width, size, measure) {
  const rows = [];
  const step = Math.ceil(size * 1.45);
  let y = step * 2;
  function add(text, channel, pill = "") {
    const x = pill ? size * 8 : size;
    for (const line of wrapScreenshotText(text, width - x - size, measure)) {
      rows.push({ line, x, y, channel, pill });
      pill = "";
      y += step;
    }
  }
  for (const m of messages) {
    if (!m.original.trim()) continue;
    const time = m.timestamp ? `[${m.timestamp}] ` : "";
    const sender = m.sender ? `${m.sender}: ` : "";
    add(time + sender + m.original, m.channel);
    if (m.translation) add(m.translation, "", m.lang || "TR");
    if (m.englishTranslation && m.englishTranslation !== m.original) add(m.englishTranslation, "", "EN");
    y += Math.round(size / 3);
  }
  return { rows, height: rows.length ? y : 0 };
}

function drawScreenshot(canvas, frame, messages) {
  const ctx = canvas.getContext("2d");
  const width = Math.max(400, frame.width);
  const scale = frame.width / width;
  const size = Math.max(15, Math.round(width / 72));
  const font = `600 ${size}px "Segoe UI", sans-serif`;
  ctx.font = font;
  const { rows, height } = layoutScreenshotStrip(messages, width, size, text => ctx.measureText(text).width);
  const outputHeight = frame.height + Math.ceil(height * scale);
  if (outputHeight > 32767 || frame.width * outputHeight > 64_000_000) return false;
  canvas.width = frame.width;
  canvas.height = outputHeight;
  ctx.drawImage(frame, 0, 0);
  if (!height) return true;

  ctx.translate(0, frame.height);
  ctx.scale(scale, scale);
  ctx.fillStyle = "#171b24";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#bf4317";
  ctx.fillRect(0, 0, width, Math.ceil(size / 6));
  ctx.textBaseline = "middle";
  ctx.font = `700 ${size}px "Segoe UI", sans-serif`;
  ctx.fillStyle = "#ffbc89";
  ctx.fillText("MapleLounge Translation  ·  maplelounge.app", size, size * 1.35, width - size * 2);

  const colors = getComputedStyle(document.documentElement);
  for (const { line, x, y, channel, pill } of rows) {
    if (pill) {
      ctx.fillStyle = "#354155";
      ctx.beginPath();
      ctx.roundRect(size * 2, y - size * 0.6, size * 5.5, size * 1.2, size * 0.4);
      ctx.fill();
      ctx.font = `700 ${Math.round(size * 0.78)}px "Segoe UI", sans-serif`;
      ctx.textAlign = "center";
      ctx.fillStyle = "#dceaff";
      ctx.fillText(pill, size * 4.75, y, size * 5);
    }
    ctx.font = font;
    ctx.textAlign = "left";
    ctx.fillStyle = colors.getPropertyValue("--ms-" + channel) || "#ffffff";
    ctx.fillText(line, x, y);
  }
  return true;
}

function encodeScreenshot(frame) {
  const input = document.createElement("canvas");
  const width = frame.videoWidth || frame.width;
  const height = frame.videoHeight || frame.height;
  const scale = Math.min(1, 1600 / width, 1600 / height);
  input.width = Math.max(1, Math.round(width * scale));
  input.height = Math.max(1, Math.round(height * scale));
  const ctx = input.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(frame, 0, 0, input.width, input.height);
  return encodeCrispImage(input);
}

function getClipboardImage(event) {
  const data = event.clipboardData;
  return [...(data?.files ?? [])].find(file => file.type.startsWith("image/"))
    ?? [...(data?.items ?? [])].find(item => item.kind === "file" && item.type.startsWith("image/"))?.getAsFile();
}

function recordImageScan() {
  state.scanCount++;
  updateQuotaUI(recordDailyUsage("scan"));
}

function initScreenshot() {
  const modal = el.screenshotModal;
  const canvas = document.getElementById("screenshotCanvas");
  const empty = document.getElementById("screenshotEmpty");
  const file = document.getElementById("screenshotFile");
  const translate = document.getElementById("translateScreenshot");
  const strip = document.getElementById("includeStrip");
  const copy = document.getElementById("copyScreenshot");
  const save = document.getElementById("saveScreenshot");
  const status = document.getElementById("screenshotStatus");
  const frame = document.createElement("canvas");
  let messages = [];
  let generation = 0;
  let request = null;
  let downloadUrl = null;

  function report(text, error = false) {
    status.textContent = text;
    status.classList.toggle("error", error);
  }

  function releaseDownload() {
    if (downloadUrl) URL.revokeObjectURL(downloadUrl);
    downloadUrl = null;
  }

  function reset() {
    generation++;
    request?.abort();
    request = null;
    releaseDownload();
    messages = [];
    canvas.width = canvas.height = 0;
    frame.width = frame.height = 0;
    empty.hidden = false;
    canvas.hidden = true;
    strip.checked = false;
    translate.disabled = strip.disabled = copy.disabled = save.disabled = true;
    report("");
  }

  function render() {
    if (!drawScreenshot(canvas, frame, strip.checked ? messages : [])) {
      strip.checked = false;
      drawScreenshot(canvas, frame, []);
      report("The strip is too large for this PNG. You can still export the original screenshot.", true);
      return;
    }
    canvas.hidden = false;
    empty.hidden = true;
    copy.disabled = save.disabled = false;
    report(`${canvas.width} × ${canvas.height} PNG`);
  }

  async function loadImage(imageFile) {
    reset();
    const gen = generation;
    let bitmap;
    try {
      if (imageFile) {
        report("Reading image…");
        bitmap = await createImageBitmap(imageFile);
        if (gen !== generation || !modal.open) return;
      } else if (!state.stream || !el.video.videoWidth) {
        return;
      }
      const width = bitmap ? bitmap.width : el.video.videoWidth;
      const height = bitmap ? bitmap.height : el.video.videoHeight;
      if (width * height > 32_000_000 || Math.max(width, height) > 16384) {
        report("Choose an image up to 32 megapixels and 16,384 pixels per side.", true);
        return;
      }
      frame.width = width;
      frame.height = height;
      frame.getContext("2d").drawImage(bitmap || el.video, 0, 0);
      render();
      translate.disabled = false;
    } catch {
      if (gen === generation) report("Couldn’t read that image. Try a PNG or JPEG.", true);
    } finally {
      bitmap?.close();
    }
  }

  translate.addEventListener("click", async () => {
    const gen = generation;
    const controller = new AbortController();
    request = controller;
    const timeout = setTimeout(() => controller.abort(), 45_000);
    translate.disabled = strip.disabled = copy.disabled = save.disabled = true;
    report("Translating full screen…");
    try {
      const data = await translateChatImage({
        provider: state.provider, apiKey: !state.provider || state.provider === "priority" ? state.customApiKey : undefined,
        providerKeys: state.providerKeys, allowPaid: state.allowPaid,
        image: encodeScreenshot(frame),
        targetLang: state.myLang,
        alsoEnglish: state.alsoEnglish,
        includeNotices: state.showNotices,
        fullScreen: true,
        signal: controller.signal,
      });
      if (gen !== generation || !modal.open) return;
      if (!data.ok) {
        if (data.code === "NO_API_KEY") {
          report("Choose a provider in Settings → Translator & Key before translating.", true);
          return;
        }
        if (state.live && data.code === "GEMINI_QUOTA_DAILY") setCaptureMode("manual");
        const retry = data.code === "GEMINI_RATE_LIMITED_RPM" && data.retryAfterMs
          ? ` Retry in ${Math.ceil(data.retryAfterMs / 1000)}s.` : "";
        report(data.error + retry, true);
        return;
      }
      recordImageScan();
      globalThis.dispatchEvent?.(new Event("ml:image"));
      messages = data.messages;
      strip.checked = messages.length > 0;
      render();
      if (!messages.length) report("No readable chat found. You can still copy or save the screenshot.");
    } catch {
      if (gen === generation) {
        report(controller.signal.aborted ? "Translation timed out." : "Translation failed. Check your connection and try again.", true);
      }
    } finally {
      clearTimeout(timeout);
      if (gen === generation) {
        request = null;
        translate.disabled = copy.disabled = save.disabled = false;
        strip.disabled = !messages.length;
      }
    }
  });

  async function exportPng(toClipboard) {
    const gen = generation;
    copy.disabled = save.disabled = strip.disabled = translate.disabled = true;
    try {
      const blobPromise = new Promise(resolve => canvas.toBlob(resolve, "image/png"));
      if (toClipboard) {
        // WebKit requires write() during the activating click, before encoding finishes.
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blobPromise })]);
        if (gen === generation) report("Copied PNG");
      } else {
        const blob = await blobPromise;
        if (gen !== generation || !modal.open) return;
        if (!blob) return report("Couldn’t encode this PNG. Try a smaller image.", true);
        releaseDownload();
        const link = document.createElement("a");
        const now = new Date();
        const pad = n => String(n).padStart(2, "0");
        const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(pad).join("");
        const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(pad).join("");
        link.download = `maplelounge-${date}-${time}.png`;
        link.href = downloadUrl = URL.createObjectURL(blob);
        link.click();
        setTimeout(() => {
          if (downloadUrl === link.href) releaseDownload();
        }, 1000);
      }
    } catch {
      if (gen === generation) report(toClipboard ? "Image copy unavailable. Use Save PNG instead." : "Couldn’t save PNG.", true);
    } finally {
      if (gen === generation) {
        translate.disabled = copy.disabled = save.disabled = false;
        strip.disabled = !messages.length;
      }
    }
  }

  document.getElementById("screenshotBtn").addEventListener("click", () => {
    modal.showModal();
    loadImage();
  });
  modal.querySelector(".modal-close").addEventListener("click", () => modal.close());
  modal.addEventListener("close", reset);
  window.addEventListener("ml:keychange", () => { reset(); modal.close(); });
  el.retakeScreenshot.addEventListener("click", () => loadImage());
  document.getElementById("chooseScreenshot").addEventListener("click", () => file.click());
  file.addEventListener("change", () => {
    if (file.files[0] && modal.open) loadImage(file.files[0]);
    file.value = "";
  });
  document.addEventListener("paste", event => {
    if (!modal.open) return;
    const image = getClipboardImage(event);
    if (!image) return;
    event.preventDefault();
    loadImage(image);
  });
  strip.addEventListener("change", render);
  copy.addEventListener("click", () => exportPng(true));
  save.addEventListener("click", () => exportPng(false));
}

function scheduleLiveBackoff(gen, statusPrefix, isRateLimit = false, retryAfterMs = 0) {
  if (state.timerId) {
    clearInterval(state.timerId);
    state.timerId = null;
  }
  if (state.backoffTimerId) {
    clearTimeout(state.backoffTimerId);
    state.backoffTimerId = null;
  }
  if (state.settleTimerId) {
    clearTimeout(state.settleTimerId);
    state.settleTimerId = null;
  }
  state.retrying = true;
  const baseMs = isRateLimit ? 8000 : 6000;
  const expMs = Math.min(60_000, baseMs * Math.pow(2, Math.min(state.backoffCount, 3)));
  const waitMs = Math.max(Math.round(expMs + Math.random() * 1500), retryAfterMs || 0);
  state.backoffCount++;
  setStatus(`${statusPrefix} — retrying in ${Math.round(waitMs / 1000)}s…`, true);
  updateControlsUI();
  state.backoffTimerId = setTimeout(() => {
    state.backoffTimerId = null;
    state.retrying = false;
    if (state.live && gen === state.captureGen) {
      if (state.timerId) clearInterval(state.timerId);
      state.timerId = setInterval(() => scanFrame({ force: false }), state.pollMs);
      scanFrame({ force: false, settled: true });
    }
    updateControlsUI();
  }, waitMs);
}

const MIN_LIVE_SCAN_GAP_MS = 4000;

// Only an explicit user scan may bypass the recording guard. Auto can refresh
// the initial frame or a changed language without waiting for a pixel diff.
async function scanFrame({ force = false, refresh = false, allowUpdate = false, settled = false } = {}) {
  if (state.stream) {
    const track = state.stream.getVideoTracks()[0];
    if (!track || track.readyState === "ended") {
      stopCapture();
      setStatus("Stopped sharing");
      return;
    }
  }
  if (!hasSource() || state.inFlight) return;
  if (!force && (buddyImporter.isRecording() || state.verifyingIgn)) return;
  if (!force && !state.live) return;
  if (!force && !refresh && Date.now() - state.lastScanAt < MIN_LIVE_SCAN_GAP_MS) return;
  if (!state.provider && !state.customApiKey) {
    setCaptureMode("manual");
    openSettingsTab("apikey");
    setStatus("Choose a translator in Settings.", true);
    return;
  }

  if (!drawCroppedToCanvas(el.workCanvas, 680)) return;
  const currSnap = captureDiffSnapshot();
  if (!force && !refresh) {
    // Skip blank/loading/Cash Shop frames without clobbering lastDiffSnap (avoids 2 wasted calls)
    if (currSnap.totalPlayerPx < 25) {
      if (state.settleTimerId) {
        clearTimeout(state.settleTimerId);
        state.settleTimerId = null;
      }
      return;
    }
    if (!hasPixelsChanged(currSnap)) {
      if (state.settleTimerId) {
        clearTimeout(state.settleTimerId);
        state.settleTimerId = null;
      }
      return;
    }
    // Only skip a system/notice-only update when the newest PLAYER text row is unchanged
    // (works even when the chat box is 100% full and old lines scroll off!)
    if (
      currSnap.newestIsSystemOnly &&
      sameNewestPlayerRow(state.lastDiffSnap?.newestPlayerRowSig, currSnap.newestPlayerRowSig)
    ) {
      state.lastDiffSnap = currSnap;
      if (state.settleTimerId) {
        clearTimeout(state.settleTimerId);
        state.settleTimerId = null;
      }
      return;
    }
    // Brief settle debounce so multi-line bursts coalesce into a single scan
    if (!settled) {
      if (!state.settleTimerId) {
        const settleGen = state.captureGen;
        state.settleTimerId = setTimeout(() => {
          state.settleTimerId = null;
          if (state.live && settleGen === state.captureGen) {
            scanFrame({ force: false, settled: true });
          }
        }, AUTO_SETTLE_MS);
      }
      return;
    }
  } else if (state.settleTimerId) {
    clearTimeout(state.settleTimerId);
    state.settleTimerId = null;
  }

  const gen = state.captureGen;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort("timeout"), 20_000);
  state.abortController = controller;
  state.autoScanInFlight = !force;
  state.inFlight = true;
  state.retrying = false;
  state.lastScanAt = Date.now();
  updateControlsUI();
  renderCroppedPreview();
  setStatus("Translating…");

  try {
    const image = encodeCrispImage(el.workCanvas);
    const recentLines = state.messages
      .slice(-5)
      .map((m) => `${m.sender ? m.sender + ": " : ""}${m.original}${m.translation ? " => " + m.translation : ""}`);

    const data = await translateChatImage({
      provider: state.provider, apiKey: !state.provider || state.provider === "priority" ? state.customApiKey : undefined,
      providerKeys: state.providerKeys, allowPaid: state.allowPaid,
      image,
      targetLang: state.myLang,
      alsoEnglish: state.alsoEnglish,
      includeNotices: state.showNotices,
      recentLines,
      signal: controller.signal,
    });

    if (gen !== state.captureGen) return;

    if (!data.ok) {
      if (data.code === "NO_API_KEY" || data.code === "INVALID_KEY" || data.status === 401) {
        setCaptureMode("manual");
        openSettingsTab("apikey");
        setStatus(data.error || "API key invalid or missing.", true);
        return;
      }
      if (data.code === "GEMINI_QUOTA_DAILY") {
        if (state.live) setCaptureMode("manual");
        setStatus(data.error || "Daily Gemini quota reached. Check your Google account and model limits.", true);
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
        if (data.code === "GEMINI_OVERLOADED") {
          scheduleLiveBackoff(gen, "Gemini is busy", true, data.retryAfterMs || 5000);
          return;
        }
        const isRl =
          data.status === 429 ||
          data.code === "RATE_LIMITED" ||
          data.code === "GEMINI_RATE_LIMITED" ||
          data.code === "GEMINI_RATE_LIMITED_RPM";
        const label = isRl ? "Gemini limit reached" : data.error || `Error HTTP ${data.status}`;
        scheduleLiveBackoff(gen, label, isRl, data.retryAfterMs || 0);
        return;
      }
      setStatus(data.error || `Error HTTP ${data.status}`, true);
      return;
    }

    state.backoffCount = 0;
    state.parseErrorCount = 0;
    state.lastDiffSnap = currSnap;
    state.scanCount++;
    recordDailyUsage("scan");
    globalThis.dispatchEvent?.(new Event("ml:scan"));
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
    const added = ingestMessages(data.messages || [], { allowUpdate: shouldUpdate });
    state.scannedSource = true;
    const result = !data.messages?.length ? "No readable chat found · Adjust crop"
      : !added ? "Scanned just now · No new messages"
      : `Scanned just now · ${added} new message${added === 1 ? "" : "s"}`;
    setStatus(result, false, true);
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
      state.autoScanInFlight = false;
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

function resetAutoReplyLanguage() {
  state.lastDetectedLang = "";
  updateAutoOptionLabel();
}

function updateAutoOptionLabel() {
  for (const s of getAllShells()) {
    s.autoReplyHint?.classList.toggle("hidden", s.replyLangSelect.value !== "AUTO" || !!state.lastDetectedLang);
    const autoOpt = s.replyLangSelect.querySelector('option[value="AUTO"]');
    if (autoOpt) {
      const labelLang = s.isPip && state.lastDetectedLang === "ZH-Pinyin" ? "ZH" : state.lastDetectedLang;
      autoOpt.textContent = labelLang ? `Auto (${labelLang})` : "Auto";
    }
  }
}

function ingestMessages(incoming, { allowUpdate = false } = {}) {
  let changed = false, added = 0;
  const seenBefore = state.seenSenders.size;
  let newestLang = null;
  const myLangBase = state.myLang === "ZH-TW" ? "ZH" : state.myLang;
  let hasNewWhisper = false;
  let hasNewParty = false;
  const now = Date.now();

  for (const m of incoming) {
    const key = messageKey(m);
    if (!allowUpdate && state.dismissedKeys.has(key)) continue;
    state.dismissedKeys.delete(key);
    const sender = !m.isNotice && cleanFriendName(m.sender);
    if (sender) state.seenSenders.add(sender.toLowerCase());

    const existingIdx = state.seenIndex.get(key);
    // A rescan after changing My language can redetect chat already in the log.
    if (!m.isEnglish && m.lang && (existingIdx === undefined || (allowUpdate && !state.lastDetectedLang))) {
      const norm = normalizeDetectedLang(m.lang);
      const code = norm === "ZH-Pinyin" ? "ZH" : norm;
      if (norm && code !== myLangBase) newestLang = norm;
    }
    if (existingIdx !== undefined) {
      if (allowUpdate && state.messages[existingIdx]) {
        state.messages[existingIdx] = m;
        changed = true;
      }
      continue;
    }
    const tagged = !allowUpdate && !m.isEnglish && m.translation ? { ...m, _highlightUntil: now + 1600 } : m;
    state.seenIndex.set(key, state.messages.length);
    state.messages.push(tagged);
    added++;
    if (!allowUpdate && !m.isNotice) {
      if (m.channel === "green") hasNewWhisper = true;
      else if (m.channel === "purple") hasNewParty = true;
    }
    changed = true;
  }

  if (state.seenSenders.size !== seenBefore) refreshSeenFriends();
  if (!allowUpdate && state.soundAlert !== "off") {
    if (hasNewWhisper) {
      playAlertChime(true);
    } else if (hasNewParty && state.soundAlert === "whisper_party") {
      playAlertChime(false);
    }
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
  if (changed) renderChat();
  return added;
}

function pinToBottomIfSticky(shellRefs) {
  if (shellRefs.stickToBottom) {
    shellRefs.chatLog.scrollTop = shellRefs.chatLog.scrollHeight;
  }
}

async function copyPlainText(doc, text) {
  if (!text) return false;
  const win = doc.defaultView || window;
  try {
    if (win.navigator?.clipboard?.writeText) {
      await win.navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    const ta = doc.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    doc.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = Boolean(doc.execCommand("copy"));
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function appendSenderPrefix(parent, doc, ts, senderName, ch) {
  if (ts) parent.appendChild(doc.createTextNode(ts));
  if (!senderName) return;
  const btn = doc.createElement("button");
  btn.type = "button";
  btn.className = "ms-sender";
  btn.textContent = senderName;
  btn.title = "Click to copy IGN · Shift+Click to copy /w IGN";
  btn.addEventListener("click", async (evt) => {
    evt.stopPropagation();
    const payload = evt.shiftKey ? `/w ${senderName} ` : senderName;
    const ok = await copyPlainText(doc, payload);
    if (!ok) return;
    btn.textContent = evt.shiftKey ? "Copied /w!" : "Copied!";
    btn.classList.add("copied");
    clearTimeout(btn._copyTimer);
    btn._copyTimer = setTimeout(() => {
      btn.textContent = senderName;
      btn.classList.remove("copied");
    }, 1100);
  });
  parent.appendChild(btn);
  parent.appendChild(doc.createTextNode(ch === "green" ? ">> " : " : "));
}

function renderChatInto(shellRefs, visible) {
  const logEl = shellRefs.chatLog;
  const doc = logEl.ownerDocument;
  const win = doc.defaultView || window;
  const prevScrollTop = logEl.scrollTop;
  const now = Date.now();

  logEl.classList.toggle("is-empty", visible.length === 0);
  if (visible.length === 0) {
    updateEmptyMessage(shellRefs);
    logEl.innerHTML = "";
    logEl.appendChild(shellRefs.emptyState);
    return;
  }

  const frag = doc.createDocumentFragment();
  for (const m of visible) {
    const ch = ["white", "purple", "guild", "cyan", "orange", "green", "salmon", "yellow"].includes(m.channel)
      ? m.channel
      : "white";

    const row = doc.createElement("div");
    row.className = `ms-line ch-${ch}${m._highlightUntil && m._highlightUntil > now ? " ms-line-new" : ""}`;

    const ts = m.timestamp ? `[${m.timestamp}] ` : "";

    const friendName = !shellRefs.isPip && !m.isNotice && cleanFriendName(m.sender);
    if (friendName) {
      const add = doc.createElement("button");
      add.type = "button";
      add.className = "ms-add-friend desktop-only";
      add.textContent = "+ Friend";
      add.title = `Add ${friendName} to World Clock`;
      add.setAttribute("aria-label", add.title);
      add.addEventListener("click", (event) => {
        event.stopPropagation();
        const fallback = state.clockIds[0];
        openFriendDialog(suggestClockZone(m.lang, fallback), friendName);
      });
      row.appendChild(add);
    }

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
      appendSenderPrefix(origLine, doc, ts, m.sender, ch);
      origLine.appendChild(doc.createTextNode(m.original));
      row.appendChild(origLine);

      const transLine = doc.createElement("span");
      transLine.className = "ms-translation-line";
      const pill = doc.createElement(normLang ? "button" : "span");
      if (normLang) {
        pill.type = "button";
        pill.setAttribute("aria-label", "Reply in " + normLang);
      }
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

      // Compact view (when Original is hidden): translated line only with sender/timestamp
      const compactLine = doc.createElement("span");
      compactLine.className = "ms-translation-compact";
      const compactPill = pill.cloneNode(true);
      compactLine.appendChild(compactPill);
      appendSenderPrefix(compactLine, doc, ts, m.sender, ch);
      compactLine.appendChild(doc.createTextNode(m.translation));
      row.appendChild(compactLine);
    } else {
      appendSenderPrefix(row, doc, ts, m.sender, ch);
      row.appendChild(doc.createTextNode(m.original));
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
  const visible = state.messages.filter((m) => !(m.isNotice && !state.showNotices));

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
  updateAutoOptionLabel();
  if (changed) cancelReplyInFlight();
}

// --- Preview & Interactive Crop Calibrator ---
function computeCropViewport(crop, zoomed) {
  if (!zoomed) return { vx: 0, vy: 0, vw: 1, vh: 1 };
  const { x0, y0, x1, y1 } = crop;
  // Chat is wide and shallow. Leave more headroom than side padding.
  const vw = Math.min(1, Math.max(0.42, (x1 - x0) * 1.35));
  const vh = Math.min(1, Math.max(0.42, (y1 - y0) * 1.7));
  const vx = Math.max(0, Math.min(1 - vw, (x0 + x1 - vw) / 2));
  const vy = Math.max(0, Math.min(1 - vh, (y0 + y1 - vh) / 2));
  return { vx, vy, vw, vh };
}

function getCropViewport() {
  return state.lockedCropViewport || computeCropViewport(getActiveCrop(), state.cropZoomed);
}

function setCropZoom(zoomed) {
  state.cropZoomed = zoomed;
  el.cropZoomBtn.setAttribute("aria-pressed", String(zoomed));
  el.cropFullBtn.setAttribute("aria-pressed", String(!zoomed));
  drawPreviewFrame();
}

function updateCropOverlay() {
  const { x0, y0, x1, y1 } = state.draftCrop || getActiveCrop();
  const { vx, vy, vw, vh } = getCropViewport();
  el.cropRect.style.left = `${(x0 - vx) / vw * 100}%`;
  el.cropRect.style.top = `${(y0 - vy) / vh * 100}%`;
  el.cropRect.style.width = `${(x1 - x0) / vw * 100}%`;
  el.cropRect.style.height = `${(y1 - y0) / vh * 100}%`;
}

function renderCroppedPreview() {
  if (!hasSource()) return;
  drawCroppedToCanvas(el.cropPreviewCanvas, 600);
}

function drawPreviewFrame() {
  const src = getSourceDimensions();
  const { vx, vy, vw, vh } = getCropViewport();
  const sw = (src?.width || 1600) * vw;
  const sh = (src?.height || 900) * vh;
  const canvas = el.previewCanvas;
  const scale = Math.min(1, 1920 / sw, 920 / sh);
  const cw = Math.max(1, Math.round(sw * scale));
  const ch = Math.max(1, Math.round(sh * scale));
  if (canvas.width !== cw) canvas.width = cw;
  if (canvas.height !== ch) canvas.height = ch;
  el.previewWrap.style.setProperty("--preview-ratio", cw / ch);
  updateCropOverlay();
  const ctx = canvas.getContext("2d");
  if (!src) {
    ctx.fillStyle = "#0b0e14";
    ctx.fillRect(0, 0, cw, ch);
    ctx.fillStyle = "#64748b";
    ctx.font = `${cw / 52}px sans-serif`;
    ctx.textAlign = "center";
    ctx.fillText(
      "Click Watch Window or load a Test Screenshot to preview crop",
      cw / 2, ch / 2
    );
    return;
  }
  ctx.drawImage(src.source, vx * src.width, vy * src.height, sw, sh, 0, 0, cw, ch);
  renderCroppedPreview();
}

function startPreviewLoop() {
  const loopGen = ++state.previewLoopGen;
  let lastPreviewDraw = 0;
  let lastSettingsDraw = 0;
  const cropPane = document.getElementById("pane-crop");

  const scheduleNext = () => {
    if (loopGen !== state.previewLoopGen || !state.stream) return;
    const pipVisible = Boolean(
      state.pipWindow && !state.pipWindow.closed && !state.pipWindow.document?.hidden
    );
    const activeWin = pipVisible ? state.pipWindow : window;
    activeWin.requestAnimationFrame(tick);
  };

  const tick = (now) => {
    if (loopGen !== state.previewLoopGen || !state.stream) return;
    const previewIntervalMs = state.draftCrop ? 33 : 100;
    if (now - lastPreviewDraw >= previewIntervalMs) {
      lastPreviewDraw = now;
      const pipVisible = Boolean(
        state.pipWindow && !state.pipWindow.closed && !state.pipWindow.document?.hidden
      );
      if (pipVisible || !document.hidden) {
        renderLivePreview({ useDraft: Boolean(state.draftCrop) });
        if (isSettingsOpen() && cropPane && !cropPane.classList.contains("hidden") && now - lastSettingsDraw >= 250) {
          drawPreviewFrame();
          lastSettingsDraw = now;
        }
      }
    }
    scheduleNext();
  };

  scheduleNext();
}

function initCropDragging() {
  const MIN_W = 0.05;
  const MIN_H = 0.03;
  let drag = null; // { mode: "draw" | "move" | "resize", handle, start, origin }

  el.previewWrap.addEventListener("keydown", event => {
    if (drag || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const dx = event.key === "ArrowRight" ? .005 : event.key === "ArrowLeft" ? -.005 : 0;
    const dy = event.key === "ArrowDown" ? .005 : event.key === "ArrowUp" ? -.005 : 0;
    let { x0, y0, x1, y1 } = getActiveCrop();
    if (event.shiftKey) {
      x1 = Math.min(1, Math.max(x0 + MIN_W, x1 + dx));
      y1 = Math.min(1, Math.max(y0 + MIN_H, y1 + dy));
    } else {
      const x = Math.max(-x0, Math.min(1 - x1, dx));
      const y = Math.max(-y0, Math.min(1 - y1, dy));
      x0 += x; x1 += x; y0 += y; y1 += y;
    }
    state.crop = { x0, y0, x1, y1 };
    state.tempCrop = state.lastDiffSnap = null;
    saveCrop();
  });

  function pointToFrac(evt) {
    const rect = el.previewCanvas.getBoundingClientRect();
    const { vx, vy, vw, vh } = getCropViewport();
    const x = Math.min(1, Math.max(0, vx + (evt.clientX - rect.left) / rect.width * vw));
    const y = Math.min(1, Math.max(0, vy + (evt.clientY - rect.top) / rect.height * vh));
    return { x, y };
  }

  el.previewWrap.addEventListener("pointerdown", (evt) => {
    if (drag || evt.button !== 0) return;
    el.previewWrap.setPointerCapture(evt.pointerId);
    state.lockedCropViewport = getCropViewport();
    const start = pointToFrac(evt);
    const origin = { ...getActiveCrop() };
    const handle = evt.target?.closest?.(".crop-handle")?.dataset?.handle || "";
    const mode = handle ? "resize" : evt.target === el.cropRect ? "move" : "draw";
    drag = { mode, handle, start, origin, pointerId: evt.pointerId };
    state.draftCrop = { ...origin };
  });

  el.previewWrap.addEventListener("pointermove", (evt) => {
    if (drag?.pointerId !== evt.pointerId) return;
    const curr = pointToFrac(evt);
    const dx = curr.x - drag.start.x;
    const dy = curr.y - drag.start.y;
    const o = drag.origin;

    if (drag.mode === "move") {
      const w = o.x1 - o.x0;
      const h = o.y1 - o.y0;
      const x0 = Math.min(1 - w, Math.max(0, o.x0 + dx));
      const y0 = Math.min(1 - h, Math.max(0, o.y0 + dy));
      state.draftCrop = { x0, y0, x1: x0 + w, y1: y0 + h };
    } else if (drag.mode === "resize") {
      let { x0, y0, x1, y1 } = o;
      if (drag.handle.includes("w")) x0 = Math.min(x1 - MIN_W, Math.max(0, o.x0 + dx));
      if (drag.handle.includes("e")) x1 = Math.max(x0 + MIN_W, Math.min(1, o.x1 + dx));
      if (drag.handle.includes("n")) y0 = Math.min(y1 - MIN_H, Math.max(0, o.y0 + dy));
      if (drag.handle.includes("s")) y1 = Math.max(y0 + MIN_H, Math.min(1, o.y1 + dy));
      state.draftCrop = { x0, y0, x1, y1 };
    } else {
      state.draftCrop = {
        x0: Math.min(drag.start.x, curr.x),
        y0: Math.min(drag.start.y, curr.y),
        x1: Math.max(drag.start.x, curr.x),
        y1: Math.max(drag.start.y, curr.y),
      };
    }
    updateCropOverlay();
    renderLivePreview({ useDraft: true });
  });

  function finishDrag(evt) {
    if (drag?.pointerId !== evt.pointerId) return;
    const finished = evt.type === "pointerup" && state.draftCrop;
    drag = null;
    state.lockedCropViewport = null;
    state.draftCrop = null;
    if (!finished || finished.x1 - finished.x0 < MIN_W || finished.y1 - finished.y0 < MIN_H) {
      drawPreviewFrame();
      renderLivePreview();
    } else {
      state.tempCrop = null;
      state.crop = finished;
      state.lastDiffSnap = null;
      saveCrop();
    }
  }
  el.previewWrap.addEventListener("pointerup", finishDrag);
  el.previewWrap.addEventListener("lostpointercapture", finishDrag);
  el.previewWrap.addEventListener("pointercancel", finishDrag);
}

function triggerLiveLanguageRescan() {
  state.lastDiffSnap = null;
  state.pendingRelabel = true;
  cancelChatScan();
  if (state.settleTimerId) {
    clearTimeout(state.settleTimerId);
    state.settleTimerId = null;
  }
  updateControlsUI();
  if (!state.live || !hasSource()) return;
  if (state.backoffTimerId) {
    clearTimeout(state.backoffTimerId);
    state.backoffTimerId = null;
    state.retrying = false;
  }
  if (!state.timerId) {
    state.timerId = setInterval(() => scanFrame({ force: false }), state.pollMs);
  }
  scanFrame({ refresh: true });
}

// --- Floating Overlay (Document Picture-in-Picture — mirrors UI so main website stays intact) ---
function setMyLang(lang) {
  state.myLang = lang || "EN";
  safeStorageSet(STORAGE_KEYS.myLang, state.myLang);
  for (const s of getAllShells()) {
    if (s.myLangSelect) s.myLangSelect.value = state.myLang;
  }

  resetAutoReplyLanguage();
  selectReplyLanguage(state.myLang === "EN" ? "AUTO" : "EN");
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
  refs.pipPreviewToggleBtn?.addEventListener("click", () => {
    state.pipShowPreview = !state.pipShowPreview;
    safeStorageSet(STORAGE_KEYS.pipShowPreview, state.pipShowPreview ? "1" : "0");
    updateControlsUI();
    if (state.pipShowPreview) renderLivePreview();
    pinToBottomIfSticky(refs);
  });
  refs.pipScanOnceBtn.addEventListener("click", () => scanFrame({ force: true, allowUpdate: true }));
  refs.livePreviewBtn?.addEventListener("click", () => scanFrame({ force: true, allowUpdate: true }));
  refs.adjustCropInlineBtn?.addEventListener("click", () => openSettingsTab("crop"));
  refs.manualBannerBtn?.addEventListener("click", () => setCaptureMode("manual"));
  refs.emptyWatchBtn?.addEventListener("click", startCapture);
  refs.emptyScanBtn?.addEventListener("click", () => scanFrame({ force: true, allowUpdate: true }));
  refs.emptyAddKeyBtn?.addEventListener("click", () => {
    openSettingsTab("apikey");
    document.getElementById("chatProvider").focus();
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
    updateAutoOptionLabel();
    cancelReplyInFlight();
  });

  refs.replyBtn.addEventListener("click", (evt) => translateReply(evt));
  refs.clearRepliesBtn?.addEventListener("click", clearAllReplies);
  refs.replyInput.addEventListener("keydown", (evt) => {
    if (evt.key === "Enter" && !evt.isComposing && evt.keyCode !== 229) {
      evt.preventDefault();
      translateReply(evt);
    } else if (evt.key === "ArrowUp" && !refs.replyInput.value && state.lastReplyDraft) {
      evt.preventDefault();
      for (const s of getAllShells()) {
        s.replyInput.value = state.lastReplyDraft;
      }
      refs.replyInput.setSelectionRange(state.lastReplyDraft.length, state.lastReplyDraft.length);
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
      width: 420,
      height: 240,
    });
    state.pipWindow = pipWin;
    // Prevent white flash before external stylesheets load
    pipWin.document.documentElement.style.background = "#1a1e26";
    pipWin.document.body.style.background = "#1a1e26";

    const clone = pipWin.document.importNode(el.chatShell, true);
    clone.querySelector(".ms-tab-actions").prepend(pipWin.document.importNode(el.myLangSelect, true));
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
      pipPreviewToggleBtn: clone.querySelector("#pipPreviewToggleBtn"),
      pipScanOnceBtn: clone.querySelector("#pipScanOnceBtn"),
      pipStopBtn: clone.querySelector("#pipStopBtn"),
      autoBanner: clone.querySelector("#autoBanner"),
      manualBannerBtn: clone.querySelector("#manualBannerBtn"),
      livePreviewWrap: clone.querySelector("#livePreviewWrap"),
      livePreviewBtn: clone.querySelector("#livePreviewBtn"),
      livePreviewCanvas: clone.querySelector("#livePreviewCanvas"),
      livePreviewBadge: clone.querySelector("#livePreviewBadge"),
      adjustCropInlineBtn: clone.querySelector("#adjustCropInlineBtn"),
      clearChatBtn: clone.querySelector("#clearChatBtn"),
      replyLangSelect: clone.querySelector("#replyLangSelect"),
      replyInput: clone.querySelector("#replyInput"),
      replyBtn: clone.querySelector("#replyBtn"),
      replyOutputRow: clone.querySelector("#replyOutputRow"),
      replyHistoryList: clone.querySelector("#replyHistoryList"),
      quickReplies: clone.querySelector("#quickReplies"),
      clearRepliesBtn: clone.querySelector("#clearRepliesBtn"),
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
    pipWin.document.title = "MapleLounge";
    pipWin.document.body.classList.add("pip-mode");
    pipWin.document.body.appendChild(clone);

    if (pipRefs.myLangSelect) {
      for (const opt of pipRefs.myLangSelect.options) {
        opt.textContent = opt.textContent.replace(/^My lang:\s*/i, "");
      }
      pipRefs.myLangSelect.value = state.myLang;
    }
    pipRefs.replyLangSelect.value = el.replyLangSelect.value;
    pipRefs.replyInput.value = el.replyInput.value;
    pipRefs.replyInput.placeholder = "Reply… (Enter)";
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
        setStatus("Stopped sharing (overlay closed)", false, true);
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

function resetChatMessages() {
  resetAutoReplyLanguage();
  state.messages = [];
  state.seenIndex.clear();
  state.seenSenders.clear();
  refreshSeenFriends();
  renderChat();
}

function handleClearChat() {
  cancelChatScan();
  for (const key of state.seenIndex.keys()) {
    state.dismissedKeys.add(key);
  }
  if (state.dismissedKeys.size > MAX_DISMISSED_KEYS) {
    const excess = state.dismissedKeys.size - MAX_DISMISSED_KEYS;
    let removed = 0;
    for (const k of state.dismissedKeys) {
      state.dismissedKeys.delete(k);
      if (++removed >= excess) break;
    }
  }
  resetChatMessages();
  updateControlsUI();
}

el.captureBtn.addEventListener("click", startCapture);
el.video.addEventListener("capturerequest", event => startCapture(event, event.detail));
el.video.addEventListener("capturestop", handleDisconnect);
el.video.addEventListener("verificationactivity", event => {
  state.verifyingIgn = event.detail;
  if (state.verifyingIgn && state.autoScanInFlight) {
    cancelChatScan();
    updateControlsUI();
  }
});
el.sharingStop.addEventListener("click", handleDisconnect);
el.stopCaptureBtn.addEventListener("click", handleDisconnect);
el.modeSwitch?.querySelectorAll("[data-mode]").forEach((btn) => {
  btn.addEventListener("click", () => setCaptureMode(btn.dataset.mode));
});
el.scanOnceBtn.addEventListener("click", () => scanFrame({ force: true, allowUpdate: true }));
el.pipBtn.addEventListener("click", togglePopOutOverlay);

wireChatShellEvents(el);

el.desktopPreviewToggleBtn.addEventListener("click", () => {
  state.desktopShowPreview = !state.desktopShowPreview;
  safeStorageSet(STORAGE_KEYS.desktopShowPreview, state.desktopShowPreview ? "1" : "0");
  updateControlsUI();
  if (state.desktopShowPreview) renderLivePreview();
  pinToBottomIfSticky(el);
});

el.drawerBtn.addEventListener("click", () => {
  if (isSettingsOpen()) {
    closeSettings();
  } else {
    const activeTab = el.settingsDrawer.querySelector(".drawer-tab.active")?.dataset.dtab || "general";
    openSettingsTab(activeTab);
  }
});

function confirmChange(title, message, action, accept) {
  const dialog = document.getElementById("confirmChange");
  if (dialog.open) return;
  dialog.querySelector("h2").textContent = title;
  dialog.querySelector("p").textContent = message;
  dialog.querySelector("[value=accept]").textContent = action;
  dialog.returnValue = "";
  dialog.onclose = () => {
    dialog.onclose = null;
    if (dialog.returnValue === "accept") accept();
  };
  dialog.showModal();
}

function clearLocalData() {
  confirmChange("Clear local data?", "This removes keys, replies, buddies, saved layouts, settings and room access across open tabs in this browser. It won’t release IGN claims or delete Discord data.", "Clear all local data", resetSite);
}

function resetSite() {
  try {
    localStorage.setItem?.("ml_reset", "1");
    for (const storage of [localStorage, sessionStorage]) {
      for (const key of Object.keys(storage)) {
        if (key.startsWith("mc_translator_") || key.startsWith("ml_")) storage.removeItem(key);
      }
    }
  } catch {
    window.alert("Couldn’t clear all data. Clear site data in your browser settings.");
    return;
  }
  // Drop the room route too, so opening the lobby doesn't restore a recent room.
  history.replaceState(null, "", location.pathname);
  location.reload();
}

document.getElementById("clearLocalDataBtn").addEventListener("click", clearLocalData);
document.addEventListener("openmlapikey", () => {
  openSettingsTab("apikey");
  document.getElementById("chatProvider").focus();
});
el.closeSettingsBtn.addEventListener("click", closeSettings);
el.settingsDrawer.addEventListener("close", () => {
  el.drawerBtn.setAttribute("aria-expanded", "false");
  el.continueWatch.classList.add("hidden");
});
// Dragging a text selection onto the backdrop can also send a click to the dialog.
for (const dialog of document.querySelectorAll("dialog")) {
  let startedOutside = false;
  dialog.addEventListener("pointerdown", event => { startedOutside = event.target === dialog; });
  dialog.addEventListener("click", event => {
    if (startedOutside && event.target === dialog) dialog.close();
    startedOutside = false;
  });
}

function initQuickGuide() {
  const guide = el.quickGuideDetails;
  guide.open = false;
  try {
    const saved = sessionStorage.getItem(STORAGE_KEYS.quickGuide);
    if (saved !== null) guide.open = saved === "1";
  } catch {}
  guide.addEventListener("toggle", () => {
    try {
      if (!guide.open) sessionStorage.removeItem(STORAGE_KEYS.quickGuide);
      else sessionStorage.setItem(STORAGE_KEYS.quickGuide, "1");
    } catch {}
  });
}

el.settingsDrawer.querySelectorAll(".drawer-tab").forEach((btn, index, tabs) => {
  const pane = document.getElementById("pane-" + btn.dataset.dtab);
  btn.id = "settings-" + btn.dataset.dtab;
  btn.tabIndex = btn.classList.contains("active") ? 0 : -1;
  btn.setAttribute("aria-controls", pane.id);
  pane.setAttribute("role", "tabpanel");
  pane.setAttribute("aria-labelledby", btn.id);
  btn.addEventListener("keydown", event => {
    const dest = { ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1 };
    if (!Object.hasOwn(dest, event.key)) return;
    event.preventDefault();
    const target = tabs[dest[event.key]];
    openSettingsTab(target.dataset.dtab);
    target.focus();
  });
  btn.addEventListener("click", () => openSettingsTab(btn.dataset.dtab));
});

el.showNoticesChk.checked = state.showNotices;
el.showNoticesChk.addEventListener("change", () => {
  state.showNotices = el.showNoticesChk.checked;
  safeStorageSet(STORAGE_KEYS.showNotices, state.showNotices ? "1" : "0");
  state.lastDiffSnap = null;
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

if (el.compactModeChk) {
  el.compactModeChk.checked = state.compactMode;
  el.compactModeChk.addEventListener("change", () => {
    state.compactMode = el.compactModeChk.checked;
    safeStorageSet(STORAGE_KEYS.compactMode, state.compactMode ? "1" : "0");
    updateControlsUI();
  });
}

el.cropZoomBtn.addEventListener("click", () => setCropZoom(true));
el.cropFullBtn.addEventListener("click", () => setCropZoom(false));

for (const [button, preset] of [
  [el.presetDefaultBtn, PRESETS.default16x9], [el.presetTallBtn, PRESETS.tall16x9],
  [el.presetWideBtn, PRESETS.wide16x9], [el.preset4x3Btn, PRESETS.default4x3],
]) {
  button.addEventListener("click", () => {
    state.crop = { ...preset };
    state.lastDiffSnap = null;
    saveCrop();
  });
}

el.testImageInput.addEventListener("change", () => {
  const file = el.testImageInput.files?.[0];
  el.testImageInput.value = "";
  if (!file) return;
  const objUrl = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    URL.revokeObjectURL(objUrl);
    if (state.stream) confirmChange("Load test image?", "This stops sharing and clears the chat log.", "Load image", load);
    else load();
  };
  function load() {
    stopCapture();
    state.tempCrop = null;
    state.dismissedKeys.clear();
    resetChatMessages();
    state.staticImage = img;
    state.lastDiffSnap = null;
    updateControlsUI();
    drawPreviewFrame();
    renderLivePreview();
    setStatus(`Loaded screenshot (${img.naturalWidth}x${img.naturalHeight}) — click Scan Chat`, false, true);
  }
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
  if (state.live) setCaptureMode("auto");
});

if (el.soundAlertSelect) {
  el.soundAlertSelect.value = state.soundAlert;
  if (!el.soundAlertSelect.value) {
    state.soundAlert = "off";
    el.soundAlertSelect.value = "off";
  }
  el.soundAlertSelect.addEventListener("change", () => {
    state.soundAlert = el.soundAlertSelect.value || "off";
    safeStorageSet(STORAGE_KEYS.soundAlert, state.soundAlert);
    if (state.soundAlert !== "off") playAlertChime(true);
  });
}

function resetApiKeyInput() {
  el.apiKeyInput.value = "";
  el.apiKeyInput.placeholder = state.customApiKey ? "Key saved. Paste a new key to replace." : "Paste your Gemini key";
}
resetApiKeyInput();
el.geminiEligibilityChk.checked = safeStorageGet(STORAGE_KEYS.geminiEligibility) === "1";

async function saveAndVerifyKey() {
  if (el.saveKeyBtn.disabled) return;
  const candidate = el.apiKeyInput.value.trim();
  if (!candidate) {
    if (state.customApiKey) setKeyFeedback("Your saved Gemini API key is active — paste a new key to replace it.");
    else setKeyFeedback("Paste your Gemini API key (starts with AIza...).", "error");
    return;
  }

  if (!el.geminiEligibilityChk.checked) {
    setKeyFeedback("Confirm Gemini eligibility before saving a key.", "error");
    el.geminiEligibilityChk.focus();
    return;
  }
  const verifyGen = ++state.keyVerifyGen;
  state.keyCheck?.abort();
  state.keyCheck = new AbortController();
  el.saveKeyBtn.disabled = true;
  el.saveKeyBtn.textContent = "Verifying…";
  setKeyFeedback("Checking key with Google Gemini…");

  try {
    const data = await verifyGeminiKey(candidate, { signal: AbortSignal.any([state.keyCheck.signal, AbortSignal.timeout(15000)]) });
    if (verifyGen !== state.keyVerifyGen) return;
    if (!el.geminiEligibilityChk.checked) {
      setKeyFeedback("Key not saved. Confirm Gemini eligibility first.", "error");
      return;
    }
    if (!data.ok) {
      setKeyFeedback(data.error || "Key check failed. Double-check you copied the full AIza... key.", "error");
      return;
    }

    if (!state.customApiKey) el.quickGuideDetails.open = false;
    if (state.customApiKey && state.customApiKey !== candidate) cancelKeyWork();
    state.customApiKey = candidate;
    resetApiKeyInput();
    safeStorageSet(STORAGE_KEYS.apiKey, candidate);
    safeStorageSet(STORAGE_KEYS.geminiEligibility, "1");
    updateKeyBadge();
    updateControlsUI();
    if (safeStorageGet(STORAGE_KEYS.apiKey) !== candidate) {
      setKeyFeedback("Key verified for this session. Enable browser storage to keep it after reloading.", "error");
      return;
    }
    setKeyFeedback("Verified & saved in your browser!", "ok");
    if (!state.noCapture && el.settingsDrawer.open && document.body.dataset.tab === "chat" && !hasSource()) el.continueWatch.classList.remove("hidden");
    setStatus(state.provider ? "Gemini key saved" : "Your Gemini key is active");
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

el.continueWatch.addEventListener("click", event => {
  closeSettings();
  if (!hasSource()) startCapture(event);
});
el.saveKeyBtn.addEventListener("click", saveAndVerifyKey);
el.apiKeyInput.addEventListener("input", () => {
  el.continueWatch.classList.add("hidden");
  state.keyVerifyGen++;
  state.keyCheck?.abort();
  el.saveKeyBtn.disabled = false;
  el.saveKeyBtn.textContent = "Save & Verify";
});
el.apiKeyInput.addEventListener("keydown", (evt) => {
  if (evt.key === "Enter") saveAndVerifyKey();
});

const providerSelect = document.getElementById("chatProvider");
const providerNames = {
  priority: "Automatic", gemini: "Gemini", cloudflare: "Cloudflare Gemma", glm: "GLM Flash",
  deepseek: "DeepSeek Flash", qwen: "Qwen Flash",
};
const providerRows = document.querySelectorAll("[data-personal-key]");
const consent = document.getElementById("allowPaid");
let cloudflareStatus = "Checking availability…";
let loadingProviders = false;
async function loadChatProviders() {
  if (loadingProviders) return;
  loadingProviders = true;
  try {
    const response = await fetch("/api/translate", { cache: "no-store", signal: AbortSignal.timeout(6000) });
    const { providers } = await response.json();
    cloudflareStatus = response.ok && providers?.includes("cloudflare") ? "" : "Unavailable on this site.";
  } catch {
    cloudflareStatus = "Couldn’t check availability. Reopen Settings to retry.";
  } finally {
    loadingProviders = false;
    renderProvider();
  }
}

function renderProvider() {
  const id = state.provider;
  const automatic = id === "priority";
  const ownKey = [...providerRows].some(row => row.dataset.personalKey === id);
  const cfOption = providerSelect.querySelector('[value="cloudflare"]');
  cfOption.textContent = "Cloudflare Gemma · " + (cloudflareStatus ? "Unavailable" : "Free, shared");
  document.getElementById("geminiSetup").classList.toggle("hidden", !!id && !automatic && !el.apiKeyInput.matches(":focus"));
  document.getElementById("providerDone").classList.toggle("hidden", !id);
  document.getElementById("providerKeys").classList.toggle("hidden", !automatic && !ownKey);
  document.getElementById("paidConsent").classList.toggle("hidden", !automatic);
  for (const row of providerRows) {
    row.hidden = !automatic && row.dataset.personalKey !== id;
  }
  const info = {
    "": "Your Gemini key goes directly to Google. Choose Automatic to allow other providers.",
    priority: "Gemini → Cloudflare → GLM Flash → DeepSeek → Qwen. Missing keys are skipped. If a service fails, the same scan or reply and recent chat may go to the next provider. Only Cloudflare routes through MapleLounge. " +
      (cloudflareStatus ? "Cloudflare is currently unavailable." : ""),
    cloudflare: cloudflareStatus || "No key needed. Click Done, then Scan Chat or translate a reply. MapleLounge forwards these and recent chat to Cloudflare. Up to 8 requests per network every 10 minutes within a shared daily budget.",
    glm: "Free vision model with your own Zhipu key. Provider rate limits apply.",
    deepseek: "Paid model. Each translation uses your own DeepSeek balance.",
    qwen: "Paid model. Use your own Alibaba Cloud Beijing temporary key. Provider charges apply.",
  };
  document.getElementById("providerHint").textContent = info[id];
}

function stopProviderWork() {
  state.keyVerifyGen++;
  cancelKeyWork();
  el.saveKeyBtn.disabled = false;
  el.saveKeyBtn.textContent = "Save & Verify";
}

for (const row of providerRows) {
  const id = row.dataset.personalKey;
  const input = document.createElement("input");
  input.type = "password";
  input.autocomplete = "off";
  input.placeholder = id === "qwen" ? "Temporary Beijing key" : "Paste your key";
  input.id = "key-" + id;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "btn btn-secondary btn-sm";
  button.textContent = "Use key";
  button.onclick = () => {
    const key = input.value.trim();
    if ((!key && !state.providerKeys[id]) || (key && !/^[!-~]{1,512}$/.test(key))) {
      input.setCustomValidity("Paste a valid provider key.");
      input.reportValidity();
      return;
    }
    if (id === "qwen" && key && !key.startsWith("st-")) {
      input.setCustomValidity("Use a temporary Beijing token starting with st-. Keep your permanent key private.");
      input.reportValidity();
      return;
    }
    stopProviderWork();
    if (key) state.providerKeys[id] = key;
    else delete state.providerKeys[id];
    input.value = "";
    input.placeholder = key ? "Set for this tab" : "Paste your key";
    button.textContent = key ? "Remove" : "Use key";
    updateControlsUI();
  };
  input.oninput = () => {
    input.setCustomValidity("");
    button.textContent = !state.providerKeys[id] || input.value ? "Use key" : "Remove";
  };
  row.append(input, button);
}
providerSelect.value = state.provider;
consent.checked = false;
consent.onchange = () => {
  stopProviderWork();
  state.allowPaid = consent.checked;
};
document.getElementById("providerDone").addEventListener("click", closeSettings);
providerSelect.addEventListener("change", () => {
  stopProviderWork();
  resetApiKeyInput();
  setKeyFeedback("");
  state.provider = providerSelect.value;
  for (const row of providerRows) {
    row.querySelector("details").open = row.dataset.personalKey === state.provider;
  }
  for (const input of document.querySelectorAll("#providerKeyFields input")) {
    input.value = "";
    input.dispatchEvent(new Event("input"));
  }
  state.allowPaid = consent.checked = false;
  renderProvider();
  updateControlsUI();
  setStatus(state.provider ? providerNames[state.provider] + " · Manual scans and replies" : state.customApiKey ? "Gemini selected" : "Add a Gemini key in Settings.");
});

function cancelKeyWork() {
  state.keyCheck?.abort();
  cancelChatScan();
  cancelReplyInFlight();
  buddyImporter.cancel();
  if (state.live) setCaptureMode("manual");
  window.dispatchEvent(new Event("ml:keychange"));
}

function switchKey(key) {
  state.keyVerifyGen++;
  cancelKeyWork();
  el.saveKeyBtn.disabled = false;
  el.saveKeyBtn.textContent = "Save & Verify";
  state.customApiKey = key;
  el.continueWatch.classList.add("hidden");
  resetApiKeyInput();
  el.geminiEligibilityChk.checked = !!key && safeStorageGet(STORAGE_KEYS.geminiEligibility) === "1";
  updateKeyBadge();
  updateControlsUI();
  setKeyFeedback(key ? "Key updated in another tab." : "Key removed.");
}

el.clearKeyBtn.addEventListener("click", () => {
  safeStorageRemove(STORAGE_KEYS.apiKey);
  safeStorageRemove(STORAGE_KEYS.geminiEligibility);
  switchKey("");
  if (safeStorageGet(STORAGE_KEYS.apiKey)) setKeyFeedback("Couldn’t remove the saved key. Clear site data in browser settings.", "error");
});

window.addEventListener("storage", ({ key, newValue }) => {
  if (key === null || (key === "ml_reset" && newValue)) {
    cancelKeyWork();
    stopCapture();
    try {
      for (const name of Object.keys(sessionStorage)) {
        if (/^(mc_translator_|ml_)/.test(name)) sessionStorage.removeItem(name);
      }
    } catch { /* Browser storage is unavailable. */ }
    location.replace(location.pathname);
    return;
  }
  if (key === STORAGE_KEYS.apiKey) switchKey(safeStorageGet(key, ""));
  if (key === STORAGE_KEYS.replyHistory) {
    state.repliesLocalOnly = false;
    state.replyHistory = loadReplyHistory();
    if (!state.replyHistory.some(item => !item.pinned)) cancelReplyInFlight();
    renderReplyHistory();
  }
});

// --- Reply Translator (synced across main page & floating PiP overlay) ---
function cancelReplyInFlight() {
  state.replyGen++;
  if (state.replyAbortController) {
    state.replyAbortController.abort();
    state.replyAbortController = null;
  }
  if (!state.replyInFlight) return;
  state.replyInFlight = false;
  for (const s of getAllShells()) {
    s.replyBtn.disabled = false;
    s.replyBtn.textContent = "Translate";
  }
}

// Serialize read-modify-write across tabs. The callback always sees the newest pins and deletions.
function changeReplies(edit) {
  const commit = () => {
    if (!state.repliesLocalOnly) state.replyHistory = loadReplyHistory();
    if (edit(state.replyHistory) !== false) saveReplyHistory();
    renderReplyHistory();
  };
  return navigator.locks ? navigator.locks.request("ml_replies", commit) : commit();
}

function clearAllReplies() {
  cancelReplyInFlight();
  const keepPins = state.replyHistory.some(item => !item.pinned);
  const known = state.replyHistory.filter(item => !keepPins || !item.pinned);
  return changeReplies(items => {
    state.replyHistory = items.filter(item => (keepPins && item.pinned) || !known.some(old => sameReply(old, item)));
  });
}

function sameReply(a, b) {
  return a.pasteText === b.pasteText && a.targetLang === b.targetLang;
}

function renderReplyHistory() {
  const latest = state.replyHistory.find((item) => item.latest);
  const pinned = state.replyHistory.filter((item) => item.pinned);
  const recent = state.replyHistory.filter((item) => !item.pinned && item !== latest);

  function togglePin(item) {
    changeReplies(items => {
      const current = items.find(entry => sameReply(entry, item));
      if (!current || current.pinned !== item.pinned) return false;
      if (!current.pinned && items.filter(entry => entry.pinned).length >= MAX_PINNED_REPLIES) {
        setStatus(`Up to ${MAX_PINNED_REPLIES} pinned replies allowed`, false, true);
        return false;
      }
      current.pinned = !current.pinned;
    });
  }

  for (const s of getAllShells()) {
    if (!s.replyOutputRow || !s.replyHistoryList) continue;
    const doc = s.replyHistoryList.ownerDocument;
    const win = doc.defaultView || window;
    s.replyHistoryList.innerHTML = "";
    s.quickReplies.replaceChildren();
    s.quickReplies.classList.toggle("hidden", !pinned.length);

    const details = s.replyOutputRow.querySelector(".ms-recent");
    const history = details.querySelector(".ms-reply-list");
    history.replaceChildren();
    details.querySelector("summary").textContent = `Recent history (${recent.length})`;
    details.classList.toggle("hidden", !recent.length);
    if (!recent.length) details.open = false;
    const keepPins = pinned.length && pinned.length < state.replyHistory.length;
    s.clearRepliesBtn.textContent = keepPins ? "Clear unpinned" : "Clear all";
    s.clearRepliesBtn.title = keepPins ? "Clear unpinned replies (keeps pinned)" : "Clear all saved replies";

    if (!state.replyHistory.length) {
      s.replyOutputRow.classList.add("hidden");
      pinToBottomIfSticky(s);
      continue;
    }

    s.replyOutputRow.classList.remove("hidden");
    const frag = doc.createDocumentFragment();

    function replyRow(item) {
      const row = doc.createElement("div");
      row.className = "ms-reply-item";

      const textWrap = doc.createElement("div");
      textWrap.className = "ms-reply-text-wrap";
      textWrap.title = "Click to copy";

      const pasteEl = doc.createElement("span");
      pasteEl.className = "ms-reply-paste";
      pasteEl.textContent = item.pasteText;
      textWrap.appendChild(pasteEl);

      const nativeEl = doc.createElement("span");
      nativeEl.className = "ms-reply-native";
      nativeEl.dir = "auto";
      nativeEl.textContent = item.sourceText
        ? `${item.nativeLabel} · "${item.sourceText}"`
        : item.nativeLabel;
      if (s.isPip) textWrap.title = `${item.pasteText}\n${nativeEl.textContent}\nClick to copy`;
      textWrap.appendChild(nativeEl);

      const actions = doc.createElement("div");
      actions.className = "ms-reply-actions";

      const pinBtn = doc.createElement("button");
      pinBtn.type = "button";
      pinBtn.className = `mini-btn ms-pin-btn${item.pinned ? " pinned" : ""}`;
      pinBtn.title = item.pinned ? "Unpin reply" : "Pin reply (keeps at top)";
      pinBtn.setAttribute("aria-label", item.pinned ? "Unpin reply" : "Pin reply");
      pinBtn.setAttribute("aria-pressed", String(Boolean(item.pinned)));
      pinBtn.innerHTML =
        '<svg viewBox="0 0 16 16" width="11" height="11" fill="currentColor" aria-hidden="true"><path d="M9.8 2.2 13.8 6.2 12.6 7.4 11.4 6.6 8.8 9.2 9.2 11.2 8.1 12.3 5.7 9.9 2.7 12.9 2.1 12.3 5.1 9.3 2.7 6.9 3.8 5.8 5.8 6.2 8.4 3.6 7.6 2.4 8.8 1.2Z"/></svg>';
      pinBtn.addEventListener("click", () => togglePin(item));
      actions.appendChild(pinBtn);

      if (item !== latest && item.sourceText) {
        const recall = doc.createElement("button");
        recall.type = "button";
        recall.className = "mini-btn";
        recall.textContent = "Recall";
        recall.addEventListener("click", () => {
          cancelReplyInFlight();
          selectReplyLanguage(item.targetLang);
          for (const shell of getAllShells()) shell.replyInput.value = item.sourceText;
          s.replyInput.focus();
        });
        actions.appendChild(recall);
      }

      const copyBtn = doc.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "mini-btn ms-copy-btn";
      copyBtn.textContent = "Copy";
      copyBtn.addEventListener("click", () => copyReplyText(copyBtn, item.pasteText));
      actions.appendChild(copyBtn);

      textWrap.addEventListener("click", () => {
        if (win.getSelection?.()?.toString()) return;
        copyReplyText(copyBtn, item.pasteText);
      });

      const delBtn = doc.createElement("button");
      delBtn.type = "button";
      delBtn.className = "mini-btn ms-reply-del-btn";
      delBtn.title = "Remove";
      delBtn.setAttribute("aria-label", "Remove saved reply");
      delBtn.textContent = "×";
      delBtn.addEventListener("click", () => {
        changeReplies(items => {
          state.replyHistory = items.filter(entry => !sameReply(entry, item));
        });
      });
      actions.appendChild(delBtn);

      row.appendChild(textWrap);
      row.appendChild(actions);
      return row;
    }

    if (!latest.pinned) frag.appendChild(replyRow(latest));
    if (pinned.length) {
      const strip = s.quickReplies;
      const label = doc.createElement("strong");
      label.textContent = "Quick replies";
      strip.appendChild(label);
      for (const item of pinned) {
        const pill = doc.createElement("span");
        const copy = doc.createElement("button");
        copy.type = "button";
        copy.textContent = item.pasteText;
        if (item === latest) copy.className = "latest-pin";
        copy.title = [item.sourceText, item.nativeLabel, item.pasteText].filter(Boolean).join("\n");
        copy.addEventListener("click", () => copyReplyText(copy, item.pasteText, item.pasteText));
        const unpin = doc.createElement("button");
        unpin.type = "button";
        unpin.textContent = "×";
        unpin.title = "Unpin reply";
        unpin.setAttribute("aria-label", `Unpin ${item.pasteText}`);
        unpin.addEventListener("click", () => togglePin(item));
        pill.append(copy, unpin);
        strip.appendChild(pill);
      }
    }
    for (const item of recent) history.appendChild(replyRow(item));

    s.replyHistoryList.appendChild(frag);
    pinToBottomIfSticky(s);
  }
}

async function translateReply(evt) {
  if (state.replyInFlight) return;
  const text = el.replyInput.value.trim();
  if (!text) return;
  const selected = el.replyLangSelect.value;
  const targetLang = selected === "AUTO" ? state.lastDetectedLang : selected;
  if (!targetLang) {
    setStatus("Pick a reply language or scan chat first", false, true);
    return;
  }
  if (!state.provider && !state.customApiKey) {
    openSettingsTab("apikey");
    setStatus("Choose a translator in Settings first", true);
    return;
  }

  const sourceWin = evt?.view || window;
  const reqGen = ++state.replyGen;
  if (state.replyAbortController) state.replyAbortController.abort();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort("timeout"), 20_000);
  state.replyAbortController = controller;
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
      provider: state.provider, apiKey: !state.provider || state.provider === "priority" ? state.customApiKey : undefined,
      providerKeys: state.providerKeys, allowPaid: state.allowPaid,
      text,
      targetLang,
      recentLines,
      signal: controller.signal,
    });
    if (reqGen !== state.replyGen) return;

    if (!data.ok || !data.pasteText) {
      if (state.live && data.code === "GEMINI_QUOTA_DAILY") setCaptureMode("manual");
      if (data.code === "NO_API_KEY" || data.code === "INVALID_KEY" || data.status === 401) {
        openSettingsTab("apikey");
      }
      setStatus(data.error || `Reply translation failed (HTTP ${data.status})`, true);
      return;
    }

    recordDailyUsage("reply");
    globalThis.dispatchEvent?.(new Event("ml:reply"));
    updateControlsUI();

    const nativeLabel =
      data.nativeText && data.nativeText !== data.pasteText
        ? `→ ${targetLang} · ${data.nativeText}`
        : `→ ${targetLang}`;

    await changeReplies(items => {
      if (reqGen !== state.replyGen) return false;
      const reply = { pasteText: data.pasteText, nativeLabel, targetLang, sourceText: text, latest: true };
      reply.pinned = Boolean(items.find(item => sameReply(item, reply))?.pinned);
      state.replyHistory = [reply, ...items.filter(item => !sameReply(item, reply))];
    });
    if (reqGen !== state.replyGen) return;

    // Save draft for ArrowUp recall and clear input across both shells
    state.lastReplyDraft = text;
    for (const s of getAllShells()) {
      s.replyInput.value = "";
      if (s.replyOutputRow) s.replyOutputRow.scrollTop = 0;
    }
    setStatus("");

    // Auto-copy pasteText if the triggering window still has focus
    if (sourceWin?.document?.hasFocus?.()) {
      const targetShell = sourceWin === state.pipWindow && state.pipEls ? state.pipEls : el;
      const copyBtn = newItem.pinned ? targetShell.quickReplies.querySelector(".latest-pin")
        : targetShell.replyHistoryList.querySelector(".ms-copy-btn");
      if (copyBtn) copyReplyText(copyBtn, data.pasteText, newItem.pinned ? data.pasteText : "Copy");
    }
  } catch (err) {
    if (reqGen !== state.replyGen) return;
    const isTimeout = controller.signal.reason === "timeout";
    if (err.name === "AbortError" && !isTimeout) return;
    setStatus(isTimeout ? "Reply request timed out" : `Network error: ${err.message}`, true);
  } finally {
    clearTimeout(timeoutId);
    if (state.replyAbortController === controller) state.replyAbortController = null;
    if (reqGen === state.replyGen) {
      state.replyInFlight = false;
      for (const s of getAllShells()) {
        s.replyBtn.disabled = false;
        s.replyBtn.textContent = "Translate";
      }
    }
  }
}

async function copyReplyText(btnEl, text, label = "Copy") {
  if (!text) return;
  const copied = await copyPlainText(btnEl.ownerDocument, text);
  btnEl.textContent = copied ? "Copied!" : "Copy failed";
  clearTimeout(btnEl._copyTimer);
  btnEl._copyTimer = setTimeout(() => {
    btnEl.textContent = label;
  }, 1600);
}

// Return to Manual if neither the main tab nor the PiP overlay is visible for 5s
function isTranslatorVisible() {
  const pipVisible = Boolean(
    state.pipWindow && !state.pipWindow.closed && !state.pipWindow.document?.hidden
  );
  const tab = document.body?.dataset?.tab;
  return (!document.hidden && (!tab || tab === "chat")) || pipVisible;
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
      setCaptureMode("manual");
      setStatus("Auto switched to Manual — tab hidden (0 API calls)", false, true);
    }
  }, 5000);
}

// --- World Clock (pure Intl.DateTimeFormat, minute-aligned timer) ---
// Some browsers report only a GMT offset for these zones. Match the live offset
// instead of assuming which months observe daylight saving time.
const CLOCK_TAGS = {
  "Pacific/Honolulu": { "-600": "HST" },
  "America/Anchorage": { "-540": "AKST", "-480": "AKDT" },
  "America/Denver": { "-420": "MST", "-360": "MDT" },
  "America/Chicago": { "-360": "CST", "-300": "CDT" },
  "America/Los_Angeles": { "-480": "PST", "-420": "PDT" },
  "America/Mexico_City": { "-360": "CST" },
  "America/New_York": { "-300": "EST", "-240": "EDT" },
  "America/Halifax": { "-240": "AST", "-180": "ADT" },
  "America/Bogota": { "-300": "UTC-5" },
  "America/Sao_Paulo": { "-180": "BRT" },
  "Europe/London": { 0: "GMT", 60: "BST" },
  "Europe/Berlin": { 60: "CET", 120: "CEST" },
  "Europe/Helsinki": { 120: "EET", 180: "EEST" },
  "Asia/Jerusalem": { 120: "IST", 180: "IDT" },
  "Europe/Istanbul": { 180: "TRT" },
  "Europe/Moscow": { 180: "MSK" },
  "Asia/Riyadh": { 180: "AST" },
  "Asia/Bangkok": { 420: "ICT" },
  "Asia/Jakarta": { 420: "WIB" },
  "Asia/Singapore": { 480: "SGT" },
  "Asia/Shanghai": { 480: "CST" },
  "Asia/Manila": { 480: "PHT" },
  "Asia/Tokyo": { 540: "JST" },
  "Asia/Seoul": { 540: "KST" },
  "Australia/Sydney": { 600: "AEST", 660: "AEDT" },
  "Pacific/Auckland": { 720: "NZST", 780: "NZDT" },
};

function clockTag(tz, offset, shortName) {
  const tag = CLOCK_TAGS[tz]?.[offset];
  if (tag) return tag;
  if (/^[A-Z]{2,5}$/.test(shortName)) return shortName;
  if (!offset) return "UTC";
  const hours = Math.floor(Math.abs(offset) / 60);
  const minutes = Math.abs(offset) % 60;
  const suffix = minutes ? ":" + String(minutes).padStart(2, "0") : "";
  return `UTC${offset > 0 ? "+" : "-"}${hours}${suffix}`;
}

function getZoneClockParts(now, tz) {
  if (tz === "US_RANGE") {
    const west = getZoneClockParts(now, "America/Los_Angeles");
    const east = getZoneClockParts(now, "America/New_York");
    const central = getZoneClockParts(now, "America/Chicago");
    // Keep both meridiems at noon and midnight. Each coast observes DST independently.
    const [start, period] = west.time.replace(":00", "").split(" ");
    const end = east.time.replace(":00", "");
    const time = period && !end.endsWith(period) ? `${start} ${period}–${end}` : `${start}–${end}`;
    return { ...central, time, tag: "PT–ET", fullName: "Pacific to Eastern Time", offsets: [west.offset, east.offset] };
  }
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, timeZoneName: tz ? "long" : "short", weekday: "short", year: "numeric", month: "numeric",
    day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  const parts = Object.fromEntries(formatter.formatToParts(now).map(({ type, value }) => [type, value]));
  const hour = Number(parts.hour);
  // Treat wall time as UTC to compare calendar dates and obtain the offset in minutes.
  const day = Date.UTC(parts.year, parts.month - 1, parts.day);
  const offset = day / 60000 + hour * 60 + Number(parts.minute) - Math.floor(now.getTime() / 60000);
  const time = state.clock24h
    ? `${parts.hour}:${parts.minute}`
    : `${hour % 12 || 12}:${parts.minute} ${hour < 12 ? "AM" : "PM"}`;
  const tag = clockTag(tz ?? formatter.resolvedOptions().timeZone, offset, parts.timeZoneName);
  // Some locales return a bare offset or use "Korean" for Korea Standard Time.
  const fullName = tz && tz !== "Asia/Seoul" && parts.timeZoneName.endsWith(" Time")
    ? parts.timeZoneName
    : WORLD_CLOCK_ZONES.find((zone) => zone.tz === tz)?.fullName ?? parts.timeZoneName;
  return { time, day, offset, tag, fullName, weekday: parts.weekday, isDay: hour >= 6 && hour < 19 };
}

// Broad state and country names use their main population center. Keep cities
// on the specific clock they observe, including within multi-zone countries.
const CLOCK_PLACES = {
  "us-hawaii": "Hawaii, Honolulu, Maui, Hilo, Oahu, Kauai, Waikiki",
  "us-alaska": "Alaska, Anchorage, Fairbanks, Juneau, Sitka, Nome",
  "us-west": "California, Washington, Oregon, Nevada, Seattle, Tacoma, Spokane, Bellevue, Portland, Eugene, Salem, "
    + "San Francisco, SF, Bay Area, Oakland, San Jose, Sacramento, Fresno, Los Angeles, LA, San Diego, Anaheim, Irvine, "
    + "Long Beach, Riverside, San Bernardino, Santa Barbara, Santa Monica, Las Vegas, Reno, Vancouver, Victoria, British Columbia, BC",
  "us-mountain": "Colorado, Utah, Montana, Wyoming, New Mexico, Idaho, Alberta, Denver, Colorado Springs, Boulder, "
    + "Fort Collins, Salt Lake City, Salt Lake, Provo, Boise, Billings, Cheyenne, Albuquerque, Santa Fe, El Paso, "
    + "Calgary, Edmonton, Red Deer, Banff, Yellowknife, Northwest Territories",
  "us-central": "Texas, Illinois, Minnesota, Wisconsin, Oklahoma, Iowa, Missouri, Arkansas, Louisiana, Mississippi, "
    + "Alabama, Kansas, Nebraska, North Dakota, South Dakota, Tennessee, Manitoba, Chicago, Dallas, Fort Worth, Houston, "
    + "Austin, San Antonio, Minneapolis, Saint Paul, St Paul, Milwaukee, Madison, Green Bay, Oklahoma City, Tulsa, "
    + "Des Moines, St Louis, Saint Louis, Kansas City, Little Rock, New Orleans, Baton Rouge, Wichita, Omaha, Fargo, "
    + "Sioux Falls, Nashville, Memphis, Pensacola, Winnipeg",
  "us-east": "New York, New York City, NYC, Buffalo, Brooklyn, Manhattan, Queens, Rochester, Boston, Miami, Orlando, "
    + "Tampa, Jacksonville, Tallahassee, Atlanta, Savannah, Philadelphia, Pittsburgh, Washington DC, District of Columbia, "
    + "DC, Baltimore, Detroit, Ann Arbor, Indianapolis, Cleveland, Columbus, Cincinnati, Charlotte, Raleigh, Durham, "
    + "Richmond, Louisville, Charleston, Hartford, Providence, Newark, Jersey City, Burlington, Toronto, Montréal, "
    + "Ottawa, Québec City, Hamilton, Waterloo, Mississauga, Windsor, Kitchener, Brampton, Laval, London Ontario, "
    + "Florida, Georgia, Virginia, West Virginia, Massachusetts, New Jersey, Ohio, Pennsylvania, Maryland, Delaware, "
    + "Michigan, Indiana, Kentucky, North Carolina, South Carolina, Connecticut, Rhode Island, Vermont, Maine, "
    + "New Hampshire, Ontario, Québec",
  "us-any": "US, USA, United States, United States of America",
  ca: "Canada",
  "ca-atlantic": "Halifax, Nova Scotia, Moncton, Charlottetown, Fredericton, Saint John, New Brunswick, Prince Edward Island, PEI",
  mx: "Mexico, Mexico City, CDMX, Monterrey, Guadalajara, Puebla, Mérida, León, Querétaro, Toluca",
  "co-pe": "Colombia, Peru, Bogotá, Medellín, Lima, Cali, Cartagena, Barranquilla, Cusco, Arequipa",
  br: "Brazil, Brasil, Argentina, Uruguay, São Paulo, Rio de Janeiro, Rio, Buenos Aires, Montevideo, Brasília, "
    + "Salvador, Fortaleza, Belo Horizonte, Curitiba, Recife, Porto Alegre, Córdoba Argentina, Rosario",
  utc: "UTC, Server, Server Time, Coordinated Universal Time",
  uk: "UK, United Kingdom, Britain, Great Britain, England, Scotland, Wales, Northern Ireland, Ireland, London, "
    + "Manchester, Birmingham, Edinburgh, Glasgow, Dublin, Belfast, Cardiff, Liverpool, Leeds, Bristol, Oxford, "
    + "Cambridge, Newcastle, York, Nottingham, Sheffield, Cork, Portugal, Lisbon, Porto",
  "eu-central": "France, Germany, Netherlands, Holland, Belgium, Spain, Italy, Austria, Switzerland, Czechia, Czech Republic, "
    + "Poland, Sweden, Norway, Denmark, Hungary, Croatia, Serbia, Slovakia, Slovenia, Luxembourg, Malta, "
    + "Paris, Lyon, Marseille, Toulouse, Nice, Berlin, Munich, München, Frankfurt, Hamburg, Cologne, Köln, Düsseldorf, "
    + "Stuttgart, Dresden, Leipzig, Amsterdam, Rotterdam, Utrecht, The Hague, Brussels, Antwerp, Madrid, Barcelona, "
    + "Valencia, Seville, Bilbao, Rome, Roma, Milan, Milano, Naples, Florence, Venice, Turin, Vienna, Wien, Zurich, "
    + "Geneva, Basel, Bern, Prague, Praha, Warsaw, Kraków, Gdansk, Stockholm, Gothenburg, Oslo, Bergen, Copenhagen, "
    + "Budapest, Zagreb, Belgrade, Bratislava, Ljubljana",
  "eu-east": "Finland, Greece, Romania, Bulgaria, Estonia, Latvia, Lithuania, Helsinki, Tampere, Athens, Thessaloniki, "
    + "Bucharest, Sofia, Tallinn, Riga, Vilnius",
  il: "Israel, Tel Aviv, Jerusalem, Haifa, Beersheba",
  tr: "Turkey, Türkiye, Istanbul, Ankara, Izmir, Antalya, Bursa",
  ru: "Russia, Moscow, Saint Petersburg, St Petersburg, Kazan, Sochi",
  sa: "Saudi Arabia, KSA, Riyadh, Jeddah, Mecca, Medina, Dammam, Doha, Kuwait, Kuwait City, Qatar, Bahrain, Manama",
  ir: "Iran, Tehran, Mashhad, Isfahan, Shiraz",
  "sea-west": "Thailand, Vietnam, Bangkok, BKK, Chiang Mai, Phuket, Pattaya, Hanoi, Ho Chi Minh, "
    + "Ho Chi Minh City, HCMC, Saigon, Da Nang, Hai Phong, Hue, Cambodia, Phnom Penh, Laos, Vientiane",
  id: "Indonesia, Jakarta, Bandung, Surabaya, Medan, Semarang, Yogyakarta, Palembang, Batam, Java, Sumatra",
  "sea-east": "Singapore, SG, Malaysia, MY, Kuala Lumpur, KL, Penang, Johor Bahru, JB, Malacca, Melaka, Ipoh, "
    + "Selangor, Petaling Jaya, Kota Kinabalu, Kuching, Sabah, Sarawak, Brunei",
  "cn-tw": "China, Hong Kong, HK, Macau, Macao, Beijing, Peking, Shanghai, Shenzhen, Guangzhou, Canton, "
    + "Chengdu, Hangzhou, Nanjing, Wuhan, Chongqing, Tianjin, Xi'an, Suzhou, Qingdao, Xiamen, Fuzhou, Harbin, "
    + "Shenyang, Dalian, Changsha, Zhengzhou",
  ph: "Philippines, Manila, Metro Manila, Cebu, Cebu City, Davao, Davao City, Quezon City, Makati, Pasig, "
    + "Baguio, Iloilo, Bacolod, Taguig, Caloocan, Cagayan de Oro",
  kr: "Korea, South Korea, Seoul, Busan, Incheon, Daegu, Daejeon, Gwangju, Suwon, Jeju",
  jp: "Japan, Tokyo, Osaka, Kyoto, Nagoya, Sapporo, Fukuoka, Yokohama, Kobe, Hiroshima, Sendai, Okinawa",
  au: "Australia, Sydney, Melbourne, Brisbane, Canberra, Hobart, New South Wales, NSW, Victoria Australia, Tasmania",
  nz: "New Zealand, Auckland, Wellington, Christchurch, Hamilton NZ, Queenstown, Dunedin",
};

function normalizeClockPlace(text) {
  return text.normalize("NFD").toLowerCase().replace(/đ/g, "d").replace(/[\p{M}\s.'’()/\-]/gu, "");
}

// Some places observe different daylight saving rules from the regional clock.
const CLOCK_LOCAL_ZONES = {
  // Use the permanent 2026 offsets even with older browser time zone data.
  vancouver: "Etc/GMT+7", victoria: "Etc/GMT+7", britishcolumbia: "Etc/GMT+7", bc: "Etc/GMT+7",
  alberta: "Etc/GMT+6", calgary: "Etc/GMT+6", edmonton: "Etc/GMT+6", reddeer: "Etc/GMT+6",
  banff: "Etc/GMT+6", yellowknife: "Etc/GMT+6", northwestterritories: "Etc/GMT+6",
  manitoba: "Etc/GMT+5", winnipeg: "Etc/GMT+5",
  brisbane: "Australia/Brisbane",
};

const clockPlaceIndex = WORLD_CLOCK_ZONES.flatMap(zone =>
  [...CLOCK_PLACES[zone.id].split(", "), zone.label, zone.id, zone.fullName].map(name =>
    ({ name, zone, key: normalizeClockPlace(name) })));

function searchClockPlaces(query, now = new Date()) {
  const key = normalizeClockPlace(query);
  // Avoid suggesting Indiana or Romania for countries without a matching clock.
  if (key.length < 2 || key === "india" || key === "oman") return null;
  let best = null, rank = 3;
  for (const place of clockPlaceIndex) {
    const index = place.key.indexOf(key);
    if (index < 0 || (index > 0 && key.length < 4)) continue;
    const score = place.key === key ? 0 : index === 0 ? 1 : 2;
    if (score < rank) {
      best = place;
      rank = score;
      if (!rank) break;
    }
  }
  const local = CLOCK_LOCAL_ZONES[best?.key];
  if (local && getZoneClockParts(now, local).offset !== getZoneClockParts(now, best.zone.tz).offset) return null;
  return best;
}

function clockPlaceReading({ name, zone }, now) {
  const { time, tag } = getZoneClockParts(now, zone.tz);
  return `${name} → ${zone.label} · ${time} ${tag}`;
}

function clockDayDiff(zoneDay, localDay) {
  const days = (zoneDay - localDay) / 86400000;
  return days ? `${days > 0 ? "+" : ""}${days}d` : "";
}

function findClockFriend(name) {
  const key = name.toLowerCase();
  return state.clockFriends.find((friend) => friend.name.toLowerCase() === key);
}

function updateFriendDialog() {
  const name = cleanFriendName(el.friendName.value);
  const match = findClockFriend(name);
  const existing = state.editingFriendKey ? findClockFriend(state.editingFriendKey) : match;
  if (!state.friendTagChanged) el.friendTag.value = existing?.tag || "";
  if (!state.editingFriendKey && !state.friendZoneChanged) el.friendZone.value = existing?.zoneId ?? state.initialFriendZone;
  el.friendTitle.textContent = state.editingFriendKey || existing ? "Edit friend" : "Add friend";
  let error = "";
  if (state.editingFriendKey && !existing) error = "This friend is no longer saved.";
  else if (match && match !== existing) error = "That IGN is already saved.";
  else if (!existing && state.clockFriends.length >= MAX_CLOCK_FRIENDS) {
    error = `Remove a friend first. You can save up to ${MAX_CLOCK_FRIENDS}.`;
  } else if (!name) error = "Enter a valid IGN.";
  el.friendName.setCustomValidity(error);
  const zoneId = el.friendZone.value;
  if (!zoneId) {
    el.friendZoneNote.textContent = "Saved in Unsorted until you pick a time zone.";
  } else {
    el.friendZoneNote.textContent = existing ? "Saving updates this friend." : "";
  }
  return !error;
}

function openFriendDialog(zoneId, name = "") {
  if (state.liveGuild) return;
  const saved = findClockFriend(name);
  state.editingFriendKey = saved?.name.toLowerCase() ?? null;
  state.friendZoneChanged = false;
  state.friendTagChanged = false;
  state.friendZoneBeforeSearch = null;
  el.friendName.value = name;
  el.friendCitySearch.value = "";
  el.friendCitySearch.setCustomValidity("");
  el.friendCityHint.textContent = "";
  state.initialFriendZone = saved?.zoneId ?? zoneId ?? "";
  el.friendZone.value = state.initialFriendZone;
  el.friendWorld.textContent = state.classicRankWorld === "zenith" ? "Zenith" : "Windia";
  updateFriendDialog();
  el.friendDialog.showModal();
  el.friendName.select();
}

function setClassicRankWorld(world, persist = true) {
  state.classicRankWorld = normalizeClassicRankWorld(world);
  el.friendWorld.textContent = state.classicRankWorld === "zenith" ? "Zenith" : "Windia";
  for (const btn of el.clockWorlds) btn.setAttribute("aria-pressed", btn.dataset.clockWorld === state.classicRankWorld);
  if (persist) safeStorageSet(STORAGE_KEYS.classicRankWorld, state.classicRankWorld);
}

function saveClockFriends(friends, assignedZones = [], syncing = null) {
  if (state.liveGuild && state.liveGuild !== syncing) return false;
  const saved = normalizeClockFriends(friends);
  if (safeStorageSet(STORAGE_KEYS.clockFriends, JSON.stringify(saved)) === false) {
    window.alert("Buddies could not be saved. Allow site storage or free some space, then try again. Your previous list is unchanged.");
    return false;
  }
  if (syncing) exitLiveGuildView();
  const ids = new Set([...state.clockIds, ...assignedZones.filter(Boolean)]);
  if (ids.size > state.clockIds.length && state.clockIds.length < MAX_CLOCK_ZONES) {
    state.clockIds = [...ids].slice(0, MAX_CLOCK_ZONES);
    saveClockIds();
  }
  if (state.clockTagFilter && assignedZones.length) {
    // Reveal newly placed friends without clearing the filter for unrelated edits.
    const previous = new Map(state.clockFriends.map(friend => [friend.name.toLowerCase(), friend.zoneId]));
    if (saved.some(friend => friend.zoneId && previous.get(friend.name.toLowerCase()) !== friend.zoneId
      && !matchesClockTag(friend.tag, state.clockTagFilter))) state.clockTagFilter = "";
  }
  state.clockFriends = saved;
  el.worldClockBar?.dispatchEvent?.(new Event("buddieschange"));
  renderWorldClocks({ refreshFriends: true });
  buddyImporter.refreshFriends({ zonesOnly: true });
  return true;
}

function submitFriend(event) {
  event.preventDefault();
  if (state.editingFriendKey && !updateFriendDialog()) return;
  const zoneId = el.friendZone.value;
  const name = cleanFriendName(el.friendName.value);
  const tag = cleanFriendText(el.friendTag.value);
  // Replace the record so an explicit move to Unsorted is not a partial duplicate.
  const existing = findClockFriend(state.editingFriendKey || name);
  const friends = existing
    ? state.clockFriends.map(friend => friend === existing ? { name, zoneId, tag } : friend)
    : [...state.clockFriends, { name, zoneId, tag }];
  if (saveClockFriends(friends, [zoneId]) === false) return;
  if (!existing) globalThis.dispatchEvent?.(new Event("ml:buddy"));
  el.friendDialog.close();
}

function previewFriendCity(now = new Date()) {
  const query = el.friendCitySearch.value.trim();
  const place = searchClockPlaces(query, now);
  el.friendZone.value = place?.zone.id ?? state.friendZoneBeforeSearch;
  el.friendCitySearch.setCustomValidity(query && !place ? "No matching region" : "");
  el.friendCityHint.textContent = place ? clockPlaceReading(place, now) : query ? "No matching region" : "";
  updateFriendDialog();
}

function initFriendDialog() {
  el.friendName.addEventListener("input", updateFriendDialog);
  el.friendTag.addEventListener("input", () => { state.friendTagChanged = true; });
  el.friendCitySearch.addEventListener("input", () => {
    state.friendZoneBeforeSearch ??= el.friendZone.value;
    state.friendZoneChanged = true;
    previewFriendCity();
    if (!el.friendCitySearch.value.trim()) state.friendZoneBeforeSearch = null;
  });
  el.friendZone.addEventListener("change", () => {
    state.friendZoneBeforeSearch = null;
    el.friendCitySearch.value = "";
    el.friendCitySearch.setCustomValidity("");
    el.friendCityHint.textContent = "";
    state.friendZoneChanged = true;
    updateFriendDialog();
  });
  el.friendForm.addEventListener("submit", submitFriend);
  el.friendCancel.addEventListener("click", () => el.friendDialog.close());
  el.friendDialog.addEventListener("close", () => {
    if (!el.friendDialog.open) state.editingFriendKey = null;
  });
}

function refreshSeenFriends() {
  const map = state.clockView === "map";
  if (map) refreshMapHeadliners();
  else state.directory?.refreshSeen();
  for (const container of [map ? el.mapRegionRoster : el.clockGrid, el.clockUnsorted]) {
    for (const dot of container.querySelectorAll(".clock-friend-seen")) {
      dot.hidden = !state.seenSenders.has(dot.dataset.sender);
    }
  }
}

function measureSpriteMetrics(image) {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 96;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx?.getImageData) return { bulk: 0, lean: 0 };
    const scale = 96 / Math.max(image.naturalWidth, image.naturalHeight);
    const width = image.naturalWidth * scale, height = image.naturalHeight * scale;
    ctx.drawImage(image, (96 - width) / 2, 96 - height, width, height);
    const { data } = ctx.getImageData(0, 0, 96, 96);
    let top = 96, upper = 0, left = 0, right = 0;
    for (let y = 0; y < 96; y++) {
      for (let x = 0; x < 96; x++) {
        if (data[(y * 96 + x) * 4 + 3] < 96) continue;
        top = Math.min(top, y);
        if (y < 43) upper++;
        if (y >= 62) continue; // Held items below the cape do not need an edge slot.
        if (x < 24) left++;
        if (x >= 72) right++;
      }
    }
    // Count only excess height, upper coverage and side overhang. Ordinary
    // heads and hair tie with pending/failed images so chat priority wins.
    const bulk = Math.round(Math.max(0, 20 - top) / 4 + Math.max(0, upper - 1024) / 160 +
      Math.max(0, left + right - 192) / 120);
    const lean = !bulk || Math.abs(right - left) < 96 ? 0 : (right - left) / Math.max(768, right + left);
    return { bulk, lean };
  } catch {
    return { bulk: 0, lean: 0 };
  }
}

// Cache one image per world and IGN, including pending and failed loads.
function getFriendSprite(name, world) {
  const key = `${world}:${name.toLowerCase()}`;
  if (state.spriteCache.has(key)) return state.spriteCache.get(key);

  const inline = document.createElement("span");
  inline.className = "friend-sprite";
  inline.setAttribute("aria-hidden", "true");
  const image = new Image();
  let detail, fallback;
  const sprite = { inline, image, getDetail, metrics: { bulk: 0, lean: 0 } };
  state.spriteCache.set(key, sprite);
  image.crossOrigin = "anonymous";
  image.referrerPolicy = "no-referrer";
  image.decoding = "async";
  image.alt = "";
  function unavailable() {
    const initial = document.createElement("b");
    initial.textContent = Array.from(name)[0].toUpperCase();
    initial.setAttribute("aria-hidden", "true");
    inline.replaceChildren(initial);
    fallback = initial;
    if (detail) drawDetail();
  }
  image.onerror = unavailable;
  image.onload = () => {
    if (!image.naturalWidth || !image.naturalHeight) return unavailable();
    sprite.metrics = measureSpriteMetrics(image);
    if (sprite.metrics.bulk && state.clockView === "map" && state.spriteCache.get(key) === sprite) {
      scheduleMapArrangement();
    }
    inline.replaceChildren(image);
    if (detail) drawDetail();
  };
  function getDetail() {
    if (!detail) {
      detail = document.createElement("div");
      detail.className = "friend-sprite";
      if (fallback || inline.firstChild === image) drawDetail();
    }
    return detail;
  }
  function drawDetail() {
    if (fallback) return detail.replaceChildren(fallback.cloneNode(true), "Avatar unavailable");
    // A second <img> can re-request even an identical URL. Draw the loaded
    // pixels directly, without moving the standing character out of its tile.
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) {
      detail.textContent = "Preview unavailable";
      return;
    }
    context.drawImage(image, 0, 0);
    detail.replaceChildren(canvas);
  }
  image.src = buildClassicRankAvatarUrl(name, world);
  return sprite;
}

function hideFriendHover() {
  if (!state.friendHover) return;
  if (state.friendHover.deferredArrangement) scheduleMapSpriteUpdate(rearrangeMap);
  clearTimeout(state.friendHover.timer);
  state.friendHover.link.removeAttribute("aria-describedby");
  state.friendHover = null;
  el.friendHoverCard.classList.add("hidden");
  el.friendHoverCard.replaceChildren();
}

let hoverCardStyle;

function updateFriendHover() {
  const hover = state.friendHover;
  if (!hover) return;
  if (!hover.link.isConnected) return hideFriendHover();
  if (el.friendHoverCard.classList.contains("hidden")) return;

  const row = hover.link.closest(".clock-chip");
  const mapButton = hover.link.closest(".map-region");
  if (mapButton) {
    const region = mapRegions.get(mapButton.dataset.zoneId);
    hover.localTime.textContent = `${region.zone.label} · ${region.time.textContent}`;
  } else if (row) {
    const label = row.querySelector(".clock-chip-label").textContent;
    const time = row.querySelector(".clock-chip-time").textContent;
    hover.localTime.textContent = `${label} · ${time}`;
  } else {
    hover.localTime.textContent = "Unsorted";
  }

  const card = el.friendHoverCard;
  const rect = hover.link.getBoundingClientRect();
  const { width, height } = card.getBoundingClientRect();
  const left = rect.left - width - 10;
  const above = rect.top - height - 10;
  let x = left;
  let y = rect.top + (rect.height - height) / 2;
  if (left < 8) {
    x = rect.left + (rect.width - width) / 2;
    y = above >= 8 ? above : rect.bottom + 10;
  }
  hoverCardStyle.left = `${Math.max(8, Math.min(x, document.documentElement.clientWidth - width - 8))}px`;
  hoverCardStyle.top = `${Math.max(8, Math.min(y, window.innerHeight - height - 8))}px`;
}

function showFriendHover(link, name, worldLabel) {
  if (!state.classicRankSprites || !link.isConnected) return hideFriendHover();
  const card = el.friendHoverCard;
  const info = document.createElement("div");
  const ign = document.createElement("strong");
  ign.textContent = name;
  const attribution = document.createElement("span");
  attribution.textContent = `ClassicRank · ${worldLabel}`;
  info.append(ign, state.friendHover.localTime, attribution);
  const hint = document.createElement("small");
  hint.textContent = link.closest(".map-region") ? "Click to open region roster" : "Click to open ClassicRank profile";
  card.replaceChildren(getFriendSprite(name, state.classicRankWorld).getDetail(), info, hint);
  card.classList.remove("hidden");
  link.setAttribute("aria-describedby", card.id);
  updateFriendHover();
}

function queueFriendHover(link, name, worldLabel, focused) {
  if (state.friendHover?.link === link) return;
  hideFriendHover();
  state.friendHover = {
    link,
    focusRect: focused ? link.getBoundingClientRect() : null,
    localTime: document.createElement("div"),
    timer: setTimeout(() => showFriendHover(link, name, worldLabel), 180),
  };
}

function bindFriendHover(link, name, worldLabel) {
  const enter = event => queueFriendHover(link, name, worldLabel, event.type === "focusin");
  function leave() {
    if (state.friendHover?.link === link) hideFriendHover();
  }
  link.addEventListener("mouseenter", enter);
  link.addEventListener("mouseleave", leave);
  link.addEventListener("focusin", enter);
  link.addEventListener("focusout", leave);
}

function removeFriends(removed) {
  if (state.liveGuild || !removed.length) return;
  const deleting = new Set(removed);
  state.directory?.offerUndo(removed);
  if (saveClockFriends(state.clockFriends.filter(friend => !deleting.has(friend))) === false) state.directory?.dismissUndo();
}

function guildEmblem(url) {
  if (!isGuildEmblemUrl(url)) return null;
  const image = document.createElement("img");
  image.className = "member-emblem";
  image.width = image.height = 16;
  image.alt = "";
  image.loading = "lazy";
  image.decoding = "async";
  image.onerror = () => image.remove();
  image.src = url;
  return image;
}

function createGuildCache() {
  const storageKey = "ml_classicrank_guilds";
  const ttl = 6 * 60 * 60 * 1000;
  const entries = new Map();
  const pending = new Set();
  const key = (world, name) => world + ":" + name.toLowerCase();
  const fresh = entry => entry?.at > Date.now() - ttl && entry.at <= Date.now();
  let retryAt = 0;
  try {
    for (const [id, entry] of Object.entries(JSON.parse(safeStorageGet(storageKey, "{}"))).slice(-1000)) {
      if (fresh(entry)) entries.set(id, entry);
    }
  } catch { /* Ignore corrupted local data. */ }

  function remember(world, names, getGuild) {
    const at = Date.now();
    for (const name of names) {
      const id = key(world, name);
      const guild = getGuild(name);
      entries.delete(id);
      entries.set(id, { at, name: cleanFriendText(guild?.name), emblem: guild?.emblem || null });
    }
    while (entries.size > 1000) entries.delete(entries.keys().next().value);
    safeStorageSet(storageKey, JSON.stringify(Object.fromEntries(entries)));
  }

  function lookup(friend) {
    const world = state.classicRankWorld;
    const entry = entries.get(key(world, friend.name));
    const saved = friend.tag?.match(/^Guild:\s*(.+)$/i)?.[1];
    const name = saved || (fresh(entry) && cleanFriendText(entry.name));
    if (!name) return null;
    const matches = item => fresh(item) && typeof item.name === "string" && item.name.toLowerCase() === name.toLowerCase();
    let emblem = matches(entry) && entry.emblem;
    if (!emblem) {
      for (const [id, item] of entries) {
        if (id.startsWith(world + ":") && item.emblem && matches(item)) emblem = item.emblem;
      }
    }
    return { name, emblem, saved };
  }

  async function batch(world, names) {
    for (const name of names) pending.add(key(world, name));
    try {
      const params = new URLSearchParams({ world: world === "zenith" ? "Zenith" : "Windia", names: names.join(",") });
      const response = await fetch("/api/web/classicrank/batch?" + params, { signal: AbortSignal.timeout(15000) });
      const data = await response.json();
      if (!response.ok || !data.ok || !data.characters || typeof data.characters !== "object") throw new Error();
      const characters = new Map(Array.isArray(data.characters)
        ? data.characters.map(character => [String(character?.ign || "").toLowerCase(), character])
        : Object.entries(data.characters));
      // A guild import can populate the cache while this request is in flight.
      remember(world, names.filter(name => !fresh(entries.get(key(world, name)))),
        name => characters.get(name.toLowerCase())?.guild);
      if (state.classicRankSprites && state.classicRankWorld === world) {
        for (const pill of document.querySelectorAll(".member-group[data-ign]")) {
          const friend = findClockFriend(pill.dataset.ign);
          if (friend) setMemberGroup(pill, friend);
        }
      }
    } catch {
      retryAt = Date.now() + 60000;
    } finally {
      for (const name of names) pending.delete(key(world, name));
    }
  }

  function load() {
    if (!state.classicRankSprites || document.body.dataset.tab !== "buddies" || Date.now() < retryAt) return;
    const world = state.classicRankWorld;
    const names = state.clockFriends.map(friend => friend.name).filter(name =>
      /^[A-Za-z0-9]{2,13}$/.test(name) && !pending.has(key(world, name)) && !fresh(entries.get(key(world, name))));
    for (let i = 0; i < names.length; i += 40) batch(world, names.slice(i, i + 40));
  }
  return { load, lookup, remember };
}

function setMemberGroup(pill, friend) {
  const { tag } = friend;
  const guild = state.classicRankSprites && state.guilds?.lookup(friend);
  pill.dataset.ign = friend.name;
  pill.replaceChildren();
  pill.hidden = !tag && !guild && pill.tagName === "SPAN";
  const text = document.createElement("span");
  let buddyLabel = "";
  if (guild) {
    pill.className = "member-pill member-group guilds";
    text.textContent = guild.saved ? tag : guild.name;
    const image = guildEmblem(guild.emblem);
    if (image) pill.append(image);
    if (tag && !guild.saved) buddyLabel = "· " + tag;
  } else {
    pill.className = "member-pill member-group " + clockTagCategory(tag);
    text.textContent = tag || "+ Add group";
  }
  pill.append(text);
  if (buddyLabel) {
    const buddy = document.createElement("span");
    buddy.className = "buddy-label";
    buddy.textContent = buddyLabel;
    pill.append(buddy);
  }
  if (!pill.dataset.friendHover) pill.title = text.textContent + (buddyLabel ? " " + buddyLabel : "");
}

function initDirectory() {
  const byId = id => document.getElementById(id);
  const sort = byId("directorySort"), grouped = byId("directoryGrouped");
  const rows = byId("directoryRows"), all = byId("directoryAll"), bulk = byId("directoryBulk");
  const region = byId("directoryRegion"), group = byId("groupDialog"), tag = byId("groupName");
  const prev = byId("directoryPrev"), next = byId("directoryNext");
  const toast = byId("friendUndo");
  const selected = new Set(), removed = new Map();
  const pageSize = 12;
  let page = 0, mounted = [], undoTimer, tagSource, originalOrder;
  const key = friend => friend.name.toLowerCase();
  const compare = new Intl.Collator(undefined, { sensitivity: "base", numeric: true }).compare;

  function refreshTags() {
    if (tagSource === state.clockFriends) return;
    tagSource = state.clockFriends;
    const tags = new Set(state.clockFriends.map(friend => friend.tag).filter(Boolean));
    byId("friendTags").replaceChildren(...[...tags].sort(compare).map(value => new Option(value, value)));
  }

  function reset() {
    page = 0;
    selected.clear();
  }

  function syncSelection() {
    let count = 0;
    for (const { friend, box, row } of mounted) {
      box.checked = selected.has(key(friend));
      row.classList.toggle("selected", box.checked);
      if (box.checked) count++;
    }
    all.disabled = !mounted.length;
    all.checked = !!count && count === mounted.length;
    all.indeterminate = !!count && !all.checked;
    bulk.hidden = !selected.size;
    byId("directorySelected").textContent = `${selected.size} selected`;
  }

  function refreshSeen() {
    for (const { friend, seen } of mounted) seen.hidden = !isSeenFriend(friend);
  }

  function makeRow(friend) {
    const row = document.createElement("div");
    row.className = "member-grid member-row";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.setAttribute("aria-label", `Select ${friend.name}`);
    box.addEventListener("change", () => {
      if (box.checked) selected.add(key(friend));
      else selected.delete(key(friend));
      syncSelection();
    });
    const identity = document.createElement("div");
    identity.className = "member-identity";
    if (state.classicRankSprites) identity.append(mapAvatar(friend));
    const nick = document.createElement("div");
    nick.className = "member-stack";
    const link = document.createElement("a");
    link.href = buildClassicRankProfileUrl(friend.name, state.classicRankWorld);
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.title = `View ${friend.name} on ClassicRank`;
    link.textContent = friend.name;
    const seen = document.createElement("small");
    seen.textContent = "Seen in chat";
    identity.append(nick);

    function action(label, className, ariaLabel, run) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = className;
      button.textContent = label;
      button.setAttribute("aria-label", `${ariaLabel} ${friend.name}`);
      button.addEventListener("click", run);
      return button;
    }
    function edit(field) {
      if (state.liveGuild) return;
      openFriendDialog(friend.zoneId, friend.name);
      field?.focus();
    }
    const readOnly = Boolean(state.liveGuild);
    box.disabled = readOnly;
    const groupButton = action("", "", "Edit group for", () => edit(el.friendTag));
    groupButton.disabled = readOnly;
    setMemberGroup(groupButton, friend);
    nick.append(link, groupButton, seen);
    const zone = action("Assign zone…", "member-pill " + (friend.zoneId ? "assigned" : "missing"),
      "Set region for", () => edit(el.friendZone));
    zone.disabled = readOnly;
    const actions = document.createElement("div");
    actions.className = "member-actions";
    if (!readOnly) {
      actions.append(action("Edit", "clock-action-btn", "Edit", () => edit()),
        action("×", "member-remove", "Remove", () => removeFriends([friend])));
    }
    row.append(box, identity, zone, actions);
    return { row, box, seen, zone, friend };
  }

  function render(friends, clocks, now, refresh) {
    const zones = new Map(clocks.map(clock => [clock.id, clock]));
    const label = friend => zones.get(friend.zoneId)?.label || "Unsorted";
    const minutes = friend => friend.zoneId
      ? (Math.floor(now.getTime() / 60000) + zones.get(friend.zoneId).offset + 1440) % 1440 : 1440;
    const byRegion = (a, b) => Number(!a.zoneId) - Number(!b.zoneId) || compare(label(a), label(b));
    const order = {
      region: byRegion, time: (a, b) => minutes(a) - minutes(b),
      group: (a, b) => compare(a.tag || "", b.tag || ""), name: () => 0,
    }[sort.value];
    const list = [...friends].sort((a, b) => (grouped.checked && byRegion(a, b)) || order(a, b) || compare(a.name, b.name));
    const keys = new Set(list.map(key));
    for (const id of selected) if (!keys.has(id)) selected.delete(id);
    page = Math.min(page, Math.max(0, Math.ceil(list.length / pageSize) - 1));
    const start = page * pageSize;
    const visible = list.slice(start, start + pageSize);
    // Keep keyboard focus, decoded sprites and checkboxes mounted across minute ticks.
    if (refresh || visible.length !== mounted.length || visible.some((f, i) => mounted[i].friend !== f)) {
      mounted = visible.map(makeRow);
      const children = [];
      for (const [index, { friend, row }] of mounted.entries()) {
        if (grouped.checked && visible[index - 1]?.zoneId !== friend.zoneId) {
          const heading = document.createElement("strong");
          heading.className = "member-section";
          heading.textContent = `${label(friend)} · ${list.filter(f => f.zoneId === friend.zoneId).length}`;
          children.push(heading);
        }
        children.push(row);
      }
      rows.replaceChildren(...children);
      if (!list.length) rows.textContent = state.clockFriends.length ? "No members match these filters."
        : state.liveGuild ? "No members to show. Check the live roster above." : "Add a friend, import a guild or restore a buddy backup.";
      refreshSeen();
    }
    for (const { friend, zone } of mounted) {
      const clock = zones.get(friend.zoneId);
      if (!clock) continue;
      zone.textContent = `${clock.label} · ${clock.time} ${clock.isDay ? "☀" : "☾"}`;
      zone.title = clock.cities;
      zone.setAttribute("aria-label", `${friend.name}, ${zone.textContent}. Change region`);
    }
    byId("directoryCount").textContent = `${list.length ? start + 1 : 0}–${start + visible.length} of ${list.length} members`;
    prev.disabled = !page;
    next.disabled = start + visible.length >= list.length;
    syncSelection();
  }

  function changeSelected(changes) {
    if (state.liveGuild || !selected.size) return;
    const friends = state.clockFriends.map(friend => selected.has(key(friend)) ? { ...friend, ...changes } : friend);
    const prior = [...selected];
    selected.clear();
    if (saveClockFriends(friends, changes.zoneId ? [changes.zoneId] : []) === false) prior.forEach(name => selected.add(name));
  }

  let imported;
  function dismissUndo() {
    imported = null;
    clearTimeout(undoTimer);
    removed.clear();
    originalOrder = null;
    toast.hidden = true;
  }

  function offerImportUndo(previous, changed, label = "guildmates") {
    dismissUndo();
    imported = { previous: new Map(previous.map(friend => [key(friend), friend])), changed };
    byId("friendRemoved").textContent = "Imported " + changed.size + " " + label;
    toast.hidden = false;
    undoTimer = setTimeout(dismissUndo, 8000);
  }

  function offerUndo(friends) {
    if (imported) dismissUndo();
    // Combine rapid removals so the next click cannot erase an earlier Undo.
    originalOrder ??= new Map(state.clockFriends.map((friend, i) => [key(friend), i]));
    for (const friend of friends) removed.set(key(friend), friend);
    byId("friendRemoved").textContent = "Removed " + (removed.size === 1 ? friends[0].name : `${removed.size} members`);
    toast.hidden = false;
    clearTimeout(undoTimer);
    undoTimer = setTimeout(dismissUndo, 8000);
  }

  byId("friendRestore").addEventListener("click", () => {
    if (imported) {
      const { previous, changed } = imported;
      const friends = state.clockFriends.flatMap(friend => {
        const update = changed.get(key(friend));
        if (!update || friend.tag !== update.tag || friend.zoneId !== update.zoneId) return [friend];
        return previous.get(key(friend)) || [];
      });
      if (saveClockFriends(friends) !== false) dismissUndo();
      return;
    }
    // Preserve later edits, including names re-added from another tab.
    const restore = [...removed.values()].filter(friend => !findClockFriend(friend.name));
    if (!removed.size) return;
    if (state.clockFriends.length + restore.length > MAX_CLOCK_FRIENDS) {
      byId("friendRemoved").textContent = "Make room in the directory to restore these members.";
      return;
    }
    const rank = friend => originalOrder.get(key(friend)) ?? MAX_CLOCK_FRIENDS;
    const friends = [...state.clockFriends, ...restore].sort((a, b) => rank(a) - rank(b));
    if (saveClockFriends(friends) !== false) dismissUndo();
  });
  byId("clockAddBtn").addEventListener("click", () => openFriendDialog(""));
  el.pinnedClocks.addEventListener("toggle", () => renderWorldClocks({ refreshFriends: true }));
  for (const control of [sort, grouped]) control.addEventListener("change", () => {
    page = 0;
    renderWorldClocks({ refreshFriends: true });
  });
  for (const [button, step] of [[prev, -1], [next, 1]]) button.addEventListener("click", () => {
    page += step;
    renderWorldClocks();
    byId("memberDirectory").scrollIntoView({ block: "start" });
  });
  all.addEventListener("change", () => {
    for (const { friend } of mounted) {
      if (all.checked) selected.add(key(friend));
      else selected.delete(key(friend));
    }
    syncSelection();
  });
  byId("directoryClear").addEventListener("click", () => { selected.clear(); syncSelection(); });
  for (const zone of WORLD_CLOCK_ZONES) region.add(new Option(zone.label, zone.id));
  region.addEventListener("change", () => {
    if (region.value) changeSelected({ zoneId: region.value === "unsorted" ? "" : region.value });
    region.value = "";
  });
  byId("directoryGroup").addEventListener("click", () => {
    tag.value = "";
    byId("groupTitle").textContent = `Set group · ${selected.size} selected`;
    group.showModal();
  });
  byId("groupCancel").addEventListener("click", () => group.close());
  byId("groupForm").addEventListener("submit", event => {
    event.preventDefault();
    group.close();
    changeSelected({ tag: cleanFriendText(tag.value) });
  });
  byId("directoryRemove").addEventListener("click", () => {
    removeFriends(state.clockFriends.filter(friend => selected.has(key(friend))));
  });
  return { render, reset, refreshTags, refreshSeen, offerUndo, offerImportUndo, dismissUndo };
}

function createFriendPill(friend, focusAfterRemove, roster = false) {
  const world = state.classicRankWorld;
  const worldLabel = world === "zenith" ? "Zenith" : "Windia";
  const pill = document.createElement("span");
  pill.className = "clock-friend";
  const link = document.createElement("a");
  link.className = "clock-friend-link";
  link.href = buildClassicRankProfileUrl(friend.name, world);
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  if (roster) {
    link.append(mapAvatar(friend));
  } else if (state.classicRankSprites) {
    if (friend.zoneId) pill.classList.add("with-avatar");
    link.append(getFriendSprite(friend.name, world).inline);
    link.title = ""; // Suppress the clock row's native tooltip.
    bindFriendHover(link, friend.name, worldLabel);
  } else {
    link.title = `Open ${friend.name} on ClassicRank (${worldLabel})`;
  }
  const label = document.createElement("span");
  label.className = "clock-friend-name";
  const dot = document.createElement("span");
  dot.className = "clock-friend-seen";
  dot.title = "Seen in chat";
  dot.dataset.sender = friend.name.toLowerCase();
  if (roster) dot.hidden = !state.seenSenders.has(dot.dataset.sender);
  label.append(dot, friend.name);
  if (roster || !friend.zoneId) {
    const stack = document.createElement("span");
    stack.className = "member-stack";
    const group = document.createElement("span");
    if (!roster && state.classicRankSprites) group.dataset.friendHover = "1";
    else label.title = friend.name;
    setMemberGroup(group, friend);
    stack.append(label, group);
    link.append(stack);
  } else {
    link.append(label);
  }
  pill.append(link);
  if (!state.liveGuild) {
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "clock-friend-remove";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `Remove ${friend.name}`);
    remove.addEventListener("click", () => {
      removeFriends([friend]);
      if (!state.clockFriends.length) document.getElementById("clockImportBtn").focus();
      else if (state.clockFriendQuery || (!friend.zoneId && el.clockUnsorted.hidden)) el.clockFriendSearch.focus();
      else if (roster && el.mapRegionRoster.hidden) el.clockFriendSearch.focus();
      else focusAfterRemove.focus();
    });
    if (roster || !friend.zoneId) {
      const assign = document.createElement("button");
      assign.type = "button";
      assign.className = "clock-action-btn";
      assign.textContent = roster ? "Edit" : "Assign";
      assign.setAttribute("aria-label", roster ? `Edit ${friend.name}` : `Assign ${friend.name} to a time zone`);
      assign.addEventListener("click", () => openFriendDialog(friend.zoneId, friend.name));
      if (!roster && state.clockView === "map") enableFriendPlacement(pill, link, friend);
      pill.append(assign);
    }
    pill.append(remove);
  }
  return pill;
}

function renderClockFriends(onlyRow, visibleFriends = state.clockFriends) {
  hideFriendHover();
  for (const row of onlyRow ? [onlyRow] : el.clockGrid.children) {
    const { zoneId } = row.dataset;
    const strip = row.querySelector(".clock-friends");
    const actions = strip.querySelector(".clock-friend-actions");
    const add = strip.querySelector(".clock-friend-add");
    for (const pill of strip.querySelectorAll(".clock-friend, .clock-friend-more")) pill.remove();
    const friends = visibleFriends.filter(friend => friend.zoneId === zoneId);
    const extra = friends.length - CLOCK_ZONE_VISIBLE_FRIENDS;
    const expanded = Boolean(state.clockFriendQuery) || state.expandedClockZones.has(zoneId);
    if (!state.clockFriendQuery && extra <= 0) state.expandedClockZones.delete(zoneId);
    for (const friend of expanded ? friends : friends.slice(0, CLOCK_ZONE_VISIBLE_FRIENDS)) {
      strip.insertBefore(createFriendPill(friend, add), actions);
    }
    if (!state.clockFriendQuery && extra > 0) {
      const more = document.createElement("button");
      more.type = "button";
      more.className = "clock-friend-more";
      more.setAttribute("aria-expanded", String(expanded));
      more.textContent = expanded ? "Show less" : `+${extra} more`;
      more.addEventListener("click", () => {
        if (expanded) state.expandedClockZones.delete(zoneId);
        else state.expandedClockZones.add(zoneId);
        renderClockFriends(row, visibleFriends);
        strip.querySelector(".clock-friend-more").focus();
      });
      actions.insertBefore(more, add);
    }
  }
  refreshSeenFriends();
}

function resetUnsortedMove() {
  el.unsortedZoneSelect.value = "";
  el.unsortedMove.disabled = true;
}

function renderUnsorted(visibleFriends) {
  const friends = visibleFriends.filter(friend => !friend.zoneId);
  el.clockUnsorted.hidden = !friends.length;
  el.unsortedFriends.replaceChildren();
  if (!friends.length) {
    state.unsortedExpanded = false;
    resetUnsortedMove();
  }
  el.unsortedCount.textContent = `Unsorted (${friends.length})`;
  el.unsortedMove.textContent = `Move ${friends.length}`;
  const extra = friends.length - UNSORTED_VISIBLE_FRIENDS;
  if (extra <= 0) state.unsortedExpanded = false;
  const expanded = state.unsortedExpanded || Boolean(state.clockFriendQuery);
  el.unsortedMore.hidden = !!state.clockFriendQuery || extra <= 0;
  el.unsortedMore.textContent = expanded ? "Show less" : `+${extra} more`;
  el.unsortedMore.setAttribute("aria-expanded", String(expanded));
  for (const friend of expanded ? friends : friends.slice(0, UNSORTED_VISIBLE_FRIENDS)) {
    el.unsortedFriends.append(createFriendPill(friend, el.unsortedZoneSelect));
  }
}

function refreshUnsorted() {
  hideFriendHover();
  renderUnsorted(getClockView().friends);
  refreshSeenFriends();
}

function initUnsorted() {
  el.unsortedMore.addEventListener("click", () => {
    state.unsortedExpanded = !state.unsortedExpanded;
    refreshUnsorted();
  });
  el.unsortedZoneSelect.addEventListener("change", () => {
    el.unsortedMove.disabled = !el.unsortedZoneSelect.value;
  });
  el.unsortedMove.addEventListener("click", () => {
    const zoneId = el.unsortedZoneSelect.value;
    if (!zoneId || state.draggedClock) return;
    const label = el.unsortedZoneSelect.selectedOptions[0].textContent;
    const moving = new Set(getClockView().friends.filter(friend => !friend.zoneId));
    if (saveClockFriends(state.clockFriends.map(friend => moving.has(friend) ? { ...friend, zoneId } : friend), [zoneId]) === false) return;
    resetUnsortedMove();
    showFriendConfirmation(`Moved ${moving.size} to ${label}.`);
    (el.clockUnsorted.hidden ? el.clockFriendSearch : el.unsortedZoneSelect).focus();
  });
}

function initClockSearch() {
  const input = el.clockFriendSearch;
  function search() {
    state.unsortedExpanded = false;
    if (state.clockView === "map") {
      state.mapExpanded = false;
      el.mapRegionFilter.value = "";
    }
    resetUnsortedMove();
    state.clockFriendQuery = input.value.trim().toLowerCase();
    state.directory?.reset();
    refreshClockResults(input);
  }
  function clear() {
    input.value = "";
    search();
    input.focus();
  }
  input.addEventListener("input", search);
  el.clockSearchClear.addEventListener("click", clear);
  el.mapFilterChip.addEventListener("click", () => {
    state.clockTagFilter = "";
    clear();
  });
  input.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    clear();
  });
}

function refreshClockResults(control) {
  // The roster above these controls can open or close on each keystroke or pill click.
  const anchor = state.clockView === "map" && (control !== el.clockFriendSearch || document.activeElement === control);
  const top = anchor ? control.getBoundingClientRect().top : null;
  renderWorldClocks({ refreshFriends: true });
  if (!Number.isFinite(top) || typeof globalThis.window?.scrollBy !== "function") return;
  const delta = control.getBoundingClientRect().top - top;
  if (Math.abs(delta) >= 1) window.scrollBy(0, delta);
}

function getClockView(now = new Date()) {
  const query = state.clockFriendQuery;
  el.clockSearchClear.hidden = !query;
  const filter = state.clockTagFilter;
  const group = filter === "unsorted" ? state.clockFriends.filter(friend => !friend.zoneId)
    : filter ? state.clockFriends.filter(friend => matchesClockTag(friend.tag, filter)) : state.clockFriends;
  if (!query) {
    el.clockSearchMeta.textContent = "";
    return { ids: state.clockIds, friends: group, group };
  }
  const place = searchClockPlaces(query, now);
  const friends = group.filter(friend => matchesFriendQuery(friend, query, place?.zone.id));
  const placeId = place && !friends.some(friend => matchesFriendQuery(friend, query)) ? place.zone.id : "";
  const zones = new Set(friends.map(friend => friend.zoneId).filter(Boolean));
  if (placeId) zones.add(placeId);
  // Preserve pinned order, then show matching unpinned zones temporarily.
  const ids = state.clockIds.filter(id => zones.has(id));
  for (const id of zones) {
    if (!state.clockIds.includes(id)) ids.push(id);
  }
  const count = friends.length;
  let summary = count
    ? `${count} ${count === 1 ? "match" : "matches"}`
    : `No saved friends match "${el.clockFriendSearch.value.trim()}"`;
  if (filter) {
    summary += ` in ${clockTagLabel(filter)}`;
  }
  if (place) summary = clockPlaceReading(place, now) + (friends.length ? ` · ${summary}` : "");
  else if (!state.clockFriends.length) summary = "No matching region";
  if (el.clockSearchMeta.textContent !== summary) el.clockSearchMeta.textContent = summary;
  return { ids, friends, group, placeId, searchRegion: place?.zone.id };
}

function matchesFriendQuery(friend, query, region) {
  return friend.name.toLowerCase().includes(query) || !!friend.tag?.toLowerCase().includes(query)
    || (!!region && friend.zoneId === region);
}

function clockTagCategory(tag) {
  if (!tag) return "untagged";
  return /^Guild(?:\s*:|$)/i.test(tag) ? "guilds" : "buddies";
}

function matchesClockTag(tag, key) {
  return !key || key === clockTagCategory(tag) || key === `tag:${tag || ""}`;
}

function clockTagLabel(key) {
  if (!key) return "All";
  if (key === "unsorted") return "Unsorted";
  if (key === "guilds") return "Guilds";
  if (key === "buddies") return "Buddy Lists";
  if (key === "untagged") return "Untagged";
  return key.slice(4);
}

function buildMapExportPresets(assigned) {
  const counts = new Map();
  for (const { tag = "" } of assigned) counts.set(tag, (counts.get(tag) || 0) + 1);
  const presets = [{ key: "", count: assigned.length }];
  const tags = [...counts.keys()].filter(Boolean).sort((a, b) => a.localeCompare(b));
  for (const category of ["guilds", "buddies"]) {
    const groups = tags.filter(tag => clockTagCategory(tag) === category);
    if (groups.length > 1) presets.push({ key: category, count: groups.reduce((n, tag) => n + counts.get(tag), 0) });
    for (const tag of groups) presets.push({ key: `tag:${tag}`, count: counts.get(tag), tag });
  }
  if (tags.length && counts.has("")) presets.push({ key: "untagged", count: counts.get("") });
  return presets;
}

function renderClockTagFilter() {
  const bar = el.clockTagFilter;
  const presets = buildMapExportPresets(state.clockFriends);
  const unassigned = state.clockFriends.filter(friend => !friend.zoneId).length;
  if (unassigned) presets.splice(1, 0, { key: "unsorted", count: unassigned });
  if (state.clockTagFilter && !presets.some(preset => preset.key === state.clockTagFilter)) {
    state.clockTagFilter = "";
    state.directory?.reset();
    resetUnsortedMove();
    state.unsortedExpanded = false;
  }
  const hidden = !state.clockFriends.length;
  if (hidden && bar.hidden) return;
  const focused = document.activeElement;
  const restore = bar.contains(focused);
  bar.hidden = hidden;
  if (hidden) {
    bar.replaceChildren();
    if (restore) el.clockCustomizeBtn.focus();
    return;
  }
  const buttons = presets.map(({ key, count }, index) => {
    let button = bar.children[index];
    if (button?.dataset.filter !== key) {
      button = document.createElement("button");
      button.type = "button";
      button.className = "clock-action-btn";
      button.dataset.filter = key;
      button.addEventListener("click", () => {
        if (state.clockTagFilter === key) return;
        state.clockTagFilter = key;
        state.directory?.reset();
        resetUnsortedMove();
        state.unsortedExpanded = false;
        state.mapExpanded = false;
        el.mapRegionFilter.value = "";
        refreshClockResults(button);
      });
    }
    const label = `${clockTagLabel(key)} (${count})`;
    if (button.textContent !== label) button.textContent = label;
    button.setAttribute("aria-pressed", String(state.clockTagFilter === key));
    return button;
  });
  if (buttons.length !== bar.children.length || buttons.some((button, i) => button !== bar.children[i])) {
    bar.replaceChildren(...buttons);
    if (restore) (buttons.find(button => button.dataset.filter === focused.dataset.filter) || buttons[0]).focus();
  }
}

function renderMapFilterChip() {
  const chip = el.mapFilterChip;
  const filter = state.clockTagFilter;
  const query = state.clockFriendQuery;
  chip.hidden = !!state.placingFriend || (!filter && !query);
  if (chip.hidden) return;

  let summary = filter ? clockTagLabel(filter) : "Search:";
  if (query) summary += `${filter ? " ·" : ""} "${el.clockFriendSearch.value.trim()}"`;
  chip.firstElementChild.textContent = summary;
  chip.title = summary;
  chip.setAttribute("aria-label", `Clear map filter: ${summary}`);
}

function renderWorldClocks({ refreshFriends = false } = {}) {
  // Both a drop and a cancelled drag render again after releasing the row.
  state.guilds?.load();
  if (refreshFriends) state.pendingClockFriendRefresh = true;
  if (!el.clockGrid || state.draggedClock) return;
  const now = new Date();
  const local = getZoneClockParts(now);
  el.clockLocalTime.textContent = local.time;
  el.clockLocalZone.textContent = `· ${local.weekday}, ${local.tag}`;
  const format = state.clock24h ? "24" : "12";
  for (const btn of el.clockFormats) {
    btn.setAttribute("aria-pressed", String(btn.dataset.clockFormat === format));
  }

  const customizing = el.clockCustomizeModal?.open;
  if (state.pendingClockFriendRefresh) {
    renderClockTagFilter();
    state.directory?.refreshTags();
  }
  const { ids, friends, group, placeId = "", searchRegion } = getClockView(now);
  state.searchRegion = searchRegion;
  if (state.clockPlaceId !== placeId) {
    if (state.clockPlaceId && state.mapRegion === state.clockPlaceId) selectMapRegion(null);
    state.clockPlaceId = placeId;
    state.pendingClockFriendRefresh = true;
  }
  if (el.friendDialog?.open && el.friendCitySearch.value.trim()) previewFriendCity(now);
  if (state.placingFriend && el.mapPlaceSearch.value) previewMapPlace(now);
  const map = state.clockView === "map";
  const clocks = WORLD_CLOCK_ZONES.map((z) => ({ ...z, ...getZoneClockParts(now, z.tz) }));
  for (const clock of clocks) {
    clock.relative = (clock.offsets ?? [clock.offset]).map(offset => {
      const hours = (offset - local.offset) / 60;
      return hours ? `${hours > 0 ? "+" : ""}${hours}h` : "Same";
    }).join(" to ");
  }
  if (customizing) renderClockPicker(clocks, now);
  if (el.mapExportModal?.open) refreshMapExport(now);
  if (map) {
    if (state.pendingClockFriendRefresh) {
      state.pendingClockFriendRefresh = false;
      hideFriendHover();
      renderUnsorted(friends);
      renderMapFriends(group);
    } else updateFriendHover();
    updateMapTimes(clocks, now);
    return;
  }
  if (state.directory) {
    state.directory.render(friends, clocks, now, state.pendingClockFriendRefresh);
    if (!el.pinnedClocks.open) {
      state.pendingClockFriendRefresh = false;
      return;
    }
  }
  const selected = ids.map(id => clocks.find(clock => clock.id === id));
  // Keep interactive elements mounted on minute ticks and visibility changes.
  for (const row of [...el.clockGrid.children]) {
    if (!ids.includes(row.dataset.zoneId)) row.remove();
  }
  let added = false;
  for (const [index, clock] of selected.entries()) {
    let chip = el.clockGrid.querySelector(`[data-zone-id="${clock.id}"]`);
    if (!chip) {
      chip = el.clockCard.content.firstElementChild.cloneNode(true);
      chip.dataset.zoneId = clock.id;
      if (clock.tz === "US_RANGE") chip.dataset.range = "true";
      const add = chip.querySelector(".clock-friend-add");
      add.title = `Add friend in ${clock.label}`;
      add.setAttribute("aria-label", add.title);
      add.addEventListener("click", () => openFriendDialog(clock.id));
      added = true;
    }
    const current = el.clockGrid.children[index];
    if (chip !== current) {
      // Preserve focus and running sprite animations when the browser supports atomic moves.
      if (chip.isConnected && el.clockGrid.moveBefore) el.clockGrid.moveBefore(chip, current ?? null);
      else el.clockGrid.insertBefore(chip, current ?? null);
    }
    const handle = chip.querySelector(".clock-drag-handle");
    handle.hidden = Boolean(state.clockFriendQuery);
    handle.setAttribute("aria-label",
      `Reorder ${clock.label}, position ${index + 1} of ${selected.length}. Use arrow keys to move.`);
    chip.classList.toggle("same", !clock.offsets && clock.offset === local.offset);
    chip.classList.toggle("night", !clock.isDay);
    chip.title = `${clock.label} · ${clock.fullName} (${clock.tag}) · ${clock.cities} · ${clock.isDay ? "Daytime" : "Nighttime"}`;
    chip.querySelector(".clock-chip-label").textContent = clock.label;
    chip.querySelector(".clock-offset").textContent = clock.relative;
    chip.querySelector(".clock-chip-time").textContent = clock.time;
    chip.querySelector(".clock-day-diff").textContent = clockDayDiff(clock.day, local.day);
    chip.querySelector(".clock-chip-tag").textContent = clock.tag;
    chip.querySelector(".clock-cities").textContent = clock.cities;
  }
  el.clockGrid.dataset.count = selected.length;
  if (added || state.pendingClockFriendRefresh) {
    state.pendingClockFriendRefresh = false;
    renderClockFriends(null, friends);
  } else updateFriendHover();
}

const MAP_ROSTER_LIMIT = 18;
const mapRegions = new Map();

function loadClockView() {
  return safeStorageGet(STORAGE_KEYS.clockView) === "list" ? "list" : "map";
}

function setClockView(view, preview = false) {
  if (!preview && view !== state.clockView) {
    if (view === "list" && (mapZoom > 1 || mapZoomFrame !== null)) setMapZoom(1, null, false);
    hideFriendHover();
    state.placingFriend = null;
    state.directory?.reset();
    mapHints.clear();
    selectMapRegion(null);
    el.mapRegionFriends.replaceChildren();
    for (const region of mapRegions.values()) {
      region.party.replaceChildren();
      region.partyKey = null;
    }
  }
  state.clockView = view;
  el.worldClockBar.dataset.view = view;
  if (view === "list") el.mapFilterChip.hidden = true;
  for (const button of el.clockViews) {
    button.setAttribute("aria-pressed", button.dataset.clockView === view);
  }
}

function mapAvatar(friend, crowd = false) {
  const avatar = document.createElement("span");
  avatar.className = "map-avatar";
  avatar.title = friend.name;
  avatar.setAttribute("aria-hidden", "true");
  avatar.textContent = Array.from(friend.name)[0].toUpperCase();
  if (!state.classicRankSprites) return avatar;

  const { image } = getFriendSprite(friend.name, state.classicRankWorld);
  function draw() {
    if (!image.naturalWidth || !image.naturalHeight) return;
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) return;
    context.drawImage(image, 0, 0);
    avatar.replaceChildren(canvas);
    // Give each face its own hit area, independent of transparent padding.
    if (crowd) {
      const face = document.createElement("span");
      face.className = "map-face";
      avatar.append(face);
    }
  }
  if (image.complete) draw();
  else image.decode().then(draw, () => {}); // Keep the initial on failed loads.
  return avatar;
}

function mapFriendCount(count) {
  return `${count} friend${count === 1 ? "" : "s"}`;
}

function renderMapFriends(group) {
  const active = state.placingFriend && findClockFriend(state.placingFriend);
  if (!active || active.zoneId) state.placingFriend = null;
  for (const region of mapRegions.values()) region.friends = [];
  for (const friend of group) mapRegions.get(friend.zoneId)?.friends.push(friend);
  for (const { friends } of mapRegions.values()) friends.sort((a, b) => a.name.localeCompare(b.name));
  renderMapTargets();
}

function isSeenFriend(friend) {
  return state.seenSenders.has(friend.name.toLowerCase());
}

function arrangeMapParty(friends, count) {
  const metrics = friend => state.spriteCache.get(`${state.classicRankWorld}:${friend.name.toLowerCase()}`)?.metrics;
  return arrangeParty(friends, count, isSeenFriend, state.classicRankSprites ? metrics : null);
}

// Live and preview can be waiting for the same batch of images.
const mapSpriteUpdates = new Set();
let mapSpriteFrame = 0;
function scheduleMapSpriteUpdate(update) {
  mapSpriteUpdates.add(update);
  if (mapSpriteFrame) return;
  mapSpriteFrame = requestAnimationFrame(() => {
    mapSpriteFrame = 0;
    const updates = [...mapSpriteUpdates];
    mapSpriteUpdates.clear();
    for (const refresh of updates) refresh();
  });
}

// Let staggered cape loads settle without waiting indefinitely on a slow batch.
let mapSettleTimer, mapMaxWaitTimer;
function scheduleMapArrangement() {
  clearTimeout(mapSettleTimer);
  mapSettleTimer = setTimeout(flushMapArrangement, 200);
  mapMaxWaitTimer ??= setTimeout(flushMapArrangement, 600);
}

function flushMapArrangement() {
  clearTimeout(mapSettleTimer);
  clearTimeout(mapMaxWaitTimer);
  mapMaxWaitTimer = null;
  scheduleMapSpriteUpdate(rearrangeMap);
}

function rearrangeMap() {
  if (state.clockView === "map" && state.classicRankSprites) refreshMapHeadliners();
}

function mapHeadliner(friend, crowd) {
  const avatar = mapAvatar(friend, crowd);
  avatar.dataset.name = friend.name;
  if (isSeenFriend(friend)) {
    avatar.classList.add("seen");
    avatar.title += " · Seen in chat";
  }
  if (state.classicRankSprites) {
    avatar.title = "";
    bindFriendHover(avatar, friend.name, state.classicRankWorld === "zenith" ? "Zenith" : "Windia");
  }
  return avatar;
}

function refreshMapHeadliners() {
  for (const region of mapRegions.values()) {
    const { friends, party, button } = region;
    // Compare membership separately from slot order. An unrelated chat
    // refresh can arrive while a pointer is holding a pending shuffle.
    const first = arrangeMapParty(friends, region.count);
    const key = JSON.stringify([state.classicRankWorld, state.classicRankSprites, friends.length,
      first.map(friend => [friend.name, isSeenFriend(friend)]).sort(([a], [b]) => a.localeCompare(b))]);
    const rearranging = region.partyKey === key;
    if (rearranging && first.every((friend, i) => party.children[i]?.dataset.name === friend.name)) continue;
    const hover = state.friendHover && party.contains(state.friendHover.link) ? state.friendHover : null;
    if (rearranging && hover && !hover.focusRect) {
      hover.deferredArrangement = true;
      continue;
    }
    region.partyKey = key;
    button.classList.toggle("empty", !friends.length);
    party.dataset.count = first.length;
    const crowd = first.length >= MAP_CROWD_START;
    party.classList.toggle("crowd", crowd);
    // A load-only shuffle can move the existing canvases and pending
    // decodes with their friends, even if images arrive over several frames.
    const mounted = rearranging ? new Map(Array.from(party.children, node => [node.dataset.name, node])) : null;
    const focused = rearranging && mapHints.get("keyboard") === region
      ? party.children[region.highlight]?.dataset.name : null;
    if (hover && !rearranging) hideFriendHover();
    party.replaceChildren();
    region.highlight = focused ? Math.max(0, first.findIndex(friend => friend.name === focused)) : 0;
    for (const [index, friend] of first.entries()) {
      const avatar = mounted?.get(friend.name) ?? mapHeadliner(friend, crowd);
      if (crowd) {
        const [col, row] = MAP_HUDDLES[first.length][first.length - index - 1];
        avatar.dataset.col = col;
        avatar.dataset.row = row;
      }
      avatar.classList.toggle("highlight", index === region.highlight);
      party.append(avatar);
    }
    if (rearranging && hover) {
      hover.focusRect = hover.link.getBoundingClientRect();
      updateFriendHover();
    }
    if (friends.length > first.length) {
      const more = document.createElement("span");
      more.className = "map-extra";
      const extra = friends.length - first.length;
      more.dataset.digits = String(extra).length;
      more.textContent = `+${extra}`;
      party.append(more);
    }
  }
  updateMapHint();
}

function isNarrowMap() {
  const viewport = el.clockFriendsMap.parentElement;
  // clientWidth rounds fractional CSS pixels at the container breakpoint.
  return viewport.getBoundingClientRect().width < MAP_NARROW_WIDTH;
}

function renderMapTargets() {
  const placing = state.placingFriend;
  renderMapFilterChip();
  el.mapPlacement.hidden = !placing;
  if (!placing) {
    el.mapPlaceSearch.value = "";
    el.mapPlaceSelect.value = "";
  }
  if (!el.mapPlaceSearch.value) el.mapPlacementText.textContent = placing ? `Place ${placing} on the map or choose a region` : "";
  el.mapPlaceConfirm.disabled = !placing || !mapRegions.has(el.mapPlaceSelect.value);
  el.clockFriendsMap.classList.toggle("placing", !!placing);
  const placementId = placing && el.mapPlaceSearch.value && el.mapPlaceSelect.value;
  const query = !placing && state.clockFriendQuery;
  let total = 0;
  const matches = [], visible = [];
  for (const [id, { zone, button, leader, friends }] of mapRegions) {
    const show = placing || friends.length || state.clockIds.includes(id) || state.clockPlaceId === id;
    button.hidden = !show;
    leader.classList.toggle("hidden", !show);
    button.classList.remove("over");
    const match = query && (state.clockPlaceId === id || friends.some(friend => matchesFriendQuery(friend, query, state.searchRegion)));
    button.classList.toggle("found", placementId === id || !!match);
    button.classList.toggle("dim", !!show && !!query && !match);
    if (!show) continue;
    total += friends.length;
    visible.push({ zone, friends });
    if (match) matches.push(id);
  }
  const dense = visible.some(({ zone }) => MAP_LABELS[zone.id].length === 3);
  el.clockFriendsMap.classList.toggle("dense", dense);
  const narrow = !dense && isNarrowMap();
  el.clockFriendsMap.classList.toggle("narrow", narrow);
  for (const { zone, x, y, width, size, count, shift, party } of mapLayout(visible, dense, narrow)) {
    const region = mapRegions.get(zone.id);
    region.count = count;
    const { button, leader } = region;
    region.rule.setProperty("--party-shift", `${shift / 7.2}cqw`);
    if (count >= MAP_CROWD_START) region.rule.setProperty("--crowd-rise", party.crowdRise);
    button.dataset.size = size;
    button.dataset.width = width;
    if (zone.pin) {
      const [px, py] = zone.pin;
      leader.setAttribute("d", `M${x} ${y - 10}L${px} ${py}m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0`);
    }
  }
  if (state.clockFriendQuery && !placing) {
    if (matches.length === 1) {
      selectMapRegion(matches[0]);
      centerMapRegion(matches[0]);
    } else if (!matches.includes(state.mapRegion)) selectMapRegion(null);
  }
  const summary = state.clockTagFilter === "unsorted"
    ? `${state.clockFriends.filter(friend => !friend.zoneId).length} unplaced`
    : state.clockTagFilter ? `${total} of ${mapFriendCount(state.clockFriends.filter(friend => friend.zoneId).length)}`
    : mapFriendCount(total);
  el.mapCount.textContent = `${summary} · ${visible.length} region${visible.length === 1 ? "" : "s"}`;
  if (state.mapRegion && mapRegions.get(state.mapRegion).button.hidden) selectMapRegion(null);
  renderMapRoster();
  refreshSeenFriends();
}

function selectMapRegion(id) {
  if (state.mapRegion === id) return;
  state.mapRegion = id;
  state.mapExpanded = false;
  el.mapRegionFilter.value = "";
}

function renderMapRoster() {
  const region = mapRegions.get(state.mapRegion);
  for (const item of mapRegions.values()) {
    item.button.setAttribute("aria-expanded", item === region && !state.placingFriend);
  }
  el.mapRegionRoster.hidden = !region || !!state.placingFriend;
  el.mapRegionFriends.replaceChildren();
  if (el.mapRegionRoster.hidden) return;
  const { zone, friends, reading } = region;
  el.mapRegionName.textContent = zone.label;
  el.mapRegionCities.textContent = zone.cities;
  el.mapRegionTime.textContent = reading;
  el.mapRegionCount.textContent = mapFriendCount(friends.length);
  const filter = el.mapRegionFilter;
  filter.hidden = friends.length <= 12;
  if (filter.hidden) filter.value = "";
  const query = filter.value.trim().toLowerCase();
  const nameQuery = state.clockPlaceId === zone.id ? "" : state.clockFriendQuery;
  const matches = seenFirst(friends, isSeenFriend).filter(friend => matchesFriendQuery(friend, nameQuery, state.searchRegion)
    && friend.name.toLowerCase().includes(query));
  for (const friend of state.mapExpanded ? matches : matches.slice(0, MAP_ROSTER_LIMIT)) {
    el.mapRegionFriends.append(createFriendPill(friend, el.mapRegionAdd, true));
  }
  if (!matches.length) el.mapRegionFriends.textContent = friends.length ? "No matching friends" : "No friends here yet";
  const extra = matches.length - MAP_ROSTER_LIMIT;
  el.mapRegionMore.hidden = extra <= 0;
  el.mapRegionMore.textContent = extra <= 0 ? "" : state.mapExpanded ? "Show less" : `+${extra} more`;
  el.mapRegionMore.setAttribute("aria-expanded", state.mapExpanded);
}

// Map insertion order gives the most recent pointer or keyboard interaction priority.
const mapHints = new Map();

function updateMapHint(source, region) {
  if (source) {
    mapHints.delete(source);
    if (region) mapHints.set(source, region);
  }
  let hint = "";
  for (const [key, item] of mapHints) {
    if (item.button.hidden) mapHints.delete(key);
    else {
      hint = item.hint || "";
      const avatar = key === "keyboard" && item.party.children[item.highlight];
      if (avatar && !state.placingFriend) hint = `${avatar.dataset.name} · ${hint}`;
    }
  }
  el.mapRegionHint.hidden = !hint;
  el.mapRegionHint.textContent = hint;
}

function updateMapTimes(clocks, now) {
  renderTwilight(now, "fm-");
  for (const clock of clocks) {
    const region = mapRegions.get(clock.id);
    region.time.textContent = clock.time;
    region.button.classList.toggle("night", !clock.isDay);
    region.reading = `${clock.time} · ${clock.tag} · ${clock.relative}`;
    region.hint = `${clock.regionName ?? clock.label} · ${clock.cities} · ${clock.time} (${clock.mapTag ?? clock.tag})`;
    region.button.title = `${clock.label} · ${clock.cities} · ${region.reading} · ${mapFriendCount(region.friends.length)}`;
    region.button.setAttribute("aria-label", region.button.title);
    if (state.mapRegion === clock.id) el.mapRegionTime.textContent = region.reading;
  }
  updateMapHint();
}

function cancelMapPlacement(restoreFocus = true) {
  const name = state.placingFriend;
  if (!name) return;
  state.placingFriend = null;
  renderMapTargets();
  if (restoreFocus) {
    const buttons = el.unsortedFriends.querySelectorAll(".map-place");
    const place = [...buttons].find(button => button.dataset.name === name);
    (place ?? (el.clockUnsorted.hidden ? el.clockFriendSearch : el.unsortedZoneSelect)).focus();
  }
}

function placeMapFriend(id) {
  const active = findClockFriend(state.placingFriend);
  if (!active || active.zoneId) return cancelMapPlacement();
  state.placingFriend = null;
  if (state.mapRegion !== id) selectMapRegion(null);
  if (saveClockFriends(state.clockFriends.map(friend => friend === active ? { ...friend, zoneId: id } : friend), [id]) === false) {
    state.placingFriend = active.name;
    return;
  }
  const { button, party } = mapRegions.get(id);
  const arrival = [...party.children].find(child => child.dataset.name === active.name);
  (arrival || party.lastElementChild)?.classList.add("placed");
  button.focus({ preventScroll: true });
  button.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function enableFriendPlacement(pill, link, friend) {
  const place = document.createElement("button");
  place.type = "button";
  place.className = "clock-action-btn map-place";
  place.dataset.name = friend.name;
  place.textContent = "Place";
  place.setAttribute("aria-label", `Place ${friend.name} on map`);
  function start() {
    hideFriendHover();
    state.placingFriend = friend.name;
    el.mapPlaceSearch.value = "";
    el.mapPlaceSelect.value = "";
  }
  place.addEventListener("click", () => {
    start();
    renderMapTargets();
    el.mapPlaceSearch.focus({ preventScroll: true });
    el.mapPlacement.scrollIntoView({ block: "nearest" });
  });
  pill.append(place);
  pill.draggable = true;
  link.draggable = false;
  pill.addEventListener("dragstart", event => {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", friend.name);
    start();
    requestAnimationFrame(() => {
      if (state.placingFriend === friend.name) renderMapTargets();
    });
  });
  pill.addEventListener("dragend", () => cancelMapPlacement(false));
}

function initMapRegion(zone, atlas, sheet) {
  const { id } = zone;
  const [label, left, top, wideLeft, wideTop] = MAP_LABELS[id];
  const button = document.createElement("button");
  button.type = "button";
  button.className = "map-region";
  button.dataset.zoneId = id;
  if (zone.tz === "US_RANGE") button.dataset.range = "true";
  button.setAttribute("aria-controls", "mapRegionRoster");
  const party = document.createElement("span");
  party.className = "map-party";
  const pill = document.createElement("span");
  pill.className = "map-time";
  const city = document.createElement("b");
  city.textContent = label;
  const time = document.createElement("time");
  pill.append(el.clockCard.content.querySelector("svg").cloneNode(true), city, time);
  button.append(party, pill);
  const leader = document.createElementNS(atlas.namespaceURI, "path");
  leader.setAttribute("class", "map-leader");
  if (zone.pin) {
    const [x, y] = zone.pickerPin ?? zone.pin;
    const [, , tx, ty] = zone.pin;
    const target = mapPinSize(zone, WORLD_CLOCK_ZONES) / 7.2;
    sheet.insertRule(`.map-pin[data-zone-id="${id}"] {
      left: ${x / 7.2}%; top: ${y / 4.05}%; width: ${target}cqw; height: ${target}cqw;
      --dx: ${(tx - x) / 7.2}cqw; --dy: ${(ty - y) / 7.2}cqw;
    }`);
  }
  const index = sheet.insertRule(`.map-region[data-zone-id="${id}"] { left: ${left / 7.2}%; top: ${top / 4.05}%; }`);
  const rule = sheet.cssRules[index].style;
  if (wideLeft) sheet.insertRule(`#clockFriendsMap:not(.dense) [data-zone-id="${id}"] {
    left: ${wideLeft / 7.2}%; top: ${wideTop / 4.05}%;
  }`);
  atlas.append(leader);
  button.addEventListener("click", event => {
    if (state.placingFriend) return placeMapFriend(id);
    hideFriendHover();
    selectMapRegion(state.mapRegion === id ? null : id);
    renderMapRoster();
    if (state.mapRegion) {
      if (mapZoom > 1) centerMapRegion(id);
      if (event.detail === 0) el.mapRegionName.focus({ preventScroll: true });
      el.mapRegionRoster.scrollIntoView({ block: "nearest" });
    }
  });
  button.addEventListener("dragover", event => {
    if (!state.placingFriend) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    button.classList.add("over");
  });
  button.addEventListener("dragleave", event => {
    if (!button.contains(event.relatedTarget)) button.classList.remove("over");
  });
  button.addEventListener("drop", event => {
    if (!state.placingFriend) return;
    event.preventDefault();
    placeMapFriend(id);
  });
  el.clockFriendsMap.append(button);
  const region = { zone, button, party, time, leader, rule, friends: [] };
  mapRegions.set(id, region);
  button.addEventListener("pointerenter", () => updateMapHint("pointer", region));
  button.addEventListener("pointerleave", () => updateMapHint("pointer"));
  function highlightFriend() {
    updateMapHint("keyboard", region);
    const avatar = party.children[region.highlight];
    if (avatar && state.classicRankSprites && !state.placingFriend) {
      queueFriendHover(avatar, avatar.dataset.name, state.classicRankWorld === "zenith" ? "Zenith" : "Windia", true);
    }
  }
  button.addEventListener("focus", () => {
    if (button.matches(":focus-visible")) {
      if (mapZoom > 1) centerMapRegion(id);
      highlightFriend();
    }
  });
  // One tab stop per region. Arrow through the huddle without nesting
  // interactive controls inside the roster button.
  button.addEventListener("keydown", event => {
    if (state.placingFriend || !region.count || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    party.children[region.highlight].classList.remove("highlight");
    const step = event.key === "ArrowRight" ? 1 : -1;
    region.highlight = (region.highlight + step + region.count) % region.count;
    party.children[region.highlight].classList.add("highlight");
    highlightFriend();
  });
  button.addEventListener("blur", () => {
    if (state.friendHover && party.contains(state.friendHover.link)) hideFriendHover();
    updateMapHint("keyboard");
  });
}

function centerMapRegion(id) {
  const viewport = el.clockFriendsMap.parentElement;
  const button = mapRegions.get(id).button;
  // The region's layout origin is the bottom center of its label.
  const left = button.offsetLeft - viewport.clientWidth / 2;
  if (mapZoom > 1) {
    viewport.scrollTo({
      left, top: button.offsetTop - (button.offsetHeight + viewport.clientHeight) / 2,
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  } else if (viewport.scrollWidth > viewport.clientWidth) {
    viewport.scrollLeft = left;
  }
}

const MAP_ZOOM_STEPS = [1, 1.35, 1.75, 2.25, 3];
let mapZoom = 1, mapZoomTarget = 1, mapZoomFrame = null;

function stepMapZoom(direction) {
  const next = direction > 0
    ? MAP_ZOOM_STEPS.find(level => level > mapZoomTarget)
    : MAP_ZOOM_STEPS.findLast(level => level < mapZoomTarget);
  if (next) setMapZoom(next);
}

function setMapZoom(level, pointer = null, animate = true) {
  const target = Math.max(1, Math.min(3, level));
  if (mapZoomFrame !== null) cancelAnimationFrame(mapZoomFrame);
  mapZoomFrame = null;
  const map = el.clockFriendsMap, viewport = map.parentElement;
  const from = mapZoom;
  mapZoomTarget = target;
  hideFriendHover();
  if ((target === 1 && document.activeElement === el.mapZoomOut) ||
      (target === 3 && document.activeElement === el.mapZoomIn)) {
    el.mapZoomReset.focus({ preventScroll: true });
  }
  el.mapZoomOut.disabled = target === 1;
  el.mapZoomIn.disabled = target === 3;
  const percent = Math.round(target * 100) + "%";
  el.mapZoomReset.textContent = percent;
  el.mapZoomReset.setAttribute("aria-label", "Reset map zoom, " + percent);

  // Keep the original point in atlas coordinates throughout the animation,
  // avoiding cumulative rounding as the browser snaps scroll offsets to pixels.
  const rect = viewport.getBoundingClientRect();
  const x = pointer ? pointer.clientX - rect.left : null;
  const y = pointer ? pointer.clientY - rect.top : null;
  const anchorX = (viewport.scrollLeft + (x ?? viewport.clientWidth / 2)) / from;
  const anchorY = (viewport.scrollTop + (y ?? viewport.clientHeight / 2)) / from;
  function apply(zoom) {
    mapZoom = zoom;
    viewport.classList.toggle("zoomed", zoom > 1);
    map.style.setProperty("--map-zoom", zoom);
    viewport.scrollLeft = anchorX * zoom - (x ?? viewport.clientWidth / 2);
    viewport.scrollTop = zoom === 1 ? 0 : anchorY * zoom - (y ?? viewport.clientHeight / 2);
  }
  if (!animate || target === from || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return apply(target);
  }
  const start = performance.now();
  function frame(now) {
    const t = Math.max(0, Math.min(1, (now - start) / 180));
    apply(target + (from - target) * (1 - t) ** 3);
    mapZoomFrame = t < 1 ? requestAnimationFrame(frame) : null;
  }
  mapZoomFrame = requestAnimationFrame(frame);
}

function initMapNavigation() {
  const map = el.clockFriendsMap, viewport = map.parentElement;
  el.mapZoomIn.addEventListener("click", () => stepMapZoom(1));
  el.mapZoomOut.addEventListener("click", () => stepMapZoom(-1));
  el.mapZoomReset.addEventListener("click", () => setMapZoom(1));
  el.friendsAtlas.addEventListener("keydown", event => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    if (event.key === "+" || event.key === "=") stepMapZoom(1);
    else if (event.key === "-") stepMapZoom(-1);
    else if (event.key === "0") setMapZoom(1);
    else return;
    event.preventDefault();
  });
  viewport.addEventListener("wheel", event => {
    if (!event.ctrlKey || !event.deltaY) return;
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
    setMapZoom(mapZoom * Math.exp(-event.deltaY * unit * .002), event, false);
  }, { passive: false });
  viewport.addEventListener("dblclick", event => {
    if (event.target === map) setMapZoom(mapZoomTarget > 1 ? 1 : 2, event);
  });

  // Touch uses native inertial scrolling. Only capture mouse/pen drags once
  // they've moved far enough to distinguish them from a click on a region.
  let pan;
  viewport.addEventListener("pointerdown", event => {
    if (mapZoom <= 1 || !event.isPrimary || event.button !== 0 || event.pointerType === "touch" ||
        event.target === viewport || event.target.closest("[draggable=true]")) return;
    pan = { id: event.pointerId, x: event.clientX, y: event.clientY,
      left: viewport.scrollLeft, top: viewport.scrollTop, active: false };
  });
  viewport.addEventListener("pointermove", event => {
    if (pan?.id !== event.pointerId) return;
    if (event.buttons === 0 || mapZoom <= 1) return endPan(event);
    const dx = event.clientX - pan.x, dy = event.clientY - pan.y;
    if (!pan.active) {
      if (Math.hypot(dx, dy) < 5) return;
      if (mapZoomFrame !== null) setMapZoom(mapZoom, null, false);
      pan.active = true;
      viewport.setPointerCapture(pan.id);
      viewport.classList.add("panning");
      hideFriendHover();
    }
    viewport.scrollLeft = pan.left - dx;
    viewport.scrollTop = pan.top - dy;
  });
  function endPan(event) {
    if (pan?.id !== event.pointerId) return;
    viewport.classList.remove("panning");
    pan = null;
  }
  for (const type of ["pointerup", "pointercancel", "pointerleave", "lostpointercapture"]) {
    viewport.addEventListener(type, endPan);
  }
}

function highlightMapPlace(zoneId) {
  for (const [id, { button }] of mapRegions) button.classList.toggle("found", id === zoneId);
}

function previewMapPlace(now = new Date()) {
  const query = el.mapPlaceSearch.value.trim();
  const place = searchClockPlaces(query, now);
  el.mapPlaceSelect.value = place?.zone.id ?? "";
  highlightMapPlace(el.mapPlaceSelect.value);
  el.mapPlaceConfirm.disabled = !place;
  el.mapPlacementText.textContent = `Place ${state.placingFriend} · `
    + (place ? clockPlaceReading(place, now) : query ? "No matching region" : "Choose a region");
}

function initFriendsMap() {
  initMapNavigation();
  for (const art of document.querySelectorAll(".clock-atlas-art")) {
    if (art.complete && !art.naturalWidth) art.hidden = true;
    else art.addEventListener("error", () => { art.hidden = true; }, { once: true });
  }
  const atlas = el.clockMap.querySelector(".clock-atlas").cloneNode(true);
  for (const node of atlas.querySelectorAll("[id]")) node.id = "fm-" + node.id;
  for (const node of atlas.querySelectorAll("[fill], [filter], [clip-path]")) {
    for (const attr of node.attributes) {
      if (attr.value.startsWith("url(#")) attr.value = attr.value.replace("url(#", "url(#fm-");
    }
  }
  el.clockFriendsMap.append(atlas);
  const sheet = new CSSStyleSheet();
  hoverCardStyle = sheet.cssRules[sheet.insertRule("#friendHoverCard {}")].style;
  for (const zone of WORLD_CLOCK_ZONES) {
    initMapRegion(zone, atlas, sheet);
    const option = document.createElement("option");
    option.value = zone.id;
    option.textContent = zone.label;
    el.mapPlaceSelect.append(option);
  }
  el.mapPlaceSearch.addEventListener("input", () => {
    previewMapPlace();
    if (el.mapPlaceSelect.value) centerMapRegion(el.mapPlaceSelect.value);
  });
  el.mapPlaceSearch.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    if (!el.mapPlaceConfirm.disabled) el.mapPlaceConfirm.click();
  });
  el.mapPlaceSelect.addEventListener("change", () => {
    el.mapPlaceSearch.value = "";
    highlightMapPlace(null);
    el.mapPlacementText.textContent = `Place ${state.placingFriend}`;
    el.mapPlaceConfirm.disabled = !mapRegions.has(el.mapPlaceSelect.value);
    if (!el.mapPlaceConfirm.disabled) centerMapRegion(el.mapPlaceSelect.value);
  });
  el.mapPlaceConfirm.addEventListener("click", () => {
    const id = el.mapPlaceSelect.value;
    if (state.placingFriend && mapRegions.has(id)) placeMapFriend(id);
  });
  sheet.insertRule(`.map-region { --pill-height: ${MAP_PILL_HEIGHT / 7.2}cqw; }`);
  // Scale the same unit huddle as the PNG, without inline styles or
  // rebuilding canvases when the map crosses the phone breakpoint.
  const columns = new Map(), rows = new Set();
  for (const narrow of [false, true]) {
    const scope = narrow ? ".narrow " : "";
    for (let count = 1; count <= MAP_HEADLINERS; count++) {
      if (narrow && count >= MAP_CROWD_START) continue; // Both breakpoints share the crowd grid.
      const selector = `${scope}.map-party[data-count="${count}"]`;
      const { slots, left, right, top } = partySlots(count, 1, narrow);
      const { badge } = partySlots(count, 1, narrow, 1);
      const height = count >= MAP_CROWD_START ? `(1 + ${-MAP_HUDDLES[count][0][1]} * var(--crowd-rise))` : -top;
      sheet.insertRule(`${selector} {
        --party-count: ${count};
        width: calc(var(--avatar) * ${right - left});
        height: calc(var(--avatar) * ${height});
        --badge-top: calc(var(--avatar) * ${badge.top - top});
        --badge-height: calc(var(--avatar) * ${badge.height});
      }`);
      for (const { dx, dy, z, rank } of slots) {
        if (count >= MAP_CROWD_START) {
          const [col, row] = MAP_HUDDLES[count][z];
          columns.set(col, dx);
          rows.add(row);
          continue;
        }
        sheet.insertRule(`${selector} .map-avatar:nth-child(${rank + 1}) {
          left: calc(50% + var(--avatar) * ${dx - .5});
          bottom: calc(var(--avatar) * ${-dy});
          --depth: ${z};
        }`);
      }
    }
    if (narrow) {
      const { badge } = partySlots(MAP_CROWD_START, 1, true, 1);
      const { top } = partySlots(MAP_CROWD_START, 1, true);
      sheet.insertRule(`.narrow .map-party.crowd { --badge-top: calc(var(--avatar) * ${badge.top - top}); }`);
    }
    for (const extra of [1, 10, 100]) {
      const { badge } = partySlots(1, 1, narrow, extra);
      sheet.insertRule(`${scope}.map-extra[data-digits="${String(extra).length}"] {
        width: calc(var(--avatar) * ${badge.width});
      }`);
    }
  }
  for (const [col, dx] of columns) {
    sheet.insertRule(`.crowd [data-col="${col}"] { left: calc(50% + var(--avatar) * ${dx - .5}); }`);
  }
  for (const row of rows) {
    sheet.insertRule(`.crowd [data-row="${row}"] { bottom: calc(var(--avatar) * var(--crowd-rise) * ${-row}); }`);
  }
  for (let i = 1; i <= MAP_HEADLINERS; i++) {
    sheet.insertRule(`.crowd .map-avatar:nth-child(${i}) { --depth: calc(var(--party-count) - ${i}); }`);
  }
  for (const width of [MAP_PILL_WIDTH, MAP_RANGE_WIDTH]) {
    sheet.insertRule(`.map-region[data-width="${width}"] { --pill-width: ${width / 7.2}cqw; }`);
  }
  for (let size = MAP_CROWD_AVATAR_MIN; size <= MAP_PHONE_AVATAR_MAX; size += 2) {
    sheet.insertRule(`.map-region[data-size="${size}"] { --avatar: ${size / 7.2}cqw; }`);
  }
  document.adoptedStyleSheets.push(sheet);
  setClockView(state.clockView);
  // A temporary map preview must preserve Directory selections and the saved view.
  document.addEventListener("previewmlclock", ({ detail }) => {
    if (detail.view === state.clockView) return;
    setClockView(detail.view, true);
    renderWorldClocks({ refreshFriends: true });
  });
  const map = el.clockFriendsMap;
  new ResizeObserver(() => {
    if (state.clockView !== "map" || map.classList.contains("dense")) return;
    if (isNarrowMap() !== map.classList.contains("narrow")) renderMapTargets();
  }).observe(map.parentElement);
  for (const button of el.clockViews) {
    button.addEventListener("click", () => {
      setClockView(button.dataset.clockView);
      safeStorageSet(STORAGE_KEYS.clockView, state.clockView);
      renderWorldClocks({ refreshFriends: true });
    });
  }
  el.mapRegionAdd.addEventListener("click", () => openFriendDialog(state.mapRegion));
  el.mapRegionClose.addEventListener("click", () => {
    mapRegions.get(state.mapRegion).button.focus();
    selectMapRegion(null);
    renderMapRoster();
  });
  el.mapRegionFilter.addEventListener("input", () => {
    state.mapExpanded = false;
    renderMapRoster();
  });
  el.mapRegionMore.addEventListener("click", () => {
    state.mapExpanded = !state.mapExpanded;
    renderMapRoster();
  });
  el.mapCancel.addEventListener("click", () => cancelMapPlacement());
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && state.placingFriend && !document.querySelector("dialog[open]")) {
      event.preventDefault();
      event.stopPropagation();
      cancelMapPlacement();
    }
  }, true);
}

function mapExportFriends(friends, tag = null, search = "") {
  const query = search.trim().toLowerCase();
  return friends.filter(friend => friend.zoneId && (tag === null || (friend.tag || "") === tag)
    && friend.name.toLowerCase().includes(query)).sort((a, b) => a.name.localeCompare(b.name));
}

function mapExportTitle(tag, fallback = "MapleLounge") {
  const name = tag?.replace(/^Guild:\s*/i, "").trim();
  return `${name || fallback || "MapleLounge"} World Map`;
}

function mapExportFilename(title) {
  const slug = title.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
  return `${slug || "maplelounge-world-map"}.png`;
}

// Share one deadline if the clock ticks while the local artwork is loading.
let pendingMapArt;
function loadMapExportArt() {
  if (pendingMapArt) return pendingMapArt;
  const art = el.clockFriendsMap.querySelector(".clock-atlas-art");
  if (!art || art.hidden) return null;
  let timer;
  pendingMapArt = Promise.race([
    art.decode().then(() => art, () => null),
    new Promise(resolve => { timer = setTimeout(() => resolve(null), 3000); }),
  ]).finally(() => {
    clearTimeout(timer);
    pendingMapArt = null;
  });
  return pendingMapArt;
}

async function loadMapExportAtlas() {
  const atlas = el.clockFriendsMap.querySelector(".clock-atlas").cloneNode(true);
  // The live leader paths include unselected friends and rely on page CSS.
  for (const path of atlas.querySelectorAll(".map-leader")) path.remove();
  atlas.setAttribute("width", "1360");
  atlas.setAttribute("height", "765");
  atlas.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  const svg = new XMLSerializer().serializeToString(atlas);
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    const overlay = new Image();
    overlay.src = url;
    // An SVG blob cannot fetch the illustration. Decode both layers separately
    // and leave the ocean background visible if the local artwork is unavailable.
    const [, background] = await Promise.all([overlay.decode(), loadMapExportArt()]);
    return { background, overlay };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function renderMapExportCanvas(canvas, atlas, { title, times, friends, showEmpty, now, onSprite, allowSprites }) {
  // Reset the bitmap (including its origin-clean flag) before each render.
  canvas.width = 1440;
  canvas.height = 950;
  const ctx = canvas.getContext("2d");
  const regions = WORLD_CLOCK_ZONES.map(zone => ({
    zone, friends: friends.filter(friend => friend.zoneId === zone.id),
  })).filter(({ zone, friends }) => friends.length || (showEmpty && state.clockIds.includes(zone.id)));
  const dense = regions.some(({ zone }) => MAP_LABELS[zone.id].length === 3);
  const ink = "#47352c", orange = "#c94d1b", day = "#ffedb5", night = "#354573";
  function box(x, y, width, height, radius, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, radius);
    ctx.fill();
  }
  function label(text, x, y, size, color, align = "center", width = 1360) {
    ctx.font = `700 ${size}px system-ui, sans-serif`;
    ctx.textAlign = align;
    ctx.textBaseline = "middle";
    ctx.fillStyle = color;
    ctx.fillText(text, x, y, width);
  }
  box(0, 0, 1440, 950, 0, "#fcf8f2");
  label(title, 40, 51, 40, ink, "left", 990);
  label(`${mapFriendCount(friends.length)} · ${regions.length} region${regions.length === 1 ? "" : "s"}`, 40, 94, 22, orange, "left");
  const stamp = now.toLocaleString("en-US", { dateStyle: "medium", ...(times && { timeStyle: "short", hour12: !state.clock24h }) });
  label(times ? `${stamp} ${getZoneClockParts(now).tag}` : stamp, 1400, 78, 22, ink, "right", 360);
  box(40, 906, 24, 24, 12, day);
  label("Day", 74, 918, 21, ink, "left");
  box(144, 906, 24, 24, 12, night);
  label("Night", 178, 918, 21, ink, "left");
  label("maplelounge.app", 1400, 918, 23, orange, "right");

  let drewAvatar = false;
  ctx.save();
  ctx.translate(40, 120);
  box(-5, -5, 1370, 775, 28, "#885438");
  box(-3, -3, 1366, 771, 26, "#ffe1a1");
  box(0, 0, 1360, 765, 23, "#a2daec");
  ctx.clip();
  ctx.imageSmoothingQuality = "high";
  if (atlas.background) ctx.drawImage(atlas.background, 0, 0, 1360, 765);
  ctx.drawImage(atlas.overlay, 0, 0, 1360, 765);
  const scale = 1360 / 720;
  const layout = mapLayout(regions, dense);
  for (const region of layout) {
    const { zone } = region;
    region.x = Math.round(region.x * scale);
    region.y = Math.round(region.y * scale);
    if (!zone.pin) continue; // UTC has a fixed bottom-left label.
    const x = zone.pin[0] * scale, y = zone.pin[1] * scale;
    ctx.beginPath();
    ctx.moveTo(region.x, region.y - 16);
    ctx.lineTo(x, y);
    ctx.lineCap = "round";
    ctx.lineWidth = 5;
    ctx.strokeStyle = "#fff4d7";
    ctx.stroke();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#673b25";
    ctx.stroke();
    box(x - 9, y - 9, 18, 18, 9, ink);
    box(x - 7, y - 7, 14, 14, 7, "#fff4d7");
    box(x - 4, y - 4, 8, 8, 4, orange);
  }
  for (const { zone, friends, party, shift, x, y, size, count, label: tag, width } of layout) {
    const { time, isDay } = getZoneClockParts(now, zone.tz);
    const stacked = dense && times;
    const w = Math.round((times ? width : MAP_PILL_WIDTH) * scale);
    const h = stacked ? Math.round(MAP_PILL_HEIGHT * scale) : 34;
    const color = isDay ? ink : "#fff";
    box(x - w / 2 - 2, y - h - 2, w + 4, h + 4, 17, "#fff");
    box(x - w / 2, y - h, w, h, 15, ink);
    box(x - w / 2 + 2, y - h + 2, w - 4, h - 4, 13, isDay ? day : night);
    if (stacked) {
      label(tag, x, y - 35, 19, color, "center", w - 10);
      label(time, x, y - 14, 18, color, "center", w - 10);
    } else {
      label(times ? `${tag}  ${time}` : tag, x, y - 17, 20, color, "center", w - 12);
    }

    const diameter = size * scale;
    const crowd = count >= MAP_CROWD_START;
    const anchor = y - h - 3;
    const arranged = arrangeMapParty(friends, count);
    for (const { dx, dy, rank } of party.slots) {
      const friend = arranged[rank];
      const cx = Math.round(x + (shift + dx) * scale);
      const bottom = Math.round(anchor + dy * scale);
      const image = allowSprites && state.classicRankSprites && getFriendSprite(friend.name, state.classicRankWorld).image;
      if (image && !image.complete) onSprite(image);
      if (image?.complete && image.naturalWidth && image.naturalHeight) {
        const ratio = diameter / Math.max(image.naturalWidth, image.naturalHeight);
        ctx.imageSmoothingEnabled = ratio < 1;
        const w = Math.round(image.naturalWidth * ratio), h = Math.round(image.naturalHeight * ratio);
        box(cx - w / 4, bottom - 4, w / 2, 5, 3, "#50332040");
        ctx.drawImage(image, Math.round(cx - w / 2), bottom - h, w, h);
        drewAvatar = true;
      } else {
        const r = Math.floor(diameter * (crowd ? .27 : .38));
        const cy = bottom - diameter / 2;
        box(cx - r, cy - r, r * 2, r * 2, r, "#fff");
        label(Array.from(friend.name)[0].toUpperCase(), cx, cy, crowd ? diameter * .36 : r, orange);
      }
      if (isSeenFriend(friend)) {
        const r = diameter * .11, sx = cx - diameter * .2, sy = bottom - diameter * .78;
        box(sx - r - 1, sy - r - 1, 2 * r + 2, 2 * r + 2, r + 1, "#fff");
        box(sx - r, sy - r, 2 * r, 2 * r, r, "#18b965");
      }
    }
    if (party.badge) {
      const { left, top, width, height } = party.badge;
      const bx = x + (shift + left) * scale, by = anchor + top * scale;
      const bw = width * scale, bh = height * scale;
      box(bx, by, bw, bh, 14, orange);
      label(`+${friends.length - count}`, bx + bw / 2, by + bh / 2, bh * .7, "#fff", "center", bw - 4);
    }
  }
  ctx.restore();
  if (drewAvatar) label("Avatars by classicrank.com", 720, 918, 19, ink);
}

async function mapExportBlob(canvas, drawMonograms) {
  const encode = () => new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("PNG encoding failed")), "image/png");
  });
  try {
    return await encode();
  } catch (error) {
    if (error.name !== "SecurityError") throw error;
    drawMonograms();
    return encode();
  }
}

let refreshMapExport, syncMapExport;
function initMapExport() {
  const control = name => document.getElementById("mapExport" + name);
  const modal = el.mapExportModal, canvas = control("Canvas"), heading = control("Heading");
  const times = control("Times"), showEmpty = control("ShowEmpty"), search = control("Search");
  const presets = control("Presets"), list = control("List"), status = control("Status");
  const copy = control("Copy"), save = control("Save");
  let assigned, selected, customTitle, customEmpty, atlas, minute, busy, pendingDraw, allowSprites;
  let renderGen = 0, session = 0;
  const pending = new WeakSet();

  function onSprite(image) {
    if (pending.has(image)) return;
    pending.add(image);
    // Batch simultaneous loads and redraw only the current selection.
    image.addEventListener("load", () => {
      if (modal.open) scheduleMapSpriteUpdate(draw);
    }, { once: true });
  }

  function draw() {
    if (!modal.open) return;
    if (busy) {
      pendingDraw = true;
      return;
    }
    paint();
  }

  function paint() {
    if (!atlas) return;
    renderMapExportCanvas(canvas, atlas, {
      title: heading.value.trim() || mapExportTitle(null, state.liveGuild?.name), times: times.checked, showEmpty: showEmpty.checked,
      friends: assigned.filter(friend => selected.has(friend.name)), now: new Date(), onSprite, allowSprites,
    });
  }

  refreshMapExport = async now => {
    if (!modal.open) return;
    const current = Math.floor(now.getTime() / 60000);
    if (atlas && minute === current) return draw();
    const gen = ++renderGen;
    // Keep the last good atlas usable while this minute's twilight decodes.
    if (!atlas) {
      copy.disabled = save.disabled = true;
      status.textContent = "Loading map…";
    }
    try {
      renderTwilight(now, "fm-");
      const image = await loadMapExportAtlas();
      if (gen !== renderGen || !modal.open) return;
      if (!atlas) status.textContent = "";
      atlas = image;
      minute = current;
      draw();
      copy.disabled = save.disabled = busy;
    } catch {
      if (gen === renderGen) status.textContent = atlas
        ? "Couldn’t refresh twilight. Using the previous map." : "Couldn’t draw the map. Close and reopen to retry.";
    }
  };

  function updateSelection() {
    control("Count").textContent = `${selected.size} of ${assigned.length} selected`;
    if (!customEmpty) showEmpty.checked = !selected.size;
    if (atlas) status.textContent = "";
    draw();
  }

  function renderList() {
    list.replaceChildren();
    for (const friend of mapExportFriends(assigned, null, search.value)) {
      const row = document.createElement("label");
      row.className = "map-export-row";
      const check = document.createElement("input");
      check.type = "checkbox";
      check.checked = selected.has(friend.name);
      check.addEventListener("change", () => {
        if (check.checked) selected.add(friend.name);
        else selected.delete(friend.name);
        for (const pill of presets.children) pill.setAttribute("aria-pressed", "false");
        updateSelection();
      });
      const zone = document.createElement("small");
      zone.textContent = MAP_LABELS[friend.zoneId][0];
      row.append(check, friend.name, zone);
      if (friend.tag) {
        const tag = document.createElement("span");
        tag.className = "unsorted-tag";
        tag.textContent = friend.tag;
        row.append(tag);
      }
      list.append(row);
    }
    if (!list.children.length) list.textContent = assigned.length ? "No matching friends" : "No assigned friends yet";
  }

  function choose(friends, preset, tag) {
    selected = new Set(friends.map(friend => friend.name));
    if (!customTitle) heading.value = mapExportTitle(tag, state.liveGuild?.name);
    for (const pill of presets.children) pill.setAttribute("aria-pressed", String(pill === preset));
    renderList();
    updateSelection();
  }

  function addPreset({ key, count, tag }) {
    const pill = document.createElement("button");
    pill.type = "button";
    pill.className = "clock-action-btn";
    pill.textContent = `${key ? clockTagLabel(key) : "All assigned"} (${count})`;
    const select = () => choose(assigned.filter(friend => matchesClockTag(friend.tag, key)), pill, tag);
    pill.addEventListener("click", select);
    presets.append(pill);
    return select;
  }

  syncMapExport = () => {
    assigned = mapExportFriends(state.clockFriends);
    const unsorted = state.clockFriends.length - assigned.length;
    control("Unsorted").textContent = unsorted
      ? `${unsorted} unsorted ${unsorted === 1 ? "friend isn’t" : "friends aren’t"} on the map yet.` : "";
    presets.replaceChildren();
    let initial;
    for (const preset of buildMapExportPresets(assigned)) {
      const select = addPreset(preset);
      if (!preset.key || preset.key === state.clockTagFilter) initial = select;
    }
    if (!selected) return initial();
    // Keep only the user's existing picks, even when a tag gains new members.
    selected = new Set(assigned.filter(friend => selected.has(friend.name)).map(friend => friend.name));
    for (const pill of presets.children) pill.setAttribute("aria-pressed", "false");
    renderList();
    updateSelection();
  };

  control("Btn").addEventListener("click", () => {
    session++;
    customTitle = customEmpty = busy = pendingDraw = false;
    allowSprites = true;
    search.value = status.textContent = "";
    times.checked = true;
    selected = null;
    syncMapExport();
    modal.showModal();
    refreshMapExport(new Date());
  });
  control("All").addEventListener("click", () => choose(assigned, presets.firstElementChild));
  control("Clear").addEventListener("click", () => choose([]));
  search.addEventListener("input", renderList);
  heading.addEventListener("input", () => { customTitle = true; draw(); });
  times.addEventListener("change", draw);
  showEmpty.addEventListener("change", () => { customEmpty = true; draw(); });
  control("Close").addEventListener("click", () => modal.close());
  control("Cancel").addEventListener("click", () => modal.close());
  modal.addEventListener("close", () => {
    if (modal.open) return;
    session++;
    renderGen++;
    if (mapSpriteUpdates.delete(draw) && !mapSpriteUpdates.size) {
      cancelAnimationFrame(mapSpriteFrame);
      mapSpriteFrame = 0;
    }
    atlas = null;
    canvas.width = 1440;
    list.replaceChildren();
    presets.replaceChildren();
    assigned = selected = null;
  });

  async function exportPng(toClipboard) {
    const current = session;
    busy = copy.disabled = save.disabled = true;
    status.textContent = "";
    try {
      if (toClipboard && (!navigator.clipboard?.write || typeof ClipboardItem === "undefined")) {
        status.textContent = "Image copy unavailable. Use Save PNG instead.";
        return;
      }
      const filename = mapExportFilename(heading.value);
      const blobPromise = mapExportBlob(canvas, () => {
        allowSprites = false;
        paint();
      });
      if (toClipboard) {
        // Start the clipboard write during the click to preserve WebKit activation.
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blobPromise })]);
        if (current === session) status.textContent = "Copied PNG";
      } else {
        const blob = await blobPromise;
        if (current !== session || !modal.open) return;
        const link = document.createElement("a");
        link.download = filename;
        link.href = URL.createObjectURL(blob);
        setTimeout(() => URL.revokeObjectURL(link.href), 45_000);
        link.click();
        status.textContent = "Saved PNG";
      }
    } catch {
      if (current === session) status.textContent = toClipboard ? "Image copy unavailable. Use Save PNG instead." : "Couldn’t save PNG.";
    } finally {
      if (current === session) {
        busy = false;
        copy.disabled = save.disabled = !atlas;
        if (pendingDraw) {
          pendingDraw = false;
          draw();
        }
        if (modal.open && document.activeElement === document.body) (toClipboard ? copy : save).focus();
      }
    }
  }
  copy.addEventListener("click", () => exportPng(true));
  save.addEventListener("click", () => exportPng(false));
}

function renderClockPicker(clocks, now) {
  el.clockCount.textContent = `${state.clockIds.length} / ${MAX_CLOCK_ZONES} selected`;
  for (const clock of clocks) {
    const controls = clockControls.get(clock.id);
    controls.clock = clock;
    const { pin, chip, option } = controls;
    const active = state.clockIds.includes(clock.id);
    const limit = clockLimit(clock.id);
    pin.setAttribute("aria-pressed", active);
    pin.setAttribute("aria-disabled", Boolean(limit));
    pin.setAttribute("aria-label", `${clock.label}, ${clock.fullName}, ${clock.cities}, ${clock.time} ${clock.tag}`);
    pin.title = limit || `${clock.label} · ${clock.cities}`;
    const tag = clock.mapTag ?? clock.tag;
    if (clock.pin) pin.firstChild.textContent = tag;
    option.disabled = Boolean(limit);
    option.text = `${active ? "Remove" : "Add"} ${clock.label} · ${clock.cities}`;
    if (!active) {
      chip.remove();
      continue;
    }
    controls.badge.textContent = tag;
    controls.time.textContent = clock.time;
    controls.remove.disabled = Boolean(limit);
    chip.title = limit || pin.title;
  }
  for (const [index, id] of state.clockIds.entries()) {
    const { chip } = clockControls.get(id);
    const current = el.clockSelection.children[index];
    if (chip !== current) el.clockSelection.insertBefore(chip, current ?? null);
  }
  inspectClock(inspectedClock);
  renderTwilight(now);
}

const clockControls = new Map();
let inspectedClock;

function clockLimit(id) {
  if (state.clockIds.includes(id)) return state.clockIds.length === 1 ? "Keep at least one time zone" : "";
  return state.clockIds.length >= MAX_CLOCK_ZONES ? "10 selected · Remove a clock first" : "";
}

function inspectClock(id) {
  clockControls.get(inspectedClock)?.pin.removeAttribute("aria-current");
  inspectedClock = id;
  const { pin, clock } = clockControls.get(id);
  pin.setAttribute("aria-current", "true");
  el.clockInspector.classList.toggle("night", !clock.isDay);
  el.clockName.textContent = `${clock.label} · ${clock.fullName} (${clock.tag})`;
  el.clockCities.textContent = clock.cities;
  el.clockReading.textContent = `${clock.time} · ${clock.tag} · ${clock.relative}`;
  el.clockCue.textContent = clockLimit(id) || (state.clockIds.includes(id) ? "Selected · Click to remove" : "Click pin to add");
}

function toggleClock(id) {
  inspectClock(id);
  if (clockLimit(id)) return;
  const ids = state.clockIds;
  setClockIds(ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]);
}

function initClockCitySearch() {
  const input = el.clockCitySearch;
  input.addEventListener("input", () => {
    const place = searchClockPlaces(input.value);
    el.clockCityHint.textContent = !place && input.value.trim() ? "No matching region" : "";
    if (place) inspectClock(place.zone.id);
    else inspectClock(state.clockIds[0]);
  });
  input.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    const place = searchClockPlaces(input.value);
    if (place && !state.clockIds.includes(place.zone.id)) toggleClock(place.zone.id);
  });
}

function initClockControl(zone) {
  const { id, label } = zone;
  const pin = document.createElement("button");
  pin.type = "button";
  pin.dataset.zoneId = id;
  if (zone.pin) {
    pin.className = "map-pin";
    pin.append(document.createElement("span"));
  } else {
    pin.className = "map-utc";
    pin.textContent = label;
  }
  pin.addEventListener("click", () => toggleClock(id));
  el.clockMap.append(pin);
  const option = new Option(label, id);
  el.clockChoose.add(option);

  const chip = document.createElement("div");
  const preview = document.createElement("button");
  const remove = document.createElement("button");
  preview.type = remove.type = "button";
  preview.setAttribute("aria-label", `Inspect ${label}`);
  const badge = document.createElement("b");
  const time = document.createElement("time");
  preview.append(badge, time);
  preview.addEventListener("click", () => inspectClock(id));
  remove.textContent = "×";
  remove.setAttribute("aria-label", `Remove ${label}`);
  remove.addEventListener("click", () => {
    pin.focus({ preventScroll: true });
    toggleClock(id);
  });
  chip.append(preview, remove);
  for (const target of [pin, chip]) {
    target.addEventListener("pointerenter", () => inspectClock(id));
    target.addEventListener("focusin", () => inspectClock(id));
  }
  clockControls.set(id, { pin, chip, option, badge, time, remove });
}

// Trace the night hemisphere in horizontal slices, wrapping at the date line.
function renderTwilight(now, prefix = "") {
  const layer = document.getElementById(prefix + "twilight");
  const minute = String(Math.floor(now.getTime() / 60000));
  if (layer.dataset.minute === minute) return;
  layer.dataset.minute = minute;
  const rad = Math.PI / 180;
  const day = (now - Date.UTC(now.getUTCFullYear(), 0, 0)) / 86400000;
  const tilt = 23.44 * rad * Math.sin(2 * Math.PI * (day - 81) / 365.24);
  // Greenwich crosses London at x=352. The dashed equator is at y=242,
  // with roughly 2.4 atlas units per degree between London and Sydney.
  const midnight = (352 - 30 * (now.getUTCHours() + now.getUTCMinutes() / 60) + 720) % 720;
  // Solar altitude in degrees and added opacity. Overlapping bands build
  // from 12% at dusk (-7°) to 28% at -16° and 60% in deep night.
  const bands = [
    [2, .025], [-1, .030], [-4, .035], [-7, .040],
    [-10, .052], [-13, .064], [-16, .075],
    [-20, .080], [-24, .085], [-29, .090], [-34, .095], [-40, .100], [-46, .105],
  ];
  layer.replaceChildren();
  for (const [degrees, opacity] of bands) {
    const altitude = degrees * rad;
    const left = [], right = [];
    // Extend three blur radii beyond the atlas to keep polar night solid at the edges.
    for (let y = -21; y <= 426; y += 3) {
      const lat = Math.min(89, (242 - y) / 2.4) * rad;
      const cosine = (Math.sin(lat) * Math.sin(tilt) - Math.sin(altitude)) / (Math.cos(lat) * Math.cos(tilt));
      const width = 2 * Math.acos(Math.max(-1, Math.min(1, cosine))) / rad;
      if (width <= 0.2) continue;
      left.push([midnight - width, y]);
      right.push([midnight + width, y]);
    }
    if (!left.length) continue;
    const points = left.concat(right.reverse());
    const d = [-720, 0, 720].map(dx => "M" + points.map(([x, y]) => `${(x + dx).toFixed(1)},${y}`).join("L") + "Z").join("");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    path.setAttribute("opacity", opacity);
    layer.append(path);
    if (degrees === -16) document.getElementById(prefix + "shade").setAttribute("d", d);
  }
}

function setClockIds(ids) {
  if (state.liveGuild) return;
  state.clockIds = ids;
  saveClockIds();
  renderWorldClocks({ refreshFriends: state.clockView === "map" });
}

function reorderClockIds(ids, fromId, toId, placeAfter) {
  if (fromId === toId || !ids.includes(fromId) || !ids.includes(toId)) return ids;
  const next = ids.slice();
  next.splice(next.indexOf(fromId), 1);
  next.splice(next.indexOf(toId) + (placeAfter ? 1 : 0), 0, fromId);
  return next;
}

function initClockReorder() {
  const grid = el.clockGrid;
  let target;
  function clearTarget() {
    target?.classList.remove("drag-over-before", "drag-over-after", "drag-horizontal");
    target = null;
  }
  function finishDrag() {
    clearTarget();
    state.draggedClock.classList.remove("dragging");
    state.draggedClock = null;
  }

  grid.addEventListener("dragstart", event => {
    if (state.liveGuild || state.clockFriendQuery || !event.target?.matches?.(".clock-drag-handle") || !event.dataTransfer) return;
    hideFriendHover();
    const chip = event.target.closest(".clock-chip");
    const rect = chip.getBoundingClientRect();
    state.draggedClock = chip;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", chip.dataset.zoneId);
    event.dataTransfer.setDragImage?.(chip, event.clientX - rect.left, event.clientY - rect.top);
    // Let the browser capture the undimmed card before fading the source.
    requestAnimationFrame(() => {
      if (state.draggedClock === chip) chip.classList.add("dragging");
    });
  });
  grid.addEventListener("dragover", event => {
    if (!state.draggedClock) return;
    const chip = event.target?.closest?.(".clock-chip");
    if (target !== chip) clearTarget();
    if (!chip || chip === state.draggedClock) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    target = chip;
    const rect = chip.getBoundingClientRect();
    // Full-width rows can round a pixel narrower than the grid at fractional zoom.
    const horizontal = chip.offsetWidth < grid.clientWidth * 0.9;
    const after = horizontal ? event.clientX >= rect.left + rect.width / 2
      : event.clientY >= rect.top + rect.height / 2;
    chip.classList.toggle("drag-horizontal", horizontal);
    chip.classList.toggle("drag-over-before", !after);
    chip.classList.toggle("drag-over-after", after);
  });
  grid.addEventListener("dragleave", event => {
    if (!grid.contains(event.relatedTarget)) clearTarget();
  });
  grid.addEventListener("drop", event => {
    if (!state.draggedClock || !target || !target.contains(event.target)) return;
    event.preventDefault();
    const ids = reorderClockIds(state.clockIds, state.draggedClock.dataset.zoneId,
      target.dataset.zoneId, target.classList.contains("drag-over-after"));
    finishDrag();
    setClockIds(ids);
  });
  grid.addEventListener("dragend", () => {
    if (!state.draggedClock) return;
    finishDrag();
    renderWorldClocks(); // Catch up on a minute tick if the drag was cancelled.
  });
  grid.addEventListener("keydown", event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (state.liveGuild || state.clockFriendQuery || state.draggedClock || !event.target?.matches?.(".clock-drag-handle")) return;
    const step = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const id = event.target.closest(".clock-chip").dataset.zoneId;
    const ids = state.clockIds;
    const neighbor = ids[ids.indexOf(id) + step];
    if (!neighbor) return;
    setClockIds(reorderClockIds(ids, id, neighbor, step > 0));
    event.target.focus();
    event.target.scrollIntoView({ block: "nearest" });
  });
}

function scheduleWorldClockTick() {
  if (state.clockTimerId) {
    clearTimeout(state.clockTimerId);
    state.clockTimerId = null;
  }
  const now = new Date();
  const msToNextMin = (60 - now.getSeconds()) * 1000 - now.getMilliseconds() + 60;
  state.clockTimerId = setTimeout(() => {
    renderWorldClocks();
    scheduleWorldClockTick();
  }, Math.max(1000, msToNextMin));
}

function frameDiff(a, b) {
  // Count changed pixels so a small list can stand out on a large desktop.
  let changed = 0;
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(a[i] - b[i]) > 6) changed++;
  }
  return changed / a.length;
}

const MAX_SCANS_PER_MIN = 12;
const MAX_QUEUED_PAGES = 4;

function recordingStopReason({ attempts, empty, captureQueue = [], active }) {
  if (attempts >= 15) return "Scan limit reached";
  if (empty >= 3 && !active && !captureQueue.length) return "No new names on three pages";
  return "";
}

function decideAutoScrollStep({ scanned, previous, lastMotion, lastScan }, frame, now) {
  if (now - lastScan >= 90_000) return "idle";
  if (!scanned) return "scan";
  const change = frameDiff(frame, scanned);
  // At 160×90, even a page of similar names can change just 40 pixels.
  const motionThreshold = Math.min(0.01, Math.max(0.001, change * 0.2));
  if (frameDiff(frame, previous) > motionThreshold) return "moving";
  if (change < 0.002) return "waiting";
  return now - lastMotion >= 250 ? "scan" : "settling";
}

let confirmationTimer;
function showFriendConfirmation(message) {
  const confirmation = document.getElementById("buddyConfirmation");
  confirmation.textContent = message;
  clearTimeout(confirmationTimer);
  confirmationTimer = setTimeout(() => { confirmation.textContent = ""; }, 8000);
}

function initGuildLookup(close) {
  const byId = id => document.getElementById(id);
  const form = byId("guildLookup"), input = byId("guildName"), search = byId("guildSearch");
  const preview = byId("guildPreview"), status = byId("guildStatus"), link = byId("guildLink");
  const active = byId("guildActive"), apply = byId("guildImport");
  let guild, world, revision = 0;
  function reset() {
    revision++;
    guild = null;
    preview.hidden = true;
    search.disabled = false;
    status.textContent = "";
  }
  function refresh() {
    if (world !== state.classicRankWorld) return reset();
    if (!guild) return;
    const { changed, added, skipped } = planGuildImport(guild, active.checked, state.clockFriends);
    byId("guildSummary").textContent = added + " new · " + (changed.size - added) + " already saved"
      + (skipped ? " · " + skipped + " over limit (" + MAX_CLOCK_FRIENDS + ")" : "");
    apply.disabled = !changed.size;
    apply.textContent = "Import " + changed.size + " guildmates";
  }
  input.addEventListener("input", reset);
  active.addEventListener("change", refresh);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    reset();
    const name = input.value.trim();
    if (!name) return input.focus();
    const current = revision;
    world = state.classicRankWorld;
    const params = new URLSearchParams({ world: world === "zenith" ? "Zenith" : "Windia", name });
    search.disabled = true;
    status.textContent = "Looking up guild…";
    try {
      const response = await fetch("/api/web/classicrank/guild?" + params, { signal: AbortSignal.timeout(15000) });
      const data = await response.json();
      if (current !== revision) return;
      if (!response.ok || !data.ok || !cleanFriendText(data.guild?.name) || !Array.isArray(data.guild.roster)) {
        status.textContent = "Guild unavailable. Check the name and world.";
        return;
      }
      guild = data.guild;
      link.textContent = guild.name;
      const url = guild.url;
      if (typeof url === "string" && /^https:\/\/classicrank\.com\/guild\/(windia|zenith)\/[^/?#\\\s]+$/.test(url)
        && !url.includes("..") && !/%2e|\/\.$/i.test(url)) {
        link.href = url;
      } else link.removeAttribute("href");
      const image = guildEmblem(guild.emblem);
      if (image) link.prepend(image);
      const count = Number.isFinite(guild.members) ? guild.members : guild.roster.length;
      byId("guildCount").textContent = count + " members";
      active.checked = true;
      preview.hidden = false;
      status.textContent = "";
      refresh();
    } catch {
      if (current === revision) status.textContent = "Couldn’t look up guild. Try again.";
    } finally {
      if (current === revision) search.disabled = false;
    }
  });
  apply.addEventListener("click", () => {
    if (!guild || world !== state.classicRankWorld) return;
    const previous = state.clockFriends;
    const { friends, changed } = planGuildImport(guild, active.checked, previous);
    if (!changed.size) return;
    if (saveClockFriends(friends) === false) return;
    state.guilds.remember(world, [...changed.keys()], () => guild);
    state.directory.offerImportUndo(previous, changed);
    close();
  });
  return { reset, refresh };
}

function initBuddyImporter() {
  const createCanvas = () => document.createElement("canvas");
  const panel = el.buddyImportPanel;
  const opener = document.getElementById("clockImportBtn");
  const redetect = panel.querySelector("#buddyRedetectBtn");
  const viewToggle = panel.querySelector("#buddyViewToggle");
  const scan = panel.querySelector("#buddyScanBtn");
  const record = panel.querySelector("#buddyRecordBtn");
  const status = panel.querySelector("#buddyStatus");
  const addKey = panel.querySelector("#buddyAddKey");
  addKey.hidden = !!state.customApiKey;
  addKey.addEventListener("click", () => {
    openSettingsTab("apikey");
    document.getElementById("geminiSetup").classList.remove("hidden");
    el.apiKeyInput.focus();
  });
  const announcement = panel.querySelector("#buddyAnnouncement");
  const monitor = panel.querySelector(".buddy-monitor");
  const canvas = panel.querySelector("#buddyPreviewCanvas");
  const previewContext = canvas.getContext("2d");
  const placeholder = panel.querySelector("#buddyPlaceholder");
  const liveBadge = panel.querySelector("#buddyLiveBadge");
  const detected = panel.querySelector("#buddyDetectedBadge");
  const stats = panel.querySelector("#buddyStats");
  const list = panel.querySelector("#buddyRows");
  const template = panel.querySelector("#buddyRow").content.firstElementChild;
  const bulk = panel.querySelector("#buddyBulk");
  const apply = panel.querySelector("#buddyApply");
  const cancel = panel.querySelector("#buddyCancel");
  const save = panel.querySelector("#buddySave");
  const rows = new Set();
  const entries = new Set(), dismissed = new Set(), tombstones = [], requestStarts = [];
  const guildTags = new Map(), rosterNames = new Map();
  let activeRoster = "";
  const review = panel.querySelector("#buddyReviewCount");
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  let pageIndex = 0, expectedCount = 0, reviewOnly = false;
  let controller, recording;
  let sharing = false;
  let detectedBox = null, showFullView = false;
  let previewTimer, flashTimer;
  const sample = document.createElement("canvas");
  sample.width = 160;
  sample.height = 90;
  const context = sample.getContext("2d", { willReadFrequently: true });

  for (const zone of WORLD_CLOCK_ZONES) {
    bulk.add(new Option(zone.label, zone.id));
    template.querySelector("select").add(new Option(zone.label, zone.id));
  }

  function clearFeedback() {
    clearTimeout(flashTimer);
    flashTimer = null;
  }

  function phase(name, message, announce = false) {
    if (monitor.dataset.scanState === name && status.textContent === message) return;
    clearFeedback();
    monitor.dataset.scanState = name;
    if (recording) recording.motion = null;
    status.textContent = message;
    status.classList.toggle("error", name === "warning");
    status.classList.toggle("gap", false);
    if (announce || name === "warning" || name === "captured") announcement.textContent = message;
  }

  function showResult(message, added, flash) {
    clearFeedback();
    const captured = added !== undefined;
    if (captured) panel.querySelector("#buddyFlash").textContent = flash || `+${added} new`;
    phase(captured ? "captured" : "warning", message);
    if (!captured && !recording) return;
    flashTimer = setTimeout(() => {
      flashTimer = null;
      if (captured) monitor.dataset.scanState = recording ? "waiting" : "ready";
    }, 1400);
  }

  function showGap(prefix = "") {
    showResult(prefix + "No overlap with previous page — scroll up slightly so 1–2 names overlap");
    status.classList.add("gap");
  }

  function showBackoff(ms) {
    const seconds = Math.ceil(ms / 1000);
    const next = recording.active ? `retrying in ${seconds}s. Page saved.` : `page skipped. Resuming in ${seconds}s.`;
    phase("rate-limited", `${recording.retryReason} — ${next}`,
      monitor.dataset.scanState !== "rate-limited");
  }

  function scheduleRecordingRetry(reason, delayMs) {
    const stopReason = recordingStopReason(recording);
    if (stopReason) return stopRecording(stopReason);
    // Honor the cooldown even when the frame is stale or all remaining attempts are reserved.
    if (recording.active.geometry !== recording.geometry || captureLimitReached()) {
      recording.active.shot.width = 0;
      recording.active = null;
    }
    const wait = Math.max(3500, delayMs);
    recording.lastScan = performance.now();
    recording.retryAt = recording.lastScan + wait;
    recording.retryReason = reason;
    showBackoff(wait);
  }

  function detection(type = "none", title, empty = false) {
    monitor.dataset.detected = type;
    detected.textContent = {
      none: "Open Buddy (R) or Guild (G)", buddy: "Buddy List detected",
      guild: title ? `Guild detected: ${title}` : "Guild List detected",
      unknown: "No Buddy or Guild list found",
    }[type] + (empty && type !== "unknown" ? " — no complete rows" : "");
    detected.title = detected.textContent;
  }

  function updateView() {
    panel.dataset.stage = detectedBox || rows.size ? "split" : "before";
    redetect.hidden = viewToggle.hidden = !detectedBox;
    viewToggle.textContent = showFullView ? "Zoom list" : "Full view";
    const zoomed = !!detectedBox && !showFullView;
    monitor.dataset.zoomed = String(zoomed);
    const height = zoomed ? 1024 : 432;
    if (canvas.height !== height) canvas.height = height;
  }

  function resetView() {
    detectedBox = null;
    showFullView = false;
    updateView();
  }

  function drawPreview() {
    if (panel.hidden || !canScanWindow()) return;
    const { videoWidth: width, videoHeight: height } = el.video;
    const padded = padSocialBox(detectedBox);
    const box = !showFullView && padded;
    const w = box ? box.w * width : width, h = box ? box.h * height : height;
    const scale = Math.min(canvas.width / w, canvas.height / h);
    const dest = [(canvas.width - w * scale) / 2, (canvas.height - h * scale) / 2, w * scale, h * scale];
    previewContext.clearRect(0, 0, canvas.width, canvas.height);
    if (box) previewContext.drawImage(el.video, box.x * width, box.y * height, w, h, ...dest);
    else previewContext.drawImage(el.video, ...dest);
    if (!recording && !detectedBox) return;

    const ctx = previewContext;
    const phase = recording?.motion || monitor.dataset.scanState;
    const color = ["warning", "rate-limited", "queue-full"].includes(phase) ? "#fbbf24"
      : phase === "captured" ? "#34ff99" : phase === "settling" ? "#2dd4bf" : "#60a5fa";
    const area = padded || { x: 0, y: 0, w: 1, h: 1 };
    const x = dest[0] + (area.x - (box?.x || 0)) * width * scale;
    const y = dest[1] + (area.y - (box?.y || 0)) * height * scale;
    const sw = area.w * width * scale, sh = area.h * height * scale;
    ctx.save();
    ctx.strokeStyle = color;
    if (phase === "settling" && !reducedMotion.matches) ctx.globalAlpha = 0.78 + 0.22 * Math.sin(performance.now() / 120);
    ctx.lineWidth = box ? 7 : 4;
    const arm = Math.min(box ? 44 : 24, sw / 5, sh / 5);
    ctx.beginPath();
    for (const dx of [1, -1]) for (const dy of [1, -1]) {
      const left = Math.round(x + (dx === 1 ? 4 : sw - 4));
      const top = Math.round(y + (dy === 1 ? 4 : sh - 4));
      ctx.moveTo(left + dx * arm, top);
      ctx.lineTo(left, top);
      ctx.lineTo(left, top + dy * arm);
    }
    ctx.stroke();
    if (detectedBox) {
      ctx.fillStyle = color + "10";
      ctx.fillRect(x, y, sw, sh);
    }
    ctx.restore();
  }

  viewToggle.addEventListener("click", () => {
    showFullView = !showFullView;
    updateView();
    drawPreview();
  });

  function stopPreview() {
    clearInterval(previewTimer);
    previewTimer = null;
    previewContext.clearRect(0, 0, canvas.width, canvas.height);
  }

  // Prefer an assigned row over an earlier unassigned duplicate after IGN edits.
  function uniqueRows(roster = "") {
    const byName = new Map();
    for (const row of rows) {
      if (!row.name || (roster && !row.entry.rosters.has(roster))) continue;
      const key = row.name.toLowerCase();
      const prior = byName.get(key);
      if (!prior || (!prior.select.value && row.select.value)) byName.set(key, row);
    }
    return byName;
  }

  function updateStats(count = uniqueRows(activeRoster).size) {
    const total = expectedCount && canScanWindow() ? `${count} / ${expectedCount} captured` : `${count} unique`;
    const queued = recording?.captureQueue.length;
    const reading = recording && controller ? `Reading page ${recording.active.page}…` : "";
    const activity = queued ? `${queued} queued` : !reading && recording?.result;
    stats.classList.toggle("gap", !!recording?.gap);
    stats.textContent = [total, reading, activity, recording?.gap && "Possible scroll gap"].filter(Boolean).join(" · ");
    stats.classList.toggle("reading", !!reading);
    stats.classList.toggle("overflow", !!expectedCount && count > expectedCount);
  }

  review.addEventListener("click", () => {
    reviewOnly = !reviewOnly;
    summarize();
    list.scrollTop = 0;
  });

  function updateReview(byName, allNames) {
    let count = 0;
    for (const row of rows) {
      const { entry } = row;
      if (entry.similarTo && !allNames.has(entry.similarTo.toLowerCase())) {
        entry.similarTo = "";
        entry.suspect = checkIgnSuspect(entry.name, { ...entry, edge: entry.edgeOnly });
      }
      row.hint = row.edited ? checkIgnSuspect(row.name, {}) : entry.suspect;
      if (!row.hint && state.classicRankSprites && row.avatarFailed) row.hint = "Avatar unavailable";
      if (row.hint) count++;
    }
    // A banner mismatch alone cannot identify which names are extra.
    if (expectedCount && byName.size > expectedCount && ![...byName.values()].some(row => row.hint)) {
      for (const row of byName.values()) {
        if (row.entry.pages.size === 1) {
          row.hint = "Seen once · over count";
          count++;
        }
      }
    }
    if (!count) reviewOnly = false;
    review.hidden = !count;
    review.textContent = reviewOnly ? "Show all" : `${count} to review`;
    review.setAttribute("aria-pressed", String(reviewOnly));
  }

  function checkCompletion() {
    if (!recording?.validPage || controller || recording.active || recording.captureQueue.length || !expectedCount) return;
    if (recording.counts.get(expectedCount) < 2 && !(recording.pages === 1 && recording.firstSize >= expectedCount)) return;
    const active = uniqueRows(activeRoster);
    if (active.size !== expectedCount || [...rows].some(row => row.input === document.activeElement)) return;
    for (const row of active.values()) {
      if (row.avatarPending || row.tiePending) return;
      if (row.hint && row.hint !== "Near scroll edge") return;
      if (state.classicRankSprites && row.avatarFailed) return;
    }
    stopRecording(`All ${expectedCount}/${expectedCount} captured!`, undefined, true);
  }

  function summarize() {
    const byName = uniqueRows();
    const active = activeRoster ? uniqueRows(activeRoster) : byName;
    updateStats(active.size);
    updateReview(active, byName);
    const ready = [];
    let unassigned = 0, full = 0, invalid = 0;
    let space = MAX_CLOCK_FRIENDS - state.clockFriends.length;
    for (const row of rows) {
      const { name, select, badge } = row;
      const saved = findClockFriend(name);
      let warning = "";
      if (byName.get(name.toLowerCase()) !== row) {
        warning = name ? "Duplicate" : "Check IGN";
        invalid++;
      } else if (!saved && !space) {
        warning = "Limit reached";
        full++;
      } else {
        // An assignment saved during review takes priority over automatic suggestions.
        const zoneId = (row.manualZone && select.value) || saved?.zoneId || select.value || "";
        const tag = cleanFriendText(row.tag.value);
        ready.push({ name, zoneId, tag });
        if (!zoneId) unassigned++;
        if (!saved) space--;
      }
      row.node.hidden = reviewOnly && !row.hint && document.activeElement !== row.input;
      row.node.classList.toggle("suspect", !!row.hint);
      const savedNote = saved?.zoneId && !select.value ? "Keeps saved zone" : saved && "Saved";
      badge.textContent = warning || [row.hint, savedNote, !row.manualTag && row.source].filter(Boolean).join(" · ");
      badge.title = badge.textContent;
      badge.classList.toggle("error", !!warning);
    }
    updateView();
    panel.querySelector("#buddyCount").textContent = String(byName.size);
    panel.querySelector("#buddyClear").hidden = !rows.size;
    cancel.textContent = rows.size ? "Discard & close" : "Close";
    panel.querySelector("#buddyBar").hidden = !rows.size;
    panel.querySelector("#buddySummary").textContent = `${ready.length} ready to import (${unassigned} unsorted)`
      + (invalid ? ` · ${invalid} skipped` : "") + (full ? ` · ${full} over limit (${MAX_CLOCK_FRIENDS})` : "");
    apply.disabled = !unassigned || !bulk.value;
    save.disabled = !ready.length;
    save.textContent = `Import ${ready.length} friend${ready.length === 1 ? "" : "s"}`;
    return ready;
  }

  function preview(row) {
    clearTimeout(row.timer);
    const { name, avatar } = row;
    avatar.textContent = Array.from(name)[0]?.toUpperCase() || "?";
    row.canvas = null;
    row.avatarFailed = row.avatarPending = false;
    if (!name || !state.classicRankSprites || !rows.has(row) || panel.hidden) return;
    const { image } = getFriendSprite(name, state.classicRankWorld);
    // Reuse the cached image without moving it out of a saved friend's clock.
    const canvas = document.createElement("canvas");
    function draw() {
      if (row.canvas !== canvas || !rows.has(row) || row.name !== name) return;
      row.avatarPending = false;
      row.avatarFailed = !image.naturalWidth;
      summarize();
      checkCompletion();
      if (row.avatarFailed) return;
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.getContext("2d").drawImage(image, 0, 0);
      avatar.replaceChildren(canvas);
    }
    row.canvas = canvas;
    row.avatarPending = true;
    if (image.complete) draw();
    else image.decode().then(draw, draw);
  }

  function avatarLoaded(name) {
    return state.classicRankSprites &&
      state.spriteCache.get(`${state.classicRankWorld}:${name.toLowerCase()}`)?.image.naturalWidth > 0;
  }

  function syncRow(row) {
    const { entry } = row;
    const renamed = !row.edited && row.name !== entry.name;
    if (renamed) row.input.value = row.name = entry.name;
    row.source = entry.group ? `Group: ${entry.group}` : row.guild;
    if (!row.manualTag) {
      const namedGuild = row.guild === "Guild" ? "" : row.guild;
      row.tag.value = cleanFriendText(entry.group || namedGuild) || findClockFriend(row.name)?.tag || row.guild || "";
    }
    if (!row.manualZone) row.select.value = findClockFriend(row.name)?.zoneId || suggestZoneFromBuddyGroup(entry.group);
    if (renamed) preview(row);
  }

  function resolveAvatarTie(row) {
    row.tiePending = null;
    if (!state.classicRankSprites || row.edited) return;
    const { entry } = row;
    const best = entry.votes.get(entry.name);
    const tied = [...entry.votes].filter(([name, votes]) => votes === best && !dismissed.has(name.toLowerCase()));
    if (tied.length < 2) return;
    const world = state.classicRankWorld;
    const images = tied.map(([name]) => getFriendSprite(name, world).image);
    const pending = Promise.allSettled(images.filter(image => !image.complete).map(image => image.decode()));
    row.tiePending = pending;
    pending.then(() => {
      if (panel.hidden || !rows.has(row) || row.edited || row.tiePending !== pending ||
          !state.classicRankSprites || state.classicRankWorld !== world) return;
      row.tiePending = null;
      const reserved = new Map([...entries].map(e => [e.name.toLowerCase(), e]));
      chooseSocialSpelling(entry, reserved, avatarLoaded, dismissed);
      syncRow(row);
      summarize();
      checkCompletion();
    });
  }

  function addRow(entry, guild, fresh) {
    const { name } = entry;
    const node = template.cloneNode(true);
    const input = node.querySelector("input");
    const row = {
      name, node, input, entry, avatar: node.querySelector(".buddy-avatar"),
      guild,
      select: node.querySelector("select"), badge: node.querySelector("small"), tag: node.querySelector(".buddy-tag"),
    };
    input.value = name;
    input.addEventListener("keydown", event => {
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      row.tag.focus();
    });
    input.addEventListener("blur", () => {
      if (reviewOnly) summarize();
      checkCompletion();
    });
    input.addEventListener("input", () => {
      row.edited = entry.edited = true;
      row.tiePending = null;
      row.avatarFailed = row.avatarPending = false;
      entry.name = row.name = cleanFriendName(input.value);
      syncRow(row);
      clearTimeout(row.timer);
      row.avatarPending = !!row.name && state.classicRankSprites;
      row.timer = setTimeout(() => preview(row), 350);
      summarize();
    });
    row.tag.addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        row.select.focus();
      }
    });
    row.tag.addEventListener("input", () => {
      row.manualTag = true;
      summarize();
    });
    row.select.addEventListener("change", () => {
      row.manualZone = true;
      summarize();
    });
    node.querySelector("button.modal-close").addEventListener("click", () => {
      tombstones.push({ aliases: [row.name, ...entry.votes.keys()], job: entry.job, level: entry.level });
      dismissed.add(row.name.toLowerCase());
      for (const alias of entry.votes.keys()) {
        const key = alias.toLowerCase();
        if (![...entries].some(e => e !== entry && e.name.toLowerCase() === key)) dismissed.add(key);
      }
      entries.delete(entry);
      clearTimeout(row.timer);
      rows.delete(row);
      node.remove();
      summarize();
      checkCompletion();
    });
    syncRow(row);
    rows.add(row);
    if (fresh) {
      fresh.push(node);
      if (!reducedMotion.matches && !reviewOnly) {
        node.classList.add("fresh");
        const clear = () => node.classList.remove("fresh");
        node.addEventListener("animationend", clear, { once: true });
        node.addEventListener("animationcancel", clear, { once: true });
      }
    } else list.append(node);
    // Completion depends on avatar failures even for rows outside the viewport.
    preview(row);
  }

  function clearRows() {
    stopRecording();
    for (const row of rows) clearTimeout(row.timer);
    rows.clear();
    list.replaceChildren();
    entries.clear();
    guildTags.clear();
    rosterNames.clear();
    dismissed.clear();
    tombstones.length = 0;
    activeRoster = "";
    pageIndex = expectedCount = 0;
    reviewOnly = false;
    if (!panel.hidden) {
      resetView();
      resetMonitor();
      drawPreview();
    }
    summarize();
  }

  function canScanWindow() {
    return Boolean(state.stream && el.video.videoWidth > 0);
  }

  function captureLimitReached() {
    // Retries consume attempts too. Do not promise a page beyond the scan budget.
    const retry = recording.retryAt && recording.active ? 1 : 0;
    return recording.attempts + recording.captureQueue.length + retry >= 15;
  }

  function syncControls() {
    const live = canScanWindow();
    const refocus = document.activeElement === (live ? placeholder : record);
    liveBadge.dataset.live = String(live);
    liveBadge.dataset.recording = String(!!recording);
    const page = recording?.captured || 1;
    liveBadge.textContent = recording ? `REC · Page ${page}/15` : live ? "LIVE" : "OFFLINE";
    placeholder.hidden = live;
    canvas.hidden = !live;
    record.disabled = !live;
    record.setAttribute("aria-pressed", String(!!recording));
    record.textContent = recording ? "Stop scanning" : "Start scanning Buddy/Guild list";
    scan.hidden = !recording;
    scan.disabled = !recording || recording.captureQueue.length >= MAX_QUEUED_PAGES || captureLimitReached();
    redetect.disabled = !!recording && captureLimitReached();
    if (refocus) focusPrimaryAction();
  }

  function resetMonitor() {
    updateStats();
    detection();
    if (canScanWindow()) return phase("ready", "Ready — pause after each scroll");
    phase("disconnected", "No window shared");
  }

  function discardQueue() {
    for (const item of recording.captureQueue) item.shot.width = 0;
    recording.captureQueue.length = 0;
  }

  function stopRecording(message = "Scanning stopped", added, complete = false) {
    if (!recording) return;
    const { gap } = recording;
    clearInterval(recording.timer);
    discardQueue();
    if (recording.active) recording.active.shot.width = 0;
    recording = null;
    controller?.abort();
    controller = null;
    syncControls();
    if (!panel.hidden) summarize();
    if (complete) return phase("ready", message, true);
    const total = `${uniqueRows(activeRoster).size} unique`;
    if (gap) return showGap(`${message} · ${total}. `);
    if (added) return showResult(`${message} · +${added} new · ${total}`, added);
    phase(added === 0 ? "warning" : "ready", `${message} · ${total}`, true);
  }

  function syncCapture() {
    if (panel.hidden) return;
    if (!canScanWindow()) {
      stopRecording();
      stopPreview();
      resetView();
    } else if (!previewTimer) {
      drawPreview();
      previewTimer = setInterval(drawPreview, 100);
    } else return;
    resetMonitor();
    syncControls();
  }

  function releaseLock({ all = false } = {}) {
    resetView();
    detection();
    if (recording) {
      recording.geometry++;
      // Losing the list invalidates crops. A resize also invalidates full frames.
      function keepFrame(item) {
        if (!all && !item.cropped) {
          item.geometry = recording.geometry;
          return true;
        }
        item.shot.width = 0;
        recording.captured--;
        return false;
      }
      recording.captureQueue = recording.captureQueue.filter(keepFrame);
      if (recording.retryAt && recording.active && !keepFrame(recording.active)) recording.active = null;
      recording.empty = 0;
      recording.motion = null;
      recording.movingSince = null;
      recording.validPage = false;
      syncControls();
      updateStats();
      recording.scanned = null;
    }
    drawPreview();
  }

  redetect.addEventListener("click", () => {
    if (recording && captureLimitReached()) return;
    const refocus = document.activeElement === redetect;
    releaseLock({ all: true });
    if (recording) {
      // Freeze the replacement now, even if a stale crop is still in flight.
      poll(true);
      if (recording && !recording.retryAt && !recording.pacing) phase("waiting", "Re-detecting list…", true);
    } else resetMonitor();
    if (refocus) focusPrimaryAction();
  });

  function sampleVideoFrame(box, source = el.video, frozen) {
    const { width, height } = sample;
    context.imageSmoothingEnabled = !box;
    if (box) {
      const strip = socialNameStrip(box);
      const { x, y, w, h } = frozen || { x: 0, y: 0, w: source.videoWidth || source.width, h: source.videoHeight || source.height };
      // Align before subtracting the crop offset. Odd source sizes keep nearest-neighbor
      // samples off pixel boundaries where video and canvas can round differently.
      const sx = Math.round(strip.x * w), sy = Math.round(strip.y * h);
      const sw = Math.min(Math.floor(strip.w * w) | 1, width * 2 - 1);
      const sh = Math.floor(strip.h * h) | 1;
      context.drawImage(source, sx - x, sy - y, sw, sh, 0, 0, width, height);
    } else {
      context.drawImage(source, 0, 0, width, height);
    }
    const { data } = context.getImageData(0, 0, width, height);
    const frame = new Uint8Array(width * height);
    for (let i = 0, j = 0; i < frame.length; i++, j += 4) {
      frame[i] = (data[j] + 2 * data[j + 1] + data[j + 2]) >> 2;
    }
    return frame;
  }

  function setBaseline(item) {
    const frame = sampleVideoFrame(detectedBox, item.shot, item);
    recording.scanned = recording.previous = frame;
  }

  function enqueuePage(now) {
    const item = freezeSocialFrame(el.video, detectedBox, createCanvas);
    item.geometry = recording.geometry;
    recording.captureQueue.push(item);
    setBaseline(item);
    recording.lastScan = recording.lastMotion = now;
    item.page = ++recording.captured;
    recording.result = "";
    const next = captureLimitReached() ? "finishing scans" : detectedBox ? "keep scrolling" : "locating list…";
    if (!recording.gap) showResult(`✓ Page ${recording.captured} captured — ${next}`, 0, `✓ Page ${recording.captured}`);
    syncControls();
    updateStats();
  }

  function poll(manual = false) {
    if (!recording) return;
    if (panel.hidden || !canScanWindow()) return stopRecording();
    const now = performance.now();
    try {
      drainQueue(now);
      if (!recording) return;
      const busy = recording.active || recording.captureQueue.length;
      // Map animation is not evidence of scrolling while we are locating the window.
      if (!manual && !detectedBox && busy) {
        if (!flashTimer && controller && monitor.dataset.scanState !== "warning") phase("waiting", "Locating the list…");
        return;
      }
      const frame = sampleVideoFrame(detectedBox);
      const step = manual ? "scan" : decideAutoScrollStep(recording, frame, now);
      if (step === "idle" && !busy) return stopRecording("No scan for 90 seconds. Try Capture now while scanning on busy maps");
      recording.previous = frame;
      recording.motion = ["moving", "settling"].includes(step) && !recording.retryAt && !recording.pacing
        && !["warning", "queue-full"].includes(monitor.dataset.scanState) ? step : null;
      if (step === "moving") {
        recording.lastMotion = now;
        recording.movingSince ??= now;
        if (detectedBox && now - recording.movingSince >= 5400) {
          releaseLock();
          return phase("waiting", "Looking for the list again…");
        }
      } else recording.movingSince = null;

      if (captureLimitReached()) {
        if (!recording.retryAt && !recording.pacing && !flashTimer && !state.inFlight && monitor.dataset.scanState !== "warning") {
          phase("waiting", "Finishing the last scans…");
        }
        return;
      }
      if (step === "scan" && recording.captureQueue.length < MAX_QUEUED_PAGES) {
        enqueuePage(now);
        drainQueue(now);
      }
      if (recording.captureQueue.length >= MAX_QUEUED_PAGES) {
        return phase("queue-full", "Queue full (4) — pause scrolling a moment", true);
      }
      if (recording.gap || recording.retryAt || recording.pacing || flashTimer || (state.inFlight && busy)) return;
      if (step === "moving") phase(step, "Scroll detected — pause scrolling to scan");
      if (step === "settling") phase(step, "Hold steady…");
      if (step === "waiting" && monitor.dataset.scanState !== "warning") {
        phase(step, "Waiting — scroll down or use Capture now");
      }
    } catch {
      stopRecording("Could not read the shared window");
    }
  }

  function requestDelay(now) {
    while (requestStarts.length && now - requestStarts[0] >= 60_000) requestStarts.shift();
    if (requestStarts.length >= MAX_SCANS_PER_MIN) return requestStarts[0] + 60_000 - now;
    return requestStarts.length ? Math.max(0, requestStarts.at(-1) + 800 - now) : 0;
  }

  function reserveRequest() {
    const now = performance.now();
    if (state.inFlight) return 150;
    const delay = requestDelay(now);
    if (!delay) requestStarts.push(now);
    return delay;
  }

  // The active item stays frozen through retries. Only the worker consumes quota.
  function drainQueue(now = performance.now()) {
    if (controller || (!recording.active && !recording.captureQueue.length)) return;
    const full = recording.captureQueue.length >= MAX_QUEUED_PAGES;
    if (now < recording.retryAt) return !full && showBackoff(recording.retryAt - now);
    if (state.inFlight) return !full && phase("waiting", "Waiting for the current chat scan…");
    const delay = requestDelay(now);
    recording.pacing = requestStarts.length >= MAX_SCANS_PER_MIN;
    if (recording.pacing) {
      const seconds = Math.ceil((requestStarts[0] + 60_000 - now) / 1000);
      return !full && phase("rate-limited", `Pages saved — resuming in ${seconds}s`);
    }
    if (delay) return;
    recording.retryAt = 0;
    recording.active ??= recording.captureQueue.shift();
    recording.attempts++;
    recording.validPage = false;
    recording.added = 0;
    if (monitor.dataset.scanState === "queue-full" && recording.captureQueue.length < MAX_QUEUED_PAGES) {
      phase("waiting", "Queue has room — keep scrolling");
    }
    scanPage(recording.active);
  }

  function acceptPage(result, item) {
    const { listType: type = "unknown", buddies, title, count } = result;
    const stale = item.geometry !== recording.geometry;
    if (!stale) {
      if (type === "unknown" || (item.cropped && !buddies.length)) {
        // Do not rescan an unchanged full screen indefinitely when nothing is open.
        const baseline = recording.scanned;
        releaseLock();
        if (!item.cropped) recording.scanned = baseline;
        detection(type, title, true);
        return showResult(type === "unknown" ? "No Buddy or Guild rows found — open Buddy (R) or Guild (G)"
          : "No complete rows — make sure the full names are visible");
      }
      detection(type, title, !buddies.length);
      if (!detectedBox && !item.cropped && result.box) {
        detectedBox = result.box;
        updateView();
        drawPreview();
        setBaseline(recording.captureQueue.at(-1) || item);
      }
    }
    const rosterTitle = (title || "").trim().toLowerCase().replace(/\s+/g, " ");
    const roster = type === "guild" && !rosterTitle && activeRoster.startsWith("guild:")
      ? activeRoster : type + ":" + rosterTitle;
    if (!stale && activeRoster !== roster) {
      activeRoster = roster;
      expectedCount = recording.pages = recording.empty = 0;
      recording.counts.clear();
      recording.gap = recording.hadFullPage = false;
    }
    if (type === "guild" && rosterTitle && !guildTags.has(roster)) {
      guildTags.set(roster, `Guild: ${title.trim()}`);
    }
    const guild = type === "guild" ? guildTags.get(roster) || "Guild" : "";
    const before = uniqueRows(roster).size;
    // Reconciliation mutates roster membership. Keep raw OCR history too, even for
    // dismissed names and stale frames that cannot set the current list bounds.
    const known = new Set([...entries].filter(entry => entry.rosters.has(roster)));
    const seen = rosterNames.get(roster) || new Set();
    const names = buddies.map(buddy => buddy.name.trim().toLowerCase());
    const rawOverlap = names.some(name => seen.has(name));
    for (const name of names) seen.add(name);
    rosterNames.set(roster, seen);
    reconcileSocialPage(entries, buddies, {
      pageIndex: ++pageIndex, dismissed, tombstones, roster, avatarLoaded,
    });
    const fresh = list.scrollTop === 0 && !list.contains(document.activeElement)
      && !list.matches(":hover") ? [] : null;
    const pageEntries = new Set();
    const current = new Map([...rows].map(row => [row.entry, row]));
    for (const entry of entries) {
      if (!entry.pages.has(pageIndex)) continue;
      pageEntries.add(entry);
      const row = current.get(entry);
      if (!row) addRow(entry, guild, fresh);
      else {
        if (guild && (guild !== "Guild" || !row.guild)) row.guild = guild;
        syncRow(row);
        resolveAvatarTie(row);
      }
    }
    if (fresh?.length) list.prepend(...fresh);
    if (stale) return;
    const total = uniqueRows(roster).size;
    const added = total - before;
    recording.validPage = true;
    recording.pages++;
    if (recording.pages === 1) recording.firstSize = buddies.length;
    if (count > 0) {
      const votes = recording.counts;
      votes.set(count, (votes.get(count) || 0) + 1);
      if (votes.get(count) > (votes.get(expectedCount) || 0)) expectedCount = count;
    }
    recording.result = `+${added} new`;
    recording.empty = added ? 0 : recording.empty + 1;
    recording.added = added;
    const overlap = rawOverlap || [...pageEntries].some(entry => known.has(entry));
    if (overlap || (expectedCount && total >= expectedCount)) recording.gap = false;
    else if (recording.hadFullPage && pageEntries.size && added > 0) recording.gap = true;
    if (buddies.length >= 3) recording.hadFullPage = true;
    if (recording.gap && buddies.length) return showGap();
    if (detectedBox && !item.cropped && buddies.length && !captureLimitReached()) {
      showResult(`✓ Page ${recording.captured} captured — keep scrolling`, added, `✓ Page ${recording.captured}`);
    }
    if (!buddies.length) return showResult("No complete rows — make sure the full names are visible");
    if (status.classList.contains("gap")) {
      showResult(`Captured +${added} new · ${total} unique`, added);
    }
  }

  async function scanPage(item) {
    if (controller || panel.hidden) return;
    controller = new AbortController();
    const { signal } = controller;
    syncControls();
    updateStats();
    try {
      const image = encodeSocialCrop(item.shot, item.boxSnapshot, {
        createCanvas, encodeScreenshot, encodeCrispImage, frozen: true,
      });
      const result = await extractBuddyListFromImage({
        apiKey: state.customApiKey, image, cropped: item.cropped, onRequest: reserveRequest,
        signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      });
      if (signal.aborted || panel.hidden) return;
      if (!result.ok) {
        if (state.live && result.code === "GEMINI_QUOTA_DAILY") setCaptureMode("manual");
        if (["INVALID_KEY", "GEMINI_QUOTA_DAILY", "NO_API_KEY"].includes(result.code)) {
          if (result.code !== "GEMINI_QUOTA_DAILY") addKey.hidden = false;
          stopRecording();
          return phase("warning", result.error);
        }
        if (result.code === "GEMINI_OVERLOADED") {
          return scheduleRecordingRetry("Gemini is busy", result.retryAfterMs || 5000);
        }
        if (result.code === "GEMINI_RATE_LIMITED_RPM") {
          return scheduleRecordingRetry("Rate limited", result.retryAfterMs || 8000);
        }
        if (item.geometry !== recording.geometry) return;
        return showResult(result.error || "Page could not be read. Try capturing it again.");
      }
      recordImageScan();
      acceptPage(result, item);
    } catch (error) {
      if (signal.aborted) return;
      if (item.geometry !== recording.geometry) return;
      if (error.name === "TimeoutError") return scheduleRecordingRetry("Scan timed out", 5000);
      showResult("Scan failed. Check the shared window and connection.");
    } finally {
      if (!signal.aborted) {
        controller = null;
        if (!recording.retryAt) {
          item.shot.width = 0;
          recording.active = null;
          recording.lastScan = performance.now();
        }
        syncControls();
        summarize();
        checkCompletion();
        if (recording) {
          const reason = recordingStopReason(recording);
          if (reason) stopRecording(reason, recording.added);
          else drainQueue();
        }
      }
    }
  }

  placeholder.addEventListener("click", async event => {
    if (sharing || canScanWindow()) return;
    sharing = true;
    try {
      await startCapture(event);
      if (!panel.hidden && !canScanWindow()) {
        phase("disconnected", "Window not shared. Pick your MapleStory window or screen (Chrome, Edge or Brave desktop).", true);
      }
    } finally {
      sharing = false;
    }
  });
  document.addEventListener("toolchange", () => {
    if (recording && document.body.dataset.tab !== "buddies") stopRecording();
  });
  scan.addEventListener("click", () => poll(true));
  record.addEventListener("click", () => {
    if (recording) return stopRecording();
    if (!canScanWindow()) return;
    clearFeedback();
    resetView();
    activeRoster = "";
    expectedCount = 0;
    detection();
    recording = {
      attempts: 0, empty: 0, retryAt: 0, lastScan: performance.now(), timer: setInterval(poll, 150),
      captureQueue: [], active: null, geometry: 0, captured: 0, pages: 0, counts: new Map(),
    };
    syncControls();
    summarize();
    poll();
  });
  bulk.addEventListener("change", summarize);
  apply.addEventListener("click", () => {
    if (!bulk.value) return;
    for (const row of uniqueRows().values()) {
      if (row.select.value || findClockFriend(row.name)?.zoneId) continue;
      row.manualZone = true;
      row.select.value = bulk.value;
    }
    summarize();
  });
  function focusPrimaryAction() {
    const action = state.noCapture ? document.getElementById("guildName") : canScanWindow() ? record : placeholder;
    action.focus({ preventScroll: true });
  }
  function confirmDiscard(accept) {
    if (!rows.size) return accept();
    confirmChange("Discard captured players?", `Discard ${rows.size} captured player${rows.size === 1 ? "" : "s"} and your edits? Saved friends won’t change.`, "Discard", accept);
  }
  panel.querySelector("#buddyClear").addEventListener("click", () => confirmDiscard(() => {
    bulk.value = "";
    clearRows();
    focusPrimaryAction();
  }));
  function discardAndClose() {
    confirmDiscard(closeImporter);
  }
  panel.querySelector("#buddyCloseBtn").addEventListener("click", discardAndClose);
  cancel.addEventListener("click", discardAndClose);
  const guildLookup = initGuildLookup(() => {
    // Keep any live scan and unsaved scanner edits intact.
    if (!rows.size && !recording && !controller) closeImporter();
    else guildLookup.reset();
  });
  function closeImporter() {
    guildLookup.reset();
    const restoreFocus = panel.contains(document.activeElement);
    panel.hidden = true;
    opener.setAttribute("aria-expanded", "false");
    stopPreview();
    clearFeedback();
    stopRecording();
    announcement.textContent = "";
    resetView();
    clearRows();
    syncControls();
    const saved = new Set(state.clockFriends.map(friend => friend.name.toLowerCase()));
    for (const key of state.spriteCache.keys()) {
      if (!saved.has(key.slice(key.indexOf(":") + 1))) state.spriteCache.delete(key);
    }
    if (restoreFocus) opener.focus();
  }
  panel.querySelector("#scannerForm").addEventListener("submit", event => {
    event.preventDefault();
    if (save.disabled) return;
    stopRecording();
    const friends = summarize();
    const assignedZones = friends.map(friend => friend.zoneId).filter(Boolean);
    state.unsortedExpanded = false;
    resetUnsortedMove();
    const updates = new Map(friends.map(friend => [friend.name.toLowerCase(), friend]));
    const merged = state.clockFriends.map(friend => {
      const key = friend.name.toLowerCase();
      const update = updates.get(key);
      updates.delete(key);
      return update || friend;
    });
    if (saveClockFriends([...merged, ...updates.values()], assignedZones) === false) return;
    closeImporter();
    const unsorted = friends.length - assignedZones.length;
    showFriendConfirmation(`Imported ${friends.length} friend${friends.length === 1 ? "" : "s"}`
      + (unsorted ? ` (${unsorted} unsorted — assign anytime in Unsorted).` : " to Buddies & Guild."));
  });
  opener.addEventListener("click", () => {
    hideFriendHover();
    if (panel.hidden) {
      panel.hidden = false;
      opener.setAttribute("aria-expanded", "true");
      resetView();
      bulk.value = "";
      panel.querySelector("#buddyPrivacy").hidden = !state.classicRankSprites;
      summarize();
      syncCapture();
    }
    panel.scrollIntoView?.({ behavior: "smooth", block: "start" });
    focusPrimaryAction();
  });
  el.video.addEventListener("resize", () => {
    if (panel.hidden) return;
    if (previewTimer && canScanWindow()) releaseLock({ all: true });
    else syncCapture();
  });
  function refreshFriends({ zonesOnly = false } = {}) {
    guildLookup.refresh();
    if (panel.hidden) return;
    panel.querySelector("#buddyPrivacy").hidden = !state.classicRankSprites;
    for (const row of rows) {
      syncRow(row);
      if (!zonesOnly) {
        resolveAvatarTie(row);
        preview(row);
      }
    }
    summarize();
    checkCompletion();
  }
  return { syncCapture, refreshFriends, isRecording: () => !!recording,
    cancel: () => { stopRecording("Key changed. Scanning stopped."); controller?.abort(); } };
}

function refreshClockFriends() {
  el.clockSpritesToggle.checked = state.classicRankSprites;
  if (!state.classicRankSprites) state.spriteCache.clear();
  renderWorldClocks({ refreshFriends: true });
  buddyImporter.refreshFriends();
}

function syncClockStorage({ key }) {
  const keys = STORAGE_KEYS;
  const watched = [keys.clocks, keys.clockView, keys.clock24h, keys.clockFriends, keys.classicRankWorld, keys.classicRankSprites];
  if (key !== null && !watched.includes(key)) return;
  // A synchronized view switch clears placement before the map can restore focus.
  const placing = state.placingFriend;
  const focused = state.clockView === "map" && document.activeElement;
  const inPlacement = focused && el.mapPlacement.contains(focused);
  const inMap = inPlacement || focused === el.mapFilterChip || (focused && el.clockFriendsMap.contains(focused));
  // Read the latest avatar preference before any render can request a sprite.
  state.classicRankSprites = safeStorageGet(keys.classicRankSprites, "1") !== "0";
  if (!state.liveGuild) {
    const world = normalizeClassicRankWorld(safeStorageGet(keys.classicRankWorld));
    if (world !== state.classicRankWorld) setClassicRankWorld(world, false);
    state.clockFriends = loadClockFriends();
    state.clockIds = loadClockIds();
    if (key === keys.clockView || key === null) setClockView(loadClockView());
  }
  state.clock24h = safeStorageGet(keys.clock24h, "0") === "1";
  if (el.mapExportModal?.open) syncMapExport();
  refreshClockFriends();
  if (inMap && (state.clockView !== "map" || !focused.isConnected || focused.hidden || (inPlacement && el.mapPlacement.hidden))) {
    const destination = placing && mapRegions.get(findClockFriend(placing)?.zoneId)?.button;
    if (state.clockView === "map" && destination && !destination.hidden) destination.focus();
    else el.clockFriendSearch.focus();
  }
  if (el.friendDialog.open) {
    const saved = findClockFriend(state.editingFriendKey || cleanFriendName(el.friendName.value));
    if (saved && !state.friendZoneChanged) el.friendZone.value = saved.zoneId;
    updateFriendDialog();
  }
}

function parseLiveGuildFeed(data, fallbackName = "Guild") {
  if (!data || !data.ok || !Array.isArray(data.members)) return null;
  const guildName = cleanFriendText(data.guildName) || fallbackName;
  const raw = [];
  for (const member of data.members) {
    if (!member || typeof member.name !== "string") continue;
    const zoneId = WORLD_CLOCK_ZONES.some(z => z.id === member.zoneId) ? member.zoneId : "";
    if (!zoneId) continue;
    const tag = member.tier === "intern" ? `${guildName} Intern` : `Guild: ${guildName}`;
    raw.push({ name: member.name, zoneId, tag });
  }
  const friends = normalizeClockFriends(raw);
  const unsetCount = Number.isFinite(data.unsetCount) && data.unsetCount > 0 ? Math.floor(data.unsetCount) : 0;
  const world = data.world === "zenith" ? "zenith" : data.world === "windia" ? "windia" : null;
  return { guildName, world, friends, unsetCount, updatedAt: typeof data.updatedAt === "string" ? data.updatedAt : "" };
}

function mergeLiveGuildIntoPersonal(liveFriends, personalFriends, guildName = "") {
  const merged = new Map(personalFriends.map(friend => [friend.name.toLowerCase(), friend]));
  const assignedZones = [];
  const lowerGuild = cleanFriendText(guildName).toLowerCase();
  const replaceableTags = new Set(lowerGuild ? [`guild: ${lowerGuild}`, `${lowerGuild} intern`] : []);
  let synced = 0;
  let skipped = 0;
  for (const member of liveFriends) {
    const key = member.name.toLowerCase();
    const existing = merged.get(key);
    if (!existing && merged.size >= MAX_CLOCK_FRIENDS) {
      skipped += 1;
      continue;
    }
    const existingTag = (existing?.tag || "").trim().toLowerCase();
    const memberTagLower = (member.tag || "").trim().toLowerCase();
    const canReplaceTag = !existingTag || replaceableTags.has(existingTag) || (memberTagLower && existingTag === memberTagLower);
    const tag = canReplaceTag ? member.tag : existing.tag;
    merged.set(key, { ...existing, name: existing?.name || member.name, zoneId: member.zoneId, tag });
    if (member.zoneId) assignedZones.push(member.zoneId);
    synced += 1;
  }
  return { friends: [...merged.values()], assignedZones, synced, skipped };
}

function updateLiveGuildBanner() {
  if (!el.liveGuildBanner) return;
  const live = state.liveGuild;
  el.liveGuildBanner.hidden = !live;
  if (!live) {
    delete el.worldClockBar.dataset.liveGuild;
    return;
  }
  el.worldClockBar.dataset.liveGuild = "1";
  const empty = document.getElementById("buddyEmpty");
  if (empty) empty.hidden = true;
  el.liveGuildTitle.textContent = `Live ${live.name} World Map`;
  if (live.loading && !live.loaded) {
    el.liveGuildMeta.textContent = "Loading live roster from Discord…";
  } else if (live.error) {
    el.liveGuildMeta.textContent = live.error + (live.loaded ? " Showing the last loaded roster." : " Or switch back to My Buddies.");
  } else {
    const count = live.friends.length;
    const parts = [`${count} ${count === 1 ? "member" : "members"} synced from Discord`];
    if (live.unsetCount > 0) parts.push(`${live.unsetCount} unset`);
    if (live.fetchedAt) {
      parts.push(`updated ${live.fetchedAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`);
    }
    el.liveGuildMeta.textContent = parts.join(" · ");
  }
  if (el.liveGuildRefresh) el.liveGuildRefresh.disabled = !!live.loading;
  if (el.liveGuildSync) el.liveGuildSync.disabled = !live.friends.length;
}

async function fetchLiveGuildClock({ silent = false } = {}) {
  const live = state.liveGuild;
  if (!live || live.loading) return;
  live.loading = true;
  if (!silent) updateLiveGuildBanner();
  try {
    const response = await fetch(live.url, { signal: AbortSignal.timeout(12000) });
    const data = await response.json().catch(() => null);
    if (state.liveGuild !== live) return;
    const parsed = response.ok ? parseLiveGuildFeed(data, live.name) : null;
    if (!parsed) {
      live.error = "Couldn’t load live guild clock right now. Try Refresh.";
      live.loading = false;
      updateLiveGuildBanner();
      return;
    }
    live.name = parsed.guildName;
    live.friends = parsed.friends;
    live.unsetCount = parsed.unsetCount;
    live.error = "";
    live.loaded = true;
    live.fetchedAt = new Date();
    live.loading = false;
    if (parsed.world) setClassicRankWorld(parsed.world, false);
    state.clockFriends = live.friends;
    const activeZones = [...new Set(live.friends.map(f => f.zoneId).filter(Boolean))];
    if (activeZones.length) {
      state.clockIds = activeZones.slice(0, MAX_CLOCK_ZONES);
    }
    updateLiveGuildBanner();
    renderWorldClocks({ refreshFriends: true });
    if (el.mapExportModal?.open) syncMapExport();
  } catch {
    if (state.liveGuild !== live) return;
    live.error = "Couldn’t reach Discord World Clock. Try Refresh.";
    live.loading = false;
    updateLiveGuildBanner();
  }
}

function exitLiveGuildView({ restorePersonal = true } = {}) {
  if (!state.liveGuild) return;
  clearInterval(state.liveGuildTimerId);
  state.liveGuildTimerId = null;
  state.liveGuild = null;
  setClockView(loadClockView(), true);
  delete el.worldClockBar.dataset.liveGuild;
  state.directory?.dismissUndo?.();
  state.clockIds = loadClockIds();
  setClassicRankWorld(normalizeClassicRankWorld(safeStorageGet(STORAGE_KEYS.classicRankWorld)), false);
  if (restorePersonal) {
    state.clockFriends = loadClockFriends();
  }
  const url = new URL(location.href);
  if (url.searchParams.has("guild")) {
    url.searchParams.delete("guild");
    history.replaceState(null, "", url.pathname + url.search + url.hash);
  }
  updateLiveGuildBanner();
  el.worldClockBar?.dispatchEvent?.(new Event("buddieschange"));
  renderWorldClocks({ refreshFriends: true });
}

function previewBuddies(incoming, live = null) {
  const byId = id => document.getElementById(id);
  const modal = byId("buddyBackupModal");
  const file = byId("restoreBuddies");
  const info = byId("backupInfo");
  const preview = byId("backupPreview");
  const replace = byId("backupReplace");
  const apply = byId("backupApply");
  const original = loadClockFriends();
  const world = normalizeClassicRankWorld(safeStorageGet(STORAGE_KEYS.classicRankWorld));
  const snapshot = JSON.stringify(original);
  const guild = live && mergeLiveGuildIntoPersonal(incoming, original, live.name);
  const candidates = guild ? guild.friends : incoming;
  byId("backupTitle").textContent = live ? "Sync " + live.name + " to My Buddies" : "Buddy backup & restore";
  byId("backupFiles").hidden = !!live;
  byId("downloadBuddies").disabled = !original.length;
  preview.hidden = !incoming;
  file.value = "";
  info.textContent = "";
  replace.checked = false;
  if (!modal.open) modal.showModal();
  if (!incoming) return;
  const describe = item => [WORLD_CLOCK_ZONES.find(z => z.id === item.zoneId)?.label || item.zoneId || "Unsorted", item.tag].filter(Boolean).join(" · ");
  const refresh = () => {
    const plan = planBuddyMerge(original, candidates, replace.checked);
    const skipped = guild?.skipped ?? plan.skipped;
    const worldNote = live && world !== state.classicRankWorld
      ? `Different worlds (${state.classicRankWorld} → ${world}). Matching names may be different people. ` : "";
    info.textContent = worldNote + `${plan.added} new · ${plan.conflicts.length} conflicting · ${skipped} over limit. ` +
      (replace.checked ? "Incoming assignments will replace the ones shown." : "Your existing assignments will be kept.");
    replace.parentElement.hidden = !plan.conflicts.length;
    byId("backupChanges").replaceChildren(...plan.conflicts.map(({ old, next }) => {
      const li = document.createElement("li");
      li.textContent = old.name + " · " + describe(old) + " → " + describe(next);
      return li;
    }));
    apply.disabled = !plan.changed.size;
    apply.textContent = plan.changed.size ? "Apply " + plan.changed.size + (plan.changed.size === 1 ? " change" : " changes") : "No changes";
    return plan;
  };
  replace.onchange = refresh;
  refresh();
  apply.onclick = () => {
    if (JSON.stringify(loadClockFriends()) !== snapshot || live !== state.liveGuild ||
        world !== normalizeClassicRankWorld(safeStorageGet(STORAGE_KEYS.classicRankWorld))) {
      info.textContent = "Your buddies or world changed. Reopen the preview for the latest list.";
      preview.hidden = true;
      return;
    }
    const { friends, changed } = refresh();
    if (!changed.size) return;
    if (saveClockFriends(friends, [...changed.values()].map(friend => friend.zoneId), live) === false) return;
    modal.close();
    state.directory.offerImportUndo(original, changed, "buddies");
    showFriendConfirmation(`Updated ${changed.size} ${changed.size === 1 ? "buddy" : "buddies"}.`);
  };
}

function initBuddyBackup() {
  const byId = id => document.getElementById(id);
  const modal = byId("buddyBackupModal");
  const file = byId("restoreBuddies");
  byId("buddyBackupBtn").onclick = () => previewBuddies(null);
  byId("downloadBuddies").onclick = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([buddyBackup(loadClockFriends())], { type: "application/json" }));
    a.download = "maplelounge-buddies-" + new Date().toISOString().slice(0, 10) + ".json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  };
  file.onchange = async () => {
    const selected = file.files[0];
    if (!selected) return;
    byId("backupPreview").hidden = true;
    try {
      if (selected.size > 512 * 1024) throw new Error("Choose a backup smaller than 512 KB.");
      const text = await selected.text();
      if (modal.open && file.files[0] === selected) previewBuddies(parseBuddyBackup(text, WORLD_CLOCK_ZONES));
    } catch (error) {
      byId("backupInfo").textContent = error instanceof SyntaxError ? "Invalid JSON backup." : error.message;
      file.value = "";
    }
  };
  modal.addEventListener("close", () => {
    file.value = "";
    byId("backupChanges").replaceChildren();
    byId("backupApply").onclick = byId("backupReplace").onchange = null;
  });
}

function initLiveGuildClock() {
  const param = new URLSearchParams(location.search).get("guild")?.trim().toLowerCase();
  const feed = param ? LIVE_GUILD_FEEDS[param] : null;
  if (!feed) return;
  state.liveGuild = {
    ...feed,
    friends: [],
    unsetCount: 0,
    loading: false,
    loaded: false,
    error: "",
    fetchedAt: null,
  };
  state.clockFriends = [];
  setClockView("map", true);
  updateLiveGuildBanner();
  renderWorldClocks({ refreshFriends: true });
  void fetchLiveGuildClock();

  el.liveGuildRefresh?.addEventListener("click", () => void fetchLiveGuildClock());
  el.liveGuildExit?.addEventListener("click", () => exitLiveGuildView({ restorePersonal: true }));
  el.liveGuildSync?.addEventListener("click", () => {
    const live = state.liveGuild;
    if (!live?.friends.length) return;
    previewBuddies(live.friends, live);
  });
  state.liveGuildTimerId = setInterval(() => {
    if (!document.hidden && state.liveGuild && document.body.dataset.tab === "buddies") {
      void fetchLiveGuildClock({ silent: true });
    }
  }, LIVE_GUILD_REFRESH_MS);
}

function initWorldClock() {
  if (!el.clockGrid) return;
  initFriendsMap();
  initMapExport();
  state.directory = initDirectory();
  initBuddyBackup();
  initClockReorder();
  initClockSearch();
  initUnsorted();
  window.addEventListener("storage", syncClockStorage);
  el.clockSpritesToggle.checked = state.classicRankSprites;
  el.clockSpritesToggle.addEventListener("change", () => {
    state.classicRankSprites = el.clockSpritesToggle.checked;
    safeStorageSet(STORAGE_KEYS.classicRankSprites, state.classicRankSprites ? "1" : "0");
    refreshClockFriends();
  });
  window.addEventListener("scroll", () => {
    const hover = state.friendHover;
    // Focus can scroll a link into view before focusin, then dispatch scroll afterward.
    if (hover?.focusRect && el.friendHoverCard.classList.contains("hidden")) {
      const rect = hover.link.getBoundingClientRect();
      if (rect.x === hover.focusRect.x && rect.y === hover.focusRect.y) return;
    }
    hideFriendHover();
  }, true);
  window.addEventListener("resize", hideFriendHover);
  window.addEventListener("blur", hideFriendHover);
  for (const btn of el.clockWorlds) {
    btn.setAttribute("aria-pressed", btn.dataset.clockWorld === state.classicRankWorld);
    btn.addEventListener("click", () => {
      setClassicRankWorld(btn.dataset.clockWorld);
      refreshClockFriends();
    });
  }
  initFriendDialog();
  for (const btn of el.clockFormats) {
    btn.addEventListener("click", () => {
      state.clock24h = btn.dataset.clockFormat === "24";
      safeStorageSet(STORAGE_KEYS.clock24h, state.clock24h ? "1" : "0");
      renderWorldClocks();
    });
  }
  for (const zone of WORLD_CLOCK_ZONES) {
    el.friendZone.add(new Option(zone.label, zone.id));
    el.unsortedZoneSelect.add(new Option(zone.label, zone.id));
    initClockControl(zone);
  }
  el.clockInspector.prepend(el.clockCard.content.querySelector("svg").cloneNode(true));
  initClockCitySearch();
  el.clockChoose.addEventListener("change", () => {
    if (el.clockChoose.value) toggleClock(el.clockChoose.value);
    el.clockChoose.value = "";
  });
  el.clockCustomizeBtn.addEventListener("click", () => {
    if (state.liveGuild) return;
    hideFriendHover();
    el.clockCitySearch.value = "";
    el.clockCityHint.textContent = "";
    el.clockCustomizeModal.showModal();
    inspectedClock ??= state.clockIds[0];
    renderWorldClocks();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") hideFriendHover();
  });
  el.clockResetBtn.addEventListener("click", () => setClockIds([...DEFAULT_CLOCK_IDS]));
  initLiveGuildClock();
  renderWorldClocks({ refreshFriends: true });
  scheduleWorldClockTick();
}

document.addEventListener("toolchange", checkAutoVisibility);

// Resume live preview immediately if video metadata arrives late or tab becomes visible
el.video.addEventListener("resize", () => {
  if (!state.stream) return;
  updateControlsUI();
  renderLivePreview();
});
document.addEventListener("visibilitychange", () => {
  checkAutoVisibility();
  if (!document.hidden) {
    renderWorldClocks();
    scheduleWorldClockTick();
    if (state.liveGuild && document.body.dataset.tab === "buddies" && (!state.liveGuild.fetchedAt || Date.now() - state.liveGuild.fetchedAt.getTime() > 30_000)) {
      void fetchLiveGuildClock({ silent: true });
    }
    if (state.stream) {
      renderLivePreview();
      startPreviewLoop();
    }
  }
});

// Feature detection also covers desktop browsers where screen capture is unavailable.
state.noCapture = !navigator.mediaDevices?.getDisplayMedia;
if (state.noCapture) {
  document.body.classList.add("no-capture");
  const image = document.getElementById("emptyImageBtn");
  const reply = document.getElementById("emptyReplyBtn");
  image.hidden = reply.hidden = false;
  image.onclick = () => document.getElementById("screenshotBtn").click();
  reply.onclick = () => el.replyInput.focus();
  document.querySelector(".buddy-heading span").textContent = "Find a guild on ClassicRank by name and world. No key required.";
  document.getElementById("clockImportBtn").title = "Look up a guild by name on ClassicRank";
  document.querySelector("#guide-overview .guide-note p").textContent = "Use Image Translate, the reply bar or ClassicRank guild import on this device.";
  document.querySelector("#guide-overview .guide-note h3").textContent = "Tools without window capture";
}

// Init
if (!("documentPictureInPicture" in window)) {
  el.pipBtn.classList.add("hidden");
}
initQuickGuide();
initChatThemes();
initScreenshot();
// queue.js initializes the profile before the clock, then signals later changes.
const character = document.getElementById("queueProfile");
if (character.dataset.world) setClassicRankWorld(character.dataset.world);
character.addEventListener("worldchange", () => {
  setClassicRankWorld(character.dataset.world);
  refreshClockFriends();
});
state.guilds = createGuildCache();
document.addEventListener("toolchange", state.guilds.load);
initWorldClock();
const buddyImporter = initBuddyImporter();
renderReplyHistory();
if (el.myLangSelect) el.myLangSelect.value = state.myLang;
if (state.myLang !== "EN") el.replyLangSelect.value = "EN";
updateAutoOptionLabel();
initCropDragging();
updateCropOverlay();
updateKeyBadge();
updateControlsUI();
