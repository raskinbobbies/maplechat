// Copy only map geometry. Room state also contains user identities and private notes.
export function cleanLayout({ title, mapName, mapSlug, spots } = {}) {
  const plain = (v, max) => typeof v === "string" && v.trim().length > 0 && v.length <= max;
  const coordinate = v => Number.isFinite(v) && v >= 0 && v <= 1;
  if (!plain(title, 48) || !plain(mapName, 56) || !/^[a-z0-9_-]{1,64}$/.test(mapSlug || "") ||
      !Array.isArray(spots) || spots.length < 1 || spots.length > 8 ||
      spots.some(s => !plain(s?.label, 24) || !coordinate(s.x) || !coordinate(s.y)) ||
      new Set(spots.map(s => s.label.trim().toLowerCase())).size !== spots.length) return null;
  return { title: title.trim(), mapName: mapName.trim(), mapSlug,
    spots: spots.map(({ label, x, y }) => ({ label: label.trim(), x, y })) };
}

export function loadLayouts(raw) {
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list.slice(0, 20).map(item => item && cleanLayout(item)).filter(Boolean) : [];
  } catch { return []; }
}
