import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { buildSync } from "esbuild";
import { SignJWT, generateKeyPair } from "jose";
import { verifyOwner } from "../server/access.js";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { initialize } from "../scripts/local-db.mjs";

const password = randomUUID();
const origin = "https://localhost";
const runtime = new Miniflare(convertV4MiniflareOptions({
  modules: [{ type: "ESModule", path: "router.js", contents: buildSync({ stdin: { resolveDir: process.cwd(), contents: `
    import { onRequest as dev } from "./functions/dev.js";
    import { onRequest as usage } from "./functions/api/usage.js";
    import { onRequest as feedback } from "./functions/api/feedback.js";
    export default { fetch(request, env) {
      const path = new URL(request.url).pathname;
      const route = path === "/dev" ? dev : path === "/api/usage" ? usage : feedback;
      if (path === "/disabled") env = {};
      if (request.headers.has("x-test-rotated")) env = { ...env, DEV_PASSWORD: "rotated-" + env.DEV_PASSWORD };
      if (request.headers.has("x-test-down")) env = { ...env, INSIGHTS: {} };
      return route({request, env});
    }};
  ` }, bundle: true, write: false, format: "esm", target: "es2022" }).outputFiles[0].text }],
  d1Databases: { INSIGHTS: "INSIGHTS" },
  bindings: { DEV_PASSWORD: password, LOCAL_DEV: "1" },
}));
let db;
before(async () => {
  db = await runtime.getD1Database("INSIGHTS");
  await initialize(db);
});
after(() => runtime.dispose());

function send(path, body, cookie = "", from = origin) {
  const type = path === "/dev" ? "application/x-www-form-urlencoded" :
    path === "/api/usage" ? "text/plain" : "application/json";
  return runtime.dispatchFetch(origin + path, {
    method: body === undefined ? "GET" : "POST", redirect: "manual", body,
    headers: { "Content-Type": type, Origin: from, Cookie: cookie },
  });
}

async function signIn() {
  const response = await send("/dev", "password=" + password);
  assert.equal(response.status, 303);
  const cookie = response.headers.get("Set-Cookie");
  assert.match(cookie, /HttpOnly; Secure; SameSite=Strict/);
  return cookie.split(";")[0];
}

test("usage accepts only known counters and aggregates without identifiers", async () => {
  assert.equal((await send("/api/usage", "load", "", "https://elsewhere.test")).status, 400);
  assert.equal((await send("/api/usage", "join:MyIGN")).status, 400);
  assert.equal((await send("/api/usage", "x".repeat(500))).status, 400);
  assert.equal((await send("/api/usage", "join")).status, 204);
  assert.equal((await send("/api/usage", "join")).status, 204);
  const row = await db.prepare("SELECT * FROM usage_daily").first();
  assert.deepEqual(row, { day: new Date().toISOString().slice(0, 10), event: "join", total: 2 });
  const cookie = await signIn();
  const dashboard = await send("/dev", undefined, cookie);
  assert.match(await dashboard.text(), /Queue joins<\/span><b>2/);
});

const report = { tool: "chat", category: "idea", message: "Please <script>hello()</script> & thanks" };
test("feedback is write-only, bounded, same-origin and fails closed without configuration", async () => {
  assert.equal((await send("/disabled", JSON.stringify(report))).status, 503);
  assert.equal((await send("/api/feedback")).status, 405);
  assert.equal((await send("/api/feedback", JSON.stringify(report), "", "https://elsewhere.test")).status, 400);
  for (const changes of [{ message: "  " }, { message: "x".repeat(1501) }, { category: "constructor" },
    { tool: "other" }, { ign: "unwanted" }, { message: 1 }]) {
    assert.equal((await send("/api/feedback", JSON.stringify({ ...report, ...changes }))).status, 400);
  }
});

test("private inbox escapes messages, rejects forged changes, supports triage, sign-out and expiry", async () => {
  assert.equal((await send("/api/feedback", JSON.stringify(report))).status, 201);
  assert.equal((await send("/dev", "password=wrong")).status, 401);
  const guest = await send("/dev");
  assert.match(guest.headers.get("cache-control"), /no-store/);
  assert.doesNotMatch(await guest.text(), /Please|Queue joins/);
  assert.equal((await send("/dev", "status=1&id=1")).status, 401);
  const cookie = await signIn();
  const view = async (search = "") => (await send("/dev" + search, undefined, cookie)).text();
  assert.match(await view(), /Please &lt;script&gt;hello\(\)&lt;\/script&gt; &amp; thanks/);
  assert.equal((await send("/dev", "status=1&id=1", cookie, "https://other.test")).status, 403);
  assert.equal((await send("/dev", "status=1&id=1", cookie)).status, 303);
  assert.doesNotMatch(await view(), /Please/);
  assert.match(await view("?box=resolved"), /Please/);
  await send("/dev", "status=0&id=1", cookie);
  assert.match(await view(), /Please/);
  await db.prepare("UPDATE feedback SET created=0").run();
  assert.doesNotMatch(await view(), /Please/);
  assert.equal((await send("/dev", "logout=", cookie)).status, 303);
  assert.doesNotMatch(await view(), /Queue joins/);
  const expired = await signIn();
  await db.prepare("UPDATE dev_sessions SET expires=0").run();
  assert.doesNotMatch(await (await send("/dev", undefined, expired)).text(), /Queue joins/);
});

test("feedback is throttled independently from sign-ins", async () => {
  await db.prepare("DELETE FROM request_limits").run();
  for (let i = 0; i < 5; i++) assert.equal((await send("/api/feedback", JSON.stringify(report))).status, 201);
  assert.equal((await send("/api/feedback", JSON.stringify(report))).status, 429);
  await signIn();
});

test("dashboard requires signed owner identity on production and denies every alternate host", async () => {
  for (const host of ["maplelounge.app", "maplechat.pages.dev", "preview.maplechat.pages.dev"]) {
    const response = await runtime.dispatchFetch("https://" + host + "/dev", {
      headers: { "Cf-Access-Authenticated-User-Email": "owner@example.org" },
    });
    assert.equal(response.status, 404);
  }
  const env = { ACCESS_ISSUER: "https://team.cloudflareaccess.com", ACCESS_AUD: "app", OWNER_EMAIL: "owner@example.org" };
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const token = await new SignJWT({email: env.OWNER_EMAIL}).setProtectedHeader({alg:"RS256"})
    .setIssuer(env.ACCESS_ISSUER).setAudience("app").setSubject("user").setIssuedAt().setExpirationTime("2m").sign(privateKey);
  assert.equal(await verifyOwner(token, env, publicKey), true);
  for (const change of [{ACCESS_AUD:"other"}, {ACCESS_ISSUER:"https://other.cloudflareaccess.com"}, {OWNER_EMAIL:"other@example.org"}]) {
    assert.equal(await verifyOwner(token, {...env, ...change}, publicKey), false);
  }
});

test("deletion requires confirmation for that specific report", async () => {
  await db.prepare("DELETE FROM request_limits").run();
  const cookie = await signIn();
  const row = await db.prepare("SELECT * FROM feedback LIMIT 1").first();
  const post = created => send("/dev", "delete=permanent&id=" + row.id + "&created=" + created, cookie);
  await post(row.created - 1);
  const find = () => db.prepare("SELECT 1 FROM feedback WHERE id = ?").bind(row.id).first();
  assert.ok(await find());
  assert.equal((await post(row.created)).status, 303);
  assert.equal(await find(), null);
});

test("rotation invalidates a live session and a failed database returns safe retry guidance", async () => {
  await db.prepare("DELETE FROM request_limits").run();
  const Cookie = await signIn();
  const rotated = await runtime.dispatchFetch(origin + "/dev", { headers: { Cookie, "x-test-rotated": "1" } });
  assert.match(await rotated.text(), /Developer sign in/);
  const down = await runtime.dispatchFetch(origin + "/dev", { headers: { Cookie, "x-test-down": "1" } });
  assert.equal(down.status, 503);
  assert.equal(down.headers.get("Retry-After"), "60");
  assert.doesNotMatch(await down.text(), /prepare|stack|SQL/i);
});
