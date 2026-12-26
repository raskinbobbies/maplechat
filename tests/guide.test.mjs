import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { GUIDE_TABS, TOUR_STEPS, computePopoverPosition, initWelcome, shouldShowWelcomeBar } from "../public/guide.js";
import { parseRoomLink, parseRoomQuery } from "../public/queue.js";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

test("first visit only offers the tour when the seen key is absent", () => {
  assert.equal(shouldShowWelcomeBar("", null), true);
  assert.equal(shouldShowWelcomeBar("#other", undefined, "?from=discord"), true);
  for (const seen of ["1", "0", "", "true"]) assert.equal(shouldShowWelcomeBar("", seen), false);
});

test("welcome links a first character, adapts for alts and remembers either dismissal", t => {
  const elements = Object.fromEntries(["tourWelcome", "queueProfile", "welcomeClaimBtn", "dismissTourBtn"]
    .map(id => [id, Object.assign(new EventTarget(), { dataset: {} })]));
  const storage = new Map();
  const doc = Object.assign(new EventTarget(), { getElementById: id => elements[id] });
  for (const [key, value] of Object.entries({
    document: doc, location: new URL("https://maplelounge.app/"),
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
  })) {
    const previous = globalThis[key];
    globalThis[key] = value;
    t.after(() => { if (previous === undefined) delete globalThis[key]; else globalThis[key] = previous; });
  }
  let claims = 0;
  doc.addEventListener("addmlcharacter", () => claims++);
  elements.tourWelcome.dataset.syncing = "1";
  initWelcome();
  assert.equal(elements.tourWelcome.hidden, true);
  delete elements.tourWelcome.dataset.syncing;
  elements.tourWelcome.dispatchEvent(new Event("syncend"));
  assert.equal(elements.tourWelcome.hidden, false);
  assert.equal(elements.welcomeClaimBtn.textContent, "Link Character");
  elements.welcomeClaimBtn.onclick();
  assert.equal(claims, 1);
  assert.equal(storage.get("ml_tour_seen"), "1");
  storage.clear();
  elements.queueProfile.dataset.world = "windia";
  initWelcome();
  assert.equal(elements.welcomeClaimBtn.textContent, "Add Character");
  elements.dismissTourBtn.onclick();
  assert.equal(elements.tourWelcome.hidden, true);
  assert.equal(claims, 1);
  initWelcome();
  assert.equal(elements.tourWelcome.hidden, true);
});

test("room invitations suppress the welcome bar even with other parameters or a Discord token", () => {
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

test("privacy disclosures distinguish web sessions, tab sign-ins, internal IDs and Discord deletion scope", () => {
  const privacy = readFileSync(new URL("../public/privacy.html", import.meta.url), "utf8");
  const modal = html.match(/id="privacyModal"[\s\S]*?<\/dialog>/)[0];
  for (const text of [privacy, modal]) {
    assert.match(text, /localStorage[\s\S]*?web-room session token/);
    assert.match(text, /sessionStorage<\/code> [^<]*Discord sign-in tokens/);
    assert.match(text, /eligibility confirmation/);
    assert.match(text, /room and player IDs internally[\s\S]*?opaque per-room IDs/);
    assert.match(text, /each Discord server[\s\S]*?profile in that server[\s\S]*?Discord ownership[\s\S]*?each synced browser/);
    assert.match(text, /24-hour room token[\s\S]*?5-minute[\s\S]*?Discord ID, IGN and world/);
  }
  assert.doesNotMatch(readFileSync(new URL("../public/queue.js", import.meta.url), "utf8"), /hasImage|\/maps\/.*\.png/);
});

test("guide and privacy notices explain separate Scanner whispers and Discord auto-verification", () => {
  const privacy = readFileSync(new URL("../public/privacy.html", import.meta.url), "utf8");
  const modal = html.match(/id="privacyModal"[\s\S]*?<\/dialog>/)[0];
  for (const text of [privacy, modal]) {
    assert.match(text, /in-game Scanner.*whisper.*browser player ID, IGN and world.*MapleLounge and ClassicRank/);
    assert.match(text, /No screenshots, screen sharing or Gemini key/);
    assert.match(text, /\/map ign.*auto-verify characters already verified on ClassicRank/);
    assert.doesNotMatch(text, /verification.*full window frame|server’s key/i);
  }
  assert.match(html, /\/w ScannerName.*press Enter[\s\S]*LOUNGE-XXXXXX.*second message.*Incorrect ID/);
  assert.doesNotMatch(html, /live (window )?IGN verification|white speech bubble|ML-XXXX/i);
  assert.match(TOUR_STEPS[0].copy, /\/w.*Scanner.*Enter.*LOUNGE-XXXXXX.*separately/);
  assert.match(TOUR_STEPS[0].tip, /\/map ign.*auto-verify.*ClassicRank/);
});
