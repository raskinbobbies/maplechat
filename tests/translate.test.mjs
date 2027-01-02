import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { initialize } from "../scripts/local-db.mjs";
import { reserveInference, settleInference } from "../server/inference-budget.js";
import { onRequest } from "../functions/api/translate.js";
import { translateChatImage, translateReplyText } from "../public/gemini.js";

const runtime = new Miniflare(convertV4MiniflareOptions({
  modules: true, script: "", d1Databases: { INSIGHTS: "INSIGHTS" },
}));
const env = { LOCAL_DEV: "1", RATE_LIMIT_SECRET: "x".repeat(32), CHAT_PROVIDERS: "cloudflare,deepseek,qwen" };
before(async () => {
  env.INSIGHTS = await runtime.getD1Database("INSIGHTS");
  await initialize(env.INSIGHTS);
});
beforeEach(async t => {
  const midday = new Date(Date.now() + 86400000);
  midday.setUTCHours(12, 0, 0, 0);
  t.mock.method(Date, "now", () => midday.getTime());
  await env.INSIGHTS.prepare("DELETE FROM request_limits").run();
});
after(() => runtime.dispose());

const origin = "http://127.0.0.1:8797";
const scan = { provider: "cloudflare", kind: "scan", image: "data:image/png;base64,AAAA", targetLang: "ZH" };
const reply = { kind: "reply", targetLang: "ZH-Pinyin", text: "any spots?" };
let network = 0;
function call(config, body, from = origin, ip = "192.0.2." + ++network) {
  const request = new Request(origin + "/api/translate", body && {
    method: "POST", headers: { origin: from, "Content-Type": "application/json", "CF-Connecting-IP": ip },
    body: JSON.stringify(body),
  });
  return onRequest({ request, env: config });
}
function completion(parsed) {
  return { usage: { neurons: 34.1 }, choices: [{ message: { content: JSON.stringify(parsed) }, finish_reason: "stop" }] };
}

test("only configured, explicitly enabled providers appear, without credentials", async () => {
  for (const [settings, providers] of [
    [env, []], [{ ...env, AI: {}, CHAT_PROVIDERS: "" }, []],
    [{ ...env, AI: {}, QWEN_API_KEY: "secret" }, ["cloudflare"]],
    [{ ...env, AI: {}, INSIGHTS: null }, []],
  ]) assert.deepEqual(await (await call(settings)).json(), { providers });
  assert.equal((await call(env, scan)).status, 503);
});

test("refuses remote images, foreign origins and invalid inputs before inference", async () => {
  const config = { ...env, AI: {} };
  for (const change of [{ image: "https://example.org" }, { image: scan.image + "A".repeat(900_030) },
    { targetLang: "__proto__" }, { recentLines: [{}] }, { kind: "messages" }, { ...reply, text: "x".repeat(401) }]) {
    assert.equal((await call(config, { ...scan, ...change })).status, 400);
  }
  assert.equal((await call(config, scan, "https://other.example")).status, 400);
});

test("hosted scans and replies never send the Gemini key or model overrides", async t => {
  const calls = [];
  const config = { ...env, AI: { async run(model, payload) {
    calls.push({ model, payload });
    return completion(calls.length === 1 ? { messages: [{ u: "Leaf", o: "any spots?", tr: "有位置吗？" }] }
      : { pasteText: "you wei ma", nativeText: "有位吗" });
  } } };
  t.mock.method(globalThis, "fetch", (url, options) => {
    assert.equal(url, "/api/translate");
    assert.doesNotMatch(JSON.stringify(options), /private-key/);
    return call(config, { ...JSON.parse(options.body), model: "untrusted", messages: [] });
  });
  const options = { apiKey: "private-key", provider: "cloudflare", recentLines: ["x".repeat(400)] };
  const result = await translateChatImage({ ...options, ...scan });
  assert.equal(result.messages[0].translation, "有位置吗？");
  assert.equal((await translateReplyText({ ...options, ...reply })).pasteText, "you wei ma");
  assert.equal(calls[0].model, "@cf/google/gemma-4-26b-a4b-it");
  assert.equal(calls[0].payload.chat_template_kwargs.enable_thinking, false);
  assert.equal(calls[0].payload.messages[1].content[1].image_url.url, scan.image);
  assert.equal(typeof calls[1].payload.messages[1].content, "string");
});

const providerKeys = { glm: "free", deepseek: "ds", qwen: "qw" };
test("Chinese models use only their own personal key, endpoint and image format", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push([url, options.headers.Authorization, JSON.parse(options.body)]);
    assert.equal(options.redirect, "error");
    return Response.json(completion({ messages: [] }));
  });
  for (const provider of Object.keys(providerKeys)) {
    const res = await translateChatImage({ ...scan, provider, apiKey: "gemini-only", providerKeys });
    assert.equal(res.status, 200);
    const server = await call({ ...env, DEEPSEEK_API_KEY: "old", QWEN_API_KEY: "old" }, { ...scan, provider });
    assert.equal(server.status, 503);
  }
  assert.deepEqual(calls.map(([url, key, body]) => [url, key, body.model]), [
    ["https://open.bigmodel.cn/api/paas/v4/chat/completions/", "Bearer free", "glm-4.6v-flash"],
    ["https://api.deepseek.com/chat/completions", "Bearer ds", "deepseek-flash"],
    ["https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions", "Bearer qw", "qwen3.5-flash"],
  ]);
  assert.equal(calls[0][2].thinking.type, "disabled");
  assert.equal(calls[1][2].thinking.type, "disabled");
  assert.equal(calls[2][2].enable_thinking, false);
  for (const [, , data] of calls) assert.equal(data.messages[1].content[1].image_url.url, scan.image);
});

test("priority tries Gemini then Cloudflare then GLM, with separate consent for paid access", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const data = JSON.parse(options.body);
    if (url.startsWith("https://generativelanguage.")) {
      calls.push("gemini");
      assert.equal(options.headers["x-goog-api-key"], "test-gemini");
    } else if (url === "/api/translate") {
      calls.push("cloudflare");
      assert.equal(options.headers.Authorization, undefined);
      assert.equal(data.providerKeys, undefined);
      assert.equal(data.apiKey, undefined);
      return Response.json({ ok: false, status: 429 }, { status: 429 });
    } else calls.push(data.model);
    if (data.model === "qwen3.5-flash") return Response.json(completion({ pasteText: "you wei ma" }));
    return Response.json({}, { status: 429 });
  });
  const input = { ...reply, apiKey: "test-gemini", provider: "priority", providerKeys };
  assert.equal((await translateReplyText(input)).status, 429);
  assert.deepEqual(calls, ["gemini", "cloudflare", "glm-4.6v-flash"]);
  calls.length = 0;
  assert.equal((await translateReplyText({ ...input, allowPaid: true })).provider, "qwen");
  assert.deepEqual(calls, ["gemini", "cloudflare", "glm-4.6v-flash", "deepseek-flash", "qwen3.5-flash"]);
  calls.length = 0;
  assert.equal((await translateReplyText({ ...input, provider: "glm" })).status, 429);
  assert.deepEqual(calls, ["glm-4.6v-flash"]);
  assert.equal((await translateReplyText({ ...reply, provider: "deepseek" })).status, 401);
  assert.equal(calls.length, 1);
});

test("production fails closed on inaccessible analytics and respects account-wide usage", async t => {
  const settings = { ...env, CF_ACCOUNT_ID: "id", CF_AI_ANALYTICS_TOKEN: "private" };
  let neurons = 6501;
  t.mock.method(globalThis, "fetch", async url => {
    assert.equal(url, "https://api.cloudflare.com/client/v4/graphql");
    if (neurons === null) throw new Error();
    return Response.json({ data: { viewer: { accounts: [{ aiInferenceAdaptiveGroups: [{ sum: { totalNeurons: neurons } }] }] } } });
  });
  assert.equal(await reserveInference(settings, false), null);
  neurons = null;
  assert.equal(await reserveInference(settings, false), null);
  neurons = 0;
  const bucket = await reserveInference(settings, false);
  assert.ok(bucket);
  await settleInference(settings.INSIGHTS, bucket, { neurons: 5.1 });
  const row = await settings.INSIGHTS.prepare("SELECT hits FROM request_limits WHERE bucket = ?").bind(bucket).first();
  assert.equal(row.hits, 6);
  neurons = 3400;
  const slots = await Promise.all([reserveInference(settings, false), reserveInference(settings, false)]);
  assert.equal(slots.filter(Boolean).length, 1);
  await settleInference(settings.INSIGHTS, bucket, undefined);
  assert.equal(await reserveInference(settings, false), null);
});

test("uses the original w price without changing unrelated or multiple prices", async () => {
  const messages = [
    { o: "shou ilbi 150w", tr: "B> ilbi 150k" },
    { o: "chu 1,500w", tr: "卖1500万" },
    { o: "shou 12w or 2m", tr: "B> 12w or 2m" },
    { o: "cc w/ me", tr: "换线" },
  ];
  const result = await call({ ...env, AI: { run: () => completion({ messages }) } }, scan);
  assert.deepEqual((await result.json()).messages.map(m => m.translation),
    ["B> ilbi 150w (1,500,000)", "卖1,500w (15,000,000)", "B> 12w or 2m", "换线"]);
});

test("caps failed calls per network and reserves the last budget slot atomically", async () => {
  let runs = 0;
  const config = { ...env, AI: { async run() { runs++; return completion({ wrong: "private" }); } } };
  for (let n = 0; n < 9; n++) {
    const res = await call(config, scan, origin, "192.0.2.250");
    assert.equal(res.status, n < 8 ? 502 : 429);
    assert.doesNotMatch(await res.text(), /private/);
  }
  assert.equal(runs, 8);
  await env.INSIGHTS.prepare("UPDATE request_limits SET hits=500 WHERE bucket LIKE 'chat/neurons/%'").run();
  const results = await Promise.all([call(config, scan), call(config, scan)]);
  assert.deepEqual(results.map(r => r.status).sort(), [429, 502]);
  assert.equal(runs, 9);
});
