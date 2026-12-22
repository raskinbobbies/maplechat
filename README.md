# MC Chat Translator (MapleChat)

Real-time browser chat translator for **MapleStory Classic**.

Live site: **https://maplechat.pages.dev**

MapleStory Classic only renders basic ASCII and Korean Hangul, so players type Chinese in toneless Hanyu Pinyin (`5=1 lai ge nai ma`), Vietnamese without diacritics, Hebrish, Arabizi, and romaji. This tool watches your game chat box via standard browser screen share (`getDisplayMedia`), translates 21 languages into your chosen language, and lets you compose replies back into MapleStory-safe ASCII or Hangul.

## Features

- **21 languages:** English, Chinese (Mainland Hanyu Pinyin + MapleStory slang), Vietnamese, Korean (Hangul), Indonesian, Malay, Tagalog, Japanese, Thai, Hebrew, Arabic, Turkish, Persian, Spanish, Portuguese, French, Italian, German, Dutch, Polish, and Russian (romanized).
- **My lang selector:** read incoming chat in your own language (with original text always shown above the translation, plus an optional **Also show English** toggle in Settings).
- **Reply translator + history:** type in your language, get pasteable ASCII or Hangul, and keep your last 8 translated replies with one-click **Copy** buttons.
- **Floating overlay:** pop out the chat box into an always-on-top Document Picture-in-Picture window (Chrome, Edge, Brave).
- **Color-aware diffing:** skips yellow `[Notice]` and salmon system lines so API calls only fire when player chat changes.
- **Bring your own key (optional):** works with a shared Gemini key or your own free Google AI Studio key (`gemini-3.5-flash-lite`) stored only in your browser's `localStorage`.

## Safety & privacy

- Runs entirely in the browser with no download or executable.
- Uses standard browser screen capture (the same API as Discord screen share). It does not hook into, inject into, or read memory from the game client.
- Previewing your chat box is 100% local (0 translation requests). Chat scans run only when you click the preview or Scan Chat, or when Auto is on (which scans once and then watches for new player chat), sending the cropped chat-box image (WebP/JPEG) and recent chat lines over HTTPS through our Cloudflare proxy to Google's Gemini API. Independently, translating a reply sends your reply text and recent chat context to Google's Gemini API.
- MapleChat stores no screenshots, chat logs, or API keys on any server. Your preferences, last 8 translated replies, and optional personal Gemini API key stay in your browser's `localStorage` (personal keys are forwarded over HTTPS in the `x-goog-api-key` header to Google Gemini and never logged).
- Note: Google's free-tier Gemini API may use submitted prompts/images to improve Google products and allow human review — avoid scanning private or sensitive chat, and check [Google's Gemini API Terms](https://ai.google.dev/gemini-api/terms) for age and regional eligibility.

## Local development

```bash
npm install
cp .dev.vars.example .dev.vars   # add your GEMINI_API_KEY
npm run dev
```

Run syntax checks and the 21-language test suite:

```bash
npm run check
npm test
```

## Deploy (Cloudflare Pages)

```bash
npx wrangler pages deploy public --project-name maplechat --branch main
```

Set `GEMINI_API_KEY` as a secret on your Cloudflare Pages project if you want a shared default key.

## Disclaimer

Independent fan tool, not affiliated with or endorsed by Nexon.
