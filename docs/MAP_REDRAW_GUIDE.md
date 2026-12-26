# Redrawing grinding maps

Use one original vector plan for the lobby, recent queues and the active room. Keep it independent of player positions so dragging a pin never moves the terrain.

## Copyright and terms of service

Never commit, embed or trace pixel-for-pixel any Nexon minimap PNG. Inspect reference screenshots only in local scratch storage outside the repository. Record approximate proportions and connections, then draw a 100% original architectural schematic from those observations. Design your own walls, platforms, ropes, ladders, portals, silhouettes and theme palette. Do not sample pixels, extract textures, convert a raster to SVG or include reference files in PRs, tests or build output.

## Build a preset

1. Identify the playable bounds and record width divided by height. Compare the silhouette at thumbnail size. A vertical shaft such as Rotting Shaft II (0.41) must stay narrow alongside a wide canyon (1.27) or crypt (1.17).
2. In `public/queue.js`, add the slug, display name, aspect and ordered spot defaults to `presets`. Each spot is `[label, x, y]`. Keep the built-in fallback identical to the service response. Existing rooms can have different pin positions and counts.
3. Add a `blueprints` entry keyed by that slug. Use normalized coordinates from 0 to 1, with (0, 0) at top left. Divide horizontal distances by width and vertical distances by height. The renderer scales to a 1000-unit height. Use the same aspect in both views.
4. Sketch the enclosing walls as polygons of ordered `[x, y]` pairs. Count every platform tier and match its height, endpoints, width and gaps. Put each platform or floor in `decks` as `[left, right, y]`. Split stepped floors into separate runs. For a diagonal ramp, record the right and left endpoints in that order, as in `pd3` from (0.68, 0.39) to (0.22, 0.64). Leave open space on the travel side.
5. Record `ropes` and `ladders` as `[x, top, bottom]` with optional fourth ladder width. Check which tiers each climb actually reaches. Keep small stepping stones distinct using `stones` centers. Place `portals` at their base points. Use recessed columns or arches for landmarks. Verify the five-stone valley V and nine-stone tomb diamond at small sizes.
6. Set the theme in `public/queue.css` using the slug selector and the glow, rock, ridge, face and rim variables. Keep the tread brighter than the wall, climbs legible and zone tints subtle. Preserve the separate pin and zone controls and the custom map fallback. Use local SVG paths and stylesheet rules compatible with `public/_headers`.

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
