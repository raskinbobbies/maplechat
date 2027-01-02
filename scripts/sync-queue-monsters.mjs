// Run with Node 24 after changing the bot's map assignments or monster artwork.
// Both outputs are checked in so Pages can build without a second checkout.
import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const source = resolve(process.env.MAPLEQUEUE_DIR || "../maplequeue", "src");
const load = file => import(pathToFileURL(resolve(source, file)));
const { MAP_PRESETS } = await load("presets.ts");
const { mapMonsters } = await load("platform-monsters.ts");
const { monsterSvg } = await load("monster-art.ts");
const icons = new Set(MAP_PRESETS.flatMap(preset => mapMonsters(preset.slug)));
await mkdir("public/monsters", { recursive: true });
for (const key of icons) {
  await writeFile(`public/monsters/${key}.svg`, monsterSvg(key) + "\n");
}

// Tree-shake Discord registration details out of the browser module.
await build({
  absWorkingDir: source,
  stdin: { contents: 'export { platformMonsters } from "./platform-monsters.ts";', resolveDir: source },
  bundle: true, format: "esm", outfile: resolve("public/queue-monsters.js"),
  banner: { js: "// Generated from MapleQueue by node scripts/sync-queue-monsters.mjs" },
});
