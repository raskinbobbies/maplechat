import { test } from "node:test";
import assert from "node:assert/strict";
import { elapsed, parseBuddies, parseRoomHash, parseRoomLink, togglePreference, zoneBands } from "../public/queue.js";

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
