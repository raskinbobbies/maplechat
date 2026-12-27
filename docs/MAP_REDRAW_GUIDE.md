# Redrawing grinding maps

Use one original vector plan for the lobby, recent queues and the active room. Keep it independent of player positions so dragging a pin never moves the terrain.

## Copyright and terms of service

Never commit, embed or trace pixel-for-pixel any Nexon minimap PNG. Inspect reference screenshots only in local scratch storage outside the repository. Record approximate proportions and connections, then draw a 100% original architectural schematic from those observations. Design your own walls, platforms, ropes, ladders, portals, silhouettes and theme palette. Do not sample pixels, extract textures, convert a raster to SVG or include reference files in PRs, tests or build output.

## Build a preset

1. Identify the playable bounds and record width divided by height. Compare the silhouette at thumbnail size. A vertical shaft such as Rotting Shaft II (0.41) must stay narrow alongside a wide canyon (1.27) or crypt (1.17).
2. In `public/queue.js`, add the slug, display name, aspect and ordered spot defaults to `presets`. Each spot is `[label, x, y]`. Keep the built-in fallback identical to the service response. Existing rooms can have different pin positions and counts.
3. Add a `blueprints` entry in `public/queue-schematics.js` keyed by that slug. Use normalized coordinates from 0 to 1, with (0, 0) at top left. Divide horizontal distances by width and vertical distances by height. The renderer scales to a 1000-unit height. Use the same aspect in both views.
4. Mirror maplequeue/src/schematics.ts MAP_SCHEMATICS in public/queue-schematics.js blueprints, removing only TypeScript annotations. Copy each theme and its nine colors verbatim. The renderer exposes each field as a scoped --map- CSS variable. Preserve the ordered walls polygons and portals as [x, y] points.
5. Match every platforms entry, including tier widths, gaps and exact endpoints (x1, y1) and (x2, y2). The kind field distinguishes deck, floor and stone. For ramps, the slopeToY equivalent is y2, not a separate field. For example, the main pd3 ramp runs from (0.25, 0.64) to (0.70, 0.39). Preserve ropes and ladders as { x, y1, y2 }. Check the valley V and nine-stone tomb diamond at small sizes.
6. Copy optional zoneBands as [top, bottom]. For rotting2, clamp the sorted pin midpoints to [0.03, 0.945] in both views. Keep pin editing independent of terrain. Use local SVG paths and stylesheet rules compatible with public/_headers.

## Palette families

| Region | Presets | Visual cues |
| --- | --- | --- |
| Crimson Cavern | pd3, rotting2 | Garnet rock, slate shadows, warm ledge edges |
| Mossy Stone Dungeon | sleepy3, sleepy4 | Emerald recesses, cut stone, lime moss |
| Warm Sandstone Canyon | dv2 | Ochre cliffs, amber facets, pale sand |
| Dark Violet/Crimson Crypt | tomb | Plum columns, wine masonry, rose highlights |

For future regions, choose an original silhouette and a limited palette. Try ice shelves and blue shadows for El Nath, modular brass and colorful blocks for Ludibrium, ivory arches and lavender skies for Orbis, or teal coral shelves for Aqua Road. Keep spot colors consistent across regions.

## Cross-repo sync checklist

- [ ] Compare slug, name, order, aspect and every spot label and coordinate against `maplequeue/src/presets.ts`. Match the geometry, landmarks and theme in `maplequeue/src/schematics.ts`. Coordinate both PRs when either changes.
- [ ] Update feature counts and geometry checks in `tests/queue.test.mjs`. Run `npm run check` and `npm test`. Keep the static file allowlist and strict CSP intact.
- [ ] At 1440×900 and 390×844, compare all lobby thumbnails and active room maps. Check open and filled spots, draggable pins, zone editing, notes, waiters, overflow and console/CSP errors. Check the custom fallback too.
- [ ] Render the Discord PNG from the matching maplequeue revision. Compare platform extents, connections, palette and default pin anchors side by side with the web view. Keep generated comparison files in scratch storage.
