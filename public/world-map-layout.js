// [label, x, y, optional roomy x, y] at the bottom center of each pill.
export const MAP_LABELS = {
  "us-hawaii": ["Hawaii", 42, 167], "us-alaska": ["Alaska", 38, 76],
  "us-west": ["US West", 103, 110, 76, 119], "us-mountain": ["US Mtn", 85, 238],
  "us-central": ["US Ctrl", 273, 77], mx: ["Mexico", 177, 290],
  "us-east": ["US East", 258, 229, 301, 240], "us-any": ["US (Any)", 88, 314, 98, 274],
  ca: ["Canada", 188, 81, 259, 119], "ca-atlantic": ["Atlantic", 304, 158],
  "co-pe": ["CO/PE", 200, 366], br: ["Brazil", 296, 368, 278, 398],
  utc: ["UTC", 113, 390, 142, 394],
  uk: ["UK", 339, 81], "eu-central": ["EU", 405, 102, 412, 116],
  "eu-east": ["E. EU", 470, 78], il: ["Israel", 361, 277],
  tr: ["Turkey", 369, 210], ru: ["Russia", 537, 76], sa: ["Gulf", 433, 270],
  ir: ["Iran", 499, 148], "sea-west": ["TH/VN", 624, 286],
  id: ["ID", 544, 373], "sea-east": ["SG/MY", 514, 297, 402, 363],
  "cn-tw": ["China/HK", 563, 148, 534, 148], ph: ["PH", 686, 228],
  kr: ["Korea", 605, 81], jp: ["Japan", 673, 123, 656, 119],
  au: ["AU", 607, 397, 646, 284], nz: ["NZ", 670, 397, 526, 396],
};
export const MAP_HEADLINERS = 30;
export const MAP_CROWD_AVATAR_MIN = 22;
const MAP_PHONE_CROWD_MIN = 30;
const MAP_AVATAR_MIN = 28;
const MAP_AVATAR_MAX = 42;
const MAP_PHONE_AVATAR_MIN = 40;
export const MAP_PHONE_AVATAR_MAX = 54;
export const MAP_NARROW_WIDTH = 610;
export const MAP_PILL_HEIGHT = 26;
export const MAP_PILL_WIDTH = 56;
export const MAP_RANGE_WIDTH = 100;

// Feet relative to the bottom center, in paint order. Stagger the two arcs
// so faces peek between the shoulders in front. DOM ranks run in reverse,
// starting from the innermost front slot.
export const MAP_HUDDLES = [
  [],
  [[0, 0]],
  [[.5, 0], [-.5, 0]],
  [[0, -.54], [.5, 0], [-.5, 0]],
  [[-.75, -.54], [.25, -.54], [.75, 0], [-.25, 0]],
  [[-.5, -.66], [.5, -.66], [1, -.08], [-1, -.08], [0, 0]],
  [[-.25, -.66], [-1.25, -.58], [.75, -.58], [1.25, -.08], [-.75, -.08], [.25, 0]],
  [[0, -.66], [-1, -.58], [1, -.58], [1.5, -.08], [-1.5, -.08], [.5, 0], [-.5, 0]],
];

// Row lengths from back to front. Lay each row on alternating whole and
// half steps, even where two adjacent rows have the same length.
export const MAP_CROWD_START = MAP_HUDDLES.length;
const MAP_CROWD_ROWS = [
  [2, 3, 3], [3, 3, 3], [3, 4, 3], [3, 4, 4], [3, 5, 4], [4, 5, 4],
  [3, 4, 4, 3], [3, 5, 4, 3], [3, 5, 5, 3], [4, 5, 5, 3], [4, 5, 5, 4],
  [4, 6, 5, 4], [4, 6, 6, 4], [5, 6, 6, 4], [5, 6, 6, 5],
  [4, 5, 6, 5, 3], [4, 5, 6, 5, 4], [4, 6, 6, 5, 4], [4, 6, 6, 6, 4],
  [4, 6, 7, 6, 4], [5, 6, 7, 6, 4], [5, 6, 7, 6, 5], [5, 6, 7, 6, 6],
];
for (const rows of MAP_CROWD_ROWS) {
  const points = rows.flatMap((length, row) => {
    const stagger = (row % 2) / 2;
    const start = -Math.floor(length / 2 - stagger) - stagger;
    return Array.from({ length }, (_, i) => [start + i, row + 1 - rows.length]);
  });
  const xs = points.map(([x]) => x);
  const center = (Math.min(...xs) + Math.max(...xs)) / 2;
  for (const point of points) point[0] -= center;
  points.sort(([x, y], [u, v]) => y - v || Math.abs(u) - Math.abs(x));
  MAP_HUDDLES.push(points);
}

const MAP_CROWD_RISE = .56;
const MAP_CROWD_MIN_RISE = .47;

export function partySlots(count, size, narrow, extra = 0, crowdRise = MAP_CROWD_RISE) {
  const crowd = count >= MAP_CROWD_START;
  const step = size * (crowd ? .56 : narrow ? .64 : .72);
  const rise = size * (crowd ? crowdRise : narrow && count >= 5 ? .9 : 1);
  const slots = MAP_HUDDLES[count].map(([x, y], z) => ({
    dx: x * step, dy: y * rise, z, rank: count - 1 - z,
  }));
  const right = Math.max(0, ...slots.map(slot => slot.dx)) + size / 2;
  let top = Math.min(0, ...slots.map(slot => slot.dy)) - size;
  let badge;
  if (extra) {
    top -= size * (crowd ? (narrow ? .26 : .14) : count < 3 ? .2 : .1);
    const width = size * Math.min(1, (narrow ? .84 : .64) + .18 * (String(extra).length - 1));
    badge = { left: right - width, top, width, height: size * .36 };
  }
  return { slots, badge, left: -right, right, top, bottom: 0, crowdRise };
}

export function mapLayout(regions, dense, narrow = false) {
  const minSize = narrow ? MAP_PHONE_AVATAR_MIN : MAP_AVATAR_MIN;
  const maxSize = narrow ? MAP_PHONE_AVATAR_MAX : MAP_AVATAR_MAX;
  const items = regions.map(({ zone, friends }) => {
    const [label, dx, dy, sx, sy] = MAP_LABELS[zone.id];
    const x = dense ? dx : sx, y = dense ? dy : sy;
    const width = zone.tz === "US_RANGE" ? (dense ? MAP_RANGE_WIDTH : 178) : (dense ? MAP_PILL_WIDTH : 112);
    const count = friends.length ? 1 : 0;
    // Allow for the stacked range and phone pills, including the gap above them.
    const height = dense ? MAP_PILL_HEIGHT : narrow ? 45 : zone.tz === "US_RANGE" ? 33 : 25;
    return { zone, friends, label, x, y, width, height, count, size: count ? minSize : 0 };
  });
  const crowdMin = narrow ? MAP_PHONE_CROWD_MIN : MAP_CROWD_AVATAR_MIN;
  function fit(item, count, size, crowdRise = MAP_CROWD_MIN_RISE) {
    const { x, y, friends, height } = item;
    const party = partySlots(count, size, narrow, friends.length - count, crowdRise);
    // Bound both the stacked live pill and the shorter untimed PNG pill.
    const top = y - height + party.top;
    const bottom = y - (narrow ? 37 : 18);
    if (top < 4) return;
    // Slide any multi-avatar group towards free space while keeping its center over its pill.
    const expanding = crowdRise > MAP_CROWD_MIN_RISE;
    const canSlide = !expanding && count > 1;
    const limit = canSlide ? Math.floor(Math.min(item.width / 2, party.right / 2)) : 0;
    for (let i = 0; i <= 2 * limit; i++) {
      const shift = expanding ? item.shift : i % 2 ? -(i + 1) / 2 : i / 2;
      const left = x + shift + party.left, right = x + shift + party.right;
      if (left < (item.zone.id === "utc" ? 68 : 4) || right > 716) continue;
      const collision = count && items.some(other => {
        if (other.zone.pin) {
          const [px, py] = other.zone.pin;
          // The dense PNG lifts the feet another 3px above the pill.
          const pinTop = dense ? top - 2 : top;
          if (px > left - 6 && px < right + 6 && py > pinTop - 6 && py < bottom + 6) return true;
        }
        if (other === item) return false;
        if (left < other.x + other.width / 2 + 5 && right > other.x - other.width / 2 - 5 &&
            top < other.y + 5 && bottom > other.y - other.height - 5) return true;
        return other.count && left < other.right + 5 && right > other.left - 5 &&
          top < other.bottom + 5 && bottom > other.top - 5;
      });
      if (collision) continue;
      Object.assign(item, { count, size, party, shift, left, right, top, bottom });
      return true;
    }
  }
  // Reserve one avatar at each occupied pill. Try the largest groups first
  // at their respective floors, then grow all successful fits together.
  for (const item of items) fit(item, item.count, item.size);
  for (let count = MAP_HEADLINERS; count > 1; count--) {
    for (const item of items) {
      if (item.count === 1 && item.friends.length >= count) {
        fit(item, count, count >= MAP_CROWD_START ? crowdMin : minSize);
      }
    }
  }
  for (let size = crowdMin + 2; size <= maxSize; size += 2) {
    for (const item of items) {
      if (item.size === size - 2) fit(item, item.count, size);
    }
  }
  // Only spend spare height on row spacing once every group has secured
  // its headcount and avatar size. Failed fits leave the last layout intact.
  for (const item of items) {
    if (item.count < MAP_CROWD_START) continue;
    for (let percent = Math.round(MAP_CROWD_RISE * 100); percent > MAP_CROWD_MIN_RISE * 100; percent--) {
      if (fit(item, item.count, item.size, percent / 100)) break;
    }
  }
  return items;
}

export function seenFirst(friends, isSeenFriend) {
  return [...friends.filter(isSeenFriend), ...friends.filter(friend => !isSeenFriend(friend))];
}

// Both renderers index by rank, even though the PNG paints back to front.
export function arrangeParty(friends, count, isSeenFriend = () => false, getMetrics) {
  const first = seenFirst(friends, isSeenFriend).slice(0, count);
  if (!getMetrics || first.length < 2) return first;
  const ranked = first.map(friend => ({
    friend, seen: isSeenFriend(friend), bulk: 0, lean: 0, ...getMetrics(friend),
  })).sort((a, b) => a.bulk - b.bulk || b.seen - a.seen || a.friend.name.localeCompare(b.friend.name));

  const arranged = ranked.map(m => m.friend);
  if (!ranked.some(m => m.lean)) return arranged;
  // The small huddles curve by .08 within each visual row. Keep the
  // center and both edges together when assigning wings.
  const rows = [];
  for (const [z, [x, y]] of MAP_HUDDLES[first.length].entries()) {
    if (!rows.length || y - rows.at(-1).y > .12) rows.push({ y, slots: [] });
    rows.at(-1).slots.push({ rank: first.length - 1 - z, x });
  }
  for (const { slots: row } of rows) {
    // Claim the outermost slots for wings first. Fill the rest in the
    // original center-out order so equal, compact friends keep priority.
    const members = row.map(slot => ranked[slot.rank]).reverse();
    const wings = members.filter(m => m.lean).sort((a, b) => Math.abs(b.lean) - Math.abs(a.lean));
    if (!wings.length) continue;
    row.sort((a, b) => a.x - b.x);
    for (const { friend, lean } of wings) {
      const slot = lean < 0 ? row.shift() : row.pop();
      arranged[slot.rank] = friend;
    }
    row.sort((a, b) => a.rank - b.rank);
    for (const { friend, lean } of members) {
      if (!lean) arranged[row.shift().rank] = friend;
    }
  }
  return arranged;
}

// Preserve the larger Customize hit targets wherever neighboring pins allow.
export function mapPinSize(zone, zones) {
  const [x, y] = zone.pickerPin ?? zone.pin;
  const spacing = zones.filter(other => other.pin && other !== zone)
    .map(other => {
      const [px, py] = other.pickerPin ?? other.pin;
      return Math.max(Math.abs(x - px), Math.abs(y - py));
    });
  return Math.min(33, 2 * (720 - x), ...spacing);
}
