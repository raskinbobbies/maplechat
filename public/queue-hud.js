import { serverNow } from "./queue-time.js";
// Queue turn alerts, leader notifications and the Document Picture-in-Picture Mini HUD.
import { isOpen, spotQueue } from "./queue-dnd.js";
import { offerKey } from "./queue-optimistic.js";

export function newSeat(previous, next, userId) {
  const seat = next.spots.find(s => s.occupant?.id === userId);
  return seat && !previous.spots.some(s => s.index === seat.index && s.occupant?.id === userId) ? seat : null;
}

// The caller records the returned key for the lifetime of this room, across socket retries.
export function detectTurnAlert(previous, next, userId, seen = new Set()) {
  if (!userId || !previous || previous.roomId !== next.roomId || (next.status && next.status !== "active")) return null;
  const offer = next.spots.find(s => s.pendingOffer?.user?.id === userId);
  if (offer) {
    const { index, pendingOffer: { offeredAt } } = offer;
    const key = `${next.roomId}:offer:${index}:${offeredAt}`;
    if (seen.has(key) || previous.spots.some(s => s.index === index &&
      s.pendingOffer?.user?.id === userId && s.pendingOffer.offeredAt === offeredAt)) return null;
    return { type: "offer", spot: offer, key };
  }
  if (!previous.queue.some(entry => entry.user.id === userId)) return null;
  const seat = newSeat(previous, next, userId);
  if (!seat) return null;
  const key = `${next.roomId}:seat:${seat.index}:${seat.seatedAt}`;
  return seen.has(key) ? null : { type: "seat", spot: seat, key };
}

export function sameOffer(latest, expected) {
  return latest?.pendingOffer && offerKey(latest) === offerKey(expected);
}

export function expiryApplies(spot, alert) {
  return spot && !spot.pendingOffer && spot.occupant?.id === alert.occupantId;
}

export const leavingSoon = (spot, now = serverNow()) => spot.occupant && spot.leavingAt != null && spot.leavingAt - now <= 15 * 60000;
export const hudSpot = spot => `${spot.index + 1} · ${spot.label}`;

export function nextReady(queue, spot, now = serverNow()) {
  return spotQueue(queue, spot.index).find(entry => entry.user.id !== spot.occupant?.id &&
    (!entry.availableAt || entry.availableAt <= now));
}

export function upcomingSpot(state, id, now = serverNow()) {
  if (!id || state.status !== "active" || state.spots.some(s => s.pendingOffer?.user.id === id)) return null;
  return state.spots.filter(s => s.occupant && s.occupant.id !== id && !s.pendingOffer &&
    s.leavingAt > now && s.leavingAt <= now + 10 * 60000 &&
    nextReady(state.queue, s, now)?.user.id === id)
    .sort((a, b) => a.leavingAt - b.leavingAt)[0] || null;
}

export function createHudController({
  getRoom, read, save, alertsKey = "ml_queue_alerts",
  me, mySpot, myEntry, myOffer, displayName, guest, isOwnLeaderClaim,
  formatShortTimer, formatTrainDuration, availabilityLabel, etaStatus, elapsed, countdown,
  run, runAction, renderRoom, notify, byId, avatarSrc,
}) {
  let alerts = read(alertsKey);
  let bell;
  let activeTurn;

  function unlockBell() {
    if (alerts === "off") return;
    try {
      bell ||= new (window.AudioContext || window.webkitAudioContext)();
      if (bell.state === "suspended") bell.resume().catch(() => {});
    } catch { /* Audio can be disabled by browser policy. */ }
  }

  function unlockBellIfActive() {
    // Returning waiters may have reloaded since clicking Join Queue.
    const room = getRoom();
    if (room?.state?.status === "active" && bell?.state !== "running" && (room.canManage || myEntry(room))) unlockBell();
  }

  function chime() {
    if (bell?.state !== "running") return;
    try {
      for (const [delay, frequency] of [[0, 659], [0.16, 988]]) {
        const start = bell.currentTime + delay;
        const tone = bell.createOscillator();
        const volume = bell.createGain();
        tone.frequency.value = frequency;
        volume.gain.setValueAtTime(0, start);
        volume.gain.linearRampToValueAtTime(0.09, start + 0.012);
        volume.gain.exponentialRampToValueAtTime(0.0001, start + 0.65);
        tone.connect(volume).connect(bell.destination);
        tone.start(start);
        tone.stop(start + 0.66);
      }
    } catch { /* Keep the visual alerts if the audio device is unavailable. */ }
  }

  function clearTurnAlert() {
    if (!activeTurn) return;
    document.title = activeTurn.originalTitle;
    clearTimeout(activeTurn.timer);
    activeTurn.notification?.close();
    activeTurn = null;
  }

  function updateTurnAlert(current, previous, alreadyChimed) {
    const { state, seenTurns } = current;
    if (state.status !== "active") return clearTurnAlert();
    const event = detectTurnAlert(previous, state, me(current), seenTurns);
    if (activeTurn) {
      const spot = activeTurn.offer ? myOffer(current) : mySpot(current);
      if (event || spot?.index !== activeTurn.index) clearTurnAlert();
    }
    if (!event) return;
    seenTurns.add(event.key);
    const { spot } = event;
    const offer = event.type === "offer";
    const expires = offer && spot.pendingOffer.expiresAt;
    if (alerts === "off" || (offer && expires !== null && expires <= serverNow())) return;
    const title = offer ? `Your turn! ${spot.label}` : `Seated at ${spot.label}`;
    activeTurn = { originalTitle: document.title, index: spot.index, offer };
    document.title = `🔔 ${title} — MapleLounge`;
    if (expires) activeTurn.timer = setTimeout(clearTurnAlert, expires - serverNow());
    if (!alreadyChimed) chime();
    if (window.Notification?.permission !== "granted") return;
    try {
      const notification = new window.Notification(`${title} — ${state.mapName}`, {
        body: !offer ? "You've been moved into the party!" :
          expires === null ? "Claim your spot when ready." : "Claim your spot within 5 minutes.",
        tag: `ml-turn-${state.roomId}`, requireInteraction: true,
      });
      activeTurn.notification = notification;
      notification.onclick = () => {
        window.focus();
        if (activeTurn?.notification === notification) clearTurnAlert();
      };
    } catch { /* Some mobile browsers only support service worker notifications. */ }
  }

  const earlyKey = "ml_queue_early_alerts";
  let early = read(earlyKey) === "on";

  function checkEarly(current) {
    if (!early || alerts === "off" || current.ended || !myEntry(current) ||
        !["Live", "Polling"].includes(current.status) || Date.now() - current.freshAt > 60000) return;
    const state = current.serverState || current.state;
    const spot = upcomingSpot(state, me(current));
    if (!spot) return;
    const key = [state.roomId, spot.index, spot.leavingAt].join("/");
    if (!firstAlert(current, "next/" + key)) return;
    const recent = (read("ml_queue_early_seen") || "").split(",");
    if (recent.includes(key)) return;
    save("ml_queue_early_seen", [key, ...recent].slice(0, 30).join(","));
    const title = "You’re next for " + spot.label;
    const minutes = Math.ceil((spot.leavingAt - serverNow()) / 60000);
    const body = `${displayName(spot.occupant)} expects to leave in ${minutes} min. Wait for an offer.`;
    notify(title + ". " + body);
    chime();
    if (window.Notification?.permission === "granted") {
      try {
        const n = new window.Notification(title + " — " + state.mapName, { body, tag: "ml-next-" + state.roomId });
        n.onclick = () => { window.focus(); n.close(); };
      } catch { /* In-room notice and chime still work. */ }
    }
  }

  function updateEarlyButton(toggle) {
    if (!toggle) return;
    toggle.textContent = early ? (alerts === "off" ? "Next alert paused" : "Next alert on") : "Alert when next";
    toggle.title = "Alert me when I’m first in line and a player expects to leave within 10 minutes.";
    toggle.setAttribute("aria-pressed", String(early));
  }

  function toggleEarly(event) {
    early = !early;
    save(earlyKey, early ? "on" : "off");
    if (early) unlockBell();
    updateEarlyButton(event.currentTarget);
    if (early && alerts === "off") notify("Turn on queue alerts to hear early alerts.");
    else if (early && getRoom()) checkEarly(getRoom());
  }

  function syncAlertsFromStorage(key = null) {
    if (key === null || key === earlyKey) {
      early = read(earlyKey) === "on";
      updateEarlyButton(document.querySelector(".next-alerts"));
    }
    if (key !== null && key !== alertsKey) return;
    alerts = read(alertsKey);
    if (alerts === "off") clearTurnAlert();
    updateAlertButton();
  }

  function updateAlertButton() {
    const room = getRoom();
    if (room?.hud) updateHudMute(room.hud);
    updateEarlyButton(document.querySelector(".next-alerts"));
    const toggle = document.querySelector("#queueView .turn-alerts");
    if (!toggle) return;
    const permission = window.Notification?.permission;
    const on = alerts !== "off" && (alerts === "on" || permission !== "default");
    toggle.textContent = on ? "🔔 Alerts on" : "🔔 Notify me";
    toggle.setAttribute("aria-pressed", String(on));
    toggle.title = on ? "Turn off queue alerts" : "Enable queue alerts for your turn";
    if (on && permission !== "granted") {
      toggle.title = `Desktop notifications ${permission === "denied" ? "blocked" : "unavailable"} — sound & tab alert active`;
    } else if (alerts === null && permission === "default") {
      toggle.title = "Enable desktop notifications. Sound and tab alerts are on by default.";
    }
  }

  async function toggleAlerts(event) {
    alerts = event.currentTarget.getAttribute("aria-pressed") === "true" ? "off" : "on";
    save(alertsKey, alerts);
    updateAlertButton();
    if (alerts === "off") clearTurnAlert();
    else {
      unlockBell();
      if (window.Notification?.permission === "default") {
        try { await window.Notification.requestPermission(); } catch { /* Sound and title still work. */ }
      }
    }
    updateAlertButton();
  }

  function firstAlert(current, key) {
    current.seenAlerts ??= new Set();
    if (current.seenAlerts.has(key)) return false;
    current.seenAlerts.add(key);
    return true;
  }

  function observeLeaderHud(current, previous) {
    const state = current.serverState ?? current.state;
    let sound = false;
    for (const spot of state.spots.filter(spot => leavingSoon(spot))) {
      if (firstAlert(current, `soon:${spot.occupant.id}:${spot.leavingAt}`)) sound = true;
    }
    for (const { user, joinedAt } of state.queue) {
      if (!firstAlert(current, `join:${user.id}:${joinedAt ?? 0}`) || !previous) continue;
      const adopted = joinedAt != null && previous.queue.some(entry => entry.joinedAt === joinedAt &&
        guest(entry.user) && displayName(entry.user)?.toLowerCase() === displayName(user)?.toLowerCase());
      if (!adopted) {
        current.hud.join = state.revision;
        sound = true;
      }
    }
    return sound;
  }

  function clearExpiredOffers(current) {
    for (const alert of current.expiredOffers?.values() ?? []) alert.notification?.close();
    current.expiredOffers?.clear();
  }

  function updateLeaderAlerts(current, previous) {
    const { state, hud } = current;
    let sound = hud?.win && observeLeaderHud(current, previous);
    const claim = current.managerOnly ? null : state.pendingLeaderClaim;
    if (!claim) {
      current.leaderClaimNotification?.close();
      current.leaderClaimNotification = null;
    } else if (firstAlert(current, `leader-claim:${claim.requester.id}:${claim.requestedAt}`)) {
      sound = true;
      if (alerts !== "off" && window.Notification?.permission === "granted") {
        try {
          current.leaderClaimNotification?.close();
          const note = new window.Notification(`Leadership requested — ${state.mapName}`, {
            body: `${displayName(claim.requester)} requested Party Leadership — click Keep Leader within 3 minutes.`,
            tag: `ml-leader-claim-${state.roomId}`,
            requireInteraction: true,
          });
          note.onclick = () => window.focus();
          current.leaderClaimNotification = note;
        } catch { /* Keep the in-room banner and chime if desktop notifications are unavailable. */ }
      }
    }
    const expired = current.expiredOffers ??= new Map();
    for (const [index, alert] of expired) {
      if (expiryApplies(state.spots[index], alert)) continue;
      alert.notification?.close();
      expired.delete(index);
    }
    // A missed revision could have canceled the offer before its deadline.
    const consecutive = typeof previous.revision === "number" && typeof state.revision === "number" &&
      state.revision === previous.revision + 1;
    for (const prior of consecutive ? previous.spots : []) {
      const { index, pendingOffer } = prior;
      if (!Number.isFinite(pendingOffer?.expiresAt) || !Number.isFinite(state.updatedAt) ||
        state.updatedAt < pendingOffer.expiresAt) continue;
      const spot = state.spots[index];
      const { user } = pendingOffer;
      const key = offerKey(prior);
      // An open offer followed by a new seat has already been handled.
      if (!spot || spot.pendingOffer || (!prior.occupant && spot.occupant) ||
        current.cancellingOffer === key || current.pendingEdits?.some(edit => edit.cancellingOffer === key) ||
        newSeat(previous, state, user.id) ||
        state.queue.some(entry => entry.user.id === user.id) || !firstAlert(current, key)) continue;
      sound = true;
      const message = `${displayName(user)}'s offer on ${hudSpot(spot)} expired` + (isOpen(spot) ? " — spot is open" : "");
      const alert = { message, occupantId: spot.occupant?.id };
      expired.set(index, alert);
      if (alerts === "off" || window.Notification?.permission !== "granted") continue;
      try {
        alert.notification = new window.Notification(`Offer expired — ${state.mapName}`, {
          body: message, tag: `ml-expired-${state.roomId}-${index}`,
        });
        alert.notification.onclick = () => window.focus();
      } catch { /* Keep the in-room alert if desktop notifications are unavailable. */ }
    }
    if (sound && alerts !== "off") chime();
    return sound;
  }

  function closeHud(current) {
    const hud = current.hud;
    if (!hud) return;
    current.hud = null;
    hud.controller.abort();
    if (hud.win) {
      hud.win.clearInterval(hud.timer);
      if (!hud.win.closed) hud.win.close();
    }
    document.querySelector(".hud-toggle")?.setAttribute("aria-pressed", "false");
  }

  function updateHudMute(hud) {
    if (!hud.mute) return;
    const on = alerts !== "off";
    hud.mute.textContent = on ? "🔔" : "🔕";
    hud.mute.setAttribute("aria-pressed", String(on));
    hud.mute.setAttribute("aria-label", hud.mute.title = on ? "Mute queue alerts" : "Enable queue alerts");
  }

  async function toggleHud(current) {
    if (current.hud) return current.hud.win ? closeHud(current) : undefined;
    if (getRoom() !== current || current.state.status !== "active") return;
    unlockBell();
    const hud = current.hud = { controller: new AbortController(), rows: new Map() };
    const { signal } = hud.controller;
    const close = () => closeHud(current);
    window.addEventListener("pagehide", close, { signal });
    try {
      const win = await window.documentPictureInPicture.requestWindow({ width: 340, height: 205 });
      if (signal.aborted) return win.close();
      hud.win = win;
      const doc = win.document;
      doc.documentElement.style.background = doc.body.style.background = "#1a1e26";
      doc.title = "MapleLounge · Queue";
      for (const sheet of document.querySelectorAll('link[rel="stylesheet"]')) {
        const link = doc.createElement("link");
        link.rel = "stylesheet";
        link.href = sheet.href;
        doc.head.append(link);
      }
      win.addEventListener("pagehide", close, { signal });
      hud.el = (tag, classes = "", ...children) => {
        const node = doc.createElement(tag);
        node.className = classes;
        node.append(...children);
        return node;
      };
      hud.title = hud.el("strong");
      hud.pill = hud.el("span", "hud-pill");
      hud.mute = hud.el("button");
      hud.mute.onclick = toggleAlerts;
      updateHudMute(hud);
      const focus = hud.el("button", "", "↗");
      focus.onclick = () => window.focus();
      focus.setAttribute("aria-label", focus.title = "Open room");
      hud.connection = hud.el("div", "hud-connection");
      hud.connection.setAttribute("role", "status");
      if (current.status !== "Live") hud.connection.textContent = "Waiting for live updates…";
      hud.notice = hud.el("div", "hud-notice");
      hud.notice.setAttribute("role", "status");
      const notice = byId("queueNotice");
      if (notice && !notice.hidden) hud.notice.textContent = notice.textContent;
      hud.list = hud.el("div", "hud-list");
      const head = hud.el("div", "hud-head", hud.title, hud.pill, hud.mute, focus);
      doc.body.append(hud.el("div", "queue-hud", head, hud.connection, hud.notice, hud.list));
      document.querySelector(".hud-toggle")?.setAttribute("aria-pressed", "true");
      if (current.canManage) observeLeaderHud(current);
      renderHud(current);
      hud.timer = win.setInterval(() => {
        if (current.canManage && observeLeaderHud(current) && alerts !== "off") chime();
        renderHud(current);
      }, 1000);
    } catch {
      if (signal.aborted) return;
      close();
      notify("Couldn’t open the Mini HUD. Try again from the room tab.");
    }
  }

  function offerNext(current, spot, expectedId) {
    const { index } = spot;
    // Reject stale next-player buttons if availability changed in flight.
    const fields = { spotIndex: index, expectedNext: expectedId, allowOccupied: Boolean(spot.occupant) };
    return runAction(current, "fill", fields, () => {
      const latest = current.state.spots[index];
      return current.canManage && latest && !latest.pendingOffer && latest.occupant?.id === spot.occupant?.id &&
        (!latest.occupant || leavingSoon(latest)) && nextReady(current.state.queue, latest)?.user.id === expectedId;
    });
  }

  function keepLeader(current, expected) {
    return runAction(current, "cancel_leader_claim", {}, () => {
      const claim = current.state.pendingLeaderClaim;
      return current.canManage && !current.managerOnly && claim && claim.requester.id === expected.requester.id &&
        claim.requestedAt === expected.requestedAt && claim.expiresAt === expected.expiresAt;
    });
  }

  function claimOffer(current, spot) {
    return runAction(current, "claim", { spotIndex: spot.index }, () => sameOffer(myOffer(current), spot));
  }

  function dismissExpiry(current, index, alert) {
    if (getRoom() !== current || current.expiredOffers?.get(index) !== alert) return;
    alert.notification?.close();
    current.expiredOffers.delete(index);
    renderHud(current);
    renderRoom(current);
  }

  function offerPlayer(current, spot, targetUserId, early = false) {
    const { index } = spot;
    return runAction(current, "fill", { spotIndex: index, targetUserId, ...(early ? { allowEarly: true } : {}) }, () => {
      const latest = current.state.spots[index];
      return current.canManage && latest && !latest.pendingOffer &&
        latest.occupant?.id !== targetUserId &&
        current.state.queue.some(entry => entry.user.id === targetUserId);
    });
  }

  function hudAvatar(hud, user, world) {
    const src = avatarSrc(user, world);
    if (!src) return null;
    const frame = hud.el("span", "hud-avatar");
    frame.hidden = true;
    const image = hud.el("img");
    image.alt = "";
    image.draggable = false;
    image.onload = () => { frame.hidden = false; };
    image.onerror = () => frame.remove();
    image.src = src;
    frame.append(image);
    return frame;
  }

  function renderLeaderHud(current, line, picker) {
    const { hud, state, expiredOffers } = current;
    const { spots, queue, pendingLeaderClaim } = state;
    if (pendingLeaderClaim && !current.managerOnly) {
      const seconds = Math.max(0, Math.ceil((pendingLeaderClaim.expiresAt - serverNow()) / 1000));
      line(`keep:${pendingLeaderClaim.expiresAt}`, "hud-keep", `${displayName(pendingLeaderClaim.requester)} wants to lead`,
        "", `✋ Keep Leader (${formatShortTimer(seconds)})`, () => keepLeader(current, pendingLeaderClaim), undefined,
        pendingLeaderClaim.requester);
    }
    for (const spot of spots) {
      const alert = expiredOffers?.get(spot.index);
      if (!alert || !expiryApplies(spot, alert)) continue;
      const dismiss = line(`expired:${spot.index}`, "hud-expired", `⏰ ${alert.message}`, "", "×",
        () => dismissExpiry(current, spot.index, alert));
      dismiss.setAttribute("aria-label", "Dismiss expired offer");
    }
    // Show every platform spot so the Leader always sees all active, offered, and open spots.
    for (const spot of spots) {
      if (spot.occupant) {
        const soon = leavingSoon(spot);
        const first = soon && !spot.pendingOffer ? nextReady(queue, spot) : null;
        const timing = spot.leavingAt != null ? etaStatus(spot.leavingAt).label : elapsed(spot.seatedAt);
        const detail = spot.pendingOffer ? `${timing} · → ${displayName(spot.pendingOffer.user)}` : timing;
        line(`spot:${spot.index}:${first?.user.id ?? ""}`, soon ? "hud-soon" : "hud-active",
          `${spot.index + 1} · ${displayName(spot.occupant)}`, detail,
          first ? `Offer to ${displayName(first.user)}` : undefined, first && (() => offerNext(current, spot, first.user.id)), undefined,
          spot.occupant);
      } else if (spot.pendingOffer) {
        line(`spot:${spot.index}:offer`, "hud-pending",
          `${hudSpot(spot)} · Offered → ${displayName(spot.pendingOffer.user)}`,
          countdown(spot.pendingOffer.expiresAt, true), undefined, undefined, undefined, spot.pendingOffer.user);
      } else {
        const first = nextReady(queue, spot);
        line(`fill:${spot.index}:${first?.user.id ?? ""}`, first ? "hud-fill" : "hud-open",
          `${hudSpot(spot)} · ${first ? `Open · #${spotQueue(queue, spot.index).indexOf(first) + 1} ${displayName(first.user)}` : "Open"}`, "",
          first ? `${guest(first.user) && !spots.some(s => s.occupant?.id === first.user.id) ? "Seat" : "Offer to"} ${displayName(first.user)}` : undefined, first && (() => offerNext(current, spot, first.user.id)), undefined,
          first?.user ?? null);
      }
    }
    // Show the full queue (#1, #2, ...) and let the Leader offer any waiting player to an eligible spot.
    const next = queue[0];
    const prefs = next?.preferredSpots?.map(i => spots[i]?.label).filter(Boolean).join(", ") || "Any";
    line(`queue:${hud.join}`, hud.join ? "hud-pulse hud-queue-head" : "hud-queue-head", `Overall queue (${queue.length})` +
      (next ? ` · #1 ${displayName(next.user)} · ${prefs}` : ""));
    if (hud.offerUserId && !queue.some(entry => entry.user.id === hud.offerUserId)) hud.offerUserId = null;
    queue.forEach((entry, idx) => {
      const uid = entry.user.id;
      const train = entry.trainMinutes ? ` · ${formatTrainDuration(entry.trainMinutes)}` : "";
      const later = entry.availableAt > serverNow();
      const want = (entry.availableAt ? `${availabilityLabel(entry.availableAt)} · ` : "") +
        (entry.preferredSpots?.map(i => spots[i]?.label).filter(Boolean).join(", ") || "Any") + train;
      const kind = later ? "hud-waiter hud-later" : "hud-waiter";
      const offerLabel = later ? "Offer early" : "Offer";
      const eligible = spots.filter(s => !s.pendingOffer && s.occupant?.id !== uid &&
        (!entry.preferredSpots?.length || entry.preferredSpots.includes(s.index)));
      const fallback = eligible.length ? eligible : spots.filter(s => !s.pendingOffer && s.occupant?.id !== uid);
      const expanded = hud.offerUserId === uid;
      if (fallback.length === 1) {
        const target = fallback[0];
        line(`wait:${uid}:${target.index}`, kind, `#${idx + 1} ${displayName(entry.user)}`, want,
          `${offerLabel} ${target.label}`, () => offerPlayer(current, target, uid, later), undefined, entry.user);
      } else if (fallback.length > 1) {
        line(`wait:${uid}:pick`, kind, `#${idx + 1} ${displayName(entry.user)}`, want,
          expanded ? "Close" : `${offerLabel} ▾`, () => {
            hud.offerUserId = expanded ? null : uid;
            renderHud(current);
          }, undefined, entry.user);
        if (expanded) {
          picker(`wait-pick:${uid}`, fallback.map(s => ({
            label: `${later ? "Early · " : ""}${s.index + 1} · ${s.label}${isOpen(s) ? "" : " (next)"}`,
            click: () => {
              hud.offerUserId = null;
              return offerPlayer(current, s, uid, later);
            },
          })));
        }
      } else {
        line(`wait:${uid}:none`, kind, `#${idx + 1} ${displayName(entry.user)}`, want,
          undefined, undefined, undefined, entry.user);
      }
    });
  }

  function renderHud(current) {
    const { hud, state, canManage } = current;
    if (!hud?.win) return;
    const { spots, queue } = state;
    const mine = mySpot(current);
    const waiting = myEntry(current);
    const offered = myOffer(current);
    const offer = offered?.pendingOffer;
    const rows = new Map();
    let urgent = false;
    // Keep the actual controls mounted across ticks and unrelated socket updates.
    function line(key, kind, text, detail = "", label, click, decline, who = null) {
      let row = hud.rows.get(key);
      if (!row) {
        if (kind === "hud-keep" || kind === "hud-claim" || kind === "hud-expired") urgent = true;
        const name = hud.el("span", "hud-name"), note = hud.el("span", "hud-note");
        const control = click && hud.el("button");
        row = { node: hud.el("div", "", name, note), name, note, control, avatar: null, whoKey: "" };
        if (control) {
          row.node.append(control);
          const invoke = async (handler, event) => {
            if (control.disabled) return;
            control.disabled = true;
            if (row.decline) row.decline.disabled = true;
            try { await handler?.(event); }
            finally {
              control.disabled = false;
              if (row.decline) row.decline.disabled = false;
            }
          };
          control.onclick = event => invoke(row.onClick, event);
          if (decline) {
            row.decline = hud.el("button", "hud-decline", "Decline");
            row.decline.onclick = event => invoke(row.onDecline, event);
            row.node.append(row.decline);
          }
        }
      }
      row.onClick = click;
      row.onDecline = decline;
      row.node.className = `hud-row ${kind}`;
      const whoKey = who ? `${who.id ?? ""}|${displayName(who)}|${who.maplePhotoUrl ?? who.photoUrl ?? ""}|${state.world}` : "";
      if (row.whoKey !== whoKey) {
        row.whoKey = whoKey;
        if (row.avatar) {
          row.avatar.remove();
          row.avatar = null;
        }
        if (who) {
          row.avatar = hudAvatar(hud, who, state.world);
          if (row.avatar) row.node.insertBefore(row.avatar, row.name);
        }
      }
      if (row.name.textContent !== text) row.name.textContent = text;
      if (row.name.title !== text) row.name.title = text;
      if (row.note.textContent !== detail) row.note.textContent = row.note.title = detail;
      if (row.control && row.control.textContent !== label) row.control.textContent = label;
      rows.set(key, row);
      return row.control;
    }

    function picker(key, items) {
      const sig = items.map(item => item.label).join("\0");
      const existing = hud.rows.get(key);
      if (existing && existing.sig === sig && existing.handlers) {
        items.forEach((item, idx) => { existing.handlers[idx] = item.click; });
        rows.set(key, existing);
        return;
      }
      const node = hud.el("div", "hud-row hud-offer-pick");
      const handlers = items.map(item => item.click);
      items.forEach((item, idx) => {
        const btn = hud.el("button", "hud-pick-btn", item.label);
        btn.onclick = async () => {
          if (btn.disabled) return;
          btn.disabled = true;
          try { await handlers[idx]?.(); }
          finally { btn.disabled = false; }
        };
        node.append(btn);
      });
      rows.set(key, { node, sig, handlers });
    }

    hud.title.textContent = hud.title.title = `Ch. ${state.ch} · ${state.mapName}`;
    hud.pill.textContent = offer ? "🔔 Your turn!" : !canManage && !mine && waiting
      ? `#${queue.indexOf(waiting) + 1} overall` : `${spots.filter(s => s.occupant).length}/${spots.length}`;
    if (offer) {
      const remaining = countdown(offer.expiresAt, true);
      line(`claim:${offered.index}:${offer.offeredAt}`, "hud-claim", "", "", `✓ Claim ${offered.label} (${remaining})`,
        () => claimOffer(current, offered),
        () => runAction(current, "leave", { scope: "offer" }, () => sameOffer(myOffer(current), offered)));
    }
    if (waiting) {
      const ranks = spots.filter(s => s.occupant?.id !== waiting.user.id && spotQueue(queue, s.index).includes(waiting))
        .map(s => `${s.label} #${spotQueue(queue, s.index).indexOf(waiting) + 1}`);
      line("personal-queue", "", ranks.join(" · "), waiting.availableAt ? availabilityLabel(waiting.availableAt) : "");
    }
    if (canManage) {
      renderLeaderHud(current, line, picker);
    } else {
      const claim = state.pendingLeaderClaim;
      if (claim) {
        const seconds = Math.max(0, Math.ceil((claim.expiresAt - serverNow()) / 1000));
        const own = isOwnLeaderClaim(current, claim);
        line(`claim-wait:${claim.expiresAt}:${own ? 1 : 0}`, "hud-pending",
          `⏳ ${displayName(claim.requester)} requested Leadership`,
          seconds > 0 ? `transfers in ${formatShortTimer(seconds)}` : "transferring…",
          own ? "Cancel" : undefined, own ? () => run(current, "cancel_leader_claim") : undefined, undefined,
          claim.requester);
      }
      if (!mine && (waiting || offer)) {
        const prefs = waiting?.preferredSpots ?? current.offerPrefs;
        for (const spot of spots) {
          if (prefs?.length && !prefs.includes(spot.index)) continue;
          const who = spot.occupant ? displayName(spot.occupant) : spot.pendingOffer ? "Offered" : "Open";
          line(`watch:${spot.index}`, leavingSoon(spot) ? "hud-soon" : "", `${hudSpot(spot)} · ${who}`,
            spot.occupant && spot.leavingAt != null ? etaStatus(spot.leavingAt).label : "",
            undefined, undefined, undefined, spot.occupant ?? spot.pendingOffer?.user ?? null);
        }
      } else if (mine) {
        const next = nextReady(queue, mine);
        line("seat", "", hudSpot(mine), `Seated ${elapsed(mine.seatedAt)}`, undefined, undefined, undefined, mine.occupant);
        if (mine.leavingAt != null) line("eta", leavingSoon(mine) ? "hud-soon" : "", etaStatus(mine.leavingAt).label);
        line("next", "", mine.pendingOffer ? `Next up · ${displayName(mine.pendingOffer.user)}`
          : next ? `#${spotQueue(queue, mine.index).indexOf(next) + 1} ${displayName(next.user)} waiting` : spotQueue(queue, mine.index).length ? "No one ready" : "No one waiting",
          "", undefined, undefined, undefined, mine.pendingOffer?.user ?? next?.user ?? null);
      } else {
        const soonest = spots.filter(s => s.occupant && s.leavingAt != null).sort((a, b) => a.leavingAt - b.leavingAt)[0];
        line("open", "", `${spots.filter(isOpen).length} open · ${queue.length} waiting`, "", "↗ Open room", () => window.focus());
        if (soonest) line("soonest", leavingSoon(soonest) ? "hud-soon" : "", hudSpot(soonest),
          etaStatus(soonest.leavingAt).label, undefined, undefined, undefined, soonest.occupant);
      }
    }
    for (const [key, row] of hud.rows) if (rows.get(key)?.node !== row.node) row.node.remove();
    let i = 0;
    for (const { node } of rows.values()) {
      const before = hud.list.children[i++];
      if (before !== node) hud.list.insertBefore(node, before ?? null);
    }
    hud.rows = rows;
    if (urgent) hud.list.scrollTop = 0;
  }

  return {
    checkEarly, toggleEarly, updateEarlyButton, syncAlertsFromStorage, unlockBellIfActive, unlockBell, clearTurnAlert, updateTurnAlert, updateAlertButton, toggleAlerts,
    observeLeaderHud, clearExpiredOffers, updateLeaderAlerts, closeHud, toggleHud, renderHud,
    offerNext, keepLeader, claimOffer, dismissExpiry, offerPlayer,
  };
}
