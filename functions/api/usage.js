import { actions, configured, respond, readBody, tools } from "../../server/insights.js";

export async function onRequest({ request, env }) {
  if (request.method !== "POST") return respond(405);
  if (!configured(env)) return respond(503);
  const event = await readBody(request, "text/plain", 24);
  if (!event || !["load", "browser", ...Object.keys(actions), ...Object.keys(tools)].includes(event)) return respond(400);
  await env.INSIGHTS.prepare(`INSERT INTO usage_daily VALUES (date('now'), ?, 1)
    ON CONFLICT(day, event) DO UPDATE SET total = total + 1`).bind(event).run();
  return respond(204);
}
