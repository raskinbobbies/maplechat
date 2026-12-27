# MapleLounge

**When adding or redrawing grinding map presets, ALWAYS read and follow `docs/MAP_REDRAW_GUIDE.md`.**

The static Cloudflare Pages frontend lives in `public/`. Queue UI and presets are in `queue.js` and `queue.css`. Keep the strict CSP and static file allowlist intact. Run `npm ci` for setup, `npm run dev` for local development, then `npm run check` and `npm test` before submitting changes.

Production deploys automatically on merges to `main` via GitHub Actions. Never run `npm run deploy` from an unmerged branch; open a PR to `main` (or use `npm run deploy:preview` for a preview URL).
