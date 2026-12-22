const USER_LANG_NAMES = {
  EN: "English",
  ZH: "Simplified Chinese (简体中文)",
  VI: "Vietnamese (Tiếng Việt with proper accents)",
  KO: "Korean (한국어 Hangul)",
  ID: "Indonesian (Bahasa Indonesia)",
  MS: "Malay (Bahasa Melayu)",
  TL: "Tagalog / Filipino",
  JA: "Japanese (日本語)",
  TH: "Thai (ภาษาไทย)",
  HE: "Hebrew (עברית)",
  AR: "Arabic (العربية)",
  TR: "Turkish (Türkçe)",
  FA: "Persian / Farsi (فارسی)",
  ES: "Spanish (Español)",
  PT: "Portuguese (Português)",
  FR: "French (Français)",
  IT: "Italian (Italiano)",
  DE: "German (Deutsch)",
  NL: "Dutch (Nederlands)",
  PL: "Polish (Polski)",
  RU: "Russian (Русский)",
};

const ALLOWED_REPLY_LANGS = new Set([
  "EN",
  "ZH-Pinyin",
  "VI",
  "KO",
  "ID",
  "MS",
  "TL",
  "JA",
  "TH",
  "HE",
  "AR",
  "TR",
  "FA",
  "ES",
  "PT",
  "FR",
  "IT",
  "DE",
  "NL",
  "PL",
  "RU",
]);

function buildSystemPrompt(targetLang = "EN", alsoEnglish = false) {
  const isTargetEn = targetLang === "EN";
  const targetLangName = USER_LANG_NAMES[targetLang] || "English";
  const step3Rule = isTargetEn
    ? `3. Detect the language of each message and translate EVERY non-English message into concise, natural English in the "translation" field (leave "translation": "" ONLY when isEnglish=true).`
    : `3. Detect the language of each message. The user reads in ${targetLangName}. Translate EVERY message that is NOT already in ${targetLangName} — INCLUDING English MapleStory chat (like "r> kpq", "cc pls", "lf hs", "s> ilbi", "ty", "brb") — into concise, natural ${targetLangName} in its normal readable native script in the "translation" field, and set isEnglish=false for every message you translate. Set isEnglish=true and "translation": "" ONLY if the message is already in ${targetLangName} or is a system notice.` +
      (alsoEnglish
        ? ` Also, for messages that are NEITHER English NOR ${targetLangName}, put the concise English translation in the "englishTranslation" field (otherwise "").`
        : "");

  const englishRule = isTargetEn
    ? `* Standalone English MapleStory chat (e.g. "ty", "brb", "cc pls", "r> kpq", "s> ilbi") MUST have isEnglish=true and translation="".`
    : `* Standalone English MapleStory chat (e.g. "ty", "brb", "cc pls", "r> kpq", "s> ilbi") has lang="EN" and MUST be translated into ${targetLangName} with isEnglish=false.`;

  const extraField =
    !isTargetEn && alsoEnglish
      ? `,\n      "englishTranslation": ""`
      : "";

  return `You are a real-time chat reader and translator for MapleStory Classic.
You will receive a cropped screenshot of the MapleStory Classic in-game chat box.

Your job:
1. Read EVERY visible chat message in order from top to bottom.
   - Multi-line wrapped messages belonging to a single timestamp/sender must be merged into ONE message.
   - If the very top visible row is a cut-off continuation fragment with no [HH:MM] timestamp, omit it.
   - Each message usually starts with a timestamp like [18:05] followed by "Sender : text", "Sender>> text" (whisper), "[Notice] text", or a system line.
2. Identify the text colour channel from the image:
   - "white": normal / All chat
   - "purple": party chat (pink-purple)
   - "guild": guild chat (lavender-purple)
   - "orange": buddy chat
   - "green": whispers
   - "salmon": system messages / party events (reddish-salmon)
   - "yellow": system notices ([Notice] ...)
${step3Rule} IMPORTANT:
   - MapleStory Classic only supports English/Latin letters and Korean Hangul, so players of other languages type in ASCII/romanized form.
   - **ENGLISH VS. PINYIN TIE-BREAK RULE (CRITICAL):**
     * Short ambiguous tokens like "gj" ("good job" vs gua ji AFK), "nb" ("noob" vs niubi OP), "ms" ("MapleStory/ping" vs mei shi), "dd" ("DPS" vs deng deng wait), "mm" ("Marksman" vs mei mei), "gg" ("GG" vs ge ge), "hs", "xx", "666" (literal number vs awesome), "555" (Thai haha vs CN crying), or "mai" (Vietnamese "tomorrow" vs CN buy/sell) MUST be treated as English (or their non-Chinese language) UNLESS surrounding words in the same line or recent chat from the same sender are Chinese Pinyin.
     ${englishRule}
   - **Mainland China Chinese in Hanyu Pinyin (HIGH PRIORITY):**
     * Expect tone-less Pinyin, glued words without spaces, typos, "v" for "ü" (e.g. "nv", "lv"), and letter-initial abbreviations.
     * **Possible Mainland meanings — ALWAYS decide from context, NEVER blindly override grammar or numbers:**
       - Trade direction: "shou" = buying (B>), **"chu" + item = selling (S>), whereas "wo chu" + price = "I offer [price]"**, **"mai" can mean EITHER 买 (buy) OR 卖 (sell)** — decide from context (e.g. buying potions vs asking selling price); if genuinely unclear, write "buy/sell?".
       - Meso units: "w" = 万 (10,000, e.g. "10w" = 100k, "150w" = 1.5m), "e"/"yi" = 亿 (100m). Never reinterpret numbers (like 4 vs 10, or level numbers) as slang!
       - Buffs & jobs (only in buff/party context): "hua"/"qi dao" = Holy Symbol (HS — NOT "de hua" = "if"), "huo" = Hyper Body (HB — NOT "huo" = goods/or), "mu shi" = Cleric, "ji si" = Priest, "zhu jiao" = Bishop, "nai ma" = Priest/Bishop/healer, "biao fei" = Assassin/Hermit, "dao fei" = Bandit/Chief Bandit, "long qi" = Dragon Knight, "fa shi"/"bing lei"/"huo du" = Mage/I&L/F&P, "zhan shi" = Warrior.
       - Items & gameplay: "quan tao" = Claw (NOT gloves "shou tao"), "juan"/"juan zhou" = scroll, "zy"/"zi you" = Free Market (FM), "xian" = channel ("1 xian" = Ch 1), "hx"/"huan xian" = CC, "qiang guai" = KS, "da zha"/"zha kun" = Zakum, "ceng"/"xi" = leech, "zhan tu"/"rang tu" = hold/give up map, "la ba" = smega, "ren qi" = fame, "jiao yi" = trade, "dai jia" = offer price (vs "dai" = carry / wear / wait).
       - Party & chat shorthand: "5=1"/"4=2" = have 5 need 1 (LF1M) / have 4 need 2 (LF2M), "q1"/"que 1" = LF1M, "zd"/"zu dui" = party, "kou 1" = type 1 if ready/in, "gj"/"gua ji" = AFK, "xswl" = LMAO, "bhys" = sorry/excuse me, "bzd" = idk, "ms"/"mei shi" = no worries, "ky"/"keyi" = ok/sure, "xx"/"3q" = thanks, "hh" = haha, "88" = bye, "dd" = wait, "g le" = died/GG, "666"/"nb" = nice/OP; translate insults ("sb", "lj", "gun", "tmd") clearly.
       - Regional dialects & Southern/Northern Pinyin quirks (only when context fits): flat/retroflex swaps (si/shi, zi/zhi, ci/chi — never turn "si le" = died into "shi"!), n/l swaps, f/h swaps, -n/-ng swaps, Northeastern ("gan ha", "za", "mei mao bing"), Sichuanese ("ba shi", "an yi"), Cantonese ("m goi", "lei hou", "yau mou"). Label Cantonese/Mandarin romanized Chinese as "ZH-Pinyin".
   - Other romanized/non-English languages:
     * Vietnamese WITHOUT diacritics/accents -> lang "VI"
     * Korean in Hangul OR romanized -> lang "KO"
     * Hebrew romanized ("Hebrish", e.g. "ma kore", "achi", "sababa", "toda", "yalla", "bo", "efshar pt", "khake rega", "ein beaya", "slicha") -> lang "HE"
     * Arabic romanized / Arabizi (Franco-Arabic using 2/3/5/6/7/8/9 for Arabic letters, e.g. "salam", "habibi", "kifak", "ta3ala", "momken pt", "shukran", "3adi", "7elo", "mashi") -> lang "AR"
     * Turkish without diacritics (e.g. "selam", "sa", "as", "knk", "gel", "bekle", "tsk", "eyw", "parti var mi") -> lang "TR"
     * Persian / Farsi romanized ("Finglish", e.g. "salam", "chetori", "mersi", "dadash", "bia", "sabr kon") -> lang "FA"
     * Indonesian ("ID"), Malay ("MS"), Tagalog ("TL"), Japanese Romaji ("JA"), Thai romanized ("TH"), Spanish ("ES"), Portuguese ("PT"), French ("FR"), Italian ("IT"), German ("DE"), Dutch ("NL"), Polish ("PL"), Russian romanized ("RU").
   - Preserve MapleStory slang naturally (cc, pq/kpq/lpq, fm, s>/b>/t>, lf>/r>/j>, hs, hb, mw, ks, smega, meso).
   - Mark system notices (like "[Notice] Beware of fraudulent messages...") with isNotice=true and isEnglish=true.

Return ONLY valid JSON matching this exact schema:
{
  "messages": [
    {
      "timestamp": "18:05",
      "sender": "raskinbobbi",
      "channel": "white",
      "original": "exact text read from image",
      "lang": "EN",
      "isEnglish": true,
      "isNotice": false,
      "translation": ""${extraField}
    }
  ]
}
If no readable chat lines are visible, return {"messages": []}.`;
}

const REPLY_SYSTEM_PROMPT = `You translate a player's reply (written in ANY language) into the requested target language so they can paste it directly into MapleStory Classic in-game chat.

CRITICAL CHARACTER-SET & LENGTH RULES FOR MAPLESTORY CLASSIC:
MapleStory Classic ONLY renders basic printable ASCII (0x20-0x7E) and Korean Hangul. It drops or garbles diacritics, Chinese Hanzi, Japanese Kana/Kanji, Thai, Hebrew, Arabic, and newlines.
For "pasteText" (MUST be a single line, <= 80 characters, preserve all item names, prices, quantities, and buy/sell direction):
- English ("EN"): natural casual MapleStory Classic English gamer phrasing (use normal Maple slang like PQ, FM, CC, HS, HB, B>, S>, LF1M, ty, brb where natural). Put empty string "" in "nativeText".
- Korean ("KO"): natural casual Korean in Hangul.
- Chinese ("ZH-Pinyin"): natural casual Mainland Mandarin in **space-separated, tone-less, PURE ASCII Hanyu Pinyin** (NEVER tone numbers like "ni3", NEVER diacritics, NEVER Hanzi; use "v" for "ü" like "nv", "lv").
  * Use Mainland MapleStory terms Mainland players understand: "hua" (HS), "huo" (HB), "huan xian" (CC), "zy" (FM), "shou" (buying), "chu [item]" (selling) / "wo chu [price]" (offering price — NEVER bare ambiguous "mai" for trade offers!), "juan" (scroll), "w" for 10,000 mesos (e.g. 150w for 1.5m), "zu wo" (party me), "deng xia" (wait a sec).
  * Put natural Simplified Chinese in "nativeText".
- Vietnamese ("VI"): natural casual Vietnamese in PURE ASCII WITHOUT diacritics/accents (e.g. "cam on ban", "cho minh 1 slot nhe"). Put accented Vietnamese in "nativeText".
- Hebrew ("HE"): natural casual Israeli Hebrew in PURE ASCII romanization ("Hebrish", e.g. "toda achi", "sababa", "khake rega", "efshar party"). Put Hebrew script in "nativeText".
- Arabic ("AR"): natural casual Arabic in PURE ASCII romanization / Arabizi (e.g. "shukran habibi", "yalla", "estanna shwaya", "momken party"). Put Arabic script in "nativeText".
- Turkish ("TR"): natural casual Turkish in PURE ASCII without diacritics (e.g. "eyw knk", "bekle geliyorum", "parti var mi"). Put standard Turkish in "nativeText".
- Persian ("FA"): natural casual Farsi in PURE ASCII Finglish (e.g. "mersi dadash", "sabr kon alan miam"). Put Persian script in "nativeText".
- Japanese ("JA"): natural casual Japanese in PURE ASCII Romaji.
- Thai ("TH"): natural casual Thai in PURE ASCII romanization.
- Indonesian ("ID"), Malay ("MS"), Tagalog ("TL"), Spanish ("ES"), Portuguese ("PT"), French ("FR"), Italian ("IT"), German ("DE"), Dutch ("NL"), Polish ("PL"), Russian romanized ("RU"), or other European/Latin languages: natural casual gamer phrasing in PURE ASCII (strip all accents/diacritics; use romanized Latin for Russian). Put standard accented/Cyrillic script in "nativeText" if different.

Return ONLY valid JSON:
{
  "pasteText": "exact single-line MapleStory-safe text to paste in game",
  "nativeText": "optional native script with accents/Simplified Chinese for reference, or empty string if identical"
}`;

// Simple best-effort per-isolate rate limiter (resets on isolate recycle)
const ipWindows = new Map();

function checkRateLimit(ip, maxRpm) {
  const now = Date.now();
  const windowMs = 60_000;
  let stamps = ipWindows.get(ip) || [];
  stamps = stamps.filter((t) => now - t < windowMs);
  if (stamps.length >= maxRpm) {
    ipWindows.set(ip, stamps);
    return false;
  }
  stamps.push(now);
  ipWindows.set(ip, stamps);
  if (ipWindows.size > 2000) {
    for (const [key, arr] of ipWindows) {
      if (arr.length === 0 || now - arr[arr.length - 1] >= windowMs) {
        ipWindows.delete(key);
      }
    }
  }
  return true;
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}

const ALLOWED_IMAGE_MIMES = new Set(["image/jpeg", "image/webp", "image/png"]);

function cleanBase64(dataUrlOrBase64) {
  if (typeof dataUrlOrBase64 !== "string") return { base64: "", mimeType: "image/jpeg" };
  const match = dataUrlOrBase64.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/);
  if (match) {
    const mimeType = match[1].toLowerCase();
    if (!ALLOWED_IMAGE_MIMES.has(mimeType)) return { base64: "", mimeType: "" };
    return { mimeType, base64: match[2].replace(/\s+/g, "") };
  }
  const stripped = dataUrlOrBase64.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/=]+$/.test(stripped)) return { base64: "", mimeType: "" };
  return { mimeType: "image/jpeg", base64: stripped };
}

async function parseJsonObject(request, maxBytes) {
  const lenHeader = Number(request.headers.get("Content-Length") || 0);
  if (lenHeader > maxBytes) {
    return { ok: false, response: jsonResponse({ error: "Request body too large." }, 413) };
  }
  let raw;
  try {
    raw = await request.text();
  } catch {
    return { ok: false, response: jsonResponse({ error: "Failed to read request body." }, 400) };
  }
  if (raw.length > maxBytes) {
    return { ok: false, response: jsonResponse({ error: "Request body too large." }, 413) };
  }
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return { ok: false, response: jsonResponse({ error: "Invalid JSON body." }, 400) };
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, response: jsonResponse({ error: "JSON body must be an object." }, 400) };
  }
  return { ok: true, body };
}

/**
 * Deterministically validates and normalizes MapleStory Classic's pasteable character set:
 * - Single-line (no CR/LF/tabs), NFKC full-width digits/letters/punctuation normalized
 * - Dashes mapped to "-", Chinese 万/萬 mapped to "w" (for non-Korean)
 * - For Korean ("KO"): printable ASCII + Hangul syllables/jamo (NFC)
 * - For ZH: ü -> v before stripping diacritics; for other Latin languages: strip diacritics only
 * - Returns { ok, text, error } so corrupted/unsupported-character or over-length output is rejected
 *   instead of silently mangling prices or item names.
 */
function normalizeFullWidthAscii(str) {
  return str
    .replace(/\u3000/g, " ")
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

function sanitizeMaplePasteText(raw, targetLang) {
  if (typeof raw !== "string") return { ok: false, text: "", error: "Empty reply" };
  const langUpper = String(targetLang).toUpperCase();
  const isKo = langUpper.startsWith("KO");
  const isZh = langUpper.startsWith("ZH");

  let s = raw
    .replace(/[\r\n\t\u00A0]+/g, " ")
    .replace(/[–—−\u2010-\u2012]/g, "-")
    .replace(/…/g, "...")
    .replace(/〜/g, "~")
    .replace(/[，、]/g, ", ")
    .replace(/[。]/g, ". ")
    .replace(/[！]/g, "!")
    .replace(/[？]/g, "?")
    .replace(/[：]/g, ":")
    .replace(/[；]/g, ";")
    .replace(/[“”„「」『』«»‹›]/g, '"')
    .replace(/[‘’‚]/g, "'");

  if (isKo) {
    // Keep Hangul syllables & Compatibility Jamo (ㅋㅋ, ㅠㅠ, ㄱㄱ) intact — never NFKC!
    s = normalizeFullWidthAscii(s).normalize("NFC");
    if (/[^\x20-\x7E\u3130-\u318F\uAC00-\uD7AF]/.test(s)) {
      return { ok: false, text: "", error: "Reply contained characters MapleStory cannot display." };
    }
  } else {
    s = s.normalize("NFKC").replace(/[¿¡]/g, "");
    if (isZh) {
      s = s
        .replace(/[万萬]/g, "w")
        .normalize("NFC")
        .replace(/[üǖǘǚǜ]/g, "v")
        .replace(/[ÜǕǗǙǛ]/g, "V");
    }
    s = s
      .replace(/[đ]/g, "d")
      .replace(/[Đ]/g, "D")
      .replace(/ß/g, "ss")
      .replace(/ł/g, "l")
      .replace(/Ł/g, "L")
      .replace(/ı/g, "i")
      .replace(/İ/g, "I")
      .replace(/œ/g, "oe")
      .replace(/Œ/g, "OE")
      .replace(/æ/g, "ae")
      .replace(/Æ/g, "AE")
      .replace(/[«»]/g, '"')
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");

    if (/[^\x20-\x7E]/.test(s)) {
      return { ok: false, text: "", error: "Reply contained non-ASCII characters MapleStory cannot display. Try again." };
    }
  }

  s = s.replace(/\s+/g, " ").trim();
  if (!s) return { ok: false, text: "", error: "Empty reply after sanitization" };
  if (s.length > 88) {
    return { ok: false, text: "", error: "Reply exceeded MapleStory chat length (88 chars); try a shorter message." };
  }
  return { ok: true, text: s };
}

async function handleVerifyKey(request, env) {
  const ip = request.headers.get("CF-Connecting-IP") || "local";
  if (!checkRateLimit(`verify:${ip}`, 10)) {
    return jsonResponse({ ok: false, error: "Too many key checks. Wait a minute and try again." }, 429);
  }

  const parsedBody = await parseJsonObject(request, 16_384);
  if (!parsedBody.ok) return parsedBody.response;
  const body = parsedBody.body;

  const apiKey = typeof body.customApiKey === "string" ? body.customApiKey.trim() : "";
  if (!apiKey || apiKey.length > 200 || !/^[\x21-\x7E]+$/.test(apiKey)) {
    return jsonResponse({ ok: false, error: "Please paste a valid Gemini API key." }, 400);
  }

  const model = env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}`;

  try {
    const res = await fetch(url, {
      method: "GET",
      headers: { "x-goog-api-key": apiKey },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) {
      return jsonResponse({ ok: true, model });
    }
    const errJson = await res.json().catch(() => null);
    const msg = errJson?.error?.message || `Key check failed (HTTP ${res.status})`;
    return jsonResponse({ ok: false, error: msg }, 401);
  } catch (err) {
    return jsonResponse({ ok: false, error: `Could not reach Google AI API: ${err.message}` }, 502);
  }
}

async function handleTranslate(request, env) {
  const parsedBody = await parseJsonObject(request, 1_400_000);
  if (!parsedBody.ok) return parsedBody.response;
  const body = parsedBody.body;

  const customKey = typeof body.customApiKey === "string" ? body.customApiKey.trim() : "";
  if (customKey && (customKey.length > 200 || !/^[\x21-\x7E]+$/.test(customKey))) {
    return jsonResponse({ error: "Invalid API key format." }, 400);
  }
  const apiKey = customKey || env.GEMINI_API_KEY || "";
  if (!apiKey) {
    return jsonResponse(
      {
        error: "Please add your own free Gemini API key in Settings → API Key & Guide.",
        code: "NO_API_KEY",
      },
      401
    );
  }

  const ip = request.headers.get("CF-Connecting-IP") || "local";
  const maxRpm = customKey ? 60 : Math.max(10, Number(env.MAX_RPM_PER_IP || 15));
  if (!checkRateLimit(`scan:${ip}`, maxRpm)) {
    return jsonResponse(
      {
        error: customKey
          ? "Too many requests per minute. Backing off briefly…"
          : "Shared key rate limit reached. Backing off—or add your own free Gemini key in Settings → API Key & Guide.",
        code: "RATE_LIMITED",
      },
      429
    );
  }

  const { base64, mimeType } = cleanBase64(body.image);
  if (!base64 || !mimeType || base64.length > 900_000) {
    return jsonResponse({ error: "Image missing, unsupported type, or too large (max ~650 KB)." }, 400);
  }

  const rawTarget = typeof body.targetLang === "string" ? body.targetLang.trim().toUpperCase() : "EN";
  const targetLang = USER_LANG_NAMES[rawTarget] ? rawTarget : "EN";
  const alsoEnglish = Boolean(body.alsoEnglish) && targetLang !== "EN";

  const recentLines = Array.isArray(body.recentLines) ? body.recentLines.slice(-6) : [];
  const contextText =
    (recentLines.length > 0
      ? `Recent chat context:\n${recentLines.map((l) => `- ${String(l).slice(0, 180)}`).join("\n")}\n\n`
      : "") + "Read and translate all visible lines in this MapleStory Classic chat box image:";

  const model = env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const payload = {
    system_instruction: {
      parts: [{ text: buildSystemPrompt(targetLang, alsoEnglish) }],
    },
    contents: [
      {
        role: "user",
        parts: [
          { text: contextText },
          {
            inline_data: {
              mime_type: mimeType,
              data: base64,
            },
          },
        ],
      },
    ],
    generationConfig: {
      temperature: 0,
      responseMimeType: "application/json",
      maxOutputTokens: 4096,
    },
  };

  let geminiRes;
  try {
    geminiRes = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    return jsonResponse({ error: `Failed to reach Gemini API: ${err.message}` }, 502);
  }

  const geminiJson = await geminiRes.json().catch(() => null);
  if (!geminiRes.ok) {
    const isBadKey =
      geminiRes.status === 401 ||
      geminiRes.status === 403 ||
      Boolean(geminiJson?.error?.details?.some((d) => d?.reason === "API_KEY_INVALID"));
    if (isBadKey) {
      return jsonResponse(
        {
          error: customKey
            ? "Your Gemini API key is invalid or was revoked. Update it in Settings → API Key & Guide."
            : "Shared Gemini key unavailable. Add your own free key in Settings → API Key & Guide.",
          code: customKey ? "INVALID_KEY" : "NO_API_KEY",
        },
        401
      );
    }
    if (!customKey && geminiRes.status === 429) {
      return jsonResponse(
        { error: "Shared Gemini key is busy. Add your own free key in Settings → API Key & Guide.", code: "GEMINI_RATE_LIMITED" },
        429
      );
    }
    const msg = geminiJson?.error?.message || `Gemini API returned HTTP ${geminiRes.status}`;
    const code = geminiRes.status === 429 ? "GEMINI_RATE_LIMITED" : "GEMINI_ERROR";
    return jsonResponse({ error: msg, code }, geminiRes.status === 429 ? 429 : 502);
  }

  const candidate = geminiJson?.candidates?.[0];
  const blockReason = geminiJson?.promptFeedback?.blockReason;
  if (blockReason) {
    return jsonResponse({ error: `Request blocked by Gemini safety filter (${blockReason})`, code: "BLOCKED" }, 502);
  }
  const rawText = candidate?.content?.parts?.[0]?.text || "";
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    const stripped = rawText.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
    try {
      parsed = JSON.parse(stripped);
    } catch {
      const reason = candidate?.finishReason === "MAX_TOKENS" ? " (truncated)" : "";
      return jsonResponse({ error: `Model returned unreadable JSON${reason}`, code: "PARSE_ERROR" }, 502);
    }
  }

  const messages = Array.isArray(parsed?.messages) ? parsed.messages : [];
  return jsonResponse({
    model,
    messages: messages
      .filter((m) => m && typeof m.original === "string" && m.original.trim().length > 0)
      .map((m) => {
        const translation = typeof m.translation === "string" ? m.translation.trim() : "";
        const isNotice = Boolean(m.isNotice);
        // When user reads in a non-English language and a translation was produced, never hide it behind isEnglish=true
        const isEnglish = targetLang !== "EN" && translation && !isNotice ? false : Boolean(m.isEnglish);
        return {
          timestamp: typeof m.timestamp === "string" ? m.timestamp.trim() : "",
          sender: typeof m.sender === "string" ? m.sender.trim() : "",
          channel: typeof m.channel === "string" ? m.channel.toLowerCase() : "white",
          original: m.original.trim(),
          lang: typeof m.lang === "string" ? m.lang.trim() : "EN",
          isEnglish,
          isNotice,
          translation,
          englishTranslation: typeof m.englishTranslation === "string" ? m.englishTranslation.trim() : "",
        };
      }),
  });
}

async function handleReply(request, env) {
  const parsedBody = await parseJsonObject(request, 16_384);
  if (!parsedBody.ok) return parsedBody.response;
  const body = parsedBody.body;

  const customKey = typeof body.customApiKey === "string" ? body.customApiKey.trim() : "";
  if (customKey && (customKey.length > 200 || !/^[\x21-\x7E]+$/.test(customKey))) {
    return jsonResponse({ error: "Invalid API key format." }, 400);
  }
  const apiKey = customKey || env.GEMINI_API_KEY || "";
  if (!apiKey) {
    return jsonResponse(
      {
        error: "Please add your own free Gemini API key in Settings → API Key & Guide.",
        code: "NO_API_KEY",
      },
      401
    );
  }

  const text = typeof body.text === "string" ? body.text.trim() : "";
  const targetLang = typeof body.targetLang === "string" ? body.targetLang.trim() : "";
  if (!text || text.length > 400) {
    return jsonResponse({ error: "Reply text is required (max 400 characters)." }, 400);
  }
  if (!ALLOWED_REPLY_LANGS.has(targetLang)) {
    return jsonResponse({ error: "Unsupported target language." }, 400);
  }

  const ip = request.headers.get("CF-Connecting-IP") || "local";
  const maxRpm = customKey ? 60 : 20;
  if (!checkRateLimit(`reply:${ip}`, maxRpm)) {
    return jsonResponse({ error: "Too many reply translations per minute. Please pause briefly.", code: "RATE_LIMITED" }, 429);
  }

  const recentLines = Array.isArray(body.recentLines) ? body.recentLines.slice(-4) : [];
  const prompt =
    (recentLines.length > 0
      ? `Recent chat context:\n${recentLines.map((l) => `- ${String(l).slice(0, 160)}`).join("\n")}\n\n`
      : "") + `Target language: ${targetLang}\nPlayer's reply to translate: ${text}`;

  const model = env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  let geminiRes;
  try {
    geminiRes = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: REPLY_SYSTEM_PROMPT }] },
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: "application/json",
          maxOutputTokens: 1024,
        },
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    return jsonResponse({ error: `Failed to reach Gemini API: ${err.message}` }, 502);
  }

  const geminiJson = await geminiRes.json().catch(() => null);
  if (!geminiRes.ok) {
    const isBadKey =
      geminiRes.status === 401 ||
      geminiRes.status === 403 ||
      Boolean(geminiJson?.error?.details?.some((d) => d?.reason === "API_KEY_INVALID"));
    if (isBadKey) {
      return jsonResponse(
        {
          error: customKey
            ? "Your Gemini API key is invalid or was revoked. Update it in Settings → API Key & Guide."
            : "Shared Gemini key unavailable. Add your own free key in Settings → API Key & Guide.",
          code: customKey ? "INVALID_KEY" : "NO_API_KEY",
        },
        401
      );
    }
    if (!customKey && geminiRes.status === 429) {
      return jsonResponse({ error: "Shared Gemini key is busy. Add your own free key in Settings." }, 429);
    }
    const msg = geminiJson?.error?.message || `Gemini API returned HTTP ${geminiRes.status}`;
    return jsonResponse({ error: msg }, geminiRes.status === 429 ? 429 : 502);
  }

  const blockReason = geminiJson?.promptFeedback?.blockReason;
  if (blockReason) {
    return jsonResponse({ error: `Reply blocked by Gemini safety filter (${blockReason})` }, 502);
  }
  const rawText = geminiJson?.candidates?.[0]?.content?.parts?.[0]?.text || "";
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    const stripped = rawText.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
    try {
      parsed = JSON.parse(stripped);
    } catch {
      return jsonResponse({ error: "Model returned unreadable JSON" }, 502);
    }
  }

  const rawPaste = typeof parsed?.pasteText === "string" ? parsed.pasteText.trim() : "";
  const sanitized = sanitizeMaplePasteText(rawPaste, targetLang);
  const nativeText = typeof parsed?.nativeText === "string" ? parsed.nativeText.trim().slice(0, 200) : "";
  if (!sanitized.ok) {
    return jsonResponse({ error: sanitized.error }, 502);
  }

  return jsonResponse({ pasteText: sanitized.text, nativeText, targetLang });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/health" && request.method === "GET") {
      return jsonResponse({
        ok: true,
        hasServerKey: Boolean(env.GEMINI_API_KEY),
        model: env.GEMINI_MODEL || "gemini-3.5-flash-lite",
      });
    }

    if (url.pathname === "/api/verify-key" && request.method === "POST") {
      return handleVerifyKey(request, env);
    }

    if (url.pathname === "/api/translate" && request.method === "POST") {
      return handleTranslate(request, env);
    }

    if (url.pathname === "/api/reply" && request.method === "POST") {
      return handleReply(request, env);
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response("Not Found", { status: 404 });
  },
};
