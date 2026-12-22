export const GEMINI_MODEL = "gemini-3.5-flash-lite";
const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

export const USER_LANG_NAMES = {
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

export const ALLOWED_REPLY_LANGS = new Set([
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

export function buildSystemPrompt(targetLang = "EN", alsoEnglish = false) {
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

  const extraField = !isTargetEn && alsoEnglish ? `,\n      "englishTranslation": ""` : "";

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

export const REPLY_SYSTEM_PROMPT = `You translate a player's reply (written in ANY language) into the requested target language so they can paste it directly into MapleStory Classic in-game chat.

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

const ALLOWED_IMAGE_MIMES = new Set(["image/jpeg", "image/webp", "image/png"]);

function cleanBase64(dataUrlOrBase64) {
  if (typeof dataUrlOrBase64 !== "string") return { base64: "", mimeType: "" };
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

function normalizeFullWidthAscii(str) {
  return str
    .replace(/\u3000/g, " ")
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

export function sanitizeMaplePasteText(raw, targetLang) {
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

function isBadApiKeyResponse(status, json) {
  return (
    status === 401 ||
    status === 403 ||
    Boolean(json?.error?.details?.some((d) => d?.reason === "API_KEY_INVALID"))
  );
}

export async function verifyGeminiKey(rawKey, { signal } = {}) {
  const apiKey = typeof rawKey === "string" ? rawKey.trim() : "";
  if (!apiKey || apiKey.length > 200 || !/^[\x21-\x7E]+$/.test(apiKey)) {
    return { ok: false, status: 400, error: "Please paste a valid Gemini API key." };
  }

  const url = `${GEMINI_BASE}/${encodeURIComponent(GEMINI_MODEL)}`;
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: { "x-goog-api-key": apiKey },
      signal: signal || AbortSignal.timeout(15_000),
    });
    if (res.ok) {
      return { ok: true, status: 200, model: GEMINI_MODEL };
    }
    const errJson = await res.json().catch(() => null);
    const msg = errJson?.error?.message || `Key check failed (HTTP ${res.status})`;
    return { ok: false, status: 401, error: msg };
  } catch (err) {
    return { ok: false, status: 502, error: `Could not reach Google AI API: ${err.message}` };
  }
}

export async function translateChatImage({
  apiKey: rawKey,
  image,
  targetLang: rawTarget = "EN",
  alsoEnglish: rawAlsoEn = false,
  recentLines = [],
  signal,
}) {
  const apiKey = typeof rawKey === "string" ? rawKey.trim() : "";
  if (!apiKey) {
    return {
      ok: false,
      status: 401,
      code: "NO_API_KEY",
      error: "Please add your free Gemini API key in Settings → API Key & Guide.",
    };
  }

  const { base64, mimeType } = cleanBase64(image);
  if (!base64 || !mimeType || base64.length > 900_000) {
    return { ok: false, status: 400, error: "Image missing, unsupported type, or too large." };
  }

  const targetUpper = typeof rawTarget === "string" ? rawTarget.trim().toUpperCase() : "EN";
  const targetLang = USER_LANG_NAMES[targetUpper] ? targetUpper : "EN";
  const alsoEnglish = Boolean(rawAlsoEn) && targetLang !== "EN";

  const lines = Array.isArray(recentLines) ? recentLines.slice(-6) : [];
  const contextText =
    (lines.length > 0
      ? `Recent chat context:\n${lines.map((l) => `- ${String(l).slice(0, 180)}`).join("\n")}\n\n`
      : "") + "Read and translate all visible lines in this MapleStory Classic chat box image:";

  const url = `${GEMINI_BASE}/${encodeURIComponent(GEMINI_MODEL)}:generateContent`;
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
      thinkingConfig: { thinkingLevel: "minimal" },
    },
  };

  const geminiRes = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify(payload),
    signal: signal || AbortSignal.timeout(20_000),
  });

  const geminiJson = await geminiRes.json().catch(() => null);
  if (!geminiRes.ok) {
    if (isBadApiKeyResponse(geminiRes.status, geminiJson)) {
      return {
        ok: false,
        status: 401,
        code: "INVALID_KEY",
        error: "Your Gemini API key is invalid or was revoked. Update it in Settings → API Key & Guide.",
      };
    }
    const msg = geminiJson?.error?.message || `Gemini API returned HTTP ${geminiRes.status}`;
    const code = geminiRes.status === 429 ? "GEMINI_RATE_LIMITED" : "GEMINI_ERROR";
    return { ok: false, status: geminiRes.status === 429 ? 429 : 502, code, error: msg };
  }

  const candidate = geminiJson?.candidates?.[0];
  const blockReason = geminiJson?.promptFeedback?.blockReason;
  if (blockReason) {
    return {
      ok: false,
      status: 502,
      code: "BLOCKED",
      error: `Request blocked by Gemini safety filter (${blockReason})`,
    };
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
      return {
        ok: false,
        status: 502,
        code: "PARSE_ERROR",
        error: `Model returned unreadable JSON${reason}`,
      };
    }
  }

  const messages = Array.isArray(parsed?.messages) ? parsed.messages : [];
  return {
    ok: true,
    status: 200,
    model: GEMINI_MODEL,
    messages: messages
      .filter((m) => m && typeof m.original === "string" && m.original.trim().length > 0)
      .map((m) => {
        const translation = typeof m.translation === "string" ? m.translation.trim() : "";
        const isNotice = Boolean(m.isNotice);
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
  };
}

export async function translateReplyText({
  apiKey: rawKey,
  text: rawTextInput,
  targetLang: rawTarget,
  recentLines = [],
  signal,
}) {
  const apiKey = typeof rawKey === "string" ? rawKey.trim() : "";
  if (!apiKey) {
    return {
      ok: false,
      status: 401,
      code: "NO_API_KEY",
      error: "Please add your free Gemini API key in Settings → API Key & Guide.",
    };
  }

  const text = typeof rawTextInput === "string" ? rawTextInput.trim() : "";
  const targetLang = typeof rawTarget === "string" ? rawTarget.trim() : "";
  if (!text || text.length > 400) {
    return { ok: false, status: 400, error: "Reply text is required (max 400 characters)." };
  }
  if (!ALLOWED_REPLY_LANGS.has(targetLang)) {
    return { ok: false, status: 400, error: "Unsupported target language." };
  }

  const lines = Array.isArray(recentLines) ? recentLines.slice(-4) : [];
  const prompt =
    (lines.length > 0
      ? `Recent chat context:\n${lines.map((l) => `- ${String(l).slice(0, 160)}`).join("\n")}\n\n`
      : "") + `Target language: ${targetLang}\nPlayer's reply to translate: ${text}`;

  const url = `${GEMINI_BASE}/${encodeURIComponent(GEMINI_MODEL)}:generateContent`;
  const geminiRes = await fetch(url, {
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
        thinkingConfig: { thinkingLevel: "minimal" },
      },
    }),
    signal: signal || AbortSignal.timeout(20_000),
  });

  const geminiJson = await geminiRes.json().catch(() => null);
  if (!geminiRes.ok) {
    if (isBadApiKeyResponse(geminiRes.status, geminiJson)) {
      return {
        ok: false,
        status: 401,
        code: "INVALID_KEY",
        error: "Your Gemini API key is invalid or was revoked. Update it in Settings → API Key & Guide.",
      };
    }
    const msg = geminiJson?.error?.message || `Gemini API returned HTTP ${geminiRes.status}`;
    return { ok: false, status: geminiRes.status === 429 ? 429 : 502, error: msg };
  }

  const blockReason = geminiJson?.promptFeedback?.blockReason;
  if (blockReason) {
    return { ok: false, status: 502, error: `Reply blocked by Gemini safety filter (${blockReason})` };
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
      return { ok: false, status: 502, error: "Model returned unreadable JSON" };
    }
  }

  const rawPaste = typeof parsed?.pasteText === "string" ? parsed.pasteText.trim() : "";
  const sanitized = sanitizeMaplePasteText(rawPaste, targetLang);
  const nativeText = typeof parsed?.nativeText === "string" ? parsed.nativeText.trim().slice(0, 200) : "";
  if (!sanitized.ok) {
    return { ok: false, status: 502, error: sanitized.error };
  }

  return { ok: true, status: 200, pasteText: sanitized.text, nativeText, targetLang };
}
