import { cleanLayout, loadLayouts } from "./queue-layouts.js";
import { platformMonsters } from "./queue-monsters.js";
import { serverNow, syncClock } from "./queue-time.js";
import { createDndHandlers, isOpen, spotQueue } from "./queue-dnd.js";
import { createHudController, expiryApplies, nextReady, hudSpot, leavingSoon, newSeat, sameOffer } from "./queue-hud.js";
import { createOptimisticEngine, instantActions } from "./queue-optimistic.js";
import { createProfileController, json, spriteKey, validIgn, validPass, verifiedBadge } from "./queue-profiles.js";
import { blueprints, el, icon, mapThumbnail, place, schematic, span, zoneBands } from "./queue-schematics.js";
export { dragAutoScrollDelta, dropAction, queueReorderPlan, queueSpotDropPlan, spotQueue } from "./queue-dnd.js";
export { detectTurnAlert } from "./queue-hud.js";
export { badgeText, codeExpiry, isGuildEmblemUrl, updatedPasses, verificationState, withVerification } from "./queue-profiles.js";
export { zoneBands } from "./queue-schematics.js";

// Keep personal Discord credentials out of shareable URLs and persistent storage.
export function parseRoomHash(hash) {
  const match = /^#queue\/([a-z0-9_-]{4,24})(?:\?([^#]*))?$/i.exec(hash);
  if (!match) return null;
  const code = match[1].toLowerCase();
  const params = new URLSearchParams(match[2]);
  const vp = params.get("vp");
  return { code, token: params.get("t"), ...(vp && { vp }), hash: `#queue/${code}` };
}

export function parseRoomQuery(search) {
  const params = new URLSearchParams(search);
  const code = params.get("room");
  if (!code || code.includes("?")) return null;
  const route = parseRoomHash(`#queue/${code}`);
  return route && { ...route, token: params.get("t") };
}

export function parseRoomLink(value) {
  const input = value.trim();
  if (/^[a-z0-9_-]{4,24}$/i.test(input)) return parseRoomHash(`#queue/${input}`);
  if (input.startsWith("#")) return parseRoomHash(input);
  try {
    const url = new URL(input);
    if (url.origin === "https://maplelounge.app" || url.origin === "https://www.maplelounge.app") {
      const pathMatch = /^\/queue\/([a-z0-9_-]{4,24})\/?$/i.exec(url.pathname);
      if (pathMatch) {
        const code = pathMatch[1].toLowerCase();
        return { code, token: url.searchParams.get("t"), hash: `#queue/${code}` };
      }
      return parseRoomHash(url.hash) || parseRoomQuery(url.search);
    }
  } catch { /* Show the validation message in the lobby. */ }
  return null;
}

export function togglePreference(selected, index, total = null, allowNone = false) {
  if (index === null) return allowNone && Array.isArray(selected) && selected.length === 0 ? null : [];
  const base = Array.isArray(selected) ? selected : [];
  const next = base.includes(index)
    ? base.filter(i => i !== index)
    : [...base, index].sort((a, b) => a - b);
  if (!next.length) return allowNone ? null : [];
  if (total && total > 1 && next.length >= total) return [];
  return next;
}

export function elapsed(start, now = serverNow()) {
  const minutes = Math.max(0, Math.floor((now - (start ?? now)) / 60000));
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

export function nextOpeningSpot(state) {
  if (state?.status !== "active" || !state.spots?.length) return null;
  let spot = null;
  for (const candidate of state.spots) {
    if (!candidate.occupant) return null;
    if (candidate.pendingOffer || !Number.isFinite(candidate.leavingAt)) continue;
    if (!spot || candidate.leavingAt < spot.leavingAt ||
        (candidate.leavingAt === spot.leavingAt && candidate.index < spot.index)) spot = candidate;
  }
  return spot && { spot, leavingAt: spot.leavingAt };
}

function etaCountdown(leavingAt, now = serverNow()) {
  const remaining = leavingAt - now;
  if (remaining === 0) return { duration: "", urgency: "eta-due" };
  // Round up the countdown but count only full minutes past the planned departure.
  const minutes = remaining > 0 ? Math.ceil(remaining / 60000) : Math.floor(-remaining / 60000);
  if (minutes === 0) return { duration: "<1m", urgency: "eta-due" };
  const hours = Math.floor(minutes / 60);
  const duration = [hours && `${hours}h`, minutes % 60 && `${minutes % 60}m`].filter(Boolean).join(" ");
  return { duration, urgency: remaining < 0 ? "eta-due" : minutes <= 10 ? "eta-soon" : "" };
}

// Share the browser's clock format and time zone across the roster, HUD and history.
const localTime = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

export function etaStatus(leavingAt, now) {
  const { duration, urgency } = etaCountdown(leavingAt, now);
  if (urgency === "eta-due") return { label: duration ? `${duration} over` : "due now", urgency };
  return { label: `Leaving ${localTime.format(leavingAt)} · ${duration} left`, urgency };
}

export function parseBuddies(value) {
  const entries = json(value);
  if (!Array.isArray(entries)) return [];
  const clean = s => typeof s === "string" ? s.replace(/[\p{Cc}\p{Cs}]/gu, "").trim().slice(0, 32).trim() : "";
  const unique = new Map();
  for (const entry of entries) {
    const name = clean(entry?.name);
    if (!name || name === "." || name === ".." || typeof entry.zoneId !== "string") continue;
    const key = name.toLowerCase();
    if (unique.size < 500 || unique.has(key)) {
      unique.set(key, { name, tag: clean(entry.tag) || unique.get(key)?.tag || "" });
    }
  }
  return [...unique.values()];
}

const buddyKey = "mc_translator_clock_friends_v1";
const recentKey = "ml_recent_rooms";
const managerKey = code => `ml_manager_${code}`;
const managerSession = code => json(read(managerKey(code), "sessionStorage"));
const tokenKey = code => `ml_queue_token_${code}`;
const webSessionPrefix = "ml_room_session_";
const webSessionLifetime = 24 * 60 * 60 * 1000;
const narrowRoom = "(max-width: 719px)";
const byId = id => document.getElementById(id);

function read(key, storage = "localStorage") {
  try { return window[storage].getItem(key); } catch { return null; }
}

function save(key, value, storage = "localStorage") {
  try { window[storage].setItem(key, value); }
  catch { notify("Browser storage is unavailable. Changes may be lost on reload."); }
}

const QUEUE_API_BASE = (() => {
  if (typeof location === "undefined") return "https://maplelounge.app";
  if ((location.hostname === "localhost" || location.hostname === "127.0.0.1") && read("ml_queue_api_override")) {
    return read("ml_queue_api_override");
  }
  if (location.hostname === "maplelounge.app" || location.hostname === "www.maplelounge.app") {
    return location.origin;
  }
  return "https://queue.maplelounge.app";
})();
const api = `${QUEUE_API_BASE.replace(/\/$/, "")}/api/web`;
async function request(path, body, token, signal, verifiedToken) {
  const headers = {};
  const roomPath = path.match(/^\/rooms\/([a-z0-9_-]+)(?:\/action)?$/i);
  const grant = roomPath && managerSession(roomPath[1])?.token;
  if (grant) headers["X-Manager-Token"] = grant;
  if (verifiedToken) headers["X-Verified-Token"] = verifiedToken;
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers["Content-Type"] = "application/json";
  let response;
  const timeout = AbortSignal.timeout(15000);
  try {
    response = await fetch(api + path, {
      method: body ? "POST" : "GET", headers, body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout, redirect: "error",
    });
  } catch {
    signal?.throwIfAborted();
    throw new Error("Couldn’t reach the queue service. Check your connection and try again.");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.ok || data.code === "VERIFY_UNAVAILABLE") {
    if (grant && data?.canManage === false && [401, 403].includes(response.status) &&
        managerSession(roomPath[1])?.token === grant) {
      removeStored(managerKey(roomPath[1]), "sessionStorage");
    }
    const reasons = {
      invalid_ign: "Use 2–13 letters or numbers.",
      not_found: "Character not found. Check the spelling and world.",
      no_photo: "ClassicRank has no photo for this character yet.",
      unavailable: "ClassicRank is unavailable. Try again shortly.",
      rate_limited: "ClassicRank is busy. Try again shortly.",
    };
    const message = data?.code === "VERIFY_UNAVAILABLE"
      ? "Automated IGN verification is temporarily unavailable. Existing verification passes still work. Please try again later."
      : data?.error || data?.reply || reasons[data?.reason] || `Queue service error (${response.status}).`;
    const detail = message.replaceAll("**", "");
    throw Object.assign(new Error(detail), { status: response.status, code: data?.code, reason: data?.reason, verified: data?.verified, canManage: data?.canManage });
  }
  return data;
}

const div = (classes, ...children) => el("div", classes, ...children);

function button(label, click, classes = "", glyph) {
  const b = el("button", classes, glyph && icon(glyph), label);
  b.type = "button";
  b.onclick = click;
  return b;
}

function field(label, control) {
  return el("label", "field", label, control);
}

function input(value, props) {
  return Object.assign(el("input"), { required: true, value }, props);
}

function select(options, value) {
  const control = el("select");
  for (const [id, label] of options) control.add(new Option(label, id));
  control.value = value;
  return control;
}

// Profile migration can call notify() before the lobby initializes.
let room = null;
let noticeTimer;
function notify(message) {
  const box = byId("queueNotice");
  box.textContent = message;
  box.hidden = false;
  if (room?.hud?.notice) room.hud.notice.textContent = message;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    box.hidden = true;
    if (room?.hud?.notice) room.hud.notice.textContent = "";
  }, 4200);
}

let modalController;
function modal(title, ...contents) {
  const dialog = byId("queueDialog");
  modalController?.abort();
  modalController = new AbortController();
  dialog.onclose = () => {
    if (!dialog.open) {
      modalController.abort();
      dialog.replaceChildren();
    }
  };
  const close = button(icon("cross"), () => dialog.close(), "modal-close");
  close.setAttribute("aria-label", "Close");
  const heading = el("h2", "modal-title", title);
  heading.id = "queueDialogTitle";
  const form = el("form", "stack", ...contents);
  dialog.replaceChildren(div("modal-head", heading, close), form);
  if (!dialog.open) dialog.showModal();
  return form;
}

function submit(form, label, run, classes = "orange") {
  const error = form.querySelector(":scope > .error") || el("p", "error");
  error.setAttribute("role", "alert");
  const go = el("button", classes, label);
  go.type = "submit";
  form.append(error, go);
  form.onsubmit = async event => {
    event.preventDefault();
    if (go.disabled) return;
    go.disabled = true;
    error.textContent = "";
    go.textContent = "Working…";
    try {
      const close = await run();
      if (close !== false && form.isConnected) byId("queueDialog").close();
    } catch (err) {
      error.textContent = err.message;
    } finally {
      go.disabled = false;
      go.textContent = label;
    }
  };
}

const profiles = createProfileController({
  read, save, remove: key => localStorage.removeItem(key),
  request: (...args) => request(...args),
  notify: message => notify(message),
  getRoom: () => room, profileChanged, renderListings,
  onProfileSaved(adopt) {
    profiles.renderProfile();
    if (room?.state) {
      profileChanged(room);
      if (adopt) maybeAdoptGuest(room);
    }
  },
  getModalSignal: () => modalController.signal,
  modal, submit, button, field, input, select, byId, div,
});
const {
  activeCharacterKey, sameCredentials, getWebClientId, actor, avatarSrc, avatar,
  ignInput, worldSelect, lookup, characterLookup, redeemHandoff,
} = profiles;

// Preserve the public helper's browser storage fallback when no snapshot is supplied.
export function verifiedTokenFor(character, stored) {
  return profiles.tokenFor(character, stored);
}

const channelInput = ch => input(ch, { type: "number", min: 1, max: 40, placeholder: "1–40" });

export function channelNumber(value) {
  const ch = Number(value);
  if (!Number.isInteger(ch) || ch < 1 || ch > 40) throw new Error("Enter a channel from 1–40.");
  return ch;
}

function preferences(spots, initial, onChange, exclude = null, allowNone = false) {
  const row = div("prefs");
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", "Spot preference");
  let selected = initial;
  const indices = [null, ...spots.map((_, i) => i).filter(i => i !== exclude)];
  const selectableCount = indices.length - 1;
  const any = exclude === null ? "Any" : "Any other";
  const chips = indices.map(i => {
    const chip = button(i === null ? any : `${i + 1} ${spots[i].label}`, () => {
      selected = togglePreference(selected, i, selectableCount, allowNone);
      sync();
      onChange(selected);
    }, i === null ? "pref" : `pref color-${i}`);
    row.append(chip);
    return chip;
  });
  function sync() {
    chips.forEach((chip, n) => chip.setAttribute("aria-pressed",
      n ? Array.isArray(selected) && selected.includes(indices[n]) : Array.isArray(selected) && !selected.length));
  }
  sync();
  return row;
}


// The lobby stays usable while the preset and recent room requests settle.
let presets = [
  ["pd3", "Perilous Descent III", 0.8, [["Top", .36, .22], ["Mid-Right", .8, .38], ["Lower", .64, .74], ["Bot-Left", .32, .89], ["Bot-Right", .74, .89]]],
  ["rotting2", "Rotting Shaft II", 0.41, [["Top", .5, .16], ["Upper", .5, .39], ["Lower", .5, .62], ["Bot", .5, .86]]],
  ["sleepy3", "Sleepy Dungeon III", 0.42, [["Top", .54, .37], ["Mid", .54, .52], ["Lower", .54, .69], ["Bot", .5, .85]]],
  ["sleepy4", "Sleepy Dungeon IV", 0.53, [["Top", .35, .39], ["Mid", .35, .61], ["Bot", .5, .81]]],
  ["dv2", "Dangerous Valley II", 1.27, [["Top", .44, .22], ["Mid", .5, .54], ["Bot", .5, .89]]],
  ["tomb", "Dilapidated Tomb", 1.17, [["Top", .38, .28], ["Mid", .44, .46], ["Lower", .6, .7], ["Bot", .58, .89]]],
].map(([slug, name, aspect, points]) => ({
  slug, name, aspect, spots: points.map(([label, x, y]) => ({ label, x, y })),
}));
const custom = { slug: "custom", name: "Custom Map" };
let recentError = "";
let refreshId = 0;
let presetsRequested = false;
let buddies = [];

function renderBuddies() {
  buddies = parseBuddies(read(buddyKey));
  const count = byId("savedBuddyCount");
  count.textContent = buddies.length;
  count.hidden = !buddies.length;
  byId("buddyEmpty").hidden = !!buddies.length || byId("worldClockBar")?.dataset.liveGuild === "1";
  if (room?.state) renderRoom(room);
}

// Keep six of each so a closed board never pushes a live one out of the lobby.
function limitRecents(entries) {
  const active = entries.filter(r => r.status === "active").slice(0, 6);
  const closed = entries.filter(r => r.status === "closed").sort((a, b) => b.expiresAt - a.expiresAt).slice(0, 6);
  return [...active, ...closed];
}

function visibleRecent(entry, now) {
  if (entry?.status === "closed") return Number.isFinite(entry.expiresAt) && entry.expiresAt > now;
  return entry?.status === "active" && (entry.expiresAt == null || entry.expiresAt > now);
}

export function recentRooms(value, now = serverNow(), recheck = false) {
  const entries = json(value);
  if (!Array.isArray(entries)) return [];
  const unique = new Map();
  for (const entry of entries) {
    if (typeof entry?.code !== "string" || !/^[a-z0-9_-]{4,24}$/.test(entry.code) || unique.has(entry.code)) continue;
    // A cached deadline may have passed while another player extended or reopened the board.
    if (recheck ? !["active", "closed"].includes(entry.status) : !visibleRecent(entry, now)) continue;
    unique.set(entry.code, entry);
  }
  return limitRecents([...unique.values()]);
}

// Keep the browser's order and allowlist. Never cache server routing data or credentials.
export function refreshedRooms(saved, results, now = serverNow()) {
  const matches = new Map(results.map(entry => [entry.code, entry]));
  return saved.flatMap(({ code }) => {
    const entry = matches.get(code);
    if (!visibleRecent(entry, now)) return [];
    const { mapName, mapSlug, ch, world, source, status, activeCount, spotCount, queueCount, expiresAt } = entry;
    return [{ code, mapName, mapSlug, ch, world, source, status, activeCount, spotCount, queueCount, expiresAt }];
  });
}

const recents = (recheck = false) => recentRooms(read(recentKey), serverNow(), recheck);

export function recentPath(saved, currentCode) {
  const codes = saved.map(entry => entry.code).filter(code => code !== currentCode);
  return codes.length ? `/rooms?codes=${codes.join(",")}&includeClosed=1` : null;
}

// Auto-closed rooms can still carry the old active deadline. Retention starts at close.
function reopenDeadline(state) {
  return Number.isFinite(state.updatedAt) ? state.updatedAt + 24 * 60 * 60 * 1000 : state.expiresAt;
}

function closedRoomExpired(state) {
  return state.status === "closed" && reopenDeadline(state) <= serverNow();
}

function deadlineLabel(deadline) {
  const time = new Intl.DateTimeFormat(undefined, {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  }).format(deadline);
  return `Reopen until ${time}`;
}

function remember({ code, state, canManage }) {
  const closed = state?.status === "closed";
  if (!state || (closed && (!canManage || closedRoomExpired(state)))) forgetRoomSession(code);
  const entries = recents(true).filter(item => item.code !== code);
  const expiresAt = closed ? reopenDeadline(state) : state?.expiresAt;
  if (state?.status === "active" || (closed && Number.isFinite(expiresAt) && expiresAt > serverNow())) {
    const { mapName, mapSlug, ch, world, source, status, spots, queue } = state;
    entries.unshift({ code, mapName, mapSlug, ch, world, source, status, expiresAt,
      activeCount: spots.filter(s => s.occupant).length, spotCount: spots.length, queueCount: queue.length });
  }
  save(recentKey, JSON.stringify(limitRecents(entries)));
}

async function refreshRooms() {
  const id = ++refreshId;
  const saved = recents(true);
  // The open room has a fresher WebSocket feed than the lookup endpoint.
  const path = recentPath(saved, room?.code);
  try {
    const results = path ? (await request(path)).rooms : [];
    if (id !== refreshId) return;
    const refreshed = refreshedRooms(saved, results);
    // The public directory cannot tell whether our signed session can reopen a closed room.
    for (const { code, expiresAt } of results) {
      if (code !== room?.code && saved.some(entry => entry.code === code) && expiresAt <= serverNow()) {
        forgetRoomSession(code);
      }
    }
    const entries = limitRecents(recents(true).flatMap(entry => {
      if (entry.code === room?.code || !saved.some(item => item.code === entry.code)) return [entry];
      return refreshed.filter(item => item.code === entry.code);
    }));
    if (read(recentKey) !== JSON.stringify(entries)) save(recentKey, JSON.stringify(entries));
    recentError = "";
  } catch (err) {
    if (id !== refreshId) return;
    recentError = err.message;
  }
  if (!room) renderListings();
}

export function thumbnail(slug) {
  return mapThumbnail(slug, presets);
}

function renderListings() {
  const list = byId("recentQueues");
  if (!list) return;
  const focused = document.activeElement?.dataset;
  const entries = recents();
  list.replaceChildren();
  if (recentError) list.append(div("loading", recentError, button("Retry", refreshRooms)));
  renderRoomRows(list, entries.filter(r => r.status === "active"), focused, false);
  if (!list.childElementCount) list.append(el("p", "loading", "No active queues yet — open a party link above or start a private queue below."));
  const closed = byId("recentClosedQueues");
  if (!closed) return;
  closed.replaceChildren();
  const recoverable = entries.filter(r => r.status === "closed");
  closed.parentElement.hidden = !recoverable.length;
  renderRoomRows(closed, recoverable, focused, true);
}

function renderRoomRows(list, entries, focused, closed) {
  const section = closed ? "Recently Closed" : "Your Queues";
  for (const [index, entry] of entries.entries()) {
    const { code, mapSlug, mapName, ch, world, source, activeCount, spotCount, queueCount } = entry;
    const web = source === "web";
    const details = span("description", el("strong", "", mapName),
      span("meta", `Ch. ${ch} · ${world} ·`, icon(web ? "globe" : "discord"), web ? "Web" : "Discord"));
    const filled = span("filled");
    if (!closed && spotCount > 0 && spotCount <= 8) {
      const track = span("track");
      for (let i = 0; i < spotCount; i++) track.append(el("i", i < activeCount ? "on" : ""));
      filled.append(span("", el("b", "", `${activeCount}/${spotCount}`), " filled"), track);
    }
    const row = button(thumbnail(mapSlug), () => navigate({ code }), "listing");
    row.dataset.code = code;
    if (closed) row.append(details, span("meta reopen-deadline", deadlineLabel(entry.expiresAt)), span("go flex", "View", icon("right")));
    else row.append(details, filled, span("waiting flex", queueCount == null ? "" : `${queueCount} waiting`),
      span("go flex", "Open", icon("right")));
    const dismiss = button(icon("cross"), () => {
      remember({ code });
      renderListings();
      const remaining = list.querySelectorAll(".dismiss");
      const next = remaining[Math.min(index, remaining.length - 1)] ?? byId("recentQueues");
      if (!remaining.length) next.tabIndex = -1;
      next.focus();
    }, "bare dismiss");
    dismiss.dataset.dismiss = code;
    dismiss.title = `Remove from ${section} (clears saved session)`;
    dismiss.setAttribute("aria-label", `Remove ${mapName} (Ch. ${ch} · ${world}) from ${section}`);
    list.append(div("listing-row", row, dismiss));
    if (focused?.code === code) row.focus({ preventScroll: true });
    if (focused?.dismiss === code) dismiss.focus({ preventScroll: true });
  }
}

export function discordSyncHint() {
  const invite = el("a", "discord-invite small", "Add Bot to Discord");
  invite.href = "/api/web/discord-invite";
  invite.target = "_blank";
  invite.rel = "noopener noreferrer";
  return el("p", "sync-hint", icon("discord"), span("", "Choose ", el("strong", "", "Sync to Discord"),
    " in a web room or ", el("strong", "", "Open in Web"), " on a Discord queue card. ",
    button("Learn more", openDiscordGuide, "bare discord-guide")), invite);
}

function lobby() {
  const code = input("", { placeholder: "Room code or link...", required: false });
  code.setAttribute("aria-label", "Room code or link");
  const error = el("p", "error");
  error.id = "joinError";
  error.setAttribute("role", "alert");
  code.setAttribute("aria-describedby", error.id);
  code.oninput = () => {
    code.removeAttribute("aria-invalid");
    error.textContent = "";
  };
  const go = el("button", "", "Open Room");
  const join = el("form", "join-link", el("label", "code-field", icon("link"), code),
    go, span("divider"), button("New Queue", () => newQueue(), "orange", "plus"));
  join.onsubmit = async event => {
    event.preventDefault();
    if (go.disabled) return;
    const route = parseRoomLink(code.value);
    if (route) {
      if (route.vp) {
        void redeemHandoff(route.vp, true);
        delete route.vp;
        const link = code.value.trim();
        const query = link.indexOf("?", link.indexOf("#"));
        const params = new URLSearchParams(link.slice(query + 1));
        params.delete("vp");
        code.value = link.slice(0, query) + (params.size ? "?" + params : "");
      }
      go.disabled = code.readOnly = true;
      go.textContent = "Joining…";
      try {
        const data = await fetchRoom(route);
        if (!join.isConnected || document.body.dataset.tab !== "queues") return;
        if (data.state.status === "active" || (data.state.status === "closed" && data.canManage)) return navigate(route, data);
        remember({ code: route.code, state: data.state });
        error.textContent = "This queue has closed. Ask the party leader or a mod to reopen it.";
      } catch (err) {
        if (err.status === 404 || err.status === 410) remember({ code: route.code });
        error.textContent = err.message;
      } finally {
        go.disabled = code.readOnly = false;
        go.textContent = "Open Room";
      }
      renderListings();
    } else error.textContent = "Enter a room code or a maplelounge.app room link.";
    code.setAttribute("aria-invalid", "true");
    code.focus();
  };
  const list = div("panel listings");
  list.id = "recentQueues";
  const closed = div("panel listings");
  closed.id = "recentClosedQueues";
  const recovery = div("recovery", el("h2", "start", "Recently Closed"),
    div("meta", "The party leader or a mod can reopen a queue for 24 hours. Times are local."), closed);
  recovery.hidden = true;
  byId("queueView").replaceChildren(div("lobby",
    div("line", el("h2", "flex", span("dot"), "Your Queues"), join), error, list,
    div("meta queue-lifetime", "Queues close after 7 days of inactivity."), recovery,
    discordSyncHint(),
    div("line start", el("h2", "", "Start a queue"), button("Custom map…", () => newQueue("custom"), "bare", "edit")),
    presetCards()));
  renderListings();
}

function presetCards() {
  return div("presets", ...presets.map(preset => {
    const card = button(preset.name, () => newQueue(preset.slug), "preset");
    card.prepend(thumbnail(preset.slug));
    return card;
  }));
}

const layoutKey = "ml_queue_layouts";
function writeLayouts(list) {
  const value = JSON.stringify(list);
  if (list.length > 20) throw new Error("Remove a saved layout first. You can keep up to 20.");
  save(layoutKey, value);
  if (read(layoutKey) !== value) throw new Error("Storage unavailable. The layout change was not saved.");
}

function saveLayout(current) {
  const name = input(current.state.mapName.slice(0, 48), { maxLength: 48 });
  const form = modal("Save layout", field("Layout name", name),
    el("p", "", "Saves only the map, platform names and pin positions in this browser. Select it under Map when creating a queue."));
  submit(form, "Save layout", () => {
    const layout = cleanLayout({ ...current.state, title: name.value });
    if (!layout) throw new Error("Check the name and make sure each platform has a unique label and position.");
    const list = loadLayouts(read(layoutKey));
    if (list.some(item => item.title.toLowerCase() === layout.title.toLowerCase())) throw new Error("That name is already saved. Choose another.");
    writeLayouts([layout, ...list]);
    notify("Layout saved in New Queue → Map.");
  });
}

function newQueue(slug = presets[0].slug, draft = {}) {
  const layouts = loadLayouts(read(layoutKey));
  const choices = new Map(layouts.map(item => ["saved:" + item.title, item]));
  const map = select([...presets, custom].map(p => [p.slug, p.name])
    .concat(layouts.map(item => ["saved:" + item.title, "Saved · " + item.title])), slug);
  const remove = button("Remove saved layout", () => {
    const selected = choices.get(map.value);
    if (!selected) return;
    const confirm = modal("Remove layout", el("p", "", "Remove “" + selected.title + "” from this browser? Active rooms will stay open."));
    submit(confirm, "Remove", () => {
      writeLayouts(loadLayouts(read(layoutKey)).filter(item => item.title !== selected.title));
      newQueue();
      return false;
    }, "danger");
  }, "bare danger");
  const name = input(draft.name ?? "", { placeholder: "Map name", maxLength: 56 });
  const labels = input(draft.labels ?? "Top, Mid, Bot", { maxLength: 208 });
  const fields = div("stack", field("Map name", name), field("Platform names · 1–8, separated by commas", labels));
  const preview = div("prefs");
  map.onchange = () => {
    fields.hidden = map.value !== "custom";
    name.disabled = labels.disabled = fields.hidden;
    remove.hidden = !choices.has(map.value);
    const selected = choices.get(map.value) || presets.find(p => p.slug === map.value);
    preview.hidden = !selected;
    if (selected) preview.replaceChildren(...selected.spots.map((s, i) => spotPill(i, s.label)));
  };
  map.onchange();
  const ch = channelInput(draft.ch ?? 1);
  // A handoff may change the active profile while this draft is open.
  const initialCharacter = profiles.active;
  const world = worldSelect(initialCharacter?.world);
  const ign = ignInput(initialCharacter?.ign || "");
  const character = field("Your IGN", ign);
  world.onchange = () => {
    character.hidden = ign.disabled = initialCharacter?.world === world.value;
  };
  world.onchange();
  const form = modal("New Queue", el("p", "", "Private by default — only players with the link can join."),
    field("Map", map), preview, remove, fields, div("pair", field("Channel", ch), field("World", world)), character);
  const link = characterLookup(form, ign, world, {
    resume: () => newQueue(map.value, { name: name.value, labels: labels.value, ch: ch.value }),
  });
  const create = async () => {
    const body = { mapSlug: map.value, ch: channelNumber(ch.value), world: world.value, isPublic: false };
    const layout = choices.get(map.value);
    if (layout) {
      body.mapSlug = presets.some(p => p.slug === layout.mapSlug) ? layout.mapSlug : "custom";
      body.mapName = layout.mapName;
      body.spots = layout.spots;
    } else if (body.mapSlug === "custom") {
      const spots = labels.value.split(",").map(s => s.trim());
      if (!name.value.trim() || spots.length > 8 || spots.some(s => !s || s.length > 24)
        || new Set(spots.map(s => s.toLowerCase())).size !== spots.length) {
        throw new Error("Enter a map name and 1–8 unique platform names of up to 24 characters each.");
      }
      body.mapName = name.value.trim();
      // Stagger larger groups so eight pins still fit on a mobile schematic.
      const rows = spots.length > 4 ? Math.ceil(spots.length / 2) : spots.length;
      body.spots = spots.map((label, i) => ({
        label, x: spots.length > 4 ? (i % 2 ? 0.73 : 0.27) : 0.5,
        y: ((spots.length > 4 ? Math.floor(i / 2) : i) + 0.5) / rows,
      }));
    }
    const creator = ign.disabled ? initialCharacter : await link();
    if (!creator) return false;
    const result = await request("/rooms", { ...body, creator: actor(body.world, creator) });
    globalThis.dispatchEvent?.(new Event("ml:create"));
    if (!form.isConnected || !byId("queueDialog").open || document.body.dataset.tab !== "queues") {
      updateRoomSession({ code: result.code }, result, "create");
      remember(result);
      if (!room) refreshRooms();
      notify("Queue created. Open it from Your Queues.");
      return;
    }
    navigate({ code: result.code }, result, "create");
  };
  submit(form, "Create Queue", create);
}

function selectTool(tab, preview = false) {
  document.body.dataset.tab = tab;
  for (const item of document.querySelectorAll("[data-tool]")) {
    if (item.dataset.tool === tab) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  }
  // Tour previews leave the URL, saved tab and live capture sessions alone.
  if (!preview) {
    save("ml_active_tab", tab);
    document.dispatchEvent(new Event("toolchange"));
  }
  if (tab === "queues") {
    if (!room && !byId("queueView").querySelector(".lobby")) lobby();
    if (!presetsRequested) loadPresets();
    renderBuddies();
    if (!preview) refreshRooms();
  }
}

// Separate keys avoid concurrent tabs overwriting sessions for unrelated rooms.
function removeStored(key, storage = "localStorage") {
  try { window[storage].removeItem(key); } catch { /* Storage may be blocked. */ }
}

function forgetRoomSession(code) {
  removeStored(managerKey(code), "sessionStorage");
  removeStored(tokenKey(code), "sessionStorage");
  removeStored(webSessionPrefix + code);
}

function webSession(code) {
  const key = webSessionPrefix + code;
  const raw = read(key);
  if (raw == null) return null;
  const entry = json(raw);
  const age = Date.now() - entry?.savedAt;
  if (Number.isFinite(entry?.savedAt) && age >= 0 && age < webSessionLifetime && validPass(entry.token)) {
    return entry.token;
  }
  removeStored(key);
  return null;
}

function pruneWebSessions() {
  let keys;
  try { keys = Object.keys(window.localStorage); } catch { return; }
  for (const key of keys) {
    if (key.startsWith(webSessionPrefix)) webSession(key.slice(webSessionPrefix.length));
  }
}

const COVER_COOLDOWN_MS = 5 * 60 * 1000;
const isRoomEntry = operation =>
  operation === "join" || operation === "adopt_guest" || operation === "claim_leader";

function saveRoomSession(code, token) {
  // Web sessions can be issued in either room type. Personal Discord links stay tab-local.
  if (token === read(tokenKey(code), "sessionStorage")) return;
  save(webSessionPrefix + code, JSON.stringify({ token, savedAt: Date.now() }));
}

export function updateRoomSession(current, data, operation, persist = true) {
  const token = data.sessionToken || data.leaderToken;
  const newSession = isRoomEntry(operation) && data.sessionToken && token !== current.token;
  if (operation === "open") {
    current.token = data.roomToken;
  } else if (token) {
    current.token = token;
    if (persist && (operation === "create" || isRoomEntry(operation))) saveRoomSession(current.code, token);
  }
  if (data.userId) current.userId = data.userId;
  if (newSession || data.isMod != null) current.isMod = data.isMod === true;
}

export async function fetchRoom({ code, token, state }, permissionsOnly = false, retrySession = true) {
  const profile = profiles.active;
  const verifiedToken = !state || profile?.world === state.world ? profile?.verifiedToken : undefined;
  // Refresh the current session only. Never fall back to a different stored identity.
  if (permissionsOnly) return request(`/rooms/${code}`, undefined, token, undefined, verifiedToken);
  // A link is only a candidate until the GET confirms who it signs in.
  const tabToken = read(tokenKey(code), "sessionStorage");
  const candidates = [...new Set([token, tabToken, webSession(code)].filter(Boolean))];
  for (const candidate of [...candidates, null]) {
    if (candidate && !/^[\x21-\x7e]+$/.test(candidate)) continue;
    let data;
    try {
      data = await request(`/rooms/${code}`, undefined, candidate, undefined, verifiedToken);
    } catch (err) {
      if (candidate && [400, 401, 403].includes(err.status)) continue;
      if (err.status === 404 || err.status === 410) {
        if (candidate && candidate === token && candidates.length > 1) continue;
        forgetRoomSession(code);
      }
      throw err;
    }
    if (candidate && !validPass(data.userId)) continue;
    if (data.state?.status === "closed" && (!data.canManage || closedRoomExpired(data.state))) {
      forgetRoomSession(code);
      return { ...data, canManage: false, roomToken: null };
    }
    if (!candidate) {
      // A join may finish while this unsigned GET is in flight. Verify the new session once.
      const latest = retrySession && data.state?.status === "active" && webSession(code);
      if (latest && !candidates.includes(latest)) return fetchRoom({ code }, false, false);
      return { ...data, roomToken: null };
    }
    if (candidate === token) save(tokenKey(code), candidate, "sessionStorage");
    return { ...data, roomToken: candidate };
  }
}

function navigate(route, initial, operation) {
  history.pushState(null, "", route ? `#queue/${route.code}` : location.pathname + location.search);
  openRoom(route, initial, operation);
}

function openRoom(route, initial, operation = "open") {
  clearTurnAlert();
  stopDragAutoScroll();
  mapObserver?.disconnect();
  if (room) {
    closeHud(room);
    clearExpiredOffers(room);
    clearTimeout(room.pinTimer);
    disconnect(room);
  }
  byId("queueDialog").close();
  if (route?.hash && location.hash !== route.hash) history.replaceState(null, "", route.hash);
  if (!route) {
    room = null;
    return selectTool("queues");
  }
  const { code } = route;
  const current = room = {
    code, token: null,
    status: "Connecting", retries: 0, selected: null, seenTurns: new Set(),
  };
  byId("queueView").replaceChildren(div("panel loading", "Opening room…"));
  selectTool("queues");
  async function start() {
    try {
      const openingProfile = profiles.active;
      const data = initial || await fetchRoom(route);
      if (room !== current) return;
      updateRoomSession(current, data, operation);
      applyState(current, data.state, data);
      if (openingProfile !== profiles.active) profileChanged(current);
      connect(current);
    } catch (err) {
      if (room !== current) return;
      if (err.status === 404 || err.status === 410) remember({ code });
      byId("queueView").replaceChildren(div("panel loading", err.message,
        button("Retry", start), button("Back to lobby", () => navigate(null))));
    }
  }
  start();
}

function disconnect(current, retrying = false) {
  clearTimeout(current.handshake);
  if (!retrying) {
    clearInterval(current.poll);
    current.poll = null;
    current.snapshot = null;
  }
  clearTimeout(current.retry);
  current.retry = null;
  clearInterval(current.ping);
  const socket = current.socket;
  current.socket = null;
  socket?.close();
}

function connection(current, status) {
  current.status = status;
  const warning = status === "Live" ? "" : status === "Connecting" ? "Connecting…" :
    status === "Polling" ? "Live updates interrupted · checking every 12s" : "Reconnecting · queue may be stale";
  if (current.hud?.connection) current.hud.connection.textContent = warning;
  const label = byId("queueConnection");
  if (!label) return;
  label.classList.toggle("live", status === "Live");
  label.setAttribute("role", "status");
  label.textContent = warning;
  label.title = status;
  label.setAttribute("aria-label", warning || status);
}

function expireIdentity(current) {
  const key = tokenKey(current.code);
  try {
    if (read(key, "sessionStorage") === current.token) sessionStorage.removeItem(key);
    if (webSession(current.code) === current.token) localStorage.removeItem(webSessionPrefix + current.code);
  } catch { /* Session cleanup can fail in private browsing. */ }
  current.token = current.userId = null;
  current.isMod = false;
  invalidateEdits(current);
  revokeManagement(current);
  clearTurnAlert();
  notify("Room access expired. Rejoin to participate.");
}

async function snapshot(current) {
  if (room !== current || current.snapshot || current.ended || closedRoomExpired(current.state)) return;
  const id = current.snapshot = Symbol();
  const token = current.token;
  const profile = profiles.active;
  const valid = () => room === current && current.snapshot === id && current.token === token && profiles.active === profile;
  try {
    const data = await fetchRoom(current, true);
    if (!valid()) return;
    current.freshAt = Date.now();
    if (current.poll) connection(current, "Polling");
    // The service may return a valid public room after a personal 24-hour grant expires.
    if (token && current.userId && data.userId === null) {
      expireIdentity(current);
      applyState(current, data.state, data, true);
      return;
    }
    applyState(current, data.state, data);
  } catch (err) {
    if (!valid()) return;
    if ([404, 410].includes(err.status)) {
      current.ended = true;
      disconnect(current);
      remember({ code: current.code });
      invalidateEdits(current);
      clearTurnAlert();
      closeHud(current);
      byId("queueDialog").close();
      byId("queueView").replaceChildren(div("panel loading", "This room has expired or closed.",
        button("Back to lobby", () => navigate(null))));
    } else if (err.status === 401 || err.status === 403) {
      expireIdentity(current);
      renderEdits(current);
    } else if (current.poll) connection(current, "Reconnecting");
  } finally {
    if (current.snapshot === id) current.snapshot = null;
  }
}

function recoverRoom() {
  if (!room?.state || room.ended || closedRoomExpired(room.state)) return;
  syncClock();
  if (room.status !== "Live" || Date.now() - room.freshAt > 60000) {
    disconnect(room, true);
    connection(room, "Reconnecting");
    connect(room);
  }
  snapshot(room);
}

function connect(current) {
  if (room !== current || current.ended || current.socket || closedRoomExpired(current.state)) return;
  clearTimeout(current.retry);
  const retry = () => {
    if (room !== current || current.ended || (socket && current.socket !== socket)) return;
    disconnect(current, true);
    if (!current.poll) {
      connection(current, "Reconnecting");
      current.poll = setInterval(() => snapshot(current), 12000);
      snapshot(current);
    }
    const delay = Math.min(30000, 1000 * 2 ** current.retries++);
    current.retry = setTimeout(() => connect(current), delay);
  };
  let socket;
  try {
    socket = current.socket = new WebSocket(`${api.replace(/^http/, "ws")}/rooms/${current.code}/ws`);
  } catch { return retry(); }
  current.handshake = setTimeout(retry, 10000);
  socket.onopen = () => {
    if (current.socket !== socket) return;
    let lastSeen = Date.now();
    current.ping = setInterval(() => {
      if (Date.now() - lastSeen > 60000) return retry();
      if (socket.readyState === WebSocket.OPEN) socket.send("ping");
    }, 25000);
    socket.onmessage = event => {
      if (current.socket !== socket) return;
      lastSeen = current.freshAt = Date.now();
      const update = json(event.data);
      if (update?.type !== "state" || !update.state) return;
      clearTimeout(current.handshake);
      clearInterval(current.poll);
      current.poll = null;
      current.retries = 0;
      connection(current, "Live");
      applyState(current, update.state);
    };
  };
  socket.onclose = () => { if (current.socket === socket) retry(); };
}

const me = current => current.userId;
const mySpot = current => current.state.spots.find(s => s.occupant && s.occupant.id === me(current));
const myOffer = current => current.state.spots.find(s => s.pendingOffer && s.pendingOffer.user.id === me(current));
const myEntry = current => current.state.queue.find(entry => entry.user.id === me(current));
const spotUsers = spot => [spot.occupant, spot.pendingOffer?.user].filter(Boolean);
const roomUsers = state => [...state.spots.flatMap(spotUsers), ...state.queue.map(q => q.user)];
const displayName = user => user.ign || user.name;
const guest = user => user.id.startsWith("guest_");

export function findAdoptableGuest(state, character, myUserId) {
  if (!state || state.status !== "active" || !character?.verified || !character.ign) return null;
  if (character.world !== state.world || !myUserId || guest({ id: myUserId })) return null;
  const users = roomUsers(state);
  if (users.some(u => u.id === myUserId)) return null;
  const target = character.ign.toLowerCase();
  return users.find(u => guest(u) && displayName(u).toLowerCase() === target) || null;
}

function maybeAdoptGuest(current) {
  const { state } = current;
  const profile = profiles.active;
  if (!state || current.joining || !profile?.verifiedToken) return;
  if (current.adoptingRev === state.revision) return;
  const claimant = me(current) || getWebClientId();
  if (!findAdoptableGuest(state, profile, claimant)) return;
  current.adoptingRev = state.revision;
  return action(current, "adopt_guest").catch(err => {
    if (room !== current || err.status === 404 || /already[ _-]claimed/i.test([err.code, err.reason, err.message].join(" "))) return;
    notify(`Couldn’t claim your guest spot. ${err.message}`);
  });
}

function profileChanged(current) {
  // A grant based on the previous character must not survive a failed refresh.
  if (!current.managerOnly && !current.isMod && (!current.userId || current.userId !== current.state.leaderId)) revokeManagement(current);
  refreshPermissions(current);
  renderEdits(current);
}

function revokeManagement(current) {
  current.canManage = current.managerOnly = current.managerDiscord = false;
  clearManagerControls(current);
}

function clearManagerControls(current) {
  if (current.hud) current.hud.join = null;
  clearExpiredOffers(current);
  current.leaderClaimNotification?.close();
  current.leaderClaimNotification = null;
  clearTimeout(current.pinTimer);
  current.pinTimer = current.movingPin = null;
  current.spotChanges = [];
}

function sameLeader(a, b) {
  return a.leaderId === b.leaderId && a.leader?.ign === b.leader?.ign && a.leader?.verified === b.leader?.verified &&
    Boolean(a.leaderIsIgnPlaceholder) === Boolean(b.leaderIsIgnPlaceholder);
}

function terminalRoomError(err) {
  return err.status === 404 || err.status === 410 || ([401, 403].includes(err.status) && err.canManage === false);
}

// A permission lookup or an earlier POST can fail while the first edit is still in flight.
// Detach that batch so its eventual response cannot dequeue a new edit or restore a stale grant.
function invalidateEdits(current) {
  if (current.pendingEdits?.length) current.pendingEdits = [];
}

async function refreshPermissions(current, retry = true) {
  if (!current.code || closedRoomExpired(current.state)) return;
  const requestId = Symbol();
  current.permissionRequest = requestId;
  try {
    const data = await fetchRoom(current, true);
    if (room !== current || current.permissionRequest !== requestId ||
      data.state.roomId !== current.state.roomId) return;
    // An unrelated socket update can advance the room while the viewer's grant is in flight.
    const stale = data.state.revision < current.state.revision;
    if (stale && (!sameLeader(data.state, current.state) || data.state.managerVersion !== current.state.managerVersion)) {
      if (retry) return refreshPermissions(current, false);
      return;
    }
    applyState(current, stale ? current.serverState ?? current.state : data.state, data);
  } catch (err) {
    if (room === current && current.permissionRequest === requestId && (err.canManage === false || terminalRoomError(err))) {
      current.permissionRequest = null;
      if (terminalRoomError(err)) invalidateEdits(current);
      if (err.status === 404 || err.status === 410) {
        closeHud(current);
        forgetRoomSession(current.code);
      }
      revokeManagement(current);
      renderEdits(current);
    }
  }
}

function applyState(current, state, response, identityChanged = false, settled = false) {
  // A detached room still needs authoritative snapshots to validate its remaining writes.
  if (current.ended || (room !== current && !settled)) return;
  const previous = current.serverState ?? current.state;
  if (previous && previous.roomId !== state.roomId) {
    if (current.pendingEdits) current.pendingEdits.length = 0;
    if (room === current) openRoom({ code: current.code });
    return;
  }
  // A socket echo can arrive before the signed join or adoption response.
  // Refresh controls for the new identity without replaying older room data.
  const profile = profiles.active;
  const refreshIdentity = identityChanged && response && previous?.revision > state.revision &&
    profile?.verifiedToken && profile.world === state.world;
  if (previous && previous.revision >= state.revision) {
    if (previous.revision > state.revision) response = null;
    if (!identityChanged && response?.canManage == null) {
      if (settled) renderEdits(current);
      return;
    }
    state = previous;
  }
  current.serverState = current.state = state;
  const wasManager = current.canManage;
  const leaderChanged = previous && !sameLeader(previous, state);
  const rotated = previous && previous.managerVersion !== state.managerVersion;
  if (rotated || state.status !== "active" || (!previous && managerSession(current.code))) {
    // A reconnecting tab may have just redeemed a newer code before the socket caught up.
    if (state.status !== "active" || managerSession(current.code)?.version !== state.managerVersion) {
      removeStored(managerKey(current.code), "sessionStorage");
    }
    if (room === current && (current.managerOnly || byId("queueDialog")?.querySelector(".manager-code"))) {
      byId("queueDialog")?.close();
    }
    if (current.managerOnly) {
      invalidateEdits(current);
      revokeManagement(current);
    }
  }
  if (response || identityChanged || !previous || leaderChanged) {
    if (response?.canManage != null) {
      current.managerOnly = Boolean(response.managerOnly);
      current.managerDiscord = Boolean(response.managerDiscord);
    }

    current.permissionRequest = null;
    // Retain an existing verified Leader grant only while the latest roster still matches.
    current.canManage = response?.canManage ?? Boolean(current.isMod ||
      (current.managerOnly && !rotated && state.status === "active" && state.managerVersion) ||
      (current.userId && current.userId === state.leaderId) ||
      (refreshIdentity && current.canManage && matchesCurrentLeader(state, profile)));
  }
  const id = me(current);
  if (!id || state.status !== "active" || myEntry(current) || myOffer(current) ||
      (previous && newSeat(previous, state, id))) {
    current.missedSpot = null;
  } else if (previous && state.revision === previous.revision + 1) {
    const prior = previous.spots.find(s => s.pendingOffer?.user.id === id);
    if (prior && Number.isFinite(prior.pendingOffer.expiresAt) && state.updatedAt >= prior.pendingOffer.expiresAt &&
        state.spots[prior.index]?.label === prior.label) {
      current.missedSpot = prior.index;
    }
  }
  // Never carry a previous Any selection into a new join.
  if (myEntry(current) && current.selected?.length === 0) current.selected = null;
  if (myEntry(current) || myOffer(current) || state.status !== "active") delete current.startDraft;
  const expired = closedRoomExpired(state);
  if (expired) current.canManage = false;
  if (!current.canManage || state.status !== "active") clearManagerControls(current);
  if (room !== current) return renderEdits(current);
  if (refreshIdentity || (!response && leaderChanged && (!current.userId || profile?.verifiedToken))) {
    refreshPermissions(current);
  }
  if (Array.isArray(current.selected)) {
    const hadSpecific = current.selected.length > 0;
    current.selected = current.selected.filter(i => i < state.spots.length);
    if (hadSpecific && !current.selected.length) current.selected = null;
  }
  if (state.status !== "active") {
    invalidateEdits(current);
    closeHud(current);
    // Keep listening for another manager reopening this map.
    if (expired) disconnect(current);
    mapObserver?.disconnect();
    byId("queueDialog").close();
  } else {
    if (previous?.status === "closed") connect(current);
    if (state.discordLinked && byId("queueDialog").querySelector(".sync-command")) byId("queueDialog").close();
  }
  const activeManager = state.status === "active" && current.canManage;
  if (activeManager && (!wasManager || previous?.status === "closed")) observeLeaderHud(current);
  if (state !== previous) {
    const chimed = activeManager && wasManager && previous?.status === "active" && updateLeaderAlerts(current, previous);
    // The service removes the queue entry when it issues an offer.
    if (!myOffer(current)) current.offerPrefs = null;
    else current.offerPrefs ??= previous?.queue.find(entry => entry.user.id === me(current))?.preferredSpots;
    if (current.otherOpen && (myEntry(current) || myOffer(current) ||
      previous?.spots.find(s => s.occupant?.id === me(current))?.index !== mySpot(current)?.index)) {
      current.otherOpen = false;
      current.otherPrefs = null;
    }
    updateTurnAlert(current, previous, chimed);
    remember(current);
  }
  // A permission-only refresh must not race an explicit join after verification.
  if (state !== previous || identityChanged) maybeAdoptGuest(current);
  renderEdits(current);
}

async function action(current, action, fields = {}, optimistic = false, validate) {
  const batch = optimistic && current.pendingEdits;
  if (!optimistic) {
    const owner = activeCharacterKey();
    // An offer, leadership transfer or layout change may depend on a pending move or removal.
    while (room === current && current.pendingEdits?.length) {
      if (!await current.editDrain || owner !== activeCharacterKey()) {
        if (validate && room === current) notify(roomChanged);
        return false;
      }
    }
    if (room !== current) return false;
    if (action === "reopen") {
      if (current.state.status !== "closed" || !current.canManage) return false;
    } else if (current.state.status !== "active") return false;
    if (validate && !validate()) {
      notify(roomChanged);
      return false;
    }
    // Recheck personal actions after pending edits drain, then preview them against that snapshot.
    if (validate && (action === "claim" || action === "leave")) {
      return optimisticRun(current, action, fields);
    }
  }
  if (action === "join") {
    if (current.joining) return false;
    current.joining = true;
  }
  const actingProfile = profiles.active;
  const entering = isRoomEntry(action);
  const savedSession = entering && read(webSessionPrefix + current.code);
  let data;
  try {
    const player = actor(current.state.world);
    if (action === "move_to_queue" && !fields.preferredSpots) {
      // The service keeps the waiter's rank but takes preferences from this request.
      const entry = (current.serverState ?? current.state).queue.find(q => q.user.id === fields.targetUserId);
      if (entry?.preferredSpots?.length && !entry.anyOtherSpot) fields = { ...fields, preferredSpots: entry.preferredSpots };
    }
    data = await request(`/rooms/${current.code}/action`, { action, actor: player, ...fields },
      current.token, undefined, player.verifiedToken);
    if (action === "join") globalThis.dispatchEvent?.(new Event("ml:join"));
    if (action === "request_cover") globalThis.dispatchEvent?.(new Event("ml:cover"));
  } catch (err) {
    // A missing guest is a normal adoption race, not a missing room.
    const gone = err.status === 410 || (err.status === 404 && action !== "adopt_guest");
    if (room === current && (gone || (sameCredentials(actingProfile) && err.canManage === false))) {
      current.permissionRequest = null;
      revokeManagement(current);
      if (gone) {
        closeHud(current);
        if (current.state.status === "closed") disconnect(current);
      }
      if (gone || current.state.status === "closed") forgetRoomSession(current.code);
      if (!optimistic) {
        if (terminalRoomError(err)) invalidateEdits(current);
        renderEdits(current);
      }
    }
    throw err;
  } finally {
    if (action === "join") current.joining = false;
    if (batch) batch.shift();
  }
  if (batch && batch !== current.pendingEdits) return applyState(current, data.state);
  if (entering && current.state.status !== "active") return;
  if (entering && (data.state.status !== "active" || data.state.roomId !== current.state.roomId)) {
    return applyState(current, data.state);
  }
  // Keep this tab's signed identity without replacing a newer login saved by another tab.
  const persist = !entering || savedSession === read(webSessionPrefix + current.code);
  if (room !== current) {
    if (optimistic) return applyState(current, data.state, data, false, true);
    if (!entering || !data.sessionToken || !persist || !recents().some(r => r.code === current.code && r.status === "active")) return;
    if (room?.code !== current.code || !room.state) return saveRoomSession(current.code, data.sessionToken);
    // A reopened view can use the same response, but only for the same unsigned, active room.
    if (room.token || room.state.status !== "active" || room.state.roomId !== data.state.roomId) return;
    current = room;
  }
  const previousId = current.userId;
  const previousMod = current.isMod;
  // A verified manager action alone does not establish a participant session.
  if (current.userId || data.sessionToken || data.leaderToken) updateRoomSession(current, data, action, persist);
  const changed = previousId !== current.userId || previousMod !== current.isMod;
  const sameActor = sameCredentials(actingProfile);
  applyState(current, data.state, sameActor ? data : null, changed, optimistic);
  if (!sameActor && room === current) refreshPermissions(current);
  return true;
}

const roomChanged = "The room changed. Check the roster and try again.";

const { renderEdits, optimisticRun } = createOptimisticEngine({
  getRoom: () => room,
  // Late-bound so each call reaches the current binding.
  action: (...args) => action(...args),
  renderHud: current => renderHud(current),
  renderRoom: current => renderRoom(current),
  notify: message => notify(message),
  me, myOffer, activeCharacterKey, terminalRoomError, roomChanged,
});

function run(current, name, fields, expectedOccupantId, expectedFromSpot = null) {
  if (instantActions.has(name)) {
    return optimisticRun(current, name, fields, expectedOccupantId, expectedFromSpot);
  }
  return runAction(current, name, fields);
}

function runAction(current, name, fields, validate) {
  return action(current, name, fields, false, validate).catch(err => {
    if (room !== current) return false;
    notify(err.message);
    if (err.status === 409 && (name === "claim_leader" || name === "cancel_leader_claim")) refreshPermissions(current);
    return false;
  });
}

function submitAction(current, name, fields, validate) {
  if (!instantActions.has(name)) return action(current, name, fields, false, validate);
  byId("queueDialog").close();
  return optimisticRun(current, name, fields);
}

function confirmAction(current, title, description, name, fields, validate) {
  const form = modal(title, el("p", "", description));
  submit(form, title, () => {
    if (validate && !validate()) throw new Error(roomChanged);
    return submitAction(current, name, fields, validate);
  });
}

function editChannel(current) {
  const ch = channelInput(current.state.ch);
  const form = modal("Edit Channel", field("Channel · 1–40", ch));
  submit(form, "Save Channel", () => submitAction(current, "edit_ch", { newCh: channelNumber(ch.value) }));
}

function recentAddCandidates(state, awayOnly = false) {
  const active = new Set();
  for (const s of state.spots || []) {
    if (s.occupant) active.add(displayName(s.occupant).toLowerCase());
    if (s.pendingOffer?.user) active.add(displayName(s.pendingOffer.user).toLowerCase());
  }
  for (const q of state.queue || []) {
    if (q.user) active.add(displayName(q.user).toLowerCase());
  }
  const seen = new Set();
  const away = [];
  const inRoom = [];
  const push = (rawIgn, photoUrl = null) => {
    const ign = String(rawIgn || "").trim();
    const key = ign.toLowerCase();
    if (!validIgn.test(ign) || seen.has(key)) return;
    seen.add(key);
    const entry = { ign, maplePhotoUrl: photoUrl || null };
    (active.has(key) ? inRoom : away).push(entry);
  };
  for (const user of state.recentPlayers || []) {
    push(user?.ign || user?.name, user?.maplePhotoUrl);
  }
  const history = state.spotHistory || [];
  for (let i = history.length - 1; i >= 0; i--) {
    push(history[i]?.ign, history[i]?.maplePhotoUrl);
  }
  return awayOnly ? away : [...away, ...inRoom];
}

function replacementOutcome(state, user) {
  const name = displayName(user);
  if (state.queue.some(q => q.user.id === user.id)) return `${name} keeps their place on the waitlist.`;
  if (state.spots.some(s => s.pendingOffer?.user.id === user.id)) return `${name} keeps their pending offer.`;
  return `${name} leaves the party.`;
}

function addGuest(current, initial = "", spotIndex = null, preferredSpots = null, replacing = null) {
  const { spots, world } = current.state;
  const name = ignInput(initial);
  const recent = recentAddCandidates(current.state, Boolean(replacing));
  const stillSeated = () => current.canManage && current.state.spots[spotIndex]?.occupant?.id === replacing.id &&
    !current.state.spots[spotIndex].pendingOffer;
  if (replacing && !stillSeated()) {
    byId("queueDialog").close();
    return notify(roomChanged);
  }
  const ignExtras = [];
  if (recent.length) {
    const listId = "recentIgnList";
    name.setAttribute("list", listId);
    const datalist = el("datalist");
    datalist.id = listId;
    for (const candidate of recent) {
      const opt = el("option");
      opt.value = candidate.ign;
      datalist.append(opt);
    }
    const picker = div("recent-igns");
    picker.setAttribute("role", "group");
    picker.setAttribute("aria-label", "Recent players");
    const pills = [];
    const syncSelected = () => {
      const val = name.value.trim().toLowerCase();
      for (const pill of pills) {
        pill.setAttribute("aria-pressed", String(pill.dataset.ign.toLowerCase() === val));
      }
    };
    for (const candidate of recent) {
      const pill = button("", () => {
        name.value = candidate.ign;
        syncSelected();
        name.focus();
      }, "bare recent-ign");
      pill.dataset.ign = candidate.ign;
      pill.setAttribute("aria-pressed", "false");
      if (candidate.maplePhotoUrl) {
        const img = el("img", "recent-avatar");
        img.loading = "lazy";
        img.src = candidate.maplePhotoUrl;
        img.alt = "";
        pill.append(img);
      }
      pill.append(span("", candidate.ign));
      pills.push(pill);
      picker.append(pill);
    }
    name.oninput = syncSelected;
    syncSelected();
    ignExtras.push(datalist, div("recent-picker", span("recent-label", `Recent players · ${recent.length}`), picker));
  }
  const placement = [];
  let destination;
  const guestStart = startTimeField("When can they start? (optional)");
  if (!replacing) {
    destination = select([["queue", "Queue"], ...spots.filter(isOpen).map(s => [s.index, `${s.index + 1} · ${s.label}`])], spotIndex ?? "queue");
    const prefs = div("stack", "Spot preference", preferences(spots, preferredSpots, value => { preferredSpots = value; }, null, true));
    destination.onchange = () => {
      prefs.hidden = guestStart.node.hidden = destination.value !== "queue";
      guestStart.input.disabled = prefs.hidden;
    };
    destination.onchange();
    placement.push(field("Add to", destination), prefs, guestStart.node);
  }
  const duration = select([
    ["", "Not sure"],
    ...trainDurationPresets.map(minutes => [minutes, formatTrainDuration(minutes).slice(1)]),
    ["custom", "Custom…"],
  ], "");
  const custom = input("", { type: "text", required: false, maxLength: 32, placeholder: "e.g. 1h 30m, 2.5h, or 45m" });
  const customField = field("Custom duration", custom);
  customField.hidden = true;
  duration.onchange = () => {
    customField.hidden = duration.value !== "custom";
    if (!customField.hidden) custom.focus();
  };
  const form = modal(replacing ? `Replace ${displayName(replacing)}` : "Add Player",
    replacing && el("p", "", `The new player takes ${spots[spotIndex].label}. ${replacementOutcome(current.state, replacing)}`),
    field(`ClassicRank IGN · ${world}`, name), ...ignExtras, ...placement,
    field("Training duration (optional)", duration), customField,
    el("p", "meta", "The timer starts when the player gets a spot."));
  submit(form, replacing ? "Look Up & Replace" : "Look Up & Add", async () => {
    const ign = name.value.trim();
    if (!validIgn.test(ign)) throw new Error("IGN must be 2–13 letters or numbers.");
    if (replacing && !stillSeated()) throw new Error(roomChanged);
    if (destination?.value === "queue" && !preferredSpots) throw new Error("Choose a platform or Any.");
    if (destination?.value === "queue") guestStart.read(); // Validate before lookup.
    const trainMinutes = parseEtaInput(duration.value === "custom" ? custom.value : duration.value);
    if (duration.value && !trainMinutes) throw new Error("Enter a training duration from 1m to 12h, or choose Not sure.");
    let character;
    try {
      const res = await lookup(ign, world);
      if (res?.character?.ign) character = res.character;
    } catch { /* Unindexed characters can still be added by IGN. */ }
    if (!form.isConnected || !byId("queueDialog").open) return;
    if (name.value.trim() !== ign) throw new Error("The IGN changed. Please try again.");
    const availableAt = destination?.value === "queue" ? guestStart.read() : null;
    const fields = {
      ...(availableAt ? { availableAt } : {}),
      ...(trainMinutes ? { trainMinutes } : {}),
      guest: {
        ign: character?.ign || ign,
        maplePhotoUrl: character?.photoUrl ?? null,
        ...(Number.isInteger(character?.level) && character.level > 0 ? { level: character.level } : {}),
      },
      ...(replacing ? { spotIndex, expectedOccupantId: replacing.id }
        : destination.value === "queue" ? { spotIndex: null, preferredSpots } : { spotIndex: Number(destination.value) }),
    };
    if (replacing && !character) {
      if (!stillSeated()) throw new Error(roomChanged);
      confirmAction(current, `Replace with ${ign}`,
        `Couldn’t look up ${ign} in ${world} on ClassicRank. Replace ${displayName(replacing)} on ${spots[spotIndex].label} using the typed IGN anyway?`,
        "replace_guest", fields, stillSeated);
      return false;
    }
    const sent = await action(current, replacing ? "replace_guest" : "add_guest", fields, false, replacing ? stillSeated : undefined);
    if (sent === false) throw new Error(roomChanged);
  });
  if (replacing) name.focus();
}

function placementRow(current, spot) {
  const { index, label, occupant, pendingOffer } = spot;
  const platform = div("move-target", el("strong", "", label), monsterIcons(current.state.mapSlug, spot, false));
  const portrait = occupant && avatar(occupant, current.state.world);
  if (portrait) portrait.setAttribute("aria-hidden", "true");
  const status = occupant
    ? div("move-occupant", portrait, span("", displayName(occupant)))
    : span(pendingOffer ? "meta" : "meta available", pendingOffer ? "Reserved" : "Open");
  return div(`move-spot color-${index}`, span("num", index + 1), platform, status);
}

function queueTargets(current, user, from) {
  const choices = current.state.spots.filter(s => s !== from);
  if (!choices.length) return null;
  const action = spot => {
    const control = button("Queue", () => {
      byId("queueDialog").close();
      return run(current, "move_to_queue", { targetUserId: user.id, preferredSpots: spot ? [spot.index] : [],
        ...(from ? { keepSeat: true } : { queueOnly: true }) });
    });
    control.setAttribute("aria-label", `Queue for ${spot?.label ?? (from ? "any other platform" : "any platform")}`);
    return control;
  };
  const label = from ? `Keep ${from.label} and queue for` : "Change queued platform";
  const targets = div("queue-targets", div("move-spot any-platform", span("num", "∞"),
    el("strong", "", from ? "Any other platform" : "Any platform"), action(null)));
  for (const spot of choices) {
    const row = placementRow(current, spot);
    row.append(action(spot));
    targets.append(row);
  }
  targets.setAttribute("role", "group");
  targets.setAttribute("aria-label", label);
  return targets;
}

function placementDialog(current, user, from, destinations, extra, seatFirst = false) {
  const portrait = avatar(user, current.state.world);
  portrait.setAttribute("aria-hidden", "true");
  const title = span("move-heading", portrait, span("move-name", span("", `${from ? "Move" : "Place"} ${displayName(user)}`),
    from && spotPill(from.index, `${from.index + 1} · ${from.label}`)));
  const queue = queueTargets(current, user, from);
  const body = div("stack placement-body");
  const showQueue = waiting => {
    queueMode.setAttribute("aria-pressed", String(waiting));
    seatMode.setAttribute("aria-pressed", String(!waiting));
    body.replaceChildren(...(waiting ? [queue, extra] : destinations).filter(Boolean));
  };
  const queueMode = button(from ? "Keep seat & queue" : "Change queue", () => showQueue(true));
  const seatMode = button(from ? "Move or swap" : "Seat now", () => showQueue(false));
  const modes = div("placement-modes", ...(from ? [seatMode, queueMode] : [queueMode, seatMode]));
  modes.setAttribute("role", "group");
  modes.setAttribute("aria-label", "Placement action");
  showQueue(Boolean(queue && !from && !seatFirst));
  const form = modal(title, queue && modes, body);
  form.classList.add("move-player");
  const heading = byId("queueDialog").querySelector("h2");
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

function chooseMove(current, user, expectedFromSpot, extra = null) {
  const targetUserId = user.id;
  const from = current.state.spots[expectedFromSpot] ?? current.state.spots.find(s => s.occupant?.id === targetUserId);
  const options = div("move-spots");
  for (const spot of current.state.spots) {
    if (spot.pendingOffer || spot.occupant?.id === targetUserId) continue;
    const occupant = spot.occupant;
    const name = occupant ? displayName(occupant) : "Open";
    const expectedOccupantId = occupant?.id ?? null;
    const spotIndex = spot.index;
    const row = placementRow(current, spot);
    const controls = div("tools");
    if (!occupant || !from?.pendingOffer) {
      const move = button(occupant ? "Swap" : "Move", () => {
        byId("queueDialog").close();
        run(current, "seat_move", { targetUserId, spotIndex }, expectedOccupantId, expectedFromSpot);
      }, "move-action", occupant ? "swap" : "right");
      move.setAttribute("aria-label", occupant ? `Swap with ${name} on ${spot.label}` : `Move to ${spot.label}`);
      controls.append(move);
    }
    if (occupant && from) {
      const replace = button("Replace", () => {
        const valid = () => current.canManage && current.state.spots[expectedFromSpot]?.occupant?.id === targetUserId &&
          current.state.spots[spotIndex]?.occupant?.id === expectedOccupantId && !current.state.spots[spotIndex].pendingOffer;
        confirmAction(current, `Replace ${name}`,
          `${displayName(user)} moves from ${from.label} to ${spot.label}. ${replacementOutcome(current.state, occupant)} ${from.label} ${from.pendingOffer ? "stays reserved" : "opens up"}.`,
          "seat_replace", { targetUserId, spotIndex, expectedFromSpot, expectedOccupantId }, valid);
      }, "danger");
      replace.setAttribute("aria-label", `Replace ${name} on ${spot.label}`);
      controls.append(replace);
    }
    row.append(controls);
    options.append(row);
  }
  const waitlist = button("Move to waitlist", () => {
    byId("queueDialog").close();
    run(current, "move_to_queue", { targetUserId });
  }, "", "people");
  if (from) waitlist.append(span("move-detail", `Give up ${from.label}`));
  const newPlayer = button(`Replace ${displayName(user)} with a new player`,
    () => addGuest(current, "", expectedFromSpot, null, user), "new-player", "user-plus");
  newPlayer.append(icon("right"));
  newPlayer.disabled = Boolean(from?.pendingOffer);
  const footer = div("move-footer", waitlist);
  if (!current.managerOnly && !matchesCurrentLeader(current.state, user)) {
    footer.append(button("Pass Leader", () => confirmAction(current, "Pass Leader",
      `Make ${displayName(user)} the new leader?`, "pass_leader", { targetUserId }), "", "royal"));
  }
  placementDialog(current, user, from, [newPlayer,
    from?.pendingOffer ? el("p", "meta", "Cancel the pending offer before replacing this player.") : null,
    options.children.length ? options : null, footer], extra);
}

const {
  stopDragAutoScroll, makeDraggable, waiterDropTarget, spotQueueDropZone, spotQueueDropTarget, dropTarget,
} = createDndHandlers({
  getRoom: () => room,
  run, displayName, flushRoomRender, modal, button, submit, roomChanged, availabilityLabel,
});

function updateDuration(item, now) {
  const since = Number(item.dataset.since);
  const duration = now - since < 60000 ? "<1m" : formatTrainDuration(Math.floor((now - since) / 60000)).slice(1);
  item.textContent = `${duration} ${item.dataset.kind}`;
}

function timer(start, waiting = false) {
  const time = span("time");
  if (validTime(start)) {
    time.dataset.since = start;
    time.dataset.kind = waiting ? "waiting" : "seated";
    time.title = `${waiting ? "Queued" : "Seated"} at ${localTime.format(start)}`;
    updateDuration(time, serverNow());
  }
  return time;
}

function updateEta(item, now) {
  const at = Number(item.dataset.leaving);
  const status = etaStatus(at, now);
  const { urgency } = status;
  const label = urgency === "eta-due" ? `Due ${localTime.format(at)} · ${status.label}` : status.label;
  item.textContent = label.replace(" · ", "\n");
  if (item.dataset.spotLabel != null) {
    item.setAttribute("aria-label", `${label} — change or clear leave time for ${item.dataset.spotLabel}`);
  }
  updateUrgency(item, urgency);
}

function updateNextOpening(item, now) {
  const { duration, urgency } = etaCountdown(Number(item.dataset.nextOpening), now);
  const estimate = urgency === "eta-due" ? (duration ? `${duration} overdue` : "due now") : `~${duration}`;
  const prefix = urgency === "eta-due" ? "" : "Next: ";
  item.textContent = `${prefix}${item.dataset.spotLabel} · ${estimate}`;
  updateUrgency(item, urgency);
}

function updateUrgency(item, urgency) {
  item.classList.toggle("eta-soon", urgency === "eta-soon");
  item.classList.toggle("eta-due", urgency === "eta-due");
}

function updateTimers() {
  const now = serverNow();
  for (const item of document.querySelectorAll("#queueHub [data-since]")) {
    updateDuration(item, now);
  }
  for (const item of document.querySelectorAll("#queueHub [data-available-at]")) {
    item.textContent = availabilityLabel(Number(item.dataset.availableAt), now);
    item.dataset.ready = String(Number(item.dataset.availableAt) <= now);
  }
  for (const item of document.querySelectorAll("#queueHub [data-leaving]")) updateEta(item, now);
  for (const item of document.querySelectorAll("#queueHub [data-next-opening]")) updateNextOpening(item, now);
}

function countdown(expiresAt, hud = false) {
  if (expiresAt === null) return "No expiry";
  const seconds = Math.max(0, Math.ceil((expiresAt - serverNow()) / 1000));
  const minutes = Math.floor(seconds / 60);
  if (hud) return `${minutes}m ${seconds % 60}s`;
  const duration = `${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  return seconds ? `expires in ${duration}` : "Offer expired";
}

function offerClock(expiresAt) {
  const clock = span("expires", countdown(expiresAt));
  if (expiresAt !== null) clock.dataset.expires = expiresAt;
  return clock;
}

function levelBadge(user) {
  return Number.isInteger(user?.level) && user.level > 0 ? span("lvl", `Lv.${user.level}`) : null;
}

function player(current, user) {
  const { world, leaderId } = current.state;
  return div("player", avatar(user, world), el("strong", "", displayName(user)), verifiedBadge(user),
    levelBadge(user), user.id === leaderId ? icon("royal") : null);
}

function removeButton(current, user, scope, seated = false) {
  const label = seated ? "Remove from waitlist" : "Remove";
  const hint = scope === "queue" ? `Remove ${displayName(user)} from the waitlist?` + (seated ? " They will keep their current spot." : "")
    : `Remove ${displayName(user)} from this room?`;
  const fields = { targetUserId: user.id };
  if (scope) fields.scope = scope;
  const caption = scope === "queue" ? "Remove from waitlist" : "Remove player";
  const b = button(caption, () => confirmAction(current, label, hint, "remove", fields), "bare danger", "cross");
  b.setAttribute("aria-label", `${caption} · ${displayName(user)}`);
  b.title = label;
  return b;
}

export function roomSyncStatus(state, signedIn) {
  if (state.source === "web") {
    return { label: state.discordLinked ? "Discord · Synced" : "Web Room", viewOnly: false, canSync: !state.discordLinked };
  }
  return { label: signedIn ? "Discord · Connected" : "Discord · Synced", viewOnly: false, canSync: false };
}

const canSelectSpot = current => !mySpot(current) && !myOffer(current) && !otherDevicePlace(current);

// A verified IGN explains a remote place but never grants the session that holds it.
function otherDevicePlace(current) {
  const { state } = current;
  const profile = profiles.active;
  if (!profile?.verified || profile.world !== state.world || mySpot(current) || myOffer(current) || myEntry(current)) return null;
  const ign = profile.ign.toLowerCase();
  const matches = user => user?.verified === true && user.ign?.toLowerCase() === ign;
  const spot = state.spots.find(s => spotUsers(s).some(matches));
  if (spot) return { spot, seated: matches(spot.occupant) };
  const index = state.queue.findIndex(entry => matches(entry.user));
  return index < 0 ? null : { rank: index + 1 };
}

function selectSpot(index) {
  const preference = () => byId("queueView").querySelectorAll(".quick .pref")[index + 1];
  const chip = preference();
  if (chip && chip.getAttribute("aria-pressed") !== "true") {
    chip.click();
    // Changing a waiter's preference can replace the bar synchronously.
    const selected = preference();
    if (selected && selected.parentElement.scrollWidth > selected.parentElement.clientWidth) {
      selected.scrollIntoView({ inline: "nearest", block: "nearest" });
    }
  }
}

function queueButton(current, spot) {
  const add = button("Queue player", () => addGuest(current, "", null, [spot.index]), "bare queue-add", "user-plus");
  add.setAttribute("aria-label", `Queue player for ${spot.label}`);
  add.title = `Add player to ${spot.label} queue`;
  return add;
}

function canEditEta(current, spot) {
  const id = me(current);
  return current.state.status === "active" && spot.occupant &&
    (current.canManage || (id && spot.occupant.id === id));
}

export function parseEtaInput(raw) {
  const text = String(raw ?? "").trim().toLowerCase();
  if (!text) return null;
  if (/^\d+$/.test(text)) {
    const mins = Number(text);
    return mins >= 1 && mins <= 720 ? mins : null;
  }
  const colon = text.match(/^(\d{1,2})\s*:\s*(\d{1,2})$/);
  if (colon) {
    const h = Number(colon[1]), m = Number(colon[2]);
    if (m >= 60) return null;
    const total = h * 60 + m;
    return total >= 1 && total <= 720 ? total : null;
  }
  const hm = text.match(/^(?:(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours))?\s*(?:(\d+)\s*(?:m|min|mins|minute|minutes)?)?$/);
  if (!hm || (!hm[1] && !hm[2])) return null;
  if (!hm[1] && !/(?:m|min|mins|minute|minutes)$/.test(text)) return null;
  if (hm[1] && hm[2] && hm[1].includes(".")) return null;
  const total = Math.round((hm[1] ? Number(hm[1]) * 60 : 0) + (hm[2] ? Number(hm[2]) : 0));
  return total >= 1 && total <= 720 ? total : null;
}

function chooseEta(current, spot) {
  const occupantId = spot.occupant.id;
  function set(minutes) {
    byId("queueDialog").close();
    const latest = current.state.spots.find(s => s.index === spot.index);
    if (latest?.occupant?.id !== occupantId || !canEditEta(current, latest)) {
      return notify("This spot or your access changed. Check the roster and try again.");
    }
    return run(current, "set_eta", { spotIndex: spot.index, minutes, expectedOccupantId: occupantId });
  }
  const presets = [15, 30, 45, 60, 90, 120, 180, 240].map(minutes =>
    button(minutes < 60 ? `${minutes}m` : `${minutes / 60}h`, () => set(minutes)));
  const custom = input("", { type: "text", inputMode: "text", placeholder: "e.g. 1h 30m, 2.5h, or 45m" });
  custom.setAttribute("aria-label", "Custom time (e.g. 1h 30m, 2.5h, or 45m)");
  const errorNote = el("p", "error");
  errorNote.setAttribute("role", "status");
  const go = el("button", "orange", "Set");
  go.type = "submit";
  const form = modal(`Set leave time · ${spot.label}`, player(current, spot.occupant),
    div("eta-presets", ...presets), div("eta-custom", custom, go), errorNote);
  form.onsubmit = event => {
    event.preventDefault();
    const minutes = parseEtaInput(custom.value);
    if (minutes != null) return set(minutes);
    errorNote.textContent = "Enter 1m–12h (e.g. 1h 30m, 2.5h, or 45m).";
  };
  if (spot.leavingAt != null) form.append(button("Clear time", () => set(null), "bare danger"));
}

function leavingEta(current, spot) {
  const editable = canEditEta(current, spot);
  const unset = spot.leavingAt == null;
  if (unset && !editable) return null;
  const item = editable ? button(null, () => chooseEta(current, spot), "eta eta-btn") : span("eta");
  if (editable) item.dataset.key = `spot-eta-${spot.index}`;
  if (unset) {
    item.classList.add("eta-add");
    item.textContent = "+ Set leave time";
    item.title = "Set leave time";
    item.setAttribute("aria-label", `Set leave time for ${spot.label}`);
  } else {
    if (editable) {
      item.dataset.spotLabel = spot.label;
      item.title = `Change or clear leave time for ${spot.label}`;
    }
    item.dataset.leaving = spot.leavingAt;
    updateEta(item);
  }
  return item;
}

function movableRow(current, row, user, choose, expectedFromSpot = null, extra = null) {
  makeDraggable(current, row, extra ? { user, expectedFromSpot, ...extra } : { user, expectedFromSpot });
  row.classList.add("can-move");
  row.onclick = event => {
    if (!row.classList.contains("dragging") && !event.target.closest("button, details")) choose();
  };
}

function manageMenu(key, label, ...items) {
  const details = menu("Manage", ...items);
  details.dataset.key = key;
  details.onfocusout = event => {
    if (event.relatedTarget && !details.contains(event.relatedTarget)) details.open = false;
  };
  details.querySelector("summary").setAttribute("aria-label", `Manage ${label}`);
  return details;
}

function offerControls(current, spot) {
  const { index: spotIndex, occupant, pendingOffer: { user } } = spot;
  // A claim while the confirmation dialog is open must not turn Cancel into Remove.
  const stillOffered = () => sameOffer(current.state.spots[spotIndex], spot);
  const cancel = button("Cancel", () => confirmAction(current, "Cancel Offer",
    `Cancel the offer for ${displayName(user)} on ${spot.label}? They won’t return to the waitlist.`,
    "remove", { targetUserId: user.id, scope: "offer" }, stillOffered), "small danger");
  cancel.setAttribute("aria-label", `Cancel Offer · ${displayName(user)}`);
  const seat = button(occupant ? "Seat" : "Seat Now", () => {
    if (!stillOffered()) return notify(roomChanged);
    // A seated recipient must claim the handoff. seat_move would swap the outgoing player into their place.
    if (current.state.spots.some(s => s.occupant?.id === user.id)) {
      return runAction(current, "claim", { spotIndex }, () => current.canManage && stillOffered());
    }
    return run(current, "seat_move", { spotIndex, targetUserId: user.id }, occupant?.id ?? null);
  }, "small");
  if (occupant) {
    seat.setAttribute("aria-label", `Seat ${displayName(user)} at ${spot.label}`);
    seat.title = `Replace ${displayName(occupant)} with ${displayName(user)}`;
  }
  return div("tools", seat, cancel);
}

const monsterNames = {
  echopus: "Echopus", duskmander: "Duskmander", sporewood: "Sporewood", myewood: "Myewood",
  fairy: "Fairy", jr_necki: "Jr. Necki", curse_eye: "Curse Eye", jr_boogie: "Jr. Boogie",
  lupin: "Lupin", dark_golem: "Dark Stone Golem", red_drake: "Red Drake",
  copper_drake: "Copper Drake", fire_boar: "Fire Boar", rotten_cap: "Rotten Mushroom",
};

function monsterIcons(slug, spot, interactive = true) {
  const keys = platformMonsters(slug, spot);
  if (!keys.length) return null;
  const sprite = (key, size) => Object.assign(el("img"), {
    src: `/monsters/${key}.svg`, alt: "", width: size, height: size, draggable: false,
  });
  const icons = interactive ? button(null, () => {
    modal(`Monsters · ${spot.label}`, ...keys.map(key => div("line", sprite(key, 40), monsterNames[key])));
  }, "spot-monsters") : span("spot-monsters");
  if (!interactive) icons.setAttribute("role", "img");
  icons.append(...keys.map(key => sprite(key, 22)));
  icons.title = keys.map(key => monsterNames[key]).join(", ");
  icons.setAttribute("aria-label", `Monsters on ${spot.label}: ${icons.title}`);
  return icons;
}

function spotCard(current, spot) {
  const { index: spotIndex, occupant, pendingOffer } = spot;
  const label = div("spot-label", div("kind", span("num", spotIndex + 1), spot.label),
    monsterIcons(current.state.mapSlug, spot));
  const card = div(`spot color-${spotIndex}`, label);
  card.id = `queueSpot${spotIndex}`;
  card.dataset.key = card.id;
  card.tabIndex = -1;
  if (occupant) {
    card.append(div("seat-info", player(current, occupant),
      div("seat-times", leavingEta(current, spot), timer(spot.seatedAt))));
    if (current.canManage) {
      movableRow(current, card, occupant, () => chooseMove(current, occupant, spotIndex), spotIndex);
      card.title = "Drag to move or swap, or click to move, swap or replace";
    }
  } else if (pendingOffer) {
    const { user, expiresAt } = pendingOffer;
    card.classList.add("pending");
    card.append(div("offered", span("offer-label", "Offered to"), player(current, user), offerClock(expiresAt)));
    if (current.canManage) card.append(offerControls(current, spot));
  } else {
    card.classList.add("open");
    card.append(span("open-status", span("dot"), "Open"));
  }
  return card;
}

const spotPill = (index, label) => span(`pill color-${index}`, label);

function waiterActions(current, user, spot, inDialog = false, choose = null) {
  const tools = div("tools");
  const from = current.state.spots.find(s => s.occupant?.id === user.id);
  if (!spot.pendingOffer) {
    for (const [action, label] of [["fill", "Offer"], ["seat_move", "Seat now"]]) {
      if (action === "seat_move" && spot.occupant) continue;
      if (action === "fill" && guest(user) && !spot.occupant && !from) continue;
      const later = current.state.queue.find(q => q.user.id === user.id)?.availableAt > serverNow();
      const caption = later ? (action === "fill" ? "Offer early" : "Seat early") : label;
      const control = button(caption, () => {
        if (inDialog) byId("queueDialog").close();
        run(current, action, { spotIndex: spot.index, targetUserId: user.id, ...(later ? { allowEarly: true } : {}) }, null, from?.index);
      }, action === "fill" && !later ? "small offer" : "small");
      control.setAttribute("aria-label", action === "fill"
        ? `Offer${later ? " early" : ""} ${spot.label} to ${displayName(user)}` : `Seat${later ? " early" : ""} ${displayName(user)} at ${spot.label}`);
      tools.append(control);
    }
  }
  // A waiter may also gain a seat while the confirmation is open.
  if (!inDialog) tools.append(manageMenu(`wait-menu-${spot.index}-${user.id}`, displayName(user),
    button("Move or reorder", choose, "bare", "swap"), removeButton(current, user, "queue", Boolean(from))));
  return tools;
}

// Interpret a wall-clock choice on the viewer's device, then share only the instant.
export function nextStartTime(value, now = serverNow()) {
  if (!value) return null;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new Error("Choose a valid local time.");
  const [hour, minute] = value.split(":").map(Number);
  const local = new Date(now);
  const currentMinute = local.getHours() * 60 + local.getMinutes();
  const desired = hour * 60 + minute;
  if (desired === currentMinute) return null;
  // Search real minutes so the second occurrence of a repeated hour remains selectable.
  // Stop at the intended day boundary rather than silently rolling a missing hour forward.
  const today = local.toDateString();
  for (let time = Math.floor(now / 60000) * 60000 + 60000; time <= now + 25 * 3600000; time += 60000) {
    local.setTime(time);
    if (desired > currentMinute && local.toDateString() !== today) break;
    if (local.getHours() === hour && local.getMinutes() === minute) return time;
  }
  throw new Error("That local time doesn’t exist on this date. Choose another time.");
}

function availabilityLabel(at, now = serverNow()) {
  if (at <= now) return "Ready now";
  const tomorrow = new Date(at).toDateString() !== new Date(now).toDateString();
  return `Starts ${localTime.format(at)}${tomorrow ? " tomorrow" : ""}`;
}

function startTimeField(label, initial) {
  const clock = input("", { type: "time", required: false });
  if (initial > serverNow()) {
    const date = new Date(initial);
    clock.value = [date.getHours(), date.getMinutes()].map(n => String(n).padStart(2, "0")).join(":");
  }
  const hint = span("meta");
  // Keep the chosen date if the minute rolls over while the dialog is open.
  let selectedAt = serverNow();
  const read = () => {
    const at = initial > selectedAt ? initial : nextStartTime(clock.value, selectedAt);
    return at > serverNow() ? at : null;
  };
  const updateHint = () => {
    try {
      const at = read();
      hint.textContent = at ? `${availabilityLabel(at)} · your local time` : "Your local time · leave blank if ready now";
    } catch (err) { hint.textContent = err.message; }
  };
  clock.oninput = () => {
    initial = null;
    selectedAt = serverNow();
    updateHint();
  };
  updateHint();
  return { node: div("start-field", field(label, clock), hint), input: clock, read };
}

function joinStart(current) {
  return current.startDraft > serverNow() ? { availableAt: current.startDraft } : {};
}

function startTimeButton(current, waiting, forGuest = false) {
  const at = waiting ? waiting.availableAt : current.startDraft;
  const control = button(at ? availabilityLabel(at) : "Start time", () => {
    const dialog = byId("queueDialog");
    const save = availableAt => {
      dialog.close();
      if (room !== current || current.state.status !== "active") return;
      if (!waiting) {
        if (myEntry(current) || myOffer(current)) return notify(roomChanged);
        current.startDraft = availableAt;
        return renderRoom(current);
      }
      const targetUserId = waiting.user.id;
      const latest = current.state.queue.find(q => q.user.id === targetUserId);
      if (latest?.joinedAt !== waiting.joinedAt || (forGuest ? !current.canManage : me(current) !== targetUserId)) {
        return notify(roomChanged);
      }
      return forGuest ? run(current, "set_guest_train", { targetUserId, availableAt })
        : run(current, "set_pref", { availableAt });
    };
    const clock = startTimeField("Or choose a time", at);
    const form = modal(forGuest ? `Start time for ${displayName(waiting.user)}` : "When can you start?",
      el("p", "meta", forGuest ? "They keep their rank. Offer Next skips them until this time." :
        "Keep your rank. Offer Next skips you until this time. The leader can still offer you a spot directly."),
      div("eta-presets train-presets", ...[5, 10, 15, 30, 60, 120].map(minutes =>
        button(`In ${formatTrainDuration(minutes).slice(1)}`, () => save(Math.round(serverNow() + minutes * 60000))))),
      clock.node);
    submit(form, "Save start time", () => save(clock.read()));
    if (at) form.append(button("Clear start time", () => save(null), "bare"));
  }, forGuest ? "pill start-pill" : "small start-btn");
  control.setAttribute("aria-label", forGuest ? `Start time for ${displayName(waiting.user)}` : "Start time");
  control.title = "When can you start? (optional)";
  if (at) {
    control.dataset.availableAt = at;
    control.dataset.ready = String(at <= serverNow());
  }
  return control;
}

const trainDurationPresets = [30, 60, 90, 120, 180, 240];

function formatTrainDuration(minutes) {
  if (!Number.isFinite(minutes) || minutes <= 0) return "";
  const total = Math.max(1, Math.round(minutes));
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  if (hours === 0) return `~${mins}m`;
  return mins === 0 ? `~${hours}h` : `~${hours}h ${mins}m`;
}

function chooseTrainDuration(current, guestEntry = null) {
  const entry = guestEntry || myEntry(current);
  if (room !== current || current.state.status !== "active" || !entry) return;
  const dialog = byId("queueDialog");
  if (!dialog) return;
  function set(minutes) {
    dialog.close();
    if (room !== current || current.state.status !== "active") return;
    if (guestEntry) {
      const targetUserId = guestEntry.user.id;
      const latest = current.state.queue.find(q => q.user.id === targetUserId);
      if (!current.canManage || !latest || latest.joinedAt !== guestEntry.joinedAt) return notify(roomChanged);
      return run(current, "set_guest_train", { targetUserId, trainMinutes: minutes });
    }
    if (!myEntry(current) && !myOffer(current)) return;
    return run(current, "set_pref", { trainMinutes: minutes });
  }
  const presets = trainDurationPresets.map(minutes =>
    button(formatTrainDuration(minutes), () => set(minutes)));
  const custom = input("", { type: "text", inputMode: "text", placeholder: "e.g. 1h 30m, 2.5h, or 45m" });
  custom.setAttribute("aria-label", "Custom training time (e.g. 1h 30m, 2.5h, or 45m)");
  const errorNote = el("p", "error");
  errorNote.setAttribute("role", "status");
  const go = el("button", "orange", "Set");
  go.type = "submit";
  const form = modal(
    guestEntry ? `Training duration for ${displayName(entry.user)}` : "How long do you want to train?",
    el("p", "meta", guestEntry ? "The timer starts when the player gets a spot." : "Optional — auto-fills your leaving timer once seated."),
    div("eta-presets train-presets", ...presets),
    div("eta-custom", custom, go),
    errorNote,
  );
  form.onsubmit = event => {
    event.preventDefault();
    const minutes = parseEtaInput(custom.value);
    if (minutes != null) return set(minutes);
    errorNote.textContent = "Enter 1m–12h (e.g. 1h 30m, 2.5h, or 45m).";
  };
  if (entry.trainMinutes) {
    form.append(button("Clear time", () => set(null), "bare danger"));
  } else {
    form.append(button("Skip / Not sure", () => dialog.close(), "bare"));
  }
}

function trainDurationButton(current, waiting) {
  if (!waiting) return null;
  const label = waiting.trainMinutes ? `⏰ ${formatTrainDuration(waiting.trainMinutes)}` : "Duration";
  const btn = button(label, () => chooseTrainDuration(current), "small train-btn");
  btn.title = waiting.trainMinutes ? "Change or clear your planned training time" : "Set how long you plan to train (optional)";
  return btn;
}

function waiterReorderRow(current, spot, user) {
  const list = spotQueue(current.state.queue, spot.index);
  const idx = list.findIndex(q => q.user.id === user.id);
  if (idx === -1 || list.length < 2) return null;
  const controls = [];
  if (idx > 0) {
    controls.push(button("↑ Move up", () => {
      byId("queueDialog").close();
      run(current, "reorder_queue", {
        targetUserId: user.id,
        anchorUserId: list[idx - 1].user.id,
        position: "before",
      });
    }, "small"));
  }
  if (idx < list.length - 1) {
    controls.push(button("↓ Move down", () => {
      byId("queueDialog").close();
      run(current, "reorder_queue", {
        targetUserId: user.id,
        anchorUserId: list[idx + 1].user.id,
        position: "after",
      });
    }, "small"));
  }
  return controls.length ? div("line", span("meta", `Queue order (${spot.label})`), div("prefs", ...controls)) : null;
}

function choosePlacement(current, spot, entry, seatFirst = false) {
  const { user } = entry;
  const later = entry.availableAt > serverNow();
  const warning = later ? `${availabilityLabel(entry.availableAt)}. Confirm they’re ready before seating early.` : "";
  const options = div("move-spots");
  const targets = current.state.spots.filter(target => !target.pendingOffer);
  for (const target of targets) {
    const row = placementRow(current, target);
    if (isOpen(target)) {
      row.append(waiterActions(current, user, target, true));
    } else {
      const { occupant, index, label } = target;
      const name = displayName(occupant);
      const replace = button(later ? "Replace early" : "Replace", () => {
        const cancel = button("Cancel", () => choosePlacement(current, spot, entry, true));
        const form = modal(`Replace ${name}?`, el("p", "",
          `${warning ? warning + " " : ""}${displayName(user)} will take ${label}. ${replacementOutcome(current.state, occupant)}`), cancel);
        submit(form, `Replace ${name}`, () => {
          const live = current.state.spots[index];
          if (!current.canManage || live?.occupant?.id !== occupant.id || live.pendingOffer ||
              !current.state.queue.some(q => q.user.id === user.id)) throw new Error(roomChanged);
          byId("queueDialog").close();
          return run(current, "seat_move", { targetUserId: user.id, spotIndex: index,
            ...(later ? { allowEarly: true } : {}) }, occupant.id);
        });
        cancel.focus({ preventScroll: true });
      }, "danger");
      replace.setAttribute("aria-label", `${later ? "Replace early" : "Replace"} ${name} on ${label}`);
      row.append(replace);
    }
    options.append(row);
  }
  const message = !targets.length ? "All spots have pending offers." :
    warning || (targets.every(s => s.occupant) ? "All spots are taken. Choose a player to replace." : "");
  placementDialog(current, user, null, [message && el("p", "meta", message), options],
    waiterReorderRow(current, spot, user), seatFirst);
}

function waiter(current, spot, entry, rank) {
  const { user, preferredSpots } = entry;
  const info = div("wait-info", player(current, user));
  if (!preferredSpots?.length) info.append(span("pill", "Any"));
  else if (preferredSpots.length > 1) {
    const count = preferredSpots.length - 1;
    const badge = span("pill", `+${count} spot${count === 1 ? "" : "s"}`);
    badge.title = current.state.spots.filter(s => s.index !== spot.index && preferredSpots.includes(s.index))
      .map(s => s.label).join(", ");
    info.append(badge);
  }
  if (current.canManage && guest(user)) {
    const duration = button(entry.trainMinutes ? `${formatTrainDuration(entry.trainMinutes)} training` : "+ Train time",
      () => chooseTrainDuration(current, entry), "pill train-pill");
    duration.setAttribute("aria-label", `Training duration for ${displayName(user)}`);
    info.append(duration);
  } else if (entry.trainMinutes) {
    const dur = formatTrainDuration(entry.trainMinutes);
    const pill = span("pill train-pill", `${dur} training`);
    pill.title = `Plans to train for ${dur}`;
    info.append(pill);
  }
  if (current.canManage && guest(user)) {
    info.append(startTimeButton(current, entry, true));
  } else if (entry.availableAt) {
    const start = span("pill start-pill", availabilityLabel(entry.availableAt));
    start.dataset.ready = String(entry.availableAt <= serverNow());
    start.dataset.availableAt = entry.availableAt;
    info.append(start);
  }
  info.append(timer(entry.joinedAt, true));
  const row = el("li", "wait", span("rank", `#${rank}`), info);
  row.dataset.key = `wait-${spot.index}-${user.id}`;
  if (!current.canManage) return row;
  const from = current.state.spots.find(s => s.occupant?.id === user.id);
  const queueMeta = { fromQueue: true, queueSpotIndex: spot.index };
  let choose;
  if (from) {
    row.title = "Drag to reorder or move/swap, or click to choose a spot";
    choose = () => chooseMove(current, user, from.index, waiterReorderRow(current, spot, user));
  } else {
    row.title = "Drag to reorder in queue or move to a spot, or click to choose one. If the spot is occupied, the replaced player leaves the party.";
    choose = () => choosePlacement(current, spot, entry);
  }
  movableRow(current, row, user, choose, from?.index ?? null, queueMeta);
  waiterDropTarget(current, row, spot, entry);
  row.append(waiterActions(current, user, spot, false, choose));
  return row;
}

function spotNote(current, spot) {
  const saved = spot.note?.trim() || "";
  if (!current.canManage) {
    if (!saved) return null;
    const expanded = current.expandedNotes ??= new Set();
    const line = button(saved, () => {
      if (!expanded.delete(spot.index)) expanded.add(spot.index);
      sync();
    }, "spot-note");
    function sync() {
      const open = expanded.has(spot.index);
      line.className = open ? "spot-note expanded" : "spot-note";
      line.setAttribute("aria-expanded", String(open));
    }
    sync();
    line.title = saved;
    return line;
  }
  const line = div("spot-note");
  let displayed = current.pendingNotes?.get(spot.index) ?? saved;
  const trigger = button(null, () => {
    const original = displayed;
    const field = input(original, {
      type: "text", required: false, maxLength: 60, placeholder: "Add note (e.g. Rec. Lv 55+)…",
    });
    field.setAttribute("aria-label", `Spot ${spot.index + 1} note`);
    let returnFocus = false;
    field.onkeydown = event => {
      if (event.isComposing || !["Enter", "Escape"].includes(event.key)) return;
      event.preventDefault();
      if (event.key === "Escape") field.value = original;
      returnFocus = true;
      field.blur();
    };
    field.onblur = () => {
      const note = field.value.replace(/[\r\n\u2028\u2029]+/g, " ").trim() || null;
      line.replaceChildren(trigger);
      if (returnFocus) trigger.focus({ preventScroll: true });
      if (note !== (original || null)) {
        displayed = note || "";
        (current.pendingNotes ??= new Map()).set(spot.index, displayed);
        updateTrigger();
        editSpots(current, spots => {
          const target = spots[spot.index];
          if (!target || (target.note?.trim() || null) === note) return false;
          target.note = note;
        });
      }
      flushRoomRender(current);
    };
    line.replaceChildren(field);
    field.focus();
  }, "bare");
  function updateTrigger() {
    trigger.classList.toggle("note-add", !displayed);
    trigger.textContent = displayed || "+ Add note";
    trigger.title = displayed || "Add note";
    trigger.setAttribute("aria-label", displayed ? `Edit note for ${spot.label}: ${displayed}` : `Add note for ${spot.label}`);
  }
  trigger.dataset.key = `spot-note-${spot.index}`;
  updateTrigger();
  line.append(trigger);
  return line;
}

function queueForSpot(current, spot) {
  unlockBell();
  const send = () => {
    if (room !== current || current.state.status !== "active" || otherDevicePlace(current) ||
        myOffer(current) || mySpot(current)?.index === spot.index || myEntry(current)) return;
    return run(current, "join", { preferredSpots: [spot.index], ...joinStart(current) });
  };
  const profile = profiles.active;
  if (profile ? profile.world === current.state.world : current.userId) return send();
  profiles.linkProfile(current.state.world, send);
}

function joinSpotRow(current, spot) {
  if (current.state.status === "closed") return null;
  const { occupant, index, label } = spot;
  const active = current.state.status === "active";
  const open = isOpen(spot);
  const items = [], actions = [];
  if (open && active && current.canManage) {
    const add = button("Add Player", () => addGuest(current, "", index), "open-info");
    add.setAttribute("aria-label", `Add player to ${label}`);
    items.push(add);
    if (!current.managerOnly && me(current) && !mySpot(current) && !myOffer(current) &&
        !myEntry(current) && !nextReady(current.state.queue, spot)) {
      actions.push(button("Seat myself", () => run(current, "seat_self", { spotIndex: index }), "bare"));
    }
  }
  if (active && !otherDevicePlace(current) && !myOffer(current) && !myEntry(current) && mySpot(current)?.index !== index) {
    const secondary = open && current.canManage;
    const join = button(secondary ? "Join queue" : "+ Join queue", () => queueForSpot(current, spot),
      secondary ? "bare spot-join-btn" : open ? "open-info spot-join-btn" : "spot-join-btn");
    join.setAttribute("aria-label", `Join queue for ${label}`);
    (secondary ? actions : items).push(join);
  }
  if (current.canManage) {
    if (occupant) actions.push(button("Move or replace", () => chooseMove(current, occupant, index), "bare", "swap"));
    actions.push(queueButton(current, spot));
    if (occupant) actions.push(removeButton(current, occupant));
    items.push(manageMenu(`manage-${index}-${occupant?.id ?? "empty"}`, label, ...actions));
  }
  return items.length ? div("spot-join-row", ...items) : null;
}

function requestCover(current) {
  const form = modal("Request Cover", el("p", "", "Select a platform. You’ll confirm before pinging @here in Discord."));
  for (const spot of current.state.spots) {
    const remaining = (spot.coverRequestedAt ?? 0) + COVER_COOLDOWN_MS - serverNow();
    const why = spot.pendingOffer ? "Offer pending" : remaining > 0
      ? `Sent · ${formatShortTimer(Math.ceil(remaining / 1000))} left` : "";
    const pick = button([spot.label, why].filter(Boolean).join(" · "), () => {
      const confirm = () => confirmAction(current, "Ping @here",
        `Ask for cover on ${spot.label} in the linked Discord thread?`, "request_cover",
        { spotIndex: spot.index }, () => room === current && current.state.spots[spot.index]?.label === spot.label &&
          !current.state.spots[spot.index].pendingOffer);
      const profile = profiles.active;
      if (profile ? profile.world === current.state.world : current.userId) return confirm();
      profiles.linkProfile(current.state.world, confirm);
    });
    pick.disabled = Boolean(why);
    form.append(pick);
  }
}

function spotGroup(current, spot) {
  const group = div(`spot-group color-${spot.index}`, spotCard(current, spot));
  dropTarget(current, group, spot);
  if (current.canManage && current.state.status === "active") {
    group.append(spotQueueDropZone(current, spot));
  }
  const joinRow = joinSpotRow(current, spot);
  if (joinRow) group.append(joinRow);
  // Keep the handoff outside the draggable seat so it never moves the current player.
  if (spot.occupant && spot.pendingOffer) {
    const { user, expiresAt } = spot.pendingOffer;
    const strip = div("handoff", div("handoff-info", span("", "Next up · ⏳"),
      el("strong", "", displayName(user)), levelBadge(user), offerClock(expiresAt)));
    strip.dataset.key = `handoff-${spot.index}-${user.id}`;
    if (current.canManage) strip.append(offerControls(current, spot));
    group.append(strip);
  }
  const queue = platformWaiters(current.state.queue, spot);
  if (queue.length) {
    const list = el("ol", "spot-queue", ...queue.map((entry, i) => waiter(current, spot, entry, i + 1)));
    list.setAttribute("aria-label", `${spot.label} queue`);
    spotQueueDropTarget(current, list, spot);
    group.append(list);
  }
  return group;
}

const {
  checkEarly, toggleEarly, updateEarlyButton, syncAlertsFromStorage, unlockBellIfActive, unlockBell, clearTurnAlert, updateTurnAlert, updateAlertButton, toggleAlerts,
  observeLeaderHud, clearExpiredOffers, updateLeaderAlerts, closeHud, toggleHud, renderHud,
  offerNext, keepLeader, claimOffer, dismissExpiry,
} = createHudController({
  getRoom: () => room,
  read, save, me, mySpot, myEntry, myOffer, displayName, guest, isOwnLeaderClaim,
  formatShortTimer, formatTrainDuration, availabilityLabel, etaStatus, elapsed, countdown, byId, avatarSrc,
  run: (...args) => run(...args),
  runAction: (...args) => runAction(...args),
  renderRoom: current => renderRoom(current),
  notify: message => notify(message),
});

function seatedQueue(current, bar, spot, waiting) {
  const { spots } = current.state;
  if (!waiting) {
    if (spots.length < 2) return;
    const toggle = button("Queue another", () => {
      current.otherOpen = !current.otherOpen;
      delete current.startDraft;
      current.otherPrefs = null;
      renderRoom(current);
    }, "small queue-another");
    toggle.setAttribute("aria-expanded", Boolean(current.otherOpen));
    bar.append(toggle);
    if (!current.otherOpen) return;
  }
  // An empty request tracks future platforms too. The snapshot expands it for the minimap.
  if (!waiting && Array.isArray(current.otherPrefs)) {
    const hadSpecific = current.otherPrefs.length > 0;
    current.otherPrefs = current.otherPrefs.filter(i => spots[i] && i !== spot.index);
    if (hadSpecific && !current.otherPrefs.length) current.otherPrefs = null;
  }
  const initial = waiting ? (waiting.anyOtherSpot ? [] : waiting.preferredSpots ?? []) : current.otherPrefs;
  let control;
  const syncOtherJoin = selected => {
    if (!control || waiting) return;
    if (selected === null) {
      control.disabled = true;
      control.replaceChildren("Pick a spot");
    } else if (!selected.length) {
      control.disabled = false;
      control.replaceChildren("Join Queue (Any other)");
    } else if (selected.length === 1) {
      control.disabled = false;
      control.replaceChildren(`Queue for ${spots[selected[0]].label}`);
    } else {
      control.disabled = false;
      control.replaceChildren(`Queue for ${selected.length} spots`);
    }
  };
  const chips = preferences(spots, initial, next => {
    if (waiting) return run(current, "set_pref", { preferredSpots: next });
    current.otherPrefs = next;
    syncOtherJoin(next);
  }, spot.index, !waiting);
  control = waiting
    ? button("Leave queue", () => confirmAction(current, "Leave queue", `Stop waiting and stay on ${spot.label}?`,
      "leave", { scope: "queue" }, () => myEntry(current)?.joinedAt === waiting.joinedAt))
    : button("Pick a spot", () => {
      if (current.otherPrefs === null || mySpot(current)?.index !== spot.index) return notify(roomChanged);
      unlockBell();
      return runAction(current, "join", { preferredSpots: current.otherPrefs, ...joinStart(current) },
        () => mySpot(current)?.index === spot.index && !myEntry(current) && !myOffer(current));
    }, "orange");
  syncOtherJoin(initial);
  bar.append(div("line other-spots", chips, startTimeButton(current, waiting), trainDurationButton(current, waiting), control));
}

function quickBar(current) {
  const { state } = current;
  const remote = otherDevicePlace(current);
  const spot = mySpot(current);
  const offered = myOffer(current);
  const waiting = myEntry(current);
  const heading = remote || spot || offered ? "Your Spot" : waiting ? "In Queue" : "Join Queue";
  const bar = div("quick", el("h3", "", heading));
  bar.dataset.key = "quick";
  const showAlerts = current.canManage || (!remote && (spot || !offered));
  const alerts = button("", toggleAlerts, "small turn-alerts");
  const early = waiting && !remote && !offered ? button("", toggleEarly, "small next-alerts") : null;
  if (early) updateEarlyButton(early);
  const alertsBtn = showAlerts ? (early ? menu("Alerts", alerts, early) : alerts) : null;
  if (remote) {
    if (alertsBtn) bar.append(alertsBtn);
    const { spot, rank, seated } = remote;
    if (spot) bar.append(seated ? "Seated on" : "Offered", spotPill(spot.index, spot.label));
    else bar.append(`Waiting #${rank} overall`);
    const label = seated ? "Leave spot" : spot ? "Decline Offer" : "Leave";
    const hint = `Give up ${profiles.active.ign}’s place on the other device?`;
    bar.append(span("meta", "(another device)"),
      button(label, () => confirmAction(current, label, hint, "leave",
        { scope: seated ? "seat" : spot ? "offer" : "queue" }), "push"));
    return bar;
  }
  if (spot) {
    if (alertsBtn) bar.append(alertsBtn);
    const keepLeader = current.canManage && me(current) === state.leaderId;
    const label = keepLeader || waiting || offered ? "Leave spot" : "Leave";
    const hint = keepLeader ? "Leave this spot and keep your Leader controls? Use Manage → Step down to give up leadership."
      : `Leave ${spot.label}?`;
    const leave = button(label, () => confirmAction(current, label, hint, "leave", { scope: "seat" },
      () => mySpot(current)?.index === spot.index), "push");
    if (keepLeader) leave.title = hint;
    bar.append(spotPill(spot.index, spot.label));
    if (!offered) seatedQueue(current, bar, spot, waiting);
    bar.append(leave);
  }
  if (offered) {
    if (!spot && alertsBtn) bar.append(alertsBtn);
    bar.classList.add("claim");
    const claim = button("✓ Claim Spot", () => claimOffer(current, offered), "orange");
    claim.setAttribute("aria-label", "✓ Claim Spot");
    claim.append(offerClock(offered.pendingOffer.expiresAt));
    const label = "Decline Offer";
    const decline = button(label, () => confirmAction(current, label, `Decline the offer for ${offered.label}?`,
      "leave", { scope: "offer" }, () => sameOffer(myOffer(current), offered)), "bare");
    bar.append(div("line personal-offer", spot && span("meta", "Offered"), spotPill(offered.index, offered.label), claim, decline));
    return bar;
  }
  if (spot) return bar;
  const leave = waiting && button("Leave", () => confirmAction(current, "Leave", "Give up your place in this room?",
    "leave", { scope: "queue" }, () => myEntry(current)?.joinedAt === waiting.joinedAt), "push");
  const join = button("", () => {
    if (current.selected === null) return;
    unlockBell();
    const send = () => {
      // Linking a character can reveal an existing place before the join resumes.
      if (!otherDevicePlace(current) && current.selected !== null) {
        return run(current, "join", { preferredSpots: current.selected, ...joinStart(current) });
      }
    };
    const profile = profiles.active;
    if (profile ? profile.world === state.world : current.userId) send();
    else profiles.linkProfile(state.world, send);
  }, "orange push");
  const label = selected => {
    if (selected === null) {
      join.disabled = true;
      join.replaceChildren("Pick a spot");
    } else if (selected.length === 1) {
      join.disabled = false;
      join.replaceChildren(`Queue for ${state.spots[selected[0]].label}`);
    } else if (selected.length > 1) {
      join.disabled = false;
      join.replaceChildren(icon("plus"), `Queue for ${selected.length} spots`);
    } else {
      join.disabled = false;
      join.replaceChildren(icon("plus"), "Join Queue (Any)");
    }
  };
  const initial = waiting ? waiting.preferredSpots || [] : current.selected;
  if (!waiting) label(initial);
  const prefs = preferences(state.spots, initial, next => {
    if (myEntry(current)) return run(current, "set_pref", { preferredSpots: next });
    current.selected = next;
    label(next);
  }, null, !waiting);
  const trainBtn = trainDurationButton(current, waiting);
  bar.append(prefs, startTimeButton(current, waiting), ...(trainBtn ? [trainBtn] : []), ...(alertsBtn ? [alertsBtn] : []), waiting ? leave : join);
  return bar;
}

const buddyNames = new Intl.Collator("en", { sensitivity: "base" });

function buddyCandidates(state, history) {
  const seen = new Set(roomUsers(state).map(user => displayName(user).toLowerCase()));
  const candidates = [];
  for (const buddy of buddies) {
    const key = buddy.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({ ...buddy, group: /^Guild:\s*(.+)$/i.test(buddy.tag) ? "Guild" : "Buddies" });
  }
  candidates.sort((a, b) => a.group === b.group ? buddyNames.compare(a.name, b.name) : a.group === "Guild" ? -1 : 1);
  // History is newest first, so the first unseen stint supplies both IGN and photo.
  for (const { ign, maplePhotoUrl } of history) {
    if (!validIgn.test(ign)) continue;
    const key = ign.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({ name: ign, maplePhotoUrl, tag: "Recent", group: "Recent" });
  }
  return candidates;
}

function buddyStrip() {
  const search = input("", { type: "search", required: false, placeholder: "IGN or tag" });
  search.setAttribute("aria-label", "Search by IGN, tag or guild name");
  const count = span("ml-count");
  const chips = div("friends");
  const empty = el("p", "meta", "No matching players.");
  empty.setAttribute("role", "status");
  const enabled = new Set(["Guild", "Buddies", "Recent"]);
  const filters = [...enabled].map(group => {
    const toggle = button(group, () => {
      if (enabled.has(group)) enabled.delete(group);
      else enabled.add(group);
      toggle.setAttribute("aria-pressed", String(enabled.has(group)));
      filter();
    }, "buddy-filter");
    toggle.setAttribute("aria-pressed", "true");
    return toggle;
  });
  const strip = el("section", "buddy-strip",
    div("line buddy-tools", el("h3", "", "From Buddies / Guild", count), search, div("flex", ...filters)),
    chips, empty);
  function filter() {
    const query = search.value.trim().toLowerCase();
    let visible = 0;
    for (const chip of chips.children) {
      chip.hidden = !enabled.has(chip.dataset.group) || !chip.dataset.search.includes(query);
      if (!chip.hidden) visible++;
    }
    count.replaceChildren(visible);
    empty.hidden = !!visible;
    // An incoming seat change can remove the last candidate mid-keystroke.
    strip.hidden = !chips.childElementCount && document.activeElement !== search;
  }
  search.oninput = search.onblur = filter;
  return strip;
}

function updateBuddyStrip(current, strip, history) {
  const chips = buddyCandidates(current.state, history).map(buddy => {
    const chip = button(buddy.name, () => {
      if (!chip.classList.contains("dragging")) addGuest(current, buddy.name);
    }, "chip");
    makeDraggable(current, chip, { buddy });
    chip.dataset.group = buddy.group;
    chip.dataset.search = (buddy.name + " " + (buddy.tag || "")).toLowerCase();
    chip.prepend(avatar(buddy, current.state.world));
    if (buddy.tag) chip.append(el("small", "", buddy.tag.replace(/^Guild:\s*/i, "")));
    chip.append(icon("plus"));
    return chip;
  });
  strip.querySelector(".friends").replaceChildren(...chips);
  strip.querySelector("input").oninput();
}

function leaderName(state) {
  const leader = state.leader ?? state.spots?.flatMap(spotUsers).find(user => user.id === state.leaderId)
    ?? state.queue?.find(entry => entry.user.id === state.leaderId)?.user;
  return leader ? displayName(leader) : state.leaderName;
}

// A verified owner can manage a typed IGN while the roster still offers that player as a transfer target.
function matchesCurrentLeader(state, user) {
  const ownsPlaceholder = state.leaderIsIgnPlaceholder && user.verifiedToken && user.world === state.world;
  return state.leaderId && (user.id === state.leaderId ||
    ((state.leader?.verified || ownsPlaceholder) && user.verified &&
      displayName(user).toLowerCase() === leaderName(state)?.toLowerCase()));
}

function passLeadership(current) {
  const { state } = current;
  const { spots, queue, world } = state;
  const name = ignInput("");
  name.placeholder = "Type any IGN…";
  name.setAttribute("aria-label", "Character IGN");
  const pass = el("button", "orange", "Pass");
  pass.type = "submit";
  const error = el("p", "error");
  error.setAttribute("role", "alert");
  const form = modal("Pass Leader", div("pass-ign", name, pass), error);
  form.classList.add("pass-leader");
  form.noValidate = true;
  const confirm = (ign, fields) => confirmAction(current, "Pass Leader",
    `Make ${ign} the new leader?`, "pass_leader", fields);
  form.onsubmit = event => {
    event.preventDefault();
    const targetIgn = name.value.trim();
    // Web snapshots use opaque IDs, so they identify IGN placeholders separately.
    const { leader, leaderId, leaderIsIgnPlaceholder } = current.state;
    const canUpgrade = !leader?.verified && (leaderIsIgnPlaceholder || leaderId?.startsWith("ign_"));
    if (!validIgn.test(targetIgn)) error.textContent = "Use 2–13 letters or numbers.";
    else if (!canUpgrade && targetIgn.toLowerCase() === leaderName(current.state)?.toLowerCase()) {
      error.textContent = "This player is already the Leader.";
    } else confirm(targetIgn, { targetIgn });
  };
  function choice(user, status) {
    const ign = displayName(user);
    const item = button(span("", ign, el("small", "", status)),
      () => confirm(ign, user.id ? { targetUserId: user.id } : { targetIgn: ign }), "pass-player");
    item.prepend(avatar(user, world));
    return item;
  }
  const participants = [
    ...spots.flatMap(spot => [
      [spot.occupant, `Spot ${hudSpot(spot)}`],
      [spot.pendingOffer?.user, `Offer ${hudSpot(spot)}`],
    ]),
    ...queue.map(({ user }, index) => [user, `Queue #${index + 1}`]),
  ].filter(([user]) => user && !matchesCurrentLeader(state, user));
  form.append(el("section", "", el("h3", "", "In This Room"), participants.length
    ? div("pass-list", ...participants.map(([user, status]) => choice(user, status)))
    : el("p", "", "No other players in this room.")));
  const seen = new Set(participants.map(([user]) => displayName(user).toLowerCase()));
  const recent = [];
  for (const user of state.recentPlayers || []) {
    const key = displayName(user).toLowerCase();
    if (matchesCurrentLeader(state, user) || seen.has(key)) continue;
    seen.add(key);
    recent.push(choice(user, "Recent on this map"));
    if (recent.length === 8) break;
  }
  if (recent.length) form.append(el("section", "", el("h3", "", "Recent Players on This Map"), div("pass-list", ...recent)));
}

function canRequestLeadership(current) {
  const { state, canManage } = current;
  if (state.status !== "active" || (canManage && !current.managerOnly) || state.pendingLeaderClaim) return false;
  const id = me(current);
  return !id || id !== state.leaderId;
}

function isOwnLeaderClaim(current, claim) {
  if (!claim) return false;
  if (me(current) && me(current) === claim.requester.id) return true;
  const profile = profiles.active;
  return Boolean(
    profile?.verified &&
    profile.world === current.state.world &&
    claim.requester.verified &&
    displayName(claim.requester).toLowerCase() === profile.ign.toLowerCase()
  );
}

function startLeadershipClaim(current) {
  const send = () => {
    if (room !== current || current.state.status !== "active" || (current.canManage && !current.managerOnly)) return;
    if (!current.state.leaderId) return run(current, "claim_leader");
    if (canRequestLeadership(current)) requestLeadership(current);
  };
  const profile = profiles.active;
  if (current.userId || (profile && profile.world === current.state.world)) return send();
  profiles.linkProfile(current.state.world, send);
}

function requestLeadership(current) {
  const { state } = current;
  const form = modal("Request Leadership", el("p", "",
    `Request Leadership from ${leaderName(state) || "the Leader"}? If they don't respond within 3 minutes, Leadership transfers to you.`));
  submit(form, "Request Leadership", () => {
    if (!sameLeader(state, current.state) || !canRequestLeadership(current) ||
      current.state.leaderClaimCooldownUntil > serverNow()) {
      throw new Error("The room changed. Check the current Leader and try again.");
    }
    byId("queueDialog").close();
    return run(current, "claim_leader");
  });
}

function formatShortTimer(seconds) {
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return s ? `${m}m ${s}s` : `${m}m`;
}

function updateClaimButton(control, until) {
  const seconds = Math.ceil((until - serverNow()) / 1000);
  control.disabled = seconds > 0;
  control.textContent = control.disabled ? `Request in ${formatShortTimer(seconds)}` : "Request Leadership (3 min)";
}

function updateClaimBanner(banner, claim) {
  const seconds = Math.ceil((claim.expiresAt - serverNow()) / 1000);
  // The server decides whether cancellation is still possible, even if this clock runs fast.
  banner.querySelector(".claim-time").textContent = seconds > 0 ? `transfers in ${formatShortTimer(seconds)}` : "transferring…";
}

function claimBanner(current) {
  const claim = current.state.pendingLeaderClaim;
  const banner = div("leader-claim", span("", "⏳ ", el("strong", "", displayName(claim.requester)),
    " requested Leadership — ", span("claim-time")));
  const cancel = () => run(current, "cancel_leader_claim");
  if (current.canManage && !current.managerOnly) banner.append(button("✋ Keep Leader", () => keepLeader(current, claim), "green"));
  else if (isOwnLeaderClaim(current, claim)) banner.append(button("Cancel request", cancel));
  updateClaimBanner(banner, claim);
  return banner;
}

async function updateRoomClocks() {
  const now = serverNow();
  for (const item of document.querySelectorAll("#queueHub [data-expires]")) {
    item.textContent = countdown(Number(item.dataset.expires));
  }
  if (room?.state?.status === "closed" && (room.canManage || room.socket || room.retry) && closedRoomExpired(room.state)) {
    disconnect(room);
    forgetRoomSession(room.code);
    revokeManagement(room);
    renderRoom(room);
  }
  if (room?.state?.status !== "active" || room.ended) return;
  if (room.nextAvailability <= now || (room.startDraft && room.startDraft <= now)) {
    if (room.startDraft <= now) delete room.startDraft;
    delete room.nextAvailability;
    renderRoom(room);
  }
  checkEarly(room);
  const { pendingLeaderClaim: claim, leaderClaimCooldownUntil } = room.state;
  const control = document.querySelector(".claim-leader:disabled");
  if (control) updateClaimButton(control, leaderClaimCooldownUntil);
  if (!claim) return;
  const banner = document.querySelector(".leader-claim");
  if (banner) updateClaimBanner(banner, claim);
  if (room.hud?.win) renderHud(room);
  // A missed socket update or a slow server clock must not leave the room stuck transferring.
  const claimNow = serverNow();
  if (claimNow >= claim.expiresAt && claimNow >= (room.nextClaimRefresh ?? 0)) {
    const current = room;
    current.nextClaimRefresh = Infinity;
    await refreshPermissions(current);
    current.nextClaimRefresh = serverNow() + 5000;
  }
}

function menu(title, ...items) {
  const details = el("details", "menu", el("summary", "", title, " ▾"), div("panel", ...items));
  details.dataset.key = title;
  details.onclick = event => {
    if (event.target.closest("button") && !details.closest(".quick")) details.open = false;
  };
  return details;
}

function managerDialog(current) {
  const code = current.code;
  const send = (action, managerCode) => request(`/rooms/${code}/action`, { action, managerCode },
    current.token, undefined, actor(current.state.world).verifiedToken);
  const dialog = byId("queueDialog");
  if (current.managerOnly) {
    const form = modal("Manager access", el("p", "meta",
      "You can manage this party’s players, queue, timers and map. Leadership stays with the Party Leader."));
    if (current.managerDiscord) return;
    form.append(button("Stop managing in this tab", () => {
      removeStored(managerKey(code), "sessionStorage");
      dialog.close();
      revokeManagement(current);
      renderRoom(current);
      refreshPermissions(current);
    }, "bare danger"));
    return;
  }
  if (!current.canManage) {
    const inputCode = input("", { type: "password", maxLength: 64, autocomplete: "off", autocapitalize: "none", spellcheck: false, placeholder: "Private code from the leader" });
    const form = modal("Manager access", field("Manager Code", inputCode),
      el("p", "meta", "Use the private code, separate from the room link. Access stays in this tab."));
    submit(form, "Start managing", async () => {
      const data = await send("manager_redeem", inputCode.value.trim());
      if (room !== current || !form.isConnected) return;
      save(managerKey(code), JSON.stringify({ token: data.managerToken, version: data.managerVersion }), "sessionStorage");
      await refreshPermissions(current);
      if (!current.canManage) throw new Error("Couldn’t activate manager access. Check the code and try again.");
    });
    return;
  }
  const show = async action => {
    const data = await send(action);
    if (room !== current || (current.state.revision > data.state.revision &&
      current.state.managerVersion !== data.state.managerVersion)) return;
    applyState(current, data.state, data);
    if (!data.managerCode) {
      dialog.close();
      notify("Manager access revoked.");
      return;
    }
    const secret = input(data.managerCode, { readOnly: true, spellcheck: false, autocomplete: "off" });
    const copy = button("Copy Manager Code", async () => {
      try {
        await navigator.clipboard.writeText(secret.value);
        copy.textContent = "Copied";
      } catch { secret.select(); }
    }, "orange");
    const change = (label, operation) => {
      const form = modal(label, el("p", "", "All current managers will lose access immediately."));
      submit(form, label, () => show(operation));
    };
    modal("Manager Code", div("manager-code", field("Private code", secret)),
      el("p", "meta", "Share privately. Anyone with this code can manage players, the queue and the map until leadership changes or the room closes."),
      copy, button("Replace code", () => change("Replace code", "manager_rotate")),
      button("Disable code", () => change("Disable code", "manager_revoke"), "bare danger"));
    return false;
  };
  show("manager_share").catch(err => notify(err.message));
}

export function roomHeader(current) {
  const { state, canManage, code } = current;
  const live = span("");
  live.id = "queueConnection";
  const { label, canSync } = roomSyncStatus(state, me(current));
  const copy = button(span("", "Copy Link · ", el("b", "", code)), () => copyLink(code), "small copy", "copy");
  copy.title = "Copy room link";
  const header = div("room-head", button("Lobby", () => navigate(null), "bare", "left"),
    div("title", el("h2", "", state.mapName), span("meta", `Ch. ${state.ch} · ${state.world}`)),
    span(`sync ${canSync ? "web" : ""}`, icon(canSync ? "globe" : "discord"), label, live), copy);
  header.dataset.key = "header";
  if (typeof window !== "undefined" && "documentPictureInPicture" in window) {
    const toggle = button("Mini HUD", () => toggleHud(current), "small hud-toggle");
    toggle.setAttribute("aria-pressed", String(Boolean(current.hud)));
    header.append(toggle);
  }
  const more = [];
  if (canSync) more.push(button("Sync to Discord", () => syncDiscord(code), "small sync-button", "discord"));
  if (state.status === "active" && state.discordLinked) {
    more.push(button("Request Cover", () => requestCover(current), "bare"));
  }
  if (state.status === "active") {
    const tour = button("? Tour", event => document.dispatchEvent(
      new CustomEvent("startmlroomtour", { detail: { canManage, trigger: event?.currentTarget ?? tour } })), "small room-tour");
    tour.title = "Interactive tour of this room";
    more.push(tour);
  }
  if (state.status === "active" && !state.leaderId) {
    header.append(button("👑 Claim Leader", () => {
      if (current.canManage && !current.managerOnly) return run(current, "claim_leader");
      return startLeadershipClaim(current);
    }, "small claim-leader"));
  } else if (state.leaderId && canRequestLeadership(current)) {
    const claim = button("Request Leadership (3 min)", () => startLeadershipClaim(current), "small claim-leader");
    if (state.leaderClaimCooldownUntil) updateClaimButton(claim, state.leaderClaimCooldownUntil);
    more.push(claim);
  }
  if (state.status === "active" && !canManage) {
    more.push(button("Enter Manager Code", () => managerDialog(current), "small manager-enter"));
  }
  if (!canManage && more.length) header.append(menu("More", ...more));
  if (canManage) header.append(menu(current.managerOnly ? "Manager" : "Manage", ...more,
    button("Edit Channel", () => editChannel(current), "bare"),
    button("Save layout", () => saveLayout(current), "bare"),
    button(current.managerOnly ? "Manager access" : "Share Manager Code", () => managerDialog(current), "bare"),
    !current.managerOnly ? button("Pass Leader", () => passLeadership(current), "bare") : null,
    current.isMod && me(current) && state.leaderId && current.userId !== state.leaderId
      ? button("👑 Claim Leader", () => confirmAction(current, "Claim Leader",
        "Take over Party Leader right now?", "claim_leader"), "bare") : null,
    !current.managerOnly && state.leaderId && (!current.isMod || current.userId === state.leaderId)
      ? button("Step down", () => confirmAction(current, "Step down",
        "Give up your Leader controls for this map?", "step_down_leader"), "bare") : null,
    !current.managerOnly ? button("Close Map", () => confirmAction(current, "Close Map", "Close this queue for everyone?", "close"), "bare danger") : null));
  const missed = state.spots?.[current.missedSpot];
  if (missed && state.status === "active" && !myEntry(current) && !myOffer(current) && mySpot(current) !== missed) {
    header.append(div("expired-offer", span("", `Offer expired · ${missed.label}`),
      button("Rejoin at back", () => queueForSpot(current, missed)),
      button("Dismiss", () => { current.missedSpot = null; renderRoom(current); }, "bare")));
  }
  if (state.pendingLeaderClaim) header.append(claimBanner(current));
  if (canManage) for (const [index, alert] of current.expiredOffers ?? []) {
    const spot = state.spots[index];
    if (!expiryApplies(spot, alert)) continue;
    const first = (isOpen(spot) || leavingSoon(spot)) && nextReady(state.queue, spot);
    const banner = div("expired-offer", span("", `⏰ ${alert.message}`));
    if (first) banner.append(button(`Offer to ${displayName(first.user)}`,
      () => offerNext(current, spot, first.user.id), "green"));
    banner.append(button("Dismiss", () => dismissExpiry(current, index, alert), "bare"));
    header.append(banner);
  }
  return header;
}

export function roomRoster(current, roster, history = completedStints(current.state.spotHistory)) {
  const { spots, queue } = current.state;
  const filled = `${spots.filter(s => s.occupant).length}/${spots.length} filled`;
  if (!roster) {
    roster = el("section", "roster", el("h3"), div("leader-bar"), div("spots"));
    roster.dataset.key = "roster";
    roster.setAttribute("aria-label", "Platform spots");
  }
  const heading = roster.querySelector("h3");
  heading.replaceChildren("Platform Spots", span("ml-count", queue.length ? `${filled} · ${queue.length} waiting` : filled));
  const leaderBar = roster.querySelector(".leader-bar");
  if (leaderBar) leaderBar.replaceChildren(span("leader", icon("royal"), "Leader: " + (leaderName(current.state) || "Unassigned")));
  const opening = nextOpeningSpot(current.state);
  if (opening) {
    const { spot, leavingAt } = opening;
    const pill = span("ml-next-opening");
    pill.dataset.nextOpening = String(leavingAt);
    pill.dataset.spotLabel = spot.label;
    pill.title = validTime(leavingAt) ? `Around ${localTime.format(leavingAt)} · ${hudSpot(spot)}` : pill.dataset.spotLabel;
    updateNextOpening(pill);
    heading.append(pill);
  }
  roster.querySelector(".spots").replaceChildren(...spots.map(spot => spotGroup(current, spot)));
  const strip = roster.querySelector(".buddy-strip");
  if (current.canManage) {
    const panel = strip || buddyStrip();
    updateBuddyStrip(current, panel, history);
    if (!strip) roster.append(panel);
  } else strip?.remove();
  return roster;
}

// A blur save or socket update can land between pressing a control and its click.
// Keep the original target mounted until the browser finishes dispatching the click.
function trackRoomPointer(view) {
  view.addEventListener("pointerdown", event => {
    if (room?.state?.status !== "active" || event.button !== 0 || !event.isPrimary) return;
    room.press = event.pointerId;
  }, true);
  function release(event) {
    const current = room;
    if (current?.press == null || (event.type !== "blur" && current.press !== event.pointerId)) return;
    current.press = null;
    flushRoomRender(current);
  }
  window.addEventListener("pointerup", release, true);
  window.addEventListener("pointercancel", release, true);
  window.addEventListener("blur", release);
}

function flushRoomRender(current) {
  if (current.renderPending) setTimeout(() => {
    if (room === current && current.renderPending) renderRoom(current);
  }, 0);
}

const historyReasons = {
  left: "Left", removed: "Removed", replaced: "Replaced", moved: "Moved",
  swapped: "Swapped", vacated: "Queued", closed: "Closed",
};
const historyDay = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const historyDetail = new Intl.DateTimeFormat(undefined, {
  month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "shortOffset",
});
const historyColumns = ["Player", "Platform", "Time range", "Duration", "Reason"];

function historyZone() {
  const zone = localTime.resolvedOptions().timeZone;
  const city = zone?.includes("/") && !zone.startsWith("Etc/") ? zone.split("/").pop().replaceAll("_", " ") : "";
  const offset = historyDetail.formatToParts().find(part => part.type === "timeZoneName")?.value.replace("GMT", "UTC");
  return city && offset ? `${city} (${offset})` : offset || zone;
}

function historyRow(entry, world) {
  const { spotIndex, spotLabel, startedAt, endedAt } = entry;
  const overnight = new Date(startedAt).toDateString() !== new Date(endedAt).toDateString();
  const time = at => (overnight ? historyDay.format(at) + " " : "") + localTime.format(at);
  const duration = endedAt - startedAt < 60000 ? "<1m" : elapsed(startedAt, endedAt);
  const range = el("td", "history-range", `${time(startedAt)} – ${time(endedAt)}`);
  range.title = `${historyDetail.format(startedAt)} – ${historyDetail.format(endedAt)}`;
  const cells = [
    el("td", "history-seat", div("player", avatar(entry, world), el("strong", "", entry.ign), verifiedBadge(entry))),
    el("td", "history-platform", spotPill(spotIndex, `${spotIndex + 1} · ${spotLabel}`)),
    range,
    el("td", "history-duration", duration),
    el("td", "history-outcome", span("history-reason", historyReasons[entry.reason] ?? "Ended")),
  ];
  cells.forEach((cell, index) => { cell.dataset.label = historyColumns[index]; });
  return el("tr", "history-row", ...cells);
}

function historyTable(entries, world) {
  const headers = historyColumns.map(label => {
    const th = el("th", "", label);
    th.scope = "col";
    return th;
  });
  const table = el("table", "history-table",
    el("thead", "", el("tr", "", ...headers)),
    el("tbody", "", ...entries.map(entry => historyRow(entry, world))));
  table.setAttribute("aria-label", "Map History in your local time");
  return div("history-list", table);
}

function validTime(at) {
  // Intl.DateTimeFormat also rejects finite timestamps outside the Date range.
  return Number.isFinite(at) && Math.abs(at) <= 8.64e15;
}

function completedStints(history) {
  if (!Array.isArray(history)) return [];
  return history.filter(entry => typeof entry?.ign === "string" && entry.ign.trim()
    && validTime(entry.startedAt) && validTime(entry.endedAt))
    .reverse().sort((a, b) => b.endedAt - a.endedAt);
}

function mapHistory(current) {
  const { world, spotHistory } = current.state;
  // Socket snapshots include fresh copies of unchanged stints. Keep their avatars and rows.
  const key = JSON.stringify([world, read(spriteKey), spotHistory]);
  if (current.historyPanel?.key === key) return current.historyPanel;
  const entries = completedStints(spotHistory);
  const node = el("section", "panel map-history",
    div("meta", el("h3", "", "Map History", span("ml-count", entries.length)),
      entries.length ? span("history-zone", icon("globe"), `Your local time · ${historyZone()}`) : null),
    entries.length
      ? historyTable(entries, world)
      : el("p", "", "No completed spots yet — players appear here once they leave or switch spots."));
  current.historyPanel = { key, node, entries };
  return current.historyPanel;
}

function renderRoom(current) {
  const { state, canManage, status } = current;
  if (state.status === "active" && (current.press != null || current.drag != null ||
    (canManage && document.activeElement?.matches(".spot-note input")))) {
    // A manager editing a note still needs the full window to respond.
    if (current.press == null && (state.pendingLeaderClaim || current.expiredOffers?.size ||
      document.querySelector(".leader-claim") || document.querySelector(".expired-offer"))) {
      document.querySelector(".room-head")?.replaceWith(roomHeader(current));
      connection(current, status);
    }
    current.renderPending = true;
    return;
  }
  current.renderPending = false;
  // A live update replaces the drag source and can prevent dragend from firing.
  stopDragAutoScroll();
  current.drag = null;
  const view = byId("queueView");
  const historyScroll = view.querySelector(".history-list")?.scrollTop;
  const history = mapHistory(current);
  if (state.status !== "active") {
    const panel = div("panel loading", `${state.mapName} · Queue closed`);
    const deadline = reopenDeadline(state);
    if (state.status === "closed" && Number.isFinite(deadline)) {
      panel.append(div("meta", deadline <= serverNow() ? "The 24-hour reopening window has ended."
        : deadlineLabel(deadline) + (canManage ? "" : " · Party leader or mod only")));
    }
    if (state.status === "closed" && canManage && !closedRoomExpired(state)) {
      const reopen = button("Reopen Map", async () => {
        if (current.reopening) return;
        current.reopening = reopen.disabled = true;
        try {
          await runAction(current, "reopen");
        } finally {
          current.reopening = false;
          if (room === current && current.state.status === "closed") renderRoom(current);
        }
      }, "orange");
      reopen.disabled = Boolean(current.reopening);
      panel.append(reopen);
    }
    panel.append(button("Back to lobby", () => navigate(null)));
    view.replaceChildren(panel, history.node);
  } else {
    renderActiveRoom(current, view, history);
  }
  const list = history.node.querySelector(".history-list");
  if (historyScroll && list) list.scrollTop = historyScroll;
}

function renderActiveRoom(current, view, { node: history, entries }) {
  const now = serverNow();
  current.nextAvailability = Math.min(...current.state.queue.map(q => q.availableAt > now ? q.availableAt : Infinity));
  const { canManage, status } = current;
  // Identify controls by their platform, player and action across live queue changes.
  const focused = document.activeElement;
  const key = focused.closest("[data-key]")?.dataset.key;
  const action = node => node.dataset.key?.startsWith("spot-") ? node.dataset.key
    : node.getAttribute("aria-label") || node.textContent;
  const opened = [...view.querySelectorAll("details[open]")].map(node => node.dataset.key);
  const buddyScroll = view.querySelector(".friends")?.scrollTop || 0;
  const chipScroll = view.querySelector(".quick .prefs")?.scrollLeft || 0;
  // Refresh siblings in place so the search field stays mounted, even during IME input.
  const existing = view.querySelector(".roster");
  const roster = roomRoster(current, existing, entries);
  if (existing) {
    current.mapStale = Boolean(canManage && (current.movingPin || current.pinTimer ||
      current.savingSpots || focused.matches(".map-card input")));
    view.querySelector(".room-head").replaceWith(roomHeader(current));
    view.querySelector(".quick").replaceWith(quickBar(current));
    if (!current.mapStale) view.querySelector(".map-card").replaceWith(mapCard(current));
    const previous = view.querySelector(".map-history");
    if (previous !== history) previous.replaceWith(history);
  } else {
    current.mapStale = false;
    const quick = quickBar(current);
    const header = roomHeader(current);
    const map = mapCard(current);
    if (globalThis.matchMedia?.(narrowRoom).matches) {
      view.replaceChildren(header, div("desk", roster, map), history, quick);
    } else {
      view.replaceChildren(header, quick, div("desk", map, roster), history);
    }
  }
  updateAlertButton();
  const chips = view.querySelector(".quick .prefs");
  if (chips) chips.scrollLeft = chipScroll;
  if (canManage) roster.querySelector(".friends").scrollTop = buddyScroll;
  for (const details of view.querySelectorAll("details")) details.open = opened.includes(details.dataset.key);
  if (key && !focused.isConnected) {
    const controls = view.querySelectorAll("button,summary,select,[tabindex]");
    [...controls].find(node => node.closest("[data-key]")?.dataset.key === key && action(node) === action(focused))
      ?.focus({ preventScroll: true });
  }
  connection(current, status);
}

function openDiscordGuide() {
  byId("queueDialog").close();
  document.dispatchEvent(new CustomEvent("openmlguide", { detail: { tab: "discord" } }));
}

function syncDiscord(code) {
  const text = input(code, { readOnly: true, required: false });
  text.setAttribute("aria-label", "Room code");
  text.onclick = () => text.select();
  const copy = button("Copy Room Code", async () => {
    try {
      await navigator.clipboard.writeText(code);
      copy.textContent = "Copied!";
    } catch {
      text.select();
      hint.textContent = "Copy the selected command manually.";
    }
  }, "orange", "copy");
  const hint = el("p", "error");
  hint.setAttribute("role", "status");
  const form = modal("Sync to Discord", div("sync-command", text, copy), hint,
    el("ol", "stack sync-steps",
      el("li", "", "In Discord, click ", el("strong", "", "Sync Web Room"), " on the Party Launcher card — or type ",
        el("strong", "", "/map attach"), " and pick it from the slash menu (Discord won't run a pasted command)."),
      el("li", "", "Paste the room code ", el("strong", "", code),
        " into the code field. The Discord board and this room sync automatically.")),
    button("View full Discord Sync tutorial →", openDiscordGuide, "bare discord-guide"));
  form.onsubmit = event => event.preventDefault();
}

async function copyLink(code) {
  const url = `https://maplelounge.app/#queue/${code}`;
  try {
    await navigator.clipboard.writeText(url);
    notify("Room link copied");
  } catch {
    const link = input(url, { readOnly: true });
    modal("Copy Link", link);
    link.select();
  }
}

const pinInset = 5;
const pinGap = 10;
const clampPin = (value, size, extent) => {
  const inset = Math.min(extent / 2, size / 2 + pinInset);
  return Math.max(inset, Math.min(extent - inset, value));
};

// Try each label at its anchor or just clear of the center line on either side.
// At most eight spots. A pair of half-width columns always fits the reserved height.
export function pinPositions(spots, width, height, pinWidth, pinHeight, floorExit) {
  const boxes = spots.map(({ x, y, width: w = pinWidth, height: h = pinHeight, offsetY = 0, drop }, i) => {
    const target = clampPin(drop?.left ?? x * width, w, width);
    const ideal = clampPin(drop?.top ?? y * height + offsetY, h, height);
    const left = (width - w - pinGap) / 2;
    const choices = new Set([target]);
    if (left >= w / 2 + pinInset) {
      choices.add(Math.min(target, left));
      choices.add(Math.max(target, width - left));
    }
    // Try sliding along the platform before lifting a label over a floor exit.
    if (floorExit && ideal + h / 2 > floorExit.top) {
      const clearance = floorExit.radius + w / 2;
      const dx = target - floorExit.x;
      if (Math.abs(dx) < clearance) choices.add(clampPin(floorExit.x + Math.sign(dx || 1) * clearance, w, width));
    }
    return { i, w, h, choices, target, y, ideal, weight: drop ? spots.length : 1 };
  }).sort((a, b) => a.y - b.y);

  let best, cost = Infinity;
  const overlaps = (a, b) => Math.abs(a.x - b.x) < (a.w + b.w) / 2 + pinGap - .01;
  function arrange(n, score) {
    if (score >= cost) return;
    if (n < boxes.length) {
      const box = boxes[n];
      for (const x of box.choices) {
        box.x = x;
        arrange(n + 1, score + box.weight * (x - box.target) ** 2);
      }
      return;
    }
    // Reserve room from the bottom up, then place from the top in platform order.
    for (let i = n - 1; i >= 0; i--) {
      const box = boxes[i];
      box.bottom = height - pinInset;
      if (floorExit && Math.abs(box.x - floorExit.x) < floorExit.radius + box.w / 2 - .01) {
        box.bottom = Math.min(box.bottom, floorExit.top);
      }
      for (let j = i + 1; j < n; j++) {
        const next = boxes[j];
        if (overlaps(box, next)) box.bottom = Math.min(box.bottom, next.bottom - next.h - pinGap);
      }
      if (box.bottom < pinInset + box.h) return;
    }
    for (let i = 0; i < n; i++) {
      const box = boxes[i];
      let top = pinInset;
      for (let j = 0; j < i; j++) {
        const prev = boxes[j];
        if (overlaps(box, prev)) top = Math.max(top, prev.center + prev.h / 2 + pinGap);
      }
      box.center = Math.max(top + box.h / 2, Math.min(box.ideal, box.bottom - box.h / 2));
      score += box.weight * (box.center - box.ideal) ** 2;
      if (score >= cost) return;
    }
    cost = score;
    best = [];
    for (const box of boxes) best[box.i] = { x: box.x, y: box.center };
  }
  arrange(0, 0);
  // Dense custom layouts still need all pins to fit.
  if (!best && floorExit) return pinPositions(spots, width, height, pinWidth, pinHeight);
  return best;
}

let mapObserver;
// Serialize changes and apply just the edited fields to the latest live layout.
function editSpots(current, change, delay = 0) {
  if (room !== current || !current.canManage || current.state.status !== "active") return;
  (current.spotChanges ??= []).push(change);
  clearTimeout(current.pinTimer);
  current.pinTimer = delay ? setTimeout(() => {
    current.pinTimer = null;
    saveSpots(current);
  }, delay) : null;
  if (!delay) saveSpots(current);
}

async function saveSpots(current) {
  if (current.savingSpots) return;
  current.savingSpots = true;
  try {
    while (current.spotChanges.length && !current.pinTimer && room === current &&
      current.canManage && current.state.status === "active") {
      // Build the layout after the wait so live pin or note changes are not overwritten.
      if (current.pendingEdits?.length) {
        const owner = activeCharacterKey();
        if (!await current.editDrain || owner !== activeCharacterKey()) current.spotChanges = [];
        continue;
      }
      const spots = current.state.spots.map(({ label, x, y, note }) => ({ label, x, y, note: note ?? null }));
      let changed = false;
      for (const change of current.spotChanges.splice(0)) {
        if (change(spots) !== false) changed = true;
      }
      if (changed) await action(current, "edit_spots", { spots });
    }
  } catch (error) {
    if (room === current) notify(error.message);
    current.spotChanges = [];
  } finally {
    current.savingSpots = false;
    if (!current.spotChanges.length) current.pendingNotes?.clear();
    if (room === current) renderRoom(current);
  }
}

// Let a click or a focus transfer finish before replacing the edited control.
function refreshMapAfterEdit(current) {
  if (current.mapStale && !current.savingSpots) setTimeout(() => {
    if (room === current && current.mapStale) renderRoom(current);
  }, 0);
}

function dragPin(current, pin, map, spot, update, marker = pin) {
  let origin, moved;
  pin.title = "Drag or use arrow keys to move this pin";
  pin.classList.add("movable-pin");
  function move(x, y) {
    // Shared coordinates are device-independent.
    spot.x = Math.max(0.05, Math.min(0.95, x));
    spot.y = Math.max(0.05, Math.min(0.95, y));
  }
  function commit(delay) {
    const { index, x, y } = spot;
    editSpots(current, spots => {
      if (spots[index]) Object.assign(spots[index], { x, y });
    }, delay);
  }
  pin.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary) return;
    moved = false;
    origin = { x: spot.x, y: spot.y, left: event.clientX, top: event.clientY };
    current.movingPin = pin;
    pin.setPointerCapture(event.pointerId);
    pin.focus({ preventScroll: true });
  };
  pin.onpointermove = event => {
    if (!origin || !pin.hasPointerCapture(event.pointerId)) return;
    const dx = event.clientX - origin.left, dy = event.clientY - origin.top;
    if (!moved && Math.hypot(dx, dy) < 4) return;
    moved = true;
    // Follow the pointer from the displayed position. Resolve collisions only on release.
    marker.classList.add("dragging");
    marker.style.setProperty("--drag-x", `${dx}px`);
    marker.style.setProperty("--drag-y", `${dy}px`);
    move(origin.x + dx / map.clientWidth, origin.y + dy / map.clientHeight);
  };
  pin.onpointerup = pin.onpointercancel = pin.onlostpointercapture = event => {
    if (!origin || !event.isPrimary) return;
    current.movingPin = null;
    marker.classList.remove("dragging");
    const changed = origin.x !== spot.x || origin.y !== spot.y;
    if (event.type !== "pointerup") move(origin.x, origin.y);
    else if (changed) {
      // A crowded label may start away from its anchor. Favor the actual drop on this
      // screen, but only save the normalized movement to the shared room.
      current.pinDrop = {
        index: spot.index, x: spot.x, y: spot.y, width: map.clientWidth, height: map.clientHeight,
        markerHeight: marker.offsetHeight,
        left: marker.offsetLeft + (spot.x - origin.x) * map.clientWidth,
        top: marker.offsetTop + (spot.y - origin.y) * map.clientHeight,
      };
    }
    if (moved) update();
    if (event.type === "pointerup" && changed) commit();
    origin = null;
    refreshMapAfterEdit(current);
  };
  const click = pin.onclick;
  pin.onclick = event => {
    if (!moved || !event.detail) click();
  };
  pin.onkeydown = event => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!step) return;
    event.preventDefault();
    const { x, y } = spot;
    move(x + step[0] / 100, y + step[1] / 100);
    update();
    if (x !== spot.x || y !== spot.y) commit(300);
  };
}

export function minimapPin(current, spot) {
  const { state } = current;
  const { index } = spot;
  const user = spot.occupant ?? spot.pendingOffer?.user;
  const pin = button(span("num", index + 1), () => {
    if (!user && current.canManage && state.status === "active") addGuest(current, "", index);
    else if (!user && canSelectSpot(current)) selectSpot(index);
    else byId(`queueSpot${index}`).focus();
  }, `pin color-${index}`);
  let label = `${hudSpot(spot)} · ${user ? displayName(user) : "Open"}`;
  if (spot.occupant && spot.pendingOffer) {
    label += ` · Next up: ${displayName(spot.pendingOffer.user)}`;
    pin.title = label;
  }
  pin.setAttribute("aria-label", label);
  if (user) {
    pin.classList.add("filled-pin");
    if (spot.occupant) pin.classList.add("active-pin");
    pin.append(avatar(user, state.world));
    if (user.id === state.leaderId) pin.append(icon("royal"));
    if (spot.pendingOffer) pin.classList.add("pending");
  } else {
    pin.classList.add("open");
    pin.append(icon("plus"));
  }
  pin.append(span("pin-name", user ? displayName(user) : spot.label));
  if (spot.occupant) pin.append(span("live-dot"));
  dropTarget(current, pin, spot);
  return pin;
}

function platformWaiters(queue, spot) {
  return spotQueue(queue, spot.index).filter(entry => !spot.occupant || entry.user.id !== spot.occupant.id);
}

function mapWaiters({ spots, queue = [] }) {
  return spots.map(spot => platformWaiters(queue, spot)
    .map(({ user }, i) => ({ user, rank: i + 1 })));
}

function waiterChips(waiters, world, limit) {
  const chips = waiters.slice(0, limit).map(({ user, rank }) => {
    const name = displayName(user);
    const chip = span("map-waiter", avatar(user, world), span("waiter-rank", `#${rank}`), span("waiter-name", name));
    chip.title = `#${rank} · ${name}`;
    return chip;
  });
  if (waiters.length > limit) chips.push(span("waiter-more", `+${waiters.length - limit}`));
  return chips;
}

function queueDock({ spots, queue = [], status }) {
  const active = spots.filter(spot => spot.occupant).length;
  const available = status !== "closed" && active < spots.length;
  return div("queue-dock", span("dock-empty", queue.length ? `${queue.length} waiting · ranks by platform` : "No one waiting"),
    span(`dock-count${available ? " available" : ""}`, `${active} / ${spots.length} active`));
}

function minimap(current) {
  const { state, canManage } = current;
  const spots = state.spots.map(spot => ({ ...spot }));
  const preset = presets.find(p => p.slug === state.mapSlug);
  const aspect = preset?.aspect || 0.85;
  const plan = preset && blueprints[preset.slug];
  const bounds = plan?.zoneBands;
  // Only the lowest floor constrains the bottom of the layout. Pins can sit below higher exits.
  const floorY = plan && Math.max(...plan.platforms.map(p => Math.max(p.y1, p.y2)));
  const floorPortal = plan?.portals.find(([, y]) => y === floorY);
  const shaft = Boolean(bounds);
  const tall = aspect < 0.6;
  const targeted = mapWaiters(state);
  mapObserver?.disconnect();
  const map = div("minimap");
  map.style.setProperty("--aspect", aspect);
  const { base, platforms } = schematic(spots, preset);
  map.append(base);
  const compact = i => shaft && spots.length > 5 && !targeted[i].length;
  const pins = spots.map((spot, i) => {
    const pin = minimapPin(current, spot);
    const marker = targeted[i].length ? div("pin-group", pin,
      div(`pin-waiters color-${spot.index}`, span("waiters-tag", "QUEUE"),
        div("waiter-row", ...waiterChips(targeted[i], state.world, 2)))) : pin;
    if (compact(i)) pin.classList.add("compact-pin");
    if (canManage) dragPin(current, pin, map, spot, position, marker);
    return marker;
  });
  const rows = [];
  const zones = [];
  spots.forEach((spot, i) => {
    const controls = canManage && spotControls(current, spot, shaft);
    if (!shaft) {
      if (controls) rows.push(div("spot-editor", controls, spotNote(current, spot)));
      else if (spot.note?.trim()) {
        rows.push(div(`spot-editor color-${i}`, div("kind", span("num", i + 1), spot.label), spotNote(current, spot)));
      }
      return;
    }
    const label = controls || span("zone-label", el("b", "", i + 1), span("zone-name", spot.label));
    const zone = div(`zone color-${i}`, label, spotNote(current, spot));
    // Only shaft maps have a dedicated header above each pin. Keep the
    // horizontal space free when the pin and label share a compact row.
    if (!compact(i)) {
      const icons = monsterIcons(state.mapSlug, spot);
      if (icons) zone.append(icons);
    }
    if (compact(i)) zone.classList.add("compact-zone");
    zones.push(zone);
    map.append(zone);
  });
  map.append(...pins);
  // Crowded shaft bands without waiters can fit their label and pin side by side.
  const hasNote = i => canManage || Boolean(spots[i].note?.trim());
  const headerHeight = i => compact(i) ? 5 : hasNote(i) ? 65 : 42;
  // At the largest avatar size, the queue heading and player row take 64px together.
  const queueHeight = 64;
  const bandHeights = shaft ? spots.map((_, i) => {
    if (targeted[i].length) return headerHeight(i) + queueHeight + 4;
    if (hasNote(i)) return compact(i) ? 58 : 118;
    return compact(i) ? 54 : 96;
  }) : [];
  // Tall maps put the queue beside the pin. Other maps stack it below with a 5px gap.
  const rowsNeeded = tall ? spots.length : Math.ceil(spots.length / 2);
  const strips = Math.min(rowsNeeded, targeted.filter(list => list.length).length);
  const space = shaft ? bandHeights.reduce((sum, h) => sum + h, 0) / (bounds[1] - bounds[0])
    : rowsNeeded * (40 + pinGap) + strips * (tall ? queueHeight - 40 : queueHeight + 5);
  map.style.setProperty("--pin-space", `${Math.ceil(space)}px`);
  const cavern = div(`cavern${tall ? " shaft" : ""}`, icon("hills"), map, queueDock(state));
  cavern.dataset.map = state.mapSlug;
  function position() {
    platforms.forEach((platform, i) => place(platform, spots[i]));
    // Tall maps can use the empty margins beside the artwork for waiter chips.
    const inset = tall ? (cavern.clientWidth - map.clientWidth) / 2 - 7 : 0;
    const frame = map.clientWidth + 2 * inset;
    const floorExit = floorPortal && {
      x: inset + floorPortal[0] * map.clientWidth,
      radius: .018 * map.clientWidth / aspect + pinInset,
      top: (floorY - .05) * map.clientHeight - pinInset,
    };
    if (shaft) {
      const minimums = map.clientHeight ? bandHeights.map(h => h / map.clientHeight) : [];
      for (const { i, start, end } of zoneBands(spots, bounds, minimums)) {
        zones[i].style.top = `${start * 100}%`;
        zones[i].style.bottom = `${(1 - end) * 100}%`;
        if (map.clientWidth) {
          const half = pins[i].offsetHeight / 2;
          const header = headerHeight(i);
          const left = compact(i) ? Math.max(hasNote(i) ? 82 : 0, zones[i].firstElementChild.offsetWidth) + 10 : 0;
          const y = Math.max(start * map.clientHeight + header + half,
            Math.min(spots[i].y * map.clientHeight, end * map.clientHeight - half - 4));
          // Leave space for the right-hand shaft exit when the band is wide enough.
          const right = floorExit && y + half > floorExit.top ? floorExit.x - floorExit.radius : frame;
          const available = right - left >= pins[i].offsetWidth + 2 * pinInset ? right - left : frame - left;
          const x = clampPin(inset + spots[i].x * map.clientWidth - left, pins[i].offsetWidth, available);
          pins[i].style.top = `${y}px`;
          pins[i].style.left = `${left + x - inset}px`;
        }
      }
      return;
    }
    if (!map.clientWidth || !pins.length) return;
    const drop = current.pinDrop;
    if (drop && (drop.width !== map.clientWidth || drop.height !== map.clientHeight ||
      pins[drop.index]?.offsetHeight !== drop.markerHeight ||
      spots[drop.index]?.x !== drop.x || spots[drop.index]?.y !== drop.y)) current.pinDrop = null;
    const anchors = spots.map(({ x, y }, i) => ({
      x: (inset + x * map.clientWidth) / frame, y,
      drop: !tall && current.pinDrop?.index === i ? current.pinDrop : null,
      width: pins[i].offsetWidth, height: pins[i].offsetHeight,
      offsetY: !tall && targeted[i].length ? (pins[i].offsetHeight - pins[i].firstElementChild.offsetHeight) / 2 : 0,
    }));
    const positions = pinPositions(anchors, frame, map.clientHeight, undefined, undefined, floorExit);
    positions.forEach(({ x, y }, i) => {
      pins[i].style.left = `${x - inset}px`;
      pins[i].style.top = `${y}px`;
    });
  }
  mapObserver = new ResizeObserver(position);
  mapObserver.observe(cavern);
  mapObserver.observe(map);
  for (const pin of pins) mapObserver.observe(pin);
  zones.forEach((zone, i) => { if (compact(i)) mapObserver.observe(zone.firstElementChild); });
  return { cavern, rows };
}

function spotControls(current, spot, inline) {
  const i = spot.index;
  const name = input(spot.label, { type: "text", maxLength: 24 });
  name.setAttribute("aria-label", `Spot ${i + 1} label`);
  if (inline) {
    name.oninput = () => { name.size = Math.max(3, name.value.length); };
    name.oninput();
  }
  name.onkeydown = event => {
    if (event.isComposing || !["Enter", "Escape"].includes(event.key)) return;
    event.preventDefault();
    if (event.key === "Escape") name.value = spot.label;
    name.blur();
  };
  name.onblur = () => {
    const label = name.value.trim();
    if (!label) notify("Give each spot a name.");
    name.value = label || spot.label;
    if (label && label !== spot.label) {
      spot.label = label;
      editSpots(current, spots => {
        if (spots[i]) spots[i].label = label;
      });
    } else refreshMapAfterEdit(current);
  };
  const row = inline ? span("zone-label editable", el("label", "", el("b", "", i + 1), name))
    : div(`flex color-${i}`, span("num", i + 1), name);
  // Occupants and offers are keyed by index. Never shift people to another spot.
  if (i > 0 && i === current.state.spots.length - 1 && isOpen(spot)) {
    const remove = button(icon("cross"), () => {
      remove.disabled = true;
      editSpots(current, spots => {
        if (spots.length !== i + 1 || !isOpen(current.state.spots[i])) throw new Error("This spot has changed.");
        spots.pop();
      });
    }, "bare danger remove-spot");
    remove.setAttribute("aria-label", "Remove last spot");
    row.append(remove);
  }
  return row;
}

function mapTools(current) {
  const tools = div("line map-heading", el("h3", "", icon("layers"), "Minimap"));
  if (current.canManage && current.state.spots.length < 8) {
    const add = button("Add Spot", () => {
      add.disabled = true;
      editSpots(current, spots => {
        if (spots.length >= 8) throw new Error("This map already has 8 spots.");
        // Put the new pin in the widest gap, including the edges of the map.
        const ys = [0, ...spots.map(s => s.y), 1].sort((a, b) => a - b);
        let gap = 1;
        for (let i = 2; i < ys.length; i++) {
          if (ys[i] - ys[i - 1] > ys[gap] - ys[gap - 1]) gap = i;
        }
        let n = spots.length + 1;
        while (spots.some(s => s.label.toLowerCase() === `spot ${n}`)) n++;
        spots.push({ label: `Spot ${n}`, x: 0.5, y: (ys[gap] + ys[gap - 1]) / 2, note: null });
      });
    }, "bare push", "plus");
    tools.append(add);
  }
  return tools;
}

export function mapCard(current) {
  const { cavern, rows } = minimap(current);
  const card = el("aside", "map-card", mapTools(current), cavern);
  card.dataset.key = "map";
  card.setAttribute("aria-label", `${current.state.mapName} minimap`);
  if (rows.length && !current.canManage) {
    card.append(div("stack editor", ...rows));
  } else if (rows.length) {
    const rename = el("details", "rename", el("summary", "", "Edit spots & notes"), div("stack editor", ...rows));
    rename.dataset.key = "rename";
    card.append(rename);
  }
  return card;
}

async function loadPresets() {
  presetsRequested = true;
  try {
    const data = await request("/presets");
    presets = presets.map(p => data.presets.find(item => item.slug === p.slug) || p);
    if (room?.state) renderRoom(room);
    else if (!room) byId("queueView").querySelector(".presets")?.replaceWith(presetCards());
  } catch {
    // Keep the built-in presets and retry the next time the queue tab opens.
    presetsRequested = false;
  }
}

function handleQueueLink(initial = false) {
  const url = new URL(location.href);
  const invite = initial ? parseRoomQuery(url.search) : null;
  const standalone = url.hash.startsWith("#sync-pass=");
  const route = parseRoomHash(url.hash) || invite;
  const token = standalone ? new URLSearchParams(url.hash.slice(1)).get("sync-pass") : route?.vp;
  if (route) delete route.vp;
  if (invite) {
    url.searchParams.delete("room");
    url.searchParams.delete("t");
  }
  if (standalone || invite || (route && url.hash !== route.hash)) {
    const cleanHash = route?.hash || (room?.code ? `#queue/${room.code}` : "#queue");
    history.replaceState(null, "", url.pathname + url.search + cleanHash);
  }
  if (token) void redeemHandoff(token, !standalone);
  if (route) openRoom(route);
  else if (standalone) selectTool("queues");
  else if (initial && ["delulu"].includes((url.searchParams.get("guild") || "").trim().toLowerCase())) selectTool("buddies", true);
  else if (!initial) openRoom(null);
  else {
    const saved = read("ml_active_tab");
    const tabs = document.querySelectorAll("[data-tool]");
    selectTool([...tabs].some(item => item.dataset.tool === saved) ? saved : "queues");
  }
}

function init() {
  syncClock();
  window.addEventListener("online", recoverRoom);
  window.addEventListener("pageshow", event => { if (event.persisted) recoverRoom(); });
  trackRoomPointer(byId("queueView"));
  window.matchMedia?.(narrowRoom).addEventListener("change", ({ matches }) => {
    const view = byId("queueView");
    const desk = view.querySelector(".desk");
    if (!desk) return;
    const quick = view.querySelector(".quick");
    const map = desk.querySelector(".map-card");
    if (matches) {
      desk.append(map);
      view.append(quick);
    } else {
      desk.prepend(map);
      desk.before(quick);
    }
  });
  pruneWebSessions();
  window.addEventListener("focus", clearTurnAlert);
  window.addEventListener("pagehide", () => {
    clearTurnAlert();
    if (room) clearExpiredOffers(room);
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      clearTurnAlert();
      recoverRoom();
    }
  });
  document.addEventListener("click", event => {
    unlockBellIfActive();
    for (const menu of document.querySelectorAll("#queueView .menu[open]")) {
      if (!menu.contains(event.target)) menu.open = false;
    }
  });
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    for (const menu of document.querySelectorAll("#queueView .menu[open]")) {
      menu.open = false;
      menu.querySelector("summary").focus();
    }
  });
  const tabs = document.querySelectorAll("[data-tool]");
  document.addEventListener("previewmltool", ({ detail }) => {
    if ([...tabs].some(item => item.dataset.tool === detail.tab)) selectTool(detail.tab, true);
  });
  for (const b of tabs) {
    b.onclick = () => {
      const tab = b.dataset.tool;
      if (tab === document.body.dataset.tab) return;
      const hash = tab === "queues" && room ? `#queue/${room.code}` : "";
      history.replaceState(null, "", location.pathname + location.search + hash);
      selectTool(tab);
    };
  }
  document.addEventListener("addmlcharacter", () => profiles.characterDialog(true));
  byId("queueProfile").onclick = profiles.openCharacters;
  byId("worldClockBar").addEventListener("buddieschange", renderBuddies);
  byId("clockSpritesToggle").addEventListener("change", () => queueMicrotask(() => {
    profiles.renderProfile();
    renderBuddies();
  }));
  window.addEventListener("storage", ({ key }) => {
    syncAlertsFromStorage(key);
    if (key === null || key === recentKey) {
      if (!room) renderListings();
    }
    const identityChanged = profiles.syncProfileFromStorage(key);
    if (identityChanged || key === buddyKey || key === spriteKey) {
      profiles.renderProfile();
      renderBuddies();
    }
  });
  profiles.renderProfile();
  renderBuddies();
  handleQueueLink(true);
  if (profiles.active?.verified) profiles.refreshPass(profiles.active).catch(() => {});
  window.addEventListener("hashchange", () => handleQueueLink());
  setInterval(() => {
    pruneWebSessions();
    if (!document.hidden && document.body.dataset.tab === "queues") refreshRooms();
  }, 45000);
  setInterval(() => { if (room?.token && !room.ended && !document.hidden) snapshot(room); }, 15 * 60000);
  setInterval(updateTimers, 15000);
  setInterval(updateRoomClocks, 1000);
}

if (typeof document !== "undefined") init();
