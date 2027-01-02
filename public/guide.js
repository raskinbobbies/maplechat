export const GUIDE_TABS = [
  ["overview", "Overview"],
  ["queues", "Map Queues"],
  ["discord", "Discord Sync"],
  ["buddies", "Buddies & Chat"],
  ["gemini", "Gemini & Verify"],
];

export const TOUR_STEPS = [
  {
    tool: "queues", target: "#queueProfile", title: "Link & Verify your IGN",
    copy: "For a ✓ Verified badge, click Verify. In MapleStory, type /w followed by the ClassicRank Scanner’s name. Press Enter, then send your LOUNGE-XXXXXX code separately.",
    tip: "Discord’s /map ign can auto-verify characters already verified on ClassicRank.",
  },
  {
    tool: "queues", target: "#queueHub", title: "Private Party Queues",
    copy: "Pick a Classic World map to start a private queue. To join friends, paste their 6-letter room code or link and click Open Room.",
    tip: "Anyone with the link or code can open the room. Share it only with your party.",
  },
  {
    tool: "queues", target: "#queueView", title: "Turn Alerts & Discord Sync",
    copy: "Inside a room, pick spots on the minimap. Turn on 🔔 Notify me for a desktop alert and chime. Open Sync to Discord in the room menu and copy the 6-letter room code. In Discord, click Sync Web Room on the Party Launcher card or type /map attach, then paste the code.",
    tip: "Link your IGN with /map verify → Sync ✓ to Website or Open in Web. Open in Web still opens the room after the 5-minute sync pass expires.",
  },
  {
    tool: "buddies", target: "#friendsAtlas", title: "Buddies & Guild World Map",
    copy: "Compare local times across 30 regions to see which buddies and guildmates are awake. Filter by group below the map or click Export PNG for a 1440×950 poster.",
    tip: "Zoom in (1×–3×), then drag to pan.",
  },
  {
    tool: "buddies", target: "#clockImportBtn", title: "Import Buddies & Guildmates",
    copy: "Find a guild by name and world on ClassicRank, or share your MapleStory window to scan your Buddy or Guild list. Open List to search the Directory, edit regions and groups in bulk, or Undo changes.",
    tip: "For a scan, open your list in MapleStory first.",
  },
  {
    tool: "chat", target: "#captureBtn", title: "Chat Translator & Replies",
    copy: "Click Watch Window or reuse your shared MapleStory window. In Manual mode, click Scan Chat. Auto translates new lines as they arrive. Use Pop Out for a floating overlay and reply in Pinyin, Hangul, or Vietnamese.",
    tip: "Previewing in Manual mode uses 0 API calls.",
  },
];

export const ROOM_TOUR_STEPS = [
  {
    targets: [".minimap", ".roster"],
    title: "Minimap & Spots",
    copy: "See who’s training on each platform and check leaving times. Pick open pins to select platforms, or click a filled pin to jump to that spot. Leaders can add players on open pins.",
    tip: "Waiters queued for specific spots appear right under their matching pins.",
  },
  {
    targets: [".quick", ".spot-join-btn", ".roster"],
    title: "Joining the Queue",
    copy: "Choose Any or specific platforms, or join directly from a platform. Start time keeps your rank while Offer Next skips you until you’re ready. Duration sets your leaving timer once seated. Adjust it with + Set leave time.",
    tip: "If you joined yourself, click ✓ Claim Spot within 5 minutes. Offers to manually added guests have no expiry.",
  },
  {
    targets: [".roster", ".spot-group"],
    leaderOnly: true,
    title: "Leader Controls — Drag, Offer & Reorder",
    copy: "Drag players between spots to seat or swap them, or drop them onto a platform’s queue strip to waitlist or reorder. Use Add Player on an open spot or Manage to queue, move or remove a player. Offer and Seat are beside waiting players.",
    tip: "Open Manage to edit the channel, pass leadership, step down, or close the map.",
  },
  {
    targets: [".buddy-strip"],
    leaderOnly: true,
    title: "Buddies & Guild Strip",
    copy: "Drag imported buddies, guildmates, or recent players onto an open spot to seat them, or onto a filled spot or queue strip to waitlist them.",
    tip: "Import your buddy or guild list on the Buddies & Guild World Map first.",
  },
  {
    targets: [".hud-toggle", ".quick .menu summary", ".turn-alerts"],
    title: "Alerts & Mini HUD",
    copy: "Turn on 🔔 Notify me for chimes and desktop alerts when your turn arrives. Click Mini HUD to pop out a compact overlay while playing.",
    tip: "Mini HUD works in browsers with Document Picture-in-Picture (Chrome, Edge, or Brave).",
  },
  {
    targets: [".copy", ".room-head"],
    title: "Discord Sync & Room Link",
    copy: "Use Copy Link to invite your party, or choose Sync to Discord from the room menu so your Discord queue card and web room stay live together.",
    tip: "Anyone with the link or code can open this room. Share it only with your party.",
  },
];

function isVisibleTarget(element) {
  if (!element || element.hidden) return false;
  if (typeof element.closest === "function" && element.closest("[hidden]")) return false;
  if (typeof getComputedStyle === "function" && typeof Element !== "undefined" && element instanceof Element) {
    const style = getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden") return false;
  }
  if (typeof element.getClientRects === "function" && element.getClientRects().length === 0) return false;
  return true;
}

export function buildRoomTourSteps({ canManage = false, query } = {}) {
  const find = query || (selector => {
    const root = typeof document !== "undefined" ? (byId("queueView") || document) : null;
    return root?.querySelector?.(selector) ?? null;
  });
  const steps = [];
  for (const step of ROOM_TOUR_STEPS) {
    if (step.leaderOnly && !canManage) continue;
    const selectors = Array.isArray(step.targets) ? step.targets : [step.target];
    const target = selectors.find(selector => isVisibleTarget(find(selector)));
    if (!target) continue;
    steps.push({ ...step, target, targets: selectors });
  }
  return steps;
}

const commands = [
  ["/map panel", "Post the Party Launcher"],
  ["/map open", "Start a queue"],
  ["/map attach <code>", "Sync a web room"],
  ["/map ign", "Link your IGN"],
  ["/map verify", "Verify your IGN"],
  ["/map deletedata", "Delete this server’s profile and release Discord ownership. Unverify separately in each browser."],
  ["/map close", "Close the queue"],
];

const welcomeSteps = ["claim", "tour", "guide"];

// Every pre-checklist value (including an empty string) means dismissed.
function welcomeProgress(seen) {
  if (seen == null) return [];
  if (typeof seen !== "string" || !seen.startsWith("steps:")) return null;
  const done = [...new Set(seen.slice(6).split(","))];
  return done.length < welcomeSteps.length && done.every(step => welcomeSteps.includes(step)) ? done : null;
}

export function shouldShowWelcomeBar(hash, seenFlag, search = "", path = "") {
  return welcomeProgress(seenFlag) !== null && !/^\/queue\/[^/]+/i.test(path) && !/^#queue\//i.test(hash) && !new URLSearchParams(search).has("room");
}

const clamp = (n, low, high) => Math.max(low, Math.min(n, high));
const margin = 14;
const gap = 22;

// Prefer below, then above. For a tall map or room, frame the visible portion
// on the side with more space, keeping the two surfaces separate.
export function computePopoverPosition(rect, size, viewport) {
  const { width, height } = viewport;
  const left = clamp((rect.left + rect.right - size.width) / 2, margin, width - size.width - margin);
  const below = height - rect.bottom;
  const above = below < size.height + gap + margin && rect.top > below;
  const top = clamp(above ? rect.top - gap - size.height : rect.bottom + gap,
    margin, height - size.height - margin);
  const ringLeft = clamp(rect.left - 6, 5, width - 5);
  const ringRight = clamp(rect.right + 6, 5, width - 5);
  const ringTop = Math.max(rect.top - 6, above ? top + size.height + gap - 6 : 5);
  const ringBottom = Math.min(rect.bottom + 6, above ? height - 5 : top - gap + 6);
  return {
    left, top, above,
    ring: { left: ringLeft, top: ringTop, width: ringRight - ringLeft, height: Math.max(0, ringBottom - ringTop) },
  };
}

const byId = id => document.getElementById(id);
const emit = (name, detail) => document.dispatchEvent(new CustomEvent(name, { detail }));

function initCommands() {
  const status = byId("commandStatus");
  for (const [command, description] of commands) {
    const button = document.createElement("button");
    button.type = "button";
    button.title = "Copy " + command;
    button.setAttribute("aria-label", button.title + " · " + description);
    const code = document.createElement("code");
    code.textContent = command;
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const use = document.createElementNS(icon.namespaceURI, "use");
    use.setAttribute("href", "#ml-copy");
    icon.setAttribute("aria-hidden", "true");
    icon.append(use);
    button.append(code, description, icon);
    button.onclick = async () => {
      try {
        await navigator.clipboard.writeText(command);
        status.textContent = "Copied " + command;
      } catch {
        window.getSelection().selectAllChildren(code);
        status.textContent = "Copy the selected command manually.";
      }
    };
    byId("commandList").append(button);
  }
}

export function initWelcome() {
  const welcome = byId("tourWelcome");
  const chip = byId("queueProfile");
  const buttons = { claim: byId("welcomeClaimBtn"), tour: byId("startTourBtn"), guide: byId("welcomeGuideBtn") };
  const key = "ml_tour_seen";
  let unsaved;

  function save(value) {
    try { localStorage.setItem(key, value); unsaved = undefined; }
    catch { unsaved = value; } // Keep progress for this page if storage is blocked.
  }

  function refreshWelcome(step) {
    // Re-read before each change so another tab or Discord sync can dismiss the bar.
    let seen;
    try { seen = localStorage.getItem(key); } catch { /* Storage may be disabled. */ }
    if (unsaved && welcomeProgress(seen)) seen = unsaved;
    const done = welcomeProgress(seen);
    if (done && step && !done.includes(step)) {
      done.push(step);
      seen = done.length === welcomeSteps.length ? "1" : "steps:" + done.join(",");
      save(seen);
    }
    for (const name of welcomeSteps) {
      buttons[name].dataset.done = String(Boolean(done?.includes(name)));
    }
    welcome.hidden = Boolean(welcome.dataset.syncing) || !shouldShowWelcomeBar(location.hash, seen, location.search, location.pathname);
  }

  function updateProfile() {
    buttons.claim.textContent = chip.dataset.world ? "Add Character" : "Link Character";
    refreshWelcome(chip.dataset.world ? "claim" : undefined);
  }
  updateProfile();
  chip.addEventListener("profilechange", updateProfile);
  welcome.addEventListener("syncend", updateProfile);
  window.addEventListener("storage", event => {
    if (event.key === key || event.key === null) updateProfile();
  });
  buttons.claim.onclick = () => emit("addmlcharacter");
  byId("dismissTourBtn").onclick = () => {
    welcome.hidden = true;
    save("1");
  };
  return refreshWelcome;
}

export function initGuide() {
  activeTourFinish = null;
  const complete = initWelcome();
  const modal = byId("guideModal");
  const tabs = modal.querySelector(".guide-tabs");
  initCommands();
  for (const [id, label] of GUIDE_TABS) {
    const button = document.createElement("button");
    button.type = "button";
    button.id = "guide-tab-" + id;
    button.dataset.guide = id;
    button.textContent = label;
    button.setAttribute("role", "tab");
    button.setAttribute("aria-controls", "guide-" + id);
    byId("guide-" + id).setAttribute("aria-labelledby", button.id);
    tabs.append(button);
  }

  function openGuide(tab) {
    const current = GUIDE_TABS.some(([id]) => id === tab) ? tab : "overview";
    for (const button of tabs.children) {
      const active = button.dataset.guide === current;
      button.setAttribute("aria-selected", String(active));
      button.tabIndex = active ? 0 : -1;
      byId("guide-" + button.dataset.guide).hidden = !active;
    }
    byId("commandStatus").textContent = "";
    if (!modal.open) modal.showModal();
    complete("guide");
    modal.querySelector(".guide-body").scrollTop = 0;
    byId("guide-tab-" + current).focus({ preventScroll: true });
  }

  tabs.onkeydown = event => {
    const index = [...tabs.children].indexOf(event.target);
    const count = tabs.children.length;
    const dest = { ArrowRight: (index + 1) % count, ArrowLeft: (index + count - 1) % count, Home: 0, End: count - 1 };
    if (!Object.hasOwn(dest, event.key)) return;
    event.preventDefault();
    openGuide(GUIDE_TABS[dest[event.key]][0]);
  };
  modal.onclick = event => {
    const button = event.target.closest("[data-guide]");
    if (!button) return;
    openGuide(button.dataset.guide);
    if (button.dataset.section) {
      const heading = byId(button.dataset.section);
      heading.focus({ preventScroll: true });
      heading.scrollIntoView({ block: "start" });
    }
  };
  byId("closeGuideBtn").onclick = () => modal.close();
  byId("guideApiKeyBtn").onclick = () => {
    modal.close();
    emit("openmlapikey");
  };
  byId("footerGuideBtn").onclick = byId("openGuideBtn").onclick = byId("welcomeGuideBtn").onclick = () => openGuide();
  document.addEventListener("openmlguide", event => openGuide(event.detail?.tab));

  byId("startTourBtn").onclick = byId("replayTourBtn").onclick = () => {
    modal.close();
    startTour(() => complete("tour"));
  };
  document.addEventListener("startmlroomtour", event => {
    modal.close();
    const steps = buildRoomTourSteps({ canManage: Boolean(event.detail?.canManage) });
    if (steps.length) startTour(() => {}, steps, { focusFallback: event.detail?.trigger });
  });
}

let activeTourFinish = null;

function startTour(onComplete, steps = TOUR_STEPS, { focusFallback } = {}) {
  if (!steps?.length) return;
  activeTourFinish?.(false);
  const tour = byId("tourModal");
  const coach = byId("tourCoach");
  const ring = byId("tourRing");
  const back = byId("tourBackBtn");
  const next = byId("tourNextBtn");
  const guide = byId("tourGuideBtn");
  const example = byId("tourExample");
  const isRoomTour = steps !== TOUR_STEPS;
  if (!isRoomTour) {
    const mapArt = document.querySelector(".guide-map");
    if (mapArt) example.replaceChildren(mapArt.cloneNode(true));
  } else {
    example.replaceChildren();
  }
  const startTab = document.body.dataset.tab;
  const startView = byId("worldClockBar")?.dataset.view;
  const startScroll = window.scrollY;
  const trigger = focusFallback || document.activeElement;
  const controller = new AbortController();
  const { signal } = controller;
  let index;
  let frame;
  let finished = false;
  let switchedTab = false;
  let switchedClock = false;

  function fallbackTarget() {
    return byId("queueView") || document.body;
  }

  function target() {
    const step = steps[index];
    if (!step) return fallbackTarget();
    if (Array.isArray(step.targets)) {
      const scope = byId("queueView") || document;
      for (const selector of step.targets) {
        const found = scope.querySelector?.(selector);
        if (isVisibleTarget(found)) return found;
      }
      return fallbackTarget();
    }
    if (step.target === "#captureBtn" && document.body.classList.contains("no-capture")) return byId("screenshotBtn");
    const element = document.querySelector(step.target);
    if (!element) return fallbackTarget();
    if (step.target === "#queueView") return element.querySelector(".presets") || element;
    return element;
  }

  function position() {
    const element = target();
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const size = coach.getBoundingClientRect();
    const viewport = { width: tour.clientWidth, height: tour.clientHeight };
    const pos = computePopoverPosition(rect, size, viewport);
    coach.style.left = pos.left + "px";
    coach.style.top = pos.top + "px";
    coach.classList.toggle("above", pos.above);
    coach.style.setProperty("--arrow", clamp((rect.left + rect.right) / 2 - pos.left, 24, size.width - 24) + "px");
    for (const [key, value] of Object.entries(pos.ring)) ring.style[key] = value + "px";
  }

  function schedule() {
    frame ??= requestAnimationFrame(() => {
      frame = null;
      position();
    });
  }

  function reveal(behavior) {
    const element = target();
    if (!element) return;
    // On phones the real minimap sits below the roster. Scroll to its pins
    // while still framing the room, even with long platform queues.
    const anchor = !isRoomTour && element.id === "queueView" && matchMedia("(max-width: 719px)").matches
      ? element.querySelector(".minimap") : null;
    const rect = (anchor || element).getBoundingClientRect();
    const available = tour.clientHeight - coach.offsetHeight - gap - margin;
    const offset = clamp(available - rect.height - 8, 18, 112);
    window.scrollTo({ top: Math.max(0, window.scrollY + rect.top - offset), behavior });
    position();
  }

  const observer = new ResizeObserver(schedule);
  observer.observe(coach);
  const queueView = byId("queueView");
  if (queueView) observer.observe(queueView);
  const atlas = byId("friendsAtlas");
  if (atlas) observer.observe(atlas);
  window.addEventListener("resize", () => reveal("instant"), { signal });
  window.addEventListener("scroll", schedule, { signal });

  function finish(restore = true) {
    if (finished) return;
    finished = true;
    if (activeTourFinish === finish) activeTourFinish = null;
    controller.abort();
    observer.disconnect();
    cancelAnimationFrame(frame);
    if (switchedClock && startView === "list") emit("previewmlclock", { view: startView });
    if (restore && switchedTab) emit("previewmltool", { tab: startTab });
    tour.close();
    if (restore) window.scrollTo({ top: startScroll, behavior: "instant" });
    const focusTarget = trigger?.isConnected !== false && trigger?.getClientRects?.().length
      ? trigger
      : (isRoomTour ? byId("queueView")?.querySelector?.(".room-tour") : null) || byId("openGuideBtn");
    focusTarget?.focus({ preventScroll: true });
  }
  activeTourFinish = finish;

  function completeTour() {
    onComplete();
    finish();
  }

  function show(i) {
    if (i < 0) return;
    if (i >= steps.length) return completeTour();
    index = i;
    const step = steps[i];
    const last = i === steps.length - 1;
    if (step.tool && document.body.dataset.tab !== step.tool) {
      switchedTab = true;
      emit("previewmltool", { tab: step.tool });
    }
    if (step.tool === "buddies" && startView === "list") {
      switchedClock = true;
      emit("previewmlclock", { view: "map" });
    }
    byId("tourProgress").textContent = `Step ${i + 1} of ${steps.length}`;
    byId("tourDots").replaceChildren(...steps.map((_, n) => {
      const dot = document.createElement("i");
      dot.className = n === i ? "now" : n < i ? "past" : "";
      return dot;
    }));
    byId("tourTitle").textContent = step.title;
    const limited = document.body.classList.contains("no-capture");
    const mobileTip = limited && step.target === "#captureBtn" ? "Choose Image Translate to upload a screenshot, or use the reply bar to translate your message."
      : limited && step.target === "#clockImportBtn" ? "Find a guild on ClassicRank by name and world, or restore a buddy backup." : "";
    byId("tourCopy").textContent = mobileTip || step.copy;
    example.hidden = isRoomTour || step.target !== "#queueView" || !document.querySelector("#queueView .lobby");
    byId("tourTip").textContent = mobileTip ? "Live window scanning requires a supported desktop browser." : step.tip;
    back.disabled = i === 0;
    guide.hidden = !last;
    next.textContent = last ? "Finish Tour" : "Next →";
    if (!tour.open) tour.showModal();
    coach.focus({ preventScroll: true });
    coach.scrollTop = 0;
    reveal(matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth");
  }

  back.addEventListener("click", () => show(index - 1), { signal });
  next.addEventListener("click", () => show(index + 1), { signal });
  guide.addEventListener("click", () => {
    completeTour();
    emit("openmlguide", { tab: isRoomTour ? "queues" : "overview" });
  }, { signal });
  byId("skipTourBtn").addEventListener("click", () => finish(), { signal });
  tour.addEventListener("close", () => {
    if (!tour.open) finish();
  }, { signal });
  tour.addEventListener("cancel", event => {
    event.preventDefault();
    finish();
  }, { signal });
  tour.addEventListener("keydown", event => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight" ||
        (event.key === "Enter" && event.target === coach)) {
      event.preventDefault();
      show(index + (event.key === "ArrowLeft" ? -1 : 1));
    }
  }, { signal });
  window.addEventListener("hashchange", () => finish(false), { signal });
  show(0);
}

if (typeof document !== "undefined") initGuide();
