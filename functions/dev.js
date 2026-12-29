import { ownerAllowed } from "../server/access.js";
import { respond, headers, readBody, safeHandler } from "../server/insights.js";
import { dashboard, page } from "../server/dashboard.js";

function redirect(url) {
  return new Response(null, { status: 303, headers: { ...headers, Location: url } });
}

export const onRequest = safeHandler(handle);

async function handle({ request, env }) {
  if (!await ownerAllowed(request, env)) return respond(404);
  if (!env.INSIGHTS) return respond(503);
  const db = env.INSIGHTS;
  const url = new URL(request.url);
  const days = url.searchParams.get("days") === "30" ? 30 : 7;
  const resolved = Number(url.searchParams.get("box") === "resolved");
  const before = Number(url.searchParams.get("before"));
  if (request.method === "POST") {
    const body = await readBody(request, "application/x-www-form-urlencoded", 1024);
    if (!body) return respond(403);
    const form = new URLSearchParams(body);
    const id = Number(form.get("id"));
    if (!Number.isSafeInteger(id) || id <= 0) return respond(400);
    if (form.get("delete") === "permanent") {
      const created = Number(form.get("created"));
      if (!Number.isSafeInteger(created) || created <= 0) return respond(400);
      await db.prepare("DELETE FROM feedback WHERE id = ? AND created = ?").bind(id, created).run();
      return redirect("/dev" + url.search + "#inbox");
    }
    if (!["0", "1"].includes(form.get("status"))) return respond(400);
    await db.prepare("UPDATE feedback SET resolved = ? WHERE id = ?").bind(Number(form.get("status")), id).run();
    return redirect("/dev" + url.search + "#inbox");
  }

  if (request.method !== "GET") return respond(405);

  const today = new Date().toISOString().slice(0, 10);
  const cursor = Number.isSafeInteger(before) && before > 0 ? before : Number.MAX_SAFE_INTEGER;
  const [, stats, counts, messages] = await db.batch([
    db.prepare("DELETE FROM feedback WHERE created < unixepoch('now', '-90 days')"),
    db.prepare("SELECT * FROM usage_daily WHERE day BETWEEN date(?, ?) AND ?").bind(today, `-${days - 1} days`, today),
    db.prepare("SELECT resolved, count(*) AS total FROM feedback GROUP BY resolved"),
    db.prepare("SELECT * FROM feedback WHERE resolved = ? AND id < ? ORDER BY id DESC LIMIT 21").bind(resolved, cursor),
  ]);
  return page(dashboard({ local: env.LOCAL_DEV === "1", today, days, resolved, before: cursor === Number.MAX_SAFE_INTEGER ? null : cursor,
    stats: stats.results, counts: counts.results, messages: messages.results }));
}
