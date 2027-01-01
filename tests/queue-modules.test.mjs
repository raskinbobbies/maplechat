// The queue-*.js modules, imported natively and never alongside queue.js: a reference to a queue.js
// global throws a ReferenceError here, while the vm harness in queue.test.mjs would resolve it.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  clearDropHighlights, createDndHandlers, dragAutoScrollDelta, queueReorderPlan, queueSpotDropPlan, setDragging, syncQueueDropZones,
} from "../public/queue-dnd.js";
import { createHudController, detectTurnAlert, expiryApplies, hudSpot, leavingSoon, newSeat, sameOffer } from "../public/queue-hud.js";
import { createOptimisticEngine } from "../public/queue-optimistic.js";
import {
  badgeText, createProfileController, updatedPasses, verificationState, verifiedTokenFor, withVerification,
} from "../public/queue-profiles.js";

const lead = { id: "lead", ign: "Oak" };
const ann = { id: "ann", ign: "Ann" };
const bob = { id: "bob", ign: "Bob" };
const cat = { id: "cat", ign: "Cat" };

function roomState() {
  return {
    status: "active",
    spots: [
      { index: 0, label: "Top", occupant: lead, seatedAt: 1, leavingAt: null, pendingOffer: null },
      { index: 1, label: "Mid", occupant: null, seatedAt: null, leavingAt: null, pendingOffer: null },
      { index: 2, label: "Bot", occupant: null, seatedAt: null, leavingAt: null, pendingOffer: { user: cat, offeredAt: 1, expiresAt: 2 } },
    ],
    queue: [
      { user: ann, joinedAt: 1, preferredSpots: [0] },
      { user: bob, joinedAt: 2 },
    ],
  };
}

function fakeNode(tag = "div") {
  const classes = new Set();
  return {
    tag, dataset: {}, children: [],
    set className(value) { for (const name of value.split(" ")) classes.add(name); },
    classList: {
      add: (...names) => names.forEach(name => classes.add(name)),
      remove: (...names) => names.forEach(name => classes.delete(name)),
      contains: name => classes.has(name),
      toggle: (name, on) => { if (on) classes.add(name); else classes.delete(name); },
    },
    append(...children) { this.children.push(...children); },
  };
}

// Only the page globals the module may use, with every live node matching its #queueHub queries by class.
function fakePage(t) {
  const view = fakeNode();
  const nodes = [];
  const dialog = { closed: 0, close() { this.closed++; } };
  const page = {
    view, nodes, dialog, frames: new Map(),
    track(...added) { nodes.push(...added); return added[0]; },
  };
  const previous = { document: globalThis.document, window: globalThis.window };
  globalThis.document = {
    createElement: fakeNode,
    getElementById: id => ({ queueView: view, queueDialog: dialog })[id] ?? null,
    querySelectorAll(selector) {
      const spot = /data-spot-index="(\d+)"/.exec(selector)?.[1];
      if (spot != null) return nodes.filter(node => node.dataset.spotIndex === spot);
      const names = [...selector.matchAll(/\.([\w-]+)/g)].map(match => match[1]);
      return nodes.filter(node => names.some(name => node.classList.contains(name)));
    },
  };
  let ids = 0;
  globalThis.window = Object.assign(new EventTarget(), {
    innerHeight: 800,
    scrollBy() {},
    requestAnimationFrame(fn) { page.frames.set(++ids, fn); return ids; },
    cancelAnimationFrame(id) { page.frames.delete(id); },
  });
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  });
  return page;
}

function dndRoom(t) {
  const page = fakePage(t);
  const current = { canManage: true, state: roomState() };
  const runs = [], flushes = [], modals = [], submits = [];
  const handlers = createDndHandlers({
    getRoom: () => current,
    run: (...args) => { runs.push(args); },
    displayName: user => user.ign || user.name,
    // The room may only redraw once the drag is over.
    flushRoomRender(target) { flushes.push([target, target.drag]); },
    modal(title, ...contents) { const form = Object.assign(fakeNode("form"), { title, contents }); modals.push(form); return form; },
    button: (label, click, classes) => ({ label, click, classes }),
    submit: (form, label, confirm, classes) => { submits.push({ form, label, confirm, classes }); },
    roomChanged: "The room changed.",
  });
  const dragEvent = (type, fields) => Object.assign(new Event(type), fields);
  // Leaves a live auto-scroll frame and a highlight behind, as a real drag does.
  function drag(source) {
    const row = fakeNode();
    handlers.makeDraggable(current, row, source);
    row.ondragstart({ dataTransfer: { setData() {} } });
    window.dispatchEvent(dragEvent("dragover", { clientY: 0 }));
    assert.equal(current.drag, source);
    assert.equal(page.view.classList.contains("is-dragging"), true);
    assert.equal(page.frames.size, 1);
    return row;
  }
  // Returns the calls the handler made on the event.
  function fire(node, type, fields = {}) {
    const calls = [];
    node[`on${type}`]({ target: node, preventDefault: () => calls.push("prevent"), stopPropagation: () => calls.push("stop"), ...fields });
    return calls;
  }
  function assertTornDown(...highlighted) {
    assert.equal(current.drag, null);
    assert.equal(page.view.classList.contains("is-dragging"), false);
    assert.equal(page.view.classList.contains("is-dragging-waiter"), false);
    assert.equal(page.frames.size, 0);
    window.dispatchEvent(dragEvent("dragover", { clientY: 0 }));
    assert.equal(page.frames.size, 0, "auto-scroll listeners are gone");
    assert.deepEqual(flushes.splice(0), [[current, null]]);
    for (const node of highlighted) {
      for (const name of ["over", "over-queue", "reorder-before", "reorder-after", "over-spot-queue"]) {
        assert.equal(node.classList.contains(name), false, name);
      }
      assert.equal(node.dataset.dropHint, undefined);
    }
  }
  return { ...handlers, page, current, runs, modals, submits, drag, fire, assertTornDown };
}

test("dragAutoScrollDelta ramps up toward either viewport edge", () => {
  assert.deepEqual([400, 110, 710].map(y => dragAutoScrollDelta(y, 800)), [0, 0, 0]);
  assert.deepEqual([109, 55, 0, -40].map(y => dragAutoScrollDelta(y, 800)), [-1, -9, -18, -18]);
  assert.deepEqual([711, 755, 800, 900].map(y => dragAutoScrollDelta(y, 800)), [1, 9, 18, 18]);
});

test("queueSpotDropPlan separates buddies, seated players and waiters", () => {
  const state = roomState();
  const [top, mid, bot] = state.spots;
  assert.equal(queueSpotDropPlan(null, mid, state), null);
  assert.equal(queueSpotDropPlan({ user: ann, fromQueue: true }, null, state), null);
  assert.equal(queueSpotDropPlan({ user: ann }, mid, state), null);

  assert.deepEqual(queueSpotDropPlan({ buddy: { name: "Dee" } }, mid, state), {
    dismiss: false, action: "add_guest", fields: { guest: { ign: "Dee" }, spotIndex: null, preferredSpots: [1] },
  });
  assert.equal(queueSpotDropPlan({ buddy: { name: " " } }, mid, state), null);
  // Already seated there, holding an offer, or waiting for any spot.
  assert.deepEqual(queueSpotDropPlan({ buddy: { name: "oak" } }, top, state), { dismiss: true });
  assert.deepEqual(queueSpotDropPlan({ buddy: { name: "Cat" } }, mid, state), { dismiss: true });
  assert.deepEqual(queueSpotDropPlan({ buddy: { name: "Bob" } }, mid, state), { dismiss: true });

  assert.deepEqual(queueSpotDropPlan({ user: lead, expectedFromSpot: 0 }, bot, state), {
    dismiss: false, targetUserId: "lead", preferredSpots: [2], keepSeat: true, mergePrefs: true,
  });
  assert.deepEqual(queueSpotDropPlan({ user: lead, expectedFromSpot: 0 }, top, state), { dismiss: true });

  const waiter = { user: ann, fromQueue: true, queueSpotIndex: 0 };
  assert.deepEqual(queueSpotDropPlan(waiter, mid, state), {
    dismiss: false, targetUserId: "ann", preferredSpots: [1], queueOnly: true,
  });
  assert.deepEqual(queueSpotDropPlan(waiter, top, state), { dismiss: true });
  assert.equal(queueSpotDropPlan({ ...waiter, user: { id: "gone" } }, mid, state), null);
});

test("queueReorderPlan follows the pointer but never plans a no-op between neighbors", () => {
  const [spot] = roomState().spots;
  // Dee waits elsewhere, so Ann, Bob and Cat are neighbors in this spot's queue.
  const queue = [{ user: ann }, { user: { id: "dee" }, preferredSpots: [1] }, { user: bob, preferredSpots: [0] }, { user: cat }];
  const plan = (from, to, before) => queueReorderPlan({ user: from, fromQueue: true }, { user: to }, spot, queue, before);
  const moved = (from, to, position) => ({ dismiss: false, targetUserId: from.id, anchorUserId: to.id, position });
  assert.deepEqual(plan(ann, cat, true), moved(ann, cat, "before"));
  assert.deepEqual(plan(ann, cat, false), moved(ann, cat, "after"));
  assert.deepEqual(plan(ann, bob, true), moved(ann, bob, "after"));
  assert.deepEqual(plan(bob, ann, false), moved(bob, ann, "before"));
  assert.deepEqual(plan(cat, ann), moved(cat, ann, "before"));
  assert.deepEqual(plan(ann, cat), moved(ann, cat, "after"));
  assert.deepEqual(plan(ann, ann), { dismiss: true });
  assert.equal(plan(ann, { id: "dee" }), null);
  assert.equal(queueReorderPlan({ user: ann }, { user: bob }, spot, queue), null);
});

test("drag page state toggles, hides useless drop zones and clears every highlight", t => {
  const { view, track } = fakePage(t);
  const zones = [0, 1].map(index => {
    const zone = track(fakeNode());
    zone.className = "spot-queue-drop over-spot-queue";
    Object.assign(zone.dataset, { queueSpot: String(index), dropHint: "hint" });
    return zone;
  });
  setDragging(true, true);
  assert.deepEqual(["is-dragging", "is-dragging-waiter"].map(view.classList.contains), [true, true]);
  syncQueueDropZones({ state: roomState() }, { user: ann, fromQueue: true, queueSpotIndex: 0 });
  assert.deepEqual(zones.map(zone => zone.hidden), [true, false]);
  assert.equal(zones[1].textContent, "Move to Mid queue");
  syncQueueDropZones({ state: roomState() }, { user: lead, expectedFromSpot: 0 });
  assert.equal(zones[1].textContent, "Queue for Mid · Keep Top");
  syncQueueDropZones({ state: roomState() }, { buddy: { name: "Ash" } });
  assert.equal(zones[1].textContent, "Queue for Mid");
  clearDropHighlights();
  for (const zone of zones) {
    assert.equal(zone.classList.contains("over-spot-queue"), false);
    assert.equal(zone.classList.contains("spot-queue-drop"), true);
    assert.equal(zone.dataset.dropHint, undefined);
  }
  setDragging(false, true);
  assert.deepEqual(["is-dragging", "is-dragging-waiter"].map(view.classList.contains), [false, false]);
  assert.deepEqual(zones.map(zone => zone.hidden), [false, false]);
});

test("every drop target ends the drag before it runs the drop", t => {
  const room = dndRoom(t);
  const { page, current, runs, drag, fire, assertTornDown } = room;
  const [top, mid] = current.state.spots;
  const annDrag = { user: ann, expectedFromSpot: null, fromQueue: true, queueSpotIndex: 0 };

  // Waiter row: reorder within the queue, then a move from another spot's queue.
  const row = page.track(fakeNode());
  room.waiterDropTarget(current, row, top, current.state.queue[1]);
  drag(annDrag);
  assert.deepEqual(fire(row, "dragover"), ["stop", "prevent"]);
  assert.equal(row.dataset.dropHint, "Move below Bob");
  assert.deepEqual(fire(row, "drop"), ["prevent", "stop"]);
  assertTornDown(row);
  assert.deepEqual(runs.splice(0), [[current, "reorder_queue", { targetUserId: "ann", anchorUserId: "bob", position: "after" }]]);

  const midRow = page.track(fakeNode());
  room.waiterDropTarget(current, midRow, mid, current.state.queue[1]);
  drag(annDrag);
  fire(midRow, "dragover");
  assert.ok(midRow.classList.contains("over-spot-queue"));
  assert.deepEqual(fire(midRow, "drop"), ["prevent", "stop"]);
  assertTornDown(midRow);
  const queued = [current, "move_to_queue", { targetUserId: "ann", preferredSpots: [1], queueOnly: true }];
  assert.deepEqual(runs.splice(0), [queued]);

  // Queue strip.
  const zone = page.track(room.spotQueueDropZone(current, mid));
  drag(annDrag);
  assert.deepEqual(fire(zone, "dragover"), ["stop", "prevent"]);
  assert.deepEqual(fire(zone, "drop"), ["prevent", "stop"]);
  assertTornDown(zone);
  assert.deepEqual(runs.splice(0), [queued]);

  // Queue list: its own padding only, and dropping back on the same queue just ends the drag.
  const list = page.track(fakeNode("ol"));
  room.spotQueueDropTarget(current, list, mid);
  drag(annDrag);
  assert.deepEqual(fire(list, "drop", { target: row }), []);
  assert.equal(current.drag, annDrag);
  assert.deepEqual(fire(list, "drop"), ["prevent", "stop"]);
  assertTornDown(list);
  assert.deepEqual(runs.splice(0), [queued]);
  drag({ ...annDrag, queueSpotIndex: 1 });
  assert.deepEqual(fire(list, "dragover"), ["stop"]);
  assert.deepEqual(fire(list, "drop"), ["prevent", "stop"]);
  assertTornDown(list);
  assert.deepEqual(runs, []);

  // Seat: the drop bubbles, and the action is planned before the drag is cleared.
  const seat = page.track(fakeNode());
  room.dropTarget(current, seat, mid);
  drag({ user: lead, expectedFromSpot: 0 });
  assert.deepEqual(fire(seat, "dragover"), ["prevent"]);
  assert.equal(seat.dataset.dropHint, "Move to 2 · Mid");
  assert.deepEqual(fire(seat, "drop"), ["prevent"]);
  assertTornDown(seat);
  assert.deepEqual(runs.splice(0), [[current, "seat_move", { targetUserId: "lead", spotIndex: 1 }, null, 0]]);

  // Cancelled.
  const source = drag(annDrag);
  source.ondragend();
  assertTornDown(source);
  assert.deepEqual(runs, []);
});

test("seat drops that need a choice go through the injected dialog helpers", t => {
  const { page, current, runs, modals, submits, drag, fire, assertTornDown, dropTarget } = dndRoom(t);
  const [top, mid] = current.state.spots;
  const annDrag = { user: ann, expectedFromSpot: null, fromQueue: true, queueSpotIndex: 0 };
  const open = page.track(fakeNode());
  dropTarget(current, open, mid);
  drag(annDrag);
  fire(open, "drop");
  assertTornDown(open);
  assert.equal(modals[0].title, "Ann · Mid");
  assert.deepEqual(modals[0].children.map(child => child.label), ["Offer Spot", "Seat Now"]);
  modals[0].children[0].click();
  assert.equal(page.dialog.closed, 1);
  assert.deepEqual(runs.splice(0), [[current, "fill", { targetUserId: "ann", spotIndex: 1 }, null, null]]);

  const taken = page.track(fakeNode());
  dropTarget(current, taken, top);
  drag(annDrag);
  fire(taken, "drop");
  assertTornDown(taken);
  assert.deepEqual([modals[1].title, submits[0].label], ["Replace Oak?", "Replace Oak"]);
  submits[0].confirm();
  assert.deepEqual(runs.splice(0), [[current, "seat_move", { targetUserId: "ann", spotIndex: 0 }, "lead", null]]);
  top.occupant = bob;
  assert.throws(() => submits[0].confirm(), /The room changed\./);
  assert.deepEqual(runs, []);
});

test("createOptimisticEngine previews an edit at once and sends it through the injected callbacks", async () => {
  const state = { ...roomState(), ch: 1 };
  const current = { state, canManage: true };
  const sent = [], renders = [], notices = [];
  let respond;
  const { renderEdits, optimisticRun } = createOptimisticEngine({
    getRoom: () => current,
    action(target, name, fields, optimistic) {
      sent.push([target, name, fields, optimistic]);
      return new Promise((resolve, reject) => { respond = { resolve, reject }; });
    },
    renderHud: () => renders.push("hud"),
    renderRoom: () => renders.push("room"),
    notify: message => notices.push(message),
    me: () => "lead",
    myOffer: () => null,
    activeCharacterKey: () => "oak",
    terminalRoomError: () => false,
    roomChanged: "The room changed.",
  });

  renderEdits(current);
  assert.equal(current.state, state);
  assert.deepEqual(renders.splice(0), ["hud", "room"]);

  const drained = optimisticRun(current, "edit_ch", { newCh: 7 });
  assert.equal(current.state.ch, 7);
  assert.equal(state.ch, 1);
  assert.deepEqual(renders.splice(0), ["hud", "room"]);
  assert.deepEqual(sent, [[current, "edit_ch", { newCh: 7 }, true]]);
  // action() takes the edit off the list as it applies the response.
  current.serverState = { ...state, ch: 7 };
  current.pendingEdits.shift();
  respond.resolve();
  assert.equal(await drained, true);
  assert.deepEqual(notices, []);

  const failed = optimisticRun(current, "edit_ch", { newCh: 9 });
  assert.equal(current.state.ch, 9);
  current.pendingEdits.shift();
  respond.reject(new Error("offline"));
  await failed;
  assert.equal(current.state.ch, 7);
  assert.deepEqual(notices, ["offline"]);
});

test("detectTurnAlert distinguishes new offers and seats from socket replays", () => {
  const previous = { ...roomState(), roomId: "forest" };
  const next = structuredClone(previous);
  const [, mid] = next.spots;
  mid.pendingOffer = { user: bob, offeredAt: 23, expiresAt: 50 };
  const offer = detectTurnAlert(previous, next, bob.id);
  assert.deepEqual(offer, { type: "offer", spot: mid, key: "forest:offer:1:23" });
  assert.equal(detectTurnAlert(next, next, bob.id), null);
  assert.equal(detectTurnAlert(previous, next, bob.id, new Set([offer.key])), null);
  assert.ok(sameOffer(structuredClone(mid), mid));
  assert.equal(sameOffer({ ...mid, pendingOffer: { ...mid.pendingOffer, offeredAt: 24 } }, mid), false);

  Object.assign(mid, { pendingOffer: null, occupant: bob, seatedAt: 32 });
  assert.equal(newSeat(previous, next, bob.id), mid);
  assert.deepEqual(detectTurnAlert(previous, next, bob.id), { type: "seat", spot: mid, key: "forest:seat:1:32" });
  assert.equal(detectTurnAlert(next, next, bob.id), null);
  assert.equal(detectTurnAlert(previous, { ...next, roomId: "other" }, bob.id), null);
});

test("HUD spot labels are one-based and leaving soon starts at fifteen minutes", () => {
  const [top, mid] = roomState().spots;
  assert.equal(hudSpot(mid), "2 · Mid");
  const now = 1000;
  assert.equal(leavingSoon(top, now), false);
  top.leavingAt = now + 15 * 60000;
  assert.equal(leavingSoon(top, now - 1), false);
  assert.equal(leavingSoon(top, now), true);
  assert.ok(!leavingSoon({ ...mid, leavingAt: now }, now));
});

function hudRoom(t) {
  fakePage(t);
  function element(tag) {
    return Object.assign(fakeNode(tag), {
      style: {},
      setAttribute(name, value) { this[name] = value; },
      insertBefore(node, before) {
        node.remove();
        this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, node);
        node.parent = this;
      },
      remove() {
        if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1);
        this.parent = null;
      },
    });
  }
  const toggle = element("button");
  document.querySelector = selector => selector === ".hud-toggle" ? toggle : null;
  const win = Object.assign(new EventTarget(), {
    document: { createElement: element, documentElement: element("html"), body: element("body") },
    setInterval(tick) { this.tick = tick; return 42; },
    clearInterval(id) { this.cleared = id; this.tick = null; },
    close() { this.closed = true; },
  });
  window.documentPictureInPicture = { requestWindow: async () => win };
  const notifications = [], actions = [], storage = new Map();
  window.Notification = class {
    static permission = "granted";
    constructor(title, options) { Object.assign(this, { title }, options); notifications.push(this); }
    close() { this.closed = true; }
  };
  const state = { ...roomState(), roomId: "forest", mapName: "Forest", ch: 5, revision: 1 };
  const current = { state, canManage: true, userId: lead.id, seenTurns: new Set() };
  const controller = createHudController({
    getRoom: () => current,
    read: key => storage.get(key) ?? null,
    save: (key, value) => storage.set(key, value),
    byId: () => null, avatarSrc: () => null, displayName: user => user.ign, me: c => c.userId,
    mySpot: c => c.state.spots.find(s => s.occupant?.id === c.userId),
    myOffer: c => c.state.spots.find(s => s.pendingOffer?.user.id === c.userId),
    guest: u => u.id.startsWith("guest_"),
    myEntry: c => c.state.queue.find(e => e.user.id === c.userId),
    isOwnLeaderClaim: (c, claim) => claim.requester.id === c.userId,
    elapsed: () => "1m", countdown: () => "30s", formatShortTimer: () => "3m",
    run: (...args) => actions.push(args),
    runAction: (c, action, fields, validate) => actions.push([c, action, fields, validate()]),
    notify: assert.fail,
  });
  return { controller, current, actions, notifications, win, toggle, storage };
}

test("a returning waiter can unlock the bell and muting in another tab clears their turn alert", t => {
  const { controller, current, notifications, storage } = hudRoom(t);
  let contexts = 0;
  window.AudioContext = class {
    constructor() { contexts++; }
  };
  current.canManage = false;
  current.userId = "viewer";
  controller.unlockBellIfActive();
  assert.equal(contexts, 0);
  current.userId = ann.id;
  controller.unlockBellIfActive();
  assert.equal(contexts, 1);
  document.title = "Queue";
  const previous = structuredClone(current.state);
  current.state.queue.shift();
  Object.assign(current.state.spots[1], { occupant: ann, seatedAt: 5 });
  controller.updateTurnAlert(current, previous);
  assert.match(document.title, /Seated at Mid/);
  assert.equal(notifications[0].tag, "ml-turn-forest");
  storage.set("ml_queue_alerts", "off");
  controller.syncAlertsFromStorage();
  assert.equal(document.title, "Queue");
  assert.ok(notifications[0].closed);
});

test("renderHud reuses the open picker across ticks and refreshes its offer targets", async t => {
  const { controller, current, actions, win } = hudRoom(t);
  await controller.toggleHud(current);
  const { hud } = current;
  await hud.rows.get("wait:bob:pick").control.onclick();
  const picker = () => hud.rows.get("wait-pick:bob").node;
  const original = picker();
  const mid = original.children[1];
  win.tick();
  assert.equal(picker(), original);
  assert.equal(picker().children[1], mid);
  current.state.spots[1].label = "Middle";
  controller.renderHud(current);
  assert.notEqual(picker(), original);
  assert.ok(!hud.list.children.includes(original));
  await picker().children[1].onclick();
  assert.deepEqual(actions, [[current, "fill", { spotIndex: 1, targetUserId: bob.id }, true]]);
});

test("renderHud replaces the claim-wait row when ownership changes at the same expiry", async t => {
  const { controller, current, actions } = hudRoom(t);
  current.canManage = false;
  current.userId = "viewer";
  const expiresAt = Date.now() + 180000;
  current.state.pendingLeaderClaim = { requester: ann, expiresAt };
  await controller.toggleHud(current);
  const key = "claim-wait:" + expiresAt;
  const { hud } = current;
  const other = hud.rows.get(key + ":0");
  assert.ok(!other.control);
  current.userId = ann.id;
  controller.renderHud(current);
  assert.ok(!hud.list.children.includes(other.node));
  const own = hud.rows.get(key + ":1");
  assert.equal(own.control.textContent, "Cancel");
  await own.control.onclick();
  assert.deepEqual(actions, [[current, "cancel_leader_claim"]]);
  current.userId = "viewer";
  controller.renderHud(current);
  assert.ok(!hud.rows.get(key + ":0").control);
  assert.ok(!hud.list.children.includes(own.node));
});

test("updateLeaderAlerts reports consecutive offer expiry once and closes it when filled", t => {
  const { controller, current, notifications } = hudRoom(t);
  const previous = structuredClone(current.state);
  const bot = current.state.spots[2];
  bot.pendingOffer = null;
  Object.assign(current.state, { updatedAt: 2, revision: 3 });
  controller.updateLeaderAlerts(current, previous);
  assert.equal(notifications.length, 0);
  current.state.revision = 2;
  assert.equal(controller.updateLeaderAlerts(current, previous), true);
  controller.updateLeaderAlerts(current, previous);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].body, "Cat's offer on 3 · Bot expired — spot is open");
  const alert = current.expiredOffers.get(2);
  assert.ok(expiryApplies(bot, alert));
  const open = structuredClone(current.state);
  bot.occupant = ann;
  assert.equal(expiryApplies(bot, alert), false);
  controller.updateLeaderAlerts(current, open);
  assert.equal(current.expiredOffers.size, 0);
  assert.ok(notifications[0].closed);
});

test("updateLeaderAlerts deduplicates leadership requests and closes the resolved notification", t => {
  const { controller, current, notifications } = hudRoom(t);
  const previous = structuredClone(current.state);
  current.state.pendingLeaderClaim = { requester: ann, requestedAt: 1, expiresAt: 180001 };
  assert.equal(controller.updateLeaderAlerts(current, previous), true);
  controller.updateLeaderAlerts(current, previous);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].tag, "ml-leader-claim-forest");
  assert.match(notifications[0].body, /Ann requested Party Leadership/);
  current.state.pendingLeaderClaim = null;
  controller.updateLeaderAlerts(current, previous);
  assert.ok(notifications[0].closed);
  assert.equal(current.leaderClaimNotification, null);
});

test("storage sync updates the HUD mute button and closeHud releases the PiP window and listeners", async t => {
  const { controller, current, toggle, win, storage } = hudRoom(t);
  await controller.toggleHud(current);
  const { hud } = current;
  assert.equal(toggle["aria-pressed"], "true");
  storage.set("ml_queue_alerts", "off");
  controller.syncAlertsFromStorage("other");
  assert.equal(hud.mute["aria-pressed"], "true");
  controller.syncAlertsFromStorage("ml_queue_alerts");
  assert.equal(hud.mute["aria-pressed"], "false");
  controller.closeHud(current);
  assert.equal(current.hud, null);
  assert.ok(hud.controller.signal.aborted);
  assert.equal(win.cleared, 42);
  assert.ok(win.closed);
  assert.equal(toggle["aria-pressed"], "false");
});

const windia = { ign: "Leaf", world: "Windia" };
const zenith = { ...windia, world: "Zenith" };

test("stored passes override legacy tokens and are keyed by case-insensitive IGN and world", () => {
  const legacy = withVerification(windia, "old");
  assert.equal(verifiedTokenFor(legacy, "malformed"), "old");
  let passes = updatedPasses("[]", windia, " first ");
  passes = updatedPasses(passes, zenith, "second");
  assert.equal(verifiedTokenFor({ ...legacy, ign: "LEAF" }, passes), "first");
  passes = updatedPasses(passes, windia, " ");
  assert.equal(verifiedTokenFor(windia, passes), undefined);
  assert.equal(verifiedTokenFor(zenith, passes), "second");
});

test("verification requires ownership and a usable pass, and removing it clears the badge", () => {
  const owned = { verified: true, ownedByCaller: true };
  assert.equal(verificationState("pass", owned), "verified");
  assert.equal(verificationState(" ", owned), "locked");
  assert.equal(verificationState("pass", { ...owned, ownedByCaller: false }), "locked");
  assert.equal(verificationState("pass", { verified: false }), "unverified");
  const verified = withVerification(windia, " pass ");
  assert.deepEqual(verified, { ...windia, verified: true, verifiedToken: "pass" });
  assert.equal(badgeText(verified), "✓");
  assert.equal(badgeText({ verified: "true" }), "");
  const released = withVerification(verified, null);
  assert.deepEqual(released, windia);
  assert.equal(badgeText(released), "");
});

function profileStore(storage = new Map(), overrides = {}) {
  const controller = createProfileController({
    read: key => storage.get(key), save: (key, value) => storage.set(key, value), remove: key => storage.delete(key),
    onProfileSaved() {}, ...overrides,
  });
  return { controller, storage };
}

test("the eight-character cap permits switching and updating an existing IGN without displacing a save", () => {
  const { controller, storage } = profileStore();
  for (let i = 0; i < 8; i++) controller.setProfile({ ign: "Alt" + i, world: "Windia" });
  const updated = { ign: "ALT0", world: "Windia", level: 42 };
  controller.setProfile(updated);
  const saved = JSON.parse(storage.get("ml_characters"));
  assert.equal(saved.length, 8);
  assert.deepEqual(saved[0], updated);
  assert.throws(() => controller.setProfile(zenith), /up to 8/);
  assert.deepEqual(JSON.parse(storage.get("ml_characters")), saved);
  assert.deepEqual(JSON.parse(storage.get("ml_character")), updated);
  assert.equal(controller.active, updated);
});

test("profile switching keeps credentials out of the roster and restores the next character's pass", () => {
  const storage = new Map([["ml_character", JSON.stringify(withVerification(windia, "legacy"))], ["ml_player_id", "web_test"]]);
  const { controller } = profileStore(storage);
  controller.setProfile(zenith);
  controller.savePass(zenith, "second");
  assert.equal(controller.actor("Windia").verifiedToken, undefined);
  assert.equal(controller.actor("Zenith").verifiedToken, "second");
  assert.deepEqual(JSON.parse(storage.get("ml_characters")), [windia, zenith]);
  assert.deepEqual(JSON.parse(storage.get("ml_verified_tokens")), { "leaf:Windia": "legacy", "leaf:Zenith": "second" });
  controller.savePass(windia, "renewed");
  assert.deepEqual(controller.active, withVerification(zenith, "second"));
  const reloaded = profileStore(storage).controller;
  reloaded.removeCharacter(zenith);
  assert.deepEqual(JSON.parse(storage.get("ml_character")), withVerification(windia, "renewed"));
  assert.equal(reloaded.actor("Windia").verifiedToken, "renewed");
  reloaded.savePass(windia, null);
  assert.equal(verifiedTokenFor(reloaded.active, storage.get("ml_verified_tokens")), undefined);
  reloaded.removeCharacter(windia);
  assert.equal(storage.has("ml_character"), false);
});

test("a cross-tab profile switch refreshes the current room and closes a pending verification", () => {
  let room = null;
  const changes = [];
  const dialog = { querySelector: selector => selector.includes(".verify-card"), close() { this.closed = true; } };
  const { controller, storage } = profileStore(new Map(), {
    getRoom: () => room, profileChanged: current => changes.push(current), byId: id => id === "queueDialog" && dialog,
  });
  controller.setProfile(windia);
  room = { state: roomState() };
  storage.set("ml_character", JSON.stringify(zenith));
  assert.equal(controller.syncProfileFromStorage("other"), false);
  assert.equal(controller.active, windia);
  assert.equal(controller.syncProfileFromStorage("ml_character"), true);
  assert.deepEqual(controller.active, zenith);
  assert.deepEqual(changes, [room]);
  assert.ok(dialog.closed);
});

test("personal layouts strip room data, enforce geometry and survive storage damage", async () => {
  const { cleanLayout, loadLayouts } = await import("../public/queue-layouts.js");
  const safe = { title: "My layout", mapSlug: "custom", mapName: "Cave", spots: [{ label: "Top", x: .4, y: .2 }] };
  const room = { ...safe, leaderToken: "private", ch: 2, spots: [{ ...safe.spots[0], occupant: { id: "other" }, note: "private" }] };
  assert.deepEqual(cleanLayout(room), safe);
  assert.deepEqual(loadLayouts(JSON.stringify([room, null, {}, { ...safe, spots: [{ label: "Left", x: 2, y: .4 }] }])), [safe]);
  assert.deepEqual(loadLayouts("invalid"), []);
});

test("early turn alerts require first place, an eligible spot and an upcoming departure", async () => {
  const { upcomingSpot } = await import("../public/queue-hud.js");
  const now = 100000;
  const spot = { index: 0, occupant: { id: "player" }, leavingAt: now + 600000 };
  const me = { user: { id: "me" }, preferredSpots: [0] };
  const other = { user: { id: "other" }, preferredSpots: [1] };
  const room = { status: "active", queue: [other, me], spots: [spot] };
  assert.equal(upcomingSpot(room, "me", now), spot);
  assert.equal(upcomingSpot(room, "me", now - 1), null);
  assert.equal(upcomingSpot(room, "me", spot.leavingAt), null);
  assert.equal(upcomingSpot({ ...room, status: "closed" }, "me", now), null);
  other.preferredSpots = [];
  assert.equal(upcomingSpot(room, "me", now), null);
  room.queue = [me];
  spot.pendingOffer = { user: other.user };
  assert.equal(upcomingSpot(room, "me", now), null);
});

test("odd round-trip times produce integer timestamps for preset starts", async t => {
  const { serverNow, syncClock } = await import("../public/queue-time.js?odd");
  let now = 1000;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async () => {
    now += 11;
    return Response.json({ now: 1005 });
  });
  await syncClock();
  assert.ok(Number.isSafeInteger(serverNow() + 900000));
});

test("deadline clock corrects a fast device and retains the estimate when offline", async t => {
  const { serverNow, syncClock } = await import("../public/queue-time.js?test");
  const correct = Date.now() - 600000;
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => Response.json({ now: correct });
  await syncClock();
  assert.ok(Math.abs(serverNow() - correct) < 1000);
  globalThis.fetch = async () => { throw new Error("offline"); };
  await syncClock();
  assert.ok(Math.abs(serverNow() - correct) < 1000);
});
