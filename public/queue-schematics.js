// Map schematics and lobby thumbnails, plus the DOM primitives they are built from.

// Strings passed to append() are always text nodes, including Discord names and labels.
export function el(tag, classes, ...children) {
  const node = document.createElement(tag);
  if (tag === "form" || tag === "input") {
    node.autocomplete = "off";
    for (const attr of ["data-lpignore", "data-1p-ignore", "data-bwignore"]) node.setAttribute(attr, "true");
  }
  if (classes) node.className = classes;
  node.append(...children.filter(child => child != null));
  return node;
}

export const span = (classes, ...children) => el("span", classes, ...children);

export function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS(svg.namespaceURI, "use");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add(name);
  use.setAttribute("href", `#ml-${name}`);
  svg.append(use);
  return svg;
}

export function place(node, spot) {
  node.style.left = `${spot.x * 100}%`;
  node.style.top = `${spot.y * 100}%`;
}

export function zoneBands(spots, [top, bottom] = [0, 1], minimums = []) {
  const order = spots.map(({ y }, i) => ({ y, i })).sort((a, b) => a.y - b.y);
  let edge = top;
  let reserved = minimums.reduce((sum, value) => sum + value, 0);
  return order.map(({ y, i }, n) => {
    const start = edge;
    const min = minimums[i] || 0;
    reserved -= min;
    edge = order[n + 1]
      ? Math.max(start + min, Math.min(bottom - reserved, (order[n + 1].y + y) / 2))
      : bottom;
    return { i, start, end: edge };
  });
}

// Mirror MAP_SCHEMATICS in maplequeue/src/schematics.ts. See docs/MAP_REDRAW_GUIDE.md.
const CRIMSON = {
  bgTop: "#2a1420",
  bgBottom: "#120a14",
  wall: "#4a1a1c",
  wallEdge: "#7d2f27",
  deck: "#3b2230",
  deckTop: "#c99a8c",
  rope: "#b9a06a",
  ladder: "#8fa05a",
  accent: "#8d5bd6"
};

const MOSS = {
  bgTop: "#14211d",
  bgBottom: "#090f0d",
  wall: "#233029",
  wallEdge: "#3d5346",
  deck: "#3a3420",
  deckTop: "#56a84a",
  rope: "#c9c2a6",
  ladder: "#7fa66a",
  accent: "#c7a24a"
};

const SANDSTONE = {
  bgTop: "#2e2119",
  bgBottom: "#140e0b",
  wall: "#a4713f",
  wallEdge: "#dba867",
  deck: "#8a5a32",
  deckTop: "#f0cf8e",
  rope: "#d9c9a0",
  ladder: "#c98f4e",
  accent: "#6f9b52"
};

const CRYPT = {
  bgTop: "#201228",
  bgBottom: "#0d0812",
  wall: "#3c1621",
  wallEdge: "#6a2a33",
  deck: "#32203a",
  deckTop: "#d0ac98",
  rope: "#b9a06a",
  ladder: "#9a9a5e",
  accent: "#9a62e0"
};

const deck = (x1, x2, y, kind = "deck") => ({
  x1,
  y1: y,
  x2,
  y2: y,
  kind
});
const floor = (x1, x2, y) => deck(x1, x2, y, "floor");
const stone = (x1, x2, y) => deck(x1, x2, y, "stone");
const ramp = (x1, y1, x2, y2) => ({
  x1,
  y1,
  x2,
  y2,
  kind: "deck"
});
const climb = (x, y1, y2) => ({ x, y1, y2 });
const box = (x1, y1, x2, y2) => [
  [x1, y1],
  [x2, y1],
  [x2, y2],
  [x1, y2]
];

export const blueprints = {
  pd3: {
    theme: CRIMSON,
    walls: [
      // Upper chamber ceiling, ramp tunnel roof, and lower cavern shell
      [[0, 0.08], [0.24, 0.09], [0.3, 0.13], [0.54, 0.135], [0.62, 0.17], [0.78, 0.175], [0.98, 0.25], [0.98, 0.39], [1, 0.39], [1, 0.04], [0, 0.04]],
      [[0.1, 0.57], [0.2, 0.55], [0.2, 0.64], [0.18, 0.89], [0.13, 0.915], [0.04, 0.915], [0.04, 0.72]],
      [[0.22, 0.68], [0.38, 0.68], [0.44, 0.645], [0.62, 0.635], [0.6, 0.62], [0.4, 0.625], [0.34, 0.66], [0.22, 0.66]],
      box(0.975, 0.63, 1, 0.89)
    ],
    platforms: [
      deck(0, 0.2, 0.213),
      ramp(0.2, 0.213, 0.27, 0.242),
      deck(0.27, 0.49, 0.242),
      ramp(0.49, 0.242, 0.6, 0.305),
      deck(0.6, 0.67, 0.305),
      deck(0.7, 0.98, 0.39),
      ramp(0.25, 0.64, 0.7, 0.39),
      deck(0.18, 0.26, 0.64),
      deck(0.38, 0.55, 0.775),
      ramp(0.55, 0.775, 0.68, 0.76),
      deck(0.68, 0.93, 0.76),
      stone(0.82, 0.91, 0.662),
      floor(0.19, 0.97, 0.885),
      floor(0.04, 0.13, 0.915),
      ramp(0.13, 0.915, 0.19, 0.885)
    ],
    ropes: [climb(0.61, 0.18, 0.3), climb(0.197, 0.64, 0.885)],
    ladders: [climb(0.44, 0.775, 0.865)],
    // Perilous Descent II and Decayed Tunnel I both exit on the left.
    portals: [[0.09, 0.213], [0.1, 0.915]]
  },
  rotting2: {
    theme: { ...CRIMSON, bgTop: "#241b2c", bgBottom: "#0f0c16" },
    walls: [box(0.12, 0.03, 0.2, 0.945), box(0.8, 0.03, 0.88, 0.945), box(0.2, 0.03, 0.8, 0.045)],
    platforms: [
      floor(0.2, 0.8, 0.13),
      deck(0.42, 0.8, 0.217),
      deck(0.2, 0.66, 0.307),
      deck(0.36, 0.8, 0.399),
      deck(0.2, 0.66, 0.492),
      deck(0.36, 0.8, 0.58),
      deck(0.2, 0.66, 0.67),
      deck(0.3, 0.8, 0.764),
      deck(0.2, 0.66, 0.857),
      floor(0.2, 0.8, 0.945)
    ],
    ropes: [climb(0.62, 0.13, 0.217), climb(0.62, 0.307, 0.385), climb(0.62, 0.492, 0.565), climb(0.62, 0.67, 0.75), climb(0.62, 0.857, 0.94)],
    ladders: [climb(0.39, 0.217, 0.295), climb(0.39, 0.399, 0.475), climb(0.39, 0.58, 0.655), climb(0.39, 0.764, 0.84)],
    // Only the exit to Rotting Shaft I. Omit the two same-map teleporters.
    portals: [[0.79, 0.945]],
    zoneBands: [0.03, 0.945]
  },
  sleepy3: {
    theme: MOSS,
    walls: [box(0, 0.86, 1, 1), [[0.62, 0.86], [0.63, 0.76], [0.69, 0.73], [0.8, 0.735], [0.84, 0.77], [0.85, 0.86]]],
    platforms: [
      deck(0.08, 0.48, 0.125),
      stone(0.13, 0.22, 0.27),
      deck(0.2, 0.87, 0.38),
      deck(0.2, 0.87, 0.53),
      deck(0.2, 0.87, 0.7),
      floor(0, 1, 0.86)
    ],
    ropes: [climb(0.21, 0.125, 0.27), climb(0.45, 0.38, 0.51), climb(0.28, 0.53, 0.68), climb(0.77, 0.53, 0.68), climb(0.28, 0.7, 0.84), climb(0.84, 0.7, 0.86)],
    ladders: [climb(0.32, 0, 0.125)],
    // Sleepy Dungeon II on the upper ladder, IV on the right of the floor.
    portals: [[0.32, 0.087], [0.76, 0.86]]
  },
  sleepy4: {
    theme: MOSS,
    walls: [
      box(0, 0.82, 1, 1),
      // Ruined archway and carved stone silhouette
      [[0.3, 0.82], [0.31, 0.73], [0.39, 0.705], [0.47, 0.73], [0.48, 0.82], [0.43, 0.82], [0.43, 0.76], [0.35, 0.76], [0.35, 0.82]],
      [[0.57, 0.82], [0.58, 0.68], [0.66, 0.65], [0.76, 0.655], [0.8, 0.7], [0.88, 0.69], [0.9, 0.82]],
      box(0.11, 0.72, 0.16, 0.82)
    ],
    platforms: [deck(0.66, 0.94, 0.16), deck(0.07, 0.61, 0.39), deck(0.07, 0.61, 0.62), floor(0, 1, 0.82)],
    ropes: [climb(0.66, 0.17, 0.64), climb(0.15, 0.39, 0.59), climb(0.21, 0.62, 0.78)],
    ladders: [climb(0.76, 0, 0.16)],
    // Sleepy Dungeon III on the upper ladder, V on the left of the floor.
    portals: [[0.76, 0.11], [0.15, 0.82]]
  },
  dv2: {
    theme: SANDSTONE,
    walls: [
      // Sculpted canyon pillars
      [[0.07, 0.22], [0.27, 0.22], [0.25, 0.31], [0.23, 0.4], [0.26, 0.54], [0.3, 0.57], [0.25, 0.66], [0.245, 0.78], [0.28, 0.9], [0.1, 0.9], [0.085, 0.78], [0.07, 0.66], [0.09, 0.53], [0.065, 0.42], [0.08, 0.32]],
      [[0.71, 0.22], [0.84, 0.22], [0.87, 0.34], [0.85, 0.45], [0.9, 0.53], [0.91, 0.66], [0.93, 0.76], [0.97, 0.83], [0.79, 0.83], [0.78, 0.68], [0.75, 0.58], [0.69, 0.54], [0.72, 0.45], [0.7, 0.34]],
      // High bridge arch and mid-bridge rock hangings
      [[0.27, 0.22], [0.71, 0.22], [0.7, 0.34], [0.65, 0.3], [0.62, 0.34], [0.58, 0.27], [0.54, 0.32], [0.49, 0.26], [0.44, 0.235], [0.35, 0.25], [0.3, 0.3], [0.25, 0.31]],
      [[0.42, 0.54], [0.65, 0.54], [0.62, 0.64], [0.59, 0.6], [0.56, 0.66], [0.52, 0.59], [0.47, 0.61], [0.45, 0.56]],
      [[0, 0.9], [0.72, 0.9], [0.8, 0.83], [1, 0.83], [1, 1], [0, 1]]
    ],
    platforms: [
      deck(0.07, 0.84, 0.22),
      stone(0.31, 0.41, 0.36),
      deck(0.1, 0.65, 0.54),
      deck(0.67, 0.88, 0.54),
      stone(0.36, 0.43, 0.69),
      stone(0.43, 0.49, 0.73),
      deck(0.5, 0.64, 0.775),
      stone(0.65, 0.71, 0.73),
      stone(0.71, 0.78, 0.69),
      floor(0, 0.72, 0.9),
      ramp(0.72, 0.9, 0.8, 0.83),
      floor(0.8, 1, 0.83)
    ],
    ropes: [climb(0.39, 0.22, 0.36), climb(0.34, 0.36, 0.54)],
    ladders: [climb(0.57, 0.775, 0.855)],
    portals: [[0.86, 0.83]]
  },
  tomb: {
    theme: CRYPT,
    walls: [box(0.09, 0.02, 0.16, 0.91), box(0.43, 0.02, 0.49, 0.91), box(0.74, 0.02, 0.8, 0.91), box(0.86, 0.02, 0.91, 0.91)],
    platforms: [
      deck(0.12, 0.32, 0.26),
      deck(0.31, 0.82, 0.3),
      deck(0.11, 0.63, 0.48),
      deck(0.74, 0.91, 0.55),
      stone(0.575, 0.605, 0.535),
      stone(0.685, 0.715, 0.535),
      stone(0.63, 0.66, 0.565),
      stone(0.575, 0.605, 0.6),
      stone(0.685, 0.715, 0.6),
      stone(0.63, 0.66, 0.63),
      stone(0.575, 0.605, 0.663),
      stone(0.685, 0.715, 0.663),
      stone(0.63, 0.66, 0.692),
      deck(0.13, 0.39, 0.66),
      deck(0.41, 0.9, 0.72),
      deck(0.1, 0.22, 0.78),
      floor(0.09, 0.91, 0.91)
    ],
    ropes: [climb(0.37, 0.3, 0.48), climb(0.158, 0.48, 0.66), climb(0.405, 0.48, 0.72)],
    ladders: [climb(0.14, 0.26, 0.42), climb(0.26, 0.66, 0.89), climb(0.51, 0.72, 0.89), climb(0.8, 0.72, 0.89)],
    // Precipice of Darkness on the right ledge, Another Sanctuary on the left end of the floor.
    portals: [[0.86, 0.55], [0.15, 0.91]]
  }
};

function architecture(plan, aspect) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const width = aspect * 1000;
  svg.setAttribute("viewBox", `0 0 ${width} 1000`);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("class", "architecture");
  function path(kind, points, close = false) {
    const shape = document.createElementNS(ns, "path");
    shape.setAttribute("class", kind);
    const coords = points.map(([x, y]) => `${Math.round(x * width)} ${Math.round(y * 1000)}`);
    shape.setAttribute("d", "M" + coords.join("L") + (close ? "Z" : ""));
    svg.append(shape);
  }
  for (const wall of plan.walls) path("wall", wall, true);
  for (const { x, y1, y2 } of plan.ropes) path("rope", [[x, y1], [x, y2]]);
  for (const { x, y1: top, y2: bottom } of plan.ladders) {
    const l = x - .014 / aspect, r = x + .014 / aspect;
    path("ladder", [[l, bottom], [l, top], [r, top], [r, bottom]]);
    for (let y = top + .022; y < bottom; y += .022) path("rung", [[l, y], [r, y]]);
  }
  for (const { x1, y1, x2, y2, kind } of plan.platforms) {
    const depth = kind === "floor" ? .033 : kind === "stone" ? .014 : .022;
    path(kind, [[x1, y1], [x2, y2], [x2, y2 + depth], [x1, y1 + depth]], true);
    path("rim", [[x1, y1], [x2, y2]]);
  }
  for (const [x, y] of plan.portals) {
    const radius = .018 / aspect;
    path("portal", [[x - radius, y], [x - radius, y - .035], [x, y - .05], [x + radius, y - .035], [x + radius, y]], true);
  }
  return svg;
}

export function schematic(spots, preset) {
  const base = span("schematic");
  base.setAttribute("aria-hidden", "true");
  const plan = preset && blueprints[preset.slug];
  if (plan) {
    for (const [key, color] of Object.entries(plan.theme)) base.style.setProperty(`--map-${key}`, color);
    base.append(architecture(plan, preset.aspect));
    return { base, platforms: [] };
  }
  const platforms = spots.map((spot, i) => {
    const platform = span(`platform color-${i}`);
    place(platform, spot);
    base.append(platform);
    return platform;
  });
  return { base, platforms };
}

export function mapThumbnail(slug, presets) {
  const tile = span("thumb", icon("hills"));
  tile.dataset.map = slug;
  const preset = presets.find(p => p.slug === slug);
  if (preset) {
    if (slug === "rotting2") {
      for (const { i, start, end } of zoneBands(preset.spots, blueprints[slug].zoneBands)) {
        const band = span(`zone color-${i}`);
        band.style.top = `${start * 100}%`;
        band.style.bottom = `${(1 - end) * 100}%`;
        tile.append(band);
      }
    }
    const { base } = schematic(preset.spots, preset);
    for (const [i, spot] of preset.spots.entries()) {
      const marker = span(`marker color-${i}`);
      place(marker, spot);
      base.append(marker);
    }
    base.style.setProperty("--aspect", preset.aspect);
    tile.prepend(base);
  } else tile.append(icon("layers"));
  return tile;
}
