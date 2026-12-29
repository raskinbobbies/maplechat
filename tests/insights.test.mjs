import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { buildSync } from "esbuild";
import { SignJWT, generateKeyPair, exportJWK } from "jose";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { initialize } from "../scripts/local-db.mjs";

const access = { ACCESS_ISSUER: "https://team.cloudflareaccess.com", ACCESS_AUD: "app", OWNER_EMAIL: "owner@example.org" };
const { publicKey, privateKey } = await generateKeyPair("RS256");
const jwk = { ...await exportJWK(publicKey), kid: "test", alg: "RS256" };
function assertion({ email = access.OWNER_EMAIL, issuer = access.ACCESS_ISSUER, audience = access.ACCESS_AUD, expires = "2m" } = {}) {
  return new SignJWT({ email }).setProtectedHeader({ alg: "RS256", kid: jwk.kid })
    .setIssuer(issuer).setAudience(audience).setSubject("user").setIssuedAt().setExpirationTime(expires).sign(privateKey);
}
const origin = "https://maplelounge.app";
const runtime = new Miniflare(convertV4MiniflareOptions({
  modules: [{ type: "ESModule", path: "router.js", contents: buildSync({ stdin: { resolveDir: process.cwd(), contents: `
    import { onRequest as dev } from "./functions/dev.js";
    import { onRequest as usage } from "./functions/api/usage.js";
    import { onRequest as feedback } from "./functions/api/feedback.js";
    export default { fetch(request, env) {
      const path = new URL(request.url).pathname;
      const route = path === "/dev" ? dev : path === "/api/usage" ? usage : feedback;
      if (path === "/disabled") env = {};
      if (request.headers.has("x-test-local")) env = { ...env, LOCAL_DEV: "1" };
      if (request.headers.has("x-test-no-key")) env = { ...env, RATE_LIMIT_SECRET: undefined };
      if (request.headers.has("x-test-down")) env = { ...env, INSIGHTS: {} };
      return route({request, env});
    }};
  ` }, bundle: true, write: false, format: "esm", target: "es2022" }).outputFiles[0].text }],
  d1Databases: { INSIGHTS: "INSIGHTS" },
  bindings: { ...access, RATE_LIMIT_SECRET: randomUUID() },
  outboundService(request) {
    assert.equal(request.url, access.ACCESS_ISSUER + "/cdn-cgi/access/certs");
    return Response.json({ keys: [jwk] });
  },
}));
let db;
before(async () => {
  db = await runtime.getD1Database("INSIGHTS");
  await initialize(db);
});
after(() => runtime.dispose());

function send(path, body, token = "", from = origin) {
  const type = path === "/dev" ? "application/x-www-form-urlencoded" :
    path === "/api/usage" ? "text/plain" : "application/json";
  return runtime.dispatchFetch(origin + path, {
    method: body === undefined ? "GET" : "POST", redirect: "manual", body,
    headers: { "Content-Type": type, Origin: from, "Cf-Access-Jwt-Assertion": token },
  });
}

test("usage accepts only known counters and aggregates without identifiers", async () => {
  assert.equal((await send("/api/usage", "load", "", "https://elsewhere.test")).status, 400);
  assert.equal((await send("/api/usage", "join:MyIGN")).status, 400);
  assert.equal((await send("/api/usage", "x".repeat(500))).status, 400);
  assert.equal((await send("/api/usage", "join")).status, 204);
  assert.equal((await send("/api/usage", "join")).status, 204);
  const row = await db.prepare("SELECT * FROM usage_daily").first();
  assert.deepEqual(row, { day: new Date().toISOString().slice(0, 10), event: "join", total: 2 });
  const token = await assertion();
  const dashboard = await send("/dev", undefined, token);
  assert.equal(dashboard.status, 200);
  assert.equal(dashboard.headers.get("Set-Cookie"), null);
  const html = await dashboard.text();
  assert.doesNotMatch(html, /password|Developer sign in/i);
  assert.match(html, /href="\/cdn-cgi\/access\/logout"/);
  assert.match(html, /Queue joins<\/span><b>2/);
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

test("private inbox escapes messages, rejects forged changes, supports triage and retention", async () => {
  assert.equal((await send("/api/feedback", JSON.stringify(report))).status, 201);
  assert.equal((await send("/dev", "password=wrong")).status, 404);
  const guest = await send("/dev");
  assert.equal(guest.status, 404);
  assert.match(guest.headers.get("cache-control"), /no-store/);
  assert.doesNotMatch(await guest.text(), /Please|Queue joins/);
  assert.equal((await send("/dev", "status=1&id=1")).status, 404);
  const token = await assertion();
  const view = async (search = "") => (await send("/dev" + search, undefined, token)).text();
  assert.match(await view(), /Please &lt;script&gt;hello\(\)&lt;\/script&gt; &amp; thanks/);
  assert.equal((await send("/dev", "status=1&id=1", token, "https://other.test")).status, 403);
  assert.equal((await send("/dev", "status=1&id=1", token)).status, 303);
  assert.doesNotMatch(await view(), /Please/);
  assert.match(await view("?box=resolved"), /Please/);
  await send("/dev", "status=0&id=1", token);
  assert.match(await view(), /Please/);
  await db.prepare("UPDATE feedback SET created=0").run();
  assert.doesNotMatch(await view(), /Please/);
});

test("feedback throttling does not affect dashboard access", async () => {
  await db.prepare("DELETE FROM request_limits").run();
  for (let i = 0; i < 5; i++) assert.equal((await send("/api/feedback", JSON.stringify(report))).status, 201);
  assert.equal((await send("/api/feedback", JSON.stringify(report))).status, 429);
  assert.equal((await send("/dev", undefined, await assertion())).status, 200);
});

test("dashboard requires signed owner identity on production and denies every alternate host", async () => {
  const signed = await assertion();
  for (const host of ["maplechat.pages.dev", "preview.maplechat.pages.dev", "localhost"]) {
    const response = await runtime.dispatchFetch("https://" + host + "/dev", {
      headers: { "Cf-Access-Jwt-Assertion": signed },
    });
    assert.equal(response.status, 404);
  }
  const spoof = await runtime.dispatchFetch(origin + "/dev", {
    headers: { "Cf-Access-Authenticated-User-Email": access.OWNER_EMAIL, Cookie: "__Host-ml-dev=" + "a".repeat(64) },
  });
  assert.equal(spoof.status, 404);
  for (const change of [{ audience: "other" }, { issuer: "https://other.cloudflareaccess.com" },
    { email: "other@example.org" }, { expires: "1 second ago" }]) {
    const invalid = await assertion(change);
    assert.equal((await send("/dev", undefined, invalid)).status, 404);
    assert.equal((await send("/dev", "status=1&id=1", invalid)).status, 404);
  }
});

test("local preview is explicit and cannot grant production access", async () => {
  const headers = { "x-test-local": "1" };
  assert.equal((await runtime.dispatchFetch(origin + "/dev", { headers })).status, 404);
  const local = await runtime.dispatchFetch("http://localhost/dev", { headers });
  assert.match(await local.text(), /Local preview/);
});

test("deletion requires confirmation for that specific report", async () => {
  await db.prepare("DELETE FROM request_limits").run();
  const token = await assertion();
  assert.equal((await send("/api/feedback", JSON.stringify(report))).status, 201);
  const row = await db.prepare("SELECT * FROM feedback ORDER BY id DESC LIMIT 1").first();
  const post = created => send("/dev", "delete=permanent&id=" + row.id + "&created=" + created, token);
  await post(row.created - 1);
  const find = () => db.prepare("SELECT 1 FROM feedback WHERE id = ?").bind(row.id).first();
  assert.ok(await find());
  assert.equal((await post(row.created)).status, 303);
  assert.equal(await find(), null);
});

test("the rate-limit key is only required by public writes", async () => {
  const headers = { "x-test-no-key": "1", "Cf-Access-Jwt-Assertion": await assertion() };
  assert.equal((await runtime.dispatchFetch(origin + "/dev", { headers })).status, 200);
  for (const path of ["/api/usage", "/api/feedback"]) {
    assert.equal((await runtime.dispatchFetch(origin + path, { method: "POST", headers })).status, 503);
  }
});

test("a failed database returns safe retry guidance", async () => {
  const headers = { "Cf-Access-Jwt-Assertion": await assertion(), "x-test-down": "1" };
  const down = await runtime.dispatchFetch(origin + "/dev", { headers });
  assert.equal(down.status, 503);
  assert.equal(down.headers.get("Retry-After"), "60");
  assert.doesNotMatch(await down.text(), /prepare|stack|SQL/i);
});
