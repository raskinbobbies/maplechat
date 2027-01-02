import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import {
  badgeText, codeExpiry, nextStartTime, elapsed, etaStatus, nextOpeningSpot, findAdoptableGuest, spotQueue, parseBuddies, parseRoomHash, parseRoomLink,
  detectTurnAlert, discordSyncHint, dragAutoScrollDelta, dropAction, mapCard, minimapPin, pinPositions, recentPath, recentRooms, refreshedRooms,
  channelNumber, fetchRoom, queueSpotDropPlan, roomHeader, thumbnail, updateRoomSession, roomSyncStatus, roomRoster, togglePreference, zoneBands,
  updatedPasses, verificationState, verifiedTokenFor, withVerification,
} from "../public/queue.js";
import { normalizePreferences, previewEdit } from "../public/queue-optimistic.js";
import { blueprints } from "../public/queue-schematics.js";

// The vm harnesses run queue.js as a classic script. Its ./queue-*.js modules are evaluated in the same
// context, each in its own scope, so they see the sandbox's document, window and Date.
function vmScript(entry) {
  const scripts = [];
  const loaded = new Map();
  const load = file => {
    if (loaded.has(file)) {
      assert.ok(loaded.get(file), `vm shim: import cycle at ${file}`);
      return loaded.get(file);
    }
    loaded.set(file, null);
    const names = [];
    const body = readFileSync(new URL(`../public/${file}`, import.meta.url), "utf8")
      .replace(/^(import|export)\s*\{([^}]*)\}\s*from\s*["']\.\/(queue-[\w-]+\.js)["'];?/gm, (_, keyword, clause, from) => {
        const dependency = load(from);
        const bindings = clause.split(",").map(part => part.trim()).filter(Boolean).map(part => {
          const [name, local = name] = part.split(/\s+as\s+/);
          assert.ok(dependency.names.includes(name), `vm shim: ${from} has no export ${name}`);
          return `${name}: ${local}`;
        });
        // queue.js only re-exports for host importers, which load the real module.
        return keyword === "export" ? "" : `const { ${bindings.join(", ")} } = ${dependency.id};`;
      })
      .replace(/^export\s*\{([\w,\s]+)\};/gm, (_, clause) => {
        names.push(...clause.split(",").map(s => s.trim()).filter(Boolean));
        return "";
      })
      .replace(/^export ((?:async )?function\*? |const |class )([\w$]+)/gm, (_, keyword, name) => {
        names.push(name);
        return keyword + name;
      });
    const unsupported = /^(?:import\b|export\b).*/m.exec(body);
    assert.ok(!unsupported, `vm shim: unsupported statement in ${file}: ${unsupported?.[0]}`);
    const module = { id: `__${file.replace(/\W/g, "_")}`, names, body };
    if (file !== entry) scripts.push(`const ${module.id} = (() => {\n${body}\nreturn { ${names.join(", ")} };\n})();`);
    loaded.set(file, module);
    return module;
  };
  const { body } = load(entry);
  return [...scripts, body].join("\n");
}
const queueScript = vmScript("queue.js");

function characterStore(legacy) {
  const data = new Map([["ml_character", JSON.stringify(legacy)]]);
  const localStorage = {
    getItem: key => data.get(key), setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key),
  };
  return runInNewContext(queueScript + `
    profiles.renderProfile = () => {};
    const { characterGuild, characterName, badgeText, withVerification } = __queue_profiles_js;
    const { setProfile, removeCharacter, savePass } = profiles;
    ({ setProfile, removeCharacter, savePass, characterGuild, characterName, setDocument(value) { document = value; },
      active: () => read("ml_character"),
      saved: () => read("ml_characters"),
      badges: () => json(read("ml_characters")).map(item => badgeText(withVerification(item, verifiedTokenFor(item)))).join("|"),
    });
  `, { document: undefined, localStorage, window: { localStorage } });
}

test("extracted queue modules build DOM from the vm sandbox document", t => {
  mockDocument(t);
  const store = characterStore(null);
  const created = [];
  store.setDocument({ ...document, createElement: tag => (created.push(tag), document.createElement(tag)) });
  store.characterGuild({ name: "Delulu" });
  assert.ok(created.length);
});

test("Your Characters keeps guild details across switches and only renders ClassicRank guildmarks", t => {
  mockDocument(t);
  const store = characterStore(null);
  store.setDocument(document);
  const guild = { name: "Delulu", emblem: "https://classicrank.com/assets/guildmarks/7.png" };
  store.setProfile({ ign: "Leaf", world: "Windia", guild });
  assert.deepEqual(JSON.parse(store.active()).guild, guild);
  store.setProfile({ ign: "Pine", world: "Zenith" });
  const saved = JSON.parse(store.saved())[0];
  assert.deepEqual(saved.guild, guild);
  const label = store.characterGuild(saved.guild);
  const image = label.children[0];
  assert.deepEqual([image.src, image.width, image.height, image.alt], [guild.emblem, 16, 16, ""]);
  assert.equal(label.children.at(-1), guild.name);
  image.onerror();
  assert.ok(image.removed);
  assert.equal(store.characterGuild({ ...guild, emblem: "https://classicrank.com/photos/7.png" }).children.length, 1);
  assert.equal(store.characterGuild({ ...guild, emblem: guild.emblem.replace("7.png", "%2e%2e/7.png") }).children.length, 1);
  assert.equal(store.characterGuild(null), null);
});

test("Your Characters places the verified tick between IGN and world and reserves line two for guilds", t => {
  mockDocument(t);
  const store = characterStore(null);
  store.setDocument(document);
  const item = { ign: "Leaf", world: "Windia" };
  const guild = { name: "Delulu" };
  const [head, meta] = store.characterName({ ...item, guild, verified: true }).children;
  assert.equal(head.className, "character-head");
  assert.deepEqual(head.children.map(node => [node.className || node.tag, ...node.children]),
    [["strong", "Leaf"], ["verified-badge", "✓"], ["character-world", "Windia"]]);
  const badge = head.children[1];
  assert.equal(badge.title, "Verified");
  assert.equal(badge.getAttribute("role"), "img");
  assert.equal(badge.getAttribute("aria-label"), "Verified");
  assert.equal(meta.tag, "small");
  assert.equal(meta.className, "character-meta");
  assert.deepEqual(meta.children.map(node => [node.className, ...node.children]),
    [["character-guild", "Delulu"]]);
  const unverified = store.characterName({ ...item, guild });
  assert.deepEqual(unverified.children[0].children.map(node => node.className || node.tag), ["strong", "character-world"]);
  assert.equal(unverified.children[1].children[0].className, "character-guild");
  const verified = store.characterName({ ...item, verified: true });
  assert.equal(verified.children.length, 1);
  assert.ok(verified.querySelector(".verified-badge"));
  assert.equal(store.characterName(item).children.length, 1);
  assert.equal(store.characterName({ ign: "Leaf" }).children[0].children.length, 1);
});

test("queue startup warns and keeps the legacy profile when migration writes fail", () => {
  const legacy = withVerification({ ign: "Leaf", world: "Windia" }, "legacy");
  const localStorage = {
    getItem: key => key === "ml_character" ? JSON.stringify(legacy) : null,
    setItem() { throw new Error("Quota exceeded"); },
  };
  const notice = { hidden: true };
  let active;
  // Stub only page setup so module initialization still runs the real migration and notice code.
  runInNewContext(queueScript + `\nfunction init() { ready(profiles.active); }`, {
    window: { localStorage }, document: { getElementById: id => id === "queueNotice" ? notice : null },
    setTimeout() {}, clearTimeout() {}, ready(profile) { active = profile; },
  });
  assert.equal(active.verifiedToken, "legacy");
  assert.equal(notice.hidden, false);
  assert.match(notice.textContent, /Browser storage is unavailable/);
});

test("legacy profile migrates without copying credentials and badges follow each world", () => {
  const main = { ign: "Maple", world: "Windia", job: "Cleric", level: 44, photoUrl: "sprite" };
  const alt = { ign: "Maple", world: "Zenith" };
  const store = characterStore(withVerification(main, "legacy"));
  assert.deepEqual(JSON.parse(store.saved()), [main]);
  store.setProfile(alt);
  assert.equal(store.badges(), "✓|");
  store.savePass(alt, "second");
  assert.equal(store.badges(), "✓|✓");
  store.savePass(main, null);
  assert.equal(store.badges(), "|✓");
  assert.equal(JSON.parse(store.active()).verifiedToken, "second");
  assert.deepEqual(JSON.parse(store.saved()), [main, alt]);
});

test("switches deduplicate by IGN and world, removal promotes the next character then unlinks", () => {
  const main = { ign: "Maple", world: "Windia" };
  const alt = { ign: "Birch", world: "Zenith" };
  const store = characterStore(main);
  store.setProfile(alt);
  store.savePass(alt, "pass");
  store.setProfile({ ...main, ign: "MAPLE" });
  assert.equal(JSON.parse(store.active()).ign, "MAPLE");
  assert.equal(JSON.parse(store.saved()).length, 2);
  store.removeCharacter(main);
  assert.deepEqual(JSON.parse(store.active()), withVerification(alt, "pass"));
  store.setProfile(main);
  store.removeCharacter(alt);
  assert.deepEqual(JSON.parse(store.active()), main);
  store.removeCharacter(main);
  assert.equal(store.active(), undefined);
  assert.deepEqual(JSON.parse(store.saved()), []);
});

test("the ninth character cannot displace an existing save or the active profile", () => {
  const store = characterStore(null);
  for (let i = 0; i < 8; i++) store.setProfile({ ign: "Alt" + i, world: "Windia" });
  assert.throws(() => store.setProfile({ ign: "Extra", world: "Zenith" }), /up to 8/);
  assert.equal(JSON.parse(store.active()).ign, "Alt7");
  assert.equal(JSON.parse(store.saved()).length, 8);
});

test("verification passes survive character changes and are scoped to IGN and world", () => {
  const windia = { ign: "Maple", world: "Windia" };
  const zenith = { ...windia, world: "Zenith" };
  let stored = updatedPasses(null, windia, "first");
  assert.deepEqual(JSON.parse(stored), { "maple:Windia": "first" });
  assert.equal(verifiedTokenFor(zenith, stored), undefined);
  assert.equal(verifiedTokenFor({ ...windia, ign: "Other" }, stored), undefined);
  stored = updatedPasses(stored, zenith, "second");
  assert.equal(verifiedTokenFor({ ...windia, ign: "MAPLE" }, stored), "first");
  stored = updatedPasses(stored, windia, null);
  assert.equal(verifiedTokenFor(windia, stored), undefined);
  assert.equal(verifiedTokenFor(zenith, stored), "second");
});

test("malformed saved passes never verify a character and can be replaced", () => {
  const character = { ign: "Leaf", world: "Windia" };
  for (const value of ["[oops", "null", "[]", "false", '{"leaf:Windia":true}', '{"leaf:Windia":" "}']) {
    assert.equal(verifiedTokenFor(character, value), undefined);
    assert.equal(verifiedTokenFor(character, updatedPasses(value, character, "ok")), "ok");
  }
});

test("approval stores the pass on the profile and release removes both verification fields", () => {
  const character = { ign: "Birch", world: "Zenith", photoUrl: "avatar" };
  const verified = withVerification(character, "pass");
  assert.deepEqual(verified, { ...character, verified: true, verifiedToken: "pass" });
  assert.equal(verifiedTokenFor(JSON.parse(JSON.stringify(verified)), null), "pass");
  assert.deepEqual(withVerification(verified, null), character);
  assert.deepEqual(withVerification({ ...character, verified: true }, ""), character);
});

test("only a pass confirmed by the status endpoint owns a locked IGN", () => {
  const claimed = { verified: true, ownedByCaller: true };
  assert.equal(verificationState(null, { verified: false }), "unverified");
  assert.equal(verificationState("pass", claimed), "verified");
  assert.equal(verificationState(null, claimed), "locked");
  assert.equal(verificationState("wrong", { ...claimed, ownedByCaller: false }), "locked");
  assert.equal(verificationState("old", { verified: false, ownedByCaller: false }), "unverified");
});

test("verified badges require an explicit true flag on a profile or room player", () => {
  assert.equal(badgeText({ ign: "Leaf", verified: true }), "✓");
  for (const verified of [undefined, false, 1, "true"]) assert.equal(badgeText({ verified }), "");
  assert.equal(badgeText(null), "");
});

test("verification countdown rounds up and stops at expiry", () => {
  assert.equal(codeExpiry(582000, 100), "Expires in 9m 42s");
  assert.equal(codeExpiry(1000, 999), "Expires in 0m 1s");
  assert.equal(codeExpiry(1000, 1000), "Code expired");
  assert.equal(codeExpiry(1000, 1500), "Code expired");
});

test("Discord hash extracts the bearer token and produces a shareable hash", () => {
  const hash = "#queue/dcAbC123?t=encoded%2Esignature&other=ignored";
  const route = { code: "dcabc123", token: "encoded.signature", hash: "#queue/dcabc123" };
  assert.deepEqual(parseRoomHash(hash), route);
  assert.deepEqual(parseRoomLink("https://maplelounge.app/" + hash), route);
  assert.deepEqual(parseRoomLink("  DCABC123  "), { ...route, token: null });
  assert.equal(parseRoomHash(route.hash).token, null);
  for (const invalid of ["#queue/a", "#queue/../../rooms", "#queue/code/action", "#chat", "#queue/a%20bc"]) {
    assert.equal(parseRoomHash(invalid), null);
  }
  assert.equal(parseRoomLink("https://example.org/" + hash), null);
});

test("spot preferences use zero-based indices and Any clears the selection", () => {
  const initial = [2];
  const both = togglePreference(initial, 0);
  assert.deepEqual(initial, [2]);
  assert.deepEqual(both, [0, 2]);
  assert.deepEqual(togglePreference(both, 2), [0]);
  assert.deepEqual(togglePreference(both, null), []);
  assert.deepEqual(togglePreference([0], 0), []);
});

test("seated and waiting times round down, pad minutes and tolerate clock skew", () => {
  const now = 100000000;
  assert.equal(elapsed(now + 1, now), "0m");
  assert.equal(elapsed(null, now), "0m");
  assert.equal(elapsed(now - 899999, now), "14m");
  assert.equal(elapsed(now - 3600000, now), "1h 00m");
  assert.equal(elapsed(now - 3900000, now), "1h 05m");
});

const viewerTime = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const expectedEta = (at, duration) => `Leaving ${viewerTime.format(at)} · ${duration} left`;
const expectedPill = (at, duration) => `Leaving ${viewerTime.format(at)}\n${duration} left`;

test("leaving estimates round up until due and change urgency at exactly ten minutes", () => {
  const now = 100000000;
  for (const [ms, label, urgency] of [
    [7200000, expectedEta(now + 7200000, "2h"), ""], [4500000, expectedEta(now + 4500000, "1h 15m"), ""], [3600000, expectedEta(now + 3600000, "1h"), ""],
    [600001, expectedEta(now + 600001, "11m"), ""], [600000, expectedEta(now + 600000, "10m"), "eta-soon"], [1, expectedEta(now + 1, "1m"), "eta-soon"],
    [0, "due now", "eta-due"], [-1, "<1m over", "eta-due"], [-59999, "<1m over", "eta-due"],
    [-60000, "1m over", "eta-due"], [-3599999, "59m over", "eta-due"],
    [-3600000, "1h over", "eta-due"], [-3900000, "1h 5m over", "eta-due"],
  ]) assert.deepEqual(etaStatus(now + ms, now), { label, urgency });
});

test("buddy storage includes Unsorted, deduplicates names and preserves guild tags", () => {
  const stored = [
    { name: "Milo", zoneId: "utc", tag: "Guild: Leaf" }, { name: " milo ", zoneId: "" },
    { name: "Boba", zoneId: "", tag: "Party" }, null, { name: "Oak" }, { name: "..", zoneId: "" },
  ];
  assert.deepEqual(parseBuddies(JSON.stringify(stored)), [
    { name: "milo", tag: "Guild: Leaf" }, { name: "Boba", tag: "Party" },
  ]);
  for (const value of [null, "{}", "[oops", "false"]) assert.deepEqual(parseBuddies(value), []);
});

test("shaft bands follow dragged pin midpoints without changing spot indices", () => {
  assert.deepEqual(zoneBands([{ y: 0.75 }, { y: 0.25 }, { y: 0.5 }]), [
    { i: 1, start: 0, end: 0.375 }, { i: 2, start: 0.375, end: 0.625 }, { i: 0, start: 0.625, end: 1 },
  ]);
});

test("private lookups request only valid saved codes and skip empty lookups", () => {
  const saved = recentRooms(JSON.stringify([
    { code: "party1", status: "active" }, { code: "party1", status: "active" },
    { code: "dc_ab-2", status: "active", expiresAt: 101 },
    { code: "bad,extra", status: "active" }, { code: "room3", status: "closed" },
    { code: "gone", status: "active", expiresAt: 100 }, null,
  ]), 100);
  assert.equal(recentPath(saved), "/rooms?codes=party1,dc_ab-2&includeClosed=1");
  assert.equal(recentPath(saved, "party1"), "/rooms?codes=dc_ab-2&includeClosed=1");
  assert.equal(recentPath(saved.slice(0, 1), "party1"), null);
  for (const value of [null, "{}", "[oops", "[]"]) assert.equal(recentPath(recentRooms(value)), null);
});

test("six recently closed boards cannot displace active queues and are ordered by closure", () => {
  const entries = Array.from({ length: 7 }, (_, i) => [
    { code: "room" + i, status: "closed", expiresAt: 200 + i },
    { code: "live" + i, status: "active" },
  ]).flat();
  const saved = recentRooms(JSON.stringify(entries), 100);
  assert.deepEqual(saved.map(r => r.code), [
    "live0", "live1", "live2", "live3", "live4", "live5",
    "room6", "room5", "room4", "room3", "room2", "room1",
  ]);
});

test("live refresh preserves local order, updates counts and prunes missing or expired queues", () => {
  const saved = ["dc1234", "lost", "ended", "expired", "web88"].map(code => ({ code, status: "active" }));
  const result = refreshedRooms(saved, [
    { code: "web88", status: "active", activeCount: 3, spotCount: 4, queueCount: 2, doName: "internal" },
    { code: "ended", status: "closed" }, { code: "expired", status: "active", expiresAt: 1 },
    { code: "unknown", status: "active" },
    { code: "dc1234", status: "active", ch: 5, world: "Zenith", token: "private" },
  ], 2);
  assert.deepEqual(result.map(room => room.code), ["dc1234", "web88"]);
  assert.equal(result[0].world, "Zenith");
  assert.deepEqual([result[1].activeCount, result[1].spotCount, result[1].queueCount], [3, 4, 2]);
  assert.ok(!("token" in result[0]) && !("doName" in result[1]));
  assert.throws(() => refreshedRooms(saved, undefined));
});

test("platform queues preserve server order across specific, multiple, and Any preferences", () => {
  const queue = [[0], [], [2, 1], undefined, [2], [1, 2], [0]].map((preferredSpots, i) =>
    ({ preferredSpots, user: { id: String(i) }, joinedAt: 100 }));
  for (const [index, expected] of [[0, [0, 1, 3, 6]], [1, [1, 2, 3, 5]], [2, [1, 2, 3, 4, 5]], [3, [1, 3]]]) {
    assert.deepEqual(spotQueue(queue, index).map(entry => entry.user.id), expected.map(String));
  }
  assert.deepEqual(spotQueue(queue.slice(0, 1), 1), []);
});

test("all rooms are joinable and only unlinked Web rooms offer Discord sync", () => {
  for (const signedIn of [true, false]) {
    assert.deepEqual(roomSyncStatus({ source: "web" }, signedIn),
      { label: "Web Room", canSync: true, viewOnly: false });
    assert.deepEqual(roomSyncStatus({ source: "web", discordLinked: true }, signedIn),
      { label: "Discord · Synced", canSync: false, viewOnly: false });
  }
  const native = { source: "discord", discordLinked: true };
  assert.deepEqual(roomSyncStatus(native, true), { label: "Discord · Connected", canSync: false, viewOnly: false });
  assert.deepEqual(roomSyncStatus(native, false), { label: "Discord · Synced", canSync: false, viewOnly: false });
});

const user = { id: "web_leaf", ign: "Leaf" };
const waiting = { roomId: "party", status: "active", queue: [{ user }], spots: [{ index: 0 }] };
const offered = (offeredAt, index = 0) => ({
  ...waiting, queue: [], spots: [{ index, pendingOffer: { user, offeredAt } }],
});
const seated = { ...waiting, queue: [], spots: [{ index: 0, occupant: user, seatedAt: 200 }] };

test("buddy drops seat on open platforms and queue for exactly the occupied or pending platform", () => {
  const source = { buddy: { name: "Acorn", tag: "Guild: Trees" } };
  for (const spotIndex of [0, 3]) {
    assert.deepEqual(dropAction(source, { index: spotIndex }, waiting.queue), {
      action: "add_guest", fields: { guest: { ign: "Acorn" }, spotIndex },
    });
    for (const spot of [seated.spots[0], offered(100).spots[0]]) {
      assert.deepEqual(dropAction(source, { ...spot, index: spotIndex }, waiting.queue), {
        action: "add_guest", fields: { guest: { ign: "Acorn" }, spotIndex: null, preferredSpots: [spotIndex] },
      });
    }
  }
  assert.equal(dropAction(source, null, []), null);
  assert.equal(dropAction(null, { index: 1 }, []), null);
});

test("seated players move or swap and waiters replace occupants or choose offer or seat on open spots", () => {
  const open = { index: 1 };
  const occupied = { index: 1, occupant: { id: "other" } };
  const fields = { targetUserId: user.id, spotIndex: 1 };
  for (const spot of [open, occupied]) {
    assert.deepEqual(dropAction({ user }, spot, []), { action: "seat_move", fields });
  }
  assert.deepEqual(dropAction({ user }, open, waiting.queue), { action: "choose", fields });
  assert.deepEqual(dropAction({ user }, occupied, waiting.queue), { action: "seat_move", fields });
  for (const queue of [[], waiting.queue]) {
    for (const spot of [null, seated.spots[0], offered(100).spots[0]]) {
      assert.equal(dropAction({ user }, spot, queue), null);
    }
  }
});

test("the queue and guide use Add Player consistently", () => {
  for (const file of ["queue.js", "index.html", "guide.js"]) {
    const source = readFileSync(new URL(`../public/${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /Add IGN/i);
    if (file === "index.html") assert.match(source, /<b>Add Player<\/b>/);
  }
});

test("only live transitions in the same active room alert the intended player", () => {
  for (const state of [offered(100), seated]) {
    assert.equal(detectTurnAlert(null, state, user.id), null);
    assert.equal(detectTurnAlert(waiting, state, null), null);
    assert.equal(detectTurnAlert(waiting, state, "another"), null);
    assert.equal(detectTurnAlert(waiting, { ...state, roomId: "elsewhere" }, user.id), null);
    assert.equal(detectTurnAlert(waiting, { ...state, status: "closed" }, user.id), null);
  }
});

test("offers deduplicate socket echoes and replays but a new timestamp or spot alerts again", () => {
  const first = offered(100);
  const seen = new Set();
  const turn = detectTurnAlert(waiting, first, user.id, seen);
  assert.deepEqual(turn, { type: "offer", spot: first.spots[0], key: "party:offer:0:100" });
  assert.equal(seen.size, 0);
  assert.equal(detectTurnAlert(first, { ...offered(100), ch: 7 }, user.id), null);
  seen.add(turn.key);
  assert.equal(detectTurnAlert(waiting, first, user.id, seen), null);
  assert.equal(detectTurnAlert(first, offered(150), user.id, seen).key, "party:offer:0:150");
  assert.equal(detectTurnAlert(first, offered(100, 1), user.id, seen).key, "party:offer:1:100");
});

test("seating alerts once from the waitlist and ignores claiming, seat moves and unrelated edits", () => {
  const turn = detectTurnAlert(waiting, seated, user.id);
  assert.deepEqual(turn, { type: "seat", spot: seated.spots[0], key: "party:seat:0:200" });
  assert.equal(detectTurnAlert(waiting, seated, user.id, new Set([turn.key])), null);
  assert.equal(detectTurnAlert(offered(100), seated, user.id), null);
  assert.equal(detectTurnAlert(seated, { ...seated, ch: 3 }, user.id), null);
  const moved = { ...seated, spots: [{ ...seated.spots[0], index: 1, seatedAt: 300 }] };
  assert.equal(detectTurnAlert(seated, moved, user.id), null);
  assert.equal(detectTurnAlert(waiting, moved, user.id, new Set([turn.key])).type, "seat");
});

function mockDocument(t) {
  const previous = globalThis.document;
  const parents = new WeakMap();
  const node = tag => ({
    closest() { return null; },
    matches() { return false; },
    get firstElementChild() { return this.children.find(child => child.tag) ?? null; },
    get childElementCount() { return this.children.filter(child => child.tag).length; },
    querySelector(selector) { return descendants(this, selector)[0] ?? null; },
    tag, children: [], classList: Object.assign(new Set(), {
      contains(name) { return this.has(name); },
      remove(...names) { for (const name of names) this.delete(name); },
      toggle(name, on) { if (on) this.add(name); else this.delete(name); },
    }), dataset: {}, style: { setProperty(key, value) { this[key] = value; } },
    append(...children) {
      for (const child of children) if (child?.tag) parents.set(child, this);
      this.children.push(...children);
    },
    replaceWith(child) {
      const parent = parents.get(this);
      parent.children[parent.children.indexOf(this)] = child;
      parents.set(child, parent);
    },
    insertBefore(child, before) {
      this.children = this.children.filter(item => item !== child);
      this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, child);
      child.remove = () => { this.children = this.children.filter(item => item !== child); };
    },
    replaceChildren(...children) { this.children = []; this.append(...children); },
    focus() { document.activeElement = this; },
    blur() { document.activeElement = null; this.onblur?.(); },
    getContext() { return {}; },
    prepend(...children) { this.children.unshift(...children); },
    setAttribute(name, value) { this[name] = value; },
    getAttribute(name) { return this[name]; },
    remove() { this.removed = true; },
  });
  globalThis.document = { createElement: node, createElementNS: (namespaceURI, tag) => Object.assign(node(tag), { namespaceURI }),
    querySelector() { return null; } };
  t.after(() => {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  });
}

test("the lobby sync hint opens the bot invite in a separate tab", t => {
  mockDocument(t);
  const invite = discordSyncHint().children.find(child => child.tag === "a");
  assert.deepEqual(invite.children, ["Add Bot to Discord"]);
  assert.equal(invite.href, "/api/web/discord-invite");
  assert.equal(invite.target, "_blank");
  assert.equal(invite.rel, "noopener noreferrer");
});

function editingMap(t, mapSlug, last = {}, canManage = true) {
  mockDocument(t);
  const previous = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(callback) { this.callback = callback; }
    observe(node) { node.resize = this.callback; this.callback(); }
    disconnect() {}
  };
  t.after(() => {
    if (previous === undefined) delete globalThis.ResizeObserver;
    else globalThis.ResizeObserver = previous;
  });
  const spots = ["Top", "Upper", "Lower", "Bot"].map((label, index) => ({ index, label, x: 0.5, y: 0.15 + index * 0.23 }));
  Object.assign(spots.at(-1), last);
  return { card: mapCard({ state: { mapSlug, spots }, canManage }), spots };
}

function descendants(node, selector) {
  return node.children.flatMap(child => {
    if (!child.tag) return [];
    const match = selector.startsWith(".") ? (child.className || child.class)?.split(" ").includes(selector.slice(1)) : child.tag === selector;
    return [...(match ? [child] : []), ...descendants(child, selector)];
  });
}

test("all six lobby schematics use preset coordinates without any image requests", t => {
  mockDocument(t);
  for (const [slug, count] of Object.entries({ pd3: 5, rotting2: 4, sleepy3: 4, sleepy4: 3, dv2: 3, tomb: 4 })) {
    const tile = thumbnail(slug);
    assert.equal(descendants(tile, "img").length, 0);
    assert.equal(descendants(tile, ".marker").length, count);
    assert.equal(descendants(tile, ".zone").length, slug === "rotting2" ? 4 : 0);
    for (const ledge of descendants(tile, ".marker")) {
      assert.ok(parseFloat(ledge.style.left) > 0 && parseFloat(ledge.style.top) > 0);
    }
  }
});

test("DV2 fallback has one centered bottom marker", t => {
  mockDocument(t);
  const markers = descendants(thumbnail("dv2"), ".marker");
  assert.deepEqual(markers.map(m => [parseFloat(m.style.left), parseFloat(m.style.top)]),
    [[44, 22], [50, 54], [50, 89]]);
});

test("tomb fallback preset has the four grinding spots", t => {
  mockDocument(t);
  const positions = descendants(thumbnail("tomb"), ".marker").map(m => [parseFloat(m.style.left), parseFloat(m.style.top)].map(Math.round));
  assert.deepEqual(positions, [[38, 28], [44, 46], [60, 70], [58, 89]]);
  const source = readFileSync(new URL("../public/queue.js", import.meta.url), "utf8");
  const [line] = source.match(/\["tomb", "Dilapidated Tomb",.*/);
  assert.deepEqual([...line.matchAll(/\["([^"]+)", \./g)].map(m => m[1]), ["Top", "Mid", "Lower", "Bot"]);
});

test("preset portals mark only exits to other maps", () => {
  assert.deepEqual(blueprints.pd3.portals, [[0.09, 0.213], [0.1, 0.915]]);
  assert.deepEqual(blueprints.rotting2.portals, [[0.79, 0.945]]);
  assert.deepEqual(blueprints.sleepy3.portals, [[0.32, 0.087], [0.76, 0.86]]);
  assert.deepEqual(blueprints.sleepy4.portals, [[0.76, 0.11], [0.15, 0.82]]);
  assert.deepEqual(blueprints.dv2.portals, [[0.86, 0.83]]);
  assert.deepEqual(blueprints.tomb.portals, [[0.86, 0.55], [0.15, 0.91]]);
});

test("lobby and live rooms share original vector architecture independent of editable spots", t => {
  const features = {
    pd3: { wall: 4, rim: 15, rope: 2, ladder: 1, portal: 2, stone: 1 },
    rotting2: { wall: 3, rim: 10, rope: 5, ladder: 4, portal: 1 },
    sleepy3: { wall: 2, rim: 6, rope: 6, ladder: 1, portal: 2 },
    sleepy4: { wall: 4, rim: 4, rope: 3, ladder: 1, portal: 2 },
    dv2: { wall: 5, rim: 12, rope: 2, ladder: 1, portal: 1, stone: 5 },
    tomb: { wall: 4, rim: 17, rope: 3, ladder: 4, portal: 2, stone: 9 },
  };
  for (const [slug, expected] of Object.entries(features)) {
    const { card } = editingMap(t, slug);
    const [live] = descendants(card, ".architecture");
    const [thumb] = descendants(thumbnail(slug), ".architecture");
    if (slug === "pd3") assert.ok(descendants(live, ".rim").some(path => path.d === "M200 640L560 390"));
    if (slug === "rotting2") {
      for (const view of [card, thumbnail(slug)]) {
        const zones = descendants(view, ".zone");
        assert.equal(zones[0].style.top, "3%");
        assert.ok(Math.abs(parseFloat(zones.at(-1).style.bottom) - 5.5) < 1e-8);
      }
    }
    assert.equal(live.namespaceURI, "http://www.w3.org/2000/svg");
    assert.deepEqual(live.children.map(p => p.d), thumb.children.map(p => p.d));
    assert.ok(live.children.every(p => p.tag === "path" && !/NaN|png/i.test(p.d)));
    for (const [kind, count] of Object.entries(expected)) {
      assert.equal(descendants(live, "." + kind).length, count, slug + " " + kind);
    }
  }
  assert.equal(descendants(editingMap(t, "custom").card, ".platform").length, 4);
});

test("shaft managers can rename directly with Enter, reposition pins and accept player drops", t => {
  const { card, spots } = editingMap(t, "rotting2");
  const labels = descendants(card, ".zone-label");
  const pins = descendants(card, ".pin");
  assert.equal(labels.length, spots.length);
  assert.equal(descendants(card, ".editor").length, 0);
  assert.equal(descendants(card, ".remove-spot").length, 1);
  const heading = card.querySelector("h3");
  assert.ok(heading.children.includes("Minimap"));
  assert.equal(heading.querySelector("button"), null);
  const header = card.querySelector(".map-heading");
  assert.equal(header.children[0], heading);
  assert.ok(header.children[1].children.includes("Add Spot"));
  assert.equal(descendants(card, "button").filter(b => b.children.includes("Add Spot")).length, 1);
  labels.forEach((label, i) => {
    const [name] = descendants(label, "input");
    assert.equal(name.maxLength, 24);
    assert.equal(name["aria-label"], `Spot ${i + 1} label`);
    assert.equal(name.value, spots[i].label);
    assert.equal(typeof name.onblur, "function");
    let blurred = false;
    name.blur = () => { blurred = true; };
    name.onkeydown({ key: "Enter", preventDefault() {} });
    assert.ok(blurred);
    for (const event of ["onpointerdown", "onpointerup", "onkeydown", "ondrop"]) assert.equal(typeof pins[i][event], "function");
    assert.equal(descendants(label, ".remove-spot").length, Number(i === spots.length - 1));
  });
});

test("ordinary players have read-only labels and cannot move pins", t => {
  const { card } = editingMap(t, "rotting2", {}, false);
  assert.equal(descendants(card, "input").length, 0);
  assert.equal(card.querySelector(".map-heading").querySelector("button"), null);
  for (const pin of descendants(card, ".pin")) assert.equal(pin.onpointerdown, undefined);
});

function waiterLabels(node) {
  return descendants(node, ".map-waiter").map(chip => {
    const [avatar, rank, name] = chip.children;
    assert.equal(avatar.className, "avatar");
    assert.equal(rank.className, "waiter-rank");
    assert.equal(name.className, "waiter-name");
    assert.equal(avatar.querySelector("img").src, `https://classicrank.com/api/avatar/windia/${name.children[0]}`);
    return `${rank.children[0]} ${name.children[0]}`;
  });
}

test("map waiters keep platform-specific FIFO rank on each preferred pin and overflow separately", t => {
  const { spots } = editingMap(t, "rotting2");
  const queue = [[], [0, 2, 0], [2], [0], [0, 2], [0]].map((preferredSpots, i) =>
    ({ user: { ign: "Leaf" + i }, preferredSpots }));
  for (const mapSlug of ["rotting2", "dv2"]) {
    const card = mapCard({ state: { mapSlug, spots, queue, world: "Windia" }, canManage: true });
    const groups = descendants(card, ".pin-group");
    assert.equal(groups.length, spots.length);
    for (const [i, group] of [groups[0], groups[2]].entries()) {
      const [pin, chips] = group.children;
      assert.equal(pin["aria-label"], i ? "3 · Lower · Open" : "1 · Top · Open");
      assert.equal(typeof pin.onpointerdown, "function");
      assert.equal(typeof pin.ondrop, "function");
      assert.equal(pin.querySelector(".map-waiter"), null);
      assert.deepEqual(waiterLabels(chips), ["#1 Leaf0", "#2 Leaf1"]);
      assert.deepEqual(chips.querySelector(".waiter-more").children, [i ? "+2" : "+3"]);
    }
    assert.deepEqual(waiterLabels(groups[1]), ["#1 Leaf0"]);
  }
});

test("Any waiters rank independently on each platform, once per platform", t => {
  const { spots } = editingMap(t, "tomb");
  const queue = [[1], [], [3, 1, 2, 0], undefined, [], [], [], []].map((preferredSpots, i) =>
    ({ user: { id: "id" + i, ign: "Pine" + i }, preferredSpots }));
  const card = mapCard({ state: { mapSlug: "tomb", world: "Windia", spots, queue } });
  for (const [index, group] of descendants(card, ".pin-group").entries()) {
    assert.deepEqual(waiterLabels(group), index === 1 ? ["#1 Pine0", "#2 Pine1"] : ["#1 Pine1", "#2 Pine2"]);
    assert.deepEqual(group.querySelector(".waiter-more").children, [index === 1 ? "+6" : "+5"]);
  }
});

test("the dock distinguishes an empty queue from spot waiters and counts only seated players", t => {
  const { spots } = editingMap(t, "rotting2", { pendingOffer: { user } });
  const state = { mapSlug: "rotting2", spots, queue: [], status: "active" };
  const dock = () => mapCard({ state }).querySelector(".queue-dock");
  assert.deepEqual(dock().querySelector(".dock-empty").children, ["No one waiting"]);
  assert.equal(dock().querySelector(".dock-any"), null);
  state.queue.push({ user, preferredSpots: [1] });
  spots[0].occupant = user;
  assert.deepEqual(dock().querySelector(".dock-empty").children, ["1 waiting · ranks by platform"]);
  assert.deepEqual(dock().querySelector(".available").children, ["1 / 4 active"]);
  state.status = "closed";
  assert.equal(dock().querySelector(".available"), null);
  state.status = "active";
  state.spots = spots.map(spot => ({ ...spot, pendingOffer: null, occupant: user }));
  assert.deepEqual(dock().querySelector(".dock-count").children, ["4 / 4 active"]);
  assert.equal(dock().querySelector(".available"), null);
});

test("crowded shaft zones reserve header and waiter space in vertical pin order", () => {
  const minimums = [96, 54, 96, 54].map(h => h / 424);
  const bands = zoneBands([{ y: .5 }, { y: .02 }, { y: .01 }, { y: .99 }], [.03, .945], minimums);
  assert.deepEqual(bands.map(b => b.i), [2, 1, 0, 3]);
  assert.equal(bands[0].start, .03);
  assert.equal(bands.at(-1).end, .945);
  for (const [i, band] of bands.entries()) {
    assert.ok(band.end - band.start >= minimums[band.i] - 1e-8);
    if (i) assert.equal(bands[i - 1].end, band.start);
  }
});

test("one targeted waiter keeps eight shaft spots compact and the dock in reach", t => {
  editingMap(t, "rotting2");
  const spots = Array.from({ length: 8 }, (_, index) => ({ index, label: "Spot " + index, x: .5, y: (index + .5) / 8 }));
  const state = { mapSlug: "rotting2", spots, queue: [{ user, preferredSpots: [2] }] };
  const card = mapCard({ state, canManage: true });
  const map = card.querySelector(".minimap");
  assert.ok(parseFloat(map.style["--pin-space"]) <= 590);
  assert.equal(descendants(map, ".zone").filter(zone => zone.classList.contains("compact-zone")).length, 7);
  assert.ok(card.querySelector(".queue-dock"));
});

for (const last of [{ occupant: user }, { pendingOffer: { user } }]) {
  test(`shaft removal is hidden for a last spot with ${Object.keys(last)[0]}`, t => {
    assert.equal(descendants(editingMap(t, "rotting2", last).card, ".remove-spot").length, 0);
  });
}

for (const slug of ["pd3", "dv2", "sleepy3", "sleepy4", "tomb", "custom"]) {
  test(`${slug} keeps one label input per spot under Edit spots & notes`, t => {
    const { card, spots } = editingMap(t, slug);
    const [editor] = descendants(card, ".editor");
    assert.deepEqual(descendants(card, "summary")[0].children, ["Edit spots & notes"]);
    assert.equal(descendants(descendants(card, ".minimap")[0], "input").length, 0);
    assert.deepEqual(descendants(editor, "input").map(node => node.value), spots.map(spot => spot.label));
    assert.equal(descendants(editor, ".remove-spot").length, 1);
  });
}

test("Manage offers channel, layout, leadership and end actions, no room switcher", t => {
  mockDocument(t);
  const header = roomHeader({ state: { source: "web", leaderId: "lead" }, canManage: true });
  assert.deepEqual(descendants(header, "summary").map(s => s.children[0]), ["Manage"]);
  assert.deepEqual(descendants(descendants(header, ".menu")[0], "button").map(b => b.children.at(-1)),
    ["Sync to Discord", "Edit Channel", "Save layout", "Share Manager Code", "Pass Leader", "Step down", "Close Map"]);
});

test("only whole channels 1 through 40 are valid", () => {
  for (const ch of ["1", "19", "40"]) assert.equal(channelNumber(ch), Number(ch));
  for (const ch of ["", "0", "41", "1.5", "-1", "99", "NaN"]) assert.throws(() => channelNumber(ch), /1–40/);
});

function roomStores(t) {
  const previous = globalThis.window;
  const storage = () => ({
    getItem(key) { return this[key] ?? null; },
    setItem(key, value) { this[key] = value; },
    removeItem(key) { delete this[key]; },
  });
  const local = storage(), tab = storage();
  globalThis.window = { localStorage: local, sessionStorage: tab };
  t.after(() => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });
  return { local, tab };
}

test("creator and join sessions reopen across tabs while verified personal links take precedence only in their tab", async t => {
  const { local, tab } = roomStores(t);
  const current = { code: "test", state: { source: "web" } };
  updateRoomSession(current, { leaderToken: "legacy", userId: "p_leader" }, "create");
  assert.equal(JSON.parse(local.ml_room_session_test).token, "legacy");
  updateRoomSession(current, { sessionToken: "signed", leaderToken: "old", userId: "p_new" }, "join");
  updateRoomSession(current, {}, "leave");
  assert.equal(current.token, "signed");
  assert.equal(current.userId, "p_new");
  assert.equal(tab.ml_queue_token_test, undefined);
  const saved = JSON.parse(local.ml_room_session_test);
  assert.equal(saved.token, "signed");
  assert.ok(Number.isFinite(saved.savedAt));
  const headers = [];
  t.mock.method(globalThis, "fetch", async (_, options) => {
    headers.push(options.headers.Authorization);
    return Response.json({ ok: true, userId: "p_new" });
  });
  await fetchRoom({ code: "test" });
  const data = await fetchRoom({ code: "test", token: "invite" });
  updateRoomSession(current, data, "open");
  assert.equal(current.token, "invite");
  assert.equal(tab.ml_queue_token_test, "invite");
  await fetchRoom({ code: "test" });
  updateRoomSession(current, { sessionToken: "invite" }, "adopt_guest");
  assert.equal(JSON.parse(local.ml_room_session_test).token, "signed");
  window.sessionStorage = {};
  await fetchRoom({ code: "test" });
  await fetchRoom({ code: "other" });
  assert.deepEqual(headers, ["Bearer signed", "Bearer invite", "Bearer invite", "Bearer signed", undefined]);
});

for (const operation of ["join", "adopt_guest"]) {
  test(`${operation} clears an expired moderator grant only when a new session replaces it`, t => {
    const { tab } = roomStores(t);
    const current = { code: "party", userId: "discord", token: "personal", isMod: true };
    tab.ml_queue_token_party = current.token;
    updateRoomSession(current, { userId: "discord" }, operation);
    assert.equal(current.isMod, true);
    updateRoomSession(current, { userId: "p_leaf", sessionToken: "fresh" }, operation);
    assert.equal(current.isMod, false);
    updateRoomSession(current, { userId: "p_leaf", sessionToken: "renewed", isMod: true }, operation);
    assert.equal(current.isMod, true);
  });
}

for (const status of [200, 401, 403]) {
  test(`invalid link (HTTP ${status}) cannot clobber an existing Discord or web session`, async t => {
    const { local, tab } = roomStores(t);
    tab.ml_queue_token_test = "good";
    local.ml_room_session_test = JSON.stringify({ token: "web", savedAt: Date.now() });
    const headers = [];
    t.mock.method(globalThis, "fetch", async (_, options) => {
      const auth = options.headers.Authorization;
      headers.push(auth);
      assert.equal(tab.ml_queue_token_test, "good");
      if (auth === "Bearer bad") return Response.json({ ok: status === 200, userId: " " }, { status });
      return Response.json({ ok: true, userId: "p_leaf" });
    });
    const result = await fetchRoom({ code: "test", token: "bad" });
    assert.equal(result.roomToken, "good");
    assert.equal(tab.ml_queue_token_test, "good");
    assert.equal(JSON.parse(local.ml_room_session_test).token, "web");
    assert.deepEqual(headers, ["Bearer bad", "Bearer good"]);
  });
}

test("closed rooms keep the signed Leader or Mod session until the retention window ends", async t => {
  const { local, tab } = roomStores(t);
  const now = Date.now();
  local.ml_room_session_party = JSON.stringify({ token: "leader", savedAt: now });
  let updatedAt = now;
  t.mock.method(globalThis, "fetch", async (_, { headers }) => {
    const isMod = headers.Authorization === "Bearer mod";
    assert.ok(isMod || headers.Authorization === "Bearer leader");
    return Response.json({ ok: true, userId: isMod ? "p_mod" : "p_leader", canManage: true, isMod,
      state: { status: "closed", updatedAt, expiresAt: now - 1 } });
  });
  const leader = await fetchRoom({ code: "party" });
  assert.equal(leader.canManage, true);
  assert.equal(leader.roomToken, "leader");
  assert.equal(JSON.parse(local.ml_room_session_party).token, "leader");
  await fetchRoom({ code: "party", token: "mod" });
  const mod = await fetchRoom({ code: "party" });
  assert.equal(mod.roomToken, "mod");
  assert.equal(mod.canManage, true);
  assert.equal(tab.ml_queue_token_party, "mod");
  updatedAt -= 86400000;
  const expired = await fetchRoom({ code: "party" });
  assert.equal(expired.roomToken, null);
  assert.equal(expired.canManage, false);
  assert.equal(tab.ml_queue_token_party, undefined);
  assert.equal(local.ml_room_session_party, undefined);
});

test("closed, gone and expired sessions are pruned without affecting unrelated codes", async t => {
  const { local, tab } = roomStores(t);
  const saved = JSON.stringify({ token: "signed", savedAt: Date.now() });
  local.ml_room_session_other = saved;
  local.ml_room_session_expired = JSON.stringify({ token: "stale", savedAt: Date.now() - 86400001 });
  const codes = ["closed", "gone", "missing"];
  for (const code of codes) {
    local["ml_room_session_" + code] = saved;
    tab["ml_queue_token_" + code] = "personal";
  }
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.endsWith("/expired")) {
      assert.equal(options.headers.Authorization, undefined);
      return Response.json({ ok: true });
    }
    if (url.endsWith("/closed")) return Response.json({ ok: true, userId: "viewer", canManage: false, state: { status: "closed" } });
    return Response.json({ ok: false }, { status: url.endsWith("/gone") ? 410 : 404 });
  });
  await fetchRoom({ code: "expired" });
  assert.equal((await fetchRoom({ code: "closed" })).roomToken, null);
  await assert.rejects(fetchRoom({ code: "gone" }), { status: 410 });
  await assert.rejects(fetchRoom({ code: "missing" }), { status: 404 });
  assert.equal(local.ml_room_session_expired, undefined);
  assert.equal(local.ml_room_session_other, saved);
  for (const code of codes) {
    assert.equal(local["ml_room_session_" + code], undefined);
    assert.equal(tab["ml_queue_token_" + code], undefined);
  }
});

test("monster portraits follow platform positions on all presets, independently of labels", t => {
  mockDocument(t);
  const spot = { index: 0, label: "Renamed", x: .32, y: .89 };
  const state = { mapSlug: "pd3", spots: [spot], queue: [], status: "active" };
  const roster = roomRoster({ state });
  const icons = () => descendants(roomRoster({ state }, roster), ".spot-monsters");
  assert.equal(icons()[0]["aria-label"], "Monsters on Renamed: Duskmander, Echopus");
  spot.x = .74;
  assert.equal(icons()[0]["aria-label"], "Monsters on Renamed: Duskmander");
  const files = new Set();
  for (const slug of ["pd3", "rotting2", "sleepy3", "sleepy4", "dv2", "tomb"]) {
    state.mapSlug = slug;
    for (const y of [.2, .5, .68, .89]) {
      spot.y = y;
      const [row] = icons();
      for (const img of descendants(row, "img")) {
        assert.equal(img.alt, "");
        assert.ok(row.title);
        assert.equal(img.draggable, false);
        assert.match(img.src, /^\/monsters\/[a-z_]+\.svg$/);
        files.add(img.src);
      }
    }
  }
  assert.equal(files.size, 14);
  for (const src of files) assert.match(readFileSync(new URL("../public" + src, import.meta.url), "utf8"), /^<svg /);
  state.mapSlug = "custom";
  assert.equal(icons().length, 0);
});

test("the roster places all matching rows under each platform and counts flexible players once", t => {
  mockDocument(t);
  const spots = [
    { index: 0, label: "Top", occupant: user }, { index: 1, label: "Upper" },
    { index: 2, label: "Bot", pendingOffer: { user: { id: "fern", ign: "Fern" }, expiresAt: Date.now() + 5000 } },
  ];
  const queue = [[0], [0, 1], [], [1], [1], [1]].map((preferredSpots, i) =>
    ({ user: { id: String(i), ign: "Buddy" + i }, preferredSpots, joinedAt: 123 }));
  for (const canManage of [true, false]) {
    const roster = roomRoster({ state: { spots, queue, source: "web", status: "active" }, canManage });
    const [heading] = descendants(roster, "h3");
    assert.equal(descendants(roster, "h3").length, canManage ? 2 : 1);
    if (canManage) assert.equal(roster.querySelector(".buddy-strip").hidden, true);
    assert.equal(heading.children[0], "Platform Spots");
    assert.deepEqual(heading.children[1].children, ["1/3 filled · 6 waiting"]);
    assert.equal(descendants(roster, ".waitlist").length, 0);
    assert.equal(descendants(roster, ".friends").length, Number(canManage));
    assert.equal(descendants(heading, "button").length, 0);
    const groups = descendants(roster, ".spot-group");
    assert.equal(groups.length, 3);
    const keys = new Set();
    for (const [index, expected] of [[0, [0, 1, 2]], [1, [1, 2, 3, 4, 5]], [2, [2]]]) {
      const [card] = groups[index].children;
      const list = descendants(groups[index], ".spot-queue")[0];
      assert.equal(card.id, "queueSpot" + index);
      assert.equal(list.className, "spot-queue");
      assert.equal(Boolean(groups[index].ondrop), canManage);
      const controls = descendants(groups[index], "button");
      if (index === 1) assert.equal(controls.some(b => b.children.includes("Add Player")), canManage);
      else assert.equal(controls.some(b => b["aria-label"] === "Queue player for " + spots[index].label), canManage);
      assert.deepEqual(descendants(list, "strong").map(n => n.children[0]), expected.map(i => "Buddy" + i));
      assert.deepEqual(descendants(list, ".rank").map(n => n.children[0]), expected.map((_, i) => "#" + (i + 1)));
      assert.deepEqual(descendants(list, ".pill").map(n => n.children[0]), index === 2 ? ["Any"] : ["+1 spot", "Any"]);
      for (const row of list.children) {
        assert.ok(!keys.has(row.dataset.key));
        keys.add(row.dataset.key);
        assert.equal(Boolean(row.draggable), canManage);
        assert.ok(descendants(row, ".time").some(n => n.dataset.since === 123));
        const actions = descendants(row, "button");
        assert.equal(actions.length, canManage ? [3, 4, 2][index] : 0);
        if (canManage) assert.match(actions.at(-1)["aria-label"], /^Remove from waitlist · Buddy/);
        if (canManage && !spots[index].pendingOffer) {
          const name = descendants(row, "strong")[0].children[0];
          assert.deepEqual(actions.slice(0, -2).map(b => b.children[0]), index ? ["Offer", "Seat now"] : ["Offer"]);
          assert.equal(actions[0]["aria-label"], `Offer ${spots[index].label} to ${name}`);
          if (index === 1) assert.equal(actions[1]["aria-label"], `Seat ${name} at Upper`);
        }
      }
    }
  }
  const empty = roomRoster({ state: { spots, queue: [] } });
  assert.equal(descendants(empty, ".spot-queue").length, 0);
  assert.deepEqual(descendants(empty, ".ml-count")[0].children, ["1/3 filled"]);
});

test("buddy drags highlight the whole group and pin for seating or queueing, including pending offers", t => {
  mockDocument(t);
  const spots = [
    { index: 0, label: "Top" }, { index: 1, label: "Mid", occupant: user },
    { index: 2, label: "Bot", pendingOffer: { user: { id: "fern", ign: "Fern" }, expiresAt: Date.now() + 5000 } },
  ];
  const current = { state: { spots, queue: [] }, canManage: true, drag: { buddy: { name: "Acorn" } } };
  const groups = descendants(roomRoster(current), ".spot-group");
  for (const spot of spots) {
    for (const node of [groups[spot.index], minimapPin(current, spot)]) {
      let allowed = false;
      node.ondragover({ preventDefault() { allowed = true; } });
      assert.ok(allowed);
      assert.equal(node.classList.has("over"), spot.index === 0);
      assert.equal(node.classList.has("over-queue"), spot.index !== 0);
    }
  }
});

test("occupied and offered pins render ClassicRank, keep the fallback initial and reserve the crown for the leader", t => {
  mockDocument(t);
  const current = { state: { world: "Windia", leaderId: user.id }, canManage: true };
  for (const spot of [seated.spots[0], offered(100).spots[0]]) {
    const pin = minimapPin(current, { ...spot, label: "Top" });
    const [number, frame, crown, name] = pin.children;
    assert.deepEqual(number.children, [1]);
    assert.equal(frame.className, "avatar");
    const [initial, image] = frame.children;
    assert.equal(initial, "L");
    assert.equal(image.src, "https://classicrank.com/api/avatar/windia/Leaf");
    assert.equal(image.draggable, false);
    image.onerror();
    assert.ok(image.removed);
    assert.ok(crown.classList.has("royal"));
    assert.deepEqual(name.children, ["Leaf"]);
    assert.equal(pin.classList.has("pending"), Boolean(spot.pendingOffer));
    assert.equal(Boolean(pin.draggable), false);
  }
  const open = minimapPin(current, { index: 0, label: "Top" });
  assert.ok(open.classList.has("open"));
  assert.ok(open.children[1].classList.has("plus"));
  assert.equal(open.children.some(child => child.className === "avatar"), false);
  const other = minimapPin(current, { index: 1, occupant: { ...user, id: "other" } });
  assert.equal(other.children.some(child => child.classList.has("royal")), false);
});

for (const [mapSlug, aspect, points] of [
  ["dv2", 1.27, [[.44, .22], [.5, .54], [.5, .89]]],
  // Existing rooms can still have the original split bottom platform.
  ["dv2", 1.27, [[.44, .22], [.5, .54], [.28, .89], [.74, .89]]],
  ["tomb", 1.17, [[.38, .28], [.44, .46], [.6, .7], [.58, .89]]],
]) {
  test(`${mapSlug} keeps ${points.length} pins near their platforms and tracks a drag with a targeted waiter`, t => {
    editingMap(t, mapSlug);
    for (const width of [397, 335]) for (const target of points.keys()) {
      const height = Math.round(width / aspect);
      const spots = points.map(([x, y], index) => ({ x, y, index, label: "Spot " + index, occupant: user }));
      const state = { mapSlug, spots, queue: [{ user: { id: "waiter", ign: "Fern" }, preferredSpots: [target] }] };
      const map = mapCard({ state, canManage: true }).querySelector(".minimap");
      Object.assign(map, { clientWidth: width, clientHeight: height });
      const pins = descendants(map, ".pin");
      const markers = pins.map((pin, i) => {
        Object.assign(pin, { offsetWidth: 120, offsetHeight: 40 });
        return i === target ? Object.assign(map.querySelector(".pin-group"), { offsetWidth: 120, offsetHeight: 92 }) : pin;
      });
      map.resize();
      const centers = () => markers.map(({ style }, i) => ({
        x: parseFloat(style.left), y: parseFloat(style.top) - (i === target ? 26 : 0),
      }));
      const before = centers();
      before.forEach(({ x, y }, i) => {
        assert.ok(Math.abs(x - spots[i].x * width) < 40);
        assert.ok(Math.abs(y - spots[i].y * height) < 55);
      });
      if (mapSlug === "dv2" && points.length === 3) {
        assert.ok(before[2].y > height * .65);
      } else if (mapSlug === "dv2") {
        assert.ok(before[2].x < width / 2 && before[3].x > width / 2);
        assert.ok(before[2].y > height * .65 && before[3].y > height * .65);
      } else assert.ok(before[3].y > before[2].y);

      const pin = Object.assign(pins[1], { setPointerCapture() {}, hasPointerCapture: () => true });
      const marker = markers[1];
      marker.offsetLeft = parseFloat(marker.style.left);
      marker.offsetTop = parseFloat(marker.style.top);
      const start = { button: 0, isPrimary: true, pointerId: 1, clientX: before[1].x, clientY: before[1].y };
      pin.onpointerdown(start);
      for (const [dx, dy] of [[15, 20], [30, 40]]) {
        pin.onpointermove({ ...start, clientX: start.clientX + dx, clientY: start.clientY + dy });
        assert.ok(marker.classList.contains("dragging"));
        assert.equal(marker.style["--drag-x"], `${dx}px`);
        assert.equal(marker.style["--drag-y"], `${dy}px`);
        assert.deepEqual(centers(), before);
      }
      pin.onpointerup({ ...start, type: "pointerup" });
      assert.ok(!marker.classList.contains("dragging"));
      // A neighboring pin may constrain either axis. Stay within one pin height of the drop.
      const landed = centers()[1];
      assert.ok(Math.hypot(landed.x - start.clientX - 30, landed.y - start.clientY - 40) <= pin.offsetHeight + .01);
    }
  });
}

test("a small drag on an eight-spot Tomb stays near the drop even when the original label was displaced", () => {
  const spots = [[.38, .28], [.44, .46], [.6, .7], [.58, .89], [.5, .14], [.5, .58], [.5, .795], [.5, .37]]
    .map(([x, y], i) => ({ x, y, width: 120, height: i ? 40 : 92, offsetY: i ? 0 : 26 }));
  const mid = pinPositions(spots, 335, 286)[1];
  const drop = { left: mid.x + 30, top: mid.y + 40 };
  spots[1].x += 30 / 335;
  spots[1].y += 40 / 286;
  spots[1].drop = drop;
  const landed = pinPositions(spots, 335, 286);
  assert.ok(Math.hypot(landed[1].x - drop.left, landed[1].y - drop.top) <= 40);
  assert.ok(landed[3].y > landed[2].y);
});

test("bottom labels clear floor exits on narrow PD3 and Sleepy III maps", () => {
  const leftExit = { x: 29, radius: 12, top: 311 };
  const [left, right] = pinPositions([{ x: .32, y: .89 }, { x: .74, y: .89 }], 292, 365, 130, 40, leftExit);
  assert.ok(left.y + 20 <= leftExit.top);
  assert.ok(right.x - left.x >= 140 || Math.abs(right.y - left.y) >= 50);
  const rightExit = { x: 202, radius: 12, top: 327 };
  const [bot] = pinPositions([{ x: .5, y: .85 }], 314, 410, 130, 40, rightExit);
  assert.ok(bot.x + 65 <= rightExit.x - rightExit.radius);
  assert.equal(bot.y, .85 * 410);
});

test("eight avatar pins fit at crowded anchors and edges across phone and desktop map dimensions", () => {
  for (const [width, height] of [[168, 410], [242, 590], [292, 365], [350, 276], [397, 313], [244, 200]]) {
    const pinWidth = height > 400 ? 136 : Math.min(136, width / 2 - 11);
    for (const anchor of [{ x: 0, y: 1 }, { x: 1, y: 0 }, { x: 0.5, y: 0.5 }]) {
      const points = pinPositions(Array(8).fill(anchor), width, height, pinWidth, 40);
      assert.equal(points.length, 8);
      for (const [i, { x, y }] of points.entries()) {
        assert.ok(x >= pinWidth / 2 + 5 && x <= width - pinWidth / 2 - 5);
        assert.ok(y >= 25 && y <= height - 25);
        for (const other of points.slice(0, i)) {
          assert.ok(Math.abs(x - other.x) >= pinWidth + 9 || Math.abs(y - other.y) >= 49);
        }
      }
    }
  }
});

test("dense minimap labels stay in bounds and apart on narrow and wide frames", () => {
  const anchors = [{ x: 0, y: 0 }, { x: 0.64, y: 0.74 }, { x: 0.32, y: 0.89 }, { x: 0.74, y: 0.89 }, { x: 1, y: 1 }];
  for (const width of [228, 300, 397]) {
    const height = width / 1.27;
    const size = Math.min(120, width * 0.45);
    const positions = pinPositions(anchors, width, height, size, 31);
    for (const [i, point] of positions.entries()) {
      assert.ok(point.x >= size / 2 && point.x <= width - size / 2);
      assert.ok(point.y >= 16 && point.y <= height - 16);
      for (const other of positions.slice(0, i)) {
        assert.ok(Math.abs(point.x - other.x) >= size || Math.abs(point.y - other.y) >= 31);
      }
    }
  }
});

test("findAdoptableGuest matches only verified characters in the same world not already seated or waiting", () => {
  const roomState = {
    status: "active",
    world: "Windia",
    spots: [
      { index: 0, occupant: { id: "web_lead", name: "RaskinRobbi", ign: "RaskinRobbi" } },
      { index: 1, occupant: { id: "guest_bobopotato", name: "BoboPotato", ign: "BoboPotato" } },
    ],
    queue: [],
  };
  assert.equal(
    findAdoptableGuest(roomState, { ign: "bobopotato", world: "Windia", verified: true }, "web_bobo")?.id,
    "guest_bobopotato",
  );
  assert.equal(
    findAdoptableGuest(roomState, { ign: "bobopotato", world: "Windia", verified: false }, "web_bobo"),
    null,
  );
  assert.equal(
    findAdoptableGuest(roomState, { ign: "bobopotato", world: "Zenith", verified: true }, "web_bobo"),
    null,
  );
  assert.equal(
    findAdoptableGuest(roomState, { ign: "bobopotato", world: "Windia", verified: true }, "web_lead"),
    null,
  );
});

// Run the module with a live room but no document bootstrap or external service.
function liveRoom(current, request, timers = {}) {
  const storage = new Map();
  const session = new Map();
  const shared = { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) };
  const events = new EventTarget();
  const notices = [];
  const env = { current, send: request, setTimeout, clearTimeout, clearInterval, ...timers,
    crypto, AbortController, notices, URL, URLSearchParams, atob, Event,
    window: Object.assign(events, { localStorage: shared, sessionStorage: {
      getItem: key => session.get(key), setItem: (key, value) => session.set(key, value), removeItem: key => session.delete(key),
    } }) };
  const api = runInNewContext(queueScript + `
    room = current;
    if (send) request = send;
    profiles.renderProfile = () => {};
    if (typeof promptWorld === "function") profiles.linkProfile = promptWorld;
    const { setProfile, verifyCharacter, confirmRelease, linkProfile } = profiles;
    const tryRender = renderRoom;
    const showNotice = notify;
    notify = message => { notices.push(message); if (room?.hud) showNotice(message); };
    modalController = new AbortController();
    renderRoom = target => { target.renders = (target.renders || 0) + 1; };
    ({ action, applyState, fetchRoom, updateRoomSession, roomHeader, roomRoster, updateTimers, updateRoomClocks, passLeadership, chooseMove, dragPin, makeDraggable, spotControls, spotNote, mapTools, tryRender, trackRoomPointer, verifyCharacter, unlockBell,
      setProfile, quickBar, confirmRelease, characterLookup, handleQueueLink, linkProfile, newQueue, redeemHandoff, lobby, renderListings,
      mount(friends = []) { buddies = friends; renderRoom = tryRender; renderRoom(current); },
      switchRoom(next) { room = next; },
      refreshPermissions, refreshRooms, editSpots, openRoom, run, syncDiscord,
      mockNavigation(select, open) { selectTool = select; openRoom = open; },
      adopt(character) {
        room = null;
        setProfile(character);
        room = current;
        return maybeAdoptGuest(current);
      } });
  `, env);
  env.document = globalThis.document;
  return { ...api, storage, session, events, notices };
}

function hudRoom(t, userId = "lead") {
  mockDocument(t);
  const clock = { time: Date.now(), now() { return this.time; } };
  const top = { index: 0, label: "Upper", occupant: user, seatedAt: clock.time - 300000, leavingAt: clock.time + 901000 };
  const bot = { index: 1, label: "Lower" };
  const state = { ...waiting, mapName: "Forest", world: "Windia", ch: 5, leaderId: "lead", revision: 1,
    spots: [top, bot], queue: [] };
  const current = { code: "party", selected: [], seenTurns: new Set(), state, userId, canManage: userId === "lead" };
  const calls = [], alerts = [], sounds = [], windows = [];
  class Notification {
    static permission = "granted";
    constructor(title, options) { alerts.push({ title, ...options }); }
    close() {}
  }
  const api = liveRoom(current, async (_, { actor, ...fields } = {}) => {
    calls.push(fields);
    if (current.respond) return current.respond(fields);
    return { state: current.state };
  }, { Date: clock, Notification, setTimeout() {} });
  const main = api.events;
  // Count the first tone of each chime through the browser API, even without PiP.
  main.AudioContext = class {
    state = "running";
    currentTime = 0;
    createOscillator() {
      return { frequency: {}, connect: node => node, start(time) { if (time === 0) sounds.push(clock.time); }, stop() {} };
    }
    createGain() {
      return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} };
    }
  };
  api.unlockBell();
  main.Notification = Notification;
  main.focus = () => { main.focused = true; };
  const header = () => api.roomHeader(current).querySelector(".hud-toggle");
  assert.equal(header(), null);
  const sheets = [{ href: "/styles.css" }, { href: "/queue.css" }];
  document.querySelectorAll = () => sheets;
  document.getElementById = () => ({ close() {}, replaceChildren() {} });
  main.documentPictureInPicture = {
    async requestWindow({ width, height }) {
      assert.equal(width, 340);
      assert.ok(height >= 200 && height <= 240);
      const doc = { createElement: tag => Object.assign(document.createElement(tag), { ownerDocument: doc }),
        documentElement: document.createElement("html"),
        head: document.createElement("head"), body: document.createElement("body") };
      const win = Object.assign(new EventTarget(), {
        document: doc, close() { this.closed = true; this.dispatchEvent(new Event("pagehide")); },
        setInterval(fn, ms) { assert.equal(ms, 1000); this.tick = fn; return 1; },
        clearInterval(id) { assert.equal(id, 1); this.tick = null; },
      });
      windows.push(win);
      return win;
    },
  };
  const toggle = () => header().onclick();
  const open = async () => {
    await toggle();
    const win = windows.at(-1);
    assert.equal(win.document.body.style.background, "#1a1e26");
    assert.equal(win.document.documentElement.style.background, "#1a1e26");
    assert.deepEqual(win.document.head.children.map(link => [link.rel, link.href]), sheets.map(s => ["stylesheet", s.href]));
    for (const tag of ["button", "div", "span", "strong", "link"]) {
      for (const parent of [win.document.body, win.document.head]) {
        for (const node of descendants(parent, tag)) assert.equal(node.ownerDocument, win.document);
      }
    }
    return win;
  };
  const body = () => windows.at(-1).document.body;
  const control = label => descendants(body(), "button").find(b => (b.textContent ?? b.children[0])?.includes(label));
  const text = () => descendants(body(), "span").map(s => s.textContent).join(" ");
  const update = patch => api.applyState(current, { ...current.state, revision: current.state.revision + 1, ...patch });
  return { open, toggle, header, main, current, api, clock, calls, alerts, sounds, top, bot, update, control, text, body, windows };
}

test("Mini HUD is feature gated, toggles, and cleans up on PiP close, pagehide and lobby navigation", async t => {
  const { open, toggle, header, main, control, api, current } = hudRoom(t, null);
  const [first] = await Promise.all([open(), toggle()]);
  assert.equal(header()["aria-pressed"], "true");
  control("↗ Open room").onclick();
  assert.ok(main.focused);
  await toggle();
  const second = await open();
  second.close();
  const third = await open();
  main.dispatchEvent(new Event("pagehide"));
  const fourth = await open();
  api.mockNavigation(() => {}, api.openRoom);
  api.openRoom(null);
  for (const win of [first, second, third, fourth]) {
    assert.ok(win.closed);
    assert.equal(win.tick, null);
  }
  assert.equal(current.hud, null);
});

test("Mini HUD discards a late requestWindow result after switching rooms", async t => {
  const { toggle, api, windows } = hudRoom(t);
  api.mockNavigation(() => {}, api.openRoom);
  const opening = toggle();
  api.openRoom({ code: "other" }, { state: { ...waiting, status: "closed" } });
  await opening;
  assert.ok(windows[0].closed);
  assert.equal(windows[0].tick, undefined);
});

test("leader HUD keeps live controls mounted, chimes once per ETA and new waiter, and offers only eligible spots", async t => {
  const { open, top, bot, update, clock, calls, sounds, control, body, text, current, api } = hudRoom(t);
  const win = await open();
  const claim = { requester: user, expiresAt: clock.time + 45000 };
  const first = { user: { id: "oak", ign: "Oak" }, preferredSpots: [0] };
  update({ queue: [first], pendingLeaderClaim: claim });
  assert.ok(body().querySelector(".hud-pulse"));
  assert.match(text(), /Overall queue \(1\) · #1 Oak · Upper/);
  assert.equal(control("Offer #1"), undefined);
  assert.equal(sounds.length, 1);
  const keep = control("Keep Leader (45s)");
  const pulse = body().querySelector(".hud-pulse");
  update({ queue: [] });
  update({ queue: [first] });
  assert.equal(body().querySelector(".hud-pulse"), pulse);
  clock.time += 1000;
  win.tick();
  update({ ch: 6 });
  assert.equal(control("Keep Leader (44s)"), keep);
  assert.match(text(), /1 · Leaf Leaving .+? · 15m left/);
  await keep.onclick();
  update({ queue: [first, { user: { id: "elm", ign: "Elm" } }] });
  // Mini HUD shows both active players, all waiters (#1 Oak and #2 Elm), and lets Leader offer any waiter
  assert.match(text(), /#1 Oak/);
  assert.match(text(), /#2 Elm/);
  const openOffer = body().querySelector(".hud-fill").querySelector("button");
  await openOffer.onclick();
  assert.deepEqual(calls, [{ action: "cancel_leader_claim" }, { action: "fill", spotIndex: 1, expectedNext: "elm", allowOccupied: false }]);
  // Offering #2 Elm directly from their queue row expands the spot picker and sends targetUserId
  control("Offer ▾").onclick();
  const pickLower = descendants(body(), ".hud-pick-btn").find(b => b.children[0].includes("Lower"));
  await pickLower.onclick();
  assert.deepEqual(calls.at(-1), { action: "fill", spotIndex: 1, targetUserId: "elm" });
  clock.time += 901000;
  win.tick();
  assert.match(text(), /<1m over/);
  clock.time += 5 * 60000;
  win.tick();
  assert.match(text(), /1 · Leaf 5m over/);
  assert.equal(sounds.length, 3);
  update({ spots: [{ ...top, leavingAt: clock.time + 300000 }, bot] });
  win.tick();
  assert.equal(sounds.length, 4);
  api.applyState(current, current.state, { canManage: false });
  assert.equal(control("Keep Leader"), undefined);
  assert.ok(control("↗ Open room"));
});

test("manager HUD can claim a personal offer while keeping leadership controls", async t => {
  const { open, update, clock, top, bot, control, calls, current, text } = hudRoom(t);
  const win = await open();
  const leader = { id: current.userId, ign: "Ash" };
  const pendingOffer = { user: leader, offeredAt: clock.time, expiresAt: clock.time + 300000 };
  update({ spots: [top, { ...bot, pendingOffer }], pendingLeaderClaim: { requester: user, expiresAt: clock.time + 45000 } });
  assert.match(text(), /Your turn!/);
  const claim = control("✓ Claim Lower (5m 0s)");
  clock.time += 1000;
  win.tick();
  assert.equal(control("✓ Claim Lower (4m 59s)"), claim);
  current.respond = () => ({ state: { ...current.state, revision: 3, spots: [top, { ...bot, occupant: leader }] } });
  await claim.onclick();
  assert.deepEqual(calls, [{ action: "claim", spotIndex: 1 }]);
  assert.equal(control("✓ Claim"), undefined);
  assert.ok(control("Keep Leader"));
});

test("leader HUD chimes and pulses again only for a new join timestamp", async t => {
  const { open, update, sounds, body } = hudRoom(t);
  await open();
  const join = joinedAt => update({ queue: [{ user: { id: "oak", ign: "Oak" }, joinedAt }] });
  join(100);
  const first = body().querySelector(".hud-pulse");
  update({ queue: [] });
  join(200);
  const second = body().querySelector(".hud-pulse");
  assert.ok(second && second !== first);
  join(200);
  assert.equal(body().querySelector(".hud-pulse"), second);
  assert.equal(sounds.length, 2);
});

test("leader expiry skips a revision gap that could hide an earlier cancellation", async t => {
  const { open, update, top, bot, sounds, alerts, text, api, current } = hudRoom(t);
  await open();
  const pendingOffer = { user: { id: "oak", ign: "Oak" }, offeredAt: 100, expiresAt: 500 };
  update({ revision: 2, updatedAt: 100, spots: [top, { ...bot, pendingOffer }] });
  update({ revision: 4, updatedAt: 501, ch: 7, spots: [top, bot] });
  assert.equal(sounds.length, 0);
  assert.equal(alerts.length, 0);
  assert.doesNotMatch(text(), /expired/);
  assert.equal(api.roomHeader(current).querySelector(".expired-offer"), null);
});

test("Leader HUD offers the first eligible waiter at 15 minutes and hides the action during a handoff", async t => {
  const { open, top, bot, update, clock, calls, body } = hudRoom(t);
  const win = await open();
  const oak = { id: "oak", ign: "Oak" };
  const queue = [{ user: { id: "ash", ign: "Ash" }, preferredSpots: [1] }, { user: oak, preferredSpots: [0] }];
  const soon = () => body().querySelector(".hud-soon");
  update({ queue });
  assert.equal(soon(), null);
  clock.time += 1000;
  win.tick();
  const offer = soon().querySelector("button");
  assert.equal(offer.textContent, "Offer to Oak");
  await offer.onclick();
  assert.deepEqual(calls, [{ action: "fill", spotIndex: 0, expectedNext: "oak", allowOccupied: true }]);
  update({ queue: queue.slice(0, 1) });
  assert.equal(soon().querySelector("button"), null);
  update({ queue: [{ user: queue[0].user }], spots: [{ ...top,
    pendingOffer: { user: oak, offeredAt: clock.time, expiresAt: clock.time + 300000 } }, bot] });
  assert.equal(soon().querySelector("button"), null);
});

test("a manual guest handoff stays untimed in the roster and Mini HUD after the seat opens", async t => {
  const { open, clock, update, top, bot, current, api, text } = hudRoom(t);
  const win = await open();
  const pendingOffer = { user: { id: "guest_oak", ign: "Oak" }, offeredAt: clock.time, expiresAt: null };
  update({ spots: [{ ...top, pendingOffer }, bot] });
  const strip = api.roomRoster(current).querySelector(".handoff");
  assert.equal(strip.querySelector(".expires").children[0], "No expiry");
  assert.equal(strip.querySelector(".expires").dataset.expires, undefined);
  clock.time += 900000;
  update({ spots: [{ ...top, occupant: null, pendingOffer }, bot] });
  win.tick();
  assert.match(text(), /Oak.*No expiry/);
  assert.doesNotMatch(text(), /expired|NaN|0m 0s/);
});

test("a pre-offer counts down for its recipient in Your Spot, the handoff strip and the Mini HUD", async t => {
  const { open, clock, update, top, bot, current, api, control, calls, text } = hudRoom(t, "oak");
  const win = await open();
  const oak = { id: "oak", ign: "Oak" };
  update({ queue: [{ user: oak, preferredSpots: [0] }] });
  const pendingOffer = { user: oak, offeredAt: clock.time, expiresAt: clock.time + 300000 };
  update({ spots: [{ ...top, pendingOffer }, bot], queue: [] });
  assert.match(text(), /Your turn!.*Upper · Leaf/);
  assert.doesNotMatch(text(), /Lower/);
  const claim = api.quickBar(current).querySelector(".orange");
  assert.equal(claim["aria-label"], "✓ Claim Spot");
  const strip = api.roomRoster(current).querySelector(".handoff");
  assert.equal(strip.querySelector("button"), null);
  const clocks = [strip.querySelector(".expires"), claim.querySelector(".expires")];
  assert.ok(clocks.every(node => node.children[0] === "expires in 05:00"));
  document.querySelectorAll = () => clocks;
  clock.time += 1000;
  await api.updateRoomClocks();
  win.tick();
  assert.ok(clocks.every(node => node.textContent === "expires in 04:59"));
  await control("✓ Claim Upper (4m 59s)").onclick();
  assert.deepEqual(calls, [{ action: "claim", spotIndex: 0 }]);
  update({ spots: [{ ...top, occupant: oak, seatedAt: clock.time, leavingAt: null }, bot] });
  assert.equal(control("✓ Claim"), undefined);
  assert.match(text(), /Seated 0m/);
});

test("a seated waiter sees rank, targets and a live claim for the other spot in the HUD and room", async t => {
  const { open, clock, update, top, bot, current, api, control, calls, text } = hudRoom(t, user.id);
  await open();
  const oak = { id: "oak", ign: "Oak" };
  update({ queue: [{ user: oak }, { user, preferredSpots: [1] }] });
  assert.match(text(), /Lower #2/);
  assert.match(text(), /Upper.*Seated 5m/);
  const offer = who => ({ user: who, offeredAt: clock.time, expiresAt: clock.time + 300000 });
  const old = { ...top, pendingOffer: offer(oak) };
  const dest = { ...bot, occupant: { id: "elm", ign: "Elm" }, pendingOffer: offer(user) };
  update({ spots: [old, dest], queue: [] });
  assert.equal(api.quickBar(current).querySelector(".orange")["aria-label"], "✓ Claim Spot");
  assert.match(text(), /Your turn!/);
  update({ ch: 6 });
  assert.match(document.title, /Your turn! Lower/);
  const response = Promise.withResolvers();
  current.respond = () => response.promise;
  const claim = control("✓ Claim Lower (5m 0s)").onclick();
  assert.deepEqual(calls, [{ action: "claim", spotIndex: 1 }]);
  const [vacated, claimed] = current.state.spots;
  assert.equal(vacated.occupant, null);
  assert.equal(vacated.leavingAt, null);
  assert.equal(vacated.pendingOffer, old.pendingOffer);
  assert.equal(claimed.occupant.id, user.id);
  assert.equal(claimed.leavingAt, top.leavingAt);
  assert.equal(claimed.seatedAt, top.seatedAt);
  assert.equal(claimed.pendingOffer, null);
  response.reject(new Error("Try again"));
  await claim;
  assert.equal(current.state.spots[0], old);
  assert.equal(current.state.spots[1], dest);
  assert.ok(control("✓ Claim Lower"));
});

test("HUD Decline stays mounted across ticks and releases only the seated player's offer", async t => {
  const { open, update, clock, current, top, bot, control, calls } = hudRoom(t, user.id);
  const win = await open();
  const pendingOffer = { user, offeredAt: clock.time, expiresAt: clock.time + 300000 };
  update({ spots: [top, { ...bot, pendingOffer }] });
  const decline = control("Decline");
  const claim = control("✓ Claim Lower");
  clock.time += 1000;
  win.tick();
  update({ ch: 6 });
  assert.equal(control("Decline"), decline);
  assert.equal(control("✓ Claim Lower (4m 59s)"), claim);
  const response = Promise.withResolvers();
  current.respond = () => response.promise;
  const leaving = decline.onclick();
  assert.equal(claim.disabled, true);
  await claim.onclick();
  assert.deepEqual(calls, [{ action: "leave", scope: "offer" }]);
  assert.equal(current.state.spots[1].pendingOffer, null);
  assert.deepEqual({ ...current.state.spots[0] }, top);
  response.resolve({ state: { ...current.state, revision: 4, spots: [top, bot] } });
  await leaving;
  assert.equal(control("Decline"), undefined);
  assert.equal(control("✓ Claim"), undefined);
  assert.equal(current.state.spots[0].occupant, user);
});

test("a seated waiter gets one turn alert when the Leader moves them to their target", t => {
  const { top, bot, update, sounds, alerts } = hudRoom(t, user.id);
  update({ queue: [{ user, preferredSpots: [1] }] });
  update({ ch: 6 });
  assert.equal(alerts.length, 0);
  update({ queue: [], spots: [{ ...top, occupant: null }, { ...bot, occupant: user, seatedAt: top.seatedAt }] });
  update({ ch: 7 });
  assert.match(document.title, /Seated at Lower/);
  assert.equal(sounds.length, 1);
  assert.deepEqual(alerts.map(a => a.title), ["Seated at Lower — Forest"]);
});

test("the seated player never gets the next player's claim or turn alert", async t => {
  const { open, clock, update, top, bot, current, api, control, alerts, text } = hudRoom(t, user.id);
  await open();
  const pendingOffer = { user: { id: "oak", ign: "Oak" }, offeredAt: clock.time, expiresAt: clock.time + 300000 };
  update({ spots: [{ ...top, pendingOffer }, bot] });
  assert.match(text(), /Seated 5m.*Next up · Oak/);
  assert.equal(control("✓ Claim"), undefined);
  assert.equal(api.quickBar(current).querySelector(".orange"), null);
  assert.deepEqual(alerts, []);
});

test("a pre-offer expiring under a seated player alerts once without announcing an open spot", async t => {
  const { open, update, top, bot, api, current, alerts, text } = hudRoom(t);
  await open();
  const pendingOffer = { user: { id: "oak", ign: "Oak" }, offeredAt: 100, expiresAt: 500 };
  update({ spots: [{ ...top, pendingOffer }, bot], updatedAt: 100 });
  update({ spots: [top, bot], updatedAt: 500 });
  update({ ch: 6 });
  assert.deepEqual(alerts.map(a => a.body), ["Oak's offer on 1 · Upper expired"]);
  assert.match(text(), /Oak's offer on 1 · Upper expired/);
  assert.doesNotMatch(text(), /spot is open/);
  assert.ok(api.roomHeader(current).querySelector(".expired-offer"));
  update({ spots: [{ ...top, occupant: null }, bot] });
  assert.equal(api.roomHeader(current).querySelector(".expired-offer"), null);
});

test("Leader hears an expired offer when the recipient stayed on their original spot", async t => {
  const { open, top, bot, update, alerts, sounds, text, current, api } = hudRoom(t);
  await open();
  const pendingOffer = { user, offeredAt: 100, expiresAt: 500 };
  update({ spots: [top, { ...bot, pendingOffer }], updatedAt: 100 });
  update({ spots: [top, bot], updatedAt: 500 });
  update({ ch: 6 });
  assert.equal(sounds.length, 1);
  assert.deepEqual(alerts.map(a => a.body), ["Leaf's offer on 2 · Lower expired — spot is open"]);
  assert.match(text(), /Lower expired — spot is open/);
  assert.ok(api.roomHeader(current).querySelector(".expired-offer"));
});

test("leader expiry alerts work without PiP, deduplicate replays, dismiss, and skip claimed offers", async t => {
  const { open, toggle, sounds, alerts, bot, update, text, control, api, current, calls } = hudRoom(t);
  const top = { index: 0, label: "Upper", occupant: { id: "lead", ign: "Ash" } };
  const banner = () => api.roomHeader(current).querySelector(".expired-offer");
  const offer = offeredAt => update({ spots: [top, { ...bot, pendingOffer: { user, offeredAt, expiresAt: 500 } }] });
  const clear = () => update({ spots: [top, bot], updatedAt: 500 });
  offer(1);
  update({ spots: [top, { ...bot, occupant: { id: "elm" } }], updatedAt: 500 });
  assert.equal(alerts.length, 0);
  assert.ok(api.quickBar(current).querySelector(".turn-alerts"));
  offer(2);
  clear();
  assert.match(alerts[0].body, /Leaf's offer on 2 · Lower expired — spot is open/);
  assert.ok(banner());
  await open();
  assert.match(text(), /expired/);
  control("×").onclick();
  assert.equal(banner(), null);
  assert.doesNotMatch(text(), /expired/);
  offer(2);
  clear();
  assert.equal(sounds.length, 1);
  offer(3);
  clear();
  assert.equal(alerts.length, 2);
  banner().querySelector("button").onclick();
  assert.doesNotMatch(text(), /expired/);
  const mute = control("🔔");
  await mute.onclick({ currentTarget: mute });
  offer(4);
  clear();
  assert.equal(sounds.length, 2);
  assert.match(text(), /expired/);
  update({ queue: [{ user: { id: "elm", ign: "Elm" } }] });
  await banner().querySelector(".green").onclick();
  assert.deepEqual(calls, [{ action: "fill", spotIndex: 1, expectedNext: "elm", allowOccupied: false }]);
  offer(5);
  assert.equal(banner(), null);
  assert.doesNotMatch(text(), /expired/);
  await toggle();
});

test("leader expiry ignores early leave, missing timestamps, cross-spot seating and manual offer removals", async t => {
  const { api, current, top, bot, update, sounds, alerts } = hudRoom(t);
  const oak = { id: "oak", ign: "Oak" };
  const offer = (offeredAt, expiresAt = 500) => update({ updatedAt: 400,
    spots: [top, { ...bot, pendingOffer: { user: oak, offeredAt, expiresAt } }] });
  offer(1);
  update({ spots: [top, bot], updatedAt: 499 });
  offer(2, null);
  update({ spots: [top, bot], updatedAt: 501 });
  offer(3);
  update({ spots: [{ ...top, occupant: oak }, bot], updatedAt: 501 });
  offer(4);
  const post = Promise.withResolvers();
  current.respond = () => post.promise;
  const cancel = api.run(current, "remove", { targetUserId: oak.id });
  update({ spots: [top, bot], updatedAt: 501 });
  post.resolve({ state: current.state });
  await cancel;
  offer(5);
  current.respond = () => ({ state: { ...current.state, revision: current.state.revision + 1, updatedAt: 501 } });
  await api.run(current, "move_to_queue", { targetUserId: oak.id });
  assert.equal(alerts.length, 0);
  assert.equal(sounds.length, 0);
  assert.equal(current.expiredOffers.size, 0);
});

test("HUD seeds present ETAs and waiters, ignores guest adoption and limits simultaneous chimes", async t => {
  const { open, top, bot, update, clock, body, sounds } = hudRoom(t);
  const guest = { user: { id: "guest_oak", ign: "Oak" }, joinedAt: 123 };
  const soon = { ...top, leavingAt: clock.time };
  update({ spots: [soon, bot], queue: [guest] });
  const win = await open();
  win.tick();
  update({ queue: [] });
  update({ queue: [guest] });
  update({ queue: [{ user: { id: "oak", ign: "OAK", verified: true }, joinedAt: 123 }] });
  assert.equal(sounds.length, 0);
  assert.equal(body().querySelector(".hud-pulse"), null);
  update({ queue: [{ user: { id: "ash" } }, { user: { id: "elm" } }],
    spots: [{ ...top, leavingAt: clock.time + 1000 }, bot] });
  win.tick();
  assert.equal(sounds.length, 1);
});

test("delayed HUD actions recheck the eligible waiter, leadership request and personal offer after edits", async t => {
  const { open, top, bot, update, current, control, body, calls, api, clock } = hudRoom(t);
  await open();
  async function stale(label, patch) {
    const drain = Promise.withResolvers();
    current.pendingEdits = [{}];
    current.editDrain = drain.promise;
    const click = control(label).onclick();
    current.pendingEdits = [];
    update(patch);
    drain.resolve(true);
    await click;
    assert.match(body().querySelector(".hud-notice").textContent, /room changed/);
  }
  const claim = { requester: user, expiresAt: clock.time + 45000, requestedAt: clock.time };
  update({ queue: [{ user: { id: "oak", ign: "Oak" } }], pendingLeaderClaim: claim });
  await stale("Offer to Oak", { queue: [{ user: { id: "elm" } }] });
  await stale("Keep Leader", { pendingLeaderClaim: { ...claim, requester: { id: "ash", ign: "Ash" } } });
  api.applyState(current, current.state, { canManage: false });
  const pendingOffer = { user: { id: "lead" }, offeredAt: clock.time, expiresAt: clock.time + 300000 };
  update({ spots: [top, { ...bot, pendingOffer }] });
  await stale("✓ Claim", { spots: [top, bot] });
  assert.deepEqual(calls, []);
  assert.equal(api.notices.length, 3);
});

test("HUD uses the latest handler, blocks duplicate clicks, surfaces errors and unmutes before permission resolves", async t => {
  const { open, update, clock, control, calls, current, body, main } = hudRoom(t);
  const win = await open();
  const claim = { requester: user, expiresAt: clock.time + 45000 };
  update({ pendingLeaderClaim: claim });
  const keep = control("Keep Leader");
  update({ pendingLeaderClaim: { ...claim, requester: { id: "ash", ign: "Ash" } } });
  const post = Promise.withResolvers();
  current.respond = () => post.promise;
  const click = keep.onclick();
  win.tick();
  assert.equal(control("Keep Leader"), keep);
  assert.equal(keep.disabled, true);
  await keep.onclick();
  assert.equal(calls.length, 1);
  post.reject(new Error("Connection lost"));
  await click;
  assert.equal(keep.disabled, false);
  assert.equal(body().querySelector(".hud-notice").textContent, "Connection lost");
  const mute = control("🔔");
  await mute.onclick({ currentTarget: mute });
  const permission = Promise.withResolvers();
  main.Notification.permission = "default";
  main.Notification.requestPermission = () => permission.promise;
  const unmute = mute.onclick({ currentTarget: mute });
  assert.equal(mute.textContent, "🔔");
  permission.resolve("denied");
  await unmute;
});

test("HUD closes on missing rooms from actions or permission refresh, except missing guest adoption", async t => {
  const { open, current, api } = hudRoom(t);
  const win = await open();
  current.respond = () => { throw Object.assign(new Error("Missing"), { status: 404 }); };
  await assert.rejects(api.action(current, "adopt_guest"));
  assert.ok(!win.closed);
  await assert.rejects(api.action(current, "claim"));
  assert.ok(win.closed);
  const second = await open();
  current.respond = () => { throw Object.assign(new Error("Gone"), { status: 410 }); };
  await api.refreshPermissions(current);
  assert.ok(second.closed);
});

test("waiter HUD tracks rank, Any and specific seats, then offers a live five-minute claim", async t => {
  const { open, clock, update, top, bot, text, control, alerts, sounds, calls } = hudRoom(t, "oak");
  const oak = { id: "oak", ign: "Oak" };
  update({ queue: [{ user }, { user: oak }] });
  const win = await open();
  assert.match(text(), /#2 overall.*Upper · Leaf Leaving .+? · 16m left.*Lower · Open/);
  update({ queue: [{ user: oak, preferredSpots: [0] }] });
  clock.time += 1000;
  win.tick();
  assert.match(text(), /#1 overall.*Upper · Leaf Leaving .+? · 15m left/);
  assert.doesNotMatch(text(), /Lower/);
  const pendingOffer = { user: oak, offeredAt: clock.time, expiresAt: clock.time + 300000 };
  const list = win.document.body.querySelector(".hud-list");
  list.scrollTop = 50;
  update({ spots: [{ ...top, occupant: null, pendingOffer }, bot], queue: [] });
  assert.equal(list.scrollTop, 0);
  assert.match(text(), /Your turn!/);
  assert.doesNotMatch(text(), /Lower/);
  assert.equal(alerts[0].body, "Claim your spot within 5 minutes.");
  const claim = control("✓ Claim Upper (5m 0s)");
  clock.time += 1000;
  win.tick();
  assert.equal(control("✓ Claim Upper (4m 59s)"), claim);
  await claim.onclick();
  assert.equal(sounds.length, 1);
  assert.deepEqual(calls, [{ action: "claim", spotIndex: 0 }]);
});

test("seated HUD shows personal time and only the first waiter for this spot", async t => {
  const { open, update, text } = hudRoom(t, user.id);
  await open();
  assert.match(text(), /1 · Upper Seated 5m Leaving .+? · 16m left.*No one waiting/);
  update({ queue: [{ user: { id: "oak", ign: "Oak" }, preferredSpots: [1] }, { user: { id: "elm", ign: "Elm" } }] });
  assert.match(text(), /#1 Elm waiting/);
});

test("Your Queues rechecks stale saved codes and keeps recoverable rooms and manager credentials", async t => {
  mockDocument(t);
  document.getElementById = () => null;
  const deadline = Date.now() + 60000;
  const api = liveRoom(null, async path => {
    assert.equal(path, "/rooms?codes=party,gone&includeClosed=1");
    return { rooms: [
      { code: "party", status: "closed", expiresAt: deadline, roomId: "private" },
      { code: "gone", status: "closed", expiresAt: 1 },
    ] };
  });
  api.storage.set("ml_recent_rooms", JSON.stringify(["party", "gone"].map(code => ({ code, status: "active", expiresAt: 1 }))));
  api.session.set("ml_queue_token_party", "leader");
  api.session.set("ml_queue_token_gone", "expired");
  await api.refreshRooms();
  const saved = api.storage.get("ml_recent_rooms");
  assert.deepEqual(JSON.parse(saved), [{ code: "party", status: "closed", expiresAt: deadline }]);
  assert.deepEqual(recentRooms(saved, deadline), []);
  assert.equal(api.session.get("ml_queue_token_party"), "leader");
  assert.equal(api.session.has("ml_queue_token_gone"), false);
});

test("Your Queues dismiss forgets both credentials without opening the room or disturbing other rows", t => {
  mockDocument(t);
  const list = document.createElement("div");
  list.querySelectorAll = selector => descendants(list, selector);
  document.getElementById = id => id === "recentQueues" ? list : null;
  const api = liveRoom(null);
  const entries = ["web", "discord", "web"].map((source, i) => ({ source, code: source + i, status: "active", ch: i + 1, world: "Windia",
    mapName: "Rotting Shaft II", mapSlug: "rotting2", activeCount: 0, queueCount: 0, spotCount: 4 }));
  api.storage.set("ml_recent_rooms", JSON.stringify(entries));
  for (const { code } of entries) {
    api.storage.set("ml_room_session_" + code, "persistent");
    api.session.set("ml_queue_token_" + code, "tab");
  }
  api.mockNavigation(assert.fail, assert.fail);
  api.renderListings();
  assert.equal(list.childElementCount, 3);
  for (const index of [1, 1, 0]) {
    const [{ code, ch }] = entries.splice(index, 1);
    const row = list.children[index];
    const [open, dismiss] = row.children;
    assert.deepEqual(descendants(row, "button"), [open, dismiss]);
    assert.equal(open.dataset.code, code);
    assert.equal(dismiss["aria-label"], `Remove Rotting Shaft II (Ch. ${ch} · Windia) from Your Queues`);
    assert.equal(dismiss.title, "Remove from Your Queues (clears saved session)");
    assert.equal(api.storage.get("ml_room_session_" + code), "persistent");
    assert.equal(api.session.get("ml_queue_token_" + code), "tab");
    dismiss.focus();
    dismiss.onclick();
    const expectedFocus = entries.length ? list.children[Math.min(index, entries.length - 1)].children[1] : list;
    assert.equal(document.activeElement, expectedFocus);
    assert.equal(api.storage.has("ml_room_session_" + code), false);
    assert.equal(api.session.has("ml_queue_token_" + code), false);
    assert.deepEqual(JSON.parse(api.storage.get("ml_recent_rooms")), entries);
    assert.equal(descendants(list, ".listing").length, entries.length);
  }
  assert.equal(list.tabIndex, -1);
  assert.match(list.querySelector("p").children[0], /No active queues/);
});

test("an empty leaderless Web room lets anyone claim leadership without joining the queue first", t => {
  const { current, render } = leadershipRoom(t, { leader: null, leaderId: null, queue: [], spots: [{ index: 0 }] });
  current.userId = null;
  assert.ok(render().querySelector(".claim-leader"));
  current.userId = user.id;
  current.state.queue = [{ user }];
  assert.ok(render().querySelector(".claim-leader"));
});

function pendingRoom(t, source = "web", env = {}) {
  mockDocument(t);
  const create = document.createElement;
  document.createElement = tag => tag === "select" ? Object.assign(create(tag), { add() {} }) : create(tag);
  document.querySelectorAll = () => [];
  const view = Object.assign(document.createElement("div"), { matches: () => false, querySelectorAll: () => [] });
  view.focus();
  const dialog = Object.assign(document.createElement("dialog"), {
    showModal() { this.open = true; }, close() { this.open = false; },
  });
  document.getElementById = id => ({ queueView: view, queueDialog: dialog })[id];
  const now = Date.now();
  const state = { ...waiting, source, world: "Windia", ch: 5, revision: 1, leaderId: user.id,
    spots: [
      { index: 0, label: "Top", occupant: { id: "pine", ign: "Pine" }, seatedAt: now - 300000, note: "Rec Lvl 60++" },
      { index: 1, label: "Bot", occupant: { id: "oak", ign: "Oak" }, seatedAt: now - 60000, leavingAt: now + 600000 },
    ], queue: [{ user, preferredSpots: [0], joinedAt: now - 2000 }] };
  const current = { code: "party", token: "original", userId: user.id, canManage: true, selected: [], seenTurns: new Set(), state };
  const requests = [];
  const api = liveRoom(current, (path, body, token, signal, verified) => {
    const request = Promise.withResolvers();
    requests.push({ ...request, path, body, token, verified });
    return request.promise;
  }, { Option: class {}, Date: class extends Date { static now() { return now; } }, ResizeObserver: class { observe() {} disconnect() {} }, ...env });
  api.mount([{ name: "Pine" }, { name: "Ash" }, { name: "Elm", tag: "Guild: Trees" }]);
  const submit = () => dialog.querySelector("form").onsubmit({ preventDefault() {} });
  const click = label => descendants(dialog, "button").find(b => b.children.includes(label)).onclick();
  const replaceWaiter = (name, spot) => {
    click("Seat now");
    descendants(dialog, "button").find(b => b["aria-label"] === `Replace ${name} on ${spot}`).onclick();
    return submit();
  };
  const cards = () => descendants(view, ".spot");
  const seats = () => cards().map(card => card.querySelector("strong")?.children[0]);
  const waiters = () => descendants(view, ".spot-group").map(group => descendants(group, ".wait").map(w => w.querySelector("strong").children[0]));
  const socket = next => api.applyState(current, next);
  const channel = ch => {
    descendants(view, "button").find(b => b.children.includes("Edit Channel")).onclick();
    dialog.querySelector("input").value = String(ch);
    return submit();
  };
  const remove = name => {
    descendants(view, "button").find(b => b["aria-label"]?.startsWith("Remove ") && b["aria-label"].endsWith(" · " + name)).onclick();
    return submit();
  };
  return { current, api, requests, view, dialog, state, now, submit, click, replaceWaiter, cards, seats, waiters, socket, channel, remove };
}

test("missing and empty map history show a single note below the room grid", t => {
  const { view, state, socket } = pendingRoom(t);
  for (const spotHistory of [undefined, []]) {
    if (spotHistory) socket({ ...state, revision: 2, spotHistory });
    const panel = view.querySelector(".map-history");
    assert.equal(view.children.at(-2), view.querySelector(".desk"));
    assert.equal(view.children.at(-1), panel);
    assert.equal(panel.querySelector("h3").children[0], "Map History");
    assert.equal(panel.querySelector(".ml-count").children[0], 0);
    assert.equal(panel.querySelector(".history-list"), null);
    assert.equal(panel.querySelector("p").children[0], "No completed spots yet — players appear here once they leave or switch spots.");
  }
});

test("map history shows local ranges, durations, safe avatars and outcomes in descending end time", t => {
  const { view, state, socket } = pendingRoom(t);
  const local = (hour, minute) => new Date(2026, 11, 25, hour, minute).getTime();
  const entry = { spotIndex: 0, spotLabel: "Spore/Mye", startedAt: local(21, 12) };
  const spotHistory = [
    { ...entry, ign: "Oak", endedAt: entry.startedAt - 1000, reason: "removed" },
    { ...entry, ign: "Pine", endedAt: entry.startedAt + 59000, reason: "moved" },
    { ...entry, ign: "Maple", endedAt: local(21, 54), reason: "vacated" },
    { ...entry, ign: "Ash", endedAt: local(22, 45), reason: "replaced", maplePhotoUrl: "https://example.org/bad.png" },
    { ...entry, ign: "Elm", endedAt: local(22, 30), reason: "swapped" },
    { ...entry, ign: "Fern", endedAt: local(22, 30), reason: "swapped" },
    { ...entry, ign: "Skyze", startedAt: local(23, 40), endedAt: local(24, 25), reason: "left",
      verified: true, maplePhotoUrl: "https://classicrank.com/photos/123.png" },
  ];
  socket({ ...state, revision: 2, spotHistory: Object.freeze(spotHistory) });
  const panel = view.querySelector(".map-history");
  assert.equal(view.children.at(-1), panel);
  assert.equal(panel.querySelector(".ml-count").children[0], 7);
  const headers = descendants(panel, "th");
  assert.deepEqual(headers.map(th => th.children[0]), ["Player", "Platform", "Time range", "Duration", "Reason"]);
  assert.ok(headers.every(th => th.scope === "col"));
  assert.match(panel.querySelector(".history-zone").children.at(-1), /^Your local time · .*UTC/);
  const rows = descendants(panel, ".history-row");
  assert.ok(rows.every(row => row.children.length === headers.length));
  const column = selector => rows.map(row => row.querySelector(selector).children[0]);
  assert.deepEqual(column("strong"), ["Skyze", "Ash", "Fern", "Elm", "Maple", "Pine", "Oak"]);
  assert.deepEqual(column(".history-reason"), ["Left", "Replaced", "Swapped", "Swapped", "Queued", "Moved", "Removed"]);
  assert.deepEqual(column(".history-duration"), ["45m", "1h 33m", "1h 18m", "1h 18m", "42m", "<1m", "<1m"]);
  const day = new Intl.DateTimeFormat(undefined, { weekday: "short" });
  const from = local(23, 40), to = local(24, 25);
  assert.deepEqual(column(".history-range").slice(0, 2), [
    `${day.format(from)} ${viewerTime.format(from)} – ${day.format(to)} ${viewerTime.format(to)}`,
    `${viewerTime.format(local(21, 12))} – ${viewerTime.format(local(22, 45))}`
  ]);
  assert.equal(rows[0].querySelector(".verified-badge").children[0], "✓");
  assert.equal(rows[1].querySelector(".verified-badge"), null);
  assert.equal(rows[0].querySelector(".color-0").children[0], "1 · Spore/Mye");
  assert.equal(rows[0].querySelector("img").src, "https://classicrank.com/photos/123.png");
  assert.equal(rows[1].querySelector("img").src, "https://classicrank.com/api/avatar/windia/Ash");
});

test("unrelated room updates keep history rows and scroll position, then closing shows final stints", t => {
  const { view, state, socket, now } = pendingRoom(t);
  const spotHistory = Array.from({ length: 12 }, (_, i) => ({
    ign: "Leaf" + i, spotIndex: 1, spotLabel: "Bot", startedAt: now - 60000, endedAt: now + i, reason: "left",
  }));
  socket({ ...state, revision: 2, spotHistory });
  const list = view.querySelector(".history-list");
  list.scrollTop = 85;
  socket({ ...state, revision: 3, ch: 7, spotHistory: structuredClone(spotHistory) });
  assert.equal(view.querySelector(".history-list"), list);
  assert.equal(list.scrollTop, 85);
  const last = { ...spotHistory[0], ign: "Pine", reason: "closed", endedAt: now + 30000 };
  socket({ ...state, revision: 4, status: "closed", spotHistory: [...spotHistory, last] });
  assert.equal(view.querySelector(".desk"), null);
  assert.equal(view.children.at(-1), view.querySelector(".map-history"));
  assert.equal(view.querySelector(".history-list").scrollTop, 85);
  assert.equal(view.querySelector(".history-reason").children[0], "Closed");
  assert.equal(view.querySelector(".history-row").querySelector("strong").children[0], "Pine");
});

test("Reopen Map uses the Leader session and verified proof, then restores live controls and Your Queues", async t => {
  const sockets = [];
  const { view, state, current, api, requests, socket, now } = pendingRoom(t, "web", {
    WebSocket: class { constructor(url) { sockets.push(url); } close() {} },
  });
  api.adopt({ ...leaf, verified: true, verifiedToken: "proof" });
  api.storage.set("ml_room_session_party", JSON.stringify({ token: current.token, savedAt: now }));
  const closed = { ...state, revision: 2, status: "closed", mapName: "Forest" };
  socket(closed);
  assert.equal(view.children[0].children[0], "Forest · Queue closed");
  assert.equal(view.children[1], view.querySelector(".map-history"));
  assert.equal(JSON.parse(api.storage.get("ml_room_session_party")).token, "original");
  assert.deepEqual(JSON.parse(api.storage.get("ml_recent_rooms")), []);
  const [reopen, back] = descendants(view, "button");
  assert.deepEqual(reopen.children, ["Reopen Map"]);
  assert.deepEqual(back.children, ["Back to lobby"]);
  await api.action(current, "close");
  const pending = reopen.onclick();
  assert.ok(reopen.disabled);
  api.applyState(current, closed, { canManage: true });
  assert.ok(view.querySelector("button").disabled);
  await view.querySelector("button").onclick();
  assert.equal(requests.length, 1);
  const [post] = requests;
  assert.equal(post.path, "/rooms/party/action");
  assert.equal(post.body.action, "reopen");
  assert.equal(post.token, "original");
  assert.equal(post.verified, "proof");
  post.resolve({ state: { ...state, revision: 3 }, canManage: true });
  await pending;
  assert.ok(view.querySelector(".desk"));
  assert.ok(view.querySelector(".room-head"));
  assert.equal(current.canManage, true);
  assert.equal(JSON.parse(api.storage.get("ml_recent_rooms"))[0].code, "party");
  assert.equal(sockets.length, 1);
  assert.match(sockets[0], /\/api\/web\/rooms\/party\/ws$/);
  clearTimeout(current.handshake);
});

test("a viewer on a closed link follows remote reopens over both live and retried sockets", t => {
  const sockets = [];
  let retry;
  const { view, state, api } = pendingRoom(t, "web", {
    WebSocket: class { constructor() { sockets.push(this); } close() { this.closed = true; } },
    setInterval() {}, setTimeout(fn) { retry = fn; },
  });
  api.mockNavigation(() => {}, api.openRoom);
  api.openRoom({ code: "party" }, { state: { ...state, status: "closed" }, canManage: false });
  assert.deepEqual(descendants(view, "button").map(b => b.children[0]), ["Back to lobby"]);
  assert.ok(view.querySelector(".map-history"));
  let [socket] = sockets;
  socket.onopen();
  const send = (revision, status) => socket.onmessage({ data: JSON.stringify({ type: "state", state: { ...state, revision, status } }) });
  send(2, "active");
  assert.ok(view.querySelector(".desk"));
  send(3, "closed");
  assert.equal(view.querySelector(".desk"), null);
  assert.ok(!socket.closed);
  socket.onclose();
  retry();
  assert.equal(sockets.length, 2);
  socket = sockets[1];
  socket.onopen();
  send(4, "active");
  assert.ok(view.querySelector(".desk"));
  assert.equal(sockets.length, 2);
  api.openRoom(null);
  assert.ok(socket.closed);
});

test("revoked management removes the reopen control and leaves the closed panel usable", async t => {
  const { api, state, socket, requests, view } = pendingRoom(t);
  api.session.set("ml_queue_token_party", "original");
  socket({ ...state, revision: 2, status: "closed" });
  const pending = view.querySelector("button").onclick();
  requests[0].reject(Object.assign(new Error("Permission revoked"), { status: 403, canManage: false }));
  await pending;
  assert.equal(api.notices.at(-1), "Permission revoked");
  assert.equal(api.session.has("ml_queue_token_party"), false);
  assert.deepEqual(descendants(view, "button").map(b => b.children[0]), ["Back to lobby"]);
  assert.ok(view.querySelector(".map-history"));
});

test("a closed tab stops listening and drops manager access when retention ends", async t => {
  let now = Date.now();
  const { api, current, state, socket, view } = pendingRoom(t, "web", { Date: { now: () => now } });
  api.session.set("ml_queue_token_party", "original");
  current.socket = { close() { this.closed = true; } };
  const live = current.socket;
  socket({ ...state, revision: 2, status: "closed", updatedAt: now });
  assert.ok(current.canManage);
  now += 86400000;
  await api.updateRoomClocks();
  assert.ok(live.closed);
  assert.equal(api.session.has("ml_queue_token_party"), false);
  assert.deepEqual(descendants(view, "button").map(b => b.children[0]), ["Back to lobby"]);
});

test("a Mod can retry a failed reopen and a purged map stays closed with its history", async t => {
  const { current, state, api, requests, view } = pendingRoom(t, "discord");
  api.applyState(current, { ...state, revision: 2, leaderId: "another", status: "closed" }, { canManage: true });
  const reopen = () => descendants(view, "button").find(b => b.children.includes("Reopen Map"));
  api.session.set("ml_queue_token_party", current.token);
  const first = reopen().onclick();
  requests[0].reject(new Error("Try again later"));
  await first;
  assert.equal(api.notices.at(-1), "Try again later");
  assert.equal(reopen().disabled, false);
  assert.ok(view.querySelector(".map-history"));
  const retry = reopen().onclick();
  requests[1].reject(Object.assign(new Error("Room expired"), { status: 410 }));
  await retry;
  assert.equal(api.notices.at(-1), "Room expired");
  assert.equal(reopen(), undefined);
  assert.ok(view.querySelector(".map-history"));
  assert.equal(api.session.has("ml_queue_token_party"), false);
});

test("Sync to Discord copies only the code and explains both Discord entry points", async t => {
  const copied = [];
  const { api, dialog } = pendingRoom(t, "web", { navigator: { clipboard: { writeText: value => copied.push(value) } } });
  api.syncDiscord("kavceq");
  assert.equal(dialog.querySelector("input").value, "kavceq");
  await descendants(dialog, "button").find(b => b.children.includes("Copy Room Code")).onclick();
  assert.deepEqual(copied, ["kavceq"]);
  const text = node => node.tag ? node.children.map(text).join("") : node;
  const [first, second] = descendants(dialog, "li").map(text);
  assert.match(first, /click Sync Web Room.*type \/map attach.*slash menu/);
  assert.match(second, /Paste the room code kavceq into the code field/);
});

test("available buddies have a counted heading above the chips and only empty note prompts are quiet", t => {
  const { view, cards } = pendingRoom(t);
  const [tools, chips] = view.querySelector(".buddy-strip").children;
  const heading = tools.querySelector("h3");
  assert.equal(heading.tag, "h3");
  assert.equal(heading.children[0], "From Buddies / Guild");
  assert.deepEqual(heading.querySelector(".ml-count").children, [2]);
  assert.deepEqual(descendants(chips, ".chip").map(b => b.children[1]), ["Elm", "Ash"]);
  for (const card of cards()) assert.equal(card.querySelector(".spot-note"), null);
  const [filled, empty] = descendants(view.querySelector(".map-card"), ".spot-note").map(line => line.querySelector("button"));
  assert.equal(filled.textContent, "Rec Lvl 60++");
  assert.equal(filled.classList.contains("note-add"), false);
  assert.equal(empty.textContent, "+ Add note");
  assert.equal(empty.classList.contains("note-add"), true);
});

const stint = (ign, endedAt, photo) => ({
  ign, spotIndex: 0, spotLabel: "Top", startedAt: 0, endedAt,
  maplePhotoUrl: photo && `https://classicrank.com/photos/${photo}.png`,
});
const visibleNames = view => descendants(view, ".chip").filter(chip => !chip.hidden).map(chip => chip.children[1]);

test("occupied offers keep the player and pin, exclude both buddies, and cancel only the offer", async t => {
  const { api, current, view, state, now, requests, submit } = pendingRoom(t);
  api.mount([{ name: "PINE" }, { name: "leaf" }, { name: "Elm" }]);
  const button = label => descendants(view, "button").find(b => b["aria-label"] === label);
  button("Offer Top to Leaf").onclick();
  assert.equal(requests[0].body.action, "fill");
  assert.equal(requests[0].body.targetUserId, user.id);
  const pendingOffer = { user, offeredAt: now, expiresAt: now + 300000 };
  const top = { ...state.spots[0], pendingOffer, leavingAt: now + 600000 };
  const offered = { ...state, spots: [top, state.spots[1]], revision: 2, queue: [] };
  requests[0].resolve({ state: offered, canManage: true });
  await settle();
  assert.deepEqual(visibleNames(view), ["Elm"]);
  assert.equal(view.querySelector(".seat-info").querySelector("strong").children[0], "Pine");
  const strip = view.querySelector(".handoff");
  assert.equal(strip.querySelector("strong").children[0], "Leaf");
  assert.equal(strip.querySelector(".expires").dataset.expires, pendingOffer.expiresAt);
  const pin = minimapPin(current, top);
  assert.equal(pin.querySelector(".pin-name").children[0], "Pine");
  assert.ok(pin.classList.has("pending"));
  assert.match(pin.title, /Next up.*Leaf/);
  button("Cancel Offer · Leaf").onclick();
  const cancel = submit();
  assert.equal(requests[1].body.action, "remove");
  assert.equal(requests[1].body.targetUserId, user.id);
  assert.deepEqual({ ...current.state.spots[0] }, { ...top, pendingOffer: null });
  assert.equal(view.querySelector(".handoff"), null);
  requests[1].resolve({ state: { ...current.state, revision: 3 }, canManage: true });
  await cancel;
});

test("Queue another excludes the current seat, updates the minimap and allows leaving either place", async t => {
  const { current, view, state, requests, socket, submit, now } = pendingRoom(t);
  const spots = [state.spots[0], { ...state.spots[1], occupant: user }, { index: 2, label: "Side" }];
  socket({ ...state, spots, queue: [], revision: 2 });
  const quick = () => view.querySelector(".quick");
  const find = label => descendants(quick(), "button").find(b => b.children.includes(label));
  assert.equal(quick().querySelector(".prefs"), null);
  assert.ok(quick().querySelector(".turn-alerts"));
  find("Queue another").onclick();
  assert.deepEqual(descendants(quick(), ".pref").map(b => b.children[0]), ["Any other", "1 Top", "3 Side"]);
  find("3 Side").onclick();
  assert.equal(find("3 Side")["aria-pressed"], true);
  const joining = find("Queue for Side").onclick();
  assert.equal(requests[0].body.action, "join");
  assert.deepEqual([...requests[0].body.preferredSpots], [2]);
  const queued = { ...state, spots, queue: [{ user, preferredSpots: [2], joinedAt: now }], revision: 3 };
  requests[0].resolve({ state: queued });
  await joining;
  assert.equal(find("Queue another"), undefined);
  assert.equal(find("2 Bot"), undefined);
  assert.equal(descendants(view, ".pin")[1].querySelector(".pin-name").children[0], "Leaf");
  const target = view.querySelector(".pin-group");
  assert.match(target.querySelector(".pin")["aria-label"], /Side/);
  assert.deepEqual(waiterLabels(target), ["#1 Leaf"]);
  find("Any other").onclick();
  assert.equal(requests[1].body.action, "set_pref");
  assert.deepEqual([...requests[1].body.preferredSpots], []);
  assert.equal(current.state.queue[0].anyOtherSpot, true);
  assert.deepEqual([...current.state.queue[0].preferredSpots], [0, 2]);
  assert.deepEqual(descendants(view, ".pin-group").map(p => p.querySelector(".pin")["aria-label"]),
    ["1 · Top · Pine", "3 · Side · Open"]);
  requests[1].resolve({ state: { ...current.state, revision: 4 } });
  await current.editDrain;
  find("Leave queue").onclick();
  const leavingQueue = submit();
  assert.equal(requests[2].body.action, "leave");
  assert.equal(requests[2].body.scope, "queue");
  assert.equal(current.state.spots[1].occupant, user);
  assert.equal(current.state.queue.length, 0);
  assert.equal(quick().querySelector(".prefs"), null);
  requests[2].resolve({ state: { ...current.state, revision: 5 } });
  await leavingQueue;
  socket({ ...queued, revision: 6, queue: [{ user, preferredSpots: [0, 2], anyOtherSpot: true, joinedAt: now }] });
  assert.equal(find("Any other")["aria-pressed"], true);
  find("Leave spot").onclick();
  const leavingSeat = submit();
  assert.equal(requests[3].body.action, "leave");
  assert.equal(requests[3].body.scope, "seat");
  assert.equal(current.state.spots[1].occupant, null);
  assert.equal(current.state.queue[0].user, user);
  assert.equal(current.state.queue[0].anyOtherSpot, undefined);
  assert.equal(current.state.queue[0].preferredSpots, undefined);
  requests[3].resolve({ state: { ...current.state, revision: 7 } });
  await leavingSeat;
});

for (const occupied of [false, true]) {
  test(`Cancel Offer and Decline preserve an existing seat, occupied target: ${occupied}`, async t => {
    const { current, view, state, now, requests, socket, submit } = pendingRoom(t);
    const pendingOffer = { user, offeredAt: now, expiresAt: now + 300000 };
    const top = { ...state.spots[0], pendingOffer, occupant: occupied ? state.spots[0].occupant : null };
    const bot = { ...state.spots[1], occupant: user };
    const offered = { ...state, queue: [], spots: [top, bot] };
    for (const [i, action] of ["remove", "leave"].entries()) {
      socket({ ...offered, revision: 2 + i * 2 });
      const bar = view.querySelector(".quick");
      assert.ok(descendants(bar, "button").some(b => b.children.includes("Leave spot")));
      assert.equal(bar.querySelector(".orange")["aria-label"], "✓ Claim Spot");
      const cancel = descendants(view, "button").find(b => b["aria-label"] === "Cancel Offer · Leaf");
      const decline = descendants(bar, "button").find(b => b.children.includes("Decline Offer"));
      (i ? decline : cancel).onclick();
      const done = submit();
      const { actor, ...fields } = requests[i].body;
      assert.deepEqual(fields, { action, scope: "offer", ...(!i && { targetUserId: user.id }) });
      assert.equal(current.state.spots[0].pendingOffer, null);
      assert.equal(current.state.spots[0].occupant, top.occupant);
      assert.deepEqual({ ...current.state.spots[1] }, bot);
      requests[i].resolve({ state: { ...current.state, revision: 3 + i * 2 } });
      await done;
    }
  });
}

test("Leader seating a seated waiter fulfills their pick and accepting a handoff moves instead of swapping", async t => {
  const { current, view, state, now, requests, socket } = pendingRoom(t);
  const [top, bot] = state.spots;
  const oak = bot.occupant;
  socket({ ...state, revision: 2, queue: [{ user: oak, preferredSpots: [0] }], spots: [{ ...top, occupant: null }, bot] });
  const seat = () => descendants(view, "button").find(b => b["aria-label"] === "Seat Oak at Top").onclick();
  seat();
  assert.equal(requests[0].body.action, "seat_move");
  assert.equal(current.state.queue.length, 0);
  assert.equal(current.state.spots[0].occupant, oak);
  requests[0].reject(new Error("Try again"));
  await current.editDrain;
  const pendingOffer = { user: oak, offeredAt: now, expiresAt: now + 300000 };
  socket({ ...state, revision: 3, queue: [], spots: [{ ...top, pendingOffer }, bot] });
  const claim = seat();
  assert.equal(requests[1].body.action, "claim");
  assert.equal(current.state.spots[0].occupant, oak);
  assert.equal(current.state.spots[0].leavingAt, bot.leavingAt);
  assert.equal(current.state.spots[1].occupant, null);
  requests[1].resolve({ state: { ...current.state, revision: 4 } });
  await claim;
});

test("a stale Cancel Offer confirmation cannot remove a player who just claimed", async t => {
  const { view, state, now, socket, requests, submit, dialog } = pendingRoom(t);
  const recipient = { id: "elm", ign: "Elm" };
  const pendingOffer = { user: recipient, offeredAt: now, expiresAt: now + 300000 };
  const [top, bot] = state.spots;
  socket({ ...state, revision: 2, spots: [{ ...top, pendingOffer }, bot] });
  descendants(view, "button").find(b => b["aria-label"] === "Cancel Offer · Elm").onclick();
  socket({ ...state, revision: 3, spots: [{ ...top, occupant: recipient }, bot] });
  await submit();
  assert.match(dialog.querySelector(".error").textContent, /room changed/);
  assert.equal(requests.length, 0);
});

test("seating the handoff recipient replaces the occupant, while removing the occupant keeps the offer", async t => {
  const { current, view, state, now, requests, socket, remove } = pendingRoom(t);
  const pendingOffer = { user: { id: "elm", ign: "Elm" }, offeredAt: now, expiresAt: now + 300000 };
  const top = { ...state.spots[0], pendingOffer, leavingAt: now + 600000 };
  socket({ ...state, spots: [top, state.spots[1]], revision: 2, queue: [] });
  const seat = view.querySelector(".handoff").querySelector("button");
  assert.equal(seat["aria-label"], "Seat Elm at Top");
  const seating = seat.onclick();
  assert.equal(current.state.spots[0].occupant.id, "elm");
  assert.equal(current.state.spots[0].leavingAt, null);
  assert.equal(current.state.spots[0].pendingOffer, null);
  requests[0].reject(new Error("Try again"));
  await seating;
  assert.deepEqual(current.state.spots[0], top);
  const removal = remove("Pine");
  assert.equal(current.state.spots[0].occupant, null);
  assert.equal(current.state.spots[0].pendingOffer, pendingOffer);
  assert.ok(view.querySelector(".offered"));
  requests[1].resolve({ state: { ...current.state, revision: 3 }, canManage: true });
  await removal;
});

test("quick-add sorts guild and buddies by IGN, then unique recent players by latest stint", t => {
  const { api, view, state, socket, now } = pendingRoom(t);
  api.mount([{ name: "Fir" }, { name: "Willow", tag: "Guild: Arrows" }, { name: "ash", tag: "Raid" },
    { name: "elm", tag: "GUILD:Trees" }, { name: "PINE" }, { name: "FERN" }, { name: "leaf" }]);
  const offer = { index: 2, label: "Mid", pendingOffer: { user: { id: "fern", ign: "Fern" }, expiresAt: now + 5000 } };
  const spotHistory = [stint("birch", 10, 1), stint("Ivy", 40), stint("ELM", 80), stint("Ash", 90),
    stint("Birch", 50, 2), stint("Alder", 30), stint("oak", 100), stint("LEAF", 110), stint("fern", 120)];
  socket({ ...state, revision: 2, spots: [...state.spots, offer], spotHistory });
  assert.deepEqual(visibleNames(view), ["elm", "Willow", "ash", "Fir", "Birch", "Ivy", "Alder"]);
  const chips = descendants(view, ".chip");
  assert.equal(chips[0].querySelector("small").children[0], "Trees");
  assert.equal(chips[4].querySelector("small").children[0], "Recent");
  assert.equal(chips[4].querySelector("img").src, "https://classicrank.com/photos/2.png");
  assert.equal(chips[5].querySelector("img").src, "https://classicrank.com/api/avatar/windia/Ivy");
});

test("quick-add filters IGN, tag and guild live without replacing the focused search on socket updates or ticks", async t => {
  const { api, view, state, socket } = pendingRoom(t);
  api.mount([{ name: "Elm", tag: "Guild: Trees" }, { name: "Ash", tag: "Raid" }]);
  const strip = view.querySelector(".buddy-strip");
  const input = strip.querySelector("input");
  input.focus();
  for (const [query, expected] of [["asH", ["Ash"]], ["RAi", ["Ash"]], ["none", []], [" tREe ", ["Elm"]]]) {
    input.value = query;
    input.oninput();
    assert.deepEqual(visibleNames(view), expected);
    assert.equal(strip.hidden, false);
    assert.equal(strip.querySelector("p").hidden, Boolean(expected.length));
  }
  input.selectionStart = 1;
  input.selectionEnd = 4;
  socket({ ...state, revision: 2, ch: 8, spotHistory: [stint("TreeTop", 30)] });
  await api.updateRoomClocks();
  assert.deepEqual(visibleNames(view), ["Elm", "TreeTop"]);
  assert.equal(view.querySelector(".buddy-strip").querySelector("input"), input);
  assert.equal(document.activeElement, input);
  assert.deepEqual([input.value, input.selectionStart, input.selectionEnd], [" tREe ", 1, 4]);
  socket({ ...state, revision: 3, spots: state.spots.map((spot, i) => ({ ...spot, occupant: { id: String(i), ign: i ? "Elm" : "Ash" } })) });
  assert.equal(strip.hidden, false);
  assert.equal(strip.querySelector("p").hidden, false);
  assert.equal(document.activeElement, input);
  input.blur();
  assert.equal(strip.hidden, true);
});

test("each quick-add group toggles independently, including all off, and resets in a new room", t => {
  const { api, view, current, state, socket } = pendingRoom(t);
  const spotHistory = [stint("Birch", 50), stint("ASH", 20)];
  socket({ ...state, revision: 2, spotHistory });
  const strip = view.querySelector(".buddy-strip");
  const toggles = descendants(strip, ".buddy-filter");
  assert.deepEqual(toggles.map(b => b.children[0]), ["Guild", "Buddies", "Recent"]);
  const names = ["Elm", "Ash", "Birch"];
  for (const [i, toggle] of toggles.entries()) {
    assert.equal(toggle["aria-pressed"], "true");
    toggle.onclick();
    assert.equal(toggle["aria-pressed"], "false");
    assert.deepEqual(visibleNames(view), names.slice(i + 1));
  }
  socket({ ...state, revision: 3, spotHistory, ch: 9 });
  assert.equal(view.querySelector(".buddy-strip"), strip);
  assert.equal(strip.hidden, false);
  assert.equal(strip.querySelector("p").children[0], "No matching players.");
  assert.equal(strip.querySelector("p").hidden, false);
  assert.deepEqual(strip.querySelector(".ml-count").children, [0]);
  for (const [i, toggle] of toggles.entries()) {
    toggle.onclick();
    assert.equal(toggle["aria-pressed"], "true");
    assert.deepEqual(visibleNames(view), names.slice(0, i + 1));
  }
  toggles[0].onclick();
  strip.querySelector("input").value = "Ash";
  strip.querySelector("input").oninput();
  const next = { ...current, code: "other", state: { ...state, roomId: "other" } };
  api.switchRoom(next);
  view.replaceChildren("Opening room…");
  api.tryRender(next);
  assert.equal(view.querySelector(".buddy-strip").querySelector("input").value, "");
  assert.deepEqual(visibleNames(view), ["Elm", "Ash"]);
});

test("recent-only quick-add opens Add Player with the IGN and submits the selected spot", async t => {
  const { api, view, dialog, state, socket, requests, submit } = pendingRoom(t);
  api.mount([]);
  const open = { ...state, revision: 2, spots: [state.spots[0], { index: 1, label: "Bot" }], spotHistory: [stint("Ivy", 20)] };
  socket(open);
  assert.equal(view.querySelector(".buddy-strip").hidden, false);
  const chip = view.querySelector(".chip");
  chip.onclick();
  assert.equal(dialog.open, true);
  assert.equal(dialog.querySelector("input").value, "Ivy");
  dialog.querySelector("select").value = "1";
  dialog.querySelector("form").isConnected = true;
  const saving = submit();
  assert.equal(requests[0].path, "/classicrank?ign=Ivy&world=Windia");
  requests[0].resolve({ character: { ign: "Ivy", photoUrl: "https://classicrank.com/photos/3.png" } });
  await settle();
  assert.equal(requests[1].body.action, "add_guest");
  assert.equal(requests[1].body.guest.ign, "Ivy");
  assert.equal(requests[1].body.spotIndex, 1);
  requests[1].resolve({ state: open });
  await saving;
});

test("recent chips drag to seat on an open platform or queue for an occupied one", async t => {
  const { api, view, state, socket, requests } = pendingRoom(t);
  api.mount([]);
  const open = { ...state, revision: 2, spots: [state.spots[0], { index: 1, label: "Bot" }], spotHistory: [stint("Ivy", 20)] };
  socket(open);
  for (const index of [0, 1]) {
    const chip = view.querySelector(".chip");
    const dataTransfer = { setData(type, name) { assert.equal(name, "Ivy"); } };
    chip.ondragstart({ dataTransfer });
    assert.equal(dataTransfer.effectAllowed, "copy");
    descendants(view, ".spot-group")[index].ondrop({ preventDefault() {} });
    chip.ondragend();
    const { body, resolve } = requests[index];
    assert.equal(body.action, "add_guest");
    assert.equal(body.guest.ign, "Ivy");
    assert.equal(body.spotIndex, index ? 1 : null);
    assert.deepEqual(structuredClone(body.preferredSpots), index ? undefined : [0]);
    resolve({ state: open });
    await settle();
  }
});

test("Discord display names that are invalid IGNs stay in Map History but are excluded from Recent", t => {
  const { api, view, state, socket } = pendingRoom(t);
  api.mount([]);
  const spotHistory = [stint("Mr Bean", 30), stint("ねこ", 20), stint("Ivy", 10)];
  socket({ ...state, revision: 2, spotHistory });
  const rows = descendants(view, ".history-row");
  assert.deepEqual(rows.map(row => row.querySelector("strong").children[0]), ["Mr Bean", "ねこ", "Ivy"]);
  assert.deepEqual(visibleNames(view), ["Ivy"]);
});

test("malformed history cannot populate recent chips or break the history panel", t => {
  const { api, view, state, socket } = pendingRoom(t);
  api.mount([]);
  let revision = 1;
  for (const spotHistory of [null, {}, "oops", [null, 1, {}, { ign: "Ash", startedAt: 1 }, stint("Bad", NaN),
    stint("Bad", Infinity), stint("Bad", 1e30), stint("Bad", "123"), stint(null, 1), { ...stint("Bad", 1), startedAt: -Infinity }]]) {
    socket({ ...state, revision: ++revision, spotHistory });
    assert.equal(view.querySelector(".history-row"), null);
    assert.equal(view.querySelector(".buddy-strip").hidden, true);
  }
  socket({ ...state, revision: ++revision, spotHistory: [null, stint("Ivy", 20), {}] });
  assert.deepEqual(visibleNames(view), ["Ivy"]);
  assert.equal(descendants(view, ".history-row").length, 1);
});

test("ETA renders before POST, adopts server time and restores the newest socket time on failure", async t => {
  const { api, current, requests, state, now, cards, click, socket } = pendingRoom(t);
  const eta = () => cards()[0].querySelector(".eta-btn");
  eta().onclick();
  const saving = click("30m");
  assert.equal(requests[0].body.action, "set_eta");
  assert.equal(eta().textContent, expectedPill(now + 30 * 60000, "30m"));
  assert.equal(state.spots[0].leavingAt, undefined);
  const saved = { ...state, revision: 2, spots: [{ ...state.spots[0], leavingAt: now + 1740000 }, state.spots[1]] };
  requests[0].resolve({ state: saved, canManage: true });
  await saving;
  assert.equal(eta().textContent, expectedPill(now + 29 * 60000, "29m"));
  eta().onclick();
  const clearing = click("Clear time");
  assert.equal(eta().textContent, "+ Set leave time");
  const latest = { ...saved, revision: 4, ch: 14 };
  socket(latest);
  socket({ ...state, revision: 3 });
  assert.equal(eta().textContent, "+ Set leave time");
  requests[1].reject(new Error("ETA denied"));
  await clearing;
  assert.equal(current.state, latest);
  assert.equal(eta().textContent, expectedPill(now + 29 * 60000, "29m"));
  assert.deepEqual(api.notices, ["ETA denied"]);
});

for (const replace of [false, true]) {
  test(`instant ${replace ? "waiter replacement" : "seat swap"} rolls back, then survives an echo and a late POST`, async t => {
    const { api, current, requests, state, now, view, replaceWaiter, click, socket, seats, waiters } = pendingRoom(t);
    const move = () => {
      if (replace) {
        const row = view.querySelector(".wait");
        row.onclick({ target: row });
        replaceWaiter("Oak", "Bot");
      } else {
        view.querySelector(".spot").ondragstart({ dataTransfer: { setData() {} } });
        descendants(view, ".spot-group")[1].ondrop({ preventDefault() {} });
      }
    };
    const expected = replace ? ["Pine", "Leaf"] : ["Oak", "Pine"];
    move();
    assert.equal(requests[0].body.action, "seat_move");
    assert.deepEqual(seats(), expected);
    assert.deepEqual(waiters(), replace ? [[], []] : [["Leaf"], []]);
    assert.equal(current.state.spots[1].seatedAt, replace ? now : state.spots[0].seatedAt);
    assert.equal(current.state.spots[0].leavingAt, replace ? undefined : state.spots[1].leavingAt);
    assert.equal(current.state.spots[0].note, "Rec Lvl 60++");
    assert.equal(state.spots[1].occupant.ign, "Oak");
    requests[0].reject(new Error("Move failed"));
    await settle();
    assert.equal(current.state, state);
    assert.deepEqual(seats(), ["Pine", "Oak"]);
    assert.deepEqual(waiters(), [["Leaf"], []]);
    assert.deepEqual(api.notices, ["Move failed"]);
    move();
    const echo = { ...structuredClone(current.state), revision: 2 };
    socket(echo);
    assert.deepEqual(seats(), expected);
    const latest = { ...echo, revision: 3, ch: 11 };
    socket(latest);
    requests[1].resolve({ state: echo });
    await settle();
    assert.equal(current.state, latest);
    assert.deepEqual(seats(), expected);
    assert.deepEqual(waiters(), replace ? [[], []] : [["Leaf"], []]);
  });
}

test("removing a seated player from a waitlist row preserves their seat and ETA", async t => {
  const { state, now, current, view, dialog, requests, socket, submit } = pendingRoom(t);
  const oak = state.spots[1].occupant;
  socket({ ...state, revision: 2, queue: [{ user: oak, preferredSpots: [0], joinedAt: now - 1000 }] });
  const remove = descendants(view.querySelector(".wait"), "button").find(b => b.title === "Remove from waitlist");
  remove.onclick();
  assert.match(dialog.querySelector("p").children[0], /Oak from the waitlist.*keep their current spot/);
  const saving = submit();
  const { actor, ...fields } = requests[0].body;
  assert.deepEqual(fields, { action: "remove", targetUserId: oak.id, scope: "queue" });
  assert.equal(current.state.queue.length, 0);
  assert.deepEqual({ ...current.state.spots[1] }, state.spots[1]);
  requests[0].resolve({ state: { ...state, revision: 3, queue: [] }, canManage: true });
  await saving;
  assert.equal(current.state.spots[1], state.spots[1]);
  assert.equal(current.state.queue.length, 0);
});

for (const name of ["Pine", "Leaf"]) {
  test(`confirmed removal of ${name} updates the roster and minimap immediately and rolls back on rejection`, async t => {
    const { api, current, requests, state, view, submit, seats, waiters } = pendingRoom(t);
    const remove = () => {
      descendants(view, "button").find(b => b["aria-label"]?.startsWith("Remove ") && b["aria-label"].endsWith(" · " + name)).onclick();
      return submit();
    };
    const saving = remove();
    assert.equal(requests[0].body.action, "remove");
    assert.equal(seats().includes(name), false);
    assert.equal(waiters().flat().includes(name), false);
    assert.ok(descendants(view, ".pin").every(pin => !pin["aria-label"].includes(name)));
    requests[0].reject(new Error("Cannot remove"));
    await saving;
    assert.equal(current.state, state);
    assert.deepEqual(seats(), ["Pine", "Oak"]);
    assert.deepEqual(waiters(), [["Leaf"], []]);
    assert.deepEqual(api.notices, ["Cannot remove"]);
    const retry = remove();
    const reply = { ...structuredClone(current.state), revision: 2 };
    requests[1].resolve({ state: reply, canManage: true });
    await retry;
    assert.equal(current.state, reply);
    assert.equal([...seats(), ...waiters().flat()].includes(name), false);
  });
}

test("rapid preferences filter the roster instantly and a rejected last choice restores the confirmed one", async t => {
  const { api, current, requests, state, view, socket, waiters } = pendingRoom(t);
  const prefs = () => descendants(view.querySelector(".quick"), ".pref");
  prefs()[2].onclick();
  assert.deepEqual(waiters(), [["Leaf"], ["Leaf"]]);
  assert.deepEqual([...current.state.queue[0].preferredSpots], []);
  assert.deepEqual(prefs().map(p => p["aria-pressed"]), [true, false, false]);
  assert.deepEqual(state.queue[0].preferredSpots, [0]);
  assert.equal(requests[0].body.action, "set_pref");
  prefs()[0].onclick();
  prefs()[2].onclick();
  assert.deepEqual(waiters(), [[], ["Leaf"]]);
  assert.equal(requests.length, 1);
  const saved = { ...state, revision: 2, queue: [{ user }] };
  socket(saved);
  assert.deepEqual(waiters(), [[], ["Leaf"]]);
  requests[0].resolve({ state: saved, canManage: true });
  await settle();
  assert.equal(requests.length, 2);
  assert.deepEqual([...requests[1].body.preferredSpots], [1]);
  assert.deepEqual(prefs().map(p => p["aria-pressed"]), [false, false, true]);
  requests[1].reject(new Error("Cannot change preferences"));
  await settle();
  assert.equal(current.state, saved);
  assert.deepEqual(waiters(), [["Leaf"], ["Leaf"]]);
  assert.deepEqual(prefs().map(p => p["aria-pressed"]), [true, false, false]);
  assert.deepEqual(api.notices, ["Cannot change preferences"]);
});

test("a second socket edit supersedes a confirmed ETA even while the original POST is outstanding", async t => {
  const { current, requests, state, now, cards, click, socket } = pendingRoom(t);
  const eta = () => cards()[0].querySelector(".eta-btn");
  eta().onclick();
  const saving = click("45m");
  const echo = { ...state, revision: 2, spots: [{ ...state.spots[0], leavingAt: now + 2700000 }, state.spots[1]] };
  socket(echo);
  assert.equal(eta().textContent, expectedPill(now + 45 * 60000, "45m"));
  const latest = { ...state, revision: 3 };
  socket(latest);
  assert.equal(eta().textContent, "+ Set leave time");
  requests[0].resolve({ state: echo, canManage: false });
  await saving;
  assert.equal(current.state, latest);
  assert.equal(current.canManage, true);
  assert.equal(eta().textContent, "+ Set leave time");
});

test("Discord seat swaps and ETAs preview immediately and discard edits for a stale occupant", async t => {
  const { current, requests, view, cards, replaceWaiter, click, seats, socket, now, api } = pendingRoom(t, "discord");
  cards()[0].ondragstart({ dataTransfer: { setData() {} } });
  descendants(view, ".spot-group")[1].ondrop({ preventDefault() {} });
  assert.deepEqual(seats(), ["Oak", "Pine"]);
  assert.equal(requests[0].body.action, "seat_move");
  assert.equal(requests[0].token, "original");
  const swapped = { ...structuredClone(current.state), revision: 2 };
  cards()[1].querySelector(".eta-btn").onclick();
  const saving = click("30m");
  assert.equal(current.state.spots[1].leavingAt, now + 1800000);
  assert.equal(requests.length, 1);
  socket(swapped);
  requests[0].resolve({ state: swapped, canManage: true });
  await settle();
  assert.equal(requests[1].body.action, "set_eta");
  assert.equal(requests[1].body.expectedOccupantId, "pine");
  assert.equal(requests[1].token, "original");
  const row = view.querySelector(".wait");
  row.onclick({ target: row });
  replaceWaiter("Pine", "Bot");
  assert.deepEqual(seats(), ["Oak", "Leaf"]);
  socket({ ...swapped, revision: 3, spots: [swapped.spots[0],
    { index: 1, label: "Bot", occupant: { id: "ash", ign: "Ash" } }] });
  assert.deepEqual(seats(), ["Oak", "Ash"]);
  assert.equal(current.state.spots[1].leavingAt, undefined);
  requests[1].resolve({ state: swapped, canManage: true });
  await saving;
  assert.equal(requests.length, 2);
  assert.deepEqual(api.notices, ["The room changed. Check the roster and try again."]);
});

test("a verified Discord manager can preview a swap and channel edit without a participant session", async t => {
  const { api, current, requests, view, cards, seats, channel } = pendingRoom(t, "discord");
  current.userId = current.token = null;
  await api.adopt({ ...leaf, verified: true, verifiedToken: "proof" });
  cards()[0].ondragstart({ dataTransfer: { setData() {} } });
  descendants(view, ".spot-group")[1].ondrop({ preventDefault() {} });
  const swapped = { ...current.state, revision: 2 };
  const saving = channel(17);
  assert.deepEqual(seats(), ["Oak", "Pine"]);
  assert.equal(current.state.ch, 17);
  assert.equal(requests.length, 1);
  requests[0].resolve({ state: swapped, canManage: true });
  await settle();
  assert.deepEqual(requests.map(r => [r.body.action, r.token, r.verified]),
    [["seat_move", null, "proof"], ["edit_ch", null, "proof"]]);
  requests[1].resolve({ state: { ...swapped, revision: 3, ch: 17 }, canManage: true });
  await saving;
  assert.equal(current.canManage, true);
  assert.equal(current.userId, null);
  assert.equal(current.token, null);
});

test("Move separates queueing with the current seat from giving it up", async t => {
  const { cards, click, dialog, current, requests, seats } = pendingRoom(t);
  const top = cards()[0];
  top.onclick({ target: top });
  assert.equal(dialog.querySelector(".move-heading").querySelector(".pill").children[0], "1 · Top");
  assert.equal(dialog.querySelector(".move-detail").children[0], "Give up Top");
  click("Keep seat & queue");
  const targets = dialog.querySelector(".queue-targets");
  assert.equal(targets["aria-label"], "Keep Top and queue for");
  const controls = descendants(targets, "button");
  assert.deepEqual(controls.map(b => b["aria-label"]), ["Queue for any other platform", "Queue for Bot"]);
  controls[1].onclick();
  const { action, targetUserId, preferredSpots, keepSeat } = requests[0].body;
  assert.deepEqual([action, targetUserId, [...preferredSpots], keepSeat], ["move_to_queue", "pine", [1], true]);
  assert.deepEqual(seats(), ["Pine", "Oak"]);
  requests[0].resolve({ state: { ...current.state, revision: 2 }, canManage: true });
  await current.editDrain;
});

test("a seated replacement requires confirmation and sends both expected seats", async t => {
  const { cards, click, dialog, submit, requests, state, seats } = pendingRoom(t);
  const top = cards()[0];
  top.onclick({ target: top });
  const controls = descendants(dialog, "button");
  assert.ok(controls.some(b => b["aria-label"] === "Swap with Oak on Bot"));
  assert.ok(controls.some(b => b["aria-label"] === "Replace Oak on Bot"));
  click("Replace");
  assert.equal(requests.length, 0);
  assert.match(dialog.querySelector("p").children[0], /Pine moves from Top to Bot\. Oak leaves the party\. Top opens up/);
  const pending = submit();
  const { action, targetUserId, spotIndex, expectedFromSpot, expectedOccupantId } = requests[0].body;
  assert.deepEqual([action, targetUserId, spotIndex, expectedFromSpot, expectedOccupantId], ["seat_replace", "pine", 1, 0, "oak"]);
  requests[0].resolve({ state: { ...state, revision: 2, spots: [
    { ...state.spots[0], occupant: null }, { ...state.spots[1], occupant: state.spots[0].occupant },
  ] }, canManage: true });
  await pending;
  assert.deepEqual(seats(), [undefined, "Pine"]);
});

test("a full roster accepts a new IGN on the selected seat without an intermediate removal", async t => {
  const { cards, click, dialog, submit, requests, state, seats } = pendingRoom(t);
  const top = cards()[0];
  top.onclick({ target: top });
  click("Replace Pine with a new player");
  assert.equal(dialog.querySelector("h2").children[0], "Replace Pine");
  assert.equal(descendants(dialog, "select").length, 1);
  assert.match(dialog.querySelector("p").children[0], /takes Top/);
  dialog.querySelector("input").value = "fresh";
  dialog.querySelector("select").value = "90";
  dialog.querySelector("form").isConnected = true;
  const saving = submit();
  requests[0].resolve({ character: { ign: "Fresh", level: 63, photoUrl: null } });
  await settle();
  const { action, spotIndex, guest, trainMinutes, expectedOccupantId } = requests[1].body;
  assert.deepEqual([action, spotIndex, guest.ign, guest.level, trainMinutes, expectedOccupantId],
    ["replace_guest", 0, "Fresh", 63, 90, "pine"]);
  assert.deepEqual(seats(), ["Pine", "Oak"]);
  requests[1].reject(new Error("Already queued"));
  await saving;
  assert.equal(requests.length, 2);
  assert.deepEqual(seats(), ["Pine", "Oak"]);
  assert.equal(dialog.querySelector(".error").textContent, "Already queued");
  assert.equal(state.spots[0].occupant.id, "pine");
});

test("failed lookup needs explicit consent to replace with a typed IGN", async t => {
  const { cards, click, dialog, submit, requests, state, seats } = pendingRoom(t);
  const top = cards()[0];
  top.onclick({ target: top });
  click("Replace Pine with a new player");
  dialog.querySelector("input").value = "Fresh";
  dialog.querySelector("form").isConnected = true;
  const saving = submit();
  requests[0].reject(new Error("Offline"));
  await saving;
  assert.equal(requests.length, 1);
  assert.deepEqual(seats(), ["Pine", "Oak"]);
  assert.equal(dialog.querySelector("h2").children[0], "Replace with Fresh");
  const confirmed = submit();
  assert.equal(requests[1].body.action, "replace_guest");
  assert.equal(requests[1].body.guest.ign, "Fresh");
  requests[1].resolve({ state: { ...state, revision: 2, spots: [
    { ...state.spots[0], occupant: { id: "guest_fresh", ign: "Fresh" } }, state.spots[1],
  ] }, canManage: true });
  await confirmed;
  assert.deepEqual(seats(), ["Fresh", "Oak"]);
});

test("a roster change during new IGN lookup stops the replacement", async t => {
  const { cards, click, dialog, submit, requests, state, socket, seats } = pendingRoom(t);
  const top = cards()[0];
  top.onclick({ target: top });
  click("Replace Pine with a new player");
  dialog.querySelector("input").value = "Fresh";
  dialog.querySelector("form").isConnected = true;
  const saving = submit();
  socket({ ...state, revision: 2, spots: [{ ...state.spots[0], occupant: { id: "ash", ign: "Ash" } }, state.spots[1]] });
  requests[0].resolve({ character: { ign: "Fresh" } });
  await saving;
  assert.equal(requests.length, 1);
  assert.deepEqual(seats(), ["Ash", "Oak"]);
  assert.match(dialog.querySelector(".error").textContent, /room changed/);
});

test("replacement confirmation refuses a new occupant from a live update", async t => {
  const { cards, click, dialog, submit, requests, state, socket } = pendingRoom(t, "discord");
  const top = cards()[0];
  top.onclick({ target: top });
  click("Replace");
  socket({ ...state, revision: 2, spots: [state.spots[0], { ...state.spots[1], occupant: { id: "ash", ign: "Ash" } }] });
  await submit();
  assert.equal(requests.length, 0);
  assert.match(dialog.querySelector(".error").textContent, /room changed/);
});

test("a queued replacement never displaces an unexpected player when a preceding swap fails", async t => {
  const { api, requests, view, replaceWaiter, click, seats, waiters } = pendingRoom(t);
  view.querySelector(".spot").ondragstart({ dataTransfer: { setData() {} } });
  descendants(view, ".spot-group")[1].ondrop({ preventDefault() {} });
  const row = view.querySelector(".wait");
  row.onclick({ target: row });
  replaceWaiter("Pine", "Bot");
  assert.deepEqual(seats(), ["Oak", "Leaf"]);
  requests[0].reject(new Error("Swap failed"));
  await settle();
  assert.deepEqual(api.notices, ["Swap failed"]);
  assert.equal(requests.length, 1);
  assert.deepEqual(seats(), ["Pine", "Oak"]);
  assert.deepEqual(waiters(), [["Leaf"], []]);
});

test("a Place dialog opened before a swap rolls back cannot evict the restored occupant", async t => {
  const { api, requests, view, replaceWaiter, dialog, seats, waiters } = pendingRoom(t);
  view.querySelector(".spot").ondragstart({ dataTransfer: { setData() {} } });
  descendants(view, ".spot-group")[1].ondrop({ preventDefault() {} });
  const row = view.querySelector(".wait");
  row.onclick({ target: row });
  requests[0].reject(new Error("Swap failed"));
  await settle();
  replaceWaiter("Pine", "Bot");
  assert.deepEqual(seats(), ["Pine", "Oak"]);
  assert.deepEqual(waiters(), [["Leaf"], []]);
  assert.equal(requests.length, 1);
  assert.match(dialog.querySelector(".error").textContent, /room changed/);
});

test("a stale Move dialog cannot turn a swap into a replacement after seating rolls back", async t => {
  const { api, requests, view, replaceWaiter, click, cards, seats, waiters } = pendingRoom(t);
  const row = view.querySelector(".wait");
  row.onclick({ target: row });
  replaceWaiter("Pine", "Top");
  assert.deepEqual(seats(), ["Leaf", "Oak"]);
  const top = cards()[0];
  top.onclick({ target: top });
  requests[0].reject(new Error("Seat failed"));
  await settle();
  click("Swap");
  assert.equal(requests.length, 1);
  assert.deepEqual(seats(), ["Pine", "Oak"]);
  assert.deepEqual(waiters(), [["Leaf"], []]);
  assert.equal(api.notices.at(-1), "The room changed. Check the roster and try again.");
});

test("independent edit failures in the same batch each report their server error", async t => {
  const { api, requests, remove, channel } = pendingRoom(t);
  remove("Oak");
  const saving = channel(17);
  requests[0].reject(new Error("Removal denied"));
  await settle();
  assert.equal(requests[1].body.action, "edit_ch");
  requests[1].reject(new Error("Channel unavailable"));
  await saving;
  assert.deepEqual(api.notices, ["Removal denied", "Channel unavailable"]);
});

test("a Seat control held through a live update cannot replace the occupant of a formerly open spot", async t => {
  const { api, state, current, requests, view, socket } = pendingRoom(t);
  socket({ ...state, revision: 2, spots: [{ index: 0, label: "Top" }, state.spots[1]] });
  const seat = descendants(view, "button").find(b => b["aria-label"] === "Seat Leaf at Top");
  current.press = 1;
  socket({ ...state, revision: 3 });
  current.press = null;
  seat.onclick();
  assert.equal(current.state.spots[0].occupant.ign, "Pine");
  assert.equal(requests.length, 0);
  assert.deepEqual(api.notices, ["The room changed. Check the roster and try again."]);
});

test("accepted edits finish after leaving, without redrawing the lobby or modifying a reopened room", async t => {
  const { api, current, requests, view, channel, remove, state } = pendingRoom(t);
  channel(17);
  remove("Oak");
  channel(21);
  const waiting = api.action(current, "pass_leader", { targetUserId: "pine" });
  api.switchRoom(null);
  view.replaceChildren("Lobby");
  const first = { ...state, ch: 17, revision: 2 };
  requests[0].resolve({ state: first, canManage: true });
  await settle();
  assert.deepEqual(view.children, ["Lobby"]);
  assert.equal(requests[1].body.action, "remove");
  const reopened = { code: current.code, state, token: "fresh" };
  api.switchRoom(reopened);
  view.replaceChildren("New room");
  const second = { ...first, revision: 3, spots: [state.spots[0], { index: 1, label: "Bot" }] };
  requests[1].resolve({ state: second, canManage: true, sessionToken: "late" });
  await settle();
  assert.equal(requests[2].body.newCh, 21);
  assert.equal(requests[2].token, "original");
  requests[2].resolve({ state: { ...second, revision: 4, ch: 21 }, canManage: true });
  await waiting;
  assert.deepEqual(requests.map(r => r.body.action), ["edit_ch", "remove", "edit_ch"]);
  assert.equal(current.pendingEdits.length, 0);
  assert.equal(current.serverState.ch, 21);
  assert.deepEqual(view.children, ["New room"]);
  assert.equal(reopened.token, "fresh");
  assert.equal(reopened.state, state);
  assert.equal(api.storage.has("ml_recent_rooms"), false);
});

test("a note queued behind a channel edit saves the latest pin coordinates", async t => {
  const { api, current, requests, state, channel, view } = pendingRoom(t);
  channel(11);
  api.editSpots(current, spots => { spots[0].note = "Updated"; });
  assert.equal(requests.length, 1);
  const editor = view.querySelector(".map-card");
  const saved = { ...state, revision: 2, ch: 11, spots: [{ ...state.spots[0], x: .61, y: .42 }, state.spots[1]] };
  requests[0].resolve({ state: saved, canManage: true });
  await settle();
  assert.equal(view.querySelector(".map-card"), editor);
  assert.equal(requests[1].body.action, "edit_spots");
  assert.deepEqual({ ...requests[1].body.spots[0] }, { label: "Top", x: .61, y: .42, note: "Updated" });
  requests[1].resolve({ state: saved, canManage: true });
  await settle();
  assert.equal(current.savingSpots, false);
});

test("Offer waits for the queued removal to free the requested platform", async t => {
  const { requests, view, state, channel, remove } = pendingRoom(t);
  channel(11);
  remove("Pine");
  descendants(view, "button").find(b => b["aria-label"] === "Offer Top to Leaf").onclick();
  assert.equal(requests.length, 1);
  const saved = { ...state, revision: 2, ch: 11 };
  requests[0].resolve({ state: saved, canManage: true });
  await settle();
  assert.deepEqual(requests.map(r => r.body.action), ["edit_ch", "remove"]);
  const free = { ...saved, revision: 3, spots: [{ index: 0, label: "Top" }, state.spots[1]] };
  requests[1].resolve({ state: free, canManage: true });
  await settle();
  assert.equal(requests[2].body.action, "fill");
  assert.equal(requests[2].body.spotIndex, 0);
  requests[2].resolve({ state: free, canManage: true });
  await settle();
});

for (const status of [404, 410, 401, 403]) {
  test(`terminal ${status} clears queued writes and blocks a waiting leadership transfer`, async t => {
    const { api, requests, state, current, seats, remove, channel } = pendingRoom(t);
    remove("Oak");
    channel(31);
    const waiting = api.action(current, "pass_leader", { targetUserId: "pine" });
    const error = Object.assign(new Error("Room unavailable"), { status });
    if (status === 401 || status === 403) error.canManage = false;
    requests[0].reject(error);
    await waiting;
    assert.equal(requests.length, 1);
    assert.equal(current.pendingEdits.length, 0);
    assert.equal(current.state, state);
    assert.deepEqual(seats(), ["Pine", "Oak"]);
    assert.deepEqual(api.notices, ["Room unavailable"]);
    if (status === 401 || status === 403) assert.equal(current.canManage, false);
  });
}

for (const status of [404, 410]) {
  test(`a late ${status} cannot erase credentials for a reopened room with the same code`, async t => {
    const { api, current, requests, channel, state } = pendingRoom(t);
    channel(17);
    channel(23);
    api.switchRoom({ code: current.code, state, token: "fresh" });
    api.storage.set("ml_room_session_party", "fresh");
    api.session.set("ml_queue_token_party", "fresh tab");
    requests[0].reject(Object.assign(new Error("Gone"), { status }));
    await current.editDrain;
    assert.equal(requests.length, 1);
    assert.equal(api.storage.get("ml_room_session_party"), "fresh");
    assert.equal(api.session.get("ml_queue_token_party"), "fresh tab");
    assert.deepEqual(api.notices, []);
  });
}

test("a profile switch immediately removes previews and prevents unsent edits using the new identity", async t => {
  const { api, current, requests, state, remove, seats, channel } = pendingRoom(t);
  remove("Oak");
  channel(23);
  api.setProfile(leaf);
  assert.deepEqual(seats(), ["Pine", "Oak"]);
  assert.equal(current.state.ch, 5);
  requests[1].resolve({ state, canManage: true });
  requests[0].reject(new Error("Removal denied"));
  await current.editDrain;
  assert.deepEqual(requests.map(r => r.body?.action), ["remove", undefined]);
  assert.deepEqual(api.notices, ["Removal denied"]);
});

test("reloading the same character by IGN and world preserves queued edits", async t => {
  const { api, current, requests, state, remove, seats, channel } = pendingRoom(t);
  await api.adopt(leaf);
  channel(12);
  remove("Oak");
  api.setProfile({ ...leaf, ign: "LEAF" });
  assert.deepEqual(seats(), ["Pine", undefined]);
  requests[1].resolve({ state, canManage: true });
  requests[0].resolve({ state: { ...state, revision: 2, ch: 12 }, canManage: true });
  await settle();
  const removal = requests.find(r => r.body?.action === "remove");
  assert.ok(removal);
  removal.resolve({ state: { ...current.state, revision: 3 }, canManage: true });
  await current.editDrain;
  assert.deepEqual(seats(), ["Pine", undefined]);
  assert.deepEqual(api.notices, []);
});

for (const source of ["permission refresh", "earlier action"]) {
  test(`a 403 from a ${source} immediately removes manager previews`, async t => {
    const { api, current, requests, state, remove, seats, channel } = pendingRoom(t);
    const check = source === "permission refresh" ? api.refreshPermissions(current)
      : assert.rejects(api.action(current, "pass_leader", { targetUserId: "pine" }), /Revoked/);
    remove("Oak");
    channel(12);
    requests[0].reject(Object.assign(new Error("Revoked"), { status: 403, canManage: false }));
    await check;
    assert.equal(current.canManage, false);
    assert.equal(current.state.ch, 5);
    assert.deepEqual(seats(), ["Pine", "Oak"]);
    assert.equal(current.pendingEdits.length, 0);
    requests[1].resolve({ state, canManage: true });
    await current.editDrain;
    assert.equal(current.canManage, false);
    assert.equal(requests.length, 2);
  });
}

test("an Any preference echo does not mask a later socket preference while the POST is pending", async t => {
  const { current, state, view, socket, waiters, requests } = pendingRoom(t);
  descendants(view.querySelector(".quick"), ".pref")[2].onclick();
  const any = { ...state, revision: 2, queue: [{ user }] };
  socket(any);
  socket({ ...state, revision: 3 });
  assert.deepEqual(waiters(), [["Leaf"], []]);
  requests[0].resolve({ state: any, canManage: true });
  await current.editDrain;
  assert.deepEqual(waiters(), [["Leaf"], []]);
});

for (const anyOtherSpot of [false, true]) {
  test(`moving an existing waiter off their seat preserves rank and join time, any other: ${anyOtherSpot}`, async t => {
    const { current, state, now, requests, socket, cards, click } = pendingRoom(t);
    const oak = state.spots[1].occupant;
    const joinedAt = now - 50000;
    const entry = { user: oak, joinedAt, preferredSpots: [0], anyOtherSpot };
    socket({ ...state, revision: 2, queue: [entry, ...state.queue] });
    const card = cards()[1];
    card.onclick({ target: card });
    click("Move to waitlist");
    const expected = anyOtherSpot ? undefined : [0];
    assert.equal(requests[0].body.action, "move_to_queue");
    assert.deepEqual(requests[0].body.preferredSpots, expected);
    assert.equal(current.state.spots[1].occupant, null);
    assert.equal(current.state.queue.length, 2);
    assert.equal(current.state.queue[0].user, oak);
    assert.equal(current.state.queue[0].joinedAt, joinedAt);
    assert.deepEqual(current.state.queue[0].preferredSpots, expected);
    assert.ok(!current.state.queue[0].anyOtherSpot);
    assert.deepEqual(entry.preferredSpots, [0]);
    requests[0].resolve({ state: { ...current.state, revision: 3 }, canManage: true });
    await current.editDrain;
    assert.equal(current.state.queue[0].joinedAt, joinedAt);
  });
}

test("a waitlist move and channel edit render together, then reconcile independently in click order", async t => {
  const { current, requests, dialog, view, submit, cards, click, seats, waiters } = pendingRoom(t);
  const card = cards()[0];
  card.onclick({ target: card });
  click("Move to waitlist");
  assert.equal(requests[0].body.action, "move_to_queue");
  assert.deepEqual(seats(), [undefined, "Oak"]);
  assert.deepEqual(waiters(), [["Leaf", "Pine"], ["Pine"]]);
  descendants(view, "button").find(b => b.children.includes("Edit Channel")).onclick();
  dialog.querySelector("input").value = "24";
  submit();
  const channel = () => view.querySelector(".title").querySelector(".meta").children[0];
  assert.equal(channel(), "Ch. 24 · Windia");
  assert.equal(requests.length, 1);
  requests[0].reject(new Error("Waitlist full"));
  await settle();
  assert.deepEqual(seats(), ["Pine", "Oak"]);
  assert.deepEqual(waiters(), [["Leaf"], []]);
  assert.equal(requests[1].body.action, "edit_ch");
  assert.equal(channel(), "Ch. 24 · Windia");
  requests[1].resolve({ state: { ...current.serverState, revision: 2, ch: 24 }, canManage: true });
  await settle();
  assert.equal(current.state, current.serverState);
  assert.equal(channel(), "Ch. 24 · Windia");
});

function etaRoom(t, overrides = {}) {
  mockDocument(t);
  const dialog = Object.assign(document.createElement("dialog"), {
    showModal() { this.open = true; }, close() { this.open = false; }, querySelector() { return null; },
  });
  document.getElementById = () => dialog;
  const now = Date.now();
  const spots = [
    { index: 0, label: "Top", occupant: { id: "fern", ign: "Fern" }, seatedAt: now - 840000, leavingAt: now + 660000 },
    { index: 1, label: "Mid", occupant: user, seatedAt: now, leavingAt: null },
    { index: 2, label: "Lower" },
    { index: 3, label: "Bot", pendingOffer: { user: { id: "pine", ign: "Pine" }, expiresAt: now + 5000 } },
  ];
  const current = { code: "party", userId: user.id, token: "session", canManage: false, selected: [],
    state: { source: "web", status: "active", revision: 1, world: "Windia", spots, queue: [] }, ...overrides };
  const calls = [];
  const clock = { time: now, now() { return this.time; } };
  const api = liveRoom(current, async (path, { action, spotIndex, minutes, expectedOccupantId }, token, signal, verified) => {
    calls.push({ path, action, spotIndex, minutes, expectedOccupantId, token, verified });
    return { state: current.state };
  }, { Date: class extends Date { static now() { return clock.time; } }, ResizeObserver: class { observe() {} disconnect() {} } });
  const cards = () => descendants(api.roomRoster(current), ".spot");
  return { current, spots, calls, dialog, api, cards, now, clock };
}

test("the ETA control follows the player before seated time, including when unset and on narrow rows", t => {
  const { cards, dialog, spots, now } = etaRoom(t, { canManage: true });
  for (const [i, card] of cards().slice(0, 2).entries()) {
    const [player, times] = card.querySelector(".seat-info").children;
    assert.equal(player.className, "player");
    const [eta, duration] = times.children;
    assert.equal(eta, card.querySelector(".eta-btn"));
    assert.equal(duration.dataset.since, spots[i].seatedAt);
    assert.equal(eta.dataset.leaving, spots[i].leavingAt ?? undefined);
    assert.equal(eta.textContent, i ? "+ Set leave time" : expectedPill(now + 660000, "11m"));
    eta.onclick();
    assert.equal(dialog.open, true);
    assert.ok(descendants(dialog, ".modal-title")[0].children.includes(`Set leave time · ${spots[i].label}`));
    dialog.close();
  }
  const css = readFileSync(new URL("../public/queue.css", import.meta.url), "utf8");
  assert.match(css, /\.seat-info\s*\{[^}]*display: grid/);
  assert.match(css, /\.seat-times \.eta\s*\{[^}]*grid-area: 1 \/ 2 \/ 3 \/ 3/);
  assert.doesNotMatch(css, /\.seat-times \.eta\s*\{[^}]*justify-self: center/);
});

test("next opening breaks ties by platform index and ignores invalid ETAs", () => {
  const spot = { index: 0, occupant: user, leavingAt: 123 };
  const state = { status: "active", spots: [{ ...spot, index: 1 }, spot] };
  assert.deepEqual(nextOpeningSpot(state), { spot, leavingAt: 123 });
  for (const leavingAt of [null, Infinity, NaN, "123"]) {
    assert.equal(nextOpeningSpot({ ...state, spots: [{ ...spot, leavingAt }] }), null);
  }
  assert.equal(nextOpeningSpot({ ...state, spots: [] }), null);
});

test("full roster shows the earliest unoffered opening and clears it on redraw", t => {
  const { current, spots, api, now } = etaRoom(t);
  const offer = spots[3].pendingOffer;
  spots.length = 2;
  spots[1].leavingAt = now + 5 * 60000;
  const roster = api.roomRoster(current);
  const pill = roster.querySelector(".ml-next-opening");
  assert.deepEqual(roster.querySelector(".ml-count").children, ["2/2 filled"]);
  assert.equal(roster.querySelector("h3").children[2], pill);
  assert.equal(pill.textContent, "Next: Mid · ~5m");
  const time = viewerTime;
  assert.equal(pill.title, `Around ${time.format(spots[1].leavingAt)} · 2 · Mid`);
  const redraw = () => api.roomRoster(current, roster).querySelector(".ml-next-opening");
  spots[1].pendingOffer = offer;
  assert.equal(redraw().textContent, "Next: Top · ~11m");
  spots[0].pendingOffer = offer;
  assert.equal(redraw(), null);
  spots[0].pendingOffer = null;
  spots[1].occupant = null;
  assert.equal(redraw(), null);
  spots[1].occupant = user;
  current.state.status = "closed";
  assert.equal(redraw(), null);
});

test("next opening ticks through soon and due without a roster redraw", t => {
  const { current, spots, api, now, clock } = etaRoom(t);
  spots.length = 2;
  spots[0].leavingAt = now + 90 * 60000;
  const pill = api.roomRoster(current).querySelector(".ml-next-opening");
  assert.equal(pill.textContent, "Next: Top · ~1h 30m");
  document.querySelectorAll = selector => selector === "#queueHub [data-next-opening]" ? [pill] : [];
  for (const [minute, label, soon, due] of [
    [75, "~15m", false, false], [80, "~10m", true, false], [90, "due now", false, true],
    [95, "5m overdue", false, true],
  ]) {
    clock.time = now + minute * 60000;
    api.updateTimers();
    assert.equal(pill.textContent, `${due ? "" : "Next: "}Top · ${label}`);
    assert.equal(pill.classList.has("eta-soon"), soon);
    assert.equal(pill.classList.has("eta-due"), due);
  }
  clock.time++;
  assert.equal(api.roomRoster(current).querySelector(".ml-next-opening").textContent, "Top · 5m overdue");
});

test("timer ticks update seated titles and leaving urgency without rendering a new roster", t => {
  const { cards, api, now, clock } = etaRoom(t);
  const [card] = cards();
  const [time] = descendants(card, ".time");
  const [eta] = descendants(card, ".eta");
  assert.equal(time.title, `Seated at ${viewerTime.format(now - 840000)}`);
  assert.equal(eta.dataset.leaving, now + 660000);
  assert.equal(eta.textContent, expectedPill(now + 660000, "11m"));
  const start = { dataset: { availableAt: now + 11 * 60000 } };
  document.querySelectorAll = selector => ({
    "#queueHub [data-available-at]": [start],
    "#queueHub [data-since]": [time], "#queueHub [data-leaving]": [eta], "#queueHub [data-next-opening]": [],
  })[selector];
  for (const [minute, seated, label, soon, due] of [
    [1, "15m", expectedPill(now + 660000, "10m"), true, false],
    [11, "25m", `Due ${viewerTime.format(now + 660000)}\ndue now`, false, true],
    [17, "31m", `Due ${viewerTime.format(now + 660000)}\n6m over`, false, true],
    [0, "14m", expectedPill(now + 660000, "11m"), false, false],
  ]) {
    clock.time = now + minute * 60000;
    api.updateTimers();
    assert.equal(start.textContent === "Ready now", minute >= 11);
    assert.equal(time.textContent, `${seated} seated`);
    assert.equal(time.title, `Seated at ${viewerTime.format(now - 840000)}`);
    assert.equal(eta.textContent, label);
    assert.equal(eta.classList.has("eta-soon"), soon);
    assert.equal(eta.classList.has("eta-due"), due);
  }
});

test("room redraws keep keyboard focus on the same ETA button as its accessible countdown changes", t => {
  const { current, api, clock, now, spots } = etaRoom(t);
  const create = document.createElement;
  document.createElement = tag => Object.assign(create(tag), {
    closest(selector) { return selector === "[data-key]" && this.dataset.key ? this : null; },
    getAttribute(name) { return this[name]; },
  });
  const view = Object.assign(document.createElement("div"), {
    querySelector() { return null; },
    querySelectorAll(selector) { return selector.includes("button") ? descendants(this, "button") : []; },
  });
  document.getElementById = id => id === "queueView" ? view : null;
  document.querySelector = () => null;
  document.querySelectorAll = selector => selector.includes("[data-leaving]") ? descendants(view, ".eta-btn") : [];
  view.focus();
  api.tryRender(current);
  const trigger = () => descendants(view, ".eta-btn")[0];
  trigger().focus();
  assert.equal(trigger().dataset.key, "spot-eta-1");
  spots[1].leavingAt = now + 30 * 60000;
  for (const minutes of [30, 29]) {
    clock.time = now + (30 - minutes) * 60000;
    api.tryRender(current);
    assert.equal(document.activeElement, trigger());
    assert.equal(trigger().title, "Change or clear leave time for Mid");
    assert.equal(trigger()["aria-label"], `${expectedEta(spots[1].leavingAt, `${minutes}m`)} — change or clear leave time for Mid`);
  }
  clock.time = spots[1].leavingAt + 7 * 60000;
  api.updateTimers();
  assert.equal(trigger()["aria-label"], `Due ${viewerTime.format(spots[1].leavingAt)} · 7m over — change or clear leave time for Mid`);
  spots[1].leavingAt = null;
  api.tryRender(current);
  assert.equal(document.activeElement, trigger());
  assert.equal(trigger()["aria-label"], "Set leave time for Mid");
});

test("only seated owners and active managers get ETA buttons, never for open or offered spots", t => {
  const { current, cards } = etaRoom(t);
  const controls = () => cards().map(card => descendants(card, ".eta")[0]?.tag);
  assert.deepEqual(controls(), ["span", "button", undefined, undefined]);
  for (const userId of ["other", null]) {
    current.userId = userId;
    if (!userId) current.state.source = "discord";
    assert.deepEqual(controls(), ["span", undefined, undefined, undefined]);
    current.canManage = true;
    assert.deepEqual(controls(), ["button", "button", undefined, undefined]);
    current.canManage = false;
  }
  current.canManage = true;
  current.state.status = "closed";
  assert.deepEqual(controls(), ["span", undefined, undefined, undefined]);
});

test("seated non-leaders can set presets, validate custom minutes and clear their own ETA", async t => {
  const { cards, dialog, spots, now, calls } = etaRoom(t);
  const open = () => descendants(cards()[1], ".eta-btn")[0].onclick();
  const find = label => descendants(dialog, "button").find(b => b.children.includes(label));
  const [add] = descendants(cards()[1], ".eta-btn");
  assert.equal(add.type, "button");
  assert.equal(add.title, "Set leave time");
  assert.equal(add.textContent, "+ Set leave time");
  assert.equal(add["aria-label"], "Set leave time for Mid");
  for (const label of ["15m", "30m", "45m", "1h", "2h"]) {
    open();
    assert.equal(find("Clear time"), undefined);
    await find(label).onclick();
    assert.equal(dialog.open, false);
  }
  spots[1].leavingAt = now + 60000;
  for (const valid of ["1", "37", "720"]) {
    open();
    const [custom] = descendants(dialog, "input");
    assert.equal(custom.autocomplete, "off");
    assert.equal(custom["data-1p-ignore"], "true");
    assert.equal(custom["data-lpignore"], "true");
    const submit = () => descendants(dialog, "form")[0].onsubmit({ preventDefault() {} });
    const count = calls.length;
    for (const value of ["", "0", "721", "3.5"]) {
      custom.value = value;
      submit();
      assert.equal(calls.length, count);
      assert.equal(dialog.open, true);
    }
    custom.value = valid;
    await submit();
    assert.equal(dialog.open, false);
  }
  open();
  await find("Clear time").onclick();
  assert.deepEqual(calls, [15, 30, 45, 60, 120, 1, 37, 720, null].map(minutes => ({
    path: "/rooms/party/action", action: "set_eta", spotIndex: 1, minutes, expectedOccupantId: user.id,
    token: "session", verified: undefined,
  })));
});

test("verified managers edit any seat without moving or dragging its occupant", async t => {
  const { current, api, calls, cards, dialog, spots } = etaRoom(t, { userId: null, token: null, canManage: true });
  current.state.source = "discord";
  await api.adopt({ ...leaf, verified: true, verifiedToken: "pass" });
  const [card] = cards();
  const [eta] = descendants(card, ".eta-btn");
  eta.closest = selector => selector.includes("button") || selector.includes(".eta-btn") ? eta : null;
  card.onpointerdown({ target: eta });
  let cancelled = false;
  card.ondragstart({ target: card, preventDefault() { cancelled = true; } });
  assert.ok(cancelled);
  assert.equal(current.drag, undefined);
  eta.onclick();
  card.onclick({ target: eta });
  assert.deepEqual(descendants(dialog, "h2")[0].children, ["Set leave time · Top"]);
  assert.deepEqual(descendants(dialog, "strong")[0].children, ["Fern"]);
  const preset = () => descendants(dialog, "button").find(b => b.children.includes("30m")).onclick();
  await preset();
  assert.deepEqual(calls, [{ path: "/rooms/party/action", action: "set_eta", spotIndex: 0,
    minutes: 30, expectedOccupantId: "fern", token: null, verified: "pass" }]);
  eta.onclick();
  spots[0].occupant = user;
  await preset();
  assert.equal(calls.length, 1);
  assert.match(api.notices.at(-1), /spot or your access changed/);
});

async function openDiscordRoom(t, state, replies, token = null) {
  mockDocument(t);
  const dialog = Object.assign(document.createElement("dialog"), { open: true });
  document.getElementById = () => dialog;
  const current = { code: "party", selected: null, seenTurns: new Set() };
  const calls = [];
  const responses = [{ state, userId: token ? "p_discord" : null, canManage: false }, ...replies];
  const api = liveRoom(current, null, { AbortSignal, async fetch(url, { headers, body }) {
    calls.push({ path: new URL(url).pathname, headers, body: body && JSON.parse(body) });
    return Response.json({ ok: true, ...responses.shift() });
  } });
  api.setProfile({ ...leaf, verified: true, verifiedToken: "proof" });
  const data = await api.fetchRoom({ code: current.code, token });
  api.updateRoomSession(current, data, "open");
  api.applyState(current, data.state, data);
  return { api, current, calls, bar: () => api.quickBar(current),
    submit: () => dialog.querySelector("form").onsubmit({ preventDefault() {} }) };
}

function discordRoom(occupant) {
  return { roomId: "party", source: "discord", discordLinked: true, status: "active", world: "Windia",
    revision: 1, spots: [{ index: 0, label: "Top", occupant }, { index: 1, label: "Bot" }], queue: [] };
}

function pendingEntry(operation, get) {
  const current = { code: "party", selected: [], token: null };
  const pending = Promise.withResolvers();
  const api = liveRoom(current, (_, body, token) => body ? pending.promise : get(token));
  const player = { id: "p_leaf", ign: "Leaf", verified: true };
  const joined = { ...discordRoom(), revision: 2, queue: [{ user: player }] };
  api.applyState(current, discordRoom(), { canManage: false });
  const saving = api.action(current, operation);
  const finish = (state = joined) => {
    pending.resolve({ state, userId: player.id, sessionToken: "late", canManage: false });
    return saving;
  };
  return { api, current, joined, finish };
}

for (const operation of ["join", "adopt_guest"]) {
  test(`late ${operation} saves a session after returning to Lobby unless dismissed or replaced`, async t => {
    mockDocument(t);
    const list = document.createElement("div");
    list.querySelectorAll = selector => descendants(list, selector);
    document.getElementById = id => id === "recentClosedQueues" ? null : list;
    for (const outcome of ["saved", "dismissed", "replaced"]) {
      const { api, current, finish } = pendingEntry(operation);
      api.switchRoom(null);
      if (outcome === "dismissed") {
        api.renderListings();
        list.children[0].children[1].onclick();
      } else if (outcome === "replaced") {
        api.updateRoomSession({ code: "party" }, { sessionToken: "newer" }, "join");
      }
      await finish();
      const saved = api.storage.get("ml_room_session_party");
      if (outcome === "dismissed") {
        assert.equal(saved, undefined);
        assert.deepEqual(JSON.parse(api.storage.get("ml_recent_rooms")), []);
      } else assert.equal(JSON.parse(saved).token, outcome === "saved" ? "late" : "newer");
      assert.equal(current.renders, 1);
    }
  });

  test(`late ${operation} attaches to the same reopened room only if it still needs a session`, async t => {
    mockDocument(t);
    document.getElementById = () => document.createElement("dialog");
    for (const token of [null, "personal"]) {
      const { api, current, joined, finish } = pendingEntry(operation);
      api.switchRoom(null);
      const reopened = { code: current.code, selected: [], token, userId: token && "discord", isMod: true };
      api.switchRoom(reopened);
      const latest = { ...joined, revision: 3, ch: 9 };
      api.applyState(reopened, latest, { canManage: true });
      await finish();
      assert.equal(reopened.state, latest);
      assert.equal(reopened.token, token || "late");
      assert.equal(reopened.userId, token ? "discord" : "p_leaf");
      assert.equal(reopened.isMod, Boolean(token));
      assert.equal(reopened.canManage, Boolean(token));
      assert.equal(reopened.renders, token ? 1 : 2);
      assert.equal(current.renders, 1);
      if (!token) {
        assert.equal(JSON.parse(api.storage.get("ml_room_session_party")).token, "late");
        assert.ok(api.quickBar(reopened).children.at(-1).children.includes("Leave"));
      }
    }
  });

  test(`active ${operation} keeps a newer cross-tab session and never restores a closed room`, async t => {
    mockDocument(t);
    document.getElementById = () => ({ querySelector() {}, close() {} });
    const { api, current, finish } = pendingEntry(operation);
    api.updateRoomSession({ code: "party" }, { sessionToken: "newer" }, "join");
    await finish();
    assert.equal(current.token, "late");
    assert.equal(JSON.parse(api.storage.get("ml_room_session_party")).token, "newer");

    for (const closedBy of ["socket", "response"]) {
      const { api, current, joined, finish } = pendingEntry(operation);
      const closed = { ...joined, revision: 3, status: "closed" };
      if (closedBy === "socket") api.applyState(current, closed);
      await finish(closedBy === "response" ? closed : joined);
      assert.equal(current.state, closed);
      assert.equal(current.token, null);
      assert.equal(current.userId, undefined);
      assert.equal(api.storage.has("ml_room_session_party"), false);
      assert.deepEqual(JSON.parse(api.storage.get("ml_recent_rooms")), []);
    }
  });
}

test("a room reopening mid-join rechecks a session saved during its unsigned GET", async t => {
  mockDocument(t);
  document.getElementById = () => document.createElement("dialog");
  const opening = Promise.withResolvers();
  const tokens = [];
  const { api, joined, finish } = pendingEntry("join", token => {
    tokens.push(token);
    return token ? { userId: "p_leaf", state: joined } : opening.promise;
  });
  api.switchRoom({ code: "party", token: null });
  const loading = api.fetchRoom({ code: "party" });
  await finish();
  opening.resolve({ state: joined });
  const data = await loading;
  assert.deepEqual(tokens, [null, "late"]);
  assert.equal(data.roomToken, "late");
  assert.equal(data.userId, "p_leaf");
  assert.equal(api.session.has("ml_queue_token_party"), false);
});

test("a Discord room code lets a Web player join, save preferences, receive a turn and leave", async t => {
  const state = discordRoom();
  const player = { id: "p_leaf", ign: "Leaf", verified: true };
  const joined = { ...state, revision: 2, queue: [{ user: player, preferredSpots: [0] }] };
  const any = { ...state, revision: 3, queue: [{ user: player }] };
  const left = { ...state, revision: 5 };
  const { api, current, calls, bar, submit } = await openDiscordRoom(t, state, [
    { state: joined, userId: player.id, sessionToken: "signed" },
    { state: any, userId: player.id }, { state: left, userId: player.id }, { state: left, userId: player.id },
  ]);
  assert.equal(current.token, null);
  assert.ok(api.roomHeader(current).querySelector(".claim-leader"));
  assert.ok(api.roomRoster(current).querySelector(".open-info"));
  const quick = bar();
  const join = quick.children.at(-1);
  assert.deepEqual(join.children, ["Pick a spot"]);
  assert.equal(join.disabled, true);
  assert.ok(quick.querySelector(".turn-alerts"));
  descendants(quick, ".pref")[1].onclick();
  assert.equal(join.disabled, false);
  assert.deepEqual(join.children, ["Queue for Top"]);
  join.onclick();
  await settle();
  const id = api.storage.get("ml_player_id");
  assert.match(id, /^web_/);
  assert.equal(calls[1].path, "/api/web/rooms/party/action");
  assert.deepEqual(calls[1].body, { action: "join", preferredSpots: [0],
    actor: { id, name: "Leaf", ign: "Leaf", verifiedToken: "proof" } });
  assert.equal(current.userId, player.id);
  assert.equal(current.token, "signed");
  assert.equal(JSON.parse(api.storage.get("ml_room_session_party")).token, "signed");
  assert.ok(api.roomHeader(current).querySelector(".claim-leader"));
  assert.ok(api.roomHeader(current).querySelector(".sync").children.includes("Discord · Connected"));
  bar().querySelector(".pref").onclick();
  assert.deepEqual([...current.state.queue[0].preferredSpots], []);
  await current.editDrain;
  assert.equal(calls[2].body.action, "set_pref");
  assert.deepEqual(calls[2].body.preferredSpots, []);
  api.applyState(current, { ...discordRoom(player), revision: 4 });
  assert.match(document.title, /Seated at Top/);
  bar().children.at(-1).onclick();
  await submit();
  assert.equal(calls[3].body.action, "leave");
  assert.deepEqual(bar().children.at(-1).children, ["Queue for Top"]);
  assert.equal((await api.fetchRoom({ code: "party" })).roomToken, "signed");
  assert.deepEqual(calls.map(c => c.headers.Authorization),
    [undefined, undefined, "Bearer signed", "Bearer signed", "Bearer signed"]);
  assert.ok(calls.every(c => c.headers["X-Verified-Token"] === "proof"));
});

test("opening a Discord room by code automatically adopts a matching guest with a Web session", async t => {
  const state = discordRoom({ id: "guest_leaf", ign: "LEAF" });
  const player = { id: "p_leaf", ign: "Leaf", verified: true };
  const { api, current, calls, bar } = await openDiscordRoom(t, state, [
    { state: { ...discordRoom(player), revision: 2 }, userId: player.id, sessionToken: "adopted" },
  ]);
  await settle();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.action, "adopt_guest");
  assert.match(calls[1].body.actor.id, /^web_/);
  assert.equal(calls[1].headers.Authorization, undefined);
  assert.equal(calls[1].headers["X-Verified-Token"], "proof");
  assert.equal(current.userId, player.id);
  assert.equal(current.token, "adopted");
  assert.equal(JSON.parse(api.storage.get("ml_room_session_party")).token, "adopted");
  assert.deepEqual(bar().querySelector(".pill").children, ["Top"]);
  assert.equal(bar().querySelector(".meta"), null);
});

test("a verified Discord seat on another device allows leaving or claiming leadership without re-joining", async t => {
  const state = discordRoom({ id: "p_discord", ign: "LEAF", verified: true });
  const { current, api, calls, bar, submit } = await openDiscordRoom(t, state, [
    { state: { ...discordRoom(), revision: 2 } },
  ]);
  const quick = bar();
  assert.ok(quick.children.includes("Seated on"));
  assert.deepEqual(quick.querySelector(".pill").children, ["Top"]);
  assert.deepEqual(quick.querySelector(".meta").children, ["(another device)"]);
  assert.deepEqual(descendants(quick, "button").map(b => b.children[0]), ["Leave spot"]);
  assert.equal(api.roomRoster(current).querySelector(".open-info"), null);
  assert.ok(api.roomHeader(current).querySelector(".claim-leader"));
  quick.querySelector("button").onclick();
  await submit();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.action, "leave");
  assert.equal(calls[1].headers.Authorization, undefined);
  assert.equal(calls[1].headers["X-Verified-Token"], "proof");
  assert.deepEqual(bar().children.at(-1).children, ["Pick a spot"]);
});

test("Open in Web keeps the personal Discord identity and bearer in its tab when joining", async t => {
  const state = discordRoom();
  const player = { id: "p_discord", ign: "Leaf", verified: true };
  const { current, api, calls, bar } = await openDiscordRoom(t, state, [
    { state: { ...state, revision: 2, queue: [{ user: player }] }, userId: player.id },
  ], "personal");
  const quick = bar();
  descendants(quick, ".pref")[0].onclick();
  quick.children.at(-1).onclick();
  await settle();
  assert.equal(calls[1].body.action, "join");
  assert.equal(calls[1].headers.Authorization, "Bearer personal");
  assert.equal(current.userId, player.id);
  assert.equal(current.token, "personal");
  assert.equal(api.session.get("ml_queue_token_party"), "personal");
  assert.equal(api.storage.has("ml_room_session_party"), false);
  assert.ok(bar().children.at(-1).children.includes("Leave"));
});

test("verified places on another device replace Join Queue with a confirmed Leave action and allow claiming leadership", async t => {
  mockDocument(t);
  const dialog = Object.assign(document.createElement("dialog"), { open: true });
  document.getElementById = () => dialog;
  const remote = { id: "other", ign: "LEaF", verified: true };
  const open = { index: 1, label: "Bottom" };
  const state = { source: "web", status: "active", world: "Windia", spots: [], queue: [] };
  const current = { state, selected: null, userId: "local" };
  const calls = [];
  const api = liveRoom(current, async (_, body, token, signal, verified) => {
    calls.push([body.action, token, verified]);
    return { state };
  });
  api.setProfile({ ...leaf, verified: true, verifiedToken: "proof" });
  for (const [place, label] of [
    [{ occupant: remote }, "Seated on"],
    [{ occupant: { id: "oak", ign: "Oak" }, pendingOffer: { user: remote, expiresAt: Date.now() + 30000 } }, "Offered"],
    [{ pendingOffer: { user: remote, expiresAt: Date.now() + 30000 } }, "Offered"],
    [{}, "Waiting #2 overall"],
  ]) {
    state.spots = [{ index: 0, label: "Top", ...place }, open];
    state.queue = place.occupant || place.pendingOffer ? [] : [{ user: { id: "oak", ign: "Oak" } }, { user: remote }];
    const bar = api.quickBar(current);
    assert.ok(bar.children.includes(label));
    assert.deepEqual(bar.querySelector(".meta").children, ["(another device)"]);
    if (!state.queue.length) assert.deepEqual(bar.querySelector(".pill").children, ["Top"]);
    const buttons = descendants(bar, "button");
    assert.deepEqual(buttons.map(b => b.children[0]), [place.occupant === remote ? "Leave spot" : place.pendingOffer ? "Decline Offer" : "Leave"]);
    const before = calls.length;
    buttons[0].onclick();
    assert.equal(calls.length, before);
    assert.match(dialog.querySelector("p").children[0], /Leaf.*other device/);
    await dialog.querySelector("form").onsubmit({ preventDefault() {} });
    assert.equal(calls.length, before + 1);
    assert.deepEqual(calls.at(-1), ["leave", undefined, "proof"]);
    assert.equal(descendants(api.roomRoster(current), ".open-info").length, 0);
    assert.ok(api.roomHeader(current).querySelector(".claim-leader"));
    assert.equal(current.userId, "local");
  }
  current.userId = remote.id;
  assert.ok(api.quickBar(current).querySelector(".pref"));
  assert.equal(api.roomRoster(current).querySelector(".open-info"), null); // edit via chips
});

test("only verified IGNs in the same world suppress joining, including after profile linking", t => {
  mockDocument(t);
  const occupant = { id: "remote", ign: "Leaf", verified: true };
  const current = { selected: [], state: { source: "web", status: "active", world: "Windia", queue: [],
    spots: [{ index: 0, label: "Top", occupant }, { index: 1, label: "Bottom" }] } };
  const calls = [];
  let resume;
  const api = liveRoom(current, (_, body) => calls.push(body), { promptWorld(world, next) { resume = next; } });
  api.quickBar(current).children.at(-1).onclick();
  api.setProfile({ ...leaf, verified: true });
  resume();
  assert.deepEqual(calls, []);
  for (const [character, verified] of [
    [leaf, true], [{ ...leaf, verified: true, world: "Zenith" }, true],
    [{ ...leaf, verified: true }, false], [{ ...leaf, verified: true, ign: "Oak" }, true],
  ]) {
    occupant.verified = verified;
    api.setProfile(character);
    assert.ok(api.quickBar(current).children.at(-1).children.includes("Join Queue (Any)"));
    assert.ok(api.roomRoster(current).querySelector(".open-info"));
  }
});

test("Join with an existing room session asks for the room world after switching worlds", t => {
  mockDocument(t);
  const current = { userId: "p_leaf", selected: [], state: {
    source: "web", status: "active", world: "Windia", spots: [], queue: [],
  } };
  const prompts = [], requests = [];
  const api = liveRoom(current, path => requests.push(path), { promptWorld: world => prompts.push(world) });
  api.setProfile({ ign: "Leaf", world: "Windia" });
  const join = api.quickBar(current).children.at(-1);
  api.setProfile({ ign: "Birch", world: "Zenith" });
  join.onclick();
  assert.deepEqual(prompts, ["Windia"]);
  assert.deepEqual(requests, []);
});

test("Unverify & Remove finishes after the confirmation dialog disconnects", async t => {
  mockDocument(t);
  const dialog = Object.assign(document.createElement("dialog"), { open: true });
  document.getElementById = () => dialog;
  const create = document.createElement;
  document.createElement = tag => Object.assign(create(tag), { querySelector: () => null, isConnected: true });
  const character = withVerification({ ign: "Leaf", world: "Windia" }, "pass");
  const alt = { ign: "Birch", world: "Zenith" };
  let release;
  const api = liveRoom({}, path => {
    assert.equal(path, "/verify/release");
    return new Promise(resolve => { release = resolve; });
  });
  api.setProfile(alt);
  api.setProfile(character);
  api.confirmRelease(character, true);
  const form = dialog.children.at(-1);
  const pending = form.onsubmit({ preventDefault() {} });
  dialog.open = form.isConnected = false;
  release();
  await pending;
  assert.deepEqual(JSON.parse(api.storage.get("ml_characters")), [alt]);
  assert.deepEqual(JSON.parse(api.storage.get("ml_character")), alt);
});

test("verified Discord manager has no participant session and can step down without a link", async t => {
  mockDocument(t);
  const dialog = Object.assign(document.createElement("dialog"), { open: true });
  document.getElementById = () => dialog;
  const create = document.createElement;
  document.createElement = tag => Object.assign(create(tag), { querySelector() { return null; } });
  const current = { code: "party", selected: [] };
  const leader = { id: "discord", ign: "Leaf", name: "Discord name" };
  const state = { roomId: "room", source: "discord", status: "active", world: "Windia", revision: 1,
    leaderId: leader.id, leader, spots: [{ index: 0, label: "Top", occupant: leader }], queue: [] };
  const calls = [];
  const api = liveRoom(current, null, { AbortSignal, async fetch(url, { headers, body }) {
    const operation = body && JSON.parse(body).action;
    calls.push([operation, headers["X-Verified-Token"]]);
    const down = operation === "step_down_leader";
    return Response.json({ ok: true, userId: null, canManage: !down, state: { ...state, revision: (current.state?.revision ?? 0) + 1,
      ...(operation && { spots: [{ index: 0, label: "Top" }] }), ...(down && { leader: null, leaderId: null }) } });
  } });
  api.setProfile({ ...leaf, verified: true, verifiedToken: "pass" });
  const data = await api.fetchRoom(current);
  api.updateRoomSession(current, data, "open");
  api.applyState(current, data.state, data);
  const click = async (parent, label) => {
    descendants(parent, "button").find(b => b.children.includes(label)).onclick();
    await dialog.children.at(-1).onsubmit({ preventDefault() {} });
  };
  assert.equal(current.userId ?? null, null);
  assert.equal(current.token, null);
  assert.ok(api.quickBar(current).children.at(-1).children.includes("Join Queue (Any)"));
  assert.ok(descendants(api.roomHeader(current), ".sync")[0].children.includes("Discord · Synced"));
  api.applyState(current, { ...current.state, revision: 3, spots: [] });
  assert.equal(current.canManage, true);
  const header = api.roomHeader(current);
  assert.deepEqual(descendants(header, ".leader"), []);
  await click(header, "Step down");
  assert.equal(current.canManage, false);
  assert.deepEqual(calls, [[undefined, "pass"], ["step_down_leader", "pass"]]);
  api.setProfile({ ...leaf, world: "Zenith", verifiedToken: "other" });
  await settle();
  await api.action(current, "join");
  assert.deepEqual(calls.slice(-2), [[undefined, undefined], ["join", undefined]]);
});

test("signed participants can claim vacant leadership after stepping down", async t => {
  mockDocument(t);
  const dialog = Object.assign(document.createElement("dialog"), { open: true });
  document.getElementById = () => dialog;
  const current = { code: "party", userId: user.id, canManage: true, selected: [], state: {
    status: "active", source: "discord", leaderId: user.id, revision: 1,
    spots: [{ index: 0, label: "Top", occupant: user }], queue: [],
  } };
  const calls = [];
  const api = liveRoom(current, async (_, body) => {
    calls.push(body.action);
    const claimed = body.action === "claim_leader";
    return { canManage: claimed, state: { ...current.state, revision: current.state.revision + 1,
      leaderId: claimed ? user.id : null } };
  });
  const leave = descendants(api.quickBar(current), "button").find(b => b.children.includes("Leave spot"));
  assert.match(leave.title, /keep your Leader controls.*Manage → Step down/);
  await api.action(current, "step_down_leader");
  const claim = () => descendants(api.roomHeader(current), "button").find(b => b.children.includes("👑 Claim Leader"));
  assert.ok(claim());
  current.state.spots = [];
  assert.ok(claim());
  await claim().onclick();
  assert.deepEqual(calls, ["step_down_leader", "claim_leader"]);
  assert.equal(current.canManage, true);
});

function leadershipRoom(t, overrides = {}, send) {
  mockDocument(t);
  const dialog = Object.assign(document.createElement("dialog"), {
    showModal() { this.open = true; }, close() { this.open = false; },
  });
  document.getElementById = () => dialog;
  const clock = { time: Date.now(), now() { return this.time; } };
  const leader = { id: "lead", ign: "Oak" };
  const state = { ...seated, leader, leaderId: leader.id, source: "web", world: "Windia", revision: 1, ...overrides };
  const current = { code: "party", selected: [], userId: user.id, token: "session", state };
  const calls = [];
  const api = liveRoom(current, async (path, body, token, signal, verified) => {
    if (body) {
      const { actor, ...fields } = body;
      calls.push(fields);
    } else calls.push({ path, token });
    return send ? send(body, token, verified) : { state: current.state };
  }, { Date: clock });
  const claim = { requester: user, requestedAt: clock.time - 15000, expiresAt: clock.time + 45000 };
  let header;
  const render = () => header = api.roomHeader(current);
  document.querySelectorAll = () => [];
  document.querySelector = selector => {
    if (selector === ".claim-leader:disabled") return header.querySelector(".claim-leader");
    return header.querySelector(selector);
  };
  const submit = () => dialog.querySelector("form").onsubmit({ preventDefault() {} });
  return { api, calls, current, state, claim, clock, dialog, submit, render };
}

test("an active Leader can be challenged by any non-leader, seated, queued, or not yet queued", t => {
  const { current, state, render, claim } = leadershipRoom(t);
  const visible = () => Boolean(render().querySelector(".claim-leader"));
  assert.ok(visible());
  current.canManage = true;
  assert.ok(!visible());
  current.canManage = false;
  current.userId = state.leaderId;
  state.queue = [{ user: state.leader }];
  state.spots = [];
  assert.ok(!visible());
  current.userId = user.id;
  assert.ok(visible());
  state.queue = [{ user }];
  state.spots = [{ occupant: state.leader }];
  assert.ok(visible());
  state.spots = [{ index: 0 }];
  assert.ok(visible());
  state.queue = [];
  state.spots = [{ pendingOffer: { user } }];
  assert.ok(visible());
  state.spots.push({ occupant: state.leader });
  assert.ok(visible());
  state.spots = seated.spots;
  state.pendingLeaderClaim = claim;
  assert.ok(!visible());
  state.pendingLeaderClaim = null;
  current.userId = null;
  assert.ok(visible());
  state.source = "discord";
  assert.ok(visible());
});

test("claim cooldown ticks down, confirmation names the Leader, and a 409 refreshes the room", async t => {
  const { api, current, clock, state, render, dialog, submit, calls } = leadershipRoom(t, {}, body => {
    if (body) throw Object.assign(new Error("Please wait 1s."), { status: 409 });
    return { state: current.state };
  });
  state.leaderClaimCooldownUntil = clock.time + 1000;
  const button = render().querySelector(".claim-leader");
  assert.equal(button.disabled, true);
  assert.match(button.textContent, /in 1s/);
  clock.time += 1000;
  await api.updateRoomClocks();
  assert.equal(button.disabled, false);
  button.onclick();
  assert.deepEqual(calls, []);
  assert.match(dialog.querySelector("p").children[0], /from Oak\?.*3 minutes/);
  await submit();
  assert.equal(dialog.open, false);
  assert.deepEqual(api.notices, ["Please wait 1s."]);
  assert.deepEqual(calls, [{ action: "claim_leader" }, { path: "/rooms/party", token: "session" }]);
});

test("Mods can confirm an instant takeover in Manage only when someone else leads", async t => {
  const { current, state, render, dialog, submit, calls } = leadershipRoom(t);
  current.canManage = true;
  const claim = () => descendants(render().querySelector(".menu"), "button")
    .find(b => b.children.includes("👑 Claim Leader"));
  assert.equal(claim(), undefined);
  current.isMod = true;
  claim().onclick();
  assert.deepEqual(calls, []);
  assert.deepEqual(dialog.querySelector("p").children, ["Take over Party Leader right now?"]);
  await submit();
  assert.deepEqual(calls, [{ action: "claim_leader" }]);
  state.leaderId = current.userId;
  assert.equal(claim(), undefined);
  state.leaderId = null;
  assert.equal(claim(), undefined);
  assert.ok(render().querySelector(".claim-leader"));
});

test("managers, verified leaders without sessions, and requesters can cancel, others only see the countdown", async t => {
  const auth = [];
  const { api, current, state, render, claim, calls } = leadershipRoom(t, {}, (body, token, verified) => {
    auth.push([token, verified]);
    return { state };
  });
  state.pendingLeaderClaim = claim;
  for (const [userId, canManage, label] of [
    ["lead", true, "✋ Keep Leader"], ["mod", true, "✋ Keep Leader"], [user.id, false, "Cancel request"],
    ["other", false], [null, false], [null, true, "✋ Keep Leader"],
  ]) {
    Object.assign(current, { userId, canManage, token: userId ? "session" : null });
    if (!userId) state.source = "discord";
    if (!userId && canManage) api.adopt({ ...leaf, ign: "Oak", verified: true, verifiedToken: "proof" });
    const banner = render().querySelector(".leader-claim");
    assert.deepEqual(banner.querySelector("strong").children, ["Leaf"]);
    assert.equal(banner.querySelector(".claim-time").textContent, "transfers in 45s");
    const button = banner.querySelector("button");
    assert.equal(button?.children[0], label);
    if (label) await button.onclick();
  }
  assert.deepEqual(calls, Array(4).fill({ action: "cancel_leader_claim" }));
  assert.deepEqual(auth.at(-1), [null, "proof"]);
});

test("the claim clock updates in place, refreshes once at expiry and stops after the transfer", async t => {
  const { api, current, state, render, claim, clock, calls } = leadershipRoom(t, {}, () => ({
    state: { ...state, leaderId: user.id, leader: user, revision: 2, pendingLeaderClaim: null }, canManage: true,
  }));
  state.pendingLeaderClaim = claim;
  const banner = render().querySelector(".leader-claim");
  const time = banner.querySelector(".claim-time");
  clock.time += 1000;
  await api.updateRoomClocks();
  assert.equal(time.textContent, "transfers in 44s");
  clock.time = claim.expiresAt - 1;
  await api.updateRoomClocks();
  assert.equal(time.textContent, "transfers in 1s");
  assert.deepEqual(calls, []);
  clock.time++;
  await Promise.all([api.updateRoomClocks(), api.updateRoomClocks()]);
  assert.equal(time.textContent, "transferring…");
  assert.ok(!banner.querySelector("button").disabled);
  assert.equal(current.canManage, true);
  assert.equal(render().querySelector(".leader-claim"), null);
  clock.time += 6000;
  await api.updateRoomClocks();
  assert.deepEqual(calls, [{ path: "/rooms/party", token: "session" }]);
});

test("a fast client clock never locks the Leader or requester out of cancellation", async t => {
  const { api, current, state, render, claim, clock, calls } = leadershipRoom(t);
  state.pendingLeaderClaim = claim;
  current.canManage = true;
  const banner = render().querySelector(".leader-claim");
  clock.time = claim.expiresAt + 5000;
  await api.updateRoomClocks();
  assert.equal(banner.querySelector(".claim-time").textContent, "transferring…");
  const keep = banner.querySelector("button");
  assert.deepEqual(keep.children, ["✋ Keep Leader"]);
  assert.ok(!keep.disabled);
  await keep.onclick();
  current.canManage = false;
  const withdraw = render().querySelector(".leader-claim").querySelector("button");
  assert.deepEqual(withdraw.children, ["Cancel request"]);
  assert.ok(!withdraw.disabled);
  await withdraw.onclick();
  assert.deepEqual(calls, [{ path: "/rooms/party", token: "session" },
    { action: "cancel_leader_claim" }, { action: "cancel_leader_claim" }]);
});

test("a socket cancellation removes the countdown without a fallback GET", async t => {
  const { api, current, state, render, claim, clock, calls } = leadershipRoom(t);
  state.pendingLeaderClaim = claim;
  render();
  api.applyState(current, { ...state, revision: 2, pendingLeaderClaim: null });
  clock.time = claim.expiresAt;
  await api.updateRoomClocks();
  assert.deepEqual(calls, []);
});

test("a manager editing a note sees an incoming request without losing focus or the draft", t => {
  const { api, current, state, claim, render } = leadershipRoom(t);
  current.canManage = true;
  let header = render();
  header.replaceWith = replacement => { header = replacement; };
  document.querySelector = selector => selector === ".room-head" ? header : header.querySelector(selector);
  const note = document.activeElement = { matches: selector => selector === ".spot-note input", value: "Draft" };
  state.pendingLeaderClaim = claim;
  api.tryRender(current);
  assert.equal(current.renderPending, true);
  assert.deepEqual(header.querySelector(".leader-claim").querySelector("button").children, ["✋ Keep Leader"]);
  assert.equal(document.activeElement, note);
  assert.equal(note.value, "Draft");
});

test("claim confirmation cannot challenge a different Leader after a socket change", async t => {
  const { current, state, render, dialog, submit, calls } = leadershipRoom(t);
  render().querySelector(".claim-leader").onclick();
  current.state = { ...state, leaderId: "other", leader: { id: "other", ign: "Fir" } };
  await submit();
  assert.match(dialog.querySelector(".error").textContent, /room changed/);
  assert.deepEqual(calls, []);
});

test("Pass Leader validates typed IGNs locally and confirms a valid targetIgn", async t => {
  const { api, current, calls, dialog, submit } = leadershipRoom(t);
  api.passLeadership(current);
  const input = dialog.querySelector("input");
  assert.equal(input.placeholder, "Type any IGN…");
  assert.equal(input.maxLength, 13);
  assert.equal(input.pattern, "[A-Za-z0-9]{2,13}");
  assert.equal(input.autocomplete, "off");
  for (const key of ["data-lpignore", "data-1p-ignore"]) assert.equal(input[key], "true");
  for (const value of ["", "A", "a b", "Cherry!", "12345678901234", "oAK"]) {
    input.value = value;
    await submit();
    assert.match(dialog.querySelector(".error").textContent, value === "oAK" ? /already/ : /2–13/);
  }
  input.value = "Berry123";
  await submit();
  assert.deepEqual(calls, []);
  assert.match(dialog.querySelector("p").children[0], /Berry123/);
  await submit();
  assert.deepEqual(calls, [{ action: "pass_leader", targetIgn: "Berry123" }]);
});

test("Pass Leader can upgrade an unverified IGN placeholder by participant or typed IGN", async t => {
  const { api, current, state, calls, dialog, submit } = leadershipRoom(t, {
    leaderId: "ign_leaf", leader: { id: "ign_leaf", ign: "LEAF" },
    spots: [{ index: 0, label: "Top", occupant: { ...user, verified: true } }],
  });
  api.passLeadership(current);
  dialog.querySelector(".pass-player").onclick();
  await submit();
  assert.deepEqual(calls, [{ action: "pass_leader", targetUserId: user.id }]);
  for (const id of ["ign_leaf", "p_opaque"]) {
    state.leader.id = state.leaderId = id;
    state.leaderIsIgnPlaceholder = id === "p_opaque";
    api.passLeadership(current);
    dialog.querySelector("input").value = "Leaf";
    await submit();
    await submit();
    assert.deepEqual(calls.at(-1), { action: "pass_leader", targetIgn: "Leaf" });
  }
  state.leader.verified = true;
  api.passLeadership(current);
  assert.equal(dialog.querySelector(".pass-player"), null);
  dialog.querySelector("input").value = "Leaf";
  await submit();
  assert.match(dialog.querySelector(".error").textContent, /already/);
  assert.equal(calls.length, 3);
});

test("Pass Leader includes guests and up to eight distinct recent map IGNs, preferring IDs", async t => {
  const { api, current, state, calls, dialog, submit } = leadershipRoom(t, { leaderId: user.id, leader: user, spots: [
    { index: 0, label: "Top", occupant: { id: "a", name: "Oak" } },
    { index: 1, label: "Mid", pendingOffer: { user: { id: "b", name: "Birch" } } },
    { index: 2, occupant: user },
    { index: 3, label: "Bottom", occupant: { id: "guest_leaf", ign: "LEAF" } },
  ], queue: [{ user: { id: "c", name: "Pine" } }, { user: { id: "guest_d", name: "Elm" } }],
  recentPlayers: ["leaf", "OAK", "birch", "pIne", "ELM"].map(name => ({ name })) });
  api.passLeadership(current);
  assert.deepEqual(descendants(dialog, "h3").map(h => h.children[0]), ["In This Room"]);
  assert.deepEqual(descendants(dialog, ".pass-player").map(b => [b.children[1].children[0], b.querySelector("small").children[0]]),
    [["Oak", "Spot 1 · Top"], ["Birch", "Offer 2 · Mid"], ["LEAF", "Spot 4 · Bottom"],
      ["Pine", "Queue #1"], ["Elm", "Queue #2"]]);
  state.recentPlayers.push({ id: "old", ign: "Fir", name: "Discord" }, { name: "FIR" }, { name: "Ivy" },
    ...Array.from({ length: 7 }, (_, i) => ({ ign: "Maple" + i })));
  for (const index of [4, 5, 6]) {
    api.passLeadership(current);
    const items = descendants(dialog, ".pass-player");
    assert.equal(descendants(dialog, "h3")[1].children[0], "Recent Players on This Map");
    assert.equal(descendants(dialog, ".avatar").length, 13);
    assert.deepEqual(items.slice(5).map(b => b.children[1].children[0]),
      ["Fir", "Ivy", "Maple0", "Maple1", "Maple2", "Maple3", "Maple4", "Maple5"]);
    items[index].onclick();
    await submit();
  }
  assert.deepEqual(calls, [{ action: "pass_leader", targetUserId: "guest_d" },
    { action: "pass_leader", targetUserId: "old" }, { action: "pass_leader", targetIgn: "Ivy" }]);
});

test("a Discord manager keeps controls when the leader updates their profile or the helper switches character", async t => {
  mockDocument(t);
  document.getElementById = () => null;
  const current = { code: "party", userId: "helper", selected: [], canManage: true, managerOnly: true,
    managerDiscord: true, state: { roomId: "room", source: "discord", leaderId: "leader", leader: { ign: "Oak" },
      managerVersion: "one", status: "active", world: "Windia", revision: 1, spots: [], queue: [] } };
  const api = liveRoom(current, async () => ({ state: current.state, canManage: true, managerOnly: true, managerDiscord: true }));
  api.applyState(current, { ...current.state, revision: 2, leader: { ign: "Oak", verified: true } });
  assert.equal(current.canManage, true);
  api.setProfile(leaf);
  assert.equal(current.canManage, true);
  await settle();
  api.applyState(current, { ...current.state, revision: 3, managerVersion: "two" });
  assert.equal(current.canManage, false);
});

test("socket leadership changes and profile switches refresh permissions without replaying stale grants", async () => {
  const current = { code: "party", selected: [], state: { roomId: "room", source: "discord",
    status: "active", world: "Windia", revision: 1, spots: [], queue: [] } };
  const pending = [];
  const api = liveRoom(current, (path, body, token, signal, pass) => {
    assert.equal(path, "/rooms/party");
    const { promise, resolve } = Promise.withResolvers();
    pending.push({ pass, resolve, state: current.state });
    return promise;
  });
  const respond = async (index, canManage) => {
    const { state, resolve } = pending[index];
    resolve({ state, canManage });
    await settle();
    assert.equal(current.canManage, canManage && index === pending.length - 1);
  };
  api.setProfile({ ...leaf, verifiedToken: "pass" });
  await respond(0, false);
  api.applyState(current, { ...current.state, revision: 2, leaderId: "new", leader: { ign: "Leaf", verified: true } });
  await respond(1, true);
  api.applyState(current, { ...current.state, revision: 3, leader: { ign: "Oak", verified: true } });
  await respond(2, false);
  api.applyState(current, { ...current.state, revision: 4, leader: { ign: "Oak", verified: false } });
  api.setProfile({ ...leaf, ign: "Oak", verifiedToken: "other" });
  assert.deepEqual(pending.map(p => p.pass), ["pass", "pass", "pass", "pass", "other"]);
  await respond(4, false);
  await respond(3, true);
});

async function checkLateLeaderJoin(t, leader) {
  mockDocument(t);
  document.getElementById = () => document.createElement("dialog");
  const state = { ...discordRoom(), ...leader };
  const current = { code: "party", selected: [], token: null };
  const join = Promise.withResolvers(), refresh = Promise.withResolvers();
  const calls = [];
  const api = liveRoom(current, (path, body, token, signal, verified) => {
    calls.push([path, body?.action, token, verified]);
    return body ? join.promise : refresh.promise;
  });
  api.setProfile({ ...leaf, verified: true, verifiedToken: "proof" });
  api.applyState(current, state, { canManage: true });
  const saving = api.action(current, "join");
  const joined = { ...state, revision: 2, queue: [{ user: { id: "p_leaf", ign: "Leaf", verified: true } }] };
  const latest = { ...joined, revision: 3, ch: 9 };
  api.applyState(current, joined);
  api.applyState(current, latest);
  join.resolve({ state: joined, userId: "p_leaf", sessionToken: "signed", canManage: true });
  await saving;
  assert.equal(current.canManage, true);
  assert.deepEqual(calls, [["/rooms/party/action", "join", null, "proof"], ["/rooms/party", undefined, "signed", "proof"]]);
  refresh.resolve({ state: latest, canManage: true });
  await settle();
  assert.equal(current.canManage, true);
  assert.equal(current.state, latest);
  assert.equal(current.userId, "p_leaf");
}

test("a verified Discord leader retains controls while a late join refreshes the new session", t =>
  checkLateLeaderJoin(t, { leaderId: "discord", leader: { ign: "Leaf", verified: true } }));

test("a verified owner of a typed IGN placeholder retains controls across a late join", t =>
  checkLateLeaderJoin(t, { leaderId: "p_opaque", leaderIsIgnPlaceholder: true, leader: { ign: "LEAF" } }));

test("a permission grant survives an unrelated socket revision without rolling back the room", async () => {
  const state = { roomId: "room", source: "discord", status: "active", world: "Windia", spots: [], queue: [],
    leaderId: "lead", leader: { ign: "Leaf", verified: true }, revision: 1, ch: 3 };
  const current = { code: "party", state, selected: [], userId: null };
  const pending = Promise.withResolvers();
  const api = liveRoom(current, () => pending.promise);
  api.setProfile({ ...leaf, verified: true, verifiedToken: "pass" });
  const latest = { ...state, revision: 2, ch: 8 };
  api.applyState(current, latest);
  assert.equal(current.canManage, false);
  pending.resolve({ state, canManage: true });
  await settle();
  assert.equal(current.canManage, true);
  assert.equal(current.state, latest);
});

test("a rejected manager session is forgotten even while disconnected from the socket", async () => {
  const current = { code: "party", managerOnly: true, canManage: true, state: { status: "active", world: "Windia" } };
  const api = liveRoom(current, null, { AbortSignal, fetch: async () =>
    Response.json({ ok: false, canManage: false, error: "Expired" }, { status: 401 }) });
  api.session.set("ml_manager_party", JSON.stringify({ token: "expired", version: "one" }));
  await assert.rejects(api.action(current, "edit_ch"), { status: 401, canManage: false });
  assert.equal(api.session.has("ml_manager_party"), false);
  assert.equal(current.canManage, false);
});

test("403 revokes management and redraws controls", async () => {
  const current = { code: "party", canManage: true, state: { status: "active", world: "Windia" } };
  const api = liveRoom(current, null, { AbortSignal, fetch: async () =>
    Response.json({ ok: false, canManage: false, error: "Revoked" }, { status: 403 }) });
  await assert.rejects(api.action(current, "edit_ch"), { status: 403, canManage: false });
  assert.equal(current.canManage, false);
  assert.equal(current.renders, 1);
});

function placementRoom(t) {
  const room = leadershipRoom(t, {
    queue: [{ user }],
    spots: [
      { index: 0, label: "Top", occupant: { id: "pine", ign: "Pine" } },
      { index: 1, label: "Bottom", occupant: { id: "oak", ign: "Oak" } },
    ],
  });
  room.current.canManage = true;
  return { ...room, roster: room.api.roomRoster(room.current) };
}

test("Place warns that the replaced player leaves the party and seats the waiter", async t => {
  const { roster, dialog, calls } = placementRoom(t);
  const row = roster.querySelector(".wait");
  assert.match(row.title, /replaced player leaves the party/);
  row.onclick({ target: row });
  assert.equal(dialog.querySelector(".move-name").querySelector("span").children[0], "Place Leaf");
  const click = label => descendants(dialog, "button").find(b => b["aria-label"] === label || b.children.includes(label)).onclick();
  assert.equal(descendants(dialog, "button").some(b => b.children.includes("Replace")), false);
  click("Seat now");
  click("Replace Oak on Bottom");
  assert.match(dialog.querySelector("p").children[0], /Oak leaves the party/);
  click("Cancel");
  assert.equal(calls.length, 0);
  click("Replace Oak on Bottom");
  await dialog.querySelector("form").onsubmit({ preventDefault() {} });
  await settle();
  assert.deepEqual(calls, [{ action: "seat_move", targetUserId: user.id, spotIndex: 1 }]);
});

test("occupied drops confirm replacing from the waitlist, swap seated players immediately and queue buddies", async t => {
  const { roster, current, calls, dialog } = placementRoom(t);
  const target = descendants(roster, ".spot-group")[1];
  // Waitlist drop onto occupied spot opens confirmation before replacing active occupant
  current.drag = { user };
  target.ondrop({ preventDefault() {} });
  assert.equal(calls.length, 0);
  assert.match(dialog.querySelector(".modal-title").children[0], /Replace Oak\?/);
  await dialog.querySelector("form").onsubmit({ preventDefault() {} });
  await settle();
  // Seated swap and buddy queue drops still run directly
  for (const source of [{ user: current.state.spots[0].occupant, expectedFromSpot: 0 }, { buddy: { name: "Elm" } }]) {
    current.drag = source;
    target.ondrop({ preventDefault() {} });
    await settle();
  }
  assert.deepEqual(structuredClone(calls), [
    { action: "seat_move", targetUserId: user.id, spotIndex: 1 },
    { action: "seat_move", targetUserId: "pine", spotIndex: 1 },
    { action: "add_guest", guest: { ign: "Elm" }, spotIndex: null, preferredSpots: [1] },
  ]);
});

test("a manager can move a seated player to the waitlist by ID", async t => {
  mockDocument(t);
  const dialog = Object.assign(document.createElement("dialog"), { open: true, close() { this.open = false; } });
  document.getElementById = () => dialog;
  const current = { code: "party", canManage: true, selected: [], state: {
    status: "active", revision: 1, spots: [{ index: 0, occupant: user }], queue: [],
  } };
  const calls = [];
  const api = liveRoom(current, async (path, body) => {
    calls.push([path, body.action, body.targetUserId]);
    return { state: current.state };
  });
  api.chooseMove(current, user);
  descendants(dialog, "button").find(b => b.children.includes("Move to waitlist")).onclick();
  await settle();
  assert.equal(dialog.open, false);
  assert.deepEqual(calls, [["/rooms/party/action", "move_to_queue", user.id]]);
});

test("explicit canManage overrides identity and older responses fall back to leaderId", () => {
  const current = { userId: "same", selected: [] };
  const { applyState } = liveRoom(current);
  const state = { status: "active", revision: 1, spots: [], queue: [], leaderId: "same" };
  applyState(current, state, { canManage: false });
  assert.equal(current.canManage, false);
  applyState(current, { ...state, revision: 2 }, {});
  assert.equal(current.canManage, true);
  applyState(current, { ...state, revision: 3, leaderId: "other" });
  assert.equal(current.canManage, false);
});

for (const operation of ["join", "adopt_guest"]) {
  test(`${operation} installs its bearer and opaque ID even when a socket update wins the race`, async () => {
    const current = { code: "party", selected: [], token: "invite", state: {
      roomId: "room", source: "web", world: "Windia", status: "active", revision: 4, spots: [], queue: [],
      leaderId: "p_leaf",
    } };
    const calls = [];
    const { action, storage } = liveRoom(current, async (path, body, token) => {
      calls.push([path, body.action, token]);
      return { userId: "p_leaf", sessionToken: "signed", state: { ...current.state, revision: 3, leaderId: "stale" } };
    });
    await action(current, operation);
    assert.equal(current.state.revision, 4);
    assert.equal(current.canManage, true);
    assert.equal(current.userId, "p_leaf");
    assert.equal(JSON.parse(storage.get("ml_room_session_party")).token, "signed");
    assert.equal(current.renders, 1);
    await action(current, "leave");
    assert.deepEqual(calls, [["/rooms/party/action", operation, "invite"], ["/rooms/party/action", "leave", "signed"]]);
  });
}

test("rapid arrow nudges batch into one edit and preserve concurrent changes to the layout", async () => {
  const current = { canManage: true, code: "test", state: { status: "active", revision: 4, spots: [
    { index: 0, label: "Top", x: .5, y: .2, occupant: user },
  ] } };
  const edits = [], timers = new Set();
  const { dragPin } = liveRoom(current, async (_, body) => {
    edits.push(body);
    return { state: current.state };
  }, {
    setTimeout(fn, ms) { assert.ok(ms > 0); timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  });
  const pin = { classList: new Set(), offsetWidth: 50, offsetHeight: 30 };
  dragPin(current, pin, { clientWidth: 400, clientHeight: 500 }, { ...current.state.spots[0] }, () => {});
  for (let i = 0; i < 4; i++) pin.onkeydown({ key: "ArrowRight", preventDefault() {} });
  assert.equal(edits.length, 0);
  assert.equal(timers.size, 1);
  current.state.spots[0].label = "Peak";
  [...timers][0]();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(edits.length, 1);
  assert.equal(edits[0].action, "edit_spots");
  assert.deepEqual(structuredClone(edits[0].spots), [{ label: "Peak", x: .54, y: .2, note: null }]);
});

test("shaft label blur and Enter save only a changed non-empty name", async t => {
  mockDocument(t);
  const spot = { index: 0, label: "Top", x: .5, y: .2, note: "Rec. Lv 55+" };
  const current = { canManage: true, code: "test", state: { status: "active", revision: 4, spots: [spot] } };
  const edits = [];
  const { spotControls } = liveRoom(current, async (_, body) => {
    edits.push(body);
    return { state: current.state };
  });
  const row = spotControls(current, { ...spot }, true);
  assert.equal(descendants(row, ".remove-spot").length, 0);
  const [name] = descendants(row, "input");
  name.blur = name.onblur;
  name.value = " Top ";
  name.blur();
  name.value = "Peak";
  name.onkeydown({ key: "Escape", preventDefault() {} });
  assert.equal(edits.length, 0);
  name.value = " Hill ";
  name.onkeydown({ key: "Enter", preventDefault() {} });
  await new Promise(resolve => setImmediate(resolve));
  name.blur();
  assert.equal(edits.length, 1);
  assert.equal(edits[0].action, "edit_spots");
  assert.deepEqual(structuredClone(edits[0].spots), [{ label: "Hill", x: .5, y: .2, note: spot.note }]);
});

for (const mapSlug of ["rotting2", "tomb", "custom"]) {
  test(`${mapSlug} shows only saved notes to players in the minimap and keeps the roster clear`, t => {
    const { spots } = editingMap(t, mapSlug);
    spots[0].note = " ";
    spots[1].note = "Rec. Lv 55+";
    const current = { state: { mapSlug, spots, queue: [] } };
    const card = mapCard(current);
    const notes = descendants(card, ".spot-note");
    assert.equal(notes.length, 1);
    const [line] = notes;
    assert.deepEqual(line.children, ["Rec. Lv 55+"]);
    assert.equal(line["aria-expanded"], "false");
    line.onclick();
    const [updated] = descendants(mapCard(current), ".spot-note");
    assert.equal(updated["aria-expanded"], "true");
    updated.onclick();
    assert.equal(updated["aria-expanded"], "false");
    assert.equal(descendants(roomRoster(current), ".spot-note").length, 0);
    current.canManage = true;
    assert.equal(descendants(roomRoster(current), ".spot-note").length, 0);
    const editors = descendants(mapCard(current), mapSlug === "rotting2" ? ".zone" : ".spot-editor");
    assert.equal(editors.length, spots.length);
    for (const [index, editor] of editors.entries()) {
      assert.equal(descendants(editor.children[0], "input")[0].value, spots[index].label);
      assert.equal(editor.children[1].className, "spot-note");
      assert.equal(editor.children[1].children[0].textContent, spots[index].note?.trim() || "+ Add note");
    }
  });
}

test("mobile note editors use 16px text to avoid focus zoom", () => {
  const css = readFileSync(new URL("../public/queue.css", import.meta.url), "utf8");
  assert.match(css, /@media [^{]+\{[\s\S]*?\.spot-note input\s*\{\s*font-size: 16px/);
});

test("manager notes defer live renders, add on Enter, edit or clear on blur, and cancel on Escape", async t => {
  mockDocument(t);
  const spots = [{ index: 0, label: "Top", x: .5, y: .2, note: null }];
  const current = { canManage: true, state: { status: "active", revision: 1, spots } };
  const edits = [];
  const { spotNote, tryRender, mapTools } = liveRoom(current, async (_, body) => {
    assert.equal(body.action, "edit_spots");
    edits.push(structuredClone(body.spots));
    Object.assign(spots[0], body.spots[0]);
    return { state: current.state };
  });
  function open() {
    const line = spotNote(current, spots[0]);
    const [trigger] = line.children;
    assert.equal(trigger.textContent, spots[0].note || "+ Add note");
    trigger.onclick();
    const [field] = line.children;
    assert.equal(document.activeElement, field);
    assert.equal(field.maxLength, 60);
    assert.equal(field.autocomplete, "off");
    for (const attr of ["data-lpignore", "data-1p-ignore", "data-bwignore"]) assert.equal(field[attr], "true");
    assert.equal(field.value, spots[0].note || "");
    return field;
  }
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const field = open();
  field.value = " Rec. Lv 55+ ";
  spots[0] = { ...spots[0], x: .6, label: "Peak" };
  field.matches = selector => selector === ".spot-note input";
  tryRender(current);
  assert.equal(current.renderPending, true);
  field.onkeydown({ key: "Enter", preventDefault() {} });
  await settle();
  assert.deepEqual(edits[0], [{ label: "Peak", x: .6, y: .2, note: "Rec. Lv 55+" }]);
  const cancel = open();
  cancel.value = "Discard";
  cancel.onkeydown({ key: "Escape", preventDefault() {} });
  const same = open();
  same.value += " ";
  same.blur();
  assert.equal(edits.length, 1);
  const edit = open();
  edit.value = "Cleric preferred";
  edit.blur();
  await settle();
  assert.equal(edits[1][0].note, "Cleric preferred");
  descendants(mapTools(current, []), "button")[0].onclick();
  await settle();
  assert.deepEqual(edits[2].map(s => s.note), ["Cleric preferred", null]);
  const clear = open();
  clear.value = " ";
  clear.blur();
  await settle();
  assert.equal(edits[3][0].note, null);
  const echoed = open();
  echoed.value = "Already saved";
  spots[0] = { ...spots[0], note: echoed.value };
  echoed.blur();
  await settle();
  assert.equal(edits.length, 4);
});

test("note shortcuts restore trigger focus, ordinary blur leaves focus alone and failed saves roll back", async t => {
  mockDocument(t);
  const spot = { index: 0, label: "Top", note: "Original" };
  const current = { canManage: true, state: { status: "active", spots: [spot] } };
  const { promise, reject } = Promise.withResolvers();
  const { spotNote, notices } = liveRoom(current, () => promise);
  const line = spotNote(current, spot);
  const [trigger] = line.children;
  function edit(value, key) {
    trigger.onclick();
    const [field] = line.children;
    field.value = value;
    if (key) field.onkeydown({ key, preventDefault() {} });
    else field.blur();
    assert.equal(document.activeElement, key ? trigger : null);
  }
  edit("Discard", "Escape");
  assert.equal(trigger.textContent, "Original");
  edit("<b>test</b>", "Enter");
  assert.equal(trigger.textContent, "<b>test</b>");
  assert.equal(spotNote(current, spot).children[0].textContent, "<b>test</b>");
  edit("", null);
  assert.equal(trigger.textContent, "+ Add note");
  assert.equal(spot.note, "Original");
  reject(new Error("Save failed"));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(notices, ["Save failed"]);
  assert.equal(spotNote(current, spot).children[0].textContent, "Original");
});

test("Rename spots and last-spot removal keep every remaining note", async t => {
  mockDocument(t);
  const spots = ["Top", "Bottom"].map((label, index) => ({ index, label, x: .5, y: .2 + .5 * index, note: label }));
  const current = { canManage: true, state: { status: "active", revision: 1, spots } };
  const edits = [];
  const { spotControls } = liveRoom(current, async (_, body) => {
    edits.push(structuredClone(body.spots));
    return { state: current.state };
  });
  const row = spotControls(current, { ...spots[1] }, false);
  const [name] = descendants(row, "input");
  name.value = "Lower";
  name.blur();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(edits[0][1].label, "Lower");
  assert.deepEqual(edits[0].map(s => s.note), ["Top", "Bottom"]);
  descendants(row, ".remove-spot")[0].onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(edits[1].map(s => s.note), ["Top"]);
});

const whisper = { status: "pending", scanner: "Islandbee", code: "LOUNGE-89147E", expiresAt: Date.now() + 900000 };
const leaf = { ign: "Leaf", world: "Windia" };
const settle = () => new Promise(resolve => setImmediate(resolve));

async function whisperDialog(t, replies, room = {}) {
  mockDocument(t);
  const visibility = new EventTarget();
  document.addEventListener = visibility.addEventListener.bind(visibility);
  const dialog = Object.assign(document.createElement("dialog"), { open: true });
  document.getElementById = () => dialog;
  const timers = new Map(), calls = [], copied = [];
  const api = liveRoom(room, null, {
    Date: class extends Date { static now() { return whisper.expiresAt - 900000; } },
    AbortSignal, navigator: { clipboard: { writeText: value => copied.push(value) } },
    setInterval(fn, ms) { timers.set(fn, ms); return fn; },
    clearInterval(fn) { timers.delete(fn); },
    async fetch(url, options) {
      calls.push({ path: new URL(url).pathname, method: options.method, body: JSON.parse(options.body), signal: options.signal });
      const reply = await replies.shift();
      if (reply instanceof Error) throw reply;
      return Response.json({ ok: !reply.http, ...reply }, { status: reply.http || 200 });
    },
  });
  api.storage.set("ml_player_id", "web_test");
  api.setProfile(leaf);
  api.verifyCharacter(leaf);
  await settle();
  const find = selector => descendants(dialog, selector);
  const close = () => { dialog.open = false; dialog.onclose(); };
  t.after(close);
  return { ...api, copied, close, calls, timers, find,
    click: label => find("button").find(b => b.children.includes(label)).onclick(),
    hide(hidden) { document.hidden = hidden; visibility.dispatchEvent(new Event("visibilitychange")); },
    poll() { return [...timers].find(([, ms]) => ms === 2500)[0](); },
  };
}

test("whisper steps copy separately and poll every 2.5 seconds until the pass is saved", async t => {
  const message = "The code arrived from <Alt>. Send it from Leaf.";
  const ui = await whisperDialog(t, [whisper, { ...whisper, heard: { message }, note: "Changing channels" },
    { status: "verified", verifiedToken: "pass" }]);
  const identity = { ownerId: "web:web_test", ...leaf };
  assert.deepEqual(ui.calls[0].body, identity);
  assert.deepEqual(ui.find(".num").map(n => n.children[0]), ["1", "2"]);
  assert.deepEqual(ui.find("code").map(n => n.children[0]), ["/w Islandbee", whisper.code]);
  for (const b of ui.find(".verify-code")) await descendants(b, "button")[0].onclick();
  assert.deepEqual(ui.copied, ["/w Islandbee", whisper.code]);
  await ui.poll();
  assert.equal(ui.find(".verify-heard")[0].textContent, message);
  assert.equal(ui.find(".verify-note")[0].textContent, "Changing channels");
  await ui.poll();
  assert.deepEqual(ui.calls.map(c => c.path), ["start", "poll", "poll"].map(x => "/api/web/verify/" + x));
  assert.ok(ui.calls.every(c => c.method === "POST"));
  assert.deepEqual(ui.calls[1].body, { ...identity, code: whisper.code });
  assert.equal(verifiedTokenFor(leaf, ui.storage.get("ml_verified_tokens")), "pass");
  assert.equal(JSON.parse(ui.storage.get("ml_character")).verifiedToken, "pass");
  assert.match(ui.find(".verify-success")[0].children[0], /✓ Verified/);
  assert.equal(ui.find("a")[0].href, "https://classicrank.com/");
  assert.equal(ui.timers.size, 0);
});

test("already verified start adopts a matching guest in the active room without polling", async t => {
  const room = { code: "abcd", userId: "p_leaf", state: { revision: 1, status: "active", source: "web", world: "Windia",
    spots: [{ occupant: { id: "guest_leaf", ign: "Leaf" } }], queue: [] } };
  const ui = await whisperDialog(t, [{ status: "verified", verifiedToken: "existing" }, { http: 409 }], room);
  assert.equal(ui.calls[1].path, "/api/web/rooms/abcd/action");
  assert.equal(ui.calls[1].body.action, "adopt_guest");
  assert.equal(ui.calls[1].body.actor.verifiedToken, "existing");
  assert.equal(ui.timers.size, 0);
});

test("whisper countdown accepts ISO dates, epoch seconds and relative expiry", async t => {
  const ui = await whisperDialog(t, [
    { ...whisper, expiresAt: new Date(whisper.expiresAt).toISOString() },
    { ...whisper, expiresAt: (whisper.expiresAt - 60000) / 1000 },
    { ...whisper, expiresAt: undefined, expiresIn: "125" },
    { ...whisper, expiresAt: "invalid", expiresIn: 60 },
  ]);
  const countdown = () => ui.find(".expires")[0].textContent;
  assert.equal(countdown(), "Expires in 15m 0s");
  await ui.poll();
  assert.equal(countdown(), "Expires in 14m 0s");
  await ui.poll();
  assert.equal(countdown(), "Expires in 2m 5s");
  await ui.poll();
  assert.equal(countdown(), "Expires in 1m 0s");
});

test("transient poll and swap outages keep the same code and polling until success", async t => {
  const outage = { http: 503, code: "VERIFY_UNAVAILABLE" };
  const ui = await whisperDialog(t, [whisper, outage, outage, { http: 503, code: "NO_SCANNER" },
    new Error("timeout"), { status: "verified", verifiedToken: "recovered" }]);
  const [pollTimer, clockTimer] = ui.timers.keys();
  for (const action of ["poll", "swap", "poll", "poll"]) {
    if (action === "swap") await ui.click("Try another Scanner");
    else await ui.poll();
    assert.ok(ui.find(".error")[0].textContent);
    assert.equal(ui.find("code")[1].children[0], whisper.code);
    assert.deepEqual([...ui.timers.keys()], [pollTimer, clockTimer]);
  }
  await ui.poll();
  assert.equal(verifiedTokenFor(leaf, ui.storage.get("ml_verified_tokens")), "recovered");
  assert.equal(ui.timers.size, 0);
});

test("check token stays in memory across polls, rate limits and swaps until swap verifies", async t => {
  const checkToken = "signed-check-only";
  const limit = { http: 429, error: "Please slow down" };
  const ui = await whisperDialog(t, [{ ...whisper, checkToken }, whisper, limit, limit,
    { status: "verified", verifiedToken: "swap-pass" }]);
  const body = { ...ui.calls[0].body, code: whisper.code, checkToken };
  assert.equal("checkToken" in ui.calls[0].body, false);
  await ui.poll();
  for (const action of ["swap", "poll"]) {
    if (action === "swap") await ui.click("Try another Scanner");
    else await ui.poll();
    assert.equal(ui.find(".error")[0].textContent, limit.error);
    assert.equal(ui.find("code")[1].children[0], whisper.code);
    assert.equal(ui.timers.size, 2);
  }
  assert.ok([...ui.storage.values()].every(value => !value.includes(checkToken)));
  await ui.click("Try another Scanner");
  for (const call of ui.calls.slice(1)) assert.deepEqual(call.body, body);
  assert.equal(verifiedTokenFor(leaf, ui.storage.get("ml_verified_tokens")), "swap-pass");
  assert.match(ui.find(".verify-success")[0].children[0], /✓ Verified/);
  assert.equal(ui.timers.size, 0);
  assert.ok([...ui.storage.values()].every(value => !value.includes(checkToken)));
});

test("swap expiry clears the old check token before a fresh start", async t => {
  const ui = await whisperDialog(t, [{ ...whisper, checkToken: "old" }, { status: "expired" },
    { ...whisper, checkToken: "fresh" }, whisper]);
  await ui.click("Try another Scanner");
  assert.equal(ui.timers.size, 0);
  await ui.click("Get new code");
  assert.deepEqual(ui.calls[2].body, ui.calls[0].body);
  await ui.poll();
  assert.equal(ui.calls[3].body.checkToken, "fresh");
});

test("swap conflict immediately polls for a whisper that already verified", async t => {
  const ui = await whisperDialog(t, [whisper, { http: 409 }, { status: "verified", verifiedToken: "claimed" }]);
  await ui.click("Try another Scanner");
  assert.deepEqual(ui.calls.map(c => c.path), ["/api/web/verify/start", "/api/web/verify/swap", "/api/web/verify/poll"]);
  assert.deepEqual(ui.calls[2].body, ui.calls[1].body);
  assert.equal(verifiedTokenFor(leaf, ui.storage.get("ml_verified_tokens")), "claimed");
  assert.equal(ui.timers.size, 0);
});

test("poll 404 expires the code and offers a new one", async t => {
  const ui = await whisperDialog(t, [whisper, { http: 404 }, whisper]);
  await ui.poll();
  assert.equal(ui.timers.size, 0);
  await ui.click("Get new code");
  assert.equal(ui.calls[2].path, "/api/web/verify/start");
});

test("poll 403 stops both timers and reports the session mismatch", async t => {
  const ui = await whisperDialog(t, [whisper, { http: 403, error: "Session mismatch" }]);
  await ui.poll();
  assert.equal(ui.find(".error")[0].children[0], "Session mismatch");
  assert.equal(ui.timers.size, 0);
  ui.hide(true);
  ui.hide(false);
  assert.equal(ui.calls.length, 2);
});

test("New code restarts with identity only, blocks overlapping checks and replaces the whisper token", async t => {
  const next = Promise.withResolvers();
  const fresh = { ...whisper, scanner: "Birch", code: "LOUNGE-123456", checkToken: "second", expiresAt: whisper.expiresAt - 60000 };
  const ui = await whisperDialog(t, [{ ...whisper, checkToken: "first" }, next.promise, fresh]);
  const [oldPoll] = ui.timers.keys();
  const retry = ui.click("New code");
  assert.equal(ui.timers.size, 0);
  for (const label of ["Check now", "Try another Scanner", "New code"]) {
    assert.equal(ui.find("button").find(b => b.children.includes(label)).disabled, true);
    await ui.click(label);
  }
  await oldPoll();
  assert.equal(ui.calls.length, 2);
  assert.equal(ui.calls[1].path, "/api/web/verify/start");
  assert.deepEqual(ui.calls[1].body, ui.calls[0].body);
  next.resolve(fresh);
  await retry;
  assert.deepEqual(ui.find("code").map(n => n.children[0]), ["/w Birch", fresh.code]);
  assert.equal(ui.find(".expires")[0].textContent, "Expires in 14m 0s");
  assert.equal(ui.timers.size, 2);
  await ui.poll();
  assert.deepEqual(ui.calls[2].body, { ...ui.calls[0].body, code: fresh.code, checkToken: "second" });
});

test("New code keeps the previous challenge after rate limits or outages and accepts immediate verification", async t => {
  const original = { ...whisper, checkToken: "first" };
  const ui = await whisperDialog(t, [original, { http: 429, error: "Slow down" }, original,
    { http: 503, code: "NO_SCANNER" }, original, { status: "verified", verifiedToken: "retry-pass" }]);
  for (const i of [2, 4]) {
    await ui.click("New code");
    assert.ok(ui.find(".error")[0].textContent);
    assert.equal(ui.find("code")[1].children[0], original.code);
    assert.equal(ui.timers.size, 2);
    await ui.poll();
    assert.deepEqual(ui.calls[i].body, { ...ui.calls[0].body, code: original.code, checkToken: "first" });
  }
  await ui.click("New code");
  assert.equal(verifiedTokenFor(leaf, ui.storage.get("ml_verified_tokens")), "retry-pass");
  assert.equal(ui.timers.size, 0);
});

test("a failed swap keeps the current Scanner and code usable", async t => {
  const ui = await whisperDialog(t, [whisper, { http: 503, code: "NO_SCANNER" }, whisper]);
  await ui.click("Try another Scanner");
  assert.match(ui.find(".error")[0].textContent, /No other Scanner/);
  assert.equal(ui.find("code")[0].children[0], "/w Islandbee");
  await ui.poll();
  assert.equal(ui.calls[2].body.code, whisper.code);
});

test("swap updates the whisper target, manual check expires and retry starts fresh", async t => {
  const ui = await whisperDialog(t, [{ ...whisper, checkToken: "original" }, { ...whisper, scanner: "Birch", code: "LOUNGE-000001" },
    { status: "expired" }, whisper]);
  const swap = ui.click("Try another Scanner");
  assert.ok(ui.find("button").find(b => b.children.includes("Try another Scanner")).disabled);
  await swap;
  assert.equal(ui.calls[1].path, "/api/web/verify/swap");
  assert.deepEqual(ui.calls[1].body, { ...ui.calls[0].body, code: whisper.code, checkToken: "original" });
  assert.equal(ui.find("code")[0].children[0], "/w Birch");
  assert.equal(ui.find("code")[1].children[0], "LOUNGE-000001");
  await ui.click("Check now");
  assert.equal(ui.calls[2].body.code, "LOUNGE-000001");
  assert.equal(ui.calls[2].body.checkToken, "original");
  assert.equal(ui.timers.size, 0);
  await ui.click("Get new code");
  assert.deepEqual(ui.calls[3].body, ui.calls[0].body);
  assert.equal(ui.timers.size, 2);
  ui.close();
  assert.equal(ui.timers.size, 0);
});

test("scanner and service outages offer retry, claimed names stop verification", async t => {
  const ui = await whisperDialog(t, [{ http: 503, code: "NO_SCANNER" }, { http: 503, code: "VERIFY_UNAVAILABLE" }, { http: 409 }]);
  assert.match(ui.find(".error")[0].children[0], /No Scanner.*Windia/);
  await ui.click("Try again");
  assert.match(ui.find(".error")[0].children[0], /temporarily unavailable/);
  await ui.click("Try again");
  assert.match(ui.find(".error")[0].children[0], /another player/);
  assert.equal(ui.timers.size, 0);
});

test("hidden tabs pause, resume immediately and ignore late verification after close", async t => {
  const late = Promise.withResolvers();
  const ui = await whisperDialog(t, [whisper, whisper, late.promise]);
  ui.hide(true);
  assert.equal(ui.timers.size, 0);
  ui.hide(false);
  await settle();
  assert.equal(ui.calls[1].path, "/api/web/verify/poll");
  const pending = ui.poll();
  ui.close();
  assert.ok(ui.calls[2].signal.aborted);
  late.resolve({ status: "verified", verifiedToken: "late" });
  await pending;
  assert.equal(ui.storage.has("ml_verified_tokens"), false);
  assert.equal(ui.timers.size, 0);
});

test("a verified first-time web visitor can adopt a guest before getting a room session", async () => {
  const current = { code: "party", userId: null, token: null, selected: [], state: {
    revision: 1, status: "active", source: "web", world: "Windia", queue: [],
    spots: [{ occupant: { id: "guest_leaf", ign: "Leaf" } }],
  } };
  const calls = [];
  const api = liveRoom(current, async (path, body, token) => {
    calls.push([path, body.action, body.actor.id, token]);
    return { userId: "p_leaf", sessionToken: "signed", state: { ...current.state, revision: 2,
      spots: [{ occupant: { id: "p_leaf", ign: "Leaf" } }] } };
  });
  await api.adopt({ ...leaf, verified: true, verifiedToken: "pass" });
  const clientId = api.storage.get("ml_player_id");
  assert.match(clientId, /^web_/);
  assert.deepEqual(calls, [["/rooms/party/action", "adopt_guest", clientId, null]]);
  assert.equal(current.userId, "p_leaf");
  assert.equal(current.token, "signed");
});

test("guest adoption reports real failures but ignores claims already taken", async () => {
  for (const [status, message, expected] of [[404, "Missing guest", 0], [409, "Already claimed", 0], [403, "Pass expired", 1], [503, "Unavailable", 1]]) {
    const current = { userId: "p_leaf", state: { revision: 1, status: "active", source: "web", world: "Windia",
      spots: [{ occupant: { id: "guest_leaf", ign: "Leaf" } }], queue: [] } };
    let attempts = 0;
    const { notices, adopt } = liveRoom(current, async () => {
      attempts++;
      throw Object.assign(new Error(message), { status });
    });
    await adopt({ ign: "Leaf", world: "Windia", verified: true, verifiedToken: "pass" });
    assert.equal(attempts, 1);
    assert.equal(notices.length, expected);
    if (expected) assert.ok(notices[0].includes(message));
  }
});

test("narrow phone nudges and drags save normalized coordinates independent of pin width", async () => {
  const spot = { index: 0, x: .8, y: .4, label: "Right", note: "Cleric preferred" };
  const current = { canManage: true, state: { status: "active", revision: 1, spots: [spot] } };
  const edits = [];
  let flush;
  const { dragPin } = liveRoom(current, async (_, body) => {
    edits.push(body.spots[0]);
    return { state: current.state };
  }, { setTimeout(fn) { flush = fn; return 1; }, clearTimeout() {} });
  const pin = { classList: { add() {}, remove() {} }, style: { setProperty() {} },
    offsetWidth: 135, offsetHeight: 40, setPointerCapture() {}, hasPointerCapture: () => true, focus() {} };
  dragPin(current, pin, { clientWidth: 160, clientHeight: 300 }, { ...spot }, () => {});
  pin.onkeydown({ key: "ArrowDown", preventDefault() {} });
  flush();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(edits[0].x, .8);
  const event = { button: 0, isPrimary: true, pointerId: 1, clientX: 110, clientY: 110 };
  pin.onpointerdown(event);
  pin.onpointermove({ ...event, clientX: 320, clientY: -60 });
  pin.onpointerup({ ...event, type: "pointerup" });
  assert.equal(edits[1].x, .95);
  assert.equal(edits[1].y, .05);
  assert.deepEqual(edits.map(s => s.note), [spot.note, spot.note]);
});

test("a pressed room control survives updates through the click and flushes after release or cancel", () => {
  for (const release of ["pointerup", "pointercancel"]) {
    const current = { state: { status: "active" } };
    const callbacks = [];
    const { trackRoomPointer, tryRender, events } = liveRoom(current, null, { setTimeout(fn) { callbacks.push(fn); } });
    const view = new EventTarget();
    trackRoomPointer(view);
    const pointer = type => Object.assign(new Event(type), { pointerId: 3, isPrimary: true, button: 0 });
    view.dispatchEvent(pointer("pointerdown"));
    tryRender(current);
    tryRender(current);
    assert.equal(current.renderPending, true);
    events.dispatchEvent(pointer(release));
    assert.equal(current.renders, undefined);
    assert.equal(callbacks.length, 1);
    callbacks[0]();
    assert.equal(current.renders, 1);
  }
});

test("drag auto-scroll speeds up toward either viewport edge and idles in the middle", () => {
  assert.equal(dragAutoScrollDelta(400, 800), 0);
  assert.equal(dragAutoScrollDelta(110, 800), 0);
  assert.equal(dragAutoScrollDelta(710, 800), 0);
  assert.equal(dragAutoScrollDelta(109, 800), -1);
  assert.equal(dragAutoScrollDelta(55, 800), -9);
  assert.equal(dragAutoScrollDelta(0, 800), -18);
  assert.equal(dragAutoScrollDelta(-40, 800), -18);
  assert.equal(dragAutoScrollDelta(711, 800), 1);
  assert.equal(dragAutoScrollDelta(800, 800), 18);
  assert.equal(dragAutoScrollDelta(900, 800), 18);
});

test("a queue drag owns the only auto-scroll loop and every way of ending it cancels the loop", () => {
  const current = { canManage: true, state: { status: "active" } };
  const frames = new Map();
  const scrolls = [];
  let ids = 0;
  const { makeDraggable, events } = liveRoom(current, null);
  Object.assign(events, {
    innerHeight: 800,
    scrollBy({ top }) { scrolls.push(top); },
    requestAnimationFrame(fn) { frames.set(++ids, fn); return ids; },
    cancelAnimationFrame(id) { frames.delete(id); },
  });
  const node = { classList: { add() {} } };
  makeDraggable(current, node, { buddy: { name: "Maple" } });
  const fire = (type, fields) => events.dispatchEvent(Object.assign(new Event(type), fields));
  const start = () => node.ondragstart({ dataTransfer: { setData() {} } });
  const tick = () => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach(fn => fn());
  };

  fire("dragover", { clientY: 0 });
  assert.equal(frames.size, 0);
  for (const end of ["dragend", "drop", "blur", "visibilitychange", "lost source"]) {
    start();
    fire("dragover", { clientY: 0 });
    fire("dragover", { clientY: 0 });
    assert.equal(frames.size, 1);
    tick();
    assert.equal(scrolls.pop(), -18);
    // A live update or room change drops the drag without any event.
    if (end === "lost source") {
      current.drag = null;
      tick();
    } else fire(end);
    assert.equal(frames.size, 0, end);
    fire("dragover", { clientY: 0 });
    assert.equal(frames.size, 0, end);
  }
  start();
  fire("dragover", { clientY: 800 });
  fire("dragleave", { relatedTarget: null });
  tick();
  assert.deepEqual([frames.size, scrolls.length], [0, 0]);
});

function discordLink(t, hash, reply, current = null) {
  mockDocument(t);
  const welcome = Object.assign(new EventTarget(), { hidden: false, dataset: {} });
  document.getElementById = id => id === "tourWelcome" ? welcome : null;
  const location = new URL("https://maplelounge.app/?keep=1" + hash);
  const calls = [], rooms = [], tabs = [];
  const api = liveRoom(current, null, {
    location, AbortSignal,
    history: { replaceState(_, title, path) { location.href = new URL(path, location).href; } },
    async fetch(url, options) {
      calls.push({ url, method: options.method, body: JSON.parse(options.body), hash: location.hash });
      if (reply instanceof Error) throw reply;
      const data = await reply;
      return Response.json(data, { status: data.http || 200 });
    },
  });
  api.storage.set("ml_player_id", "web_test");
  api.mockNavigation(tab => tabs.push(tab), route => rooms.push({ ...route }));
  return { ...api, calls, rooms, tabs, location, welcome };
}

test("standalone Discord sync strips before POST, deduplicates and activates the verified profile", async t => {
  const hash = "#sync-pass=test%2Esigned";
  const ui = discordLink(t, hash, { ok: true, ...leaf, verifiedToken: "fresh", level: 91,
    guild: { name: "Trees", emblem: "https://classicrank.com/assets/guildmarks/../bad.png" } });
  ui.setProfile({ ...leaf, job: "Mage", level: 90, photoUrl: "https://classicrank.com/photos/123.png" });
  ui.setProfile({ ...leaf, ign: "Oak" });
  ui.handleQueueLink(true);
  assert.equal(ui.location.href, "https://maplelounge.app/?keep=1#queue");
  assert.deepEqual(ui.tabs, ["queues"]);
  ui.location.hash = hash;
  ui.handleQueueLink();
  await settle();
  assert.deepEqual(ui.calls, [{ url: "https://maplelounge.app/api/web/verify/handoff", method: "POST",
    body: { token: "test.signed", ownerId: "web:web_test" }, hash: "#queue" }]);
  const expected = { ...leaf, job: "Mage", level: 91, photoUrl: "https://classicrank.com/photos/123.png", guild: { name: "Trees" } };
  assert.deepEqual(JSON.parse(ui.storage.get("ml_characters")), [expected, { ...leaf, ign: "Oak" }]);
  assert.deepEqual(JSON.parse(ui.storage.get("ml_character")), { ...expected, verified: true, verifiedToken: "fresh" });
  assert.equal(JSON.parse(ui.storage.get("ml_verified_tokens"))["leaf:Windia"], "fresh");
  assert.equal(ui.storage.get("ml_tour_seen"), "1");
  assert.equal(ui.welcome.hidden, true);
  assert.match(ui.notices[0], /Synced verified character Leaf/);
});

for (const token of ["room.signed", null]) {
  test("Open in Web cleans both credentials and opens immediately with room token " + token, async t => {
    const ui = discordLink(t, "#queue/dcABC?" + (token ? "t=" + token + "&" : "") + "vp=verify",
      { ok: true, ...leaf, verifiedToken: "fresh" });
    ui.handleQueueLink(Boolean(token));
    assert.equal(ui.location.hash, "#queue/dcabc");
    assert.equal(ui.calls[0].hash, "#queue/dcabc");
    assert.equal(ui.calls[0].body.token, "verify");
    assert.equal(ui.rooms[0].token, token);
    assert.equal(ui.rooms[0].code, "dcabc");
    await settle();
    assert.equal(JSON.parse(ui.storage.get("ml_character")).verifiedToken, "fresh");
  });
}

for (const [reply, reason] of [[{ http: 401, code: "HANDOFF_EXPIRED" }, /expired/],
  [{ http: 403, code: "HANDOFF_REVOKED" }, /revoked.*run \/map verify in Discord for a fresh link/],
  [{ http: 429 }, /Too many/], [new Error("offline"), /sync from Discord/]]) {
  test("failed Discord sync leaves storage untouched and room open " + reason, async t => {
    const ui = discordLink(t, "#queue/test?t=room&vp=bad", reply);
    ui.handleQueueLink();
    await settle();
    assert.equal(ui.rooms[0].token, "room");
    assert.match(ui.notices[0], reason);
    assert.deepEqual([...ui.storage.keys()], ["ml_player_id"]);
  });
}

for (const stale of [false, true]) {
  test("locked character requires whisper before saving, stale pass " + stale, async t => {
    mockDocument(t);
    const dialog = Object.assign(document.createElement("dialog"), {
      open: true, close() { this.open = false; this.onclose(); },
    });
    document.getElementById = () => dialog;
    document.addEventListener = () => {};
    const calls = [];
    const ui = liveRoom(null, async (path, body) => {
      calls.push({ path, body });
      if (path.startsWith("/classicrank")) return { character: leaf, isVerifiedBySomeone: !stale };
      if (path.startsWith("/verify/status")) return { verified: true, ownedByCaller: false };
      if (path === "/verify/start") return whisper;
      if (path === "/verify/poll") return { status: "verified", verifiedToken: "mine" };
      throw new Error(path);
    }, { setInterval: () => 1, clearInterval() {} });
    ui.storage.set("ml_player_id", "web_test");
    if (stale) ui.storage.set("ml_verified_tokens", JSON.stringify({ "leaf:Windia": "old" }));
    const form = Object.assign(document.createElement("form"), { isConnected: true });
    const link = ui.characterLookup(form, { value: leaf.ign }, { value: leaf.world, addEventListener() {} });
    assert.equal(await link(), undefined);
    assert.equal(ui.storage.has("ml_character"), false);
    assert.equal(ui.storage.has("ml_characters"), false);
    const verify = descendants(form, "button")[0];
    assert.equal(verify.children[0], "Verify via Whisper");
    assert.equal(document.activeElement, verify);
    verify.onclick();
    await settle();
    assert.equal(calls.at(-1).path, "/verify/start");
    assert.deepEqual({ ...calls.at(-1).body }, { ...leaf, ownerId: "web:web_test" });
    assert.deepEqual(descendants(dialog, "code").map(c => c.children[0]), ["/w Islandbee", whisper.code]);
    assert.equal(ui.storage.has("ml_character"), false);
    await descendants(dialog, "button").find(b => b.children.includes("Check now")).onclick();
    assert.equal(dialog.open, false);
    assert.deepEqual(JSON.parse(ui.storage.get("ml_characters")), [leaf]);
    assert.deepEqual(JSON.parse(ui.storage.get("ml_character")), { ...leaf, verified: true, verifiedToken: "mine" });
    assert.equal(JSON.parse(ui.storage.get("ml_verified_tokens"))["leaf:Windia"], "mine");
  });
}

const syncToken = character => "mlh1." + Buffer.from(JSON.stringify({
  ign: character.ign, w: character.world,
})).toString("base64url") + ".signature";

function fillCharacters(ui) {
  for (let i = 0; i < 8; i++) ui.setProfile({ ...leaf, ign: "Oak" + i });
}

test("a full character list blocks handoff before redemption but allows a saved IGN", async t => {
  const ui = discordLink(t, "#sync-pass=" + syncToken(leaf), { ok: true, ...leaf, ign: "Oak1", verifiedToken: "fresh" });
  fillCharacters(ui);
  ui.handleQueueLink(true);
  assert.equal(ui.calls.length, 0);
  assert.match(ui.notices[0], /8 saved characters.*map verify/);
  assert.equal(ui.welcome.dataset.syncing, undefined);
  ui.location.hash = "#sync-pass=" + syncToken({ ...leaf, ign: "oak1" });
  ui.handleQueueLink();
  await settle();
  assert.equal(ui.calls.length, 1);
  assert.equal(JSON.parse(ui.storage.get("ml_character")).ign, "Oak1");
});

test("late sync stores metadata and pass while preserving the manual selection and room fragment", async t => {
  const pending = Promise.withResolvers();
  const ui = discordLink(t, "#sync-pass=test", pending.promise, { code: "demo" });
  ui.handleQueueLink();
  assert.equal(ui.location.hash, "#queue/demo");
  assert.equal(ui.welcome.dataset.syncing, "1");
  ui.setProfile({ ...leaf, ign: "Oak" });
  pending.resolve({ ok: true, ...leaf, job: "Mage", verifiedToken: "fresh" });
  await settle();
  assert.equal(JSON.parse(ui.storage.get("ml_character")).ign, "Oak");
  assert.equal(JSON.parse(ui.storage.get("ml_characters"))[1].job, "Mage");
  assert.equal(JSON.parse(ui.storage.get("ml_verified_tokens"))["leaf:Windia"], "fresh");
  assert.equal(ui.welcome.dataset.syncing, undefined);
});

test("only bundled expired sync notices are silent for a locally verified target", async t => {
  const token = syncToken(leaf);
  const ui = discordLink(t, "#queue/demo?vp=" + token, { http: 401, code: "HANDOFF_EXPIRED" });
  ui.storage.set("ml_verified_tokens", JSON.stringify({ "leaf:Windia": "mine" }));
  ui.handleQueueLink();
  await settle();
  assert.equal(ui.notices.length, 0);
  ui.location.hash = "#sync-pass=" + token;
  ui.handleQueueLink();
  await settle();
  assert.match(ui.notices[0], /expired.*map verify/);
});

function ownershipForm(t, { conflict = false, room = null, request } = {}) {
  mockDocument(t);
  const create = document.createElement;
  document.createElement = tag => Object.assign(create(tag), {
    isConnected: true, querySelector() { return null; }, addEventListener() {}, add() {},
  });
  const dialog = Object.assign(create("dialog"), {
    showModal() { this.open = true; },
    close() { this.open = false; this.onclose(); },
  });
  const welcome = Object.assign(new EventTarget(), { dataset: {} });
  const view = create("div");
  document.getElementById = id => ({ queueDialog: dialog, queueView: view, tourWelcome: welcome })[id];
  document.body = { dataset: { tab: "queues" } };
  document.addEventListener = () => {};
  const timers = new Map(), calls = [];
  const ui = liveRoom(room, async (path, body, token) => {
    calls.push(path);
    if (path.startsWith("/classicrank")) return { character: leaf, isVerifiedBySomeone: true };
    if (path === "/verify/start") {
      if (conflict) throw Object.assign(new Error("Conflict"), { status: 409 });
      return whisper;
    }
    if (path === "/verify/poll") return { status: "verified", verifiedToken: "mine" };
    if (request) return request(path, body, token);
    throw new Error(path);
  }, {
    history: { pushState() {} },
    Option: class {},
    setInterval(fn, ms) { timers.set(fn, ms); return fn; },
    clearInterval(fn) { timers.delete(fn); },
  });
  ui.storage.set("ml_player_id", "web_test");
  const find = selector => descendants(dialog, selector);
  return { ...ui, find, calls, dialog, timers, view,
    async submit() {
      find("input").at(-1).value = leaf.ign;
      await find("form")[0].onsubmit({ preventDefault() {} });
    },
    async verify() {
      find("button").find(b => b.children.includes("Verify via Whisper")).onclick();
      await settle();
    },
    poll() { return [...timers].find(([, ms]) => ms === 2500)[0](); },
  };
}

test("full list prevents a new whisper challenge", async t => {
  const ui = ownershipForm(t);
  fillCharacters(ui);
  ui.linkProfile("Windia", () => assert.fail());
  await ui.submit();
  assert.equal(ui.find(".ownership")[0].children.length, 0);
  assert.match(ui.find(".error").at(-1).textContent, /save up to 8/);
  assert.equal(ui.calls.length, 1);
});

test("capacity reached during whisper stops polling and retains the issued pass", async t => {
  const ui = ownershipForm(t);
  ui.linkProfile("Windia", () => assert.fail());
  await ui.submit();
  await ui.verify();
  fillCharacters(ui);
  await ui.poll();
  assert.equal(ui.timers.size, 0);
  assert.match(ui.find(".error")[0].children[0], /save up to 8/);
  assert.equal(JSON.parse(ui.storage.get("ml_verified_tokens"))["leaf:Windia"], "mine");
});

test("room linking resumes once after whisper success", async t => {
  const ui = ownershipForm(t);
  let joins = 0;
  ui.linkProfile("Windia", () => joins++);
  await ui.submit();
  await ui.verify();
  assert.equal(joins, 0);
  await ui.poll();
  assert.equal(joins, 1);
  assert.equal(ui.dialog.open, false);
});

test("new queue restores the custom draft after whisper verification", async t => {
  const ui = ownershipForm(t);
  ui.newQueue("custom");
  const values = ["Forest", "Left, Right", "12"];
  values.forEach((value, i) => { ui.find("input")[i].value = value; });
  await ui.submit();
  await ui.verify();
  await ui.poll();
  assert.equal(ui.dialog.open, true);
  assert.equal(ui.find("select")[0].value, "custom");
  assert.deepEqual(ui.find("input").map(node => node.value), [...values, leaf.ign]);
  assert.equal(ui.find("input").at(-1).disabled, true);
});

test("ownership start conflict suggests Discord verification", async t => {
  const ui = ownershipForm(t, { conflict: true });
  ui.linkProfile("Windia", () => assert.fail());
  await ui.submit();
  await ui.verify();
  assert.match(ui.find(".error")[0].children[0], /map verify.*Sync/);
});

test("a delayed Zenith sync cannot replace the Windia creator of an open queue draft", async t => {
  const pending = Promise.withResolvers();
  let created;
  const ui = ownershipForm(t, { request(path, body) {
    if (path === "/verify/handoff") return pending.promise;
    if (path === "/rooms") {
      created = body;
      return { code: "demo" };
    }
  } });
  ui.mockNavigation(() => {}, () => {});
  ui.setProfile({ ...leaf, verified: true, verifiedToken: "leaf-pass" });
  const syncing = ui.redeemHandoff("oak-sync");
  ui.newQueue("custom");
  ui.find("input")[0].value = "Forest";
  assert.equal(ui.find("input").at(-1).disabled, true);
  pending.resolve({ ign: "Oak", world: "Zenith", verifiedToken: "oak-pass" });
  await syncing;
  assert.equal(JSON.parse(ui.storage.get("ml_character")).ign, "Oak");
  await ui.find("form")[0].onsubmit({ preventDefault() {} });
  assert.equal(created.world, "Windia");
  assert.equal(created.creator.name, "Leaf");
  assert.equal(created.creator.ign, "Leaf");
  assert.equal(created.creator.verifiedToken, "leaf-pass");
});

test("whisper verification with a matching guest seat resumes only the explicit join", async t => {
  const room = { code: "demo", selected: [], state: {
    status: "active", source: "web", world: "Windia", revision: 1, queue: [],
    spots: [{ index: 0, label: "Left", occupant: { id: "guest_leaf", ign: "Leaf" } }],
  } };
  const actions = [];
  const ui = ownershipForm(t, { room, request(path, body) {
    if (path === "/rooms/demo") return { state: room.state, canManage: false };
    actions.push(body);
    return { state: room.state };
  } });
  ui.quickBar(room).children.at(-1).onclick();
  await ui.submit();
  await ui.verify();
  await ui.poll();
  await settle();
  assert.deepEqual(actions.map(body => body.action), ["join"]);
  assert.equal(actions[0].actor.verifiedToken, "mine");
});

test("a newer permission snapshot cannot adopt a guest during a whisper-resumed join", async t => {
  const room = { code: "demo", selected: [], state: {
    status: "active", source: "web", world: "Windia", revision: 1, queue: [],
    spots: [{ index: 0, label: "Left", occupant: { id: "guest_leaf", ign: "Leaf" } }],
  } };
  const refresh = Promise.withResolvers();
  const join = Promise.withResolvers();
  const actions = [];
  const ui = ownershipForm(t, { room, request(path, body) {
    if (path === "/rooms/demo") return refresh.promise;
    actions.push(body.action);
    return join.promise;
  } });
  ui.quickBar(room).children.at(-1).onclick();
  await ui.submit();
  await ui.verify();
  await ui.poll();
  await settle();
  assert.deepEqual(actions, ["join"]);
  refresh.resolve({ state: { ...room.state, revision: 2 }, canManage: false });
  await settle();
  assert.equal(room.state.revision, 2);
  assert.deepEqual(actions, ["join"]);
  join.resolve({ state: { ...room.state, revision: 3, spots: [{ occupant: { id: "p_leaf", ign: "Leaf" } }] },
    userId: "p_leaf", sessionToken: "signed" });
  await settle();
  assert.equal(room.userId, "p_leaf");
  assert.deepEqual(actions, ["join"]);
});

for (const canManage of [true, false]) {
  test(`lobby ${canManage ? "opens a closed room for a manager" : "explains closure to a viewer"}`, async t => {
    const opened = [];
    const ui = ownershipForm(t, { request: () => ({ state: { status: "closed" }, userId: "p_leaf", canManage }) });
    ui.session.set("ml_queue_token_demo", "signed");
    ui.mockNavigation(() => {}, (route, data) => opened.push([route.code, data.roomToken]));
    ui.lobby();
    const form = descendants(ui.view, ".join-link")[0];
    descendants(form, "input")[0].value = "demo";
    await form.onsubmit({ preventDefault() {} });
    assert.deepEqual(opened, canManage ? [["demo", "signed"]] : []);
    assert.equal(ui.session.has("ml_queue_token_demo"), canManage);
    if (!canManage) assert.match(descendants(ui.view, ".error")[0].textContent, /This queue has closed/);
  });
}

test("lobby retry keeps the room credential and redeems a pasted pass only once", async t => {
  const tokens = [], handoffs = [], opened = [];
  const ui = ownershipForm(t, { request(path, body, token) {
    if (path === "/verify/handoff") {
      handoffs.push(body.token);
      return { ...leaf, verifiedToken: "mine" };
    }
    tokens.push(token);
    if (tokens.length === 1) throw new Error("Offline");
    return { userId: "p_leaf", state: { status: "active" } };
  } });
  ui.mockNavigation(() => {}, route => opened.push(route.code));
  ui.lobby();
  const form = descendants(ui.view, ".join-link")[0];
  const input = descendants(form, "input")[0];
  const link = "https://maplelounge.app/#queue/demo?t=room.signed";
  input.value = link + "&vp=sync.signed";
  await form.onsubmit({ preventDefault() {} });
  assert.equal(input.value, link);
  await form.onsubmit({ preventDefault() {} });
  assert.deepEqual(handoffs, ["sync.signed"]);
  assert.deepEqual(tokens, ["room.signed", "room.signed"]);
  assert.deepEqual(opened, ["demo"]);
});

test("togglePreference with allowNone requires an explicit choice and collapses all-spots to Any", () => {
  assert.deepEqual(togglePreference(null, 1, 4, true), [1]);
  assert.equal(togglePreference([1], 1, 4, true), null);
  assert.deepEqual(togglePreference(null, null, 4, true), []);
  assert.equal(togglePreference([], null, 4, true), null);
  assert.deepEqual(togglePreference([0, 1, 2], 3, 4, true), []);
});

test("leader display renders in .leader-bar on top of all platforms in roomRoster", t => {
  const { api, current } = leadershipRoom(t);
  const roster = api.roomRoster(current);
  const barIdx = roster.children.findIndex(c => c.className === "leader-bar");
  const spotsIdx = roster.children.findIndex(c => c.className === "spots");
  assert.ok(barIdx >= 0 && spotsIdx > barIdx);
  assert.equal(roster.children[barIdx].querySelector(".leader").children.at(-1), "Leader: Oak");
  assert.equal(api.roomHeader(current).querySelector(".leader"), null);
});

test("live socket updates mid-drag defer DOM replacement so dropping a buddy still adds them", async t => {
  const { api, current, view, state, socket, requests } = pendingRoom(t);
  api.mount([]);
  const open = { ...state, revision: 2, spots: [state.spots[0], { index: 1, label: "Bot" }], spotHistory: [stint("Ivy", 20)] };
  socket(open);
  const chip = view.querySelector(".chip");
  chip.ondragstart({ dataTransfer: { setData() {} } });
  assert.ok(current.drag);
  // A live update arrives mid-drag; render must defer instead of wiping current.drag
  socket({ ...open, revision: 3, ch: 9 });
  assert.ok(current.drag);
  assert.equal(current.renderPending, true);
  descendants(view, ".spot-group")[1].ondrop({ preventDefault() {} });
  assert.equal(requests[0].body.action, "add_guest");
  assert.equal(requests[0].body.guest.ign, "Ivy");
  assert.equal(requests[0].body.spotIndex, 1);
  requests[0].resolve({ state: { ...open, revision: 4 } });
  await settle();
});

test("Add Player falls back to the typed IGN when ClassicRank lookup fails", async t => {
  const { api, view, dialog, state, socket, requests, submit } = pendingRoom(t);
  api.mount([]);
  const open = { ...state, revision: 2, spots: [state.spots[0], { index: 1, label: "Bot" }], spotHistory: [stint("Ivy", 20)] };
  socket(open);
  view.querySelector(".chip").onclick();
  dialog.querySelector("input").value = "  FreshChar  ";
  dialog.querySelector("select").value = "1";
  dialog.querySelector("form").isConnected = true;
  const saving = submit();
  requests[0].reject(new Error("ClassicRank unavailable"));
  await settle();
  assert.equal(requests[1].body.action, "add_guest");
  assert.equal(requests[1].body.guest.ign, "FreshChar");
  assert.equal(requests[1].body.spotIndex, 1);
  requests[1].resolve({ state: open });
  await saving;
});

test("incoming leadership claim chimes and sends a desktop notification to the Leader", async t => {
  const { open, update, clock, sounds, alerts, current } = hudRoom(t);
  await open();
  const claim = { requester: { id: "oak", ign: "Oak" }, requestedAt: clock.time, expiresAt: clock.time + 180000 };
  update({ pendingLeaderClaim: claim });
  assert.equal(sounds.length, 1);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].title, /Leadership requested/);
  assert.match(alerts[0].body, /Oak requested Party Leadership.*3 minutes/);
  // Re-sending the same claim does not double-chime; clearing closes the notification
  update({ ch: 8, pendingLeaderClaim: claim });
  assert.equal(sounds.length, 1);
  assert.equal(alerts.length, 1);
  update({ pendingLeaderClaim: null });
  assert.equal(current.leaderClaimNotification, null);
});

test("clicking an open spot action or minimap pin opens Add Player for the Leader", async t => {
  const { api, view, dialog, state, socket } = pendingRoom(t);
  api.mount([]);
  const open = { ...state, revision: 2, spots: [state.spots[0], { index: 1, label: "Bot", x: 0.5, y: 0.8 }] };
  socket(open);
  const openBtn = descendants(view, ".open-info")[0];
  assert.ok(!openBtn.disabled);
  assert.equal(openBtn["aria-label"], "Add player to Bot");
  openBtn.onclick();
  assert.equal(dialog.open, true);
  assert.equal(dialog.querySelector("h2").children[0], "Add Player");
  assert.equal(String(dialog.querySelector("select").value), "1");
  dialog.close();

  const pin = descendants(view, ".pin").find(p => p.classList.contains("open"));
  assert.ok(pin);
  pin.onclick({ detail: 1 });
  assert.equal(dialog.open, true);
  assert.equal(dialog.querySelector("h2").children[0], "Add Player");
  assert.equal(String(dialog.querySelector("select").value), "1");
});

test("Mini HUD renders ClassicRank avatars on player rows and preserves them across ticks", async t => {
  const { open, update, windows } = hudRoom(t);
  await open();
  update({ queue: [{ user: { id: "oak", ign: "Oak" }, joinedAt: 100 }] });
  const list = windows[0].document.body.querySelector(".hud-list");
  const avatars = descendants(list, ".hud-avatar");
  assert.ok(avatars.length >= 2);
  const imgs = avatars.map(node => node.querySelector("img")).filter(Boolean);
  assert.ok(imgs.some(img => img.src === `https://classicrank.com/api/avatar/windia/${encodeURIComponent(user.ign || user.name)}`));
  assert.ok(imgs.some(img => img.src === "https://classicrank.com/api/avatar/windia/Oak"));
  const firstAvatar = avatars[0];
  assert.equal(firstAvatar.hidden, true);
  assert.deepEqual(firstAvatar.children, [imgs[0]]);
  imgs[0].onload();
  assert.equal(firstAvatar.hidden, false);
  update({ ch: 6 });
  assert.equal(descendants(list, ".hud-avatar")[0], firstAvatar);
  imgs[1].onerror();
  assert.ok(!descendants(list, ".hud-avatar").includes(avatars[1]));
});

test("Mini HUD shows a ticking pending leadership countdown and Cancel button to the requester", async t => {
  const { open, update, clock, windows, api, calls } = hudRoom(t, "oak");
  await open();
  const claim = { requester: { id: "oak", ign: "Oak" }, requestedAt: clock.time, expiresAt: clock.time + 180000 };
  update({ pendingLeaderClaim: claim });
  const list = windows[0].document.body.querySelector(".hud-list");
  const pendingRow = descendants(list, ".hud-pending")[0];
  assert.ok(pendingRow);
  assert.match(pendingRow.querySelector(".hud-name").textContent, /Oak requested Leadership/);
  assert.equal(pendingRow.querySelector(".hud-note").textContent, "transfers in 3m");
  document.querySelectorAll = () => [];
  document.querySelector = () => null;
  clock.time += 15000;
  await api.updateRoomClocks();
  assert.equal(pendingRow.querySelector(".hud-note").textContent, "transfers in 2m 45s");
  await pendingRow.querySelector("button").onclick();
  assert.deepEqual(calls.at(-1), { action: "cancel_leader_claim" });
});

test("a missed offer offers explicit rejoin for that platform without silently enrolling", async t => {
  const { current, state, view, now, socket, requests } = pendingRoom(t);
  current.userId = "waiting";
  current.canManage = false;
  const open = { index: 1, label: "Bot", occupant: null };
  const offered = { ...open, pendingOffer: { user: { id: "waiting", ign: "Ash" }, offeredAt: now - 300000, expiresAt: now } };
  socket({ ...state, revision: 2, spots: [state.spots[0], offered] });
  socket({ ...state, revision: 3, updatedAt: now, spots: [state.spots[0], open] });
  assert.equal(requests.length, 0);
  descendants(view, "button").find(b => b.children.includes("Rejoin at back")).onclick();
  await settle();
  assert.equal(requests[0].body.action, "join");
  assert.deepEqual([...requests[0].body.preferredSpots], [1]);
});

test("one join action per platform and no duplicated controls after joining", async t => {
  const { view, current, state, requests, socket } = pendingRoom(t);
  current.userId = "guest_viewer";
  current.canManage = false;
  const active = {
    ...state,
    status: "active",
    source: "web",
    world: "Windia",
    revision: 2,
    leaderId: "lead",
    spots: [
      { index: 0, label: "Top", occupant: { id: "lead", ign: "Oak" } },
      { index: 1, label: "Bot", occupant: null },
    ],
    queue: [],
  };
  socket(active);
  const joinButtons = descendants(view, ".spot-join-btn");
  assert.equal(joinButtons.length, 2);
  assert.equal(joinButtons[1]["aria-label"], "Join queue for Bot");
  assert.equal(descendants(view, ".open-info")[0]["aria-label"], "Join queue for Bot");
  assert.equal(joinButtons[0].children[0], "+ Join queue");
  joinButtons[0].onclick();
  await settle();
  assert.equal(requests[0].body.action, "join");
  assert.deepEqual([...requests[0].body.preferredSpots], [0]);
  requests[0].resolve({
    state: { ...active, revision: 3, queue: [{ user: { id: "guest_viewer", ign: "Leaf" }, preferredSpots: [0], joinedAt: 1 }] },
    userId: "guest_viewer",
  });
  await settle();
  assert.equal(descendants(view, ".spot-join-btn").length, 0);
  assert.ok(descendants(view, ".pref").length >= 3);
});

test("World Map docks Unsorted and Region Roster to the right sidebar on wide screens", () => {
  const styles = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(styles, /@media \(min-width: 1180px\)[\s\S]*?#worldClockBar\[data-view="map"\]:has\(> #clockUnsorted:not\(\[hidden\]\), > #mapRegionRoster:not\(\[hidden\]\)\)/);
  assert.match(styles, /#clockMapView\s*\{[^}]*grid-column:\s*1;[^}]*position:\s*sticky/);
  assert.match(styles, /#clockUnsorted\s*\{[^}]*grid-column:\s*2/);
});

test("dragging over a spot highlights it with an exact action hint and clears on leave or drop", t => {
  const { api, roster, current } = placementRoom(t);
  const groups = descendants(roster, ".spot-group");
  // Buddy over occupied spot -> Queue hint (.over-queue)
  current.drag = { buddy: { name: "Acorn" } };
  groups[1].ondragover({ preventDefault() {} });
  assert.equal(groups[1].classList.contains("over-queue"), true);
  assert.equal(groups[1].dataset.dropHint, "Queue for 2 · Bottom");
  // Waiter over occupied spot -> Replace warning hint (.over-queue)
  current.drag = { user };
  groups[1].ondragover({ preventDefault() {} });
  assert.equal(groups[1].classList.contains("over-queue"), true);
  assert.equal(groups[1].dataset.dropHint, "Replace Oak");
  // Seated player over occupied spot -> Swap hint (.over)
  current.drag = { user, expectedFromSpot: 0 };
  groups[1].ondragover({ preventDefault() {} });
  assert.equal(groups[1].classList.contains("over"), true);
  assert.equal(groups[1].dataset.dropHint, "Swap with Oak");
  // Leaving clears highlight and hint
  groups[1].ondragleave({ relatedTarget: null });
  assert.equal(groups[1].classList.contains("over"), false);
  assert.equal(groups[1].dataset.dropHint, undefined);
  // Moving across nested children inside the same spot (relatedTarget: null in Chromium) keeps the highlight active
  groups[1].ondragenter({ preventDefault() {} });
  groups[1].ondragenter({ preventDefault() {} });
  groups[1].ondragleave({ relatedTarget: null });
  assert.equal(groups[1].classList.contains("over"), true);
  assert.equal(groups[1].dataset.dropHint, "Swap with Oak");
  groups[1].ondragleave({ relatedTarget: null });
  assert.equal(groups[1].classList.contains("over"), false);
  assert.equal(groups[1].dataset.dropHint, undefined);
  // Buddy over open spot -> Seat hint (.over)
  current.state.spots[0].occupant = null;
  const openGroups = descendants(api.roomRoster(current), ".spot-group");
  current.drag = { buddy: { name: "Acorn" } };
  openGroups[0].ondragover({ preventDefault() {} });
  assert.equal(openGroups[0].classList.contains("over"), true);
  assert.equal(openGroups[0].dataset.dropHint, "Seat on 1 · Top");
});

test("layout scales smoothly for wide screens while keeping mobile full-width", () => {
  const styles = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  const queueCss = readFileSync(new URL("../public/queue.css", import.meta.url), "utf8");
  assert.match(styles, /\.app-shell\s*\{[^}]*max-width:\s*min\(1600px,\s*94vw\)/);
  assert.match(queueCss, /@media \(min-width: 1360px\)[\s\S]*?\.ml \.desk/);
  assert.match(queueCss, /@media \(min-width: 1680px\)[\s\S]*?\.ml \.minimap/);
  assert.match(queueCss, /@media \(max-width: 719px\)[\s\S]*?body\[data-tab\] \.app-shell\s*\{[^}]*max-width:\s*100%/);
});

test("joining queue leaves training time inline until clicked, sets trainMinutes, and renders on waitlist rows", async t => {
  const { view, dialog, current, state, requests, socket } = pendingRoom(t);
  current.userId = "guest_viewer";
  current.canManage = false;
  const active = {
    ...state,
    status: "active",
    source: "web",
    world: "Windia",
    revision: 2,
    leaderId: "lead",
    spots: [
      { index: 0, label: "Top", occupant: { id: "lead", ign: "Oak" }, seatedAt: 1000, pendingOffer: null },
      { index: 1, label: "Bot", occupant: null, seatedAt: null, pendingOffer: null },
    ],
    queue: [],
  };
  socket(active);
  // No inline train-select dropdown clutters the join bar before joining
  assert.equal(descendants(view, ".train-select").length, 0);
  const spotBtn = descendants(view, ".spot-join-btn")[0];
  assert.ok(spotBtn);
  const joining = spotBtn.onclick();
  await settle();
  assert.equal(requests[0].body.action, "join");
  assert.deepEqual([...requests[0].body.preferredSpots], [0]);
  requests[0].resolve({
    state: {
      ...active,
      revision: 3,
      queue: [{ user: { id: "guest_viewer", ign: "Leaf" }, joinedAt: 2000, preferredSpots: [0] }],
    },
    userId: "guest_viewer",
  });
  await joining;
  await settle();
  assert.ok(!dialog.open);
  descendants(view, ".train-btn")[0].onclick();
  assert.equal(dialog.open, true);
  assert.equal(descendants(dialog, "h2")[0].children[0], "How long do you want to train?");
  const twoHr = descendants(dialog, "button").find(b => b.children.includes("~2h"));
  assert.ok(twoHr);
  twoHr.onclick();
  await settle();
  assert.equal(dialog.open, false);
  assert.equal(requests[1].body.action, "set_pref");
  assert.equal(requests[1].body.trainMinutes, 120);
  requests[1].resolve({
    state: {
      ...active,
      revision: 4,
      queue: [{ user: { id: "guest_viewer", ign: "Leaf" }, joinedAt: 2000, preferredSpots: [0], trainMinutes: 120 }],
    },
    userId: "guest_viewer",
  });
  await settle();
  // Waitlist row shows ~2h pill and In Queue bar shows editable ⏰ ~2h button
  assert.deepEqual(descendants(view, ".train-pill").map(p => p.children[0]), ["~2h training"]);
  const editBtn = descendants(view, ".train-btn")[0];
  assert.ok(editBtn);
  assert.equal(editBtn.children[0], "⏰ ~2h");
});

test("dragging a waiter onto themselves dismisses the drag, and dragging onto another waiter reorders the queue", async t => {
  const actions = [];
  const w1 = { id: "p_w1", ign: "Alice" };
  const w2 = { id: "p_w2", ign: "Bob" };
  const state = {
    roomId: "r1",
    status: "active",
    world: "Windia",
    ch: 15,
    mapName: "Rotting Shaft II",
    leaderId: "p_lead",
    leader: { id: "p_lead", ign: "Lead" },
    spots: [
      { index: 0, label: "Top", occupant: { id: "p_lead", ign: "Lead" }, seatedAt: 1000, pendingOffer: null },
      { index: 1, label: "Bot", occupant: null, seatedAt: null, pendingOffer: null },
    ],
    queue: [
      { user: w1, joinedAt: 1000, preferredSpots: [0] },
      { user: w2, joinedAt: 2000, preferredSpots: [0] },
    ],
  };
  const current = { code: "test", userId: "p_lead", canManage: true, state };
  const api = liveRoom(current, async (_path, body) => {
    actions.push(body);
    return { ok: true, state: current.state };
  });
  const roster = api.roomRoster(current);
  const waits = descendants(roster, ".wait");
  assert.equal(waits.length, 2);

  // Dragging w1 onto themselves stops propagation and dismisses cleanly with no action
  current.drag = { user: w1, expectedFromSpot: null, fromQueue: true, queueSpotIndex: 0 };
  let stopped = false;
  let prevented = false;
  waits[0].ondragover({ stopPropagation() { stopped = true; }, preventDefault() { prevented = true; } });
  assert.equal(stopped, true);
  assert.equal(prevented, false);
  waits[0].ondrop({ stopPropagation() { stopped = true; }, preventDefault() { prevented = true; } });
  assert.equal(actions.length, 0);
  assert.equal(current.drag, null);

  // Dragging w1 onto w2 (immediate neighbor) highlights reorder-after and calls reorder_queue
  current.drag = { user: w1, expectedFromSpot: null, fromQueue: true, queueSpotIndex: 0 };
  waits[1].ondragover({ stopPropagation() {}, preventDefault() {}, clientY: 10 });
  assert.equal(waits[1].classList.contains("reorder-after"), true);
  assert.equal(waits[1].dataset.dropHint, "Move below Bob");
  waits[1].ondrop({ stopPropagation() {}, preventDefault() {}, clientY: 10 });
  assert.equal(actions.length, 1);
  assert.equal(actions[0].action, "reorder_queue");
  assert.deepEqual(
    { targetUserId: actions[0].targetUserId, anchorUserId: actions[0].anchorUserId, position: actions[0].position },
    { targetUserId: "p_w1", anchorUserId: "p_w2", position: "after" }
  );
});

test("World Map sidebar aligns vertical height with the map using flexible grid tracks", () => {
  const styles = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(styles, /grid-template-rows:\s*auto auto auto auto auto auto auto auto minmax\(220px, 1fr\) auto/);
  assert.match(styles, /:is\(#clockUnsorted, #mapRegionRoster\):not\(\[hidden\]\)\s*\{[^}]*align-self:\s*stretch;[^}]*display:\s*flex/);
  assert.match(styles, /:is\(#unsortedFriends, #mapRegionFriends\)\s*\{[^}]*flex:\s*1 1 0;[^}]*max-height:\s*none/);
});

test("parseEtaInput accepts natural hours, minutes, and clock notation while rejecting invalid values", async () => {
  const { parseEtaInput } = await import(new URL("../public/queue.js", import.meta.url));
  assert.equal(parseEtaInput("45"), 45);
  assert.equal(parseEtaInput("45m"), 45);
  assert.equal(parseEtaInput("90 mins"), 90);
  assert.equal(parseEtaInput("1.5h"), 90);
  assert.equal(parseEtaInput("2.5 hr"), 150);
  assert.equal(parseEtaInput("1h 30m"), 90);
  assert.equal(parseEtaInput("2h 15"), 135);
  assert.equal(parseEtaInput("1:30"), 90);
  assert.equal(parseEtaInput("12h"), 720);
  assert.equal(parseEtaInput(""), null);
  assert.equal(parseEtaInput("0"), null);
  assert.equal(parseEtaInput("3.5"), null);
  assert.equal(parseEtaInput("12:01"), null);
  assert.equal(parseEtaInput("13h"), null);
});

test("dragging a waiter into another spot's queue drop zone moves them to that spot's queue", async t => {
  const actions = [];
  const w1 = { id: "p_w1", ign: "Alice" };
  const state = {
    roomId: "r1",
    status: "active",
    world: "Windia",
    ch: 15,
    mapName: "Rotting Shaft II",
    leaderId: "p_lead",
    leader: { id: "p_lead", ign: "Lead" },
    spots: [
      { index: 0, label: "Top", occupant: { id: "p_lead", ign: "Lead" }, seatedAt: 1000, pendingOffer: null },
      { index: 1, label: "Bot", occupant: { id: "p_other", ign: "Bob" }, seatedAt: 1000, pendingOffer: null },
    ],
    queue: [
      { user: w1, joinedAt: 1000, preferredSpots: [0] },
    ],
  };
  const current = { code: "test", userId: "p_lead", canManage: true, state };
  const api = liveRoom(current, async (_path, body) => {
    actions.push(body);
    return { ok: true, state: current.state };
  });
  const roster = api.roomRoster(current);
  const zones = descendants(roster, ".spot-queue-drop");
  assert.equal(zones.length, 2);

  // Dragging w1 onto their own exclusive spot's queue drop zone dismisses cleanly
  current.drag = { user: w1, expectedFromSpot: null, fromQueue: true, queueSpotIndex: 0 };
  let prevented = false;
  zones[0].ondragover({ stopPropagation() {}, preventDefault() { prevented = true; } });
  assert.equal(prevented, false);
  zones[0].ondrop({ stopPropagation() {}, preventDefault() {} });
  assert.equal(actions.length, 0);

  // Dragging w1 onto Spot 2's queue drop zone highlights and calls move_to_queue for [1]
  current.drag = { user: w1, expectedFromSpot: null, fromQueue: true, queueSpotIndex: 0 };
  zones[1].ondragover({ stopPropagation() {}, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(zones[1].classList.contains("over-spot-queue"), true);
  assert.equal(zones[1].dataset.dropHint, undefined, "no floating label over the queue strip");
  zones[1].ondrop({ stopPropagation() {}, preventDefault() {} });
  assert.equal(actions.length, 1);
  assert.equal(actions[0].action, "move_to_queue");
  assert.equal(actions[0].targetUserId, "p_w1");
  assert.deepEqual([...actions[0].preferredSpots], [1]);
});

test("Manage keeps secondary actions out of the seat and the primary join button visible", t => {
  const { view, current, state, socket } = pendingRoom(t);
  current.userId = "p_lead";
  current.canManage = true;
  socket({
    ...state,
    status: "active",
    source: "web",
    world: "Windia",
    revision: 2,
    leaderId: "p_lead",
    spots: [
      { index: 0, label: "Top", occupant: { id: "p_other", ign: "Oak" }, seatedAt: 1000, pendingOffer: null },
    ],
    queue: [],
  });
  const card = descendants(view, ".spot")[0];
  const joinRow = descendants(view, ".spot-join-row")[0];
  assert.equal(descendants(card, ".queue-add").length, 0);
  assert.equal(descendants(joinRow, ".spot-join-btn").length, 1);
  assert.ok(descendants(joinRow, ".queue-add")[0].children.includes("Queue player"));
  assert.equal(descendants(joinRow.querySelector(".menu"), ".spot-join-btn").length, 0);
  assert.ok(joinRow.querySelector(".menu").querySelector(".queue-add"));
  // On open spots, Add Player is primary and both queue actions stay available under Manage.
  socket({
    ...state,
    revision: 5,
    leaderId: "p_lead",
    spots: [
      { index: 0, label: "Top", occupant: null, seatedAt: null, pendingOffer: null },
    ],
    queue: [{ user: { id: "p_w1", ign: "Shyboii" }, joinedAt: 2000, preferredSpots: [0] }],
  });
  const openJoinRow = descendants(view, ".spot-join-row")[0];
  assert.ok(openJoinRow.querySelector(".open-info"));
  assert.ok(openJoinRow.querySelector(".menu").querySelector(".spot-join-btn"));
  assert.equal(descendants(openJoinRow, ".queue-add").length, 1);
  const queueCss = readFileSync(new URL("../public/queue.css", import.meta.url), "utf8");
  assert.doesNotMatch(queueCss, /:is\(\.spot,\.wait\) \.tools\s*\{[^}]*min-width:\s*132px/);
});

test("dragging a seated player into another spot's queue drop zone queues them while keeping their seat", t => {
  const actions = [];
  const lead = { id: "p_lead", ign: "Lead" };
  const state = {
    roomId: "r1",
    status: "active",
    world: "Windia",
    ch: 15,
    mapName: "Rotting Shaft II",
    leaderId: "p_lead",
    leader: lead,
    spots: [
      { index: 0, label: "Top", occupant: lead, seatedAt: 1000, pendingOffer: null },
      { index: 1, label: "Bot", occupant: { id: "p_other", ign: "Bob" }, seatedAt: 1000, pendingOffer: null },
    ],
    queue: [],
  };
  const current = { code: "test", userId: "p_lead", canManage: true, state };
  const api = liveRoom(current, async (_path, body) => {
    actions.push(body);
    return { ok: true, state: current.state };
  });
  const roster = api.roomRoster(current);
  const zones = descendants(roster, ".spot-queue-drop");

  // Dropping a seated player onto their own spot's queue drop zone dismisses cleanly
  current.drag = { user: lead, expectedFromSpot: 0 };
  let prevented = false;
  zones[0].ondragover({ stopPropagation() {}, preventDefault() { prevented = true; } });
  assert.equal(prevented, false);
  zones[0].ondrop({ stopPropagation() {}, preventDefault() {} });
  assert.equal(actions.length, 0);

  // Dropping onto another spot's queue drop zone sends move_to_queue with keepSeat: true
  current.drag = { user: lead, expectedFromSpot: 0 };
  zones[1].ondragover({ stopPropagation() {}, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.ok(zones[1].classList.contains("over-spot-queue"));
  zones[1].ondrop({ stopPropagation() {}, preventDefault() {} });
  assert.equal(actions.length, 1);
  assert.equal(actions[0].action, "move_to_queue");
  assert.equal(actions[0].targetUserId, "p_lead");
  assert.equal(actions[0].keepSeat, true);
  assert.deepEqual([...actions[0].preferredSpots], [1]);
});

test("dragging a buddy or seated player onto a spot queue drop zone or list queues them, and CSS reveals drop strips", t => {
  mockDocument(t);
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /<section id="queueHub" class="ml"[\s\S]*?<div id="queueView"><\/div>[\s\S]*?<\/section>/);
  const css = readFileSync(new URL("../public/queue.css", import.meta.url), "utf8");
  assert.match(css, /\.ml\s+#queueView\.is-dragging-waiter\s+\.spot-queue-drop\s*\{\s*display:\s*block;/);
  assert.doesNotMatch(css, /:where\(#queueView\.is-dragging-waiter\)\s+\.spot-queue-drop/);
  assert.doesNotMatch(css, /#queueView\.is-dragging-waiter\s+\.ml\s+\.spot-queue-drop/);

  const actions = [];
  const lead = { id: "p_lead", ign: "Alice" };
  const waiter = { id: "p_w1", ign: "Cara" };
  const state = {
    roomId: "r1",
    code: "test",
    status: "active",
    world: "Windia",
    ch: 15,
    mapName: "Rotting Shaft II",
    leaderId: "p_lead",
    leader: lead,
    spots: [
      { index: 0, label: "Top", occupant: lead, seatedAt: 1000, pendingOffer: null },
      { index: 1, label: "Bot", occupant: null, seatedAt: null, pendingOffer: null },
    ],
    queue: [{ user: waiter, joinedAt: 2000, preferredSpots: [1] }],
  };
  const current = { code: "test", userId: "p_lead", canManage: true, state };
  const api = liveRoom(current, async (_path, body) => {
    actions.push(body);
    return { ok: true, state: current.state };
  });
  const roster = api.roomRoster(current);
  const zones = descendants(roster, ".spot-queue-drop");
  const lists = descendants(roster, ".spot-queue");

  // Buddy dropped on an occupied spot they already hold dismisses
  current.drag = { buddy: { name: "Alice" } };
  let prevented = false;
  zones[0].ondragover({ stopPropagation() {}, preventDefault() { prevented = true; } });
  assert.equal(prevented, false);

  // Buddy dropped on an open spot's queue drop zone queues them via add_guest (spotIndex: null)
  current.drag = { buddy: { name: "Dante" } };
  zones[1].ondragover({ stopPropagation() {}, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.ok(zones[1].classList.contains("over-spot-queue"));
  zones[1].ondrop({ stopPropagation() {}, preventDefault() {} });
  assert.equal(actions.length, 1);
  assert.equal(actions[0].action, "add_guest");
  assert.equal(actions[0].guest.ign, "Dante");
  assert.equal(actions[0].spotIndex, null);
  assert.deepEqual([...actions[0].preferredSpots], [1]);

  // Seated player dropped onto another spot's <ol class="spot-queue"> sends move_to_queue with keepSeat: true
  current.drag = { user: lead, expectedFromSpot: 0 };
  prevented = false;
  lists[0].ondragover({ target: lists[0], stopPropagation() {}, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.ok(lists[0].classList.contains("over-spot-queue"));
  lists[0].ondrop({ target: lists[0], stopPropagation() {}, preventDefault() {} });
  assert.equal(actions.length, 2);
  assert.equal(actions[1].action, "move_to_queue");
  assert.equal(actions[1].targetUserId, "p_lead");
  assert.equal(actions[1].keepSeat, true);
  assert.equal(actions[1].mergePrefs, true);
  assert.deepEqual([...actions[1].preferredSpots], [1]);
});

test("council audit regressions: set_pref coalescing, reorder_queue echo, seated waiter queue drag, keyboard reorder, and map filter flex", async t => {
  const { view, current, requests, state, socket, click } = pendingRoom(t);
  const lead = { id: "p_lead", ign: "Lead" };
  const w1 = { id: "p_w1", ign: "Alpha" };
  const w2 = { id: "p_w2", ign: "Beta" };
  current.userId = "p_w1";
  current.canManage = false;
  socket({
    ...state,
    revision: 2,
    leaderId: "p_lead",
    spots: [
      { index: 0, label: "Top", occupant: lead, seatedAt: 1000, pendingOffer: null },
      { index: 1, label: "Mid", occupant: null, seatedAt: null, pendingOffer: null },
      { index: 2, label: "Bot", occupant: null, seatedAt: null, pendingOffer: null },
    ],
    queue: [
      { user: w1, joinedAt: 2000, preferredSpots: [0] },
      { user: w2, joinedAt: 3000, preferredSpots: [0] },
    ],
  });

  // 1. Mixed-field set_pref burst behind an in-flight request merges preferredSpots + trainMinutes
  descendants(view, ".pref")[2].onclick(); // in-flight set_pref (preferredSpots: [0, 1])
  const trainBtn = descendants(view, ".train-btn")[0];
  trainBtn.onclick();
  click("~2h");
  assert.equal(requests.length, 1);
  assert.equal(current.pendingEdits.length, 2);
  assert.equal(current.pendingEdits[1].fields.trainMinutes, 120);
  // Push a preferredSpots edit (spot 2) while trainMinutes is queued unsent
  descendants(view, ".pref")[3].onclick();
  assert.equal(current.pendingEdits.length, 2);
  assert.equal(current.pendingEdits[1].fields.trainMinutes, 120);
  assert.ok(Array.isArray(current.pendingEdits[1].fields.preferredSpots));
  requests[0].resolve({ ok: true, state: { ...current.serverState, revision: 3, queue: [
    { user: w1, joinedAt: 2000, preferredSpots: [0, 1] },
    { user: w2, joinedAt: 3000, preferredSpots: [0] },
  ] } });
  await new Promise(r => setTimeout(r, 0));
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.trainMinutes, 120);
  assert.ok(Array.isArray(requests[1].body.preferredSpots));
  requests[1].resolve({ ok: true, state: { ...current.serverState, revision: 4, queue: [
    { user: w1, joinedAt: 2000, trainMinutes: 120 },
    { user: w2, joinedAt: 3000, preferredSpots: [0] },
  ] } });
  await current.editDrain;

  // 2. reorder_queue runs optimistically, survives a socket echo without losing entries, and has keyboard buttons
  current.userId = "p_lead";
  current.canManage = true;
  socket({
    ...state,
    revision: 5,
    leaderId: "p_lead",
    spots: [
      { index: 0, label: "Top", occupant: lead, seatedAt: 1000, pendingOffer: null },
      { index: 1, label: "Mid", occupant: null, seatedAt: null, pendingOffer: null },
      { index: 2, label: "Bot", occupant: null, seatedAt: null, pendingOffer: null },
    ],
    queue: [
      { user: w1, joinedAt: 2000, preferredSpots: [0] },
      { user: w2, joinedAt: 3000, preferredSpots: [0] },
    ],
  });
  const rows = descendants(view, ".wait");
  rows[1].onclick({ target: rows[1] });
  const reqBefore = requests.length;
  click("↑ Move up");
  // Optimistically reordered immediately before server responds
  assert.equal(current.state.queue[0].user.id, "p_w2");
  assert.equal(current.state.queue[1].user.id, "p_w1");
  // Socket echo already reflecting the reorder must NOT shrink the queue
  socket({
    ...current.serverState,
    revision: 6,
    queue: [
      { user: w2, joinedAt: 3000, preferredSpots: [0] },
      { user: w1, joinedAt: 2000, preferredSpots: [0] },
    ],
  });
  assert.equal(current.state.queue.length, 2);
  assert.equal(current.state.queue[0].user.id, "p_w2");
  requests[reqBefore].resolve({ ok: true, state: current.serverState });
  await current.editDrain;

  // 3. queueSpotDropPlan: seated waiter row uses keepSeat+mergePrefs, Any-Spot buddy/waiter dismisses cleanly, waiter sends queueOnly
  const planRoom = {
    spots: [
      { index: 0, label: "Top", occupant: lead, pendingOffer: null },
      { index: 1, label: "Mid", occupant: null, pendingOffer: null },
      { index: 2, label: "Bot", occupant: null, pendingOffer: null },
    ],
    queue: [
      { user: lead, joinedAt: 1000, preferredSpots: [1] },
      { user: w1, joinedAt: 2000 }, // Any spot
    ],
  };
  const seatedWaiterPlan = queueSpotDropPlan({ user: lead, expectedFromSpot: 0, fromQueue: true, queueSpotIndex: 1 }, planRoom.spots[2], planRoom);
  assert.deepEqual(seatedWaiterPlan, { dismiss: false, targetUserId: "p_lead", preferredSpots: [2], keepSeat: true, mergePrefs: true });
  assert.deepEqual(queueSpotDropPlan({ buddy: { name: "Alpha" } }, planRoom.spots[2], planRoom), { dismiss: true });
  assert.deepEqual(queueSpotDropPlan({ user: w1, expectedFromSpot: null, fromQueue: true, queueSpotIndex: 1 }, planRoom.spots[1], planRoom), { dismiss: true });
  const unseatedPlan = queueSpotDropPlan({ user: w1, expectedFromSpot: null, fromQueue: true, queueSpotIndex: 1 }, planRoom.spots[2], planRoom);
  assert.deepEqual(unseatedPlan, { dismiss: false, targetUserId: "p_w1", preferredSpots: [2], queueOnly: true });

  // 4. World Map docked filter does not inherit vertical 155px flex-basis
  const styles = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(styles, /#mapRegionFilter\s*\{\s*flex:\s*0 0 auto;/);
  assert.match(styles, /minmax\(200px,\s*1fr\)\s+minmax\(200px,\s*1fr\)/);

  // 5. Setting trainMinutes after an offer arrives via socket still submits set_pref and doesn't mutate serverState
  current.userId = "p_w1";
  current.canManage = false;
  socket({
    ...state,
    revision: 7,
    leaderId: "p_lead",
    spots: [
      { index: 0, label: "Top", occupant: lead, seatedAt: 1000, pendingOffer: null },
      { index: 1, label: "Mid", occupant: null, seatedAt: null, pendingOffer: null },
    ],
    queue: [{ user: w1, joinedAt: 2000, preferredSpots: [1] }],
  });
  descendants(view, ".train-btn")[0].onclick();
  // Offer arrives while the training-time dialog is open
  const offerExp = Date.now() + 300000;
  socket({
    ...state,
    revision: 8,
    leaderId: "p_lead",
    spots: [
      { index: 0, label: "Top", occupant: lead, seatedAt: 1000, pendingOffer: null },
      { index: 1, label: "Mid", occupant: null, seatedAt: null, pendingOffer: { user: w1, offeredAt: Date.now(), expiresAt: offerExp } },
    ],
    queue: [],
  });
  const offerReqBefore = requests.length;
  click("~2h");
  assert.equal(requests.length, offerReqBefore + 1);
  assert.equal(requests[offerReqBefore].body.action, "set_pref");
  assert.equal(requests[offerReqBefore].body.trainMinutes, 120);
  assert.equal(current.state.spots[1].pendingOffer.trainMinutes, 120);
  assert.equal(current.serverState.spots[1].pendingOffer.trainMinutes, undefined);
  requests[offerReqBefore].resolve({
    ok: true,
    state: {
      ...current.serverState,
      revision: 9,
      spots: [
        { index: 0, label: "Top", occupant: lead, seatedAt: 1000, pendingOffer: null },
        { index: 1, label: "Mid", occupant: null, seatedAt: null, pendingOffer: { user: w1, offeredAt: Date.now(), expiresAt: offerExp, trainMinutes: 120 } },
      ],
    },
  });
  await current.editDrain;
  // Close room at end of test so pendingOffer expiry timers are cleared cleanly
  socket({ ...current.serverState, revision: 10, status: "closed" });
});

test("character level renders beside seated players, waiters, and handoffs on the Web queue board", t => {
  mockDocument(t);
  const lead = { id: "p_lead", ign: "Quantummy", level: 61, verified: true };
  const w1 = { id: "p_w1", ign: "Tal1", level: 54 };
  const offerUser = { id: "p_w2", ign: "Shyboii", level: 64 };
  const state = {
    roomId: "r1",
    status: "active",
    world: "Windia",
    ch: 15,
    mapName: "Rotting Shaft II",
    leaderId: "p_lead",
    leader: lead,
    spots: [
      { index: 0, label: "Top", occupant: lead, seatedAt: 1000, pendingOffer: { user: offerUser, offeredAt: 2000, expiresAt: Date.now() + 60000 } },
    ],
    queue: [{ user: w1, joinedAt: 2000, preferredSpots: [0] }],
  };
  const current = { code: "test", userId: "p_lead", canManage: true, state };
  const roster = roomRoster(current);
  const lvls = descendants(roster, ".lvl").map(el => el.children.join(""));
  assert.deepEqual(lvls, ["Lv.61", "Lv.64", "Lv.54"]);
});

// Direct previewEdit cases: no vm or DOM. Seat 0 is A's, seat 1 is B's, seat 2 is open; W waits.
const previewState = () => ({
  ch: 1,
  spots: [
    { index: 0, occupant: { id: "a" }, seatedAt: 1, leavingAt: 2 },
    { index: 1, occupant: { id: "b" }, seatedAt: 3, leavingAt: null },
    { index: 2 },
  ],
  queue: [{ user: { id: "w" }, preferredSpots: [0], trainMinutes: 30 }],
});
const preview = (name, fields, state = previewState(), extra = {}) => {
  const edit = { name, fields, userId: "w", now: 1000, ...extra };
  return { ok: previewEdit(state, edit), state, edit };
};
const offerState = () => {
  const state = previewState();
  state.queue = [];
  state.spots[2].pendingOffer = { user: { id: "w" }, offeredAt: 5, trainMinutes: 60 };
  return state;
};

test("normalizePreferences sorts, dedupes, bounds and collapses every spot to Any", () => {
  assert.deepEqual(normalizePreferences([2, 0, 2, 9, -1, 1.5], 3), [0, 2]);
  assert.deepEqual(normalizePreferences([0, 1, 2], 3), []);
  assert.deepEqual(normalizePreferences(undefined, 3), []);
});

test("previewEdit applies channel and timer edits without replaying stale echoes", () => {
  assert.equal(preview("edit_ch", { newCh: 7 }).state.ch, 7);
  assert.equal(preview("edit_ch", { newCh: 1 }, previewState(), { sent: true }).ok, false);
  const eta = { spotIndex: 0, minutes: 2, expectedOccupantId: "a" };
  assert.equal(preview("set_eta", eta).state.spots[0].leavingAt, 121000);
  assert.equal(preview("set_eta", { ...eta, expectedOccupantId: "b" }).ok, false);
  assert.equal(preview("set_eta", eta, previewState(), { sent: true, previousEta: 99 }).ok, false);
});

test("local start times choose the next repeated minute and reject skipped minutes", () => {
  const zone = process.env.TZ;
  try {
    process.env.TZ = "America/New_York";
    const second = Date.parse("2027-11-07T01:10:00-05:00");
    assert.equal(nextStartTime("01:45", second), second + 35 * 60000);
    assert.equal(nextStartTime("01:10", Date.parse("2027-11-07T01:55:00-04:00")), second);
    assert.throws(() => nextStartTime("02:30", Date.parse("2027-03-14T01:59:00-05:00")));
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});

test("local start times use the next clock occurrence, including midnight", () => {
  const now = new Date(2027, 0, 1, 23, 45, 15).getTime();
  assert.equal(nextStartTime("", now), null);
  assert.equal(nextStartTime("23:45", now), null);
  assert.equal(nextStartTime("00:15", now), new Date(2027, 0, 2, 0, 15).getTime());
  assert.equal(nextStartTime("23:59", now), new Date(2027, 0, 1, 23, 59).getTime());
  assert.throws(() => nextStartTime("25:10", now));
});

test("previewEdit set_pref applies partial fields and rebases onto a pending offer", () => {
  assert.deepEqual(preview("set_pref", { preferredSpots: [2, 1] }).state.queue[0],
    { user: { id: "w" }, preferredSpots: [1, 2], trainMinutes: 30 });
  assert.deepEqual(preview("set_pref", { trainMinutes: 0 }).state.queue[0], { user: { id: "w" }, preferredSpots: [0] });
  assert.equal(preview("set_pref", { preferredSpots: [0] }, previewState(), { sent: true }).ok, false);
  const timed = preview("set_pref", { availableAt: 90000 }).state;
  assert.deepEqual(timed.queue[0], { user: { id: "w" }, preferredSpots: [0], trainMinutes: 30, availableAt: 90000 });
  assert.equal(preview("set_pref", { availableAt: null }, timed).state.queue[0].availableAt, undefined);
  const offered = preview("set_pref", { preferredSpots: [1], trainMinutes: 90, availableAt: 90000 }, offerState());
  assert.equal(offered.state.spots[2].pendingOffer.trainMinutes, 90);
  assert.deepEqual(offered.edit.fields, { trainMinutes: 90 });
  assert.equal(preview("set_pref", { preferredSpots: [1] }, offerState()).ok, false);
});

test("previewEdit reorder_queue moves once and ignores its own echo", () => {
  const state = previewState();
  state.queue.push({ user: { id: "x" } });
  const fields = { targetUserId: "w", anchorUserId: "x", position: "after" };
  assert.deepEqual(preview("reorder_queue", fields, state).state.queue.map(q => q.user.id), ["x", "w"]);
  assert.equal(preview("reorder_queue", fields, state, { sent: true }).ok, false);
  assert.deepEqual(state.queue.map(q => q.user.id), ["x", "w"]);
});

test("previewEdit claim and seat_move land waiters with their training time", () => {
  const claimed = preview("claim", { spotIndex: 2 }, offerState()).state.spots[2];
  assert.deepEqual([claimed.occupant.id, claimed.leavingAt, claimed.pendingOffer], ["w", 3601000, null]);
  assert.equal(preview("claim", { spotIndex: 2 }, offerState(), { cancellingOffer: "expired:2:w:4" }).ok, false);
  const move = { targetUserId: "w", spotIndex: 2 };
  const expected = { expectedFromSpot: null, expectedOccupantId: null };
  const seated = preview("seat_move", move, previewState(), expected).state;
  assert.deepEqual([seated.spots[2].leavingAt, seated.queue.length], [1801000, 0]);
  assert.equal(preview("seat_move", move, offerState(), expected).state.spots[2].leavingAt, 3601000);
  const swap = previewState();
  swap.queue = [{ user: { id: "a" }, preferredSpots: [1], trainMinutes: 1 }];
  swap.spots[0].leavingAt = null;
  const swapped = preview("seat_move", { targetUserId: "a", spotIndex: 1 }, swap,
    { expectedFromSpot: 0, expectedOccupantId: "b" }).state;
  assert.deepEqual([swapped.spots[1].occupant.id, swapped.spots[1].leavingAt, swapped.queue], ["a", 61000, []]);
});

test("previewEdit move_to_queue keeps a seat, merges preferences and honors queueOnly", () => {
  const fields = { targetUserId: "a", preferredSpots: [1], keepSeat: true, mergePrefs: true };
  const kept = preview("move_to_queue", fields);
  assert.equal(kept.state.spots[0].occupant.id, "a");
  assert.deepEqual(kept.state.queue[1], { user: { id: "a" }, joinedAt: 1000, preferredSpots: [1] });
  const merged = preview("move_to_queue", { ...fields, preferredSpots: [2] }, kept.state).state.queue[1];
  assert.deepEqual([merged.preferredSpots, merged.anyOtherSpot], [[1, 2], true]);
  const two = previewState();
  two.spots.pop();
  two.queue = [{ user: { id: "a" } , preferredSpots: [1] }];
  assert.equal(preview("move_to_queue", fields, two).state.queue[0].anyOtherSpot, undefined);
  two.queue[0].anyOtherSpot = true;
  assert.equal(preview("move_to_queue", fields, two).state.queue[0].anyOtherSpot, true);
  assert.equal(preview("move_to_queue", { targetUserId: "a", queueOnly: true }).ok, false);
  assert.equal(preview("move_to_queue", { targetUserId: "a" }).state.spots[0].occupant, null);
});

test("previewEdit remove and leave respect their scope", () => {
  assert.equal(preview("remove", { targetUserId: "a", scope: "queue" }).ok, false);
  assert.equal(preview("remove", { targetUserId: "a" }).state.spots[0].occupant, null);
  assert.deepEqual(preview("leave", { scope: "queue" }).state.queue, []);
  assert.equal(preview("leave", { scope: "offer" }, offerState()).state.spots[2].pendingOffer, null);
});

test("roomHeader shows ? Tour on active rooms and dispatches startmlroomtour with role", t => {
  mockDocument(t);
  const dispatched = [];
  document.dispatchEvent = event => dispatched.push(event);

  for (const canManage of [true, false]) {
    const header = roomHeader({ code: "abc123", state: { source: "web", status: "active", mapName: "Test", ch: 1, world: "Windia" }, canManage });
    const btn = header.querySelector(".room-tour");
    assert.ok(btn);
    assert.deepEqual(btn.children, ["? Tour"]);
    assert.equal(btn.title, "Interactive tour of this room");
    btn.onclick({ currentTarget: btn });
    const event = dispatched.at(-1);
    assert.equal(event.type, "startmlroomtour");
    assert.deepEqual(event.detail, { canManage, trigger: btn });
  }

  const closed = roomHeader({ code: "abc123", state: { source: "web", status: "closed", mapName: "Test", ch: 1, world: "Windia" }, canManage: true });
  assert.equal(closed.querySelector(".room-tour"), null);
});

test("Request cover confirms one platform on linked rooms, honors 5m cooldown, and Add Player includes recent IGNs beyond the first five", async t => {
  const { api, view, dialog, state, socket, requests } = pendingRoom(t);
  api.mount([]);
  const now = Date.now();
  const base = {
    ...state,
    recentPlayers: [
      { id: "p_lead", ign: "RaskinRobbi" },
      { id: "p_r1", ign: "Shyboii", maplePhotoUrl: "https://classicrank.com/p/1.png" },
      { id: "p_r2", ign: "Amichu" },
      { id: "p_r3", ign: "Miupha" },
      { id: "p_r4", ign: "EvokeCB" },
      { id: "p_r5", ign: "Quantummy" },
      { id: "p_r6", ign: "Tal1" },
    ],
    spotHistory: [stint("Oldest", 1), stint("Older", 2), stint("amichu", 3)],
    spots: [
      { index: 0, label: "Top", occupant: { id: "p_lead", ign: "RaskinRobbi" }, seatedAt: 1000, pendingOffer: null, coverRequestedAt: now - 60_000 },
      { index: 1, label: "Mid", occupant: null, seatedAt: null, pendingOffer: null },
      { index: 2, label: "Bot", occupant: null, seatedAt: null, pendingOffer: { user: { id: "p_r1", ign: "Shyboii" }, offeredAt: now, expiresAt: now + 60000 } },
    ],
    queue: [],
  };

  // Unlinked web-only room hides Request cover
  socket({ ...base, revision: 2, discordLinked: false });
  assert.equal(descendants(view, ".spot-cover-btn").length, 0);

  // Discord-linked room shows Request cover on spots without a pending offer and disables cooled-down spots
  socket({ ...base, revision: 3, discordLinked: true });
  const covers = descendants(view, "button").filter(b => b.children.includes("Request Cover"));
  assert.equal(covers.length, 1);
  covers[0].onclick();
  const picks = descendants(dialog, "button");
  assert.equal(picks.find(b => b.children.join("").includes("Top")).disabled, true);
  assert.equal(picks.find(b => b.children.join("").includes("Bot")).disabled, true);
  const reqBefore = requests.length;
  picks.find(b => b.children.includes("Mid")).onclick();
  assert.equal(requests.length, reqBefore);
  assert.ok(descendants(dialog, "button").some(b => b.children.includes("Ping @here")));
  const sending = descendants(dialog, "form")[0].onsubmit({ preventDefault() {} });
  await settle();
  assert.equal(requests.length, reqBefore + 1);
  assert.equal(requests[reqBefore].body.action, "request_cover");
  assert.equal(requests[reqBefore].body.spotIndex, 1);
  requests[reqBefore].resolve({ ok: true, state: { ...base, revision: 4, discordLinked: true } });
  await sending;

  // Both controls include older history, with duplicate IGNs removed and room members last.
  descendants(view, ".queue-add")[0].onclick();
  assert.equal(dialog.open, true);
  const ignField = descendants(dialog, "input")[0];
  assert.equal(ignField.getAttribute("list"), "recentIgnList");
  const datalist = descendants(dialog, "datalist")[0];
  assert.deepEqual(
    datalist.children.map(o => o.value),
    ["Amichu", "Miupha", "EvokeCB", "Quantummy", "Tal1", "Older", "Oldest", "RaskinRobbi", "Shyboii"]
  );
  const pills = descendants(dialog, ".recent-ign");
  assert.equal(pills.length, 9);
  assert.equal(descendants(dialog, ".recent-igns")[0].getAttribute("aria-label"), "Recent players");
  pills[6].onclick();
  assert.equal(ignField.value, "Oldest");
  assert.equal(pills[0].dataset.ign, "Amichu");
  pills[1].onclick();
  assert.equal(ignField.value, "Miupha");
  assert.equal(pills[1].getAttribute("aria-pressed"), "true");
  assert.equal(pills[0].getAttribute("aria-pressed"), "false");
  socket({ ...base, revision: 5, status: "closed" });
});
