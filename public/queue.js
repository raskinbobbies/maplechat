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

export function elapsed(start, now = Date.now()) {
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

function etaCountdown(leavingAt, now = Date.now()) {
  const minutes = Math.ceil((leavingAt - now) / 60000);
  if (minutes <= 0) return { duration: "", urgency: "eta-due" };
  const hours = Math.floor(minutes / 60);
  const duration = [hours && `${hours}h`, minutes % 60 && `${minutes % 60}m`].filter(Boolean).join(" ");
  return { duration, urgency: minutes <= 10 ? "eta-soon" : "" };
}

export function etaStatus(leavingAt, now) {
  const { duration, urgency } = etaCountdown(leavingAt, now);
  return { label: duration ? `leaving in ${duration}` : "leaving soon", urgency };
}

function json(value) {
  try { return JSON.parse(value); } catch { return null; }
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

export function zoneBands(spots, [top, bottom] = [0, 1], minimums = []) {
  const order = spots.map(({ y }, i) => ({ y, i })).sort((a, b) => a.y - b.y);
  let edge = top;
  let reserved = minimums.reduce((sum, value) => sum + value, 0);
  return order.map(({ y, i }, n) => {
    const start = edge;
    const min = minimums[i] || 0;
    reserved -= min;
    edge = order[n + 1]
      ? Math.max(start + min, Math.min(bottom - reserved, (order[n + 1].y + y) / 2))
      : bottom;
    return { i, start, end: edge };
  });
}

const buddyKey = "mc_translator_clock_friends_v1";
const spriteKey = "mc_translator_classicrank_sprites_v1";
const profileKey = "ml_character";
const charactersKey = "ml_characters";
const maxCharacters = 8;
const passesKey = "ml_verified_tokens";
const recentKey = "ml_recent_rooms";
const alertsKey = "ml_queue_alerts";
const tokenKey = code => `ml_queue_token_${code}`;
const webSessionPrefix = "ml_room_session_";
const webSessionLifetime = 24 * 60 * 60 * 1000;
const worlds = ["Windia", "Zenith"];
const validIgn = /^[A-Za-z0-9]{2,13}$/;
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

// Strings passed to append() are always text nodes, including Discord names and labels.
function el(tag, classes, ...children) {
  const node = document.createElement(tag);
  if (tag === "form" || tag === "input") {
    node.autocomplete = "off";
    for (const attr of ["data-lpignore", "data-1p-ignore", "data-bwignore"]) node.setAttribute(attr, "true");
  }
  if (classes) node.className = classes;
  node.append(...children.filter(child => child != null));
  return node;
}

const div = (classes, ...children) => el("div", classes, ...children);
const span = (classes, ...children) => el("span", classes, ...children);

function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS(svg.namespaceURI, "use");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add(name);
  use.setAttribute("href", `#ml-${name}`);
  svg.append(use);
  return svg;
}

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

function avatarSrc(user, world) {
  if (read(spriteKey) === "0") return null;
  const name = user.ign || user.name;
  const photo = user.maplePhotoUrl || user.photoUrl;
  if (typeof photo === "string" && /^https:\/\/classicrank\.com\/photos\/\d+\.png(?:\?v=[\w%._:+ -]{1,64})?$/.test(photo)) {
    return photo;
  }
  if (validIgn.test(name) && worlds.includes(world)) {
    return `https://classicrank.com/api/avatar/${world.toLowerCase()}/${encodeURIComponent(name)}`;
  }
  return null;
}

function avatar(user, world) {
  const name = user.ign || user.name;
  const frame = span("avatar", name?.[0]?.toUpperCase() || "?");
  const src = avatarSrc(user, world);
  if (!src) return frame;
  const image = el("img");
  image.alt = "";
  image.loading = "lazy";
  image.draggable = false;
  image.onerror = () => image.remove();
  image.src = src;
  frame.append(image);
  return frame;
}

function hudAvatar(hud, user, world) {
  const name = user.ign || user.name;
  const frame = hud.el("span", "hud-avatar", name?.[0]?.toUpperCase() || "?");
  const src = avatarSrc(user, world);
  if (!src) return frame;
  const image = hud.el("img");
  image.alt = "";
  image.loading = "lazy";
  image.draggable = false;
  image.onerror = () => image.remove();
  image.src = src;
  frame.append(image);
  return frame;
}

const characterKey = ({ ign, world }) => `${ign.toLowerCase()}:${world}`;
const validPass = token => typeof token === "string" ? token.trim() || undefined : undefined;

function savedPass(character, stored = read(passesKey)) {
  return validPass(json(stored)?.[characterKey(character)]);
}

export function verifiedTokenFor(character, stored) {
  return savedPass(character, stored) || validPass(character.verifiedToken);
}

export function updatedPasses(stored, character, token) {
  const parsed = json(stored);
  const passes = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  const key = characterKey(character);
  const pass = validPass(token);
  if (pass) passes[key] = pass;
  else delete passes[key];
  return JSON.stringify(passes);
}

export function withVerification(character, token) {
  const { verified, verifiedToken, ...base } = character;
  const pass = validPass(token);
  return pass ? { ...base, verified: true, verifiedToken: pass } : base;
}

export function verificationState(token, status) {
  if (!status.verified) return "unverified";
  return validPass(token) && status.ownedByCaller ? "verified" : "locked";
}

export function badgeText(user) {
  return user?.verified === true ? "✓" : "";
}

function verifiedBadge(user, title = "Verified character") {
  const check = badgeText(user);
  if (!check) return null;
  const badge = span("verified-badge", check);
  badge.title = title;
  badge.setAttribute("role", "img");
  badge.setAttribute("aria-label", badge.title);
  return badge;
}

function savedCharacters(list, active) {
  const unique = new Map();
  for (const item of [...(Array.isArray(list) ? list : []), active]) {
    if (typeof item?.ign !== "string" || !validIgn.test(item.ign) || !worlds.includes(item.world)) continue;
    const { ign, world, photoUrl, job, level } = item;
    const saved = { ign, world, photoUrl, job, level };
    if (typeof item.guild?.name === "string" && item.guild.name.trim()) {
      saved.guild = { name: item.guild.name, emblem: item.guild.emblem };
    }
    unique.set(characterKey(item), saved);
  }
  return [...unique.values()];
}

function loadProfile() {
  const saved = json(read(profileKey));
  if (typeof saved?.ign !== "string" || !validIgn.test(saved.ign) || !worlds.includes(saved.world)) return null;
  return withVerification(saved, verifiedTokenFor(saved));
}

let profile = loadProfile();
let characters = savedCharacters(json(read(charactersKey)), profile);
// Older profiles may carry their only verification pass on the active character.
if (profile?.verified && !savedPass(profile)) {
  save(passesKey, updatedPasses(read(passesKey), profile, profile.verifiedToken));
}
if (profile && JSON.stringify(characters) !== read(charactersKey)) save(charactersKey, JSON.stringify(characters));
let playerId = read("ml_player_id");
function getWebClientId() {
  playerId ||= read("ml_player_id");
  if (!playerId) {
    playerId = `web_${crypto.randomUUID()}`;
    save("ml_player_id", playerId);
  }
  return playerId;
}

function actor(world, character = profile) {
  return {
    id: getWebClientId(), name: character?.ign, ign: character?.ign, maplePhotoUrl: character?.photoUrl,
    ...(Number.isInteger(character?.level) && character.level > 0 ? { level: character.level } : {}),
    verifiedToken: character?.world === world ? character?.verifiedToken : undefined,
  };
}

function renderProfile() {
  const pill = byId("queueProfile");
  const world = profile?.world.toLowerCase() || "";
  if (world !== pill.dataset.world) {
    pill.dataset.world = world;
    if (world) pill.dispatchEvent(new Event("worldchange"));
  }
  pill.dispatchEvent(new Event("profilechange"));
  pill.title = profile ? `${profile.ign} · ${profile.world}` : "Link IGN";
  if (profile) {
    pill.replaceChildren(avatar(profile, profile.world), span("ign", profile.ign), el("small", "", profile.world));
    if (profile.verified) pill.querySelector(".ign").after(verifiedBadge(profile));
  } else pill.replaceChildren(icon("link"), "Link IGN");
}

const ignInput = name => {
  const field = input(name, { placeholder: "Character name", pattern: "[A-Za-z0-9]{2,13}", maxLength: 13 });
  field.onblur = () => { field.value = field.value.trim(); };
  return field;
};
const worldSelect = world => select(worlds.map(name => [name, name]), world || "Windia");
const channelInput = ch => input(ch, { type: "number", min: 1, max: 40, placeholder: "1–40" });

export function channelNumber(value) {
  const ch = Number(value);
  if (!Number.isInteger(ch) || ch < 1 || ch > 40) throw new Error("Enter a channel from 1–40.");
  return ch;
}

const lookup = (ign, world) => request(`/classicrank?${new URLSearchParams({ ign, world })}`);

let activationRev = 0;
const capError = "Remove a saved character first. You can save up to 8.";
const atCapacity = character => characters.length >= maxCharacters &&
  !characters.some(item => characterKey(item) === characterKey(character));

function upsertCharacter(character) {
  const updated = savedCharacters(characters, character);
  if (updated.length > maxCharacters) throw new Error(capError);
  characters = updated;
  save(charactersKey, JSON.stringify(characters));
}

function setProfile(character, { adopt = false, explicit = true } = {}) {
  upsertCharacter(character);
  if (explicit) activationRev++;
  profile = character;
  if (profile) save(profileKey, JSON.stringify(profile));
  else {
    try { localStorage.removeItem(profileKey); }
    catch { notify("Couldn’t remove the saved character from this browser."); }
  }
  renderProfile();
  if (room?.state) {
    profileChanged(room);
    if (adopt) maybeAdoptGuest(room);
  }
}

const lockedWarning = "This IGN is ✓ Verified by another player and can't be claimed.";

const syncing = new Set();

// The unverified payload is only a local capacity / notice hint. Trust only the server response.
function handoffHint(token) {
  const payload = /^mlh1\.([\w-]{1,4096})\.[\w-]+$/.exec(token)?.[1];
  if (!payload) return null;
  try {
    const { ign, w } = JSON.parse(atob(payload.replaceAll("-", "+").replaceAll("_", "/")));
    if (typeof ign === "string" && validIgn.test(ign) && worlds.includes(w)) return { ign, world: w };
  } catch { /* Let the service validate malformed tokens. */ }
  return null;
}

async function redeemHandoff(token, bundled = false) {
  if (syncing.has(token)) return;
  syncing.add(token);
  const rev = ++activationRev;
  const hint = handoffHint(token);
  const welcome = byId("tourWelcome");
  welcome.dataset.syncing = "1";
  welcome.hidden = true;
  try {
    if (hint && atCapacity(hint)) {
      return notify("You already have 8 saved characters — remove one first, then run /map verify in Discord for a fresh link.");
    }
    const result = await request("/verify/handoff", { token, ownerId: `web:${getWebClientId()}` });
    const { ign, world, verifiedToken } = result;
    if (typeof ign !== "string" || !validIgn.test(ign) || !worlds.includes(world) || !validPass(verifiedToken)) {
      throw new Error("Invalid handoff");
    }
    const existing = characters.find(item => characterKey(item) === characterKey(result));
    const character = { ...existing, ign, world };
    for (const key of ["photoUrl", "level", "job", "guild"]) {
      if (result[key] != null) character[key] = result[key];
    }
    if (character.guild) {
      const { name, emblem } = character.guild;
      character.guild = { name, emblem: isGuildEmblemUrl(emblem) ? emblem : undefined };
    }
    savePass(character, verifiedToken, { activate: rev === activationRev, syncMetadata: true });
    save("ml_tour_seen", "1");
    if (!room) renderListings();
    notify(`✓ Synced verified character ${ign} (${world}) from Discord`);
  } catch (err) {
    if (err.message === capError) return notify(capError);
    if (err.status === 401) {
      if (bundled && (profile?.verified || (hint && savedPass(hint)))) return;
      return notify("Discord sync link expired — run /map verify in Discord for a fresh link, or verify via whisper.");
    }
    const reason = err.status === 403 ? "Discord sync link revoked"
      : err.status === 429 ? "Too many sync attempts. Wait a moment" : "Couldn’t sync from Discord";
    notify(`${reason} — run /map verify in Discord for a fresh link, or verify via whisper.`);
  } finally {
    syncing.delete(token);
    if (!syncing.size) {
      delete welcome.dataset.syncing;
      welcome.dispatchEvent(new Event("syncend"));
    }
  }
}

function savePass(character, token, { activate = false, syncMetadata = false, adopt = true } = {}) {
  save(passesKey, updatedPasses(read(passesKey), character, token));
  if (activate) setProfile(withVerification(character, token), { adopt });
  else if (profile && characterKey(profile) === characterKey(character)) {
    setProfile(withVerification(syncMetadata ? character : profile, token), { adopt: Boolean(token), explicit: false });
  } else if (syncMetadata) upsertCharacter(character);
}

async function releasePass(character) {
  await request("/verify/release", { verifiedToken: character.verifiedToken });
  savePass(character, null);
}

async function checkPass({ ign, world }, token) {
  const status = await request(`/verify/status?${new URLSearchParams({ ign, world })}`, undefined, token);
  return verificationState(token, status);
}

async function refreshPass(character) {
  const state = await checkPass(character, character.verifiedToken);
  if (character.verifiedToken && state !== "verified" && savedPass(character) === character.verifiedToken) {
    savePass(character, null);
    const dialog = byId("queueDialog");
    if (dialog.open && dialog.querySelector(".characters:not(.character-lookup)")) characterDialog();
  }
  return state;
}

export function codeExpiry(expiresAt, now = Date.now()) {
  const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  return seconds ? `Expires in ${Math.floor(seconds / 60)}m ${seconds % 60}s` : "Code expired";
}

function whisperExpiry({ expiresAt, expiresIn }) {
  if (Number.isFinite(expiresAt)) return expiresAt < 1e12 ? expiresAt * 1000 : expiresAt;
  const parsed = typeof expiresAt === "string" ? Date.parse(expiresAt) : NaN;
  if (Number.isFinite(parsed)) return parsed;
  const seconds = Number(expiresIn);
  return Number.isFinite(seconds) && seconds > 0 ? Date.now() + seconds * 1000 : NaN;
}

function verificationPanel(card, character, linkOnSuccess) {
  const { signal } = modalController;
  const { ign, world } = character;
  const identity = { ownerId: `web:${getWebClientId()}`, ign, world };
  const credit = el("a", "verify-credit", "Verification powered by ClassicRank");
  credit.href = "https://classicrank.com/";
  credit.target = "_blank";
  credit.rel = "noopener noreferrer";
  const clock = span("expires");
  const heard = el("p", "verify-heard");
  heard.setAttribute("role", "alert");
  const note = el("p", "verify-note");
  note.setAttribute("role", "status");
  const error = el("p", "error");
  error.setAttribute("role", "alert");
  const check = button("Check now", () => run("poll"), "bare");
  const swap = button("Try another Scanner", () => run("swap"), "bare");
  const retryCode = button("New code", () => run("start"), "bare");
  let challenge, active, pollTimer, clockTimer, finished = false;

  function step(number, title, value, hint) {
    const code = el("code", "", value);
    const copy = button("Copy", async () => {
      try {
        await navigator.clipboard.writeText(value);
        copy.textContent = "Copied";
      } catch {
        copy.textContent = "Select text";
        window.getSelection()?.selectAllChildren(code);
      }
    }, "small");
    copy.onblur = () => { copy.textContent = "Copy"; };
    copy.setAttribute("aria-label", `Copy ${value}`);
    return div("stack verify-step", el("h3", "", span("num", number), title),
      div("flex verify-code", code, copy), el("p", "", hint));
  }

  function pause() {
    clearInterval(pollTimer);
    clearInterval(clockTimer);
    pollTimer = clockTimer = undefined;
    active?.abort();
    active = null;
  }

  function finish(message, retry) {
    pause();
    finished = true;
    challenge = null;
    message.setAttribute("role", "status");
    card.replaceChildren(message, ...(retry ? [button(retry, () => run("start"), "orange")] : []), credit);
  }

  function expire() {
    finish(el("p", "error", "Code expired. Get a new code to try again."), "Get new code");
  }

  function tick() {
    clock.textContent = codeExpiry(challenge.expiresAt);
    if (Date.now() >= challenge.expiresAt && !active) expire();
  }

  function pending(result, fresh) {
    const expiresAt = whisperExpiry(result);
    if (!result.scanner || !result.code || !Number.isFinite(expiresAt)) {
      throw new Error("Missing whisper instructions. Please try again.");
    }
    if (challenge?.scanner !== result.scanner || challenge?.code !== result.code) {
      card.replaceChildren(
        step("1", "Whisper the ClassicRank Scanner", "/w " + result.scanner, "Press Enter to target the Scanner"),
        step("2", "Send your verification code", result.code, "Send as a second message — censored in game? Click New code."),
        div("line verify-status", span("flex", span("dot"), "Waiting for whisper…"), clock),
        heard, note, error, div("line", check, swap, retryCode), credit);
    }
    // Only start is guaranteed to return the check token. Keep it local to this dialog.
    const checkToken = result.checkToken ?? (fresh ? undefined : challenge?.checkToken);
    challenge = { scanner: result.scanner, code: result.code, expiresAt, checkToken };
    heard.textContent = result.heard?.message || "";
    note.textContent = result.note || "";
    error.textContent = "";
  }

  async function run(action) {
    if (signal.aborted || document.hidden || active || (finished && action !== "start")) return;
    if (action === "start") {
      finished = false;
      pause();
      if (!challenge) card.replaceChildren(el("p", "", "Finding a ClassicRank Scanner…"), credit);
    }
    const controller = new AbortController();
    active = controller;
    check.disabled = swap.disabled = retryCode.disabled = true;
    try {
      const body = action === "start" ? identity : { ...identity, code: challenge.code, checkToken: challenge.checkToken };
      const result = await request("/verify/" + action, body, undefined, controller.signal);
      if (controller.signal.aborted) return;
      if (result.status === "expired") return expire();
      if (result.status === "verified" && validPass(result.verifiedToken)) {
        try {
          savePass(character, result.verifiedToken, { activate: Boolean(linkOnSuccess), adopt: linkOnSuccess?.adopt });
        } catch (err) {
          return finish(el("p", "error", err.message));
        }
        if (linkOnSuccess) {
          pause();
          byId("queueDialog").close();
          notify(`✓ Verified · ${ign} on ${world}`);
          linkOnSuccess.resume?.();
          return;
        }
        return finish(el("p", "verify-success", `✓ Verified · ${ign} on ${world}`));
      }
      if (result.status !== "pending") throw new Error("Couldn’t confirm verification. Please try again.");
      pending(result, action === "start");
    } catch (err) {
      if (controller.signal.aborted) return;
      if (action === "swap" && err.status === 409) {
        // The challenge ended during the swap. Let poll collect the final result.
        active = null;
        return run("poll");
      }
      if (err.status === 409 && !(action === "start" && challenge)) return finish(el("p", "error", linkOnSuccess && action === "start"
        ? "Couldn't confirm by whisper here. Run /map verify in Discord, then press Sync ✓ to Website." : lockedWarning));
      if (action === "poll" && err.status === 404) return expire();
      if (action === "poll" && err.status === 403) return finish(el("p", "error", err.message));
      const message = err.code === "NO_SCANNER"
        ? (action === "swap" ? "No other Scanner is available right now." : `No Scanner is online in ${world} right now. Try again later.`)
        : err.message;
      if (!challenge) return finish(el("p", "error", message), "Try again");
      error.textContent = message;
    } finally {
      if (active === controller) {
        active = null;
        check.disabled = swap.disabled = retryCode.disabled = false;
        tick();
        if (!finished && !pollTimer) {
          pollTimer = setInterval(() => run("poll"), 2500);
          clockTimer = setInterval(tick, 1000);
        }
      }
    }
  }

  function resume() {
    if (!finished && !pollTimer) run(challenge ? "poll" : "start");
  }
  signal.addEventListener("abort", () => {
    pause();
    challenge = null;
  }, { once: true });
  document.addEventListener("visibilitychange", () => document.hidden ? pause() : resume(), { signal });
  window.addEventListener("pagehide", pause, { signal });
  window.addEventListener("pageshow", resume, { signal });
  resume();
}

function confirmRelease(character, remove) {
  const title = remove ? "Remove Character" : "Remove Verification";
  const actionLabel = remove ? "Unverify & Remove" : "Remove Verification";
  const form = modal(title, el("p", "",
    `Unverify ${character.ign} (${character.world})? Another player could claim this IGN until you verify it again.`));
  form.classList.add("release-confirm");
  const cancel = button("Cancel", () => characterDialog(), "bare");
  submit(form, actionLabel, async () => {
    cancel.disabled = true;
    try { await releasePass(character); }
    finally { cancel.disabled = false; }
    if (remove) removeCharacter(character);
    if (form.isConnected && byId("queueDialog").open) characterDialog();
  }, "danger");
  form.append(cancel);
}

function removeCharacter(character) {
  const index = characters.findIndex(item => characterKey(item) === characterKey(character));
  if (index < 0) return;
  characters.splice(index, 1);
  const next = characters[index] || characters[0];
  if (profile && characterKey(profile) === characterKey(character)) {
    setProfile(next ? withVerification(next, verifiedTokenFor(next)) : null);
  } else save(charactersKey, JSON.stringify(characters));
}

function verifyCharacter(character, linkOnSuccess = false) {
  const card = div("stack verify-card");
  const back = button("Back to Characters", () => characterDialog(), "bare");
  modal("Verify Character", div("flex", avatar(character, character.world),
    el("strong", "", character.ign), character.world), card, back);
  verificationPanel(card, character, linkOnSuccess);
  card.tabIndex = -1;
  card.focus();
}

export function isGuildEmblemUrl(url) {
  return typeof url === "string" && !url.includes("..") && !url.includes("/.")
    && /^https:\/\/classicrank\.com\/assets\/guildmarks\/[A-Za-z0-9._@-]+(?:\/[A-Za-z0-9._@-]+)*\.png$/.test(url);
}

function characterGuild(guild) {
  if (!guild?.name) return null;
  const label = span("character-guild");
  label.title = guild.name;
  if (isGuildEmblemUrl(guild.emblem)) {
    const image = el("img", "member-emblem");
    image.width = image.height = 16;
    image.alt = "";
    image.loading = "lazy";
    image.decoding = "async";
    image.onerror = () => image.remove();
    image.src = guild.emblem;
    label.append(image);
  }
  label.append(guild.name);
  return label;
}

function characterName(item) {
  const head = span("character-head", el("strong", "", item.ign), verifiedBadge(item, "Verified"),
    item.world ? span("character-world", item.world) : null);
  const guild = characterGuild(item.guild);
  return span("character-name", head, guild ? el("small", "character-meta", guild) : null);
}

function characterDialog(adding = false) {
  const form = modal("Your Characters");
  form.classList.add("characters");
  if (room?.state?.status === "active") {
    form.append(el("p", "", "Switching keeps your current spot. Leave and rejoin to use your new character."));
  }
  for (const item of characters) {
    const character = withVerification(item, verifiedTokenFor(item));
    const active = profile && characterKey(profile) === characterKey(item);
    const name = characterName(character);
    name.title = [item.ign, item.world, item.guild?.name].filter(Boolean).join(" · ");
    const choose = button(name, () => {
      setProfile(character);
      if (character.verified) refreshPass(character).catch(() => {});
      byId("queueDialog").close();
      notify(`Switched to ${item.ign} · ${item.world}`);
    }, "character-choice");
    choose.prepend(avatar(item, item.world));
    choose.disabled = Boolean(active);
    if (!active) choose.title = `Switch to ${item.ign} · ${item.world}`;
    if (active) choose.append(span("active-label", "Active"));
    const verify = character.verified
      ? button("Unverify", () => confirmRelease(character, false), "bare")
      : button("Verify", () => verifyCharacter(character), "bare");
    const remove = button("Remove", () => {
      if (character.verified) return confirmRelease(character, true);
      removeCharacter(character);
      characterDialog();
    }, "bare danger");
    form.append(div("character-row", choose, div("character-actions", verify, remove)));
  }
  if (characters.length >= maxCharacters) {
    form.append(el("p", "", "8 characters saved. Remove one to add another."));
  } else if (adding || !characters.length) {
    const name = ignInput("");
    const server = worldSelect(profile?.world);
    form.append(el("p", "", "Look up your character on ClassicRank to make it active."),
      div("pair", field("In-game name", name), field("World", server)));
    const link = characterLookup(form, name, server);
    submit(form, "Link Character", async () => {
      if (!await link()) return false;
      characterDialog();
    });
    name.focus();
  } else {
    form.append(button("+ Add Character", () => characterDialog(true), "orange"));
  }
}

// Both the link dialog and New Queue can change the active character.
function characterLookup(form, name, server, continuation = {}) {
  const previous = profile;
  const warning = el("p", "error");
  form.classList.add("character-lookup");
  const prompt = div("stack ownership");
  prompt.setAttribute("aria-live", "polite");
  form.append(prompt, warning);
  let timer, revision = 0;
  async function resolve(current, focus = false) {
    const { character, guild, isVerifiedBySomeone } = await lookup(name.value, server.value);
    if (guild !== undefined) character.guild = guild;
    if (atCapacity(character)) throw new Error(capError);
    const token = verifiedTokenFor(character);
    const state = token ? await checkPass(character, token) : "unverified";
    if (state === "locked" || (isVerifiedBySomeone && !token)) {
      if (current !== revision || !form.isConnected) return;
      const verify = button("Verify via Whisper", () => verifyCharacter(character, continuation), "orange");
      prompt.replaceChildren(
        el("strong", "", `${character.ign} (${character.world}) is already ✓ Verified on Discord or another device.`),
        el("p", "", "Is this your character? Link this browser with a quick in-game whisper, or run /map verify in Discord and click ",
          el("strong", "", "Sync ✓ to Website"), " in MapleQueue."), verify);
      if (focus) verify.focus();
      return;
    }
    return withVerification(character, state === "verified" ? token : null);
  }
  function preview() {
    clearTimeout(timer);
    const current = ++revision;
    warning.textContent = "";
    prompt.replaceChildren();
    if (name.disabled || !validIgn.test(name.value)) return;
    timer = setTimeout(async () => {
      if (!form.isConnected || current !== revision) return;
      try { await resolve(current); }
      catch (err) { if (current === revision) warning.textContent = err.message; }
    }, 500);
  }
  name.oninput = preview;
  server.addEventListener("change", preview);
  preview();
  return async () => {
    clearTimeout(timer);
    const current = ++revision;
    warning.textContent = "";
    const character = await resolve(current, true);
    if (!form.isConnected || !byId("queueDialog").open) return;
    if (current !== revision || previous !== profile) throw new Error("Character changed. Please check the IGN and try again.");
    if (!character) return;
    if (!character.verified && verifiedTokenFor(character)) {
      save(passesKey, updatedPasses(read(passesKey), character, null));
    }
    setProfile(character, { adopt: continuation.adopt ?? true });
    return character;
  };
}

function linkProfile(world, next) {
  const name = ignInput(profile?.ign || "");
  const server = worldSelect(world);
  server.disabled = true;
  const form = modal("Link IGN", el("p", "", "Look up your MapleStory Classic character on ClassicRank."),
    field("In-game name", name), field("World", server));
  // The resumed join handles guest adoption in the same server action.
  const link = characterLookup(form, name, server, { resume: next, adopt: false });
  submit(form, "Link IGN", async () => {
    const character = await link();
    if (!character) return false;
    notify(`Linked ${character.ign} · ${character.world}`);
    next();
  });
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
  ["dv2", "Dangerous Valley II", 1.27, [["Top", .44, .22], ["Mid", .5, .54], ["Bot-Left", .28, .89], ["Bot-Right", .74, .89]]],
  ["tomb", "Dilapidated Tomb", 1.17, [["Top", .38, .28], ["Mid", .44, .46], ["Lower", .6, .7], ["Bot", .58, .89]]],
].map(([slug, name, aspect, points]) => ({
  slug, name, aspect, spots: points.map(([label, x, y]) => ({ label, x, y })),
}));
const custom = { slug: "custom", name: "Custom Map" };
let recentError = "";
let refreshId = 0;
let presetsRequested = false;
let room = null;
let buddies = [];

function renderBuddies() {
  buddies = parseBuddies(read(buddyKey));
  const count = byId("savedBuddyCount");
  count.textContent = buddies.length;
  count.hidden = !buddies.length;
  byId("buddyEmpty").hidden = !!buddies.length;
  if (room?.state) renderRoom(room);
}

export function recentRooms(value, now = Date.now()) {
  const entries = json(value);
  if (!Array.isArray(entries)) return [];
  const unique = new Map();
  for (const entry of entries) {
    if (entry?.status !== "active" || typeof entry.code !== "string"
      || !/^[a-z0-9_-]{4,24}$/.test(entry.code) || unique.has(entry.code) || entry.expiresAt <= now) continue;
    unique.set(entry.code, entry);
  }
  return [...unique.values()].slice(0, 6);
}

// Keep the browser's order and allowlist. Never cache server routing data or credentials.
export function refreshedRooms(saved, results, now = Date.now()) {
  const matches = new Map(results.map(entry => [entry.code, entry]));
  return saved.flatMap(({ code }) => {
    const entry = matches.get(code);
    if (entry?.status !== "active" || entry.expiresAt <= now) return [];
    const { mapName, mapSlug, ch, world, source, status, activeCount, spotCount, queueCount, expiresAt } = entry;
    return [{ code, mapName, mapSlug, ch, world, source, status, activeCount, spotCount, queueCount, expiresAt }];
  });
}

const recents = () => recentRooms(read(recentKey));

export function recentPath(saved, currentCode) {
  const codes = saved.map(entry => entry.code).filter(code => code !== currentCode);
  return codes.length ? `/rooms?codes=${codes.join(",")}` : null;
}

// Auto-closed rooms can still carry the old active deadline. Retention starts at close.
function closedRoomExpired(state) {
  const deadline = Number.isFinite(state.updatedAt) ? state.updatedAt + 24 * 60 * 60 * 1000 : state.expiresAt;
  return state.status === "closed" && deadline <= Date.now();
}

function remember({ code, state, canManage }) {
  if (!state || (state.status === "closed" && !canManage)) forgetRoomSession(code);
  const entries = recents().filter(item => item.code !== code);
  if (state?.status === "active") {
    const { mapName, mapSlug, ch, world, source, status, spots, queue } = state;
    entries.unshift({ code, mapName, mapSlug, ch, world, source, status,
      activeCount: spots.filter(s => s.occupant).length, spotCount: spots.length, queueCount: queue.length });
  }
  save(recentKey, JSON.stringify(entries.slice(0, 6)));
}

async function refreshRooms() {
  const id = ++refreshId;
  const saved = recents();
  // The open room has a fresher WebSocket feed than the lookup endpoint.
  const path = recentPath(saved, room?.code);
  try {
    const results = path ? (await request(path)).rooms : [];
    if (id !== refreshId) return;
    const refreshed = refreshedRooms(saved, results);
    // The public directory cannot tell whether our signed session can reopen a closed room.
    for (const { code, expiresAt } of results) {
      if (code !== room?.code && saved.some(entry => entry.code === code) && expiresAt <= Date.now()) {
        forgetRoomSession(code);
      }
    }
    const entries = recents().flatMap(entry => {
      if (entry.code === room?.code || !saved.some(item => item.code === entry.code)) return [entry];
      return refreshed.filter(item => item.code === entry.code);
    });
    if (read(recentKey) !== JSON.stringify(entries)) save(recentKey, JSON.stringify(entries));
    recentError = "";
  } catch (err) {
    if (id !== refreshId) return;
    recentError = err.message;
  }
  if (!room) renderListings();
}

// Mirror MAP_SCHEMATICS in maplequeue/src/schematics.ts. See docs/MAP_REDRAW_GUIDE.md.
const CRIMSON = {
  bgTop: "#2a1420",
  bgBottom: "#120a14",
  wall: "#4a1a1c",
  wallEdge: "#7d2f27",
  deck: "#3b2230",
  deckTop: "#c99a8c",
  rope: "#b9a06a",
  ladder: "#8fa05a",
  accent: "#8d5bd6"
};

const MOSS = {
  bgTop: "#14211d",
  bgBottom: "#090f0d",
  wall: "#233029",
  wallEdge: "#3d5346",
  deck: "#3a3420",
  deckTop: "#56a84a",
  rope: "#c9c2a6",
  ladder: "#7fa66a",
  accent: "#c7a24a"
};

const SANDSTONE = {
  bgTop: "#2e2119",
  bgBottom: "#140e0b",
  wall: "#a4713f",
  wallEdge: "#dba867",
  deck: "#8a5a32",
  deckTop: "#f0cf8e",
  rope: "#d9c9a0",
  ladder: "#c98f4e",
  accent: "#6f9b52"
};

const CRYPT = {
  bgTop: "#201228",
  bgBottom: "#0d0812",
  wall: "#3c1621",
  wallEdge: "#6a2a33",
  deck: "#32203a",
  deckTop: "#d0ac98",
  rope: "#b9a06a",
  ladder: "#9a9a5e",
  accent: "#9a62e0"
};

const deck = (x1, x2, y, kind = "deck") => ({
  x1,
  y1: y,
  x2,
  y2: y,
  kind
});
const floor = (x1, x2, y) => deck(x1, x2, y, "floor");
const stone = (x1, x2, y) => deck(x1, x2, y, "stone");
const ramp = (x1, y1, x2, y2) => ({
  x1,
  y1,
  x2,
  y2,
  kind: "deck"
});
const climb = (x, y1, y2) => ({ x, y1, y2 });
const box = (x1, y1, x2, y2) => [
  [x1, y1],
  [x2, y1],
  [x2, y2],
  [x1, y2]
];

const blueprints = {
  pd3: {
    theme: CRIMSON,
    walls: [
      // Upper chamber ceiling, ramp tunnel roof, and lower cavern shell
      [[0, 0.08], [0.24, 0.09], [0.3, 0.13], [0.54, 0.135], [0.62, 0.17], [0.78, 0.175], [0.98, 0.25], [0.98, 0.39], [1, 0.39], [1, 0.04], [0, 0.04]],
      [[0.1, 0.57], [0.2, 0.55], [0.2, 0.64], [0.18, 0.89], [0.13, 0.915], [0.04, 0.915], [0.04, 0.72]],
      [[0.22, 0.68], [0.38, 0.68], [0.44, 0.645], [0.62, 0.635], [0.6, 0.62], [0.4, 0.625], [0.34, 0.66], [0.22, 0.66]],
      box(0.975, 0.63, 1, 0.89)
    ],
    platforms: [
      deck(0, 0.2, 0.213),
      ramp(0.2, 0.213, 0.27, 0.242),
      deck(0.27, 0.49, 0.242),
      ramp(0.49, 0.242, 0.6, 0.305),
      deck(0.6, 0.67, 0.305),
      deck(0.7, 0.98, 0.39),
      ramp(0.25, 0.64, 0.7, 0.39),
      deck(0.18, 0.26, 0.64),
      deck(0.38, 0.55, 0.775),
      ramp(0.55, 0.775, 0.68, 0.76),
      deck(0.68, 0.93, 0.76),
      stone(0.82, 0.91, 0.662),
      floor(0.19, 0.97, 0.885),
      floor(0.04, 0.13, 0.915),
      ramp(0.13, 0.915, 0.19, 0.885)
    ],
    ropes: [climb(0.61, 0.18, 0.3), climb(0.197, 0.64, 0.885)],
    ladders: [climb(0.44, 0.775, 0.865)],
    portals: [[0.06, 0.213], [0.9, 0.662]]
  },
  rotting2: {
    theme: { ...CRIMSON, bgTop: "#241b2c", bgBottom: "#0f0c16" },
    walls: [box(0.12, 0.03, 0.2, 0.945), box(0.8, 0.03, 0.88, 0.945), box(0.2, 0.03, 0.8, 0.045)],
    platforms: [
      floor(0.2, 0.8, 0.13),
      deck(0.42, 0.8, 0.217),
      deck(0.2, 0.66, 0.307),
      deck(0.36, 0.8, 0.399),
      deck(0.2, 0.66, 0.492),
      deck(0.36, 0.8, 0.58),
      deck(0.2, 0.66, 0.67),
      deck(0.3, 0.8, 0.764),
      deck(0.2, 0.66, 0.857),
      floor(0.2, 0.8, 0.945)
    ],
    ropes: [climb(0.62, 0.13, 0.217), climb(0.62, 0.307, 0.385), climb(0.62, 0.492, 0.565), climb(0.62, 0.67, 0.75), climb(0.62, 0.857, 0.94)],
    ladders: [climb(0.39, 0.217, 0.295), climb(0.39, 0.399, 0.475), climb(0.39, 0.58, 0.655), climb(0.39, 0.764, 0.84)],
    portals: [[0.3, 0.13]],
    zoneBands: [0.03, 0.945]
  },
  sleepy3: {
    theme: MOSS,
    walls: [box(0, 0.86, 1, 1), [[0.62, 0.86], [0.63, 0.76], [0.69, 0.73], [0.8, 0.735], [0.84, 0.77], [0.85, 0.86]]],
    platforms: [
      deck(0.08, 0.48, 0.125),
      stone(0.13, 0.22, 0.27),
      deck(0.2, 0.87, 0.38),
      deck(0.2, 0.87, 0.53),
      deck(0.2, 0.87, 0.7),
      floor(0, 1, 0.86)
    ],
    ropes: [climb(0.21, 0.125, 0.27), climb(0.45, 0.38, 0.51), climb(0.28, 0.53, 0.68), climb(0.77, 0.53, 0.68), climb(0.28, 0.7, 0.84), climb(0.84, 0.7, 0.86)],
    ladders: [climb(0.32, 0, 0.125)],
    portals: [[0.1, 0.86]]
  },
  sleepy4: {
    theme: MOSS,
    walls: [
      box(0, 0.82, 1, 1),
      // Ruined archway and carved stone silhouette
      [[0.3, 0.82], [0.31, 0.73], [0.39, 0.705], [0.47, 0.73], [0.48, 0.82], [0.43, 0.82], [0.43, 0.76], [0.35, 0.76], [0.35, 0.82]],
      [[0.57, 0.82], [0.58, 0.68], [0.66, 0.65], [0.76, 0.655], [0.8, 0.7], [0.88, 0.69], [0.9, 0.82]],
      box(0.11, 0.72, 0.16, 0.82)
    ],
    platforms: [deck(0.66, 0.94, 0.16), deck(0.07, 0.61, 0.39), deck(0.07, 0.61, 0.62), floor(0, 1, 0.82)],
    ropes: [climb(0.66, 0.17, 0.64), climb(0.15, 0.39, 0.59), climb(0.21, 0.62, 0.78)],
    ladders: [climb(0.76, 0, 0.16)],
    portals: [[0.9, 0.82]]
  },
  dv2: {
    theme: SANDSTONE,
    walls: [
      // Sculpted canyon pillars
      [[0.07, 0.22], [0.27, 0.22], [0.25, 0.31], [0.23, 0.4], [0.26, 0.54], [0.3, 0.57], [0.25, 0.66], [0.245, 0.78], [0.28, 0.9], [0.1, 0.9], [0.085, 0.78], [0.07, 0.66], [0.09, 0.53], [0.065, 0.42], [0.08, 0.32]],
      [[0.71, 0.22], [0.84, 0.22], [0.87, 0.34], [0.85, 0.45], [0.9, 0.53], [0.91, 0.66], [0.93, 0.76], [0.97, 0.83], [0.79, 0.83], [0.78, 0.68], [0.75, 0.58], [0.69, 0.54], [0.72, 0.45], [0.7, 0.34]],
      // High bridge arch and mid-bridge rock hangings
      [[0.27, 0.22], [0.71, 0.22], [0.7, 0.34], [0.65, 0.3], [0.62, 0.34], [0.58, 0.27], [0.54, 0.32], [0.49, 0.26], [0.44, 0.235], [0.35, 0.25], [0.3, 0.3], [0.25, 0.31]],
      [[0.42, 0.54], [0.65, 0.54], [0.62, 0.64], [0.59, 0.6], [0.56, 0.66], [0.52, 0.59], [0.47, 0.61], [0.45, 0.56]],
      [[0, 0.9], [0.72, 0.9], [0.8, 0.83], [1, 0.83], [1, 1], [0, 1]]
    ],
    platforms: [
      deck(0.07, 0.84, 0.22),
      stone(0.31, 0.41, 0.36),
      deck(0.1, 0.65, 0.54),
      deck(0.67, 0.88, 0.54),
      stone(0.36, 0.43, 0.69),
      stone(0.43, 0.49, 0.73),
      deck(0.5, 0.64, 0.775),
      stone(0.65, 0.71, 0.73),
      stone(0.71, 0.78, 0.69),
      floor(0, 0.72, 0.9),
      ramp(0.72, 0.9, 0.8, 0.83),
      floor(0.8, 1, 0.83)
    ],
    ropes: [climb(0.39, 0.22, 0.36), climb(0.34, 0.36, 0.54)],
    ladders: [climb(0.57, 0.775, 0.855)],
    portals: [[0.86, 0.83]]
  },
  tomb: {
    theme: CRYPT,
    walls: [box(0.09, 0.02, 0.16, 0.91), box(0.43, 0.02, 0.49, 0.91), box(0.74, 0.02, 0.8, 0.91), box(0.86, 0.02, 0.91, 0.91)],
    platforms: [
      deck(0.12, 0.32, 0.26),
      deck(0.31, 0.82, 0.3),
      deck(0.11, 0.63, 0.48),
      deck(0.74, 0.91, 0.55),
      stone(0.575, 0.605, 0.535),
      stone(0.685, 0.715, 0.535),
      stone(0.63, 0.66, 0.565),
      stone(0.575, 0.605, 0.6),
      stone(0.685, 0.715, 0.6),
      stone(0.63, 0.66, 0.63),
      stone(0.575, 0.605, 0.663),
      stone(0.685, 0.715, 0.663),
      stone(0.63, 0.66, 0.692),
      deck(0.13, 0.39, 0.66),
      deck(0.41, 0.9, 0.72),
      deck(0.1, 0.22, 0.78),
      floor(0.09, 0.91, 0.91)
    ],
    ropes: [climb(0.37, 0.3, 0.48), climb(0.158, 0.48, 0.66), climb(0.405, 0.48, 0.72)],
    ladders: [climb(0.14, 0.26, 0.42), climb(0.26, 0.66, 0.89), climb(0.51, 0.72, 0.89), climb(0.8, 0.72, 0.89)],
    portals: [[0.86, 0.91]]
  }
};

function architecture(plan, aspect) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const width = aspect * 1000;
  svg.setAttribute("viewBox", `0 0 ${width} 1000`);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("class", "architecture");
  function path(kind, points, close = false) {
    const shape = document.createElementNS(ns, "path");
    shape.setAttribute("class", kind);
    const coords = points.map(([x, y]) => `${Math.round(x * width)} ${Math.round(y * 1000)}`);
    shape.setAttribute("d", "M" + coords.join("L") + (close ? "Z" : ""));
    svg.append(shape);
  }
  for (const wall of plan.walls) path("wall", wall, true);
  for (const { x, y1, y2 } of plan.ropes) path("rope", [[x, y1], [x, y2]]);
  for (const { x, y1: top, y2: bottom } of plan.ladders) {
    const l = x - .014 / aspect, r = x + .014 / aspect;
    path("ladder", [[l, bottom], [l, top], [r, top], [r, bottom]]);
    for (let y = top + .022; y < bottom; y += .022) path("rung", [[l, y], [r, y]]);
  }
  for (const { x1, y1, x2, y2, kind } of plan.platforms) {
    const depth = kind === "floor" ? .033 : kind === "stone" ? .014 : .022;
    path(kind, [[x1, y1], [x2, y2], [x2, y2 + depth], [x1, y1 + depth]], true);
    path("rim", [[x1, y1], [x2, y2]]);
  }
  for (const [x, y] of plan.portals) {
    const radius = .018 / aspect;
    path("portal", [[x - radius, y], [x - radius, y - .035], [x, y - .05], [x + radius, y - .035], [x + radius, y]], true);
  }
  return svg;
}

function schematic(spots, preset) {
  const base = span("schematic");
  base.setAttribute("aria-hidden", "true");
  const plan = preset && blueprints[preset.slug];
  if (plan) {
    for (const [key, color] of Object.entries(plan.theme)) base.style.setProperty(`--map-${key}`, color);
    base.append(architecture(plan, preset.aspect));
    return { base, platforms: [] };
  }
  const platforms = spots.map((spot, i) => {
    const platform = span(`platform color-${i}`);
    place(platform, spot);
    base.append(platform);
    return platform;
  });
  return { base, platforms };
}

export function thumbnail(slug) {
  const tile = span("thumb", icon("hills"));
  tile.dataset.map = slug;
  const preset = presets.find(p => p.slug === slug);
  if (preset) {
    if (slug === "rotting2") {
      for (const { i, start, end } of zoneBands(preset.spots, blueprints[slug].zoneBands)) {
        const band = span(`zone color-${i}`);
        band.style.top = `${start * 100}%`;
        band.style.bottom = `${(1 - end) * 100}%`;
        tile.append(band);
      }
    }
    const { base } = schematic(preset.spots, preset);
    for (const [i, spot] of preset.spots.entries()) {
      const marker = span(`marker color-${i}`);
      place(marker, spot);
      base.append(marker);
    }
    base.style.setProperty("--aspect", preset.aspect);
    tile.prepend(base);
  } else tile.append(icon("layers"));
  return tile;
}

function renderListings() {
  const list = byId("recentQueues");
  if (!list) return;
  const focused = document.activeElement?.dataset;
  const entries = recents();
  list.replaceChildren();
  if (recentError) list.append(div("loading", recentError, button("Retry", refreshRooms)));
  for (const [index, entry] of entries.entries()) {
    const { code, mapSlug, mapName, ch, world, source, activeCount, spotCount, queueCount } = entry;
    const web = source === "web";
    const details = span("description", el("strong", "", mapName),
      span("meta", `Ch. ${ch} · ${world} ·`, icon(web ? "globe" : "discord"), web ? "Web" : "Discord"));
    const filled = span("filled");
    if (spotCount > 0 && spotCount <= 8) {
      const track = span("track");
      for (let i = 0; i < spotCount; i++) track.append(el("i", i < activeCount ? "on" : ""));
      filled.append(span("", el("b", "", `${activeCount}/${spotCount}`), " filled"), track);
    }
    const row = button(thumbnail(mapSlug), () => navigate({ code }), "listing");
    row.dataset.code = code;
    row.append(details, filled, span("waiting flex", queueCount == null ? "" : `${queueCount} waiting`),
      span("go flex", "Open", icon("right")));
    const dismiss = button(icon("cross"), () => {
      remember({ code });
      renderListings();
      const remaining = list.querySelectorAll(".dismiss");
      const next = remaining[Math.min(index, remaining.length - 1)] ?? list;
      if (next === list) list.tabIndex = -1;
      next.focus();
    }, "bare dismiss");
    dismiss.dataset.dismiss = code;
    dismiss.title = "Remove from Your Queues (clears saved session)";
    dismiss.setAttribute("aria-label", `Remove ${mapName} (Ch. ${ch} · ${world}) from Your Queues`);
    list.append(div("listing-row", row, dismiss));
    if (focused?.code === code) row.focus({ preventScroll: true });
    if (focused?.dismiss === code) dismiss.focus({ preventScroll: true });
  }
  if (!list.childElementCount) list.append(el("p", "loading", "No active queues yet — open a party link above or start a private queue below."));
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
  const go = el("button", "", "Join");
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
        remember({ code: route.code });
        error.textContent = "This queue has closed. Ask your party for a new link.";
      } catch (err) {
        if (err.status === 404 || err.status === 410) remember({ code: route.code });
        error.textContent = err.message;
      } finally {
        go.disabled = code.readOnly = false;
        go.textContent = "Join";
      }
      renderListings();
    } else error.textContent = "Enter a room code or a maplelounge.app room link.";
    code.setAttribute("aria-invalid", "true");
    code.focus();
  };
  const list = div("panel listings");
  list.id = "recentQueues";
  byId("queueView").replaceChildren(div("lobby",
    div("line", el("h2", "flex", span("dot"), "Your Queues"), join), error, list,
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

function newQueue(slug = presets[0].slug, draft = {}) {
  const map = select([...presets, custom].map(p => [p.slug, p.name]), slug);
  const name = input(draft.name ?? "", { placeholder: "Map name", maxLength: 56 });
  const labels = input(draft.labels ?? "Top, Mid, Bot", { maxLength: 208 });
  const fields = div("stack", field("Map name", name), field("Platform names · 1–8, separated by commas", labels));
  const preview = div("prefs");
  map.onchange = () => {
    fields.hidden = map.value !== "custom";
    name.disabled = labels.disabled = fields.hidden;
    const selected = presets.find(p => p.slug === map.value);
    preview.hidden = !selected;
    if (selected) preview.replaceChildren(...selected.spots.map((s, i) => spotPill(i, s.label)));
  };
  map.onchange();
  const ch = channelInput(draft.ch ?? 1);
  // A handoff may change the active profile while this draft is open.
  const initialCharacter = profile;
  const world = worldSelect(initialCharacter?.world);
  const ign = ignInput(initialCharacter?.ign || "");
  const character = field("Your IGN", ign);
  world.onchange = () => {
    character.hidden = ign.disabled = initialCharacter?.world === world.value;
  };
  world.onchange();
  const form = modal("New Queue", el("p", "", "Private by default — only players with the link can join."),
    field("Map", map), preview, fields, div("pair", field("Channel", ch), field("World", world)), character);
  const link = characterLookup(form, ign, world, {
    resume: () => newQueue(map.value, { name: name.value, labels: labels.value, ch: ch.value }),
  });
  const create = async () => {
    const body = { mapSlug: map.value, ch: channelNumber(ch.value), world: world.value, isPublic: false };
    if (body.mapSlug === "custom") {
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

const isRoomEntry = operation => operation === "join" || operation === "adopt_guest" || operation === "claim_leader";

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
      const openingProfile = profile;
      const data = initial || await fetchRoom(route);
      if (room !== current) return;
      updateRoomSession(current, data, operation);
      applyState(current, data.state, data);
      if (openingProfile !== profile) profileChanged(current);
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

function disconnect(current) {
  clearTimeout(current.retry);
  current.retry = null;
  clearInterval(current.ping);
  const socket = current.socket;
  current.socket = null;
  socket?.close();
}

function connection(current, status) {
  current.status = status;
  const label = byId("queueConnection");
  if (!label) return;
  label.classList.toggle("live", status === "Live");
  label.setAttribute("role", "img");
  label.title = status;
  label.setAttribute("aria-label", status);
}

function connect(current) {
  if (room !== current || current.socket || closedRoomExpired(current.state)) return;
  clearTimeout(current.retry);
  const retry = () => {
    disconnect(current);
    connection(current, "Reconnecting");
    const delay = Math.min(30000, 1000 * 2 ** current.retries++);
    current.retry = setTimeout(() => connect(current), delay);
  };
  let socket;
  try {
    socket = current.socket = new WebSocket(`${api.replace(/^http/, "ws")}/rooms/${current.code}/ws`);
  } catch { return retry(); }
  socket.onopen = () => {
    if (current.socket !== socket) return;
    connection(current, "Live");
    let lastSeen = Date.now();
    current.ping = setInterval(() => {
      if (Date.now() - lastSeen > 60000) return retry();
      if (socket.readyState === WebSocket.OPEN) socket.send("ping");
    }, 25000);
    socket.onmessage = event => {
      if (current.socket !== socket) return;
      lastSeen = Date.now();
      current.retries = 0;
      const update = json(event.data);
      if (update?.type === "state" && update.state) applyState(current, update.state);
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
const isOpen = spot => !spot.occupant && !spot.pendingOffer;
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
  if (!current.isMod && (!current.userId || current.userId !== current.state.leaderId)) revokeManagement(current);
  refreshPermissions(current);
  renderEdits(current);
}

function revokeManagement(current) {
  current.canManage = false;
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
  return err.status === 404 || err.status === 410 || (err.status === 403 && err.canManage === false);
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
    if (stale && !sameLeader(data.state, current.state)) {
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
  if (room !== current && !settled) return;
  const previous = current.serverState ?? current.state;
  if (previous && previous.roomId !== state.roomId) {
    if (current.pendingEdits) current.pendingEdits.length = 0;
    if (room === current) openRoom({ code: current.code });
    return;
  }
  // A socket echo can arrive before the signed join or adoption response.
  // Refresh controls for the new identity without replaying older room data.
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
  if (response || identityChanged || !previous || leaderChanged) {
    current.permissionRequest = null;
    // Retain an existing verified Leader grant only while the latest roster still matches.
    current.canManage = response?.canManage ?? Boolean(current.isMod ||
      (current.userId && current.userId === state.leaderId) ||
      (refreshIdentity && current.canManage && matchesCurrentLeader(state, profile)));
  }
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

const activeCharacterKey = () => profile ? characterKey(profile) : null;
const sameCredentials = previous => (previous ? characterKey(previous) : null) === activeCharacterKey() &&
  previous?.verifiedToken === profile?.verifiedToken;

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
  const actingProfile = profile;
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
    if (!entering || !data.sessionToken || !persist || !recents().some(r => r.code === current.code)) return;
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

const instantActions = new Set(["set_eta", "set_pref", "seat_move", "move_to_queue", "reorder_queue", "remove", "edit_ch"]);
const roomChanged = "The room changed. Check the roster and try again.";

function normalizePreferences(indices, count) {
  const spots = new Set((indices ?? []).filter(i => Number.isInteger(i) && i >= 0 && i < count));
  return spots.size === count ? [] : [...spots].sort((a, b) => a - b);
}

// Only patch copies of spot and queue records. Timers follow their occupant, not the platform.
function previewEdit(state, edit) {
  const { name, fields, userId, now } = edit;
  const { spotIndex, preferredSpots, scope = "all" } = fields;
  const dest = state.spots[spotIndex];
  if (name === "edit_ch") {
    if (edit.sent && state.ch === fields.newCh) return false;
    state.ch = fields.newCh;
  } else if (name === "set_eta") {
    if (dest?.occupant?.id !== fields.expectedOccupantId) return false;
    if (edit.sent && dest.leavingAt !== edit.previousEta) return false;
    dest.leavingAt = fields.minutes == null ? null : now + fields.minutes * 60000;
  } else if (name === "set_pref") {
    const entry = state.queue.find(q => q.user.id === userId);
    if (!entry) {
      if (fields.trainMinutes === undefined) return false;
      const offerSpot = state.spots.find(s => s.pendingOffer?.user.id === userId);
      if (!offerSpot?.pendingOffer) return false;
      // Drop obsolete spot preferences if an offer arrived before a coalesced edit was sent.
      if (!edit.sent && Array.isArray(preferredSpots)) edit.fields = { trainMinutes: fields.trainMinutes };
      const nextTrain = fields.trainMinutes && fields.trainMinutes > 0 ? fields.trainMinutes : null;
      const changed = (offerSpot.pendingOffer.trainMinutes ?? null) !== nextTrain;
      if (changed) {
        offerSpot.pendingOffer = { ...offerSpot.pendingOffer };
        if (nextTrain) offerSpot.pendingOffer.trainMinutes = nextTrain;
        else delete offerSpot.pendingOffer.trainMinutes;
      }
      if (edit.sent && !changed) return false;
      return true;
    }
    let changed = false;
    if (Array.isArray(preferredSpots)) {
      const seat = state.spots.find(s => s.occupant?.id === userId);
      const anyOther = Boolean(seat && !preferredSpots.length);
      const next = anyOther ? state.spots.filter(s => s !== seat).map(s => s.index)
        : normalizePreferences(preferredSpots, state.spots.length);
      const samePrefs = Boolean(entry.anyOtherSpot) === anyOther &&
        normalizePreferences(entry.preferredSpots, state.spots.length).join() === next.join();
      if (!samePrefs) {
        entry.preferredSpots = next;
        if (anyOther) entry.anyOtherSpot = true;
        else delete entry.anyOtherSpot;
        changed = true;
      }
    }
    if (fields.trainMinutes !== undefined) {
      const nextTrain = fields.trainMinutes && fields.trainMinutes > 0 ? fields.trainMinutes : null;
      if ((entry.trainMinutes ?? null) !== nextTrain) {
        if (nextTrain) entry.trainMinutes = nextTrain;
        else delete entry.trainMinutes;
        changed = true;
      }
    }
    if (edit.sent && !changed) return false;
  } else if (name === "reorder_queue") {
    const fromIdx = state.queue.findIndex(q => q.user.id === fields.targetUserId);
    const anchorIdx = state.queue.findIndex(q => q.user.id === fields.anchorUserId);
    if (fromIdx === -1 || anchorIdx === -1 || fromIdx === anchorIdx) return false;
    const adjustedAnchor = fromIdx < anchorIdx ? anchorIdx - 1 : anchorIdx;
    const insertAt = fields.position === "after" ? adjustedAnchor + 1 : adjustedAnchor;
    if (edit.sent && insertAt === fromIdx) return false;
    const [moved] = state.queue.splice(fromIdx, 1);
    state.queue.splice(insertAt, 0, moved);
  } else {
    const targetUserId = name === "leave" ? userId : name === "claim" ? dest?.pendingOffer?.user.id : fields.targetUserId;
    if (!targetUserId) return false;
    const from = state.spots.find(s => s.occupant?.id === targetUserId);
    const offered = state.spots.find(s => s.pendingOffer?.user.id === targetUserId);
    const waiting = state.queue.findIndex(q => q.user.id === targetUserId);
    const user = from?.occupant ?? offered?.pendingOffer.user ?? state.queue[waiting]?.user;
    if (!user) return false;
    if (edit.cancellingOffer && (!offered || offerKey(offered) !== edit.cancellingOffer)) return false;
    if (name === "claim") {
      if (!dest || offered !== dest) return false;
      const planned = offered.pendingOffer.trainMinutes;
      Object.assign(dest, { occupant: offered.pendingOffer.user, seatedAt: from?.seatedAt ?? now,
        leavingAt: from?.leavingAt ?? (planned ? now + planned * 60000 : null), pendingOffer: null });
      if (from) Object.assign(from, { occupant: null, seatedAt: null, leavingAt: null });
      if (waiting >= 0) state.queue.splice(waiting, 1);
    } else if (name === "seat_move") {
      // An echo may already include this move. Never replay a swap against a different player.
      if (!dest || dest === from || (dest.pendingOffer && dest !== offered) ||
        (from?.pendingOffer && dest.occupant) || (from?.index ?? null) !== edit.expectedFromSpot ||
        (dest.occupant?.id ?? null) !== edit.expectedOccupantId) return false;
      if (from) {
        const destOfferPlanned = dest.pendingOffer?.user.id === targetUserId ? (dest.pendingOffer.trainMinutes ?? null) : null;
        const fromOfferPlanned = dest.occupant && from.pendingOffer?.user.id === dest.occupant.id ? (from.pendingOffer.trainMinutes ?? null) : null;
        for (const key of ["occupant", "seatedAt", "leavingAt"]) [from[key], dest[key]] = [dest[key], from[key]];
        if (dest.pendingOffer?.user.id === targetUserId) dest.pendingOffer = null;
        if (from.occupant && from.pendingOffer?.user.id === from.occupant.id) from.pendingOffer = null;
        // A swap can fulfill either player's preference without affecting unrelated waits.
        for (const [spot, offerPlanned] of [[from, fromOfferPlanned], [dest, destOfferPlanned]]) {
          if (!spot.occupant) continue;
          const landed = state.queue.findIndex(q => q.user.id === spot.occupant.id &&
            (!q.preferredSpots?.length || q.preferredSpots.includes(spot.index)));
          const planned = (landed >= 0 ? state.queue[landed]?.trainMinutes : null) ?? offerPlanned;
          if (spot.leavingAt == null && planned) spot.leavingAt = now + planned * 60000;
          if (landed >= 0) state.queue.splice(landed, 1);
        }
      } else {
        const planned = offered?.pendingOffer?.trainMinutes ?? (waiting >= 0 ? state.queue[waiting]?.trainMinutes : null);
        if (offered) offered.pendingOffer = null;
        if (waiting >= 0) state.queue.splice(waiting, 1);
        Object.assign(dest, { occupant: user, seatedAt: now, leavingAt: planned ? now + planned * 60000 : null, pendingOffer: null });
      }
    } else {
      if (name === "move_to_queue") {
        if (!from && !offered && waiting < 0) return false;
        if (fields.queueOnly && (from || offered)) return false;
        if (fields.keepSeat && (!from || offered)) return false;
        const keepSeat = Boolean(fields.keepSeat && from);
        if (from && !keepSeat) Object.assign(from, { occupant: null, seatedAt: null, leavingAt: null });
        if (offered) offered.pendingOffer = null;
        if (waiting < 0) {
          const prefs = Array.isArray(preferredSpots) ? normalizePreferences(preferredSpots, state.spots.length) : [];
          state.queue.push({ user, joinedAt: now, ...(prefs.length ? { preferredSpots: prefs } : {}) });
        } else if (Array.isArray(preferredSpots)) {
          const entry = state.queue[waiting];
          const rawPrefs = fields.mergePrefs && keepSeat && from
            ? (entry.anyOtherSpot ? state.spots.filter(s => s !== from).map(s => s.index)
              : [...new Set([...(entry.preferredSpots ?? []), ...preferredSpots])].filter(i => i !== from.index))
            : preferredSpots;
          const prefs = normalizePreferences(rawPrefs, state.spots.length);
          const anyOther = Boolean(
            keepSeat && from && fields.mergePrefs && (entry.anyOtherSpot || (prefs.length > 1 && prefs.length >= state.spots.length - 1))
          );
          if (edit.sent && (!from || keepSeat) && !offered && Boolean(entry.anyOtherSpot) === anyOther &&
            normalizePreferences(entry.preferredSpots, state.spots.length).join() === prefs.join()) return false;
          if (prefs.length) entry.preferredSpots = prefs;
          else delete entry.preferredSpots;
          if (anyOther) entry.anyOtherSpot = true;
          else delete entry.anyOtherSpot;
        }
      } else {
        if ((scope === "seat" && !from) || (scope === "offer" && !offered) || (scope === "queue" && waiting < 0)) return false;
        if (from && (scope === "all" || scope === "seat")) Object.assign(from, { occupant: null, seatedAt: null, leavingAt: null });
        if (offered && (scope === "all" || scope === "offer")) offered.pendingOffer = null;
        if (waiting >= 0 && (scope === "all" || scope === "queue")) state.queue.splice(waiting, 1);
      }
    }
  }
  return true;
}

// Rebase pending clicks on each authoritative snapshot, including socket echoes before the POST.
function renderEdits(current) {
  const state = current.serverState ?? current.state;
  current.state = state;
  if (state.status === "active" && current.pendingEdits?.length) {
    current.state = { ...state, spots: state.spots.map(s => ({ ...s })), queue: state.queue.map(q => ({ ...q })) };
    for (const edit of current.pendingEdits) {
      // Once the socket reflects a sent edit, later frames must be free to supersede it.
      if (edit.sent && !edit.valid) continue;
      const allowed = current.canManage || edit.name === "set_pref" || edit.name === "claim" || edit.name === "leave" ||
        (edit.name === "set_eta" && edit.fields.expectedOccupantId === me(current));
      edit.valid = allowed && edit.owner === activeCharacterKey() && edit.userId === me(current) && previewEdit(current.state, edit);
    }
    // Once a seat is vacated or replaced, “Any other” becomes an unrestricted wait.
    for (const entry of current.state.queue) {
      if (!entry.anyOtherSpot || current.state.spots.some(s => s.occupant?.id === entry.user.id)) continue;
      delete entry.anyOtherSpot;
      delete entry.preferredSpots;
    }
  }
  if (room === current) {
    renderHud(current);
    renderRoom(current);
  }
}

function optimisticRun(current, name, fields, expectedOccupantId, expectedFromSpot) {
  if (room !== current || current.state.status !== "active") return;
  current.serverState ??= current.state;
  const pending = current.pendingEdits ??= [];
  const edit = { name, fields, now: Date.now(), userId: me(current), owner: activeCharacterKey() };
  if (name === "claim" || (name === "leave" && fields.scope === "offer")) {
    const spot = name === "claim" ? current.state.spots[fields.spotIndex] : myOffer(current);
    if (!spot?.pendingOffer) return notify(roomChanged);
    edit.cancellingOffer = offerKey(spot);
  } else if (name === "remove" || name === "move_to_queue") {
    const spot = current.state.spots.find(s => s.pendingOffer?.user.id === fields.targetUserId);
    if (spot) edit.cancellingOffer = offerKey(spot);
  }
  if (name === "seat_move") {
    const dest = current.state.spots[fields.spotIndex];
    // A seated player swaps with the occupant. A waiter or offer holder replaces them.
    const from = current.state.spots.find(s => s.occupant?.id === fields.targetUserId);
    if (!dest || (dest.occupant?.id ?? null) !== expectedOccupantId ||
      (from?.index ?? null) !== expectedFromSpot) return notify(roomChanged);
    edit.expectedFromSpot = expectedFromSpot;
    edit.expectedOccupantId = expectedOccupantId;
  }
  // Merge consecutive unsent preference edits so spot prefs and trainMinutes never discard each other.
  if (name === "set_pref" && pending.length > 1 && pending.at(-1).name === name) {
    const prev = pending.pop();
    edit.fields = { ...prev.fields, ...fields };
  }
  pending.push(edit);
  renderEdits(current);
  if (pending.length === 1) current.editDrain = drainEdits(current, pending);
  return current.editDrain;
}

async function drainEdits(current, pending) {
  let failed = false;
  while (current.pendingEdits === pending && current.state.status === "active" && pending.length) {
    const next = pending[0];
    if (!next.valid || next.owner !== activeCharacterKey() || next.userId !== me(current)) {
      pending.shift();
      renderEdits(current);
      if (room === current && !failed) notify(roomChanged);
      continue;
    }
    try {
      next.sent = true;
      if (next.name === "set_eta") next.previousEta = current.serverState.spots[next.fields.spotIndex].leavingAt;
      // action() shifts this edit before applying the POST response.
      current.cancellingOffer = next.cancellingOffer;
      await action(current, next.name, next.fields, true);
    } catch (err) {
      if (current.pendingEdits !== pending) return false;
      const terminal = terminalRoomError(err);
      if (terminal) pending.length = 0;
      renderEdits(current);
      if (room === current) notify(err.message);
      failed = true;
      if (terminal) return false;
    } finally {
      current.cancellingOffer = null;
    }
  }
  return current.pendingEdits === pending && current.state.status === "active";
}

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

function addGuest(current, initial = "", spotIndex = null, preferredSpots = []) {
  const { spots, world } = current.state;
  const name = ignInput(initial);
  const destination = select([["queue", "Queue"], ...spots.filter(isOpen).map(s => [s.index, `${s.index + 1} · ${s.label}`])], spotIndex ?? "queue");
  const prefs = div("stack", "Spot preference", preferences(spots, preferredSpots, value => { preferredSpots = value; }));
  destination.onchange = () => { prefs.hidden = destination.value !== "queue"; };
  destination.onchange();
  const form = modal("Add Player", field(`ClassicRank IGN · ${world}`, name), field("Add to", destination), prefs);
  submit(form, "Look Up & Add", async () => {
    const ign = name.value.trim();
    if (!validIgn.test(ign)) throw new Error("IGN must be 2–13 letters or numbers.");
    let character = { ign, photoUrl: null, level: null };
    try {
      const res = await lookup(ign, world);
      if (res?.character?.ign) character = res.character;
    } catch { /* Allow adding in-game players even if ClassicRank hasn't indexed them yet. */ }
    if (!form.isConnected || !byId("queueDialog").open) return;
    const sent = await action(current, "add_guest", {
      guest: {
        ign: character.ign,
        maplePhotoUrl: character.photoUrl,
        ...(Number.isInteger(character.level) && character.level > 0 ? { level: character.level } : {}),
      },
      ...(destination.value === "queue" ? { spotIndex: null, preferredSpots } : { spotIndex: Number(destination.value) }),
    });
    if (sent === false) throw new Error(roomChanged);
  });
}

function chooseMove(current, user, expectedFromSpot, extra = null) {
  const targetUserId = user.id;
  const options = div("prefs");
  const reserved = current.state.spots[expectedFromSpot]?.pendingOffer;
  for (const spot of current.state.spots) {
    if (spot.pendingOffer || spot.occupant?.id === targetUserId || (reserved && spot.occupant)) continue;
    const label = `${spot.label} · ${spot.occupant ? displayName(spot.occupant) : "Open"}`;
    const expectedOccupantId = spot.occupant?.id ?? null;
    options.append(button(label, () => {
      byId("queueDialog").close();
      run(current, "seat_move", { targetUserId, spotIndex: spot.index }, expectedOccupantId, expectedFromSpot);
    }));
  }
  options.append(button("Move to waitlist", () => {
    byId("queueDialog").close();
    run(current, "move_to_queue", { targetUserId });
  }));
  const form = modal(`Move ${displayName(user)}`, el("p", "", "Choose a spot to move or swap."), options);
  if (extra) form.append(extra);
  if (!matchesCurrentLeader(current.state, user)) {
    form.append(button("Pass Leader", () => confirmAction(current, "Pass Leader",
      `Make ${displayName(user)} the new leader?`, "pass_leader", { targetUserId })));
  }
}

export function dragAutoScrollDelta(clientY, viewportHeight) {
  const top = 110, bottom = 90, max = 18;
  const fromBottom = viewportHeight - clientY;
  if (clientY < top) return -Math.ceil(max * Math.min(1, (top - clientY) / top));
  if (fromBottom < bottom) return Math.ceil(max * Math.min(1, (bottom - fromBottom) / bottom));
  return 0;
}

let stopDragAutoScroll = () => {};

// Native HTML5 drags block wheel scrolling, so scroll while the drag nears a viewport edge.
function startDragAutoScroll(current) {
  stopDragAutoScroll();
  const listeners = new AbortController();
  const { signal } = listeners;
  let delta = 0, frame = null;
  function step() {
    frame = null;
    if (room !== current || !current.drag) return stopDragAutoScroll();
    if (!delta) return;
    window.scrollBy({ top: delta, behavior: "instant" });
    frame = window.requestAnimationFrame(step);
  }
  stopDragAutoScroll = () => {
    listeners.abort();
    if (frame !== null) window.cancelAnimationFrame(frame);
    frame = null;
    stopDragAutoScroll = () => {};
  };
  window.addEventListener("dragover", event => {
    delta = dragAutoScrollDelta(event.clientY, window.innerHeight);
    if (delta && frame === null) frame = window.requestAnimationFrame(step);
  }, { capture: true, signal });
  // No dragover arrives once the pointer leaves the window.
  window.addEventListener("dragleave", event => {
    if (!event.relatedTarget) delta = 0;
  }, { capture: true, signal });
  for (const type of ["dragend", "drop"]) {
    window.addEventListener(type, () => stopDragAutoScroll(), { capture: true, signal });
  }
  // visibilitychange bubbles from the document to the window.
  for (const type of ["blur", "visibilitychange"]) {
    window.addEventListener(type, () => stopDragAutoScroll(), { signal });
  }
}

const queryAll = selector => (typeof document.querySelectorAll === "function" ? [...document.querySelectorAll(selector)] : []);
const setDragging = (on, waiter = false) => {
  if (typeof document.getElementById === "function") {
    const view = byId("queueView");
    view?.classList.toggle("is-dragging", on);
    view?.classList.toggle("is-dragging-waiter", Boolean(on && waiter));
  }
  if (!on) {
    for (const zone of queryAll("#queueHub .spot-queue-drop")) zone.hidden = false;
  }
};

function syncQueueDropZones(current, source) {
  for (const zone of queryAll("#queueHub .spot-queue-drop")) {
    const spot = current.state?.spots?.[Number(zone.dataset.queueSpot)];
    const plan = spot ? queueSpotDropPlan(source, spot, current.state) : null;
    zone.hidden = !plan || Boolean(plan.dismiss);
  }
}

function clearDropHighlights() {
  for (const item of queryAll("#queueHub :is(.over,.over-queue,.reorder-before,.reorder-after,.over-spot-queue)")) {
    item.classList.remove("over", "over-queue", "reorder-before", "reorder-after", "over-spot-queue");
    delete item.dataset.dropHint;
  }
}

export function queueSpotDropPlan(drag, spot, state) {
  if (!spot || !state) return null;
  if (drag?.buddy) {
    const ignLower = drag.buddy.name?.trim?.().toLowerCase();
    if (!ignLower) return null;
    const matches = u => Boolean(u && (u.ign || u.name || "").trim().toLowerCase() === ignLower);
    if (matches(spot.occupant)) return { dismiss: true };
    if (state.spots?.some(s => matches(s.pendingOffer?.user))) return { dismiss: true };
    const existing = state.queue?.find(q => matches(q.user));
    if (existing && (!existing.preferredSpots?.length || existing.anyOtherSpot || existing.preferredSpots.includes(spot.index))) {
      return { dismiss: true };
    }
    return {
      dismiss: false,
      action: "add_guest",
      fields: { guest: { ign: drag.buddy.name }, spotIndex: null, preferredSpots: [spot.index] },
    };
  }
  if (!drag?.user) return null;
  const fromSeat = drag.expectedFromSpot != null;
  if (!drag.fromQueue && !fromSeat) return null;
  if (spot.occupant?.id === drag.user.id) return { dismiss: true };
  if (fromSeat) {
    if (state.spots?.some(s => s.pendingOffer?.user.id === drag.user.id)) return { dismiss: true };
    if (drag.fromQueue && drag.queueSpotIndex === spot.index) return { dismiss: true };
    const existing = state.queue?.find(q => q.user.id === drag.user.id);
    if (existing && (existing.anyOtherSpot || existing.preferredSpots?.includes(spot.index))) {
      return { dismiss: true };
    }
    return {
      dismiss: false,
      targetUserId: drag.user.id,
      preferredSpots: [spot.index],
      keepSeat: true,
      mergePrefs: true,
    };
  }
  if (drag.queueSpotIndex === spot.index) return { dismiss: true };
  const entry = state.queue?.find(q => q.user.id === drag.user.id);
  if (!entry) return null;
  if (entry.preferredSpots?.length === 1 && entry.preferredSpots[0] === spot.index) {
    return { dismiss: true };
  }
  return {
    dismiss: false,
    targetUserId: drag.user.id,
    preferredSpots: [spot.index],
    queueOnly: true,
  };
}

function queueSpotDropHint(plan, spot) {
  if (plan.action === "add_guest") return `Queue for ${spot.index + 1} · ${spot.label}`;
  return plan.keepSeat
    ? `Queue for ${spot.index + 1} · ${spot.label} (keep seat)`
    : `Move to ${spot.index + 1} · ${spot.label} queue`;
}

function runQueueSpotDrop(current, plan) {
  if (plan.action === "add_guest") {
    run(current, "add_guest", plan.fields);
    return;
  }
  run(current, "move_to_queue", {
    targetUserId: plan.targetUserId,
    preferredSpots: plan.preferredSpots,
    ...(plan.keepSeat ? { keepSeat: true } : {}),
    ...(plan.mergePrefs ? { mergePrefs: true } : {}),
    ...(plan.queueOnly ? { queueOnly: true } : {}),
  });
}

export function queueReorderPlan(drag, targetEntry, spot, queue, pointerBefore = null) {
  if (!drag?.fromQueue || !drag.user || !targetEntry?.user) return null;
  if (drag.user.id === targetEntry.user.id) return { dismiss: true };
  const list = spotQueue(queue, spot.index);
  const fromIdx = list.findIndex(q => q.user.id === drag.user.id);
  const toIdx = list.findIndex(q => q.user.id === targetEntry.user.id);
  if (fromIdx === -1 || toIdx === -1) return null;
  let position = pointerBefore == null ? (fromIdx > toIdx ? "before" : "after") : (pointerBefore ? "before" : "after");
  // Dropping on an immediate neighbor always moves past them instead of acting as a no-op.
  if (position === "before" && fromIdx === toIdx - 1) position = "after";
  else if (position === "after" && fromIdx === toIdx + 1) position = "before";
  return {
    dismiss: false,
    targetUserId: drag.user.id,
    anchorUserId: targetEntry.user.id,
    position,
  };
}

function waiterDropTarget(current, row, spot, entry) {
  if (!current.canManage) return;
  const planFor = event => {
    const rect = typeof row.getBoundingClientRect === "function" ? row.getBoundingClientRect() : null;
    const pointerBefore = rect && Number.isFinite(event?.clientY)
      ? event.clientY < rect.top + rect.height / 2
      : null;
    return queueReorderPlan(current.drag, entry, spot, current.state.queue, pointerBefore);
  };
  const onOver = event => {
    const plan = planFor(event);
    if (plan) {
      event.stopPropagation?.();
      if (plan.dismiss) {
        clearDropHighlights();
        return;
      }
      event.preventDefault();
      clearDropHighlights();
      row.classList.add(plan.position === "before" ? "reorder-before" : "reorder-after");
      row.dataset.dropHint = `${plan.position === "before" ? "Move above" : "Move below"} ${displayName(entry.user)}`;
      return;
    }
    const movePlan = queueSpotDropPlan(current.drag, spot, current.state);
    if (!movePlan) return;
    event.stopPropagation?.();
    if (movePlan.dismiss) {
      clearDropHighlights();
      return;
    }
    event.preventDefault();
    clearDropHighlights();
    row.classList.add("over-spot-queue");
    row.dataset.dropHint = queueSpotDropHint(movePlan, spot);
  };
  row.ondragenter = onOver;
  row.ondragover = onOver;
  row.ondragleave = event => {
    if (!row.contains?.(event.relatedTarget)) {
      if (row.classList.contains("reorder-before") || row.classList.contains("reorder-after") || row.classList.contains("over-spot-queue")) {
        event.stopPropagation?.();
      }
      row.classList.remove("reorder-before", "reorder-after", "over-spot-queue");
      delete row.dataset.dropHint;
    }
  };
  row.ondrop = event => {
    const plan = planFor(event);
    if (plan) {
      event.preventDefault();
      event.stopPropagation?.();
      setDragging(false);
      clearDropHighlights();
      const drag = current.drag;
      current.drag = null;
      stopDragAutoScroll();
      flushRoomRender(current);
      if (plan.dismiss || !drag) return;
      run(current, "reorder_queue", {
        targetUserId: plan.targetUserId,
        anchorUserId: plan.anchorUserId,
        position: plan.position,
      });
      return;
    }
    const movePlan = queueSpotDropPlan(current.drag, spot, current.state);
    if (!movePlan) return;
    event.preventDefault();
    event.stopPropagation?.();
    setDragging(false);
    clearDropHighlights();
    const drag = current.drag;
    current.drag = null;
    stopDragAutoScroll();
    flushRoomRender(current);
    if (movePlan.dismiss || !drag) return;
    runQueueSpotDrop(current, movePlan);
  };
}

function spotQueueDropZone(current, spot) {
  const zone = div("spot-queue-drop", `↓ Drop here to queue for ${spot.label}`);
  zone.dataset.queueSpot = String(spot.index);
  const onOver = event => {
    const plan = queueSpotDropPlan(current.drag, spot, current.state);
    if (!plan) return;
    event.stopPropagation?.();
    if (plan.dismiss) {
      clearDropHighlights();
      return;
    }
    event.preventDefault();
    clearDropHighlights();
    zone.classList.add("over-spot-queue");
    zone.dataset.dropHint = queueSpotDropHint(plan, spot);
  };
  zone.ondragenter = onOver;
  zone.ondragover = onOver;
  zone.ondragleave = event => {
    if (!zone.contains?.(event.relatedTarget)) {
      if (zone.classList.contains("over-spot-queue")) event.stopPropagation?.();
      zone.classList.remove("over-spot-queue");
      delete zone.dataset.dropHint;
    }
  };
  zone.ondrop = event => {
    const plan = queueSpotDropPlan(current.drag, spot, current.state);
    if (!plan) return;
    event.preventDefault();
    event.stopPropagation?.();
    setDragging(false);
    clearDropHighlights();
    const drag = current.drag;
    current.drag = null;
    stopDragAutoScroll();
    flushRoomRender(current);
    if (plan.dismiss || !drag) return;
    runQueueSpotDrop(current, plan);
  };
  return zone;
}

function dropHint(spot, drop, drag) {
  const target = `${spot.index + 1} · ${spot.label}`;
  if (drop.action === "add_guest") {
    return drop.fields.spotIndex === null ? `Queue for ${target}` : `Seat on ${target}`;
  }
  if (drop.action === "choose") return `Offer or Seat on ${target}`;
  if (spot.occupant) {
    return drag?.expectedFromSpot != null
      ? `Swap with ${displayName(spot.occupant)}`
      : `Replace ${displayName(spot.occupant)}`;
  }
  return `Move to ${target}`;
}

function makeDraggable(current, node, source) {
  if (!current.canManage) return;
  node.draggable = true;
  // Native dragstart can target the draggable row instead of the pressed button.
  let pressedControl = false;
  node.onpointerdown = event => { pressedControl = Boolean(event.target.closest(".eta-btn, .spot-note")); };
  node.ondragstart = event => {
    if (pressedControl || event.target?.closest?.("input, .spot-note, .eta-btn")) {
      event.preventDefault();
      return;
    }
    current.drag = source;
    event.dataTransfer.effectAllowed = source.buddy ? "copy" : "move";
    event.dataTransfer.setData("text/plain", displayName(source.buddy || source.user));
    node.classList.add("dragging");
    const showQueueZones = Boolean(source.buddy || source.fromQueue || source.expectedFromSpot != null);
    setDragging(true, false);
    if (showQueueZones) {
      setTimeout(() => {
        if (current.drag !== source) return;
        syncQueueDropZones(current, source);
        setDragging(true, true);
      }, 0);
    }
    startDragAutoScroll(current);
  };
  node.ondragend = () => {
    stopDragAutoScroll();
    current.drag = null;
    // Keep a click synthesized at the end of a drag from opening the buddy dialog.
    setTimeout(() => node.classList.remove("dragging"), 0);
    setDragging(false);
    clearDropHighlights();
    flushRoomRender(current);
  };
}

export function dropAction(source, spot, queue) {
  if (!source || !spot) return null;
  if (source.buddy) {
    const destination = isOpen(spot) ? { spotIndex: spot.index } : { spotIndex: null, preferredSpots: [spot.index] };
    return { action: "add_guest", fields: { guest: { ign: source.buddy.name }, ...destination } };
  }
  const targetUserId = source.user.id;
  if (spot.pendingOffer || spot.occupant?.id === targetUserId) return null;
  const waiting = queue.some(entry => entry.user.id === targetUserId);
  return { action: waiting && isOpen(spot) ? "choose" : "seat_move", fields: { targetUserId, spotIndex: spot.index } };
}

function dropTarget(current, node, spot) {
  if (!current.canManage) return;
  node.dataset.spotIndex = String(spot.index);
  let enterCount = 0;
  const expectedOccupantId = spot.occupant?.id ?? null;
  const route = () => {
    // A swap would put the displaced occupant on a reserved platform.
    if (spot.occupant && current.state.spots?.[current.drag?.expectedFromSpot]?.pendingOffer) return null;
    return dropAction(current.drag, spot, current.state.queue);
  };
  const pairedTargets = () => {
    const matched = queryAll(`#queueHub [data-spot-index="${spot.index}"]`);
    return matched.includes(node) ? matched : [node, ...matched];
  };
  const clearOwn = () => {
    enterCount = 0;
    for (const item of pairedTargets()) {
      item.classList.remove("over", "over-queue");
      delete item.dataset.dropHint;
    }
  };
  const applyHighlight = drop => {
    const isWarn = drop.fields.spotIndex === null || (drop.action === "seat_move" && Boolean(spot.occupant) && current.drag?.expectedFromSpot == null);
    const kind = isWarn ? "over-queue" : "over";
    const hint = dropHint(spot, drop, current.drag);
    const active = pairedTargets();
    for (const item of queryAll("#queueHub :is(.over,.over-queue)")) {
      if (!active.includes(item)) {
        item.classList.remove("over", "over-queue");
        delete item.dataset.dropHint;
      }
    }
    for (const item of active) {
      item.classList.remove(isWarn ? "over" : "over-queue");
      item.classList.add(kind);
      item.dataset.dropHint = hint;
    }
  };
  node.ondragenter = event => {
    const drop = route();
    if (!drop) return;
    event.preventDefault();
    enterCount++;
    applyHighlight(drop);
  };
  node.ondragover = event => {
    const drop = route();
    if (!drop) return;
    event.preventDefault();
    applyHighlight(drop);
  };
  node.ondragleave = event => {
    if (enterCount > 0) enterCount--;
    if (enterCount <= 0 || (event.relatedTarget && !node.contains?.(event.relatedTarget))) {
      clearOwn();
    }
  };
  node.ondrop = event => {
    event.preventDefault();
    setDragging(false);
    clearDropHighlights();
    clearOwn();
    const drop = route();
    const drag = current.drag;
    current.drag = null;
    stopDragAutoScroll();
    flushRoomRender(current);
    if (!drop || !drag) return;
    const { action, fields } = drop;
    const { expectedFromSpot } = drag;
    if (action === "choose") {
      const form = modal(`${displayName(drag.user)} · ${spot.label}`);
      for (const [name, label] of [["fill", "Offer Spot"], ["seat_move", "Seat Now"]]) {
        form.append(button(label, () => {
          byId("queueDialog").close();
          run(current, name, fields, expectedOccupantId, expectedFromSpot);
        }, name === "fill" ? "green" : ""));
      }
    } else if (action === "seat_move" && spot.occupant && expectedFromSpot == null) {
      const form = modal(
        `Replace ${displayName(spot.occupant)}?`,
        el("p", "", `Replace ${displayName(spot.occupant)} on ${spot.label} with ${displayName(drag.user)}? ${displayName(spot.occupant)} will be removed from this spot.`),
      );
      submit(form, `Replace ${displayName(spot.occupant)}`, () => {
        if (!current.canManage || current.state.spots[spot.index]?.occupant?.id !== expectedOccupantId) {
          throw new Error(roomChanged);
        }
        byId("queueDialog").close();
        return run(current, "seat_move", fields, expectedOccupantId, expectedFromSpot);
      }, "orange");
    } else run(current, action, fields, expectedOccupantId, expectedFromSpot);
  };
}

function timer(start, waiting = false) {
  const time = span("time");
  time.textContent = elapsed(start);
  if (!waiting) time.title = `Seated for ${time.textContent}`;
  if (start != null) time.dataset.since = start;
  return time;
}

function updateEta(item, now) {
  const { label, urgency } = etaStatus(Number(item.dataset.leaving), now);
  item.textContent = label;
  if (item.dataset.spotLabel != null) {
    item.setAttribute("aria-label", `${label} — change or clear leave time for ${item.dataset.spotLabel}`);
  }
  updateUrgency(item, urgency);
}

function updateNextOpening(item, now) {
  const { duration, urgency } = etaCountdown(Number(item.dataset.nextOpening), now);
  item.textContent = duration ? `next opening ~${duration}` : "next opening soon";
  updateUrgency(item, urgency);
}

function updateUrgency(item, urgency) {
  item.classList.toggle("eta-soon", urgency === "eta-soon");
  item.classList.toggle("eta-due", urgency === "eta-due");
}

function updateTimers() {
  const now = Date.now();
  for (const item of document.querySelectorAll("#queueHub [data-since]")) {
    item.textContent = elapsed(Number(item.dataset.since), now);
    if (item.title) item.title = `Seated for ${item.textContent}`;
  }
  for (const item of document.querySelectorAll("#queueHub [data-leaving]")) updateEta(item, now);
  for (const item of document.querySelectorAll("#queueHub [data-next-opening]")) updateNextOpening(item, now);
}

function countdown(expiresAt, hud = false) {
  const seconds = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
  const minutes = Math.floor(seconds / 60);
  if (hud) return `${minutes}m ${seconds % 60}s`;
  const duration = `${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  return seconds ? `expires in ${duration}` : "Offer expired";
}

function offerClock(expiresAt) {
  const clock = span("expires", countdown(expiresAt));
  clock.dataset.expires = expiresAt;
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
  const b = button(icon("cross"), () => confirmAction(current, label, hint, "remove", fields), "bare danger");
  b.setAttribute("aria-label", `${label} · ${displayName(user)}`);
  b.title = label;
  return b;
}

export function spotQueue(queue, index) {
  return queue.filter(entry => !entry.preferredSpots?.length || entry.preferredSpots.includes(index));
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
  const add = button(icon("plus"), () => addGuest(current, "", null, [spot.index]), "bare queue-add");
  add.append(span("queue-label", "Queue"));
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
  const form = modal(`Leaving in~ · ${spot.label}`, player(current, spot.occupant),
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
    item.textContent = "+ Leaving in~";
    item.title = "Set when leaving";
    item.setAttribute("aria-label", `Set when leaving ${spot.label}`);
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
  row.tabIndex = 0;
  row.onclick = event => {
    if (!row.classList.contains("dragging") && !event.target.closest("button, .spot-note")) choose();
  };
  row.onkeydown = event => {
    if (event.target === row && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      choose();
    }
  };
}

function offerControls(current, spot) {
  const { index: spotIndex, occupant, pendingOffer: { user } } = spot;
  // A claim while the confirmation dialog is open must not turn Cancel into Remove.
  const stillOffered = () => sameOffer(current.state.spots[spotIndex], spot);
  const cancel = button("Cancel", () => confirmAction(current, "Cancel Offer",
    `Cancel the offer for ${displayName(user)} on ${spot.label}?`,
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

function spotCard(current, spot) {
  const { index: spotIndex, occupant, pendingOffer } = spot;
  const label = div("spot-label", div("kind", span("num", spotIndex + 1), spot.label), spotNote(current, spot));
  const card = div(`spot color-${spotIndex}`, label);
  card.id = `queueSpot${spotIndex}`;
  card.dataset.key = card.id;
  card.tabIndex = -1;
  if (occupant) {
    card.append(div("seat-info", player(current, occupant),
      div("seat-times", leavingEta(current, spot), timer(spot.seatedAt))));
    if (current.canManage) {
      movableRow(current, card, occupant, () => chooseMove(current, occupant, spotIndex), spotIndex);
      card.title = "Drag to move or swap, or click to choose a spot";
      card.append(div("tools", removeButton(current, occupant)));
    }
  } else if (pendingOffer) {
    const { user, expiresAt } = pendingOffer;
    card.classList.add("pending");
    card.append(div("offered", span("offer-label", "Offered to"), player(current, user), offerClock(expiresAt)));
    if (current.canManage) card.append(offerControls(current, spot));
  } else {
    card.classList.add("open");
    const canAdd = current.canManage && current.state.status === "active";
    const open = button("Open Spot", () => canAdd ? addGuest(current, "", spotIndex) : selectSpot(spotIndex), "bare open-info");
    open.prepend(span("dot"));
    open.disabled = !canAdd && !canSelectSpot(current);
    open.setAttribute("aria-label", canAdd ? `Add player to ${spot.label}` : `Queue for ${spot.label}`);
    if (!open.disabled) card.onclick = event => {
      if (!event.target.closest("button, .spot-note")) open.click();
    };
    if (canAdd) card.title = `Click to add a player to ${spot.label}`;
    card.append(open);
    if (current.canManage) card.append(addPlayerButton(current, spotIndex));
  }
  return card;
}

const spotPill = (index, label) => span(`pill color-${index}`, label);

function waiterActions(current, user, spot, inDialog = false) {
  const tools = div("tools");
  const from = current.state.spots.find(s => s.occupant?.id === user.id);
  if (!spot.pendingOffer) {
    for (const [action, label] of [["fill", "Offer"], ["seat_move", "Seat"]]) {
      if (action === "seat_move" && spot.occupant) continue;
      const control = button(label, () => {
        if (inDialog) byId("queueDialog").close();
        run(current, action, { spotIndex: spot.index, targetUserId: user.id }, null, from?.index);
      }, action === "fill" ? "small offer" : "small");
      control.setAttribute("aria-label", action === "fill"
        ? `Offer ${spot.label} to ${displayName(user)}` : `Seat ${displayName(user)} at ${spot.label}`);
      tools.append(control);
    }
  }
  // A waiter may also gain a seat while the confirmation is open.
  if (!inDialog) tools.append(removeButton(current, user, "queue", Boolean(from)));
  return tools;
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

function chooseTrainDuration(current, afterJoin = false) {
  const entry = myEntry(current);
  if (room !== current || current.state.status !== "active" || !entry) return;
  const dialog = byId("queueDialog");
  if (!dialog || (afterJoin && dialog.open)) return;
  function set(minutes) {
    dialog.close();
    if (room !== current || current.state.status !== "active" || (!myEntry(current) && !myOffer(current))) return;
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
    "How long do you want to train?",
    el("p", "meta", "Optional — auto-fills your leaving timer once seated."),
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

async function joinAndPromptTrain(current, joinPromise) {
  const ok = await joinPromise;
  if (ok !== true) return ok;
  const entry = myEntry(current);
  if (room === current && current.state.status === "active" && entry && !entry.trainMinutes) {
    chooseTrainDuration(current, true);
  }
  return ok;
}

function trainDurationButton(current, waiting) {
  if (!waiting) return null;
  const label = waiting.trainMinutes ? `⏰ ${formatTrainDuration(waiting.trainMinutes)}` : "⏰ Train time";
  const btn = button(label, () => chooseTrainDuration(current, false), "small train-btn");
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
  if (entry.trainMinutes) {
    const dur = formatTrainDuration(entry.trainMinutes);
    const pill = span("pill train-pill", dur);
    pill.title = `Plans to train for ${dur}`;
    info.append(pill);
  }
  info.append(timer(entry.joinedAt, true));
  const row = el("li", "wait", span("rank", `#${rank}`), info);
  row.dataset.key = `wait-${spot.index}-${user.id}`;
  if (!current.canManage) return row;
  const from = current.state.spots.find(s => s.occupant?.id === user.id);
  const targets = current.state.spots.filter(target => !target.pendingOffer);
  const queueMeta = { fromQueue: true, queueSpotIndex: spot.index };
  if (from) {
    row.title = "Drag to reorder or move/swap, or click to choose a spot";
    movableRow(current, row, user, () => chooseMove(current, user, from.index, waiterReorderRow(current, spot, user)), from.index, queueMeta);
  } else if (targets.length || spotQueue(current.state.queue, spot.index).length > 1) {
    row.title = "Drag to reorder in queue or move to a spot, or click to choose one. If the spot is occupied, the replaced player leaves the party.";
    movableRow(current, row, user, () => {
      const form = modal(`Place ${displayName(user)}`);
      const reorder = waiterReorderRow(current, spot, user);
      if (reorder) form.append(reorder);
      for (const target of targets) {
        if (isOpen(target)) {
          form.append(div("line", target.label, waiterActions(current, user, target, true)));
        } else {
          const expectedOccupantId = target.occupant.id;
          form.append(button(`${target.label} · Replace ${displayName(target.occupant)} (leaves party)`, () => {
            byId("queueDialog").close();
            run(current, "seat_move", { targetUserId: user.id, spotIndex: target.index }, expectedOccupantId);
          }));
        }
      }
    }, null, queueMeta);
  } else makeDraggable(current, row, { user, ...queueMeta });
  waiterDropTarget(current, row, spot, entry);
  row.append(waiterActions(current, user, spot));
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
    const host = line.closest("[draggable='true']");
    if (host) host.draggable = false;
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
      if (host) host.draggable = true;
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

function joinSpotRow(current, spot) {
  const { state } = current;
  if (state.status === "closed") return null;
  const items = [];
  if (state.status === "active" && !otherDevicePlace(current) && !myOffer(current)) {
    const seated = mySpot(current);
    const waiting = myEntry(current);
    const eligible = seated?.index !== spot.index &&
      !(waiting && (!waiting.preferredSpots?.length || waiting.preferredSpots.includes(spot.index)));
    if (eligible) {
      const label = waiting ? "+ Also queue here" : "+ Join queue";
      const btn = button(label, () => {
        unlockBell();
        const send = () => {
          if (room !== current || current.state.status !== "active" || otherDevicePlace(current) || myOffer(current)) return;
          const nowSeated = mySpot(current);
          if (nowSeated?.index === spot.index) return;
          const nowWaiting = myEntry(current);
          if (nowWaiting) {
            if (!nowWaiting.preferredSpots?.length || nowWaiting.preferredSpots.includes(spot.index)) return;
            const total = nowSeated ? current.state.spots.length - 1 : current.state.spots.length;
            const next = [...new Set([...nowWaiting.preferredSpots, spot.index])].sort((a, b) => a - b);
            return run(current, "set_pref", { preferredSpots: next.length >= total ? [] : next });
          }
          return joinAndPromptTrain(current, run(current, "join", { preferredSpots: [spot.index] }));
        };
        if (profile ? profile.world === state.world : current.userId) return send();
        linkProfile(state.world, send);
      }, "bare spot-join-btn");
      btn.setAttribute("aria-label", waiting ? `Also queue for ${spot.label}` : `Join queue for ${spot.label}`);
      btn.title = waiting ? `Add ${spot.label} to your queued spots` : `Queue for ${spot.label}`;
      items.push(btn);
    }
  }
  if (current.canManage) {
    items.push(queueButton(current, spot));
  }
  return items.length ? div("spot-join-row", ...items) : null;
}

function spotGroup(current, spot) {
  const group = div(`spot-group color-${spot.index}`, spotCard(current, spot));
  // Keep the handoff outside the draggable seat so it never moves the current player.
  if (spot.occupant && spot.pendingOffer) {
    const { user, expiresAt } = spot.pendingOffer;
    const strip = div("handoff", div("handoff-info", span("", "Next up · ⏳"),
      el("strong", "", displayName(user)), levelBadge(user), offerClock(expiresAt)));
    strip.dataset.key = `handoff-${spot.index}-${user.id}`;
    if (current.canManage) strip.append(offerControls(current, spot));
    group.append(strip);
  }
  dropTarget(current, group, spot);
  const queue = spotQueue(current.state.queue, spot.index);
  if (queue.length) {
    const list = el("ol", "spot-queue", ...queue.map((entry, i) => waiter(current, spot, entry, i + 1)));
    list.setAttribute("aria-label", `${spot.label} queue`);
    if (current.canManage) {
      const onListOver = event => {
        if (event.target !== list || !current.drag) return;
        if (current.drag.fromQueue && current.drag.queueSpotIndex === spot.index) {
          event.stopPropagation?.();
          clearDropHighlights();
          return;
        }
        const plan = queueSpotDropPlan(current.drag, spot, current.state);
        if (!plan) return;
        event.stopPropagation?.();
        if (plan.dismiss) {
          clearDropHighlights();
          return;
        }
        event.preventDefault();
        clearDropHighlights();
        list.classList.add("over-spot-queue");
        list.dataset.dropHint = queueSpotDropHint(plan, spot);
      };
      list.ondragenter = onListOver;
      list.ondragover = onListOver;
      list.ondragleave = event => {
        if (!list.contains?.(event.relatedTarget)) {
          if (list.classList.contains("over-spot-queue")) event.stopPropagation?.();
          list.classList.remove("over-spot-queue");
          delete list.dataset.dropHint;
        }
      };
      list.ondrop = event => {
        if (event.target !== list || !current.drag) return;
        if (current.drag.fromQueue && current.drag.queueSpotIndex === spot.index) {
          event.preventDefault();
          event.stopPropagation?.();
          setDragging(false);
          clearDropHighlights();
          current.drag = null;
          stopDragAutoScroll();
          flushRoomRender(current);
          return;
        }
        const plan = queueSpotDropPlan(current.drag, spot, current.state);
        if (!plan) return;
        event.preventDefault();
        event.stopPropagation?.();
        setDragging(false);
        clearDropHighlights();
        const drag = current.drag;
        current.drag = null;
        stopDragAutoScroll();
        flushRoomRender(current);
        if (plan.dismiss || !drag) return;
        runQueueSpotDrop(current, plan);
      };
    }
    group.append(list);
  }
  if (current.canManage && current.state.status === "active") {
    group.append(spotQueueDropZone(current, spot));
  }
  const joinRow = joinSpotRow(current, spot);
  if (joinRow) group.append(joinRow);
  return group;
}

function newSeat(previous, next, userId) {
  const seat = next.spots.find(s => s.occupant?.id === userId);
  return seat && !previous.spots.some(s => s.index === seat.index && s.occupant?.id === userId) ? seat : null;
}

// The caller records the returned key for the lifetime of this room, across socket retries.
export function detectTurnAlert(previous, next, userId, seen = new Set()) {
  if (!userId || !previous || previous.roomId !== next.roomId || (next.status && next.status !== "active")) return null;
  const offer = next.spots.find(s => s.pendingOffer?.user?.id === userId);
  if (offer) {
    const { index, pendingOffer: { offeredAt } } = offer;
    const key = `${next.roomId}:offer:${index}:${offeredAt}`;
    if (seen.has(key) || previous.spots.some(s => s.index === index &&
      s.pendingOffer?.user?.id === userId && s.pendingOffer.offeredAt === offeredAt)) return null;
    return { type: "offer", spot: offer, key };
  }
  if (!previous.queue.some(entry => entry.user.id === userId)) return null;
  const seat = newSeat(previous, next, userId);
  if (!seat) return null;
  const key = `${next.roomId}:seat:${seat.index}:${seat.seatedAt}`;
  return seen.has(key) ? null : { type: "seat", spot: seat, key };
}

let alerts = read(alertsKey);
let bell;
let activeTurn;

function unlockBell() {
  if (alerts === "off") return;
  try {
    bell ||= new (window.AudioContext || window.webkitAudioContext)();
    if (bell.state === "suspended") bell.resume().catch(() => {});
  } catch { /* Audio can be disabled by browser policy. */ }
}

function chime() {
  if (bell?.state !== "running") return;
  try {
    for (const [delay, frequency] of [[0, 659], [0.16, 988]]) {
      const start = bell.currentTime + delay;
      const tone = bell.createOscillator();
      const volume = bell.createGain();
      tone.frequency.value = frequency;
      volume.gain.setValueAtTime(0, start);
      volume.gain.linearRampToValueAtTime(0.09, start + 0.012);
      volume.gain.exponentialRampToValueAtTime(0.0001, start + 0.65);
      tone.connect(volume).connect(bell.destination);
      tone.start(start);
      tone.stop(start + 0.66);
    }
  } catch { /* Keep the visual alerts if the audio device is unavailable. */ }
}

function clearTurnAlert() {
  if (!activeTurn) return;
  document.title = activeTurn.originalTitle;
  clearTimeout(activeTurn.timer);
  activeTurn.notification?.close();
  activeTurn = null;
}

function updateTurnAlert(current, previous, alreadyChimed) {
  const { state, seenTurns } = current;
  if (state.status !== "active") return clearTurnAlert();
  const event = detectTurnAlert(previous, state, me(current), seenTurns);
  if (activeTurn) {
    const spot = activeTurn.offer ? myOffer(current) : mySpot(current);
    if (event || spot?.index !== activeTurn.index) clearTurnAlert();
  }
  if (!event) return;
  seenTurns.add(event.key);
  const { spot } = event;
  const offer = event.type === "offer";
  const expires = offer && spot.pendingOffer.expiresAt;
  if (alerts === "off" || (offer && expires <= Date.now())) return;
  const title = offer ? `Your turn! ${spot.label}` : `Seated at ${spot.label}`;
  activeTurn = { originalTitle: document.title, index: spot.index, offer };
  document.title = `🔔 ${title} — MapleLounge`;
  if (expires) activeTurn.timer = setTimeout(clearTurnAlert, expires - Date.now());
  if (!alreadyChimed) chime();
  if (window.Notification?.permission !== "granted") return;
  try {
    const notification = new Notification(`${title} — ${state.mapName}`, {
      body: offer ? "Claim your spot within 5 minutes." : "You've been moved into the party!",
      tag: `ml-turn-${state.roomId}`, requireInteraction: true,
    });
    activeTurn.notification = notification;
    notification.onclick = () => {
      window.focus();
      if (activeTurn?.notification === notification) clearTurnAlert();
    };
  } catch { /* Some mobile browsers only support service worker notifications. */ }
}

function updateAlertButton() {
  if (room?.hud) updateHudMute(room.hud);
  const toggle = document.querySelector("#queueView .turn-alerts");
  if (!toggle) return;
  const permission = window.Notification?.permission;
  const on = alerts !== "off" && (alerts === "on" || permission !== "default");
  toggle.textContent = on ? "🔔 Alerts on" : "🔔 Notify me";
  toggle.setAttribute("aria-pressed", String(on));
  toggle.title = on ? "Turn off queue alerts" : "Enable queue alerts for your turn";
  if (on && permission !== "granted") {
    toggle.title = `Desktop notifications ${permission === "denied" ? "blocked" : "unavailable"} — sound & tab alert active`;
  } else if (alerts === null && permission === "default") {
    toggle.title = "Enable desktop notifications. Sound and tab alerts are on by default.";
  }
}

async function toggleAlerts(event) {
  alerts = event.currentTarget.getAttribute("aria-pressed") === "true" ? "off" : "on";
  save(alertsKey, alerts);
  updateAlertButton();
  if (alerts === "off") clearTurnAlert();
  else {
    unlockBell();
    if (window.Notification?.permission === "default") {
      try { await Notification.requestPermission(); } catch { /* Sound and title still work. */ }
    }
  }
  updateAlertButton();
}

function firstAlert(current, key) {
  current.seenAlerts ??= new Set();
  if (current.seenAlerts.has(key)) return false;
  current.seenAlerts.add(key);
  return true;
}

function observeLeaderHud(current, previous) {
  const state = current.serverState ?? current.state;
  let sound = false;
  for (const spot of state.spots.filter(leavingSoon)) {
    if (firstAlert(current, `soon:${spot.occupant.id}:${spot.leavingAt}`)) sound = true;
  }
  for (const { user, joinedAt } of state.queue) {
    if (!firstAlert(current, `join:${user.id}:${joinedAt ?? 0}`) || !previous) continue;
    const adopted = joinedAt != null && previous.queue.some(entry => entry.joinedAt === joinedAt &&
      guest(entry.user) && displayName(entry.user)?.toLowerCase() === displayName(user)?.toLowerCase());
    if (!adopted) {
      current.hud.join = state.revision;
      sound = true;
    }
  }
  return sound;
}

function offerKey({ index, pendingOffer: { user, offeredAt, expiresAt } }) {
  return `expired:${index}:${user.id}:${offeredAt ?? expiresAt}`;
}

function sameOffer(latest, expected) {
  return latest?.pendingOffer && offerKey(latest) === offerKey(expected);
}

function clearExpiredOffers(current) {
  for (const alert of current.expiredOffers?.values() ?? []) alert.notification?.close();
  current.expiredOffers?.clear();
}

function expiryApplies(spot, alert) {
  return spot && !spot.pendingOffer && spot.occupant?.id === alert.occupantId;
}

function updateLeaderAlerts(current, previous) {
  const { state, hud } = current;
  let sound = hud?.win && observeLeaderHud(current, previous);
  const claim = state.pendingLeaderClaim;
  if (!claim) {
    current.leaderClaimNotification?.close();
    current.leaderClaimNotification = null;
  } else if (firstAlert(current, `leader-claim:${claim.requester.id}:${claim.requestedAt}`)) {
    sound = true;
    if (alerts !== "off" && window.Notification?.permission === "granted") {
      try {
        current.leaderClaimNotification?.close();
        const note = new window.Notification(`Leadership requested — ${state.mapName}`, {
          body: `${displayName(claim.requester)} requested Party Leadership — click Keep Leader within 3 minutes.`,
          tag: `ml-leader-claim-${state.roomId}`,
          requireInteraction: true,
        });
        note.onclick = () => window.focus();
        current.leaderClaimNotification = note;
      } catch { /* Keep the in-room banner and chime if desktop notifications are unavailable. */ }
    }
  }
  const expired = current.expiredOffers ??= new Map();
  for (const [index, alert] of expired) {
    if (expiryApplies(state.spots[index], alert)) continue;
    alert.notification?.close();
    expired.delete(index);
  }
  // A missed revision could have canceled the offer before its deadline.
  const consecutive = typeof previous.revision === "number" && typeof state.revision === "number" &&
    state.revision === previous.revision + 1;
  for (const prior of consecutive ? previous.spots : []) {
    const { index, pendingOffer } = prior;
    if (!Number.isFinite(pendingOffer?.expiresAt) || !Number.isFinite(state.updatedAt) ||
      state.updatedAt < pendingOffer.expiresAt) continue;
    const spot = state.spots[index];
    const { user } = pendingOffer;
    const key = offerKey(prior);
    // An open offer followed by a new seat has already been handled.
    if (!spot || spot.pendingOffer || (!prior.occupant && spot.occupant) ||
      current.cancellingOffer === key || current.pendingEdits?.some(edit => edit.cancellingOffer === key) ||
      newSeat(previous, state, user.id) ||
      state.queue.some(entry => entry.user.id === user.id) || !firstAlert(current, key)) continue;
    sound = true;
    const message = `${displayName(user)}'s offer on ${hudSpot(spot)} expired` + (isOpen(spot) ? " — spot is open" : "");
    const alert = { message, occupantId: spot.occupant?.id };
    expired.set(index, alert);
    if (alerts === "off" || window.Notification?.permission !== "granted") continue;
    try {
      alert.notification = new window.Notification(`Offer expired — ${state.mapName}`, {
        body: message, tag: `ml-expired-${state.roomId}-${index}`,
      });
      alert.notification.onclick = () => window.focus();
    } catch { /* Keep the in-room alert if desktop notifications are unavailable. */ }
  }
  if (sound && alerts !== "off") chime();
  return sound;
}

function closeHud(current) {
  const hud = current.hud;
  if (!hud) return;
  current.hud = null;
  hud.controller.abort();
  if (hud.win) {
    hud.win.clearInterval(hud.timer);
    if (!hud.win.closed) hud.win.close();
  }
  document.querySelector(".hud-toggle")?.setAttribute("aria-pressed", "false");
}

function updateHudMute(hud) {
  if (!hud.mute) return;
  const on = alerts !== "off";
  hud.mute.textContent = on ? "🔔" : "🔕";
  hud.mute.setAttribute("aria-pressed", String(on));
  hud.mute.setAttribute("aria-label", hud.mute.title = on ? "Mute queue alerts" : "Enable queue alerts");
}

async function toggleHud(current) {
  if (current.hud) return current.hud.win ? closeHud(current) : undefined;
  if (room !== current || current.state.status !== "active") return;
  unlockBell();
  const hud = current.hud = { controller: new AbortController(), rows: new Map() };
  const { signal } = hud.controller;
  const close = () => closeHud(current);
  window.addEventListener("pagehide", close, { signal });
  try {
    const win = await window.documentPictureInPicture.requestWindow({ width: 340, height: 205 });
    if (signal.aborted) return win.close();
    hud.win = win;
    const doc = win.document;
    doc.documentElement.style.background = doc.body.style.background = "#1a1e26";
    doc.title = "MapleLounge · Queue";
    for (const sheet of document.querySelectorAll('link[rel="stylesheet"]')) {
      const link = doc.createElement("link");
      link.rel = "stylesheet";
      link.href = sheet.href;
      doc.head.append(link);
    }
    win.addEventListener("pagehide", close, { signal });
    hud.el = (tag, classes = "", ...children) => {
      const node = doc.createElement(tag);
      node.className = classes;
      node.append(...children);
      return node;
    };
    hud.title = hud.el("strong");
    hud.pill = hud.el("span", "hud-pill");
    hud.mute = hud.el("button");
    hud.mute.onclick = toggleAlerts;
    updateHudMute(hud);
    const focus = hud.el("button", "", "↗");
    focus.onclick = () => window.focus();
    focus.setAttribute("aria-label", focus.title = "Open room");
    hud.notice = hud.el("div", "hud-notice");
    hud.notice.setAttribute("role", "status");
    const notice = byId("queueNotice");
    if (notice && !notice.hidden) hud.notice.textContent = notice.textContent;
    hud.list = hud.el("div", "hud-list");
    const head = hud.el("div", "hud-head", hud.title, hud.pill, hud.mute, focus);
    doc.body.append(hud.el("div", "queue-hud", head, hud.notice, hud.list));
    document.querySelector(".hud-toggle")?.setAttribute("aria-pressed", "true");
    if (current.canManage) observeLeaderHud(current);
    renderHud(current);
    hud.timer = win.setInterval(() => {
      if (current.canManage && observeLeaderHud(current) && alerts !== "off") chime();
      renderHud(current);
    }, 1000);
  } catch {
    if (signal.aborted) return;
    close();
    notify("Couldn’t open the Mini HUD. Try again from the room tab.");
  }
}

const leavingSoon = spot => spot.occupant && spot.leavingAt != null && spot.leavingAt - Date.now() <= 15 * 60000;
const hudSpot = spot => `${spot.index + 1} · ${spot.label}`;

function offerNext(current, spot, expectedId) {
  const { index } = spot;
  // Occupied spots require a named waiter. On open spots the server resolves #1.
  const fields = { spotIndex: index };
  if (spot.occupant) fields.targetUserId = expectedId;
  return runAction(current, "fill", fields, () => {
    const latest = current.state.spots[index];
    return current.canManage && latest && !latest.pendingOffer && latest.occupant?.id === spot.occupant?.id &&
      (!latest.occupant || leavingSoon(latest)) && spotQueue(current.state.queue, index)[0]?.user.id === expectedId;
  });
}

function keepLeader(current, expected) {
  return runAction(current, "cancel_leader_claim", {}, () => {
    const claim = current.state.pendingLeaderClaim;
    return current.canManage && claim && claim.requester.id === expected.requester.id &&
      claim.requestedAt === expected.requestedAt && claim.expiresAt === expected.expiresAt;
  });
}

function claimOffer(current, spot) {
  return runAction(current, "claim", { spotIndex: spot.index }, () => sameOffer(myOffer(current), spot));
}

function dismissExpiry(current, index, alert) {
  if (room !== current || current.expiredOffers?.get(index) !== alert) return;
  alert.notification?.close();
  current.expiredOffers.delete(index);
  renderHud(current);
  renderRoom(current);
}

function offerPlayer(current, spot, targetUserId) {
  const { index } = spot;
  return runAction(current, "fill", { spotIndex: index, targetUserId }, () => {
    const latest = current.state.spots[index];
    return current.canManage && latest && !latest.pendingOffer &&
      latest.occupant?.id !== targetUserId &&
      current.state.queue.some(entry => entry.user.id === targetUserId);
  });
}

function renderLeaderHud(current, line, picker) {
  const { hud, state, expiredOffers } = current;
  const { spots, queue, pendingLeaderClaim } = state;
  if (pendingLeaderClaim) {
    const seconds = Math.max(0, Math.ceil((pendingLeaderClaim.expiresAt - Date.now()) / 1000));
    line(`keep:${pendingLeaderClaim.expiresAt}`, "hud-keep", `${displayName(pendingLeaderClaim.requester)} wants to lead`,
      "", `✋ Keep Leader (${formatShortTimer(seconds)})`, () => keepLeader(current, pendingLeaderClaim), undefined,
      pendingLeaderClaim.requester);
  }
  for (const spot of spots) {
    const alert = expiredOffers?.get(spot.index);
    if (!alert || !expiryApplies(spot, alert)) continue;
    const dismiss = line(`expired:${spot.index}`, "hud-expired", `⏰ ${alert.message}`, "", "×",
      () => dismissExpiry(current, spot.index, alert));
    dismiss.setAttribute("aria-label", "Dismiss expired offer");
  }
  // Show every platform spot so the Leader always sees all active, offered, and open spots.
  for (const spot of spots) {
    if (spot.occupant) {
      const soon = leavingSoon(spot);
      const first = soon && !spot.pendingOffer ? spotQueue(queue, spot.index)[0] : null;
      const timing = spot.leavingAt != null ? etaStatus(spot.leavingAt).label : elapsed(spot.seatedAt);
      const detail = spot.pendingOffer ? `${timing} · → ${displayName(spot.pendingOffer.user)}` : timing;
      line(`spot:${spot.index}:${first?.user.id ?? ""}`, soon ? "hud-soon" : "hud-active",
        `${spot.index + 1} · ${displayName(spot.occupant)}`, detail,
        first ? "Offer #1" : undefined, first && (() => offerNext(current, spot, first.user.id)), undefined,
        spot.occupant);
    } else if (spot.pendingOffer) {
      line(`spot:${spot.index}:offer`, "hud-pending",
        `${hudSpot(spot)} · Offered → ${displayName(spot.pendingOffer.user)}`,
        countdown(spot.pendingOffer.expiresAt, true), undefined, undefined, undefined, spot.pendingOffer.user);
    } else {
      const first = spotQueue(queue, spot.index)[0];
      line(`fill:${spot.index}:${first?.user.id ?? ""}`, first ? "hud-fill" : "hud-open",
        `${hudSpot(spot)} · ${first ? `Open · #1 ${displayName(first.user)}` : "Open"}`, "",
        first ? "Offer #1" : undefined, first && (() => offerNext(current, spot, first.user.id)), undefined,
        first?.user ?? null);
    }
  }
  // Show the full queue (#1, #2, ...) and let the Leader offer any waiting player to an eligible spot.
  const next = queue[0];
  const prefs = next?.preferredSpots?.map(i => spots[i]?.label).filter(Boolean).join(", ") || "Any";
  line(`queue:${hud.join}`, hud.join ? "hud-pulse hud-queue-head" : "hud-queue-head", `Queue (${queue.length})` +
    (next ? ` · #1 ${displayName(next.user)} · ${prefs}` : ""));
  if (hud.offerUserId && !queue.some(entry => entry.user.id === hud.offerUserId)) hud.offerUserId = null;
  queue.forEach((entry, idx) => {
    const uid = entry.user.id;
    const train = entry.trainMinutes ? ` · ${formatTrainDuration(entry.trainMinutes)}` : "";
    const want = (entry.preferredSpots?.map(i => spots[i]?.label).filter(Boolean).join(", ") || "Any") + train;
    const eligible = spots.filter(s => !s.pendingOffer && s.occupant?.id !== uid &&
      (!entry.preferredSpots?.length || entry.preferredSpots.includes(s.index)));
    const fallback = eligible.length ? eligible : spots.filter(s => !s.pendingOffer && s.occupant?.id !== uid);
    const expanded = hud.offerUserId === uid;
    if (fallback.length === 1) {
      const target = fallback[0];
      line(`wait:${uid}:${target.index}`, "hud-waiter", `#${idx + 1} ${displayName(entry.user)}`, want,
        `Offer ${target.label}`, () => offerPlayer(current, target, uid), undefined, entry.user);
    } else if (fallback.length > 1) {
      line(`wait:${uid}:pick`, "hud-waiter", `#${idx + 1} ${displayName(entry.user)}`, want,
        expanded ? "Close" : "Offer ▾", () => {
          hud.offerUserId = expanded ? null : uid;
          renderHud(current);
        }, undefined, entry.user);
      if (expanded) {
        picker(`wait-pick:${uid}`, fallback.map(s => ({
          label: `${s.index + 1} · ${s.label}${isOpen(s) ? "" : " (next)"}`,
          click: () => {
            hud.offerUserId = null;
            return offerPlayer(current, s, uid);
          },
        })));
      }
    } else {
      line(`wait:${uid}:none`, "hud-waiter", `#${idx + 1} ${displayName(entry.user)}`, want,
        undefined, undefined, undefined, entry.user);
    }
  });
}

function renderHud(current) {
  const { hud, state, canManage } = current;
  if (!hud?.win) return;
  const { spots, queue } = state;
  const mine = mySpot(current);
  const waiting = myEntry(current);
  const offered = myOffer(current);
  const offer = offered?.pendingOffer;
  const rows = new Map();
  let urgent = false;
  // Keep the actual controls mounted across ticks and unrelated socket updates.
  function line(key, kind, text, detail = "", label, click, decline, who = null) {
    let row = hud.rows.get(key);
    if (!row) {
      if (kind === "hud-keep" || kind === "hud-claim" || kind === "hud-expired") urgent = true;
      const name = hud.el("span", "hud-name"), note = hud.el("span", "hud-note");
      const control = click && hud.el("button");
      row = { node: hud.el("div", "", name, note), name, note, control, avatar: null, whoKey: "" };
      if (control) {
        row.node.append(control);
        const invoke = async (handler, event) => {
          if (control.disabled) return;
          control.disabled = true;
          if (row.decline) row.decline.disabled = true;
          try { await handler?.(event); }
          finally {
            control.disabled = false;
            if (row.decline) row.decline.disabled = false;
          }
        };
        control.onclick = event => invoke(row.onClick, event);
        if (decline) {
          row.decline = hud.el("button", "hud-decline", "Decline");
          row.decline.onclick = event => invoke(row.onDecline, event);
          row.node.append(row.decline);
        }
      }
    }
    row.onClick = click;
    row.onDecline = decline;
    row.node.className = `hud-row ${kind}`;
    const whoKey = who ? `${who.id ?? ""}|${displayName(who)}|${who.maplePhotoUrl ?? who.photoUrl ?? ""}|${state.world}` : "";
    if (row.whoKey !== whoKey) {
      row.whoKey = whoKey;
      if (row.avatar) {
        row.avatar.remove();
        row.avatar = null;
      }
      if (who) {
        row.avatar = hudAvatar(hud, who, state.world);
        row.node.insertBefore(row.avatar, row.name);
      }
    }
    if (row.name.textContent !== text) row.name.textContent = text;
    if (row.name.title !== text) row.name.title = text;
    if (row.note.textContent !== detail) row.note.textContent = detail;
    if (row.control && row.control.textContent !== label) row.control.textContent = label;
    rows.set(key, row);
    return row.control;
  }

  function picker(key, items) {
    const sig = items.map(item => item.label).join("\0");
    const existing = hud.rows.get(key);
    if (existing && existing.sig === sig && existing.handlers) {
      items.forEach((item, idx) => { existing.handlers[idx] = item.click; });
      rows.set(key, existing);
      return;
    }
    const node = hud.el("div", "hud-row hud-offer-pick");
    const handlers = items.map(item => item.click);
    items.forEach((item, idx) => {
      const btn = hud.el("button", "hud-pick-btn", item.label);
      btn.onclick = async () => {
        if (btn.disabled) return;
        btn.disabled = true;
        try { await handlers[idx]?.(); }
        finally { btn.disabled = false; }
      };
      node.append(btn);
    });
    rows.set(key, { node, sig, handlers });
  }

  hud.title.textContent = hud.title.title = `Ch. ${state.ch} · ${state.mapName}`;
  hud.pill.textContent = offer ? "🔔 Your turn!" : !canManage && !mine && waiting
    ? `#${queue.indexOf(waiting) + 1} in queue` : `${spots.filter(s => s.occupant).length}/${spots.length}`;
  if (offer) {
    const remaining = countdown(offer.expiresAt, true);
    line(`claim:${offered.index}:${offer.offeredAt}`, "hud-claim", "", "", `✓ Claim ${offered.label} (${remaining})`,
      () => claimOffer(current, offered),
      () => runAction(current, "leave", { scope: "offer" }, () => sameOffer(myOffer(current), offered)));
  }
  if (mine && waiting) {
    const targets = waiting.preferredSpots?.map(i => spots[i]?.label).join(", ") || "Any other";
    line("personal-queue", "", `#${queue.indexOf(waiting) + 1} in queue · ${targets}`);
  }
  if (canManage) {
    renderLeaderHud(current, line, picker);
  } else {
    const claim = state.pendingLeaderClaim;
    if (claim) {
      const seconds = Math.max(0, Math.ceil((claim.expiresAt - Date.now()) / 1000));
      const own = isOwnLeaderClaim(current, claim);
      line(`claim-wait:${claim.expiresAt}:${own ? 1 : 0}`, "hud-pending",
        `⏳ ${displayName(claim.requester)} requested Leadership`,
        seconds > 0 ? `transfers in ${formatShortTimer(seconds)}` : "transferring…",
        own ? "Cancel" : undefined, own ? () => run(current, "cancel_leader_claim") : undefined, undefined,
        claim.requester);
    }
    if (!mine && (waiting || offer)) {
      const prefs = waiting?.preferredSpots ?? current.offerPrefs;
      for (const spot of spots) {
        if (prefs?.length && !prefs.includes(spot.index)) continue;
        const who = spot.occupant ? displayName(spot.occupant) : spot.pendingOffer ? "Offered" : "Open";
        line(`watch:${spot.index}`, leavingSoon(spot) ? "hud-soon" : "", `${hudSpot(spot)} · ${who}`,
          spot.occupant && spot.leavingAt != null ? etaStatus(spot.leavingAt).label : "",
          undefined, undefined, undefined, spot.occupant ?? spot.pendingOffer?.user ?? null);
      }
    } else if (mine) {
      const next = spotQueue(queue, mine.index)[0];
      line("seat", "", hudSpot(mine), `Seated ${elapsed(mine.seatedAt)}`, undefined, undefined, undefined, mine.occupant);
      if (mine.leavingAt != null) line("eta", leavingSoon(mine) ? "hud-soon" : "", etaStatus(mine.leavingAt).label);
      line("next", "", mine.pendingOffer ? `Next up · ${displayName(mine.pendingOffer.user)}`
        : next ? `#1 ${displayName(next.user)} waiting` : "No one waiting",
        "", undefined, undefined, undefined, mine.pendingOffer?.user ?? next?.user ?? null);
    } else {
      const soonest = spots.filter(s => s.occupant && s.leavingAt != null).sort((a, b) => a.leavingAt - b.leavingAt)[0];
      line("open", "", `${spots.filter(isOpen).length} open · ${queue.length} waiting`, "", "↗ Open room", () => window.focus());
      if (soonest) line("soonest", leavingSoon(soonest) ? "hud-soon" : "", hudSpot(soonest),
        etaStatus(soonest.leavingAt).label, undefined, undefined, undefined, soonest.occupant);
    }
  }
  for (const [key, row] of hud.rows) if (rows.get(key)?.node !== row.node) row.node.remove();
  let i = 0;
  for (const { node } of rows.values()) {
    const before = hud.list.children[i++];
    if (before !== node) hud.list.insertBefore(node, before ?? null);
  }
  hud.rows = rows;
  if (urgent) hud.list.scrollTop = 0;
}

function seatedQueue(current, bar, spot, waiting) {
  const { spots } = current.state;
  if (!waiting) {
    if (spots.length < 2) return;
    const toggle = button("Queue another", () => {
      current.otherOpen = !current.otherOpen;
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
      return joinAndPromptTrain(current, runAction(current, "join", { preferredSpots: current.otherPrefs },
        () => mySpot(current)?.index === spot.index && !myEntry(current) && !myOffer(current)));
    }, "orange");
  syncOtherJoin(initial);
  bar.append(div("line other-spots", chips, trainDurationButton(current, waiting), control));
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
  const alertsBtn = showAlerts ? button("", toggleAlerts, "small turn-alerts") : null;
  if (remote) {
    if (alertsBtn) bar.append(alertsBtn);
    const { spot, rank, seated } = remote;
    if (spot) bar.append(seated ? "Seated on" : "Offered", spotPill(spot.index, spot.label));
    else bar.append(`Waiting #${rank}`);
    const label = seated ? "Leave spot" : "Leave";
    const hint = `Give up ${profile.ign}’s place on the other device?`;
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
    const label = spot ? "Decline" : "Leave";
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
        return joinAndPromptTrain(current, run(current, "join", { preferredSpots: current.selected }));
      }
    };
    if (profile ? profile.world === state.world : current.userId) send();
    else linkProfile(state.world, send);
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
  bar.append(prefs, ...(trainBtn ? [trainBtn] : []), ...(alertsBtn ? [alertsBtn] : []), waiting ? leave : join);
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
    ...queue.map(({ user }, index) => [user, `Waitlist #${index + 1}`]),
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
  if (state.status !== "active" || canManage || state.pendingLeaderClaim) return false;
  const id = me(current);
  return !id || id !== state.leaderId;
}

function isOwnLeaderClaim(current, claim) {
  if (!claim) return false;
  if (me(current) && me(current) === claim.requester.id) return true;
  return Boolean(
    profile?.verified &&
    profile.world === current.state.world &&
    claim.requester.verified &&
    displayName(claim.requester).toLowerCase() === profile.ign.toLowerCase()
  );
}

function startLeadershipClaim(current) {
  const send = () => {
    if (room !== current || current.state.status !== "active" || current.canManage) return;
    if (!current.state.leaderId) return run(current, "claim_leader");
    if (canRequestLeadership(current)) requestLeadership(current);
  };
  if (current.userId || (profile && profile.world === current.state.world)) return send();
  linkProfile(current.state.world, send);
}

function requestLeadership(current) {
  const { state } = current;
  const form = modal("Claim Leader", el("p", "",
    `Request Leadership from ${leaderName(state) || "the Leader"}? If they don't respond within 3 minutes, Leadership transfers to you.`));
  submit(form, "Request Leadership", () => {
    if (!sameLeader(state, current.state) || !canRequestLeadership(current) ||
      current.state.leaderClaimCooldownUntil > Date.now()) {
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
  const seconds = Math.ceil((until - Date.now()) / 1000);
  control.disabled = seconds > 0;
  control.textContent = control.disabled ? `👑 Claim Leader in ${formatShortTimer(seconds)}` : "👑 Claim Leader";
}

function updateClaimBanner(banner, claim) {
  const seconds = Math.ceil((claim.expiresAt - Date.now()) / 1000);
  // The server decides whether cancellation is still possible, even if this clock runs fast.
  banner.querySelector(".claim-time").textContent = seconds > 0 ? `transfers in ${formatShortTimer(seconds)}` : "transferring…";
}

function claimBanner(current) {
  const claim = current.state.pendingLeaderClaim;
  const banner = div("leader-claim", span("", "⏳ ", el("strong", "", displayName(claim.requester)),
    " requested Leadership — ", span("claim-time")));
  const cancel = () => run(current, "cancel_leader_claim");
  if (current.canManage) banner.append(button("✋ Keep Leader", () => keepLeader(current, claim), "green"));
  else if (isOwnLeaderClaim(current, claim)) banner.append(button("Cancel request", cancel));
  updateClaimBanner(banner, claim);
  return banner;
}

async function updateRoomClocks() {
  for (const item of document.querySelectorAll("#queueHub [data-expires]")) {
    item.textContent = countdown(Number(item.dataset.expires));
  }
  if (room?.state?.status === "closed" && (room.canManage || room.socket || room.retry) && closedRoomExpired(room.state)) {
    disconnect(room);
    forgetRoomSession(room.code);
    revokeManagement(room);
    renderRoom(room);
  }
  if (room?.state?.status !== "active") return;
  const { pendingLeaderClaim: claim, leaderClaimCooldownUntil } = room.state;
  const control = document.querySelector(".claim-leader:disabled");
  if (control) updateClaimButton(control, leaderClaimCooldownUntil);
  if (!claim) return;
  const banner = document.querySelector(".leader-claim");
  if (banner) updateClaimBanner(banner, claim);
  if (room.hud?.win) renderHud(room);
  // A missed socket update or a slow server clock must not leave the room stuck transferring.
  const now = Date.now();
  if (now >= claim.expiresAt && now >= (room.nextClaimRefresh ?? 0)) {
    const current = room;
    current.nextClaimRefresh = Infinity;
    await refreshPermissions(current);
    current.nextClaimRefresh = Date.now() + 5000;
  }
}

function menu(title, ...items) {
  const details = el("details", "menu", el("summary", "", title, " ▾"), div("panel", ...items));
  details.dataset.key = title;
  details.onclick = event => {
    if (event.target.closest("button")) details.open = false;
  };
  return details;
}

export function roomHeader(current) {
  const { state, canManage, code } = current;
  const live = span("");
  live.id = "queueConnection";
  const { label, canSync } = roomSyncStatus(state, me(current));
  const copy = button(span("", "Code: ", el("b", "", code)), () => copyLink(code), "small copy", "copy");
  copy.title = "Copy room link";
  const header = div("room-head", button("Lobby", () => navigate(null), "bare", "left"),
    div("title", el("h2", "", state.mapName), span("meta", `Ch. ${state.ch} · ${state.world}`)),
    span(`sync ${canSync ? "web" : ""}`, icon(canSync ? "globe" : "discord"), label, live), copy,
    canSync ? button("Sync to Discord", () => syncDiscord(code), "small sync-button", "discord") : null);
  header.dataset.key = "header";
  if (typeof window !== "undefined" && "documentPictureInPicture" in window) {
    const toggle = button("Mini HUD", () => toggleHud(current), "small hud-toggle");
    toggle.setAttribute("aria-pressed", String(Boolean(current.hud)));
    header.append(toggle);
  }
  if (state.status === "active" && !state.leaderId) {
    header.append(button("👑 Claim Leader", () => {
      if (current.canManage) return run(current, "claim_leader");
      return startLeadershipClaim(current);
    }, "small claim-leader"));
  } else if (state.leaderId && canRequestLeadership(current)) {
    const claim = button("👑 Claim Leader", () => startLeadershipClaim(current), "small claim-leader");
    if (state.leaderClaimCooldownUntil) updateClaimButton(claim, state.leaderClaimCooldownUntil);
    header.append(claim);
  }
  if (canManage) header.append(menu("Manage",
    button("Edit Channel", () => editChannel(current), "bare"),
    button("Pass Leader", () => passLeadership(current), "bare"),
    current.isMod && me(current) && state.leaderId && current.userId !== state.leaderId
      ? button("👑 Claim Leader", () => confirmAction(current, "Claim Leader",
        "Take over Party Leader right now?", "claim_leader"), "bare") : null,
    state.leaderId && (!current.isMod || current.userId === state.leaderId)
      ? button("Step down", () => confirmAction(current, "Step down",
        "Give up your Leader controls for this map?", "step_down_leader"), "bare") : null,
    button("Close Map", () => confirmAction(current, "Close Map", "Close this queue for everyone?", "close"), "bare danger")));
  if (state.pendingLeaderClaim) header.append(claimBanner(current));
  if (canManage) for (const [index, alert] of current.expiredOffers ?? []) {
    const spot = state.spots[index];
    if (!expiryApplies(spot, alert)) continue;
    const first = (isOpen(spot) || leavingSoon(spot)) && spotQueue(state.queue, index)[0];
    const banner = div("expired-offer", span("", `⏰ ${alert.message}`));
    if (first) banner.append(button(`Offer #1 · ${displayName(first.user)}`,
      () => offerNext(current, spot, first.user.id), "green"));
    banner.append(button("Dismiss", () => dismissExpiry(current, index, alert), "bare"));
    header.append(banner);
  }
  return header;
}

function addPlayerButton(current, spotIndex) {
  return button("Add Player", () => addGuest(current, "", spotIndex), "bare push", "plus");
}

export function roomRoster(current, roster, history = completedStints(current.state.spotHistory)) {
  const { spots, queue } = current.state;
  const filled = `${spots.filter(s => s.occupant).length}/${spots.length} filled`;
  if (!roster) {
    roster = el("section", "roster", el("h3"), div("leader-bar"), div("spots"));
    roster.dataset.key = "roster";
  }
  const heading = roster.querySelector("h3");
  heading.replaceChildren("Platform Spots", span("ml-count", queue.length ? `${filled} · ${queue.length} waiting` : filled));
  const leaderBar = roster.querySelector(".leader-bar");
  if (leaderBar) leaderBar.replaceChildren(span("leader", "👑 Leader: " + (leaderName(current.state) || "Unassigned")));
  const opening = nextOpeningSpot(current.state);
  if (opening) {
    const { spot, leavingAt } = opening;
    const pill = span("ml-next-opening");
    pill.dataset.nextOpening = String(leavingAt);
    pill.dataset.spotLabel = hudSpot(spot);
    pill.title = validTime(leavingAt) ? `Around ${historyTime.format(leavingAt)} · ${pill.dataset.spotLabel}` : pill.dataset.spotLabel;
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
  swapped: "Swapped", vacated: "Waitlisted", closed: "Closed",
};
const historyTime = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const historyDay = new Intl.DateTimeFormat("en-US", { weekday: "short" });

function historyRow(entry, world) {
  const { spotIndex, spotLabel, startedAt, endedAt } = entry;
  const overnight = new Date(startedAt).toDateString() !== new Date(endedAt).toDateString();
  const time = at => (overnight ? historyDay.format(at) + " " : "") + historyTime.format(at);
  const duration = endedAt - startedAt < 60000 ? "<1m" : elapsed(startedAt, endedAt);
  return el("li", "history-row",
    div("history-seat",
      div("player", avatar(entry, world), el("strong", "", entry.ign), verifiedBadge(entry)),
      spotPill(spotIndex, `${spotIndex + 1} · ${spotLabel}`)),
    span("history-range", `${time(startedAt)} – ${time(endedAt)}`),
    el("b", "history-duration", duration),
    span("history-reason", historyReasons[entry.reason] ?? "Ended"));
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
      span("", "Completed spot stints on this map")),
    entries.length
      ? el("ol", "history-list", ...entries.map(entry => historyRow(entry, world)))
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
    if (state.status === "closed" && canManage) {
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
    view.replaceChildren(roomHeader(current), quickBar(current), div("desk", mapCard(current), roster), history);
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

function place(node, spot) {
  node.style.left = `${spot.x * 100}%`;
  node.style.top = `${spot.y * 100}%`;
}

const pinInset = 5;
const pinGap = 10;
const clampPin = (value, size, extent) => {
  const inset = Math.min(extent / 2, size / 2 + pinInset);
  return Math.max(inset, Math.min(extent - inset, value));
};

// Try each label at its anchor or just clear of the center line on either side.
// At most eight spots. A pair of half-width columns always fits the reserved height.
export function pinPositions(spots, width, height, pinWidth, pinHeight) {
  const boxes = spots.map(({ x, y, width: w = pinWidth, height: h = pinHeight, offsetY = 0, drop }, i) => {
    const target = clampPin(drop?.left ?? x * width, w, width);
    const ideal = clampPin(drop?.top ?? y * height + offsetY, h, height);
    const left = (width - w - pinGap) / 2;
    const choices = new Set([target]);
    if (left >= w / 2 + pinInset) {
      choices.add(Math.min(target, left));
      choices.add(Math.max(target, width - left));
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

function mapWaiters({ spots, queue = [] }) {
  const any = [], targeted = spots.map(() => []);
  queue.forEach(({ user, preferredSpots }, i) => {
    const waiter = { user, rank: i + 1 };
    const prefs = normalizePreferences(preferredSpots, spots.length);
    if (!prefs.length) any.push(waiter);
    else for (const index of prefs) targeted[index].push(waiter);
  });
  return { any, targeted };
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

function queueDock({ spots, queue = [], world, status }, any, limit) {
  const active = spots.filter(spot => spot.occupant).length;
  const available = status !== "closed" && active < spots.length;
  const count = span(`dock-count${available ? " available" : ""}`, `${active} / ${spots.length} active`);
  if (any.length) {
    return div("queue-dock", span("dock-any", "Any spot"), ...waiterChips(any, world, limit), count);
  }
  return div("queue-dock",
    span("dock-empty", queue.length ? "Waiters queued for specific spots above" : "No one waiting"),
    count);
}

function minimap(current) {
  const { state, canManage } = current;
  const spots = state.spots.map(spot => ({ ...spot }));
  const preset = presets.find(p => p.slug === state.mapSlug);
  const aspect = preset?.aspect || 0.85;
  const bounds = blueprints[state.mapSlug]?.zoneBands;
  const shaft = Boolean(bounds);
  const tall = aspect < 0.6;
  const { any, targeted } = mapWaiters(state);
  mapObserver?.disconnect();
  const map = div("minimap");
  map.style.setProperty("--aspect", aspect);
  const { base, platforms } = schematic(spots, preset);
  map.append(base);
  const compact = i => shaft && spots.length > 5 && !targeted[i].length;
  const pins = spots.map((spot, i) => {
    const pin = minimapPin(current, spot);
    const marker = targeted[i].length ? div("pin-group", pin,
      div(`pin-waiters color-${spot.index}`, span("waiters-tag", "QUEUE"), ...waiterChips(targeted[i], state.world, 2))) : pin;
    if (compact(i)) pin.classList.add("compact-pin");
    if (canManage) dragPin(current, pin, map, spot, position, marker);
    return marker;
  });
  const rows = [];
  const zones = [];
  spots.forEach((spot, i) => {
    const controls = canManage && spotControls(current, spot, shaft);
    if (!shaft) {
      if (controls) rows.push(controls);
      return;
    }
    const label = controls || span("zone-label", el("b", "", i + 1), span("zone-name", spot.label));
    const zone = div(`zone color-${i}`, label);
    if (compact(i)) zone.classList.add("compact-zone");
    zones.push(zone);
    map.append(zone);
  });
  map.append(...pins);
  // Crowded shaft bands without waiters can fit their label and pin side by side.
  const bandHeights = shaft ? spots.map((_, i) => compact(i) ? 54 : 96) : [];
  // Reserve the tallest possible column before observing the map. A 47px strip
  // adds 7px beside a 40px pin or 52px underneath it, including the gap.
  const rowsNeeded = tall ? spots.length : Math.ceil(spots.length / 2);
  const strips = Math.min(rowsNeeded, targeted.filter(list => list.length).length);
  const space = shaft ? bandHeights.reduce((sum, h) => sum + h, 0) / (bounds[1] - bounds[0])
    : rowsNeeded * (40 + pinGap) + strips * (tall ? 7 : 52);
  map.style.setProperty("--pin-space", `${Math.ceil(space)}px`);
  let dockLimit = 5;
  let dock = queueDock(state, any, dockLimit);
  const cavern = div(`cavern${tall ? " shaft" : ""}`, icon("hills"), map, dock);
  cavern.dataset.map = state.mapSlug;
  function position() {
    const limit = cavern.clientWidth < 340 ? 3 : 5;
    if (limit !== dockLimit && any.length > 3) {
      dockLimit = limit;
      const next = queueDock(state, any, limit);
      dock.replaceWith(next);
      dock = next;
    }
    platforms.forEach((platform, i) => place(platform, spots[i]));
    // Tall maps can use the empty margins beside the artwork for waiter chips.
    const inset = tall ? (cavern.clientWidth - map.clientWidth) / 2 - 7 : 0;
    const frame = map.clientWidth + 2 * inset;
    if (shaft) {
      const minimums = map.clientHeight ? bandHeights.map(h => h / map.clientHeight) : [];
      for (const { i, start, end } of zoneBands(spots, bounds, minimums)) {
        zones[i].style.top = `${start * 100}%`;
        zones[i].style.bottom = `${(1 - end) * 100}%`;
        if (map.clientWidth) {
          const half = pins[i].offsetHeight / 2;
          const header = compact(i) ? 5 : 42;
          const y = Math.max(start * map.clientHeight + header + half,
            Math.min(spots[i].y * map.clientHeight, end * map.clientHeight - half - 4));
          pins[i].style.top = `${y}px`;
          const left = compact(i) ? zones[i].firstElementChild.offsetWidth + 10 : 0;
          const x = clampPin(inset + spots[i].x * map.clientWidth - left, pins[i].offsetWidth, frame - left);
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
    const positions = pinPositions(anchors, frame, map.clientHeight);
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
  if (rows.length) {
    const rename = el("details", "rename", el("summary", "", "Rename spots"), div("stack editor", ...rows));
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
  else if (!initial) openRoom(null);
  else {
    const saved = read("ml_active_tab");
    const tabs = document.querySelectorAll("[data-tool]");
    selectTool([...tabs].some(item => item.dataset.tool === saved) ? saved : "queues");
  }
}

function init() {
  trackRoomPointer(byId("queueView"));
  pruneWebSessions();
  window.addEventListener("focus", clearTurnAlert);
  window.addEventListener("pagehide", () => {
    clearTurnAlert();
    if (room) clearExpiredOffers(room);
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) clearTurnAlert();
  });
  document.addEventListener("click", event => {
    // Returning waiters may have reloaded since clicking Join Queue.
    if (room?.state?.status === "active" && bell?.state !== "running" && (room.canManage || myEntry(room))) unlockBell();
    for (const menu of document.querySelectorAll(".room-head details[open]")) {
      if (!menu.contains(event.target)) menu.open = false;
    }
  });
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    for (const menu of document.querySelectorAll(".room-head details[open]")) {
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
  document.addEventListener("addmlcharacter", () => characterDialog(true));
  byId("queueProfile").onclick = () => {
    characterDialog();
    for (const item of characters) {
      const token = savedPass(item);
      if (token) refreshPass(withVerification(item, token)).catch(() => {});
    }
  };
  byId("worldClockBar").addEventListener("buddieschange", renderBuddies);
  byId("clockSpritesToggle").addEventListener("change", () => queueMicrotask(() => {
    renderProfile();
    renderBuddies();
  }));
  window.addEventListener("storage", ({ key }) => {
    if (key === null || key === alertsKey) {
      alerts = read(alertsKey);
      if (alerts === "off") clearTurnAlert();
      updateAlertButton();
    }
    if (key === null || key === recentKey) {
      if (!room) renderListings();
    }
    const identityChanged = key === null || key === profileKey || key === charactersKey || key === passesKey || key === "ml_player_id";
    if (identityChanged) {
      if (key === null || key === profileKey) activationRev++;
      const previous = profile;
      playerId = read("ml_player_id");
      profile = loadProfile();
      if (room?.state && (!sameCredentials(previous) || key === "ml_player_id" || key === null)) profileChanged(room);
      characters = savedCharacters(json(read(charactersKey)), profile);
      // Avoid applying a pending verification or release to a different character.
      const dialog = byId("queueDialog");
      if (dialog.querySelector(".release-confirm, .verify-card, .characters, .character-lookup")) dialog.close();
    }
    if (identityChanged || key === buddyKey || key === spriteKey) {
      renderProfile();
      renderBuddies();
    }
  });
  renderProfile();
  renderBuddies();
  handleQueueLink(true);
  if (profile?.verified) refreshPass(profile).catch(() => {});
  window.addEventListener("hashchange", () => handleQueueLink());
  setInterval(() => {
    pruneWebSessions();
    if (!document.hidden && document.body.dataset.tab === "queues") refreshRooms();
  }, 45000);
  setInterval(updateTimers, 15000);
  setInterval(updateRoomClocks, 1000);
}

if (typeof document !== "undefined") init();
