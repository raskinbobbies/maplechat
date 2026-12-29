import { readFile } from "node:fs/promises";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { resolve } from "node:path";

export async function initialize(db) {
  const schema = await readFile(new URL("../migrations/0001_insights.sql", import.meta.url), "utf8");
  const statements = schema.split(";").map(sql => sql.trim()).filter(Boolean);
  await db.batch(statements.map(sql => db.prepare(sql)));
}

if (process.argv.includes("--init")) {
  const runtime = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: "", resourcePersistencePath: resolve(".wrangler/state/v3"),
    d1Databases: { INSIGHTS: "INSIGHTS" },
  }));
  try {
    await initialize(await runtime.getD1Database("INSIGHTS"));
  } finally {
    await runtime.dispose();
  }
}
