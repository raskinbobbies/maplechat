import { safeHandler, allowed, categories, configured, respond, readBody, tools } from "../../server/insights.js";

export const onRequest = safeHandler(handle);

async function handle({ request, env }) {
  if (request.method !== "POST") return respond(405);
  if (!configured(env)) return respond(503);
  let body;
  try {
    body = JSON.parse(await readBody(request, "application/json", 8192));
  } catch { return respond(400); }
  if (typeof body?.message === "string") body.message = body.message.replace(/\r\n?/g, "\n");
  if (!body || typeof body.tool !== "string" || typeof body.category !== "string" ||
      !Object.hasOwn({ ...tools, general: true }, body.tool) || !Object.hasOwn(categories, body.category) ||
      typeof body.message !== "string" || !body.message.trim() || body.message.length > 1500 ||
      Object.keys(body).length !== 3) return respond(400);
  if (!await allowed(request, env, "feedback", 5)) return respond(429);
  const db = env.INSIGHTS;
  await db.batch([
    db.prepare("DELETE FROM feedback WHERE created < unixepoch('now', '-90 days')"),
    db.prepare("INSERT INTO feedback (tool, category, message) VALUES (?, ?, ?)")
      .bind(body.tool, body.category, body.message.trim()),
  ]);
  return respond(201);
}
