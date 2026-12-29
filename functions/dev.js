import { ownerAllowed } from "../server/access.js";
import { allowed, configured, digest, respond, headers, hex, readBody, keyedDigest, safeHandler } from "../server/insights.js";
import { dashboard, login, page } from "../server/dashboard.js";

const cookie = "__Host-ml-dev";
function redirect(url, token) {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("Location", url);
  if (token !== undefined) {
    responseHeaders.set("Set-Cookie", `${cookie}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${token ? 28800 : 0}`);
  }
  return new Response(null, { status: 303, headers: responseHeaders });
}

async function signIn(request, env, password) {
  if (!await allowed(request, env, "login", 8)) return login("Too many attempts. Try again in 10 minutes.", 429);
  const [given, expected] = await Promise.all([digest(password), digest(env.DEV_PASSWORD)]);
  if (!crypto.subtle.timingSafeEqual(given, expected)) return login("Incorrect password.", 401);
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  const db = env.INSIGHTS;
  await db.batch([
    db.prepare("DELETE FROM dev_sessions WHERE expires <= unixepoch()"),
    db.prepare("INSERT INTO dev_sessions VALUES (?, unixepoch('now', '+8 hours'))").bind(await keyedDigest(env.DEV_PASSWORD, "session/" + token)),
  ]);
  return redirect("/dev", token);
}

export const onRequest = safeHandler(handle);

async function handle({ request, env }) {
  if (!await ownerAllowed(request, env)) return respond(404);
  if (!configured(env)) return respond(503);
  const db = env.INSIGHTS;
  const url = new URL(request.url);
  const days = url.searchParams.get("days") === "30" ? 30 : 7;
  const resolved = Number(url.searchParams.get("box") === "resolved");
  const before = Number(url.searchParams.get("before"));
  let form;
  if (request.method === "POST") {
    const body = await readBody(request, "application/x-www-form-urlencoded", 1024);
    if (!body) return respond(403);
    form = new URLSearchParams(body);
    if (form.has("password")) return signIn(request, env, form.get("password"));
  } else if (request.method !== "GET") return respond(405);

  const token = request.headers.get("Cookie")?.match(/(?:^|;\s*)__Host-ml-dev=([0-9a-f]{64})(?:;|$)/)?.[1];
  const session = token && await keyedDigest(env.DEV_PASSWORD, "session/" + token);
  if (!session || !await db.prepare("SELECT 1 FROM dev_sessions WHERE digest = ? AND expires > unixepoch()").bind(session).first()) {
    return login(form ? "Session expired. Sign in again." : "", form ? 401 : 200);
  }
  if (form) {
    if (form.has("logout")) {
      await db.prepare("DELETE FROM dev_sessions WHERE digest = ?").bind(session).run();
      return redirect("/dev", "");
    }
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

  const today = new Date().toISOString().slice(0, 10);
  const cursor = Number.isSafeInteger(before) && before > 0 ? before : Number.MAX_SAFE_INTEGER;
  const [, stats, counts, messages] = await db.batch([
    db.prepare("DELETE FROM feedback WHERE created < unixepoch('now', '-90 days')"),
    db.prepare("SELECT * FROM usage_daily WHERE day BETWEEN date(?, ?) AND ?").bind(today, `-${days - 1} days`, today),
    db.prepare("SELECT resolved, count(*) AS total FROM feedback GROUP BY resolved"),
    db.prepare("SELECT * FROM feedback WHERE resolved = ? AND id < ? ORDER BY id DESC LIMIT 21").bind(resolved, cursor),
  ]);
  return page(dashboard({ today, days, resolved, before: cursor === Number.MAX_SAFE_INTEGER ? null : cursor,
    stats: stats.results, counts: counts.results, messages: messages.results }));
}
