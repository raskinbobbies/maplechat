// Keep room credentials out of shareable URLs and persistent storage.
export function parseRoomHash(hash) {
  const match = /^#queue\/([a-z0-9_-]{4,24})(?:\?([^#]*))?$/i.exec(hash);
  if (!match) return null;
  const code = match[1].toLowerCase();
  return { code, token: new URLSearchParams(match[2]).get("t"), hash: `#queue/${code}` };
}

export function parseRoomLink(value) {
  const input = value.trim();
  if (/^[a-z0-9_-]{4,24}$/i.test(input)) return parseRoomHash(`#queue/${input}`);
  if (input.startsWith("#")) return parseRoomHash(input);
  try {
    const url = new URL(input);
    if (url.origin === "https://maplelounge.app" || url.origin === "https://www.maplelounge.app") {
      return parseRoomHash(url.hash);
    }
  } catch { /* Show the validation message in the lobby. */ }
  return null;
}

export function togglePreference(selected, index) {
  if (index === null) return [];
  return selected.includes(index)
    ? selected.filter(i => i !== index)
    : [...selected, index].sort((a, b) => a - b);
}

export function elapsed(start, now = Date.now()) {
  const minutes = Math.max(0, Math.floor((now - (start ?? now)) / 60000));
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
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

export function zoneBands(spots) {
  const order = spots.map(({ y }, i) => ({ y, i })).sort((a, b) => a.y - b.y);
  return order.map(({ y, i }, n) => ({
    i, start: n ? (order[n - 1].y + y) / 2 : 0,
    end: n + 1 < order.length ? (order[n + 1].y + y) / 2 : 1,
  }));
}

const buddyKey = "mc_translator_clock_friends_v1";
const spriteKey = "mc_translator_classicrank_sprites_v1";
const profileKey = "ml_character";
const recentKey = "ml_recent_rooms";
const tokenKey = code => `ml_queue_token_${code}`;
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

const QUEUE_API_BASE = typeof location !== "undefined" &&
  (location.hostname === "localhost" || location.hostname === "127.0.0.1") && read("ml_queue_api_override")
  ? read("ml_queue_api_override") : "https://queue.maplelounge.app";
const api = `${QUEUE_API_BASE.replace(/\/$/, "")}/api/web`;
const mapImage = slug => `${api}/maps/${encodeURIComponent(slug)}.png`;

async function request(path, body, token) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers["Content-Type"] = "application/json";
  let response;
  try {
    response = await fetch(api + path, {
      method: body ? "POST" : "GET", headers, body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000), redirect: "error",
    });
  } catch {
    throw new Error("Couldn’t reach the queue service. Check your connection and try again.");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.ok) {
    const reasons = {
      invalid_ign: "Use 2–13 letters or numbers.",
      not_found: "Character not found. Check the spelling and world.",
      no_photo: "ClassicRank has no photo for this character yet.",
      unavailable: "ClassicRank is unavailable. Try again shortly.",
      rate_limited: "ClassicRank is busy. Try again shortly.",
    };
    const message = data?.error || data?.reply || reasons[data?.reason] || `Queue service error (${response.status}).`;
    throw Object.assign(new Error(message.replaceAll("**", "")), { status: response.status });
  }
  return data;
}

// Strings passed to append() are always text nodes, including Discord names and labels.
function el(tag, classes, ...children) {
  const node = document.createElement(tag);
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
  return Object.assign(el("input"), { required: true, autocomplete: "off", value }, props);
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
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { box.hidden = true; }, 4200);
}

function modal(title, ...contents) {
  const dialog = byId("queueDialog");
  const close = button(icon("cross"), () => dialog.close(), "bare");
  close.setAttribute("aria-label", "Close");
  const heading = el("h2", "", title);
  heading.id = "queueDialogTitle";
  const form = el("form", "stack", ...contents);
  dialog.replaceChildren(div("line", heading, close), form);
  if (!dialog.open) dialog.showModal();
  return form;
}

function submit(form, label, run, classes = "orange") {
  const error = el("p", "error");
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
      await run();
      if (form.isConnected) byId("queueDialog").close();
    } catch (err) {
      error.textContent = err.message;
    } finally {
      go.disabled = false;
      go.textContent = label;
    }
  };
}

function avatar(user, world) {
  const name = user.ign || user.name;
  const frame = span("avatar", name?.[0]?.toUpperCase() || "?");
  if (read(spriteKey) === "0") return frame;
  const image = el("img");
  image.alt = "";
  image.loading = "lazy";
  image.draggable = false;
  image.onerror = () => image.remove();
  const photo = user.maplePhotoUrl || user.photoUrl;
  if (typeof photo === "string" && /^https:\/\/classicrank\.com\/photos\/\d+\.png(?:\?v=[\w%._:+ -]{1,64})?$/.test(photo)) {
    image.src = photo;
  } else if (validIgn.test(name) && worlds.includes(world)) {
    image.src = `https://classicrank.com/api/avatar/${world.toLowerCase()}/${encodeURIComponent(name)}`;
  } else return frame;
  frame.append(image);
  return frame;
}

function loadProfile() {
  const saved = json(read(profileKey));
  return typeof saved?.ign === "string" && validIgn.test(saved.ign) && worlds.includes(saved.world) ? saved : null;
}

let profile = loadProfile();
let playerId = read("ml_player_id");
function actor() {
  playerId ||= read("ml_player_id");
  if (!playerId) {
    playerId = `web_${crypto.randomUUID()}`;
    save("ml_player_id", playerId);
  }
  return { id: playerId, name: profile?.ign, ign: profile?.ign, maplePhotoUrl: profile?.photoUrl };
}

function renderProfile() {
  const pill = byId("queueProfile");
  if (profile) pill.replaceChildren(avatar(profile, profile.world), profile.ign, el("small", "", profile.world));
  else pill.replaceChildren(icon("link"), "Link IGN");
}

const ignInput = name => input(name, { placeholder: "Character name", pattern: "[A-Za-z0-9]{2,13}", maxLength: 13 });
const worldSelect = world => select(worlds.map(name => [name, name]), world || "Windia");
const channelInput = ch => input(ch, { type: "number", min: 1, max: 99 });
const lookup = (ign, world) => request(`/classicrank?${new URLSearchParams({ ign, world })}`);

function linkProfile(world, next) {
  const name = ignInput(profile?.ign || "");
  const server = worldSelect(world || profile?.world);
  server.disabled = Boolean(world);
  const form = modal("Link IGN", el("p", "", "Look up your MapleStory Classic character on ClassicRank."),
    field("In-game name", name), field("World", server));
  submit(form, "Verify & Link", async () => {
    const { character } = await lookup(name.value, server.value);
    if (!form.isConnected || !byId("queueDialog").open) return;
    profile = character;
    save(profileKey, JSON.stringify(profile));
    renderProfile();
    notify(`Linked ${character.ign} · ${character.world}`);
    next?.();
  });
}

function preferences(spots, initial, onChange) {
  const row = div("prefs");
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", "Spot preference");
  let selected = initial;
  const chips = [null, ...spots.map((_, i) => i)].map(i => {
    const chip = button(i === null ? "Any" : `${i + 1} ${spots[i].label}`, () => {
      selected = togglePreference(selected, i);
      sync();
      onChange(selected);
    }, i === null ? "pref" : `pref color-${i}`);
    row.append(chip);
    return chip;
  });
  function sync() {
    chips.forEach((chip, n) => chip.setAttribute("aria-pressed", n ? selected.includes(n - 1) : !selected.length));
  }
  sync();
  return row;
}


// The lobby stays usable while the preset and public room requests settle.
let presets = [
  ["rotting2", "Rotting Shaft II", 0.41, "Top,Upper,Lower,Bot"],
  ["pd3", "Perilous Descent III", 0.8, "Top,Mid-Right,Lower,Bot-Left,Bot-Right"],
  ["sleepy3", "Sleepy Dungeon III", 0.42, "Top,Mid,Lower,Bot"],
  ["sleepy4", "Sleepy Dungeon IV", 0.53, "Top,Mid,Bot"],
  ["dv2", "Dangerous Valley II", 1.27, "Top,Mid,Bot-Left,Bot-Right"],
].map(([slug, name, aspect, labels]) => ({
  slug, name, aspect, spots: labels.split(",").map(label => ({ label })), hasImage: true,
}));
const custom = { slug: "custom", name: "Custom Map" };
let directory = [];
let directoryError = "";
let presetsRequested = false;
let room = null;
let buddies = [];

function renderBuddies() {
  buddies = parseBuddies(read(buddyKey));
  byId("savedBuddyCount").textContent = buddies.length;
  if (room?.state) renderRoom(room);
}

function roomSwitcher() {
  const recent = json(read(recentKey));
  const list = new Map();
  if (room?.state?.status === "active") list.set(room.code, room.state);
  for (const entry of [...directory, ...(Array.isArray(recent) ? recent : [])]) {
    if (entry?.status === "active" && typeof entry.code === "string"
      && /^[a-z0-9_-]{4,24}$/.test(entry.code) && !list.has(entry.code)) {
      list.set(entry.code, entry);
    }
  }
  const rooms = div("room-list");
  const heading = room ? button("Lobby", () => navigate(null), "bare", "layers")
    : el("strong", "lobby-label", icon("layers"), "Map Queues");
  for (const [code, entry] of list) {
    const b = button(span("room-title", entry.mapName), () => navigate({ code }), "room-chip");
    b.append(span("channel", `· Ch.${entry.ch}`));
    b.title = `${entry.world} · ${code}`;
    b.append(span("source", icon(entry.source === "web" ? "globe" : "discord"), entry.world));
    if (room?.code === code) {
      b.setAttribute("aria-current", "page");
      b.prepend(span("dot"));
    }
    rooms.append(b);
  }
  if (directoryError) {
    const retry = button("Lobby offline · Retry", refreshRooms, "bare danger");
    retry.title = directoryError;
    rooms.append(retry);
  }
  rooms.hidden = !rooms.childElementCount;
  byId("queueRooms").replaceChildren(heading, rooms, button("New Queue", () => newQueue(), "orange", "plus"));
}

function remember(current) {
  const { code, state } = current;
  const recent = json(read(recentKey));
  const entries = Array.isArray(recent) ? recent.filter(item => item?.code !== code) : [];
  const { mapName, ch, world, source, status } = state;
  if (status === "active") entries.unshift({ code, mapName, ch, world, source, status });
  else directory = directory.filter(item => item.code !== code);
  save(recentKey, JSON.stringify(entries.slice(0, 6)));
  roomSwitcher();
}

async function refreshRooms() {
  try {
    const data = await request("/rooms");
    directory = data.rooms;
    directoryError = "";
  } catch (err) {
    directoryError = err.message;
  }
  roomSwitcher();
}

function lobby() {
  const code = input("", { placeholder: "Room code or MapleLounge link", type: "text" });
  const join = el("form", "join-link", field("Join by Room Code / Link", code), el("button", "orange", "Join Room"));
  join.onsubmit = event => {
    event.preventDefault();
    const route = parseRoomLink(code.value);
    if (route) navigate(route);
    else notify("Enter a room code or a maplelounge.app room link.");
  };
  const choices = div("presets");
  for (const preset of [...presets, custom]) {
    const b = button(el("strong", "", preset.name), () => newQueue(preset.slug), "preset");
    const tile = span("thumb", icon(preset.spots ? "layers" : "plus"));
    if (preset.hasImage) {
      const image = el("img");
      image.alt = "";
      image.onerror = () => image.remove();
      image.src = mapImage(preset.slug);
      tile.append(image);
    }
    b.prepend(tile);
    b.append(el("small", "", preset.spots ? `${preset.spots.length} spots` : "Choose your own spots"));
    choices.append(b);
  }
  byId("queueView").replaceChildren(div("lobby panel",
    el("h2", "", "Find a spot for your party"),
    el("p", "", "Start a queue on a Classic World map or join a room with a code or link."),
    choices, join));
}

function newQueue(slug = presets[0].slug) {
  const map = select([...presets, custom].map(p => [p.slug, p.name]), slug);
  const name = input("", { placeholder: "Map name", maxLength: 56 });
  const labels = input("Top, Mid, Bot", { maxLength: 208 });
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
  const ch = channelInput(1);
  const world = worldSelect(profile?.world);
  const visibility = select([["public", "Public Lobby"], ["unlisted", "Unlisted · link only"]], "public");
  const form = modal("New Queue", field("Map", map), preview, fields,
    div("pair", field("Channel", ch), field("World", world)), field("Visibility", visibility));
  const create = async () => {
    const body = { mapSlug: map.value, ch: Number(ch.value), world: world.value, isPublic: visibility.value === "public" };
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
    const open = async () => {
      const result = await request("/rooms", { ...body, creator: actor() });
      navigate({ code: result.code, token: result.leaderToken }, result);
    };
    if (profile?.world === body.world) return open();
    linkProfile(body.world, () => {
      const confirm = modal("Create Queue", el("p", "", `${body.mapName || map.selectedOptions[0].text} · Ch. ${body.ch} · ${body.world}`),
        div("flex", avatar(profile, body.world), profile.ign, body.isPublic ? "· Public Lobby" : "· Unlisted"));
      submit(confirm, "Create Queue", open);
    });
  };
  submit(form, "Create Queue", create);
}

function selectTool(tab) {
  document.body.dataset.tab = tab;
  for (const item of document.querySelectorAll("[data-tool]")) {
    if (item.dataset.tool === tab) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  }
  save("ml_active_tab", tab);
  document.dispatchEvent(new Event("toolchange"));
  if (tab === "queues") {
    if (!room && !byId("queueView").querySelector(".lobby")) lobby();
    if (!presetsRequested) loadPresets();
    renderBuddies();
    roomSwitcher();
    refreshRooms();
  }
}

function navigate(route, created) {
  history.pushState(null, "", route ? `#queue/${route.code}` : location.pathname + location.search);
  openRoom(route, created);
}

function openRoom(route, created) {
  if (room) disconnect(room);
  byId("queueDialog").close();
  if (route?.token) save(tokenKey(route.code), route.token, "sessionStorage");
  if (route?.hash && location.hash !== route.hash) history.replaceState(null, "", route.hash);
  if (!route) {
    room = null;
    return selectTool("queues");
  }
  const { code } = route;
  const current = room = {
    code, token: route.token || read(tokenKey(code), "sessionStorage"),
    status: "Connecting", retries: 0, selected: [], pendingPrefs: null,
  };
  byId("queueView").replaceChildren(div("panel loading", "Opening room…"));
  selectTool("queues");
  async function start() {
    try {
      const data = created || await request(`/rooms/${code}`, undefined, current.token);
      if (room !== current) return;
      current.userId = data.userId;
      current.isMod = data.isMod;
      current.canManage = data.canManage || data.role === "leader";
      applyState(current, data.state);
      if (data.state.status === "active") connect(current);
    } catch (err) {
      if (room !== current) return;
      byId("queueView").replaceChildren(div("panel loading", err.message,
        button("Retry", start), button("Back to lobby", () => navigate(null))));
    }
  }
  start();
}

function disconnect(current) {
  clearTimeout(current.retry);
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
  label.textContent = status;
}

function connect(current) {
  if (room !== current || current.state.status !== "active") return;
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

const me = current => current.userId || (current.state.source === "web" ? playerId : null);
const myEntry = current => current.state.queue.find(entry => entry.user.id === me(current));
const spotUser = spot => spot.occupant || spot.pendingOffer?.user;
const isOpen = spot => !spotUser(spot);
const displayName = user => user.ign || user.name;
const guest = user => user.id.startsWith("guest_");

function applyState(current, state) {
  if (room !== current) return;
  const previous = current.state;
  if (previous && previous.roomId === state.roomId && previous.revision >= state.revision) return;
  if (previous && previous.roomId !== state.roomId) return openRoom({ code: current.code });
  current.state = state;
  if (previous || state.source === "web") {
    current.canManage = current.isMod || Boolean(me(current) && state.leaderId === me(current));
  }
  if (!current.canManage) current.draft = null;
  current.selected = current.selected.filter(i => i < state.spots.length);
  if (state.status !== "active") {
    disconnect(current);
    byId("queueDialog").close();
  }
  remember(current);
  renderRoom(current);
}

async function action(current, action, fields = {}) {
  if (room !== current) return;
  const data = await request(`/rooms/${current.code}/action`, { action, actor: actor(), ...fields }, current.token);
  if (data.leaderToken) {
    current.token = data.leaderToken;
    save(tokenKey(current.code), data.leaderToken, "sessionStorage");
  }
  applyState(current, data.state);
}

function run(current, name, fields) {
  return action(current, name, fields).catch(err => {
    if (room === current) notify(err.message);
  });
}

// Preserve click order across slow POSTs and socket echoes. A preference change never rejoins.
async function changePreference(current, selected) {
  if (!myEntry(current)) {
    current.selected = selected;
    return;
  }
  current.pendingPrefs = selected;
  if (current.savingPrefs) return;
  current.savingPrefs = true;
  while (room === current && myEntry(current) && current.pendingPrefs) {
    const preferredSpots = current.pendingPrefs;
    await run(current, "set_pref", { preferredSpots });
    if (current.pendingPrefs === preferredSpots) current.pendingPrefs = null;
  }
  current.savingPrefs = false;
  current.pendingPrefs = null;
  if (room === current) renderRoom(current);
}


function confirmAction(current, title, description, name, fields) {
  const form = modal(title, el("p", "", description));
  submit(form, title, () => action(current, name, fields));
}

function editChannel(current) {
  const ch = channelInput(current.state.ch);
  const form = modal("Edit Channel", field("Channel · 1–99", ch));
  submit(form, "Save Channel", () => action(current, "edit_ch", { newCh: Number(ch.value) }));
}

function addGuest(current, initial = "", spotIndex = null) {
  const { spots, world } = current.state;
  const name = ignInput(initial);
  const destination = select([["", "Waitlist"], ...spots.filter(isOpen).map(s => [s.index, `${s.index + 1} · ${s.label}`])], spotIndex ?? "");
  let preferredSpots = [];
  const prefs = div("stack", "Spot preference", preferences(spots, [], value => { preferredSpots = value; }));
  destination.onchange = () => { prefs.hidden = destination.value !== ""; };
  destination.onchange();
  const form = modal("Add IGN", field(`ClassicRank · ${world}`, name), field("Add to", destination), prefs);
  submit(form, "Look Up & Add", async () => {
    const { character } = await lookup(name.value, world);
    if (!form.isConnected || !byId("queueDialog").open) return;
    await action(current, "add_guest", {
      guest: { ign: character.ign, maplePhotoUrl: character.photoUrl },
      spotIndex: destination.value === "" ? null : Number(destination.value), preferredSpots,
    });
  });
}

function chooseMove(current, user) {
  const targetUserId = user.id;
  const options = div("prefs");
  for (const spot of current.state.spots) {
    if (spot.pendingOffer || spot.occupant?.id === targetUserId) continue;
    const label = `${spot.label} · ${spot.occupant ? displayName(spot.occupant) : "Open"}`;
    options.append(button(label, () => {
      byId("queueDialog").close();
      run(current, "seat_move", { targetUserId, spotIndex: spot.index });
    }));
  }
  if (!options.childElementCount) options.append("No other spots available.");
  const form = modal(`Move ${displayName(user)}`, el("p", "", "Choose a spot to move or swap."), options);
  if (!guest(user) && targetUserId !== current.state.leaderId) {
    form.append(button("Pass Leadership", () => confirmAction(current, "Pass Leadership",
      `Make ${displayName(user)} the new leader?`, "pass_leader", { targetUserId })));
  }
}

function makeDraggable(current, node, user) {
  if (!current.canManage || current.draft) return;
  node.draggable = true;
  node.ondragstart = event => {
    current.drag = user;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", displayName(user));
  };
  node.ondragend = () => {
    current.drag = null;
    document.querySelectorAll("#queueHub .over").forEach(item => item.classList.remove("over"));
  };
}

function dropTarget(current, node, spot) {
  if (!current.canManage || current.draft || spot.pendingOffer) return;
  node.ondragover = event => {
    const id = current.drag?.id;
    if (!id || spot.occupant?.id === id || (spot.occupant && current.state.queue.some(q => q.user.id === id))) return;
    event.preventDefault();
    node.classList.add("over");
  };
  node.ondragleave = () => node.classList.remove("over");
  node.ondrop = event => {
    event.preventDefault();
    node.classList.remove("over");
    const user = current.drag;
    if (!user) return;
    const fields = { targetUserId: user.id, spotIndex: spot.index };
    if (current.state.queue.some(q => q.user.id === user.id)) {
      if (!isOpen(spot)) return;
      const form = modal(`${displayName(user)} · ${spot.label}`);
      for (const [name, label] of [["fill", "Offer Spot"], ["seat_move", "Seat Now"]]) {
        form.append(button(label, () => {
          byId("queueDialog").close();
          run(current, name, fields);
        }, name === "fill" ? "green" : ""));
      }
    } else run(current, "seat_move", fields);
  };
}

function timer(start, waiting = false) {
  const time = span("time", elapsed(start));
  if (start) time.dataset.since = start;
  return waiting ? span("time", "waiting ", time) : time;
}

function updateTimers() {
  const now = Date.now();
  for (const item of document.querySelectorAll("#queueHub [data-since]")) {
    item.textContent = elapsed(Number(item.dataset.since), now);
  }
}

function countdown(expiresAt) {
  const seconds = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
  return seconds ? `expires in ${Math.floor(seconds / 60)}m ${seconds % 60}s` : "Offer expired";
}

function player(current, user) {
  const { world, leaderId } = current.state;
  return div("player", avatar(user, world), el("strong", "", displayName(user)),
    user.id === leaderId ? icon("royal") : null, guest(user) ? el("em", "", "(in-game)") : null);
}

function removeButton(current, user, cancel = false) {
  const label = cancel ? "Cancel Offer" : "Remove";
  const b = button(cancel ? "Cancel" : icon("cross"), () => confirmAction(current, label,
    `${cancel ? "Cancel the offer for" : "Remove"} ${displayName(user)} from this room?`,
    "remove", { targetUserId: user.id }), "bare danger");
  b.setAttribute("aria-label", `${label} · ${displayName(user)}`);
  return b;
}

function spotCard(current, spot) {
  const { index: spotIndex, occupant, pendingOffer } = spot;
  const card = div(`spot panel color-${spotIndex}`, div("kind", span("num", spotIndex + 1), spot.label));
  card.id = `queueSpot${spotIndex}`;
  card.tabIndex = -1;
  dropTarget(current, card, spot);
  if (occupant) {
    card.append(player(current, occupant), timer(spot.seatedAt));
    if (current.canManage) {
      makeDraggable(current, card, occupant);
      card.append(button("Swap", () => chooseMove(current, occupant), "small", "swap"), removeButton(current, occupant));
    }
  } else if (pendingOffer) {
    const { user, expiresAt } = pendingOffer;
    const clock = span("expires", countdown(expiresAt));
    clock.dataset.expires = expiresAt;
    card.classList.add("pending");
    card.append(div("offered", player(current, user), clock));
    if (user.id === me(current)) {
      card.append(button("✓ Claim Spot", () => run(current, "claim", { spotIndex }), "small green"));
    }
    if (current.canManage) {
      card.append(button("Seat Now", () => run(current, "seat_move", { spotIndex, targetUserId: user.id }), "small"),
        removeButton(current, user, true));
    }
  } else {
    card.classList.add("open");
    const first = current.state.queue.find(entry => !entry.preferredSpots?.length || entry.preferredSpots.includes(spotIndex));
    const info = div("open-info", span("flex", span("dot"), "Open Spot"));
    card.append(info);
    if (current.canManage) {
      info.append(el("small", "", first ? `Next up · ${displayName(first.user)}` : "Drop a player here or add an IGN"));
      if (first) card.append(button("Offer #1", () => run(current, "fill", { spotIndex }), "small offer", "up"));
      else card.append(button("Add IGN", () => addGuest(current, "", spotIndex), "small offer", "plus"));
    }
  }
  return card;
}

const spotPill = (index, label) => span(`pill color-${index}`, label);

function waiter(current, entry, rank) {
  const { user, preferredSpots = [] } = entry;
  const spots = current.state.spots;
  const prefs = div("prefs");
  for (const i of preferredSpots) if (spots[i]) prefs.append(spotPill(i, spots[i].label));
  if (!prefs.childElementCount) prefs.append(span("pill", "Any"));
  const row = div("wait", span("rank", `#${rank}`), player(current, user), timer(entry.joinedAt, true), prefs);
  if (!current.canManage) return row;
  makeDraggable(current, row, user);
  const open = spots.filter(isOpen);
  const picker = div("picker");
  const assign = (name, spot) => run(current, name, { spotIndex: spot.index, targetUserId: user.id });
  function pick(name) {
    const preferred = open.find(spot => preferredSpots.includes(spot.index));
    if (preferred) return assign(name, preferred);
    if (picker.dataset.action === name) {
      picker.replaceChildren();
      delete picker.dataset.action;
      return;
    }
    picker.dataset.action = name;
    picker.replaceChildren(name === "fill" ? "Offer" : "Seat", ...open.map(spot =>
      button(spot.label, () => assign(name, spot), "small")));
  }
  const offer = button("Offer Spot", () => pick("fill"), "small offer");
  const seat = button("Seat Now", () => pick("seat_move"), "small seat");
  offer.disabled = seat.disabled = !open.length;
  row.append(div("tools", icon("grip"), offer, seat, removeButton(current, user)), picker);
  return row;
}

function quickBar(current) {
  const { state, canManage, selected, pendingPrefs } = current;
  const bar = div("quick panel stack");
  if (state.source !== "web" && !current.userId) {
    bar.append(el("p", "", "Viewing a Discord room. Use Open in Web from Discord to join or manage it."));
    return bar;
  }
  const waiting = myEntry(current);
  const seated = state.spots.some(s => spotUser(s)?.id && spotUser(s).id === me(current));
  if (!seated) {
    const chips = preferences(state.spots, pendingPrefs || waiting?.preferredSpots || (waiting ? [] : selected),
      next => changePreference(current, next));
    bar.append(div("prefs", el("strong", "", "Spot preference"), chips));
  }
  const join = () => {
    const send = () => run(current, "join", { preferredSpots: current.selected });
    if (current.userId || profile?.world === state.world) send();
    else linkProfile(state.world, send);
  };
  const actions = div("actions", waiting || seated
    ? button("Leave", () => confirmAction(current, "Leave", "Give up your place in this room?", "leave"), "danger")
    : button("Join Queue", join, "green", "plus"));
  bar.append(actions);
  if (canManage) {
    actions.append(button("Add IGN", () => addGuest(current), "", "plus"));
    const present = new Set([...state.spots.map(spotUser), ...state.queue.map(q => q.user)]
      .filter(Boolean).map(user => displayName(user).toLowerCase()));
    const strip = div("friends", span("", "From Buddies / Guild"));
    for (const buddy of buddies) {
      if (present.has(buddy.name.toLowerCase())) continue;
      const chip = button(buddy.name, () => addGuest(current, buddy.name), "chip");
      chip.prepend(avatar(buddy, state.world));
      if (buddy.tag) chip.append(el("small", "", buddy.tag.replace(/^Guild:\s*/i, "")));
      chip.append(icon("plus"));
      strip.append(chip);
    }
    if (strip.childElementCount > 1) bar.append(strip);
  }
  return bar;
}

function renderRoom(current) {
  const { state, canManage, status } = current;
  const view = byId("queueView");
  if (state.status !== "active") {
    view.replaceChildren(div("panel loading", `${state.mapName} · Queue closed`, button("Back to lobby", () => navigate(null))));
    return;
  }
  const scroll = view.querySelector(".waitlist")?.scrollTop || 0;
  const focusedChip = [...view.querySelectorAll(".pref")].indexOf(document.activeElement);
  const live = span("");
  live.id = "queueConnection";
  const web = state.source === "web";
  const header = div("line", el("h2", "", state.mapName),
    span(`sync ${web ? "web" : ""}`, icon(web ? "globe" : "discord"), web ? "Web Room" : "Discord Synced", live));
  const meta = div("meta", el("strong", "", `Ch. ${state.ch}`), span("sep", "·"), state.world, span("sep", "·"),
    span("active", `${state.spots.filter(s => s.occupant).length}/${state.spots.length} active`));
  if (canManage) meta.append(button("Edit Ch", () => editChannel(current), "bare push", "edit"), "·",
    button("End Map", () => confirmAction(current, "End Map", "Close this queue for everyone?", "close"), "bare danger"));
  const list = div("waitlist panel", ...state.queue.map((entry, i) => waiter(current, entry, i + 1)));
  if (!state.queue.length) list.append(div("wait", "No one waiting"));
  const roster = el("section", "roster", header, meta,
    el("h3", "", icon("layers"), "Platform Spots"),
    div("spots", ...state.spots.map(spot => spotCard(current, spot))),
    el("h3", "", icon("people"), "Waitlist", span("ml-count", state.queue.length)), list, quickBar(current));
  const oldMap = view.querySelector(".map-card");
  // Live roster changes must not discard unsaved pin edits or interrupt pointer capture.
  if (current.draft && oldMap?.classList.contains("editing")) view.querySelector(".roster").replaceWith(roster);
  else view.replaceChildren(div("desk", mapCard(current), roster));
  list.scrollTop = scroll;
  if (focusedChip >= 0) view.querySelectorAll(".pref")[focusedChip]?.focus({ preventScroll: true });
  connection(current, status);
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

function dragPin(pin, map, spot, update) {
  const clamp = n => Math.max(0.05, Math.min(0.95, n));
  function move(x, y) {
    spot.x = clamp(x);
    spot.y = clamp(y);
    place(pin, spot);
    update();
  }
  pin.onpointerdown = event => {
    if (event.button !== 0) return;
    pin.setPointerCapture(event.pointerId);
    pin.focus({ preventScroll: true });
  };
  pin.onpointermove = event => {
    if (!pin.hasPointerCapture(event.pointerId)) return;
    const rect = map.getBoundingClientRect();
    move((event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height);
  };
  pin.onkeydown = event => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!step) return;
    event.preventDefault();
    move(spot.x + step[0] / 100, spot.y + step[1] / 100);
  };
}

function minimap(current) {
  const { state, draft } = current;
  const spots = draft || state.spots;
  const preset = presets.find(p => p.slug === state.mapSlug);
  const aspect = preset?.aspect || 0.85;
  const shaft = state.mapSlug === "rotting2" || aspect < 0.6;
  const map = div("minimap");
  map.style.setProperty("--aspect", aspect);
  const base = div("schematic");
  map.append(base);
  const platforms = spots.map((spot, i) => {
    const platform = span(`platform color-${i}`);
    base.append(platform);
    return platform;
  });
  if (state.mapSlug !== "custom" && preset?.hasImage !== false) {
    const image = el("img", "terrain");
    image.alt = "";
    image.draggable = false;
    image.onload = () => { base.hidden = true; };
    image.onerror = () => image.remove();
    image.src = mapImage(state.mapSlug);
    map.append(image);
  }
  const zones = shaft ? spots.map((spot, i) => {
    const zone = div(`zone color-${i}${!draft && isOpen(spot) ? " open" : ""}`,
      span("zone-label", el("b", "", i + 1), span("zone-name", spot.label)));
    map.append(zone);
    return zone;
  }) : [];
  function position() {
    platforms.forEach((platform, i) => place(platform, spots[i]));
    if (shaft) for (const { i, start, end } of zoneBands(spots)) {
      zones[i].style.top = `${start * 100}%`;
      zones[i].style.bottom = `${(1 - end) * 100}%`;
    }
  }
  position();
  spots.forEach((spot, i) => {
    const user = spotUser(spot);
    const pin = button(draft ? i + 1 : user ? avatar(user, state.world) : icon("plus"), () => {
      if (!draft) byId(`queueSpot${i}`).focus();
    }, `pin color-${i}`);
    pin.setAttribute("aria-label", `${i + 1} · ${spot.label} · ${draft ? "Move pin" : user ? displayName(user) : "Open"}`);
    place(pin, spot);
    if (draft) {
      dragPin(pin, map, spot, position);
    } else {
      if (!user) pin.classList.add("open");
      if (spot.pendingOffer) pin.classList.add("pending");
      if (user && user.id === state.leaderId) pin.append(icon("royal"));
      if (spot.occupant) makeDraggable(current, pin, user);
      dropTarget(current, pin, spot);
      pin.append(span("pin-name", shaft ? null : `${i + 1} · `, user ? displayName(user) : "OPEN"));
    }
    map.append(pin);
  });
  return div(`cavern${shaft ? " shaft" : ""}`, map);
}

function pinEditor(current) {
  const draft = current.draft;
  const editor = div("stack editor", "Drag pins or move them with the arrow keys.");
  const redraw = () => byId("queueView").querySelector(".map-card").replaceWith(mapCard(current));
  draft.forEach((spot, i) => {
    const name = input(spot.label, { maxLength: 24 });
    name.setAttribute("aria-label", `Spot ${i + 1} label`);
    name.oninput = () => {
      spot.label = name.value;
      const label = byId("queueView").querySelectorAll(".zone-name")[i];
      if (label) label.textContent = name.value;
    };
    const row = div(`flex color-${i}`, span("num", i + 1), name);
    // Occupants and offers are keyed by index. Only remove the last slot to avoid shifting people.
    if (draft.length > 1 && i === draft.length - 1) {
      const remove = button(icon("cross"), () => { draft.pop(); redraw(); }, "bare danger");
      remove.setAttribute("aria-label", "Remove last spot");
      remove.disabled = Boolean(spotUser(current.state.spots[i] || {}));
      row.append(remove);
    }
    editor.append(row);
  });
  if (draft.length < 8) editor.append(button("Add Spot", () => {
    // Put the new pin in the widest gap, including the edges of the map.
    const ys = [0, ...draft.map(s => s.y), 1].sort((a, b) => a - b);
    let gap = 1;
    for (let i = 2; i < ys.length; i++) {
      if (ys[i] - ys[i - 1] > ys[gap] - ys[gap - 1]) gap = i;
    }
    draft.push({ label: `Spot ${draft.length + 1}`, x: 0.5, y: (ys[gap] + ys[gap - 1]) / 2 });
    redraw();
  }, "", "plus"));
  editor.append(div("actions", button("Cancel", () => {
    current.draft = null;
    renderRoom(current);
  }), button("Save Pins", async () => {
    if (draft.some(s => !s.label.trim())) return notify("Give each spot a name.");
    try {
      await action(current, "edit_spots", { spots: draft });
      current.draft = null;
      if (room === current) renderRoom(current);
    } catch (err) { notify(err.message); }
  }, "orange")));
  return editor;
}

function mapCard(current) {
  const card = el("aside", "map-card panel", minimap(current));
  card.setAttribute("aria-label", `${current.state.mapName} minimap`);
  if (current.draft) {
    card.classList.add("editing");
    card.append(pinEditor(current));
  } else {
    const actions = div("actions", button("Copy Link", () => copyLink(current.code), "", "link"));
    if (current.canManage) actions.prepend(button("Edit Pins", () => {
      current.draft = current.state.spots.map(({ label, x, y }) => ({ label, x, y }));
      renderRoom(current);
    }, "", "edit"));
    card.append(actions);
  }
  return card;
}

async function loadPresets() {
  presetsRequested = true;
  try {
    const data = await request("/presets");
    presets = data.presets;
    if (room?.state) renderRoom(room);
    else if (!room) {
      const code = byId("queueView").querySelector("input");
      if (!code?.value && code !== document.activeElement) lobby();
    }
  } catch {
    // Keep the built-in presets and retry the next time the queue tab opens.
    presetsRequested = false;
  }
}

function init() {
  const tabs = document.querySelectorAll("[data-tool]");
  for (const b of tabs) {
    b.onclick = () => {
      const tab = b.dataset.tool;
      if (tab === document.body.dataset.tab) return;
      const hash = tab === "queues" && room ? `#queue/${room.code}` : "";
      history.replaceState(null, "", location.pathname + location.search + hash);
      selectTool(tab);
    };
  }
  byId("reopenIntroBtn").addEventListener("click", () => document.querySelector('[data-tool="chat"]').click());
  byId("queueProfile").onclick = () => linkProfile();
  byId("worldClockBar").addEventListener("buddieschange", renderBuddies);
  byId("clockSpritesToggle").addEventListener("change", () => queueMicrotask(() => {
    renderProfile();
    renderBuddies();
  }));
  window.addEventListener("storage", ({ key }) => {
    if (key === null || key === buddyKey || key === spriteKey || key === profileKey || key === "ml_player_id") {
      playerId = read("ml_player_id");
      profile = loadProfile();
      renderProfile();
      renderBuddies();
    }
  });
  renderProfile();
  renderBuddies();
  const route = parseRoomHash(location.hash);
  const saved = read("ml_active_tab");
  if (route) openRoom(route);
  else {
    selectTool([...tabs].some(item => item.dataset.tool === saved) ? saved : "queues");
  }
  window.addEventListener("hashchange", () => openRoom(parseRoomHash(location.hash)));
  setInterval(() => {
    if (!document.hidden && document.body.dataset.tab === "queues") refreshRooms();
  }, 45000);
  setInterval(updateTimers, 15000);
  setInterval(() => {
    for (const item of document.querySelectorAll("#queueHub [data-expires]")) {
      item.textContent = countdown(Number(item.dataset.expires));
    }
  }, 1000);
}

if (typeof document !== "undefined") init();
