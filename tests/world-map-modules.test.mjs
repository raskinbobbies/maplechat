import assert from "node:assert/strict";
import test from "node:test";
import { arrangeParty, mapLayout, mapPinSize, partySlots } from "../public/world-map-layout.js";
import { padSocialBox, planGuildImport, reconcileSocialPage } from "../public/buddy-reconcile.js";

test("party slots paint from back to front and reserve space for overflow", () => {
  const party = partySlots(3, 40, false, 2);
  assert.deepEqual(party.slots.map(slot => slot.rank), [2, 1, 0]);
  assert.ok(party.slots[0].dy < party.slots[1].dy);
  assert.equal(party.badge.left + party.badge.width, party.right);
  assert.ok(party.top < partySlots(3, 40, false).top);
});

test("a roomy map caps large parties and keeps empty regions visible", () => {
  const regions = [{ zone: { id: "br" }, friends: Array(40) }, { zone: { id: "jp" }, friends: [] }];
  const [full, empty] = mapLayout(regions, false);
  assert.equal(full.count, 30);
  assert.equal(full.party.slots.length, full.count);
  assert.ok(full.party.badge);
  assert.equal(empty.label, "Japan");
  assert.equal(empty.count, 0);
});

test("pin spacing uses the picker coordinates of neighboring zones", () => {
  const zone = { pin: [100, 100] };
  assert.equal(mapPinSize(zone, [zone, { pin: [150, 150], pickerPin: [120, 110] }]), 20);
});

test("seen friends get a place before sprite bulk determines front-row order", () => {
  const friends = Object.freeze([{ name: "Ash" }, { name: "Oak" }, { name: "Ivy" }]);
  const seen = friend => friend.name === "Ivy";
  const metrics = friend => ({ bulk: seen(friend) ? 5 : 1 });
  assert.deepEqual(arrangeParty(friends, 2, seen), [friends[2], friends[0]]);
  assert.deepEqual(arrangeParty(friends, 2, seen, metrics), [friends[0], friends[2]]);
});

test("social crop padding clamps at opposite image edges", () => {
  assert.deepEqual(padSocialBox({ x: 0, y: .5, w: .5, h: .5 }, .25), { x: 0, y: .25, w: .75, h: .75 });
});

test("matching level and job reconcile an OCR variant across pages", () => {
  const entries = new Set(), dismissed = new Set();
  for (const [pageIndex, name] of ["Map1e", "Maple", "Maple"].entries()) {
    reconcileSocialPage(entries, [{ name, job: "Cleric", level: 42 }], { pageIndex, dismissed });
  }
  assert.equal(entries.size, 1);
  const [entry] = entries;
  assert.equal(entry.name, "Maple");
  assert.equal(entry.pages.size, 3);
});

test("guild planning cleans and deduplicates names without changing saved friends", () => {
  const saved = Object.freeze({ name: "Oak", zoneId: "jp" });
  const roster = [" oak ", "..", "Ivy", "IVY"].map(ign => ({ ign }));
  const result = planGuildImport({ name: "Maple", roster }, false, [saved]);
  assert.equal(result.added, 1);
  assert.deepEqual(result.friends, [
    { name: "Oak", zoneId: "jp", tag: "Guild: Maple" },
    { name: "Ivy", zoneId: "", tag: "Guild: Maple" },
  ]);
});
