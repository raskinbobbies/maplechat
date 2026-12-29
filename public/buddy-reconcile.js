export const MAX_CLOCK_FRIENDS = 500;

export function cleanFriendText(text) {
  if (typeof text !== "string") return "";
  // Strip controls and any unpaired surrogate left by the input length limit.
  return text.replace(/[\p{Cc}\p{Cs}]/gu, "").trim().slice(0, 32).replace(/\p{Cs}/gu, "").trim();
}

export function cleanFriendName(name) {
  const clean = cleanFriendText(name);
  return clean === "." || clean === ".." ? "" : clean;
}

export function padSocialBox(box, pad = { left: 0.05, right: 0.05, top: 0.06, bottom: 0.10 }) {
  if (!box) return null;
  if (typeof pad === "number") pad = { left: pad, right: pad, top: pad, bottom: pad };
  const x = Math.max(0, box.x - pad.left), y = Math.max(0, box.y - pad.top);
  const right = Math.min(1, box.x + box.w + pad.right), bottom = Math.min(1, box.y + box.h + pad.bottom);
  return { x, y, w: right - x, h: bottom - y };
}

export function socialNameStrip(box) {
  // Limit horizontal downsampling differences between frozen canvases and live video.
  return { x: box.x + box.w * 0.04, y: box.y + box.h * 0.14, w: box.w * 0.44, h: box.h * 0.78 };
}

export function freezeSocialFrame(source, box, createCanvas) {
  const w = source.videoWidth || source.width, h = source.videoHeight || source.height;
  const crop = padSocialBox(box);
  const x = crop ? Math.round(crop.x * w) : 0, y = crop ? Math.round(crop.y * h) : 0;
  const shot = createCanvas();
  shot.width = crop ? Math.round((crop.x + crop.w) * w) - x : w;
  shot.height = crop ? Math.round((crop.y + crop.h) * h) - y : h;
  const ctx = shot.getContext("2d");
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(source, x, y, shot.width, shot.height, 0, 0, shot.width, shot.height);
  return { shot, cropped: !!box, boxSnapshot: box, x, y, w, h };
}

export function encodeSocialCrop(source, box, { createCanvas, encodeScreenshot, encodeCrispImage, frozen = false }) {
  if (!box) return encodeScreenshot(source);
  const crop = frozen ? source : freezeSocialFrame(source, box, createCanvas).shot;
  let canvas = crop;
  if (crop.width < 480) {
    canvas = createCanvas();
    canvas.width = crop.width * 2;
    canvas.height = crop.height * 2;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(crop, 0, 0, canvas.width, canvas.height);
  }
  try {
    const png = canvas.toDataURL("image/png");
    if (png.length <= 2_500_000) return png;
    let image = encodeCrispImage(canvas);
    while (image.length >= 3_500_000) {
      if (canvas.width <= 1 || canvas.height <= 1) throw new Error("Social crop too large");
      const smaller = createCanvas();
      smaller.width = Math.floor(canvas.width * 0.75);
      smaller.height = Math.floor(canvas.height * 0.75);
      smaller.getContext("2d").drawImage(canvas, 0, 0, smaller.width, smaller.height);
      if (canvas !== crop) canvas.width = 0;
      canvas = smaller;
      image = encodeCrispImage(canvas);
    }
    return image;
  } finally {
    if (canvas !== crop) canvas.width = 0;
    if (!frozen) crop.width = 0;
  }
}

function normalizeOcrName(name) {
  return name.replace(/[l1]/g, "i").replace(/0/g, "o").replace(/5/g, "s")
    .replace(/c/g, "e").replace(/rn/g, "m").replace(/vv/g, "w");
}

export function isConfusableOcrVariant(a, b) {
  a = a.toLowerCase();
  b = b.toLowerCase();
  if (a === b || Math.min(a.length, b.length) < 4) return false;
  // Distinct numbered siblings can have identical jobs and levels.
  const suffixA = a.match(/\d+$/)?.[0], suffixB = b.match(/\d+$/)?.[0];
  if (suffixA && suffixB && suffixA !== suffixB) return false;
  a = normalizeOcrName(a);
  b = normalizeOcrName(b);
  if (a === b) return true;
  if (Math.abs(a.length - b.length) !== 1) return false;
  const [longer, shorter] = a.length > b.length ? [a, b] : [b, a];
  let i = 0;
  while (longer[i] === shorter[i]) i++;
  if (i === longer.length - 1 && (longer === a ? suffixA : suffixB)) return false;
  return longer[i] === "i" && longer[i - 1] === "i" && longer.slice(i + 1) === shorter.slice(i);
}

const MAPLE_JOBS = new Set(("beginner warrior fighter page spearman crusader knight dragonknight hero paladin darkknight "
  + "magician wizard cleric mage priest bishop archmage bowman hunter crossbowman ranger sniper bowmaster marksman "
  + "thief assassin bandit hermit chiefbandit nightlord shadower pirate brawler gunslinger marauder outlaw buccaneer corsair").split(" "));

export function checkIgnSuspect(name, { group, job, edge }) {
  if (!/^[A-Za-z0-9]{3,13}$/.test(name)) return "Check spelling";
  const key = name.toLowerCase();
  if (MAPLE_JOBS.has(key) || key === group?.toLowerCase() || key === job?.toLowerCase()) return "Looks like job/group?";
  return edge ? "Near scroll edge" : "";
}

export function chooseSocialSpelling(entry, reserved, avatarLoaded, dismissed, page, key) {
  if (entry.edited) return;
  for (const [name, votes] of entry.votes) {
    const candidate = name.toLowerCase();
    if (dismissed.has(candidate) || (page?.has(candidate) && candidate !== key)) continue;
    const owner = reserved.get(candidate);
    if (owner && owner !== entry) continue;
    const best = entry.votes.get(entry.name);
    if (votes > best || (votes === best && avatarLoaded(name) && !avatarLoaded(entry.name))) entry.name = name;
  }
  reserved.set(entry.name.toLowerCase(), entry);
  entry.suspect = entry.similarTo ? `Similar to ${entry.similarTo}`
    : checkIgnSuspect(entry.name, { ...entry, edge: entry.edgeOnly });
}

function compatibleJob(a, b) {
  return !a.job || !b.job || a.job.toLowerCase() === b.job.toLowerCase();
}

export function reconcileSocialPage(entries, pageBuddies, {
  pageIndex, dismissed, tombstones = [], roster = "", avatarLoaded = () => false,
}) {
  const page = new Map(pageBuddies.map(buddy => [buddy.name.toLowerCase(), buddy]));
  const prior = [...entries];
  // Exact names take priority over old OCR aliases and fuzzy matches, in either page order.
  const reserved = new Map(prior.map(entry => [entry.name.toLowerCase(), entry]));
  const matched = new Set();
  for (const entry of prior) {
    if (page.has(entry.name.toLowerCase())) matched.add(entry);
    if (!entry.edited || matched.has(entry)) continue;
    for (const name of entry.votes.keys()) {
      const alias = name.toLowerCase();
      if (!page.has(alias) || reserved.has(alias) || dismissed.has(alias)) continue;
      reserved.set(alias, entry);
      matched.add(entry);
      break;
    }
  }
  for (const [key, buddy] of page) {
    if (dismissed.has(key)) continue;
    let entry = reserved.get(key);
    if (!entry) {
      if (tombstones.some(t => compatibleJob(t, buddy) && (!t.level || !buddy.level || t.level === buddy.level)
        && !t.aliases.some(alias => page.has(alias.toLowerCase()))
        && t.aliases.some(alias => isConfusableOcrVariant(alias, key)))) continue;
      const candidates = prior.filter(e => e.rosters.has(roster) && !matched.has(e)
        && !e.pages.has(pageIndex) && isConfusableOcrVariant(e.name, key));
      const confirmed = candidates.filter(e => e.level > 0 && e.level === buddy.level && compatibleJob(e, buddy));
      if (confirmed.length === 1) entry = confirmed[0];
      else {
        entry = { name: buddy.name, votes: new Map(), pages: new Set(), rosters: new Set(), edgeOnly: true,
          similarTo: candidates[0]?.name || "" };
        entries.add(entry);
      }
    }
    reserved.set(key, entry);
    entry.rosters.add(roster);
    entry.pages.add(pageIndex);
    entry.job ||= buddy.job || "";
    entry.level ||= buddy.level || 0;
    entry.group ||= buddy.group || "";
    entry.edgeOnly &&= !!buddy.edge && entry.pages.size === 1;
    entry.votes.set(buddy.name, (entry.votes.get(buddy.name) || 0) + 1);
    chooseSocialSpelling(entry, reserved, avatarLoaded, dismissed, page, key);
  }
  return entries;
}

export function planGuildImport(guild, activeOnly, friends) {
  const merged = new Map(friends.map(friend => [friend.name.toLowerCase(), friend]));
  const changed = new Map();
  let added = 0, skipped = 0;
  for (const member of guild.roster) {
    if (!member || (activeOnly && member.probablyLeft)) continue;
    const name = cleanFriendName(member.ign);
    const key = name.toLowerCase();
    if (!name || changed.has(key)) continue;
    const saved = merged.get(key);
    if (!saved && merged.size >= MAX_CLOCK_FRIENDS) {
      skipped++;
      continue;
    }
    const tag = !saved?.tag || saved.tag.startsWith("Guild:") ? cleanFriendText("Guild: " + guild.name) : saved.tag;
    const friend = { ...saved, name: saved?.name || name, zoneId: saved?.zoneId || "", tag };
    if (!saved) added++;
    merged.set(key, friend);
    changed.set(key, friend);
  }
  return { friends: [...merged.values()], changed, added, skipped };
}

export function buddyBackup(friends) {
  return JSON.stringify({ format: "maplelounge-buddies", version: 1,
    friends: friends.map(({ name, zoneId, tag }) => ({ name, zoneId, ...(tag && { tag }) })) }, null, 2);
}

export function parseBuddyBackup(text, zones) {
  const data = JSON.parse(text);
  if (data?.format !== "maplelounge-buddies" || data.version !== 1 ||
      !Array.isArray(data.friends) || !data.friends.length || data.friends.length > MAX_CLOCK_FRIENDS) {
    throw new Error("Choose a non-empty MapleLounge buddy backup (version 1).");
  }
  const seen = new Set();
  return data.friends.map(item => {
    const name = cleanFriendName(item?.name);
    const tag = cleanFriendText(item?.tag);
    if (!name || name !== item.name || seen.has(name.toLowerCase()) || tag !== (item.tag ?? "") ||
        (item.zoneId !== "" && !zones.some(z => z.id === item.zoneId))) {
      throw new Error("This file contains an invalid buddy, duplicate name or unknown time zone.");
    }
    seen.add(name.toLowerCase());
    return { name, zoneId: item.zoneId, ...(tag && { tag }) };
  });
}

export function planBuddyMerge(personal, incoming, replace = false) {
  const merged = new Map(personal.map(item => [item.name.toLowerCase(), item]));
  const conflicts = [];
  const changed = new Map();
  let skipped = 0, added = 0;
  for (const item of incoming) {
    const key = item.name.toLowerCase();
    const old = merged.get(key);
    if (!old && merged.size >= MAX_CLOCK_FRIENDS) { skipped++; continue; }
    const next = { name: old?.name || item.name, zoneId: item.zoneId };
    const tag = item.tag;
    if (tag) next.tag = tag;
    if (old) {
      if (old.zoneId === next.zoneId && (old.tag || "") === (next.tag || "")) continue;
      conflicts.push({ old, next });
      if (!replace) continue;
    } else added++;
    merged.set(key, next);
    changed.set(key, next);
  }
  return { friends: [...merged.values()], changed, conflicts, added, skipped };
}
