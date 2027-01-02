// Full-stack MapleQueue E2E: a real Party Leader and real Queuers in isolated browser contexts,
// against a local `wrangler dev` of maplequeue (real Worker, Durable Object and WebSockets).
// Nothing reaches production: state lives in a temp dir and ClassicRank is stubbed on both sides.
//
//   npm run test:e2e
//
// Optional env: MAPLEQUEUE_DIR, PLAYWRIGHT_MODULE, CHROME_PATH, HEADED=1.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const root = fileURLToPath(new URL("..", import.meta.url));
const publicDir = join(root, "public");
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

function findMapleQueue() {
  const candidates = [process.env.MAPLEQUEUE_DIR, "D:\\maplequeue", resolve(root, "../maplequeue")].filter(Boolean);
  const dir = candidates.find(path => existsSync(join(path, "wrangler.jsonc")));
  if (!dir) throw new Error(`maplequeue not found (tried ${candidates.join(", ")}). Set MAPLEQUEUE_DIR.`);
  if (!existsSync(join(dir, "node_modules/wrangler/bin/wrangler.js"))) throw new Error(`Run "npm ci" in ${dir} first.`);
  return dir;
}

function loadChromium() {
  const require = createRequire(import.meta.url);
  const candidates = [process.env.PLAYWRIGHT_MODULE, "playwright", "playwright-core",
    "C:/Users/Admin/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright"];
  for (const candidate of candidates.filter(Boolean)) {
    try { return require(candidate).chromium; } catch { /* Try the next location. */ }
  }
  throw new Error("Playwright not found. Set PLAYWRIGHT_MODULE to a playwright or playwright-core directory.");
}

async function launchChrome(chromium) {
  const executablePath = process.env.CHROME_PATH;
  try {
    // Our own signal handlers close the browser, then stop the Worker and delete its state.
    return await chromium.launch({ headless: !process.env.HEADED, handleSIGINT: false, handleSIGTERM: false,
      ...(executablePath ? { executablePath } : { channel: "chrome" }) });
  } catch (error) {
    throw new Error(`System Chrome could not start. Install Google Chrome or set CHROME_PATH.\n${error.message}`);
  }
}

const listen = server => new Promise((done, fail) => {
  server.once("error", fail);
  server.listen(0, "127.0.0.1", () => done(server.address().port));
});

async function freePort() {
  const server = createServer();
  const port = await listen(server);
  await new Promise(done => server.close(done));
  return port;
}

// Serves public/ with the production CSP, widened only for the local Worker.
function staticServer(workerPort) {
  const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".webp": "image/webp", ".png": "image/png",
    ".ico": "image/x-icon" };
  const csp = readFileSync(join(publicDir, "_headers"), "utf8").match(/Content-Security-Policy: (.+)/)[1]
    .replace("connect-src 'self'", `connect-src 'self' http://127.0.0.1:${workerPort} ws://127.0.0.1:${workerPort}`);
  return createServer(async (request, response) => {
    const path = decodeURIComponent(new URL(request.url, "http://local").pathname);
    const file = resolve(publicDir, `.${path === "/" ? "/index.html" : path}`);
    try {
      if (!file.startsWith(resolve(publicDir) + sep)) throw new Error("outside public/");
      const body = await readFile(file);
      response.writeHead(200, { "Content-Type": types[extname(file)] || "application/octet-stream",
        "Content-Security-Policy": csp });
      response.end(body);
    } catch {
      response.writeHead(404).end("Not found");
    }
  });
}

// The Worker looks characters up server-side, so a tiny wrapper entry stubs its outbound fetch too.
const workerEntry = source => `
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return realFetch(input, init);
  const match = url.hostname === "classicrank.com" && url.pathname.match(/^\\/api\\/v1\\/characters\\/([A-Za-z0-9]+)$/);
  if (match) return Response.json({ data: { name: match[1], world: url.searchParams.get("world"),
    level: 70, job: "Cleric", photo: "https://classicrank.com/photos/1.png" } });
  console.log("[e2e] blocked outbound " + url.origin + url.pathname);
  return new Response(null, { status: 503 });
};
export * from ${JSON.stringify(source)};
export { default } from ${JSON.stringify(source)};
`;

let worker, workerLog = "", stateDir, web, browser;
const blockedOutbound = [];

async function startWorker(dir, port) {
  stateDir = await mkdtemp(join(tmpdir(), "maplequeue-e2e-"));
  const entry = join(stateDir, "entry.ts");
  await writeFile(entry, workerEntry(join(dir, "src/index.ts").replaceAll("\\", "/")));
  const args = [join(dir, "node_modules/wrangler/bin/wrangler.js"), "dev", entry,
    "--config", join(dir, "wrangler.jsonc"), "--port", String(port), "--ip", "127.0.0.1",
    "--inspector-port", String(await freePort()), "--persist-to", join(stateDir, "state"),
    "--var", "DISCORD_BOT_TOKEN:e2e-test-token", "--var", `DISCORD_PUBLIC_KEY:${"0".repeat(64)}`,
    "--var", "DISCORD_APPLICATION_ID:123456789012345678"];
  // Miniflare's scratch dirs go in stateDir too, so removing it leaves nothing in the system temp dir.
  worker = spawn(process.execPath, args, { cwd: dir, stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32", env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false",
      TEMP: stateDir, TMP: stateDir, TMPDIR: stateDir } });
  for (const stream of [worker.stdout, worker.stderr]) {
    let partial = "";
    stream.setEncoding("utf8");
    stream.on("data", chunk => {
      workerLog = (workerLog + chunk).slice(-20000);
      const lines = (partial + chunk).split("\n");
      partial = lines.pop();
      blockedOutbound.push(...lines.filter(line => line.includes("[e2e] blocked outbound")));
    });
  }
  for (const end = Date.now() + 90000; Date.now() < end; await delay(250)) {
    if (worker?.exitCode !== null) break;
    const health = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) }).catch(() => null);
    if (health?.status === 200) return;
  }
  throw new Error(`wrangler dev did not become healthy:\n${workerLog}`);
}

// Synchronous so it also works from the process "exit" handler.
function killWorker() {
  const child = worker;
  if (!child?.pid) return;
  worker = null;
  if (process.platform !== "win32") {
    try { process.kill(-child.pid, "SIGKILL"); } catch { /* The whole group is already gone. */ }
  } else if (child.exitCode === null && child.signalCode === null) {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    // taskkill cannot walk a tree from an exited parent, but its orphans still record that parent's PID.
    spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command",
      `Get-CimInstance Win32_Process -Filter 'ParentProcessId=${child.pid}' | ` +
      "ForEach-Object { taskkill /pid $_.ProcessId /T /F }"], { stdio: "ignore", timeout: 15000 });
  }
}

// Windows releases workerd's file handles a moment after the process tree is killed.
async function removeState() {
  for (let attempt = 1; stateDir; attempt++) {
    try {
      rmSync(stateDir, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt === 60) throw error;
      await delay(250);
    }
  }
}

async function cleanup() {
  await browser?.close().catch(() => {});
  web?.closeAllConnections();
  web?.close();
  const running = worker?.exitCode === null && worker.signalCode === null;
  const exited = running && new Promise(done => worker.once("exit", done));
  killWorker();
  if (exited) await Promise.race([exited, delay(10000)]);
  await removeState();
}

process.on("exit", killWorker);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => cleanup().finally(() => process.exit(1)));

// Runs in every page before the app: isolated API override plus recordable alerts and Mini HUD.
function instrument(api) {
  localStorage.setItem("ml_queue_api_override", api);
  window.__notes = [];
  window.__chimes = 0;
  window.Notification = class {
    static permission = "default";
    static async requestPermission() { return (this.permission = "granted"); }
    constructor(title, options = {}) { window.__notes.push({ title, body: options.body }); }
    close() {}
  };
  const sink = () => ({ connect: next => next });
  window.AudioContext = class {
    state = "running";
    currentTime = 0;
    destination = sink();
    async resume() {}
    createGain() {
      const ramp = () => {};
      return { ...sink(), gain: { setValueAtTime: ramp, linearRampToValueAtTime: ramp, exponentialRampToValueAtTime: ramp } };
    }
    createOscillator() {
      const tone = { ...sink(), frequency: { value: 0 }, stop() {},
        start() { if (tone.frequency.value === 659) window.__chimes++; } };
      return tone;
    }
  };
  // Headless Chrome has no Picture-in-Picture window, so the real HUD renders into an iframe.
  Object.defineProperty(window, "documentPictureInPicture", { configurable: true, value: {
    async requestWindow() {
      const frame = document.createElement("iframe");
      frame.id = "e2e-pip";
      frame.width = "360";
      frame.height = "420";
      document.body.append(frame);
      const win = frame.contentWindow;
      win.close = () => { win.dispatchEvent(new win.Event("pagehide")); frame.remove(); };
      return win;
    },
  } });
}

const pageErrors = [];
const players = [];

async function openPlayer(label, origin, api, timezoneId = "UTC") {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId, locale: timezoneId === "UTC" ? "en-GB" : "en-US" });
  context.setDefaultTimeout(10000);
  await context.addInitScript(instrument, api);
  // Offline and deterministic: only the two local servers are reachable.
  await context.route(url => url.hostname !== "127.0.0.1", route => {
    const url = new URL(route.request().url());
    return url.hostname === "classicrank.com"
      ? route.fulfill({ contentType: "image/png", body: png })
      : route.abort();
  });
  const page = await context.newPage();
  page.on("pageerror", error => pageErrors.push(`${label}: ${error.message}`));
  page.on("console", message => {
    if (/Content Security Policy/i.test(message.text())) pageErrors.push(`${label}: ${message.text()}`);
  });
  players.push({ label, page });
  await page.goto(origin);
  return page;
}

async function eventually(message, read, expected = true, timeout = 10000) {
  let actual;
  for (const end = Date.now() + timeout; Date.now() < end; await delay(100)) {
    try { actual = await read(); } catch (error) { actual = error.message; }
    if (isDeepStrictEqual(actual, expected)) return;
  }
  assert.deepStrictEqual(actual, expected, message);
}

const shows = (locator, message) => eventually(message, () => locator.first().isVisible());
const gone = (locator, message) => eventually(message, () => locator.count(), 0);
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const dialog = page => page.locator("#queueDialog");
const confirm = page => dialog(page).locator("button[type=submit]").click();
const hud = page => page.frameLocator("#e2e-pip").locator(".queue-hud");
const quick = page => page.locator("#queueView .quick");
const spot = (page, index) => page.locator(`#queueSpot${index}`);
const groupActions = (page, index) => page.locator(`.spot-group.color-${index} > .spot-join-row`);
const manage = (page, index) => groupActions(page, index).locator("summary").click();
async function checkDeparture(page, index, duration) {
  const eta = spot(page, index).locator("[data-leaving]");
  await eventually("local departure and remaining duration", () => eta.evaluate((node, left) => {
    const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
    const expected = `Leaving ${clock.format(Number(node.dataset.leaving))}\n${left} left`;
    return node.textContent === expected ? true : node.textContent;
  }, duration));
}
const chimes = page => page.evaluate(() => window.__chimes);
const notes = page => page.evaluate(() => window.__notes);
const chimedSince = (page, before, message) => eventually(message, async () => (await chimes(page)) > before);
const notified = (page, body, message) =>
  eventually(message, async () => (await notes(page)).some(note => note.body === body));

// One string per spot: "Seated" or "?Offered", then "|Waiter" for each player in that spot's queue.
const roster = page => page.locator(".spot-group").evaluateAll(groups => groups.map(group => {
  const card = group.querySelector(".spot");
  const name = card.querySelector(".player strong")?.textContent || "";
  const waiting = [...group.querySelectorAll(".spot-queue .player strong")].map(node => node.textContent);
  return [card.classList.contains("pending") ? `?${name}` : name, ...waiting].join("|");
}));

async function expectRoster(pages, expected, message) {
  for (const page of pages) await eventually(message, () => roster(page), expected);
}

async function linkCharacter(page, ign) {
  await page.locator("#queueProfile").click();
  await dialog(page).getByPlaceholder("Character name").fill(ign);
  await button(dialog(page), "Link Character").click();
  await shows(dialog(page).locator(".character-row", { hasText: ign }), `${ign} was not linked`);
  await button(dialog(page), "Close").click();
}

const live = page => shows(page.locator('#queueConnection[aria-label="Live"]'), "WebSocket never went Live");

async function createRoom(page, mapName) {
  await page.locator(".preset", { hasText: mapName }).click();
  await button(dialog(page), "Create Queue").click();
  await shows(page.locator(".room-head h2", { hasText: mapName }), `${mapName} room did not open`);
  await live(page);
  return new URL(page.url()).hash.match(/^#queue\/(.+)$/)[1];
}

async function enterRoom(origin, api, label, ign, code, notify = false) {
  const page = await openPlayer(label, origin, api);
  await linkCharacter(page, ign);
  await page.goto(`${origin}/#queue/${code}`);
  await live(page);
  if (notify) {
    await button(quick(page), "🔔 Notify me").click();
    await shows(button(quick(page), "🔔 Alerts on"), "Alerts did not turn on");
  }
  return page;
}

async function joinQueue(page, choice) {
  if (choice) await button(quick(page), choice).click();
  await quick(page).locator("button.push").click();
  await shows(quick(page).locator(".train-btn"), "inline train time missing");
  await eventually("training-time dialog did not close", () => dialog(page).evaluate(node => !node.open));
}

async function openHud(page) {
  await button(page.locator(".room-head"), "Mini HUD").click();
  await shows(hud(page), "Mini HUD did not open");
}

let stepNumber = 0;
async function step(title, run) {
  const started = Date.now();
  process.stdout.write(`\n${++stepNumber}. ${title}\n`);
  await run(check => console.log(`   ✔ ${check}`));
  console.log(`   (${((Date.now() - started) / 1000).toFixed(1)}s)`);
}

async function journeys(origin, api) {
  let leader, q1, q2, q3, code;

  await step("Leader links an IGN and starts a Rotting Shaft II queue", async ok => {
    leader = await openPlayer("Leader", origin, api, "Asia/Singapore");
    await linkCharacter(leader, "E2ELeader");
    code = await createRoom(leader, "Rotting Shaft II");
    await expectRoster([leader], ["", "", "", ""], "new room should start with 4 open spots");
    for (const selector of [".roster .spot-monsters", ".minimap .zone .spot-monsters"]) {
      const rows = leader.locator(selector);
      assert.deepEqual(await rows.evaluateAll(nodes => nodes.map(n => n.getAttribute("aria-label").split(": ")[1])),
        ["Sporewood, Myewood, Fairy", "Myewood, Duskmander", "Duskmander", "Duskmander"]);
      await rows.locator("img").evaluateAll(images => Promise.all(images.map(img => img.decode())));
    }
    ok(`room ${code} is Live with 4 open spots`);
    assert.equal(await button(quick(leader), "Any").getAttribute("aria-pressed"), "false");
    assert.equal(await button(quick(leader), "Pick a spot").isDisabled(), true);
    await manage(leader, 0);
    await button(groupActions(leader, 0), "Seat myself").click();
    await expectRoster([leader], ["E2ELeader", "", "", ""], "Leader not seated");
    await openHud(leader);
    await button(quick(leader), "Leave spot").click();
    await confirm(leader);
    await expectRoster([leader], ["", "", "", ""], "Leader did not leave Top");
    await shows(leader.locator(".room-head summary", { hasText: "Manage" }), "Leader lost management");
    ok("Leader seated on Top, opened the Mini HUD, left Top and kept Leader controls");
    await leader.locator(".room-head summary").click();
    await button(leader.locator(".room-head"), "Save layout").click();
    await dialog(leader).locator("input").fill("Shaft group");
    await confirm(leader);
    await gone(dialog(leader).locator("form"), "Save layout did not finish");
    const stored = await leader.evaluate(() => JSON.parse(localStorage.ml_queue_layouts));
    assert.equal(stored[0].spots.length, 4);
    assert.deepEqual(Object.keys(stored[0].spots[0]).sort(), ["label", "x", "y"]);
    ok("Saved only the four platform labels and positions");
  });

  await step("Queuer1 joins by link, turns on alerts and queues for Top", async ok => {
    q1 = await enterRoom(origin, api, "Queuer1", "E2EQueuer1", code, true);
    const before = await chimes(leader);
    await q1.setViewportSize({ width: 390, height: 844 });
    await button(quick(q1), "Start time").click();
    await button(dialog(q1), "In 30m").click();
    await shows(q1.locator(".desk > .roster + .map-card"), "mobile tab order should reach roster before map");
    await spot(q1, 0).locator(".spot-monsters img").first().click();
    await shows(dialog(q1).getByText("Sporewood", { exact: true }), "monster names missing");
    await q1.keyboard.press("Escape");
    await expectRoster([leader, q1], ["", "", "", ""], "inspecting a monster joined the queue");
    await button(groupActions(q1, 0), "Join queue for Top").click();
    await shows(quick(q1).locator(".train-btn"), "inline time unavailable on mobile");
    assert.equal(await dialog(q1).isVisible(), false);
    await quick(q1).locator(".menu summary").click();
    await shows(quick(q1).locator(".next-alerts"), "early alert control missing");
    await q1.keyboard.press("Escape");
    await q1.setViewportSize({ width: 1320, height: 880 });
    await expectRoster([q1, leader], ["|E2EQueuer1", "", "", ""], "waiter missing from Top");
    await shows(spot(q1, 0).locator("..").locator(".rank", { hasText: "#1" }), "Queuer1 is not #1");
    ok("both browsers show E2EQueuer1 as #1 for Top over the live socket");
    const startPill = leader.locator(".wait .start-pill");
    await shows(startPill, "leader didn't receive the selected start time");
    const startAt = Number(await startPill.getAttribute("data-available-at"));
    assert.ok(Math.abs(startAt - Date.now() - 30 * 60000) < 60000);
    assert.equal(await q1.locator(".wait .start-pill").getAttribute("data-available-at"), String(startAt));
    assert.notEqual(await startPill.textContent(), await q1.locator(".wait .start-pill").textContent());
    await shows(leader.locator(".wait .time", { hasText: "waiting" }), "waiting duration label missing");
    const row = leader.locator(".wait").first();
    assert.equal(await row.evaluate(el => getComputedStyle(el).cursor), "grab");
    assert.equal(await row.locator(".grip").count(), 0);
    await gone(hud(leader).locator(".hud-fill"), "not-yet-ready player offered automatically");
    await button(quick(q1), "Start time").click();
    await button(dialog(q1), "Clear start time").click();
    await gone(startPill, "start time didn't clear on the leader's roster");
    await shows(hud(leader).locator(".hud-fill"), "clearing start time didn't restore eligibility");
    ok("Start time kept the player's place and delayed Offer Next until cleared");
    await shows(hud(leader).locator(".hud-row", { hasText: "Overall queue (1) · #1 E2EQueuer1 · Top" }), "Leader HUD queue row");
    await shows(hud(leader).locator(".hud-pulse"), "Leader HUD did not pulse");
    await shows(hud(leader).locator(".hud-waiter .hud-avatar img"), "queued player's HUD image hidden");
    await chimedSince(leader, before, "Leader did not chime on join");
    ok("Leader HUD shows the new waiter, pulses and chimes");
    await openHud(q1);
    await shows(hud(q1).locator(".hud-pill", { hasText: "#1 overall" }), "Queuer HUD rank");
    ok("Queuer1's Mini HUD shows #1 overall");
  });

  await step("Leader offers Top; Queuer1 is alerted and claims it", async ok => {
    const before = await chimes(q1);
    await button(leader, "Offer Top to E2EQueuer1").click();
    await expectRoster([q1, leader], ["?E2EQueuer1", "", "", ""], "offer missing");
    await chimedSince(q1, before, "Queuer1 did not chime");
    await notified(q1, "Claim your spot within 5 minutes.", "Queuer1 got no offer notification");
    ok("Queuer1 received the offer with a chime and a notification");
    await shows(button(quick(q1), "✓ Claim Spot"), "no Claim button");
    await shows(hud(q1).getByRole("button", { name: /^✓ Claim Top \(\dm \d+s\)$/ }), "no HUD Claim button");
    await shows(hud(q1).locator(".hud-pill", { hasText: "Your turn!" }), "HUD pill");
    ok("Claim Spot is offered in the room and in the Waiter Mini HUD");
    await button(quick(q1), "✓ Claim Spot").click();
    await expectRoster([q1, leader], ["E2EQueuer1", "", "", ""], "claim did not seat Queuer1");
    await gone(hud(q1).locator(".hud-claim"), "HUD claim row lingered");
    ok("both browsers show E2EQueuer1 seated on Top");
  });

  await step("Seated Queuer1 sets a 15m leave time", async ok => {
    const before = await chimes(leader);
    await button(spot(q1, 0), "Set leave time for Top").click();
    await button(dialog(q1), "15m").click();
    for (const page of [q1, leader]) {
      await checkDeparture(page, 0, "15m");
      await shows(spot(page, 0).locator(".time", { hasText: "seated" }), "seated duration missing");
    }
    assert.notEqual(await spot(leader, 0).locator(".eta").textContent(), await spot(q1, 0).locator(".eta").textContent());
    assert.equal(await spot(leader, 0).evaluate(el => getComputedStyle(el).cursor), "grab");
    assert.equal(await spot(leader, 0).locator(".grip").count(), 0);
    await shows(hud(leader).locator(".hud-soon .hud-avatar img"), "seated player's HUD image hidden");
    assert.ok(await spot(leader, 0).evaluate(el => {
      const roster = el.closest(".roster").cloneNode(false);
      roster.style.width = "555px";
      const group = el.closest(".spot-group").cloneNode(true);
      const spots = document.createElement("div");
      spots.className = "spots";
      spots.append(group);
      roster.append(spots);
      el.closest(".roster").after(roster);
      try {
        const pill = group.querySelector(".eta");
        pill.textContent = "Leaving 10:37 PM\n1h 06m left";
        group.querySelector(".seat-times .time").textContent = "21h 24m seated";
        return [555, 610, 780].every(width => {
          roster.style.width = width + "px";
          const player = group.querySelector(".seat-info .player").getBoundingClientRect();
          const box = pill.getBoundingClientRect();
          const join = group.querySelector(".spot-join-row").getBoundingClientRect();
          const duration = group.querySelector(".time").getBoundingClientRect();
          return box.left >= player.right && box.top < player.bottom && box.bottom > player.top &&
            duration.top >= player.bottom && group.scrollWidth <= group.clientWidth &&
            box.height >= 2 * parseFloat(getComputedStyle(pill).lineHeight) &&
            (width < 600 ? join.top >= box.bottom : join.left >= box.right && join.top < box.bottom);
        });
      } finally { roster.remove(); }
    }), "long seated duration displaced the two-line departure pill");
    for (const width of [320, 390, 720]) {
      await q1.setViewportSize({ width, height: 844 });
      assert.ok(await spot(q1, 0).evaluate(el => el.scrollWidth <= el.clientWidth), `seat overflow at ${width}px`);
    }
    await q1.setViewportSize({ width: 1320, height: 880 });
    ok("Singapore and UTC show the same remaining minutes and different local departures");
    await shows(hud(leader).locator(".hud-soon", { hasText: "1 · E2EQueuer1" }), "Leader HUD Leaving Soon");
    await chimedSince(leader, before, "Leader did not chime for Leaving Soon");
    await shows(hud(q1).locator(".hud-row", { hasText: "15m left" }), "Queuer HUD ETA");
    ok("Leader HUD flags Leaving Soon with a chime; Queuer1's HUD shows its countdown");
  });

  await step("Queuer2 claims from the HUD, then swap versus waitlist replace", async ok => {
    q2 = await enterRoom(origin, api, "Queuer2", "E2EQueuer2", code);
    await joinQueue(q2, "2 Upper");
    await expectRoster([leader], ["E2EQueuer1", "|E2EQueuer2", "", ""], "Queuer2 not waiting");
    await openHud(q2);
    await hud(leader).locator(".hud-fill").getByRole("button", { name: "Offer to E2EQueuer2" }).click();
    await hud(q2).getByRole("button", { name: /^✓ Claim Upper/ }).click();
    const seated = ["E2EQueuer1", "E2EQueuer2", "", ""];
    await expectRoster([leader, q1, q2], seated, "HUD offer/claim failed");
    ok("Leader HUD “Offer to E2EQueuer2” and Queuer HUD “✓ Claim” seated E2EQueuer2 on Upper");

    const topActions = groupActions(leader, 0);
    await topActions.locator("summary").press("Enter");
    await leader.keyboard.press("Tab");
    assert.equal(await topActions.locator("button:focus").innerText(), "Move or replace");
    await leader.keyboard.press("Enter");
    const moveDialog = dialog(leader);
    assert.equal(await moveDialog.locator("h2:focus").count(), 1);
    await leader.keyboard.press("Tab");
    assert.equal(await moveDialog.locator(".modal-close:focus-visible").count(), 1);
    const viewport = leader.viewportSize();
    await leader.setViewportSize({ width: 320, height: 568 });
    assert.ok(await moveDialog.evaluate(el => [el, el.querySelector("form")].every(
      node => node.scrollWidth <= node.clientWidth)), "Move dialog overflowed on a narrow phone");
    await leader.setViewportSize(viewport);
    await button(dialog(leader), "Swap with E2EQueuer2 on Upper").click();
    await expectRoster([leader, q1, q2], ["E2EQueuer2", "E2EQueuer1", "", ""], "swap failed");
    await checkDeparture(q1, 1, "15m");
    ok("Swap (click to move): the players traded platforms, neither was removed, the ETA followed");
    const topGroup = leader.locator(".spot-group.color-0");
    const strip = topGroup.locator(".spot-queue-drop");
    const joinRow = topGroup.locator(".spot-join-row");
    const beforeDrag = await topGroup.boundingBox();
    await spot(leader, 1).locator(".player strong").hover();
    await leader.mouse.down();
    await spot(leader, 0).hover();
    await shows(strip, "queue drop target missing");
    await strip.hover();
    await shows(topGroup.locator(".spot-queue-drop.over-spot-queue"), "queue target didn't highlight");
    assert.equal(await strip.textContent(), "Queue for Top · Keep Upper");
    assert.equal(await joinRow.isVisible(), false);
    assert.equal((await topGroup.boundingBox()).height, beforeDrag.height, "drag shifted the roster");
    await spot(leader, 0).hover();
    await leader.mouse.up();
    await shows(joinRow, "queue controls didn't return after drop");
    await expectRoster([leader, q1, q2], seated, "drag swap failed");
    ok("Swap (drag and drop) traded them back");

    q3 = await enterRoom(origin, api, "Queuer3", "E2EQueuer3", code, true);
    await joinQueue(q3, "2 Upper");
    await expectRoster([leader], ["E2EQueuer1", "E2EQueuer2|E2EQueuer3", "", ""], "Queuer3 not waiting");
    const waiter = leader.locator(".spot-group.color-1 .wait");
    await waiter.locator("summary").click();
    await button(waiter, "Move or reorder").click();
    const place = dialog(leader);
    await shows(button(place, "Queue for Upper"), "queue choices missing from Place");
    assert.equal(await place.locator(".move-target .spot-monsters").count(), 4);
    await button(place, "Seat now").click();
    await shows(button(place, "Seat E2EQueuer3 at Lower"), "open seat action missing");
    await button(place, "Replace E2EQueuer2 on Upper").click();
    await button(place, "Cancel").click();
    await expectRoster([leader], ["E2EQueuer1", "E2EQueuer2|E2EQueuer3", "", ""], "cancel changed a seat");
    await button(place, "Replace E2EQueuer2 on Upper").click();
    await confirm(leader);
    await expectRoster([leader, q1, q2, q3], ["E2EQueuer1", "E2EQueuer3", "", ""], "replace failed");
    await shows(button(quick(q2), "Queue for Upper"), "replaced player should be free to rejoin their pick");
    await notified(q3, "You've been moved into the party!", "Queuer3 got no seated notification");
    ok("Replace: E2EQueuer3 took Upper, E2EQueuer2 left the party (not waitlisted)");
  });

  await step("Leader tools: preference change, cancel offer, channel, note, add and remove player", async ok => {
    await joinQueue(q2, "Any");
    await expectRoster([leader], ["E2EQueuer1|E2EQueuer2", "E2EQueuer3|E2EQueuer2", "|E2EQueuer2", "|E2EQueuer2"],
      "an Any waiter should appear under every spot");
    await button(quick(q2), "3 Lower").click();
    await expectRoster([leader, q2], ["E2EQueuer1", "E2EQueuer3", "|E2EQueuer2", ""], "preference change");
    ok("Queuer2 joined as Any, then narrowed the preference to Lower");
    await button(leader, "Offer Lower to E2EQueuer2").click();
    await expectRoster([q2], ["E2EQueuer1", "E2EQueuer3", "?E2EQueuer2", ""], "offer missing");
    await button(leader, "Cancel Offer · E2EQueuer2").click();
    await confirm(leader);
    await expectRoster([leader, q2], ["E2EQueuer1", "E2EQueuer3", "", ""], "cancel offer");
    ok("Cancel Offer withdrew the Lower offer on both sides");

    await leader.locator(".room-head summary").click();
    await button(leader.locator(".room-head"), "Edit Channel").click();
    await dialog(leader).locator("input[type=number]").fill("7");
    await confirm(leader);
    for (const page of [leader, q1]) await shows(page.locator(".room-head .meta", { hasText: "Ch. 7 · Windia" }), "channel");
    ok("Edit Channel moved the room to Ch. 7 for everyone");
    const lower = leader.locator(".map-card .zone").filter({ has: leader.getByLabel("Spot 3 label", { exact: true }) });
    await button(lower, "Add note for Lower").click();
    await lower.locator(".spot-note input").fill("Rec. Lv 55+");
    await shows(lower.locator(".spot-monsters"), "note editor hid monster portraits");
    await lower.locator(".spot-note input").press("Enter");
    await shows(button(q1.locator(".map-card .zone"), "Rec. Lv 55+"), "note not visible to Queuer1");
    for (const page of [leader, q1]) await gone(page.locator(".roster .spot-note"), "note leaked into roster");
    ok("Spot note reached the queuer on the minimap only");

    await manage(leader, 0);
    await button(groupActions(leader, 0), "Queue player for Top").click();
    await dialog(leader).getByPlaceholder("Character name").fill("E2EGuest");
    await button(dialog(leader), "Look Up & Add").click();
    await button(leader, "Offer Top to E2EGuest").click();
    for (const page of [leader, q1]) {
      await shows(page.locator(".handoff .expires", { hasText: "No expiry" }), "manual guest offer has a timer");
      await shows(spot(page, 0).locator(".player", { hasText: "E2EQueuer1" }), "guest displaced the occupant early");
    }
    await button(leader, "Cancel Offer · E2EGuest").click();
    await confirm(leader);
    await gone(q1.locator(".handoff"), "guest offer did not clear");
    ok("Guest offer had no timer and cancellation kept the current player seated");

    await manage(leader, 3);
    await button(groupActions(leader, 3), "Queue player for Bot").click();
    await dialog(leader).getByPlaceholder("Character name").fill("E2EGuest");
    const duration = dialog(leader).getByLabel("Training duration (optional)");
    await duration.selectOption("90");
    const localStart = new Date(Date.now() + 45 * 60000).toLocaleTimeString("en-GB", {
      timeZone: "Asia/Singapore", hour: "2-digit", minute: "2-digit"
    });
    await dialog(leader).getByLabel("When can they start? (optional)").fill(localStart);
    await button(dialog(leader), "Look Up & Add").click();
    await expectRoster([leader, q1], ["E2EQueuer1", "E2EQueuer3", "", "|E2EGuest"], "guest not waiting");
    await shows(q1.locator(".wait .train-pill", { hasText: "~1h 30m" }), "guest duration missing");
    const guestStart = button(leader, "Start time for E2EGuest");
    await shows(guestStart, "guest start missing");
    assert.ok(Math.abs(Number(await guestStart.getAttribute("data-available-at")) - Date.now() - 45 * 60000) < 70000);
    const originalSize = leader.viewportSize();
    for (const width of [390, 320]) {
      await leader.setViewportSize({ width, height: 800 });
      assert.ok(await leader.locator(".pin-waiters").filter({ hasText: "E2EGuest" }).evaluate(el => {
        const tag = el.querySelector(".waiters-tag").getBoundingClientRect();
        const row = el.querySelector(".waiter-row").getBoundingClientRect();
        const map = el.closest(".minimap").getBoundingClientRect();
        return tag.bottom <= row.top && Math.abs(tag.left + tag.width / 2 - row.left - row.width / 2) < 1 &&
          row.bottom <= map.bottom;
      }), `queue heading or players misplaced at ${width}px`);
      assert.ok(await leader.locator(".wait").evaluate(el => el.scrollWidth <= el.clientWidth &&
        el.querySelector("strong").getClientRects().length === 1 &&
        el.querySelector("strong").offsetHeight <= el.querySelector(".avatar").offsetHeight),
      `guest details crowded the name at ${width}px`);
    }
    await leader.setViewportSize(originalSize);
    await guestStart.click();
    await button(dialog(leader), "Clear start time").click();
    await gone(q1.locator(".wait .start-pill"), "guest start didn't clear");
    await button(leader, "Training duration for E2EGuest").click();
    await button(dialog(leader), "~2h").click();
    await shows(q1.locator(".wait .train-pill", { hasText: "~2h" }), "edited guest duration missing");
    await button(leader, "Seat E2EGuest at Bot").click();
    await expectRoster([leader, q1], ["E2EQueuer1", "E2EQueuer3", "", "E2EGuest"], "guest not seated");
    await checkDeparture(q1, 3, "2h");
    ok("Queued guest's duration started at seating");
    await spot(leader, 0).locator(".player strong").click();
    await button(dialog(leader), "Replace E2EGuest on Bot").click();
    await expectRoster([leader, q1], ["E2EQueuer1", "E2EQueuer3", "", "E2EGuest"], "replacement before confirmation");
    await confirm(leader);
    await expectRoster([leader, q1], ["", "E2EQueuer3", "", "E2EQueuer1"], "seated replacement failed");
    await checkDeparture(q1, 3, "15m");
    await spot(leader, 3).locator(".player strong").click();
    await button(dialog(leader), "Move to Top").click();
    await expectRoster([leader, q1], ["E2EQueuer1", "E2EQueuer3", "", ""], "move back failed");
    ok("Seated replacement vacated Top, preserved the mover's ETA and synced across browsers");

    await button(groupActions(leader, 3), "Add player to Bot").click();
    await dialog(leader).getByPlaceholder("Character name").fill("E2EGuest");
    await duration.selectOption("custom");
    await dialog(leader).getByLabel("Custom duration").fill("13h");
    await button(dialog(leader), "Look Up & Add").click();
    await shows(dialog(leader).getByRole("alert").filter({ hasText: "1m to 12h" }), "invalid duration accepted");
    await dialog(leader).getByLabel("Custom duration").fill("45m");
    await button(dialog(leader), "Look Up & Add").click();
    await expectRoster([leader, q1], ["E2EQueuer1", "E2EQueuer3", "", "E2EGuest"], "guest not added");
    await checkDeparture(q1, 3, "45m");
    await spot(leader, 3).locator(".player strong").click();
    await button(dialog(leader), "Replace E2EGuest with a new player").click();
    await gone(dialog(leader).getByLabel("Add to"), "replacement should be locked to the original spot");
    await dialog(leader).getByPlaceholder("Character name").fill("FreshPlayer");
    await duration.selectOption("90");
    await button(dialog(leader), "Look Up & Replace").click();
    await expectRoster([leader, q1, q3], ["E2EQueuer1", "E2EQueuer3", "", "FreshPlayer"], "new IGN didn't replace E2EGuest");
    await checkDeparture(q1, 3, "1h 30m");
    ok("Move replaced the selected player with a new IGN on the same spot across three browsers");
    await manage(leader, 3);
    await button(groupActions(leader, 3), "Remove player · FreshPlayer").click();
    await confirm(leader);
    await expectRoster([leader, q1], ["E2EQueuer1", "E2EQueuer3", "", ""], "guest not removed");
    ok("Add Player seated a guest and Remove took them out");
  });

  await step("Private Manager Code in a second browser without a linked character", async ok => {
    const manager = await openPlayer("Manager", origin, api);
    // Simulate a browser that has not received the first Manager Code revision by socket.
    await manager.evaluate(() => { window.WebSocket = class { constructor() { throw new Error("Offline"); } }; });
    await manager.evaluate(value => { location.hash = "#queue/" + value; }, code);
    await shows(manager.locator("#queueConnection", { hasText: "checking every 12s" }), "HTTP fallback unavailable");
    const openCode = async () => {
      await leader.locator(".room-head summary").click();
      await button(leader, "Share Manager Code").click();
      return dialog(leader).getByLabel("Private code").inputValue();
    };
    const secret = await openCode();
    await button(dialog(leader), "Close").click();
    await manager.locator(".room-head summary").click();
    await button(manager, "Enter Manager Code").click();
    const field = dialog(manager).getByLabel("Manager Code", { exact: true });
    await field.fill(code);
    await confirm(manager);
    await shows(dialog(manager).getByText(/Invalid or expired/), "public room code accepted");
    await field.fill(secret);
    await confirm(manager);
    const controls = manager.locator(".room-head summary", { hasText: "Manager" });
    await shows(controls, "manager controls missing");
    await manager.reload();
    await live(manager);
    await controls.click();
    assert.doesNotMatch(await manager.locator(".room-head .menu .panel").innerText(), /false/);
    assert.equal(await button(manager, "Pass Leader").count(), 0);
    assert.equal(await button(manager, "Close Map").count(), 0);
    assert.equal(await button(manager, "Share Manager Code").count(), 0);
    await button(manager, "Edit Channel").click();
    await dialog(manager).locator("input[type=number]").fill("8");
    await confirm(manager);
    await shows(leader.locator(".room-head .meta", { hasText: "Ch. 8" }), "delegated edit failed");
    assert.equal(await openCode(), secret);
    await button(leader, "Replace code").click();
    await confirm(leader);
    await manager.locator(".room-head summary", { hasText: "More" }).click();
    await shows(button(manager, "Enter Manager Code"), "rotating code did not revoke other browser");
    await shows(dialog(leader).getByLabel("Private code"), "replacement code missing");
    assert.notEqual(await dialog(leader).getByLabel("Private code").inputValue(), secret);
    await button(dialog(leader), "Close").click();
    await button(manager, "Enter Manager Code").click();
    await field.fill(secret);
    await confirm(manager);
    await shows(dialog(manager).getByText(/Invalid or expired/), "old code still accepted");
    await button(dialog(manager), "Close").click();
    ok("Leader retained control, manager edited the room and lost access immediately on rotation");
  });

  await step("Leadership request: withdraw, request again, Leader keeps", async ok => {
    const banner = page => page.locator(".leader-claim");
    const request = async () => {
      await q1.locator(".room-head summary").click();
      await button(q1.locator(".room-head"), "Request Leadership (3 min)").click();
      await button(dialog(q1), "Request Leadership").click();
      await shows(banner(leader).filter({ hasText: "E2EQueuer1 requested Leadership" }), "Leader got no challenge");
      await shows(hud(leader).locator(".hud-keep", { hasText: "E2EQueuer1 wants to lead" }), "no HUD challenge");
      await shows(hud(leader).getByRole("button", { name: /^✋ Keep Leader \((\d+m(?: \d+s)?|\d+s)\)$/ }), "no HUD Keep Leader");
    };
    await request();
    await button(banner(q1), "Cancel request").click();
    for (const page of [leader, q1]) await gone(banner(page), "withdrawn request lingered");
    ok("request reached the Leader's banner and HUD; the requester withdrew it");
    await request();
    await button(banner(leader), "✋ Keep Leader").click();
    for (const page of [leader, q1]) {
      await gone(banner(page), "challenge did not clear");
      await shows(page.locator(".leader-bar .leader", { hasText: "Leader: E2ELeader" }), "Leader changed");
    }
    await gone(hud(leader).locator(".hud-keep"), "HUD challenge lingered");
    await q1.locator(".room-head summary").click();
    await shows(q1.getByRole("button", { name: /^Request in (\d+m(?: \d+s)?|\d+s)$/, disabled: true }), "no cooldown");
    await q1.keyboard.press("Escape");
    await gone(button(q1, "? Tour"), "Escape did not dismiss More");
    ok("“✋ Keep Leader” cleared it on both sides, Leader kept, requester on cooldown");
  });

  await step("Leave, lobby dismiss, and Close Map", async ok => {
    await button(quick(q1), "Leave").click();
    await confirm(q1);
    await expectRoster([leader, q1, q3], ["", "E2EQueuer3", "", ""], "leave failed");
    ok("Queuer1 left and vanished from every browser");

    await button(leader.locator(".room-head"), "Lobby").click();
    await leader.locator(`.listing[data-code="${code}"]`).click();
    await live(leader);
    await shows(leader.locator(".room-head summary", { hasText: "Manage" }), "Leader session not restored");
    ok("Leader reopened the room from Your Queues with management intact");

    await button(leader.locator(".room-head"), "Lobby").click();
    const presets = (await (await fetch(`${api}/api/web/presets`)).json()).presets;
    const tomb = await createRoom(leader, "Dilapidated Tomb");
    await leader.locator(".map-card .rename summary").click();
    const top = leader.locator(".map-card .spot-editor").first();
    await button(top, "Add note for Top").click();
    await top.locator(".spot-note input").fill("Tomb note");
    await top.locator(".spot-note input").press("Enter");
    await shows(button(top, "Edit note for Top: Tomb note"), "missing Tomb note");
    await gone(leader.locator(".roster .spot-note"), "Tomb note leaked into roster");
    await eventually("Tomb spots should match the Worker preset",
      () => leader.locator(".spot .kind").evaluateAll(nodes => nodes.map(node => node.lastChild.textContent)),
      presets.find(preset => preset.slug === "tomb").spots.map(item => item.label));
    await button(leader.locator(".room-head"), "Lobby").click();
    const listing = leader.locator(`.listing[data-code="${tomb}"]`);
    await shows(listing, "Tomb room not listed");
    await leader.locator(`[data-dismiss="${tomb}"]`).click();
    await gone(listing, "dismiss ✕ did not remove the room");
    await leader.reload();
    await shows(leader.locator(`.listing[data-code="${code}"]`), "other room should survive a reload");
    await gone(listing, "dismissed room came back");
    ok("Dilapidated Tomb room opened; lobby ✕ dismissed it for good, keeping the other room");

    await leader.locator(`.listing[data-code="${code}"]`).click();
    await live(leader);
    // Leaving the room closed the Leader's HUD; every browser needs one open for the check below to mean anything.
    await openHud(leader);
    await openHud(q3);
    const everyone = [leader, q1, q2, q3];
    for (const page of everyone) await eventually("Mini HUD not open", () => page.locator("#e2e-pip").count(), 1);
    await leader.locator(".room-head summary").click();
    await button(leader.locator(".room-head"), "Close Map").click();
    await confirm(leader);
    for (const page of everyone) {
      await shows(page.locator(".panel", { hasText: "Rotting Shaft II · Queue closed" }), "room not closed");
      await gone(page.locator("#e2e-pip"), "Mini HUD stayed open");
    }
    ok("Close Map: all four browsers show the closed state and their open HUDs closed");
  });

  await step("Map History follows the viewer's time zone on desktop and mobile", async ok => {
    const panel = page => page.locator(".map-history");
    const range = page => panel(page).locator(".history-range").first().textContent();
    assert.match(await panel(leader).locator(".history-zone").textContent(), /Singapore \(UTC\+8\)/);
    assert.match(await panel(q1).locator(".history-zone").textContent(), /· UTC(?:\+0)?$/);
    assert.notEqual(await range(leader), await range(q1));
    assert.deepEqual(await panel(leader).locator(".history-duration").allTextContents(),
      await panel(q1).locator(".history-duration").allTextContents());
    assert.deepEqual(await panel(leader).getByRole("columnheader").allTextContents(),
      ["Player", "Platform", "Time range", "Duration", "Reason"]);
    const sticky = await panel(leader).locator(".history-list").evaluate(list => {
      list.scrollTop = list.scrollHeight;
      return list.scrollTop > 0 && Math.abs(list.querySelector("th").getBoundingClientRect().top -
        list.getBoundingClientRect().top) < 2;
    });
    assert.ok(sticky, "history header scrolled out of view");
    const original = await range(q1);
    for (const width of [720, 375, 320]) {
      await q1.setViewportSize({ width, height: 800 });
      assert.equal(await range(q1), original);
      assert.ok(await panel(q1).locator(".history-list").evaluate(list => list.scrollWidth <= list.clientWidth),
        `history overflows at ${width}px`);
    }
    ok("Singapore and UTC viewers see different clock times, identical durations, and no horizontal scrolling");
  });

  await step("Recover a closed board from the lobby", async ok => {
    await button(q1, "Back to lobby").click();
    const mobile = q1.locator("#recentClosedQueues .listing", { hasText: "Rotting Shaft II" });
    await shows(mobile, "member missing closed board");
    assert.ok(await mobile.evaluate(row => row.scrollWidth <= row.clientWidth), "closed row overflows on mobile");
    await mobile.click();
    await shows(q1.locator(".panel", { hasText: "Party leader or mod only" }), "missing recovery permissions");
    await gone(button(q1, "Reopen Map"), "member can reopen a board");
    await button(leader, "Back to lobby").click();
    const listing = leader.locator("#recentClosedQueues .listing", { hasText: "Rotting Shaft II" });
    await shows(listing.locator(".reopen-deadline", { hasText: "Reopen until" }), "missing local deadline");
    await leader.reload();
    await listing.click();
    await button(leader, "Reopen Map").click();
    await live(leader);
    await shows(leader.locator(".map-history"), "history lost on reopen");
    await button(leader.locator(".room-head"), "Lobby").click();
    await shows(leader.locator("#recentQueues .listing", { hasText: "Rotting Shaft II" }), "missing live listing");
    assert.equal(await listing.count(), 0);
    ok("The saved board survives a reload, keeps history and returns to Your Queues");
  });

  await step("Reuse a layout in a fresh queue, then recover from a socket outage", async ok => {
    await leader.goto(origin);
    await button(leader, "New Queue").click();
    await dialog(leader).locator("select").first().selectOption({ label: "Saved · Shaft group" });
    await dialog(leader).locator("input[type=number]").fill("8");
    await confirm(leader);
    await live(leader);
    await expectRoster([leader], ["", "", "", ""], "layout reused old players");
    await shows(leader.locator(".room-head .meta", { hasText: "Ch. 8" }), "channel was not set");
    ok("Reused saved platforms without occupants or channel");
    await leader.addInitScript(() => {
      window.realSocket = window.WebSocket;
      window.WebSocket = class { constructor() { throw new Error("Offline"); } };
    });
    await leader.reload();
    await shows(leader.locator("#queueConnection", { hasText: "checking every 12s" }), "HTTP fallback unavailable");
    await leader.evaluate(() => { window.WebSocket = window.realSocket; window.dispatchEvent(new Event("online")); });
    await live(leader);
    ok("Fallback and immediate reconnect succeeded");
  });

  await step("Mobile feedback, cross-tab clearing and buddy restore", async ok => {
    const page = await openPlayer("Mobile", origin, api);
    await page.setViewportSize({ width: 375, height: 800 });
    await page.addInitScript(() => Object.defineProperty(navigator, "mediaDevices", { value: {} }));
    await page.evaluate(() => {
      localStorage.mc_translator_clock_friends_v1 = JSON.stringify([{ name: "Leaf", zoneId: "jp", tag: "RL" }]);
      localStorage.mc_translator_api_key_v1 = "test-only";
      localStorage.mc_translator_reply_history_v1 = JSON.stringify([{ pasteText: "example", targetLang: "fr" }]);
    });
    await page.reload();
    await page.click("[data-tool=chat]");
    await shows(page.locator("#emptyImageBtn"), "no Image Translate shortcut");
    assert.equal(await page.isVisible("#emptyWatchBtn"), false);
    const second = await page.context().newPage();
    await second.goto(origin);
    await second.evaluate(() => {
      localStorage.removeItem("mc_translator_api_key_v1");
      localStorage.removeItem("mc_translator_reply_history_v1");
    });
    await page.waitForFunction(() => document.getElementById("clearKeyBtn").classList.contains("hidden")
      && !document.getElementById("replyHistoryList").childElementCount);
    await second.close();
    ok("Unsupported capture hidden, key and reply removals propagated");
    await page.click("#drawerBtn");
    await page.click('[data-dtab="apikey"]');
    for (const id of ["glm", "deepseek", "qwen"]) {
      await page.selectOption("#chatProvider", id);
      assert.equal(await page.locator("[data-personal-key]:visible").count(), 1);
      assert.equal(await page.locator(`[data-personal-key="${id}"] details[open] li`).count(), 4);
    }
    await page.fill("#key-qwen", "sk-example");
    await page.click('[data-personal-key="qwen"] button');
    assert.equal(await page.locator("#key-qwen").evaluate(input => input.validity.valid), false);
    await page.selectOption("#chatProvider", "priority");
    assert.equal(await page.locator("[data-personal-key] details[open]").count(), 0);
    assert.equal(await page.isChecked("#allowPaid"), false);
    await page.click("#providerDone");
    ok("Personal key guides and temporary Qwen token checks worked");
    await page.click("[data-tool=buddies]");
    await page.click("#buddyBackupBtn");
    const friends = [{ name: "Leaf", zoneId: "uk" }, { name: "Alice", zoneId: "jp" }];
    await page.locator("#restoreBuddies").setInputFiles({ name: "buddies.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ format: "maplelounge-buddies", version: 1, friends })) });
    await shows(page.locator("#backupInfo", { hasText: "1 conflicting" }), "missing conflict preview");
    await page.click("#backupApply");
    const list = () => page.evaluate(() => JSON.parse(localStorage.mc_translator_clock_friends_v1));
    assert.deepEqual(await list(), [{ name: "Leaf", zoneId: "jp", tag: "RL" }, friends[1]]);
    await page.click("#friendRestore");
    assert.equal((await list()).length, 1);
    ok("Personal assignment kept and Undo restored the list");
    await page.route("**/api/feedback", route => route.fulfill({ status: route.request().postData().includes("fail") ? 503 : 201 }));
    await page.click("#headerFeedback");
    await page.fill("#feedbackForm textarea", "fail");
    await page.click("#feedbackForm button");
    await page.waitForFunction(() => document.activeElement.name === "message");
    await page.fill("#feedbackForm textarea", "retry");
    await page.click("#feedbackForm button");
    await page.click("#feedbackAnother");
    assert.equal(await page.inputValue("#feedbackForm textarea"), "");
    await page.keyboard.press("Escape");
    await page.click("#openGuideBtn");
    await page.click("[data-section=guideChat]");
    assert.equal(await page.evaluate(() => document.activeElement.id), "guideChat");
    ok("Feedback retry, Send another and Guide jump succeeded");
  });

  await step("Footer links and local data controls", async ok => {
    const page = await openPlayer("Footer", origin, api);
    const footer = page.locator(".site-footer");
    await footer.getByRole("button", { name: "Quick Guide" }).click();
    await shows(page.locator("#guideModal"), "footer guide did not open");
    await page.keyboard.press("Escape");
    await footer.getByRole("button", { name: "Feedback" }).click();
    await shows(page.locator("#feedbackModal"), "footer feedback did not open");
    await page.keyboard.press("Escape");
    await footer.getByRole("link", { name: "Privacy Policy" }).click();
    await shows(page.getByRole("heading", { name: /Game safety/ }), "missing safety information");
    await page.getByRole("link", { name: "clear your data" }).click();
    await page.waitForURL("**#deletion");
    await page.goto(origin);
    await page.click("[data-tool=chat]");
    await page.click("#drawerBtn");
    await page.click("#settings-general");
    await page.evaluate(() => { localStorage.ml_reset_fixture = "keep until confirmed"; });
    await page.click("#clearLocalDataBtn");
    await page.click("#confirmChange [value=cancel]");
    assert.equal(await page.evaluate(() => localStorage.ml_reset_fixture), "keep until confirmed");
    await page.click("#clearLocalDataBtn");
    await Promise.all([page.waitForEvent("load"), page.click("#confirmChange [value=accept]")]);
    assert.equal(await page.evaluate(() => localStorage.getItem("ml_reset_fixture")), null);
    ok("Guide, feedback, game safety and both reset choices worked");
  });

  assert.deepStrictEqual(pageErrors, [], "browsers reported script or CSP errors");
  assert.deepStrictEqual(blockedOutbound, [], "the Worker attempted outbound requests");
}

const started = Date.now();
try {
  const chromium = loadChromium();
  const mapleQueue = findMapleQueue();
  const workerPort = await freePort();
  const api = `http://127.0.0.1:${workerPort}`;
  web = staticServer(workerPort);
  const origin = `http://127.0.0.1:${await listen(web)}`;
  console.log(`MapleQueue: ${mapleQueue} → ${api}\nMapleLounge: ${publicDir} → ${origin}`);
  await startWorker(mapleQueue, workerPort);
  browser = await launchChrome(chromium);
  await journeys(origin, api);
  console.log(`\nPASS: all ${stepNumber} journeys in ${((Date.now() - started) / 1000).toFixed(1)}s`);
} catch (error) {
  process.exitCode = 1;
  console.error(`\nFAIL: ${error.stack || error}`);
  if (pageErrors.length) console.error(`Browser errors:\n${pageErrors.join("\n")}`);
  if (players.length) {
    const shots = await mkdtemp(join(tmpdir(), "maplelounge-e2e-failure-"));
    for (const { label, page } of players) {
      await page.screenshot({ path: join(shots, `${label}.png`), fullPage: true }).catch(() => {});
    }
    console.error(`Screenshots: ${shots}\nWorker log tail:\n${workerLog.slice(-3000)}`);
  }
} finally {
  await cleanup();
}
