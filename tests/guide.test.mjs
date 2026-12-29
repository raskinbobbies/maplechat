import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  GUIDE_TABS, ROOM_TOUR_STEPS, TOUR_STEPS, buildRoomTourSteps, computePopoverPosition, initGuide, shouldShowWelcomeBar,
} from "../public/guide.js";
import { planGuildImport } from "../public/buddy-reconcile.js";
import { parseRoomLink, parseRoomQuery } from "../public/queue.js";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const privacy = readFileSync(new URL("../public/privacy.html", import.meta.url), "utf8");

test("only new visitors and partial checklists see the welcome bar", () => {
  assert.equal(shouldShowWelcomeBar("", null), true);
  assert.equal(shouldShowWelcomeBar("#other", undefined, "?from=discord"), true);
  for (const seen of ["steps:claim", "steps:guide,tour"]) assert.equal(shouldShowWelcomeBar("", seen), true);
  for (const seen of ["1", "0", "", "true", "steps:other", "steps:claim,tour,guide"]) {
    assert.equal(shouldShowWelcomeBar("", seen), false);
  }
});

function guidePage(t) {
  const storage = new Map();
  const globals = {
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    location: new URL("https://maplelounge.app/"), document: null, window: null,
    ResizeObserver: class { observe() {} disconnect() {} },
    matchMedia: () => ({ matches: false }), requestAnimationFrame: fn => (fn(), 1), cancelAnimationFrame() {},
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = globalThis[key];
    globalThis[key] = value;
    t.after(() => { if (previous === undefined) delete globalThis[key]; else globalThis[key] = previous; });
  }

  function load({ world = "", syncing = false } = {}) {
    const elements = {};
    function element() {
      return Object.assign(new EventTarget(), {
        dataset: {}, children: [], style: { setProperty() {} }, classList: { toggle() {}, contains() { return false; } },
        append(...children) {
          this.children.push(...children);
          for (const child of children) if (child.id) elements[child.id] = child;
        },
        setAttribute() {}, focus() {}, replaceChildren() {}, cloneNode: element,
        showModal() { this.open = true; }, close() { this.open = false; },
        querySelector: selector => selector === ".guide-tabs" ? tabs : element(),
        getBoundingClientRect: () => ({ top: 0, bottom: 40, left: 0, right: 100, width: 100, height: 40 }),
      });
    }
    const tabs = element();
    for (const [, id] of html.matchAll(/\bid="([^"]+)"/g)) elements[id] = element();
    globalThis.document = Object.assign(new EventTarget(), {
      getElementById: id => elements[id], body: element(), createElement: element, createElementNS: element,
      querySelector: selector => elements[selector.slice(1)] || element(),
    });
    globalThis.window = Object.assign(new EventTarget(), { scrollY: 0, scrollTo() {} });
    elements.queueProfile.dataset.world = world;
    if (syncing) elements.tourWelcome.dataset.syncing = "1";
    initGuide();
    return elements;
  }
  return { load, storage, seen: () => storage.get("ml_tour_seen") };
}

test("cancelling Link Character leaves the checklist untouched until a profile is linked", t => {
  const { load, seen } = guidePage(t);
  const ui = load();
  let claims = 0;
  document.addEventListener("addmlcharacter", () => claims++);
  assert.equal(ui.welcomeClaimBtn.textContent, "Link Character");
  ui.welcomeClaimBtn.onclick();
  assert.equal(claims, 1);
  ui.queueProfile.dispatchEvent(new Event("profilechange"));
  assert.equal(seen(), undefined);
  assert.equal(ui.welcomeClaimBtn.dataset.done, "false");
  assert.equal(ui.tourWelcome.hidden, false);

  ui.queueProfile.dataset.world = "windia";
  ui.queueProfile.dispatchEvent(new Event("profilechange"));
  assert.equal(ui.welcomeClaimBtn.textContent, "Add Character");
  assert.equal(ui.welcomeClaimBtn.dataset.done, "true");
  ui.welcomeClaimBtn.onclick();
  assert.equal(claims, 2);
  assert.equal(seen(), "steps:claim");
  assert.equal(ui.tourWelcome.hidden, false);
});

test("Dismiss permanently hides even a partial checklist", t => {
  assert.match(html, /id="dismissTourBtn"[^>]*>Dismiss<\/button>/);
  const { load, seen } = guidePage(t);
  const ui = load({ world: "windia" });
  assert.equal(seen(), "steps:claim");
  ui.dismissTourBtn.onclick();
  assert.equal(ui.tourWelcome.hidden, true);
  ui.openGuideBtn.onclick();
  assert.equal(seen(), "1");
  assert.equal(load({ world: "windia" }).tourWelcome.hidden, true);
});

test("starting, skipping and cancelling a tour do not count as finishing", t => {
  const { load, seen } = guidePage(t);
  const ui = load();
  ui.startTourBtn.onclick();
  assert.equal(ui.tourModal.open, true);
  assert.equal(ui.tourWelcome.hidden, false);
  assert.equal(seen(), undefined);
  ui.tourNextBtn.dispatchEvent(new Event("click"));
  ui.skipTourBtn.dispatchEvent(new Event("click"));
  assert.equal(ui.tourModal.open, false);
  assert.equal(seen(), undefined);
  ui.openGuideBtn.onclick();
  ui.replayTourBtn.onclick();
  ui.tourModal.dispatchEvent(new Event("cancel"));
  assert.equal(ui.tourModal.open, false);
  assert.equal(ui.startTourBtn.dataset.done, "false");
  assert.equal(ui.tourWelcome.hidden, false);
  assert.equal(seen(), "steps:guide");
});

function advanceToLastStep(ui) {
  ui.startTourBtn.onclick();
  for (let i = 1; i < TOUR_STEPS.length; i++) ui.tourNextBtn.dispatchEvent(new Event("click"));
  assert.equal(ui.tourNextBtn.textContent, "Finish Tour");
  assert.equal(ui.startTourBtn.dataset.done, "false");
}

test("finishing and opening Guide survive reloads until linking completes all three", t => {
  const { load, seen } = guidePage(t);
  const ui = load();
  advanceToLastStep(ui);
  ui.tourNextBtn.dispatchEvent(new Event("click"));
  assert.equal(ui.tourModal.open, false);
  assert.equal(ui.startTourBtn.dataset.done, "true");
  assert.equal(seen(), "steps:tour");
  assert.equal(ui.tourWelcome.hidden, false);
  ui.welcomeGuideBtn.onclick();
  assert.equal(ui.guideModal.open, true);
  assert.equal(ui.welcomeGuideBtn.dataset.done, "true");
  assert.equal(seen(), "steps:tour,guide");
  assert.equal(ui.tourWelcome.hidden, false);

  const reloaded = load();
  assert.equal(reloaded.startTourBtn.dataset.done, "true");
  assert.equal(reloaded.welcomeGuideBtn.dataset.done, "true");
  assert.equal(reloaded.tourWelcome.hidden, false);
  reloaded.queueProfile.dataset.world = "zenith";
  reloaded.queueProfile.dispatchEvent(new Event("profilechange"));
  assert.equal(reloaded.tourWelcome.hidden, true);
  assert.equal(seen(), "1");
  assert.equal(load().tourWelcome.hidden, true);
});

test("the final right arrow completes the tour and Open Guide completes both actions", t => {
  const { load, seen, storage } = guidePage(t);
  const ui = load();
  advanceToLastStep(ui);
  ui.tourModal.dispatchEvent(Object.assign(new Event("keydown"), { key: "ArrowRight" }));
  assert.equal(seen(), "steps:tour");
  storage.clear();
  const linked = load({ world: "windia" });
  advanceToLastStep(linked);
  linked.tourGuideBtn.dispatchEvent(new Event("click"));
  assert.equal(linked.guideModal.open, true);
  assert.equal(linked.tourModal.open, false);
  assert.equal(linked.tourWelcome.hidden, true);
  assert.equal(seen(), "1");
});

test("sync and other tabs preserve partial progress and permanent dismissal", t => {
  const { load, storage, seen } = guidePage(t);
  const ui = load({ syncing: true });
  assert.equal(ui.tourWelcome.hidden, true);
  delete ui.tourWelcome.dataset.syncing;
  ui.tourWelcome.dispatchEvent(new Event("syncend"));
  assert.equal(ui.tourWelcome.hidden, false);
  storage.set("ml_tour_seen", "steps:tour");
  window.dispatchEvent(Object.assign(new Event("storage"), { key: "ml_tour_seen" }));
  assert.equal(ui.startTourBtn.dataset.done, "true");
  document.dispatchEvent(new CustomEvent("openmlguide"));
  assert.equal(seen(), "steps:tour,guide");
  storage.set("ml_tour_seen", "1");
  ui.tourWelcome.dispatchEvent(new Event("syncend"));
  assert.equal(ui.tourWelcome.hidden, true);
  ui.queueProfile.dataset.world = "windia";
  ui.queueProfile.dispatchEvent(new Event("profilechange"));
  assert.equal(seen(), "1");
});

test("blocked storage still allows progress and dismissal on the current page", t => {
  const { load } = guidePage(t);
  localStorage.getItem = localStorage.setItem = () => { throw new Error("Storage disabled"); };
  const ui = load({ world: "windia" });
  ui.footerGuideBtn.onclick();
  assert.equal(ui.welcomeClaimBtn.dataset.done, "true");
  assert.equal(ui.welcomeGuideBtn.dataset.done, "true");
  assert.equal(ui.tourWelcome.hidden, false);
  ui.dismissTourBtn.onclick();
  ui.queueProfile.dispatchEvent(new Event("profilechange"));
  assert.equal(ui.tourWelcome.hidden, true);
});

test("guild import names ClassicRank and keeps window scanning a separate option", () => {
  assert.match(html, /id="clockImportBtn"[^>]*title="[^"]*ClassicRank or scan a Buddy or Guild list"/);
  const panel = html.split('id="buddyImportPanel"')[1].split("</section>")[0];
  assert.match(panel, /ClassicRank \(no API key or screen share\), or scan your Buddy or Guild list/);
  assert.match(panel, /id="guildLookup">\s*<label for="guildName">Import Guild via ClassicRank<\/label>/);
  const buddies = html.split('id="guide-buddies"')[1].split("</section>")[0];
  assert.match(buddies, /by name and world on <b>ClassicRank<\/b> \(no API key or screen share\)/);
  assert.match(TOUR_STEPS[4].copy, /guild.*ClassicRank.*share your MapleStory window.*Buddy or Guild list/);
});

test("the guild import default excludes members who probably left", () => {
  const activeOnly = /id="guildActive"[^>]*\bchecked\b/.test(html);
  const guild = { name: "Maple", roster: [{ ign: "Leaf" }, { ign: "Oak", probablyLeft: true }] };
  assert.deepEqual(planGuildImport(guild, activeOnly, []).friends.map(friend => friend.name), ["Leaf"]);
});

test("room invitations suppress the welcome bar even with other parameters or a Discord token", () => {
  assert.equal(shouldShowWelcomeBar("#queue/test1234", "steps:guide"), false);
  assert.equal(shouldShowWelcomeBar("", null, "", "/queue/test1234"), false);
  for (const hash of ["#queue/test1234", "#QUEUE/Ab-1_?t=private"]) {
    assert.equal(shouldShowWelcomeBar(hash, null), false);
  }
  for (const search of ["?room=test1234", "?from=party&room=My_Code&t=private"]) {
    assert.equal(shouldShowWelcomeBar("", null, search), false);
  }
  assert.equal(shouldShowWelcomeBar("", null, "?roommate=test1234"), true);
});

test("query invites use the same canonical room and separate credentials as hash invites", () => {
  const search = "?room=Test_1234&t=encoded%2Esignature&from=party";
  const route = { code: "test_1234", token: "encoded.signature", hash: "#queue/test_1234" };
  assert.deepEqual(parseRoomQuery(search), route);
  assert.deepEqual(parseRoomLink("https://maplelounge.app/" + search), route);
  assert.equal(parseRoomLink("https://example.org/" + search), null);
  for (const invalid of ["", "?room=", "?room=x", "?room=abcd%3Ft%3Dother", "?room=../../rooms"]) {
    assert.equal(parseRoomQuery(invalid), null);
  }
});

test("guide sections have unique accessible panels, with a dedicated Discord tutorial", () => {
  assert.deepEqual(GUIDE_TABS.map(([, label]) => label),
    ["Overview", "Map Queues", "Discord Sync", "Buddies & Chat", "Gemini & Verify"]);
  const panels = [...html.matchAll(/id="guide-([a-z]+)"[^>]*role="tabpanel"/g)].map(match => match[1]);
  assert.deepEqual(panels, GUIDE_TABS.map(([id]) => id));
  assert.equal(new Set(panels).size, 5);
  assert.match(html, /id="guide-discord"[\s\S]*?Sync Web Room[\s\S]*?Discord · Synced/);
  assert.match(html, /id="guideApiKeyBtn"/);
  assert.doesNotMatch(html, /(?<!Buddies &amp; )Guild (World )?Map/i);
});

test("the Discord tutorial opens the bot invite in a separate tab", () => {
  const panel = html.split('id="guide-discord"')[1].split("</section>")[0];
  const [, attributes] = panel.match(/<a\b([^>]*)>(?:<svg\b.*?<\/svg>)?Add Bot to Discord<\/a>/s);
  assert.match(attributes, /\bhref="\/api\/web\/discord-invite"/);
  assert.match(attributes, /\btarget="_blank"/);
  assert.match(attributes, /\brel="noopener noreferrer"/);
});

test("Discord setup covers authorization, channel overrides and posting the launcher in order", () => {
  const setup = html.split('id="guide-discord"')[1].split("</section>")[0];
  assert.match(setup, /<h3>Add the Bot to Your Server<\/h3>/);
  const steps = [...setup.matchAll(/<li>(.*?)<\/li>/g)].map(([, step]) => step);
  assert.equal(steps.length, 3);
  assert.match(steps[0], /Manage Server.*Add Bot to Discord.*server.*checked permissions.*Authorize/);
  assert.match(steps[1], /overrides.*queue channel/);
  for (const permission of ["View Channel", "Send Messages", "Create Public Threads", "Send Messages in Threads",
    "Read Message History", "Attach Files"]) {
    assert.ok(steps[1].includes(`<b>${permission}</b>`), permission);
  }
  assert.match(steps[2], /Manage Channels.*Manage Messages.*\/map panel.*dedicated queue channel.*Party Launcher.*\/map open/);
  assert.match(setup, /guide-art-discord[\s\S]*Authorize Bot[\s\S]*\/map panel.*Party Launcher[\s\S]*Discord Queue Card[\s\S]*Open in Web.*Discord · Synced/);
});

test("queue previews show the same handoff and explain how to claim a spot or leadership", () => {
  const queues = html.split('id="guide-queues"')[1].split('id="guide-discord"')[0];
  const [previews, instructions] = queues.split('<div class="guide-columns">');
  assert.equal((previews.match(/class="guide-art /g) || []).length, 2);
  assert.match(previews, /guide-minimap[\s\S]*Mochi · 14m · ~5m.*Yuki[\s\S]*\+ Open[\s\S]*✓ Claim Spot \(5m\)/);
  assert.match(previews, /guide-handoff[\s\S]*Top · Mochi · 14m.*Leaving ~5m[\s\S]*#1 Yuki.*Offer Yuki/);
  assert.match(instructions, /✓ Claim Spot.*5 minutes/);
  assert.match(instructions, /Mini HUD.*Leaving in~/);
  assert.match(instructions, /pre-offer.*Replacing a seated player removes them from the party/);
  assert.match(instructions, /Manage → Pass Leader.*IGN.*8 recent players/);
  assert.match(instructions, /AFK.*seated player.*Claim Leader.*3-minute check/);
  assert.match(instructions, /data-guide="discord".*Add Discord Bot &amp; Sync guide/);
});

test("guide illustrations use no inline styles, scripts or event handlers", () => {
  const guide = html.match(/<dialog id="guideModal"[\s\S]*?<\/dialog>/)[0];
  assert.doesNotMatch(guide, /<style\b|<script\b|\s(?:style|on[a-z]+)\s*=/i);
});

test("the six steps point at existing controls across all three tools", () => {
  assert.deepEqual(TOUR_STEPS.map(step => step.tool), ["queues", "queues", "queues", "buddies", "buddies", "chat"]);
  assert.deepEqual(TOUR_STEPS.map(step => step.target),
    ["#queueProfile", "#queueHub", "#queueView", "#friendsAtlas", "#clockImportBtn", "#captureBtn"]);
  for (const step of TOUR_STEPS) {
    assert.ok(html.includes(`id="${step.target.slice(1)}"`));
    assert.ok(step.title && step.copy && step.tip);
  }
  assert.match(TOUR_STEPS[3].title, /Buddies & Guild World Map/);
  assert.match(TOUR_STEPS[3].copy, /30 regions.*buddies and guildmates/);
});

test("the coach prefers below, flips above near the bottom and clamps against both horizontal edges", () => {
  const viewport = { width: 1440, height: 900 };
  const size = { width: 370, height: 320 };
  const first = computePopoverPosition({ left: 1330, right: 1430, top: 10, bottom: 50 }, size, viewport);
  assert.equal(first.above, false);
  assert.equal(first.left + size.width, viewport.width - 14);
  assert.equal(first.top, 72);
  assert.deepEqual(first.ring, { left: 1324, top: 5, width: 111, height: 51 });
  const last = computePopoverPosition({ left: 2, right: 100, top: 810, bottom: 850 }, size, viewport);
  assert.equal(last.above, true);
  assert.equal(last.left, 14);
  assert.equal(last.top + size.height, 788);
  assert.equal(last.ring.left, 5);
});

test("the spotlight and coach stay separate for tall maps, scrolled rooms and short screens", () => {
  for (const [width, height] of [[1440, 900], [768, 900], [728, 900], [390, 844], [844, 390], [320, 568]]) {
    for (const h of [320, 345, 422]) {
      const size = { width: Math.min(370, width - 28), height: Math.min(h, height - 105) };
      for (const [top, bottom] of [[-150, height + 120], [20, height - 100], [height - 50, height], [0, 40]]) {
        const pos = computePopoverPosition({ top, bottom, left: 0, right: width }, size, { width, height });
        const { ring } = pos;
        assert.ok(pos.left >= 14 && pos.left + size.width <= width - 14);
        assert.ok(pos.top >= 14 && pos.top + size.height <= height - 14);
        assert.ok(ring.height > 0 && ring.top >= 5 && ring.top + ring.height <= height - 5);
        assert.ok(ring.left >= 5 && ring.left + ring.width <= width - 5);
        assert.ok(ring.top + ring.height < pos.top || ring.top > pos.top + size.height);
      }
    }
  }
});

test("footer links CSP-safe legal pages and credits ClassicRank", () => {
  const footer = html.match(/<footer class="site-footer">[\s\S]*?<\/footer>/)[0];
  assert.match(footer, /Character data &amp; avatars by ClassicRank/);
  const navigation = footer.match(/<nav class="footer-links"[\s\S]*?<\/nav>/)[0];
  assert.deepEqual([...navigation.matchAll(/<(?:a|button)\b[^>]*>([^<]+)</g)].map(match => match[1]),
    ["Quick Guide", "Feedback", "Privacy Policy", "Terms"]);
  for (const file of ["privacy.html", "terms.html"]) {
    assert.ok(footer.includes(`href="/${file}"`));
    const page = readFileSync(new URL(`../public/${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(page, /<script|<style|\s(?:style|on[a-z]+)\s*=/i);
    assert.match(page, /href="\/styles.css"/);
    assert.match(page, /ClassicRank/);
    for (const term of file === "privacy.html" ?
      ["ml_player_id", "ml_character", "ml_verified_tokens", "ml_recent_rooms", "ml_queue_alerts", "sessionStorage",
        "Clear all local data", "Unverify", "24 hours", "1 year", "/map deletedata", "fonts.gstatic.com"] :
      ["Nexon", "anti-cheat", "18+", "EEA", "Switzerland", "paid tier", "AS IS"]) assert.ok(page.includes(term), term);
  }
});

test("guides describe Discord permissions, deletion and fallback requests without outdated promises", () => {
  assert.match(html, /Open in Web<\/b> on any Discord queue card/);
  assert.match(html, /Read Message History/);
  assert.match(html, /Model fallbacks can make more than one request/);
  assert.doesNotMatch(html, /Edit Pins|Release verification|500 (free )?scans|1 API call|your own Gemini key to Google/i);
  assert.ok(readFileSync(new URL("../public/guide.js", import.meta.url), "utf8").includes("/map deletedata"));
});

test("game safety lives in the policy and the only local reset is in General settings", () => {
  assert.doesNotMatch(html, /privacyModal|openPrivacyBtn|clearSiteData/);
  assert.match(privacy, /Game safety[\s\S]*?screen capture is read-only[\s\S]*?game memory[\s\S]*?anti-cheat/);
  assert.match(privacy, /Preview, cropping and change detection run in your browser/);
  assert.match(privacy, /Settings → General → Clear all local data/);
  assert.equal(html.match(/>Clear all local data<\/button>/g).length, 1);
  const general = html.slice(html.indexOf('id="pane-general"'), html.indexOf('id="pane-crop"'));
  assert.match(general, /id="clearLocalDataBtn"/);
});

test("privacy disclosures distinguish web sessions, tab sign-ins, internal IDs and Discord deletion scope", () => {
  assert.match(privacy, /localStorage[\s\S]*?web-room session token/);
  assert.match(privacy, /sessionStorage<\/code> [^<]*Discord sign-in tokens/);
  assert.match(privacy, /eligibility confirmation/);
  assert.match(privacy, /room and player IDs internally[\s\S]*?opaque per-room IDs/);
  assert.match(privacy, /each Discord server[\s\S]*?profile in that server[\s\S]*?Discord ownership[\s\S]*?each synced browser/);
  assert.match(privacy, /24-hour room token[\s\S]*?5-minute[\s\S]*?Discord ID, IGN and world/);
  for (const file of ["queue.js", "queue-schematics.js", "queue-optimistic.js", "queue-dnd.js", "queue-hud.js", "queue-profiles.js"]) {
    assert.doesNotMatch(readFileSync(new URL(`../public/${file}`, import.meta.url), "utf8"), /hasImage|\/maps\/.*\.png/);
  }
});

test("guide and privacy policy explain separate Scanner whispers and Discord auto-verification", () => {
  assert.match(privacy, /in-game Scanner.*whisper.*browser player ID, IGN and world.*MapleLounge and ClassicRank/);
  assert.match(privacy, /No screenshots, screen sharing or Gemini key/);
  assert.match(privacy, /\/map ign.*auto-verify characters already verified on ClassicRank/);
  assert.doesNotMatch(privacy, /verification.*full window frame|server’s key/i);
  assert.match(html, /\/w ScannerName.*press Enter[\s\S]*LOUNGE-XXXXXX.*second message.*Incorrect ID/);
  assert.doesNotMatch(html, /live (window )?IGN verification|white speech bubble|ML-XXXX/i);
  assert.match(TOUR_STEPS[0].copy, /\/w.*Scanner.*Enter.*LOUNGE-XXXXXX.*separately/);
  assert.match(TOUR_STEPS[0].tip, /\/map ign.*auto-verify.*ClassicRank/);
});

test("buildRoomTourSteps tailors steps by Leader role and skips hidden or missing targets", () => {
  assert.ok(ROOM_TOUR_STEPS.length >= 4 && ROOM_TOUR_STEPS.length <= 6);
  const allTargets = new Set([".minimap", ".quick", ".roster", ".buddy-strip", ".hud-toggle", ".sync-button"]);
  const present = selector => allTargets.has(selector) ? { hidden: false } : null;

  const leaderSteps = buildRoomTourSteps({ canManage: true, query: present });
  assert.equal(leaderSteps.length, 6);
  assert.deepEqual(leaderSteps.map(step => step.target),
    [".minimap", ".quick", ".roster", ".buddy-strip", ".hud-toggle", ".sync-button"]);

  const playerSteps = buildRoomTourSteps({ canManage: false, query: present });
  assert.equal(playerSteps.length, 4);
  assert.ok(playerSteps.every(step => !step.leaderOnly));
  assert.deepEqual(playerSteps.map(step => step.target), [".minimap", ".quick", ".hud-toggle", ".sync-button"]);

  // Hidden buddy strip and missing PiP/Sync fall back or skip cleanly.
  const fallbackMap = {
    ".minimap": { hidden: false },
    ".spot-join-btn": { hidden: false },
    ".spot-group": { hidden: false },
    ".buddy-strip": { hidden: true },
    ".turn-alerts": { hidden: false },
    ".copy": { hidden: false },
  };
  const fallbackSteps = buildRoomTourSteps({ canManage: true, query: selector => fallbackMap[selector] ?? null });
  assert.equal(fallbackSteps.length, 5);
  assert.deepEqual(fallbackSteps.map(step => step.target),
    [".minimap", ".spot-join-btn", ".spot-group", ".turn-alerts", ".copy"]);

  // Lobby or closed room has no matching active-room controls.
  assert.deepEqual(buildRoomTourSteps({ canManage: true, query: () => null }), []);
});

test("startmlroomtour runs filtered room steps without switching tabs, lobby art, or crashing on re-render", t => {
  const { load, seen } = guidePage(t);
  const ui = load();
  const roomNodes = new Map();
  const makeNode = rect => ({
    hidden: false,
    isConnected: true,
    getClientRects: () => [rect],
    getBoundingClientRect: () => rect,
    focus() { this.focused = true; },
  });
  for (const selector of [".minimap", ".quick", ".turn-alerts", ".copy"]) {
    roomNodes.set(selector, makeNode({ top: 80, bottom: 180, left: 20, right: 320, width: 300, height: 100 }));
  }
  ui.queueView.querySelector = selector => roomNodes.get(selector) ?? null;

  const events = [];
  for (const name of ["previewmltool", "previewmlclock", "openmlguide"]) {
    document.addEventListener(name, event => events.push([name, event.detail]));
  }

  ui.openGuideBtn.onclick();
  assert.equal(ui.guideModal.open, true);

  const trigger = makeNode({ top: 10, bottom: 40, left: 200, right: 270, width: 70, height: 30 });
  document.dispatchEvent(new CustomEvent("startmlroomtour", { detail: { canManage: false, trigger } }));

  assert.equal(ui.guideModal.open, false);
  assert.equal(ui.tourModal.open, true);
  assert.equal(ui.tourProgress.textContent, "Step 1 of 4");
  assert.equal(ui.tourTitle.textContent, "Minimap & Spots");
  assert.equal(ui.tourExample.hidden, true);
  assert.deepEqual(events, []);

  // Simulate a live socket update removing all room targets mid-tour (e.g. room closes).
  roomNodes.clear();
  ui.tourNextBtn.dispatchEvent(new Event("click"));
  assert.equal(ui.tourProgress.textContent, "Step 2 of 4");
  assert.equal(ui.tourExample.hidden, true);
  window.dispatchEvent(new Event("resize"));
  window.dispatchEvent(new Event("scroll"));

  // Advance to the final step and finish without marking the lobby tour checklist or switching tabs.
  ui.tourNextBtn.dispatchEvent(new Event("click"));
  ui.tourNextBtn.dispatchEvent(new Event("click"));
  assert.equal(ui.tourNextBtn.textContent, "Finish Tour");
  assert.equal(ui.tourGuideBtn.hidden, false);
  ui.tourGuideBtn.dispatchEvent(new Event("click"));
  assert.equal(ui.tourModal.open, false);
  assert.equal(trigger.focused, true);
  assert.equal(seen(), "steps:guide");
  assert.deepEqual(events, [["openmlguide", { tab: "queues" }]]);

  // Re-rendered header detaches the original trigger: focus falls back to the fresh .room-tour button.
  const freshTourBtn = makeNode({ top: 10, bottom: 40, left: 200, right: 270, width: 70, height: 30 });
  roomNodes.set(".minimap", makeNode({ top: 80, bottom: 180, left: 20, right: 320, width: 300, height: 100 }));
  roomNodes.set(".room-tour", freshTourBtn);
  const detachedTrigger = makeNode({ top: 10, bottom: 40, left: 200, right: 270, width: 70, height: 30 });
  document.dispatchEvent(new CustomEvent("startmlroomtour", { detail: { canManage: false, trigger: detachedTrigger } }));
  detachedTrigger.isConnected = false;
  ui.skipTourBtn.dispatchEvent(new Event("click"));
  assert.equal(ui.tourModal.open, false);
  assert.equal(freshTourBtn.focused, true);

  // Empty room (no matching targets) does not open the tour modal.
  roomNodes.clear();
  document.dispatchEvent(new CustomEvent("startmlroomtour", { detail: { canManage: true } }));
  assert.equal(ui.tourModal.open, false);
});
