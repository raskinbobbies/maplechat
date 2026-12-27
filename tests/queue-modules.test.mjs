// The queue-*.js modules, imported natively and never alongside queue.js: a reference to a queue.js
// global throws a ReferenceError here, while the vm harness in queue.test.mjs would resolve it.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  clearDropHighlights, createDndHandlers, dragAutoScrollDelta, queueReorderPlan, queueSpotDropPlan, setDragging, syncQueueDropZones,
} from "../public/queue-dnd.js";
import { createOptimisticEngine } from "../public/queue-optimistic.js";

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
  assert.equal(midRow.dataset.dropHint, "Move to 2 · Mid queue");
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
