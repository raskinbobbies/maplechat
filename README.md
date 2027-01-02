# MapleLounge

Manage live **MapleStory Classic** map queues, check buddy and guild time zones, and translate chat in 21 languages from one browser tab.

[Open MapleLounge](https://maplelounge.app)

Before adding or redrawing a grinding map preset, follow the [map redraw guide](docs/MAP_REDRAW_GUIDE.md).

In **Map Queues**, link your IGN through ClassicRank to start a private room. Share the room link or code with your party. **Your Queues** shows only active rooms opened or created in this browser. Pick one or more spots or choose **Any**. Change your preferences while waiting to keep your place. For a Discord room, use your personal **Open in Web** link to participate. Click the code to copy a link without your personal token.

MapleStory Classic only renders basic ASCII and Korean Hangul, so players type Chinese in toneless Hanyu Pinyin (`5=1 lai ge nai ma`), Vietnamese without diacritics, Hebrish, Arabizi, and romaji. This tool watches your game chat box via standard browser screen share (`getDisplayMedia`), translates 21 languages into your chosen language, and lets you compose replies back into MapleStory-safe ASCII or Hangul.

## Features

- **Manual** is the default when you share a window. The preview stays local with 0 API calls until you click **Scan Chat** or the preview.
- **Auto** scans once, then uses color-aware change detection to translate new player chat. Each scan uses API quota. **Switch to Manual** keeps the preview connected. If both the tab and overlay are hidden for five seconds, MapleLounge switches back to Manual. **Stop** ends sharing.
- **21 languages:** English, Chinese (Mainland Hanyu Pinyin + MapleStory slang), Vietnamese, Korean (Hangul), Indonesian, Malay, Tagalog, Japanese, Thai, Hebrew, Arabic, Turkish, Persian, Spanish, Portuguese, French, Italian, German, Dutch, Polish, and Russian (romanized).
- **My lang selector:** read incoming chat in your own language (with original text always shown above the translation, plus an optional **Also show English** toggle in Settings). Choose Simplified Chinese (简体中文) or Traditional Chinese (繁體中文) for reading. Chinese replies still use ASCII Pinyin.
- **Responsive Companion Desk** uses two columns on wide screens and stacks on narrower windows. Collapse the live preview on desktop to make more room for chat.
- **Screenshot** captures the full game window or accepts a pasted or uploaded image. Copy or save a full-resolution PNG with an optional translation strip stitched below. Everything stays local unless you click **Translate full screen**, which sends the entire image to the selected chat provider.
- **Seven chat box themes** include six original pixel art scenes and Classic Charcoal. Choose one beside **Clear** or in **Settings → General**. Your choice stays in this browser and the pop-out overlay stays plain.
- **Reply translator** turns your text into pasteable ASCII or Hangul. Keep pinned reply macros in a compact row and expand the history to copy any of your last 8 unpinned replies and up to 6 pinned replies.
- **World Clock & Friends** shows your local time in the live **Your Time** header. Open **Customize** to pick 1–10 clocks on the interactive world map. Its 30 zones include Canada Atlantic (Halifax), New Zealand, Eastern EU, Colombia / Peru, all six US time zones (Hawaii, Alaska, Pacific, Mountain, Central and Eastern), UTC (server time) and regions covering all 21 supported languages. Hover or focus a pin to see its full time zone name, cities, live time and offset from yours. Tap to toggle a clock and keep its details visible. Switch between **12h** and **24h**. The ten default clocks include **Canada**, which shows the live Pacific–Eastern time range. Choose **US (Any)** for the same range in the US.
  - Click **+** on a zone or **+ Friend** beside a chat sender to save their in-game name (IGN) by time zone. Their character stands above their name, and a green **Seen in chat** dot appears when MapleLounge spots them in chat. Hover or focus for a larger view, or click to open their Windia or Zenith profile on ClassicRank.
  - **Map** shows up to 30 avatars per region, with friends seen in chat first. Hover or focus a region to see its cities and live time below the map. Click for its roster. Drag friends from **Unsorted** onto a region, or choose **Place**. Click a region on the map, or select one from the dropdown and confirm with **Place**.
  - **Guild and Buddy List filters** appear above Map and List when assigned friends have tags. Pick a group to narrow both views and Buddy Search, or choose **All**. Unsorted keeps its own group selection.
  - **Export PNG** starts with the current group. Adjust the selection and copy or save a high-resolution World Map without changing the live filter or your saved friends.
  - Save up to **500 friends** in this browser’s `localStorage`. In **List**, each zone shows the first six friends. Choose **+N more** to expand it or **Show less** to collapse it.
  - **World Clock search** works even before you save a friend. Type a city, state, province or country to see its regional clock, or part of a friend's name to search collapsed lists and unpinned zones. **Escape** or **Clear** restores your saved view.
  - **Offline city lookup** also works in **Place**, **Add/Edit friend** and **Customize**. Try Seattle, Hong Kong or São Paulo. For places spanning multiple time zones, search by city for a more precise match. Cities such as Vancouver, Calgary, Winnipeg and Brisbane appear only when the available regional clock matches their local time.
  - **Import Buddies / Guild** opens a local preview of your shared window in Manual or Auto. If disconnected, click the preview to share your MapleStory window. Open Buddy (R) or Guild (G), then choose **Start scanning Buddy/Guild list**. The preview zooms in on the detected list beside captured players and tracks scrolling inside the list even on busy maps. Use **Full view** to see the whole window or **Re-detect** to locate the list again without losing captured names. Keep 1–2 names in common between pages. If a warning appears, scroll up slightly. Pause after each scroll until capture finishes, or use **Capture now** on busy maps. While scanning, automatic chat scans pause. You can still click **Scan Chat**. Import the whole list in one click without picking time zones. In **Unsorted**, assign friends individually or filter by Buddy group or Guild and move everyone in that group together.
  - The scanner sends the first frame to Gemini immediately. It sends the full window until it finds the list, then just the list with a small margin. It checks for motion locally and scans again when scrolling settles. Choose **Stop scanning** at any time. Scanning stops after 15 attempts or three consecutive pages with no new names once the queue is empty.
- **Floating overlay:** pop out the chat box into an always-on-top Document Picture-in-Picture window (Chrome, Edge, Brave).
- **Color-aware diffing:** skips yellow `[Notice]` and salmon system lines so API calls only fire when player chat changes.
- **Bring your own Gemini key.** The translator runs in your browser, stores your Google AI Studio key only in `localStorage`, and sends it directly to Google Gemini. If `gemini-3.5-flash-lite` is overloaded, MapleLounge automatically tries `gemini-3.1-flash-lite`.

## Safety & privacy

- Daily site counters track tool opens and successful web actions. The usage endpoint accepts only fixed event names. The feedback form sends the selected tool, category and message to a private inbox. See [usage and feedback](public/privacy.html#feedback) for retention and opt-out details.
- The translator runs in your browser. Map Queues uses the MapleLounge queue service for room state and ClassicRank lookups. Room visitors can see IGNs, timers and spot preferences. Web-room session tokens stay in `localStorage` for up to 24 hours so a new tab can recover your place. The app removes them when it detects that a room closed or disappeared. Validated Discord sign-in tokens stay in this tab’s `sessionStorage`. The linked character and recent rooms stay in `localStorage`.
- Uses standard browser screen capture (the same API as Discord screen share). It does not hook into, inject into, or read memory from the game client.
- Previewing your chat box is 100% local (0 requests). In **Manual**, click the preview or **Scan Chat** to translate. **Auto** also scans for new player chat. Scans send the chat crop and replies send the typed text. Both can include recent chat. Gemini requests go directly to Google. For Cloudflare Gemma, the Pages Function processes the content without saving it. Other providers receive content directly from the browser. Manual scans, screenshot translation and replies support provider selection. Auto and Buddy/Guild scans require Gemini.
- Your browser stores preferences, your last 8 unpinned replies and up to 6 pinned replies, saved friend IGNs and time zones, your Gemini API key and a separate eligibility confirmation in `localStorage`. Only the key goes in the `x-goog-api-key` header to `generativelanguage.googleapis.com`.
- Map Queues and Buddies & Guild request ClassicRank avatars. By default, World Clock loads each saved or previewed friend’s sprite from classicrank.com using their IGN and the selected world. Clock ticks and hover cards reuse the same image. Closing the importer clears unsaved previews. Turning off **Show ClassicRank avatars** in **World Clock → Customize** clears cached sprites and stops avatar requests. Clicking a friend still opens ClassicRank in a new tab with the IGN and world in the URL.
- Gemini features require age 18+ and paid service in the EEA, UK and Switzerland. Never submit personal, confidential or sensitive information to the free tier. Review [Google’s Gemini API terms](https://ai.google.dev/gemini-api/terms) before use.
- Optional IGN verification sends full window frames to MapleLounge for analysis with a server-managed key. Your Gemini key is never sent to MapleLounge. See the [Privacy Policy](public/privacy.html) for storage, retention and deletion and the [Terms](public/terms.html) for eligibility.

## Personal tools

- A room manager can choose **Manage → Save layout**, then select the layout under **New Queue → Map**. The browser keeps up to 20 named layouts with map, platform labels and pin coordinates. Players, channel, notes and credentials stay out of the layout.
- While waiting, choose **Alert when next** for a reminder when you are first for an eligible platform and the player expects to leave within 10 minutes. Keep the tab open. Alerts can be delayed in a suspended tab. An actual offer is still required.
- Under **Buddies & Guild → Backup & restore**, download a private JSON file or merge one into your list. Only names, tags and zone IDs are exported. Restore and live guild sync preview conflicts, keep personal assignments by default and support Undo. Identical names can belong to different people in different worlds.

## Local development

```bash
npm install
npm run dev
```

The dev script initializes local D1 storage. Open `/dev` on localhost to view the local dashboard. To test public feedback and usage writes, set `RATE_LIMIT_SECRET` in the ignored root `.dev.vars` to a random local value of at least 32 characters. Without it the write endpoints return 503.

Run syntax checks and tests, including the local Workers and D1 integration tests.

```bash
npm run check
npm test
```

## Translation providers and spend controls

**Settings → Translator & Key** lists all providers. Choosing one keeps requests on that service. Automatic tries Gemini, Cloudflare, Zhipu GLM-4.6V-Flash, DeepSeek Flash and Qwen 3.5 Flash in order. Missing keys are skipped. Paid fallback requires separate consent. Chinese provider credentials belong to each player and stay in tab memory. Requests go directly to fixed HTTPS endpoints. Never add personal keys to the deployment.

- Cloudflare is the only hosted route. Bind Workers AI as `AI`, the existing `INSIGHTS` database and `RATE_LIMIT_SECRET`, and set `CHAT_PROVIDERS=cloudflare`. Production also requires `CF_ACCOUNT_ID` and a server secret `CF_AI_ANALYTICS_TOKEN` with account analytics read access. Missing settings, database errors and failed usage checks disable hosted inference. Do not reuse a deployment or Wrangler OAuth token.
- Use a single production ledger per account. Leave Cloudflare off in previews. Local development on loopback can use `npm run dev -- --ai AI --binding CHAT_PROVIDERS=cloudflare` with one persistent local database. This consumes real Cloudflare usage.
- Each network gets 8 hosted attempts per ten-minute window. Daily UTC limits reserve 6,000 neurons for production including reported account usage and 3,000 for local testing. Before each call D1 holds 2,500 neurons for the full possible Gemma context and output. Settlement releases only verified unused capacity. Failures without usage data keep the hold. Requests stop early when the remaining amount cannot cover the next hold.
- The translator cannot cap unrelated account usage. Billing telemetry can lag. Recheck model pricing and context limits before changing models. A separate Workers Free account is the safest option if overage must be impossible.

## Deploy (Cloudflare Pages and Functions)

The main branch deploys via GitHub Actions. For a fresh Pages project, create a D1 database, apply [the schema](migrations/0001_insights.sql), bind it as `INSIGHTS` and set `RATE_LIMIT_SECRET` to a random production secret of at least 32 characters before deploying. Use separate resources for preview deployments. Keep secrets out of static assets and source control.

The dashboard verifies a signed Cloudflare Access token on every request. Access sessions last eight hours. Signing out ends the user’s Access sessions across this team’s applications. Usage totals are best-effort browser reports and exclude activity performed entirely in Discord. Each browser stores only a UTC date for the daily browser estimate.

## Disclaimer

Independent fan tool, not affiliated with or endorsed by Nexon.

### Developer access rollout

1. Create a [Cloudflare Access self-hosted application](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) covering `maplelounge.app/dev` and its subpaths. Keep the public tools, feedback and usage endpoints outside Access. Allow a single exact owner email, require the One-time PIN login method, and require [independent MFA](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/mfa-requirements/) for this app. Enable the [App Launcher](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/app-launcher/) for the same owner via email PIN so they can enroll their first MFA device. Remove overlapping bypass and broad allow rules.
2. Set Pages production secrets `OWNER_EMAIL`, `ACCESS_ISSUER` (the team URL, for example `https://your-team.cloudflareaccess.com` without a trailing slash) and `ACCESS_AUD` (the Access application audience). Never set `LOCAL_DEV` on Pages. Without the identity configuration, the production dashboard returns 404.
3. Before rollout, verify that an unauthenticated visit goes to Access and that a different identity is denied. Protect or retire existing deployment aliases with production D1 bindings. After rollout verify the owner can complete MFA, view the inbox and sign out. Check that direct dashboard requests on Pages aliases are blocked. Verify public feedback still works signed out.
4. The daily cleanup workflow uses the repository Cloudflare credentials and requires D1 Edit permission for the production account. Check the first run and configure failure notifications. The application also removes expired feedback on submission and inbox reads. The usage endpoint accepts up to 600 events per network per ten-minute window. Monitor D1 write volume and configure Cloudflare usage notifications for the account.
