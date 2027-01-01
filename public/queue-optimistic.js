// Optimistic queue edits: preview clicks on the latest snapshot, then send them in order.

import { serverNow } from "./queue-time.js";

export const instantActions = new Set(["set_eta", "set_pref", "seat_move", "move_to_queue", "reorder_queue", "remove", "edit_ch"]);

export function offerKey({ index, pendingOffer: { user, offeredAt, expiresAt } }) {
  return `expired:${index}:${user.id}:${offeredAt ?? expiresAt}`;
}

export function normalizePreferences(indices, count) {
  const spots = new Set((indices ?? []).filter(i => Number.isInteger(i) && i >= 0 && i < count));
  return spots.size === count ? [] : [...spots].sort((a, b) => a - b);
}

// Only patch copies of spot and queue records. Timers follow their occupant, not the platform.
export function previewEdit(state, edit) {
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
      if (!edit.sent && (Array.isArray(preferredSpots) || fields.availableAt !== undefined)) edit.fields = { trainMinutes: fields.trainMinutes };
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
    if (fields.availableAt !== undefined && (entry.availableAt ?? null) !== fields.availableAt) {
      if (fields.availableAt) entry.availableAt = fields.availableAt;
      else delete entry.availableAt;
      changed = true;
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
        const { availableAt, trainMinutes } = offered?.pendingOffer ?? {};
        if (offered) offered.pendingOffer = null;
        if (waiting < 0) {
          const prefs = Array.isArray(preferredSpots) ? normalizePreferences(preferredSpots, state.spots.length) : [];
          state.queue.push({ user, joinedAt: now, ...(availableAt ? { availableAt } : {}),
            ...(trainMinutes ? { trainMinutes } : {}), ...(prefs.length ? { preferredSpots: prefs } : {}) });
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

export function createOptimisticEngine({
  getRoom, action, renderHud, renderRoom, notify, me, myOffer, activeCharacterKey, terminalRoomError, roomChanged,
}) {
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
    if (getRoom() === current) {
      renderHud(current);
      renderRoom(current);
    }
  }

  function optimisticRun(current, name, fields, expectedOccupantId, expectedFromSpot) {
    if (getRoom() !== current || current.state.status !== "active") return;
    current.serverState ??= current.state;
    const pending = current.pendingEdits ??= [];
    const edit = { name, fields, now: serverNow(), userId: me(current), owner: activeCharacterKey() };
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
        if (getRoom() === current && !failed) notify(roomChanged);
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
        if (getRoom() === current) notify(err.message);
        failed = true;
        if (terminal) return false;
      } finally {
        current.cancellingOffer = null;
      }
    }
    return current.pendingEdits === pending && current.state.status === "active";
  }

  return { renderEdits, optimisticRun };
}
