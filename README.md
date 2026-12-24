# MapleChat

Translate **MapleStory Classic** chat in real time, compose game-ready replies, and check the local time for friends around the world, all in your browser.

Live site: **https://maplechat.pages.dev**

MapleStory Classic only renders basic ASCII and Korean Hangul, so players type Chinese in toneless Hanyu Pinyin (`5=1 lai ge nai ma`), Vietnamese without diacritics, Hebrish, Arabizi, and romaji. This tool watches your game chat box via standard browser screen share (`getDisplayMedia`), translates 21 languages into your chosen language, and lets you compose replies back into MapleStory-safe ASCII or Hangul.

## Features

- **21 languages:** English, Chinese (Mainland Hanyu Pinyin + MapleStory slang), Vietnamese, Korean (Hangul), Indonesian, Malay, Tagalog, Japanese, Thai, Hebrew, Arabic, Turkish, Persian, Spanish, Portuguese, French, Italian, German, Dutch, Polish, and Russian (romanized).
- **My lang selector:** read incoming chat in your own language (with original text always shown above the translation, plus an optional **Also show English** toggle in Settings).
- **Responsive Companion Desk** uses two columns on wide screens and stacks on narrower windows. Collapse the live preview on desktop to make more room for chat.
- **Reply translator** turns your text into pasteable ASCII or Hangul. Keep pinned reply macros in a compact row and expand the history to copy any of your last 8 translated replies.
- **World Clock & Friends** shows your local time in the live **Your Time** header. The 14 clock options include UTC (server time) and regions covering all 21 supported languages. Use **Customize** to show up to 10 zones. Switch between **12h** and **24h**.
  - Click **+** on a zone or **+ Friend** beside a chat sender to save their in-game name (IGN) by time zone. A green **Seen in chat** dot appears automatically when MapleChat spots their name in chat. Click a saved name to open their Windia or Zenith profile on ClassicRank.
- **Floating overlay:** pop out the chat box into an always-on-top Document Picture-in-Picture window (Chrome, Edge, Brave).
- **Color-aware diffing:** skips yellow `[Notice]` and salmon system lines so API calls only fire when player chat changes.
- **Bring your own free key:** runs 100% client-side with your own free Google AI Studio key (`gemini-3.5-flash-lite`) stored only in your browser's `localStorage` and sent directly to Google Gemini.

## Safety & privacy

- Runs 100% in the browser as a static site — no download, no executable, and no backend proxy server.
- Uses standard browser screen capture (the same API as Discord screen share). It does not hook into, inject into, or read memory from the game client.
- Previewing your chat box is 100% local (0 requests). Chat scans run only when you click the preview or Scan Chat, or when Auto is on (which scans once and then watches for new player chat), sending the cropped chat-box image (WebP/JPEG) and recent chat lines directly from your browser over HTTPS to Google's Gemini API. Independently, translating a reply sends your reply text and recent chat context directly to Google's Gemini API.
- Your browser stores preferences, your last 8 translated replies, saved friend IGNs and time zones, and your Gemini API key in `localStorage`. Only the key goes in the `x-goog-api-key` header to `generativelanguage.googleapis.com`.
- The friend list stays in your browser. Clicking a saved name opens ClassicRank in a new tab with that IGN and the selected world in the URL. By default, hovering over a saved name or focusing it with the keyboard sends the IGN and world to classicrank.com to load the character sprite on demand. Turn off **Hover avatars** anytime in **World Clock → Customize**.
- Note: Google's free-tier Gemini API may use submitted prompts/images to improve Google products and allow human review — avoid scanning private or sensitive chat, and check [Google's Gemini API Terms](https://ai.google.dev/gemini-api/terms) for age and regional eligibility.

## Local development

```bash
npm install
npm run dev
```

Run syntax checks and the 21-language test suite:

```bash
npm run check
npm test
```

## Deploy (Cloudflare Pages — static site)

```bash
npm run deploy
```

## Disclaimer

Independent fan tool, not affiliated with or endorsed by Nexon.
