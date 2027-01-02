// Queue drag and drop: what a drop would do, and the handlers that preview and run it.

import { serverNow } from "./queue-time.js";
import { el } from "./queue-schematics.js";

export const isOpen = spot => !spot.occupant && !spot.pendingOffer;

export function spotQueue(queue, index) {
  return queue.filter(entry => !entry.preferredSpots?.length || entry.preferredSpots.includes(index));
}

export function dragAutoScrollDelta(clientY, viewportHeight) {
  const top = 110, bottom = 90, max = 18;
  const fromBottom = viewportHeight - clientY;
  if (clientY < top) return -Math.ceil(max * Math.min(1, (top - clientY) / top));
  if (fromBottom < bottom) return Math.ceil(max * Math.min(1, (bottom - fromBottom) / bottom));
  return 0;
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

const queryAll = selector => (typeof document.querySelectorAll === "function" ? [...document.querySelectorAll(selector)] : []);

export function setDragging(on, waiter = false) {
  if (typeof document.getElementById === "function") {
    const view = document.getElementById("queueView");
    view?.classList.toggle("is-dragging", on);
    view?.classList.toggle("is-dragging-waiter", Boolean(on && waiter));
  }
  if (!on) {
    for (const zone of queryAll("#queueHub .spot-queue-drop")) zone.hidden = false;
  }
}

export function syncQueueDropZones(current, source) {
  for (const zone of queryAll("#queueHub .spot-queue-drop")) {
    const spot = current.state?.spots?.[Number(zone.dataset.queueSpot)];
    const plan = spot ? queueSpotDropPlan(source, spot, current.state) : null;
    zone.hidden = !plan || Boolean(plan.dismiss);
    if (!zone.hidden) zone.textContent = queueSpotDropHint(plan, spot, current.state.spots[source.expectedFromSpot]);
  }
}

export function clearDropHighlights() {
  for (const item of queryAll("#queueHub :is(.over,.over-queue,.reorder-before,.reorder-after,.over-spot-queue)")) {
    item.classList.remove("over", "over-queue", "reorder-before", "reorder-after", "over-spot-queue");
    delete item.dataset.dropHint;
  }
}

function queueSpotDropHint(plan, spot, from) {
  if (plan.queueOnly) return `Move to ${spot.label} queue`;
  return `Queue for ${spot.label}` + (plan.keepSeat ? ` · Keep ${from?.label || "seat"}` : "");
}

// Keep the native drag image above the pointer so it doesn't cover the drop target.
function setPlayerDragImage(transfer, name) {
  if (!transfer.setDragImage) return;
  const preview = el("div", "queue-drag-preview", el("span", "", name));
  preview.setAttribute("aria-hidden", "true");
  document.body.append(preview);
  transfer.setDragImage(preview, 12, preview.offsetHeight - 1);
  setTimeout(() => preview.remove(), 0);
}

export function createDndHandlers({
  getRoom, run, displayName, flushRoomRender, modal, button, submit, roomChanged, availabilityLabel,
}) {
  let stopScroll = () => {};
  const stopDragAutoScroll = () => stopScroll();

  // Native HTML5 drags block wheel scrolling, so scroll while the drag nears a viewport edge.
  function startDragAutoScroll(current) {
    stopDragAutoScroll();
    const listeners = new AbortController();
    const { signal } = listeners;
    let delta = 0, frame = null;
    function step() {
      frame = null;
      if (getRoom() !== current || !current.drag) return stopDragAutoScroll();
      if (!delta) return;
      window.scrollBy({ top: delta, behavior: "instant" });
      frame = window.requestAnimationFrame(step);
    }
    stopScroll = () => {
      listeners.abort();
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = null;
      stopScroll = () => {};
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
      window.addEventListener(type, stopDragAutoScroll, { capture: true, signal });
    }
    // visibilitychange bubbles from the document to the window.
    for (const type of ["blur", "visibilitychange"]) {
      window.addEventListener(type, stopDragAutoScroll, { signal });
    }
  }

  // Every drag ends here, whether it was dropped or cancelled. Returns the drag it ended.
  function finishDrop(current) {
    setDragging(false);
    clearDropHighlights();
    const drag = current.drag;
    current.drag = null;
    stopDragAutoScroll();
    flushRoomRender(current);
    return drag;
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
        const drag = finishDrop(current);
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
      const drag = finishDrop(current);
      if (movePlan.dismiss || !drag) return;
      runQueueSpotDrop(current, movePlan);
    };
  }

  // Wires a strip or list that queues the dragged player for one spot.
  function queueDropArea(current, node, spot, planFor) {
    const onOver = event => {
      const plan = planFor(event);
      if (!plan) return;
      event.stopPropagation?.();
      if (plan.dismiss) {
        clearDropHighlights();
        return;
      }
      event.preventDefault();
      clearDropHighlights();
      node.classList.add("over-spot-queue");
    };
    node.ondragenter = onOver;
    node.ondragover = onOver;
    node.ondragleave = event => {
      if (!node.contains?.(event.relatedTarget)) {
        if (node.classList.contains("over-spot-queue")) event.stopPropagation?.();
        node.classList.remove("over-spot-queue");
        delete node.dataset.dropHint;
      }
    };
    node.ondrop = event => {
      const plan = planFor(event);
      if (!plan) return;
      event.preventDefault();
      event.stopPropagation?.();
      const drag = finishDrop(current);
      if (plan.dismiss || !drag) return;
      runQueueSpotDrop(current, plan);
    };
  }

  function spotQueueDropZone(current, spot) {
    const zone = el("div", "spot-queue-drop");
    zone.dataset.queueSpot = String(spot.index);
    queueDropArea(current, zone, spot, () => queueSpotDropPlan(current.drag, spot, current.state));
    return zone;
  }

  function spotQueueDropTarget(current, list, spot) {
    if (!current.canManage) return;
    queueDropArea(current, list, spot, event => {
      // Rows handle their own drops.
      if (event.target !== list || !current.drag) return null;
      if (current.drag.fromQueue && current.drag.queueSpotIndex === spot.index) return { dismiss: true };
      return queueSpotDropPlan(current.drag, spot, current.state);
    });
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
    const inControl = target => {
      const control = target?.closest?.("input, button, summary");
      return control && control !== node;
    };
    node.onpointerdown = event => { pressedControl = inControl(event.target); };
    node.ondragstart = event => {
      if (pressedControl || inControl(event.target)) {
        event.preventDefault();
        return;
      }
      current.drag = source;
      event.dataTransfer.effectAllowed = source.buddy ? "copy" : "move";
      const name = displayName(source.buddy || source.user);
      event.dataTransfer.setData("text/plain", name);
      setPlayerDragImage(event.dataTransfer, name);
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
      // Keep a click synthesized at the end of a drag from opening the buddy dialog.
      setTimeout(() => node.classList.remove("dragging"), 0);
      finishDrop(current);
    };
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
      clearOwn();
      // Teardown clears the drag that route() reads.
      const drop = route();
      const drag = finishDrop(current);
      if (!drop || !drag) return;
      const { action, fields } = drop;
      const { expectedFromSpot } = drag;
      const start = current.state.queue?.find(q => q.user.id === fields.targetUserId)?.availableAt;
      const later = start > serverNow() && expectedFromSpot == null;
      const warning = later ? `${availabilityLabel(start)}. Confirm they’re ready before continuing. ` : "";
      if (later && (action === "choose" || action === "seat_move")) fields.allowEarly = true;
      if (action === "choose") {
        const form = modal(`${displayName(drag.user)} · ${spot.label}`);
        if (later) form.append(el("p", "meta", warning));
        for (const [name, label] of [["fill", later ? "Offer early" : "Offer Spot"], ["seat_move", later ? "Seat early" : "Seat Now"]]) {
          form.append(button(label, () => {
            document.getElementById("queueDialog").close();
            run(current, name, fields, expectedOccupantId, expectedFromSpot);
          }, name === "fill" && !later ? "green" : ""));
        }
      } else if (action === "seat_move" && spot.occupant && expectedFromSpot == null) {
        const form = modal(
          `Replace ${displayName(spot.occupant)}?`,
          el("p", "", `${warning}Replace ${displayName(spot.occupant)} on ${spot.label} with ${displayName(drag.user)}? ${displayName(spot.occupant)} will be removed from this spot.`),
        );
        submit(form, `${later ? "Seat early and replace" : "Replace"} ${displayName(spot.occupant)}`, () => {
          if (!current.canManage || current.state.spots[spot.index]?.occupant?.id !== expectedOccupantId) {
            throw new Error(roomChanged);
          }
          document.getElementById("queueDialog").close();
          return run(current, "seat_move", fields, expectedOccupantId, expectedFromSpot);
        }, "orange");
      } else run(current, action, fields, expectedOccupantId, expectedFromSpot);
    };
  }

  return { stopDragAutoScroll, makeDraggable, waiterDropTarget, spotQueueDropZone, spotQueueDropTarget, dropTarget };
}
