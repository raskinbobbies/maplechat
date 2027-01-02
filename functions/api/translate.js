import { allowed, configured, headers, readBody, safeHandler } from "../../server/insights.js";
import { ALLOWED_REPLY_LANGS, USER_LANG_NAMES, translateChatImage, translateReplyText } from "../../public/gemini.js";
import { modelInput, modelResult } from "../../public/translation.js";
import { reserveInference, settleInference } from "../../server/inference-budget.js";

const model = "@cf/google/gemma-4-26b-a4b-it";
const json = (data, status = 200) => Response.json(data, { status, headers });
const failure = (status, error) => ({ ok: false, status, error });

async function generate(env, reservation, targetLang, system, text, image) {
  try {
    const output = await env.AI.run(model, {
      ...modelInput(targetLang, system, text, image), chat_template_kwargs: { enable_thinking: false },
    });
    await settleInference(env.INSIGHTS, reservation, output?.usage);
    return modelResult(model, output, image);
  } catch {
    return failure(502, "Couldn’t read the translation. Try again or choose another provider.");
  }
}

function valid(body) {
  const { kind, recentLines = [], targetLang, image, text } = body;
  if (!Array.isArray(recentLines) || recentLines.length > 6 ||
      recentLines.some(l => typeof l !== "string" || l.length > 180)) return false;
  if (typeof targetLang !== "string") return false;
  if (kind === "reply") return ALLOWED_REPLY_LANGS.has(targetLang) &&
    typeof text === "string" && text.trim().length > 0 && text.length <= 400;
  return kind === "scan" && Object.hasOwn(USER_LANG_NAMES, targetLang) &&
    typeof image === "string" && image.length <= (body.fullScreen === true ? 4000030 : 900030) &&
    /^data:image\/(?:webp|jpeg|png);base64,[a-zA-Z0-9+/]+={0,2}$/.test(image);
}

export const onRequest = safeHandler(async ({ request, env }) => {
  const local = env.LOCAL_DEV === "1" && ["127.0.0.1", "localhost"].includes(new URL(request.url).hostname);
  const active = configured(env) && env.AI && (local || (env.CF_ACCOUNT_ID && env.CF_AI_ANALYTICS_TOKEN)) &&
    env.CHAT_PROVIDERS?.split(",").some(id => id.trim() === "cloudflare") ? ["cloudflare"] : [];
  if (request.method === "GET") return json({ providers: active });
  const error = (status, message) => json(failure(status, message), status);
  if (request.method !== "POST") return error(405, "Use POST.");
  let body;
  try { body = JSON.parse(await readBody(request, "application/json", 4010000)); }
  catch { return error(400, "Invalid translation request."); }
  if (!body || !valid(body)) return error(400, "Check the language, text or screenshot size.");
  const { provider, text, targetLang, recentLines, image } = body;
  if (!active.includes(provider)) return error(503, "Provider unavailable. Choose another in Settings.");
  if (!await allowed(request, env, "chat", 8)) return error(429, "Translation limit reached. Try again in 10 minutes.");
  const reservation = await reserveInference(env, local);
  if (!reservation) return error(429, "Cloudflare’s shared budget is full or unavailable. Try later or select another provider.");
  // Build the prompts here. Never forward arbitrary messages, URLs or model settings.
  const options = { targetLang, recentLines, generate: (...args) => generate(env, reservation, targetLang, ...args) };
  const result = body.kind === "reply"
    ? await translateReplyText({ ...options, text })
    : await translateChatImage({ ...options, image, fullScreen: body.fullScreen === true,
        alsoEnglish: body.alsoEnglish === true, includeNotices: body.includeNotices === true });
  return json(result, result.status);
});
