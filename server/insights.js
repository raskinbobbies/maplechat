export const tools = { queues: "Map Queues", buddies: "Buddies & Guild", chat: "Chat Translator" };
export const categories = { bug: "Bug", idea: "Suggestion", other: "Other" };
export const actions = {
  create: "Queues created", join: "Queue joins", cover: "Cover requests",
  buddy: "Buddies added manually", scan: "Chat scans", image: "Image translations", reply: "Replies translated",
};

export const headers = {
  "Cache-Control": "private, no-store",
  "Content-Security-Policy": "default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "same-origin",
  "X-Robots-Tag": "noindex, nofollow",
};

export function respond(status) {
  return new Response(null, { status, headers });
}

export function configured(env) {
  return env.INSIGHTS && env.DEV_PASSWORD?.length >= 32;
}

// Enforce a byte limit even for requests with no Content-Length.
export async function readBody(request, type, limit) {
  if (request.headers.get("Origin") !== new URL(request.url).origin ||
      request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== type ||
      !request.body || Number(request.headers.get("Content-Length")) > limit) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return text + decoder.decode();
    limit -= value.byteLength;
    if (limit < 0) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

const encode = value => new TextEncoder().encode(value);
export const digest = value => crypto.subtle.digest("SHA-256", encode(value));
export const hex = buffer => Array.from(new Uint8Array(buffer), n => n.toString(16).padStart(2, "0")).join("");

export function safeHandler(handler) {
  return async context => {
    try { return await handler(context); }
    catch {
      return new Response("Service temporarily unavailable. Try again in a minute.", {
        status: 503, headers: { ...headers, "Retry-After": "60" },
      });
    }
  };
}

export async function keyedDigest(secret, data) {
  const key = await crypto.subtle.importKey("raw", encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, encode(data)));
}

function network(ip) {
  if (!ip.includes(":")) return ip;
  const [left, right = ""] = ip.split("::");
  const start = left ? left.split(":") : [];
  const end = right ? right.split(":") : [];
  return [...start, ...Array(Math.max(0, 8 - start.length - end.length)).fill("0"), ...end]
    .slice(0, 4).map(part => parseInt(part, 16).toString(16)).join(":");
}

// Keep rate limiting separate from messages. The key changes every ten minutes.
export async function allowed(request, env, scope, max) {
  const expires = (Math.floor(Date.now() / 600000) + 1) * 600;
  const ip = request.headers.get("CF-Connecting-IP") || "local";
  const bucket = await keyedDigest(env.DEV_PASSWORD, [scope, expires, network(ip)].join("/"));
  const db = env.INSIGHTS;
  const [, result] = await db.batch([
    db.prepare("DELETE FROM request_limits WHERE expires <= unixepoch()"),
    db.prepare(`INSERT INTO request_limits VALUES (?, ?, 1)
      ON CONFLICT(bucket) DO UPDATE SET hits = hits + 1 WHERE hits < ?`).bind(bucket, expires, max),
  ]);
  return result.meta.changes === 1;
}
