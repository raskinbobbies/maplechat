// Saved characters, Discord handoffs and ClassicRank whisper verification.
import { el, icon, span } from "./queue-schematics.js";

export const spriteKey = "mc_translator_classicrank_sprites_v1";
const profileKey = "ml_character";
const charactersKey = "ml_characters";
const maxCharacters = 8;
const passesKey = "ml_verified_tokens";
const worlds = ["Windia", "Zenith"];
export const validIgn = /^[A-Za-z0-9]{2,13}$/;
const characterKey = ({ ign, world }) => `${ign.toLowerCase()}:${world}`;
export const validPass = token => typeof token === "string" ? token.trim() || undefined : undefined;

export function json(value) {
  try { return JSON.parse(value); } catch { return null; }
}

function storedPass(character, stored) {
  return validPass(json(stored)?.[characterKey(character)]);
}

export function verifiedTokenFor(character, stored) {
  return storedPass(character, stored) || validPass(character.verifiedToken);
}

export function updatedPasses(stored, character, token) {
  const parsed = json(stored);
  const passes = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  const key = characterKey(character);
  const pass = validPass(token);
  if (pass) passes[key] = pass;
  else delete passes[key];
  return JSON.stringify(passes);
}

export function withVerification(character, token) {
  const { verified, verifiedToken, ...base } = character;
  const pass = validPass(token);
  return pass ? { ...base, verified: true, verifiedToken: pass } : base;
}

export function verificationState(token, status) {
  if (!status.verified) return "unverified";
  return validPass(token) && status.ownedByCaller ? "verified" : "locked";
}

export function badgeText(user) {
  return user?.verified === true ? "✓" : "";
}

export function savedCharacters(list, active) {
  const unique = new Map();
  for (const item of [...(Array.isArray(list) ? list : []), active]) {
    if (typeof item?.ign !== "string" || !validIgn.test(item.ign) || !worlds.includes(item.world)) continue;
    const { ign, world, photoUrl, job, level } = item;
    const saved = { ign, world, photoUrl, job, level };
    if (typeof item.guild?.name === "string" && item.guild.name.trim()) {
      saved.guild = { name: item.guild.name, emblem: item.guild.emblem };
    }
    unique.set(characterKey(item), saved);
  }
  return [...unique.values()];
}

export function codeExpiry(expiresAt, now = Date.now()) {
  const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  return seconds ? `Expires in ${Math.floor(seconds / 60)}m ${seconds % 60}s` : "Code expired";
}

function whisperExpiry({ expiresAt, expiresIn }) {
  if (Number.isFinite(expiresAt)) return expiresAt < 1e12 ? expiresAt * 1000 : expiresAt;
  const parsed = typeof expiresAt === "string" ? Date.parse(expiresAt) : NaN;
  if (Number.isFinite(parsed)) return parsed;
  const seconds = Number(expiresIn);
  return Number.isFinite(seconds) && seconds > 0 ? Date.now() + seconds * 1000 : NaN;
}

// The unverified payload is only a local capacity / notice hint. Trust only the server response.
function handoffHint(token) {
  const payload = /^mlh1\.([\w-]{1,4096})\.[\w-]+$/.exec(token)?.[1];
  if (!payload) return null;
  try {
    const { ign, w } = JSON.parse(atob(payload.replaceAll("-", "+").replaceAll("_", "/")));
    if (typeof ign === "string" && validIgn.test(ign) && worlds.includes(w)) return { ign, world: w };
  } catch { /* Let the service validate malformed tokens. */ }
  return null;
}

export function isGuildEmblemUrl(url) {
  return typeof url === "string" && !url.includes("..") && !url.includes("/.")
    && /^https:\/\/classicrank\.com\/assets\/guildmarks\/[A-Za-z0-9._@-]+(?:\/[A-Za-z0-9._@-]+)*\.png$/.test(url);
}

export function verifiedBadge(user, title = "Verified character") {
  const check = badgeText(user);
  if (!check) return null;
  const badge = span("verified-badge", check);
  badge.title = title;
  badge.setAttribute("role", "img");
  badge.setAttribute("aria-label", badge.title);
  return badge;
}

export function characterGuild(guild) {
  if (!guild?.name) return null;
  const label = span("character-guild");
  label.title = guild.name;
  if (isGuildEmblemUrl(guild.emblem)) {
    const image = el("img", "member-emblem");
    image.width = image.height = 16;
    image.alt = "";
    image.loading = "lazy";
    image.decoding = "async";
    image.onerror = () => image.remove();
    image.src = guild.emblem;
    label.append(image);
  }
  label.append(guild.name);
  return label;
}

export function characterName(item) {
  const head = span("character-head", el("strong", "", item.ign), verifiedBadge(item, "Verified"),
    item.world ? span("character-world", item.world) : null);
  const guild = characterGuild(item.guild);
  return span("character-name", head, guild ? el("small", "character-meta", guild) : null);
}

export function createProfileController({
  read, save, remove, request, notify, getRoom, profileChanged, onProfileSaved, renderListings,
  getModalSignal, modal, submit, button, field, input, select, byId, div,
}) {
  const savedPass = character => storedPass(character, read(passesKey));
  const tokenFor = (character, stored = read(passesKey)) => verifiedTokenFor(character, stored);

  function loadProfile() {
    const saved = json(read(profileKey));
    if (typeof saved?.ign !== "string" || !validIgn.test(saved.ign) || !worlds.includes(saved.world)) return null;
    return withVerification(saved, tokenFor(saved));
  }

  let profile = loadProfile();
  let characters = savedCharacters(json(read(charactersKey)), profile);
  // Older profiles may carry their only verification pass on the active character.
  if (profile?.verified && !savedPass(profile)) {
    save(passesKey, updatedPasses(read(passesKey), profile, profile.verifiedToken));
  }
  if (profile && JSON.stringify(characters) !== read(charactersKey)) save(charactersKey, JSON.stringify(characters));

  const activeCharacterKey = () => profile ? characterKey(profile) : null;
  const sameCredentials = previous => (previous ? characterKey(previous) : null) === activeCharacterKey() &&
    previous?.verifiedToken === profile?.verifiedToken;

  let playerId = read("ml_player_id");
  function getWebClientId() {
    playerId ||= read("ml_player_id");
    if (!playerId) {
      playerId = `web_${crypto.randomUUID()}`;
      save("ml_player_id", playerId);
    }
    return playerId;
  }

  function actor(world, character = profile) {
    return {
      id: getWebClientId(), name: character?.ign, ign: character?.ign, maplePhotoUrl: character?.photoUrl,
      ...(Number.isInteger(character?.level) && character.level > 0 ? { level: character.level } : {}),
      verifiedToken: character?.world === world ? character?.verifiedToken : undefined,
    };
  }

  function avatarSrc(user, world) {
    if (read(spriteKey) === "0") return null;
    const name = user.ign || user.name;
    const photo = user.maplePhotoUrl || user.photoUrl;
    if (typeof photo === "string" && /^https:\/\/classicrank\.com\/photos\/\d+\.png(?:\?v=[\w%._:+ -]{1,64})?$/.test(photo)) {
      return photo;
    }
    if (validIgn.test(name) && worlds.includes(world)) {
      return `https://classicrank.com/api/avatar/${world.toLowerCase()}/${encodeURIComponent(name)}`;
    }
    return null;
  }

  function avatar(user, world) {
    const name = user.ign || user.name;
    const frame = span("avatar", name?.[0]?.toUpperCase() || "?");
    const src = avatarSrc(user, world);
    if (!src) return frame;
    const image = el("img");
    image.alt = "";
    image.loading = "lazy";
    image.draggable = false;
    image.onerror = () => image.remove();
    image.src = src;
    frame.append(image);
    return frame;
  }

  function renderProfile() {
    const pill = byId("queueProfile");
    const world = profile?.world.toLowerCase() || "";
    if (world !== pill.dataset.world) {
      pill.dataset.world = world;
      if (world) pill.dispatchEvent(new Event("worldchange"));
    }
    pill.dispatchEvent(new Event("profilechange"));
    pill.title = profile ? `${profile.ign} · ${profile.world}` : "Link Character";
    if (profile) {
      pill.replaceChildren(avatar(profile, profile.world), span("ign", profile.ign), el("small", "", profile.world));
      if (profile.verified) pill.querySelector(".ign").after(verifiedBadge(profile));
    } else pill.replaceChildren(icon("link"), "Link Character");
  }

  const ignInput = name => {
    const field = input(name, { placeholder: "Character name", pattern: "[A-Za-z0-9]{2,13}", maxLength: 13 });
    field.onblur = () => { field.value = field.value.trim(); };
    return field;
  };
  const worldSelect = world => select(worlds.map(name => [name, name]), world || "Windia");
  const lookup = (ign, world) => request(`/classicrank?${new URLSearchParams({ ign, world })}`);

  let activationRev = 0;
  const capError = "Remove a saved character first. You can save up to 8.";
  const atCapacity = character => characters.length >= maxCharacters &&
    !characters.some(item => characterKey(item) === characterKey(character));

  function upsertCharacter(character) {
    const updated = savedCharacters(characters, character);
    if (updated.length > maxCharacters) throw new Error(capError);
    characters = updated;
    save(charactersKey, JSON.stringify(characters));
  }

  function setProfile(character, { adopt = false, explicit = true } = {}) {
    upsertCharacter(character);
    if (explicit) activationRev++;
    profile = character;
    if (profile) save(profileKey, JSON.stringify(profile));
    else {
      try { remove(profileKey); }
      catch { notify("Couldn’t remove the saved character from this browser."); }
    }
    onProfileSaved(adopt);
  }

  function syncProfileFromStorage(key) {
    const identityChanged = key === null || key === profileKey || key === charactersKey || key === passesKey || key === "ml_player_id";
    if (!identityChanged) return false;
    if (key === null || key === profileKey) activationRev++;
    const previous = profile;
    playerId = read("ml_player_id");
    profile = loadProfile();
    const room = getRoom();
    if (room?.state && (!sameCredentials(previous) || key === "ml_player_id" || key === null)) profileChanged(room);
    characters = savedCharacters(json(read(charactersKey)), profile);
    // Avoid applying a pending verification or release to a different character.
    const dialog = byId("queueDialog");
    if (dialog.querySelector(".release-confirm, .verify-card, .characters, .character-lookup")) dialog.close();
    return true;
  }

  const lockedWarning = "This IGN is ✓ Verified by another player and can't be claimed.";

  const syncing = new Set();

  async function redeemHandoff(token, bundled = false) {
    if (syncing.has(token)) return;
    syncing.add(token);
    const rev = ++activationRev;
    const hint = handoffHint(token);
    const welcome = byId("tourWelcome");
    welcome.dataset.syncing = "1";
    welcome.hidden = true;
    try {
      if (hint && atCapacity(hint)) {
        return notify("You already have 8 saved characters — remove one first, then run /map verify in Discord for a fresh link.");
      }
      const result = await request("/verify/handoff", { token, ownerId: `web:${getWebClientId()}` });
      const { ign, world, verifiedToken } = result;
      if (typeof ign !== "string" || !validIgn.test(ign) || !worlds.includes(world) || !validPass(verifiedToken)) {
        throw new Error("Invalid handoff");
      }
      const existing = characters.find(item => characterKey(item) === characterKey(result));
      const character = { ...existing, ign, world };
      for (const key of ["photoUrl", "level", "job", "guild"]) {
        if (result[key] != null) character[key] = result[key];
      }
      if (character.guild) {
        const { name, emblem } = character.guild;
        character.guild = { name, emblem: isGuildEmblemUrl(emblem) ? emblem : undefined };
      }
      savePass(character, verifiedToken, { activate: rev === activationRev, syncMetadata: true });
      save("ml_tour_seen", "1");
      if (!getRoom()) renderListings();
      notify(`✓ Synced verified character ${ign} (${world}) from Discord`);
    } catch (err) {
      if (err.message === capError) return notify(capError);
      if (err.status === 401) {
        if (bundled && (profile?.verified || (hint && savedPass(hint)))) return;
        return notify("Discord sync link expired — run /map verify in Discord for a fresh link, or verify via whisper.");
      }
      const reason = err.status === 403 ? "Discord sync link revoked"
        : err.status === 429 ? "Too many sync attempts. Wait a moment" : "Couldn’t sync from Discord";
      notify(`${reason} — run /map verify in Discord for a fresh link, or verify via whisper.`);
    } finally {
      syncing.delete(token);
      if (!syncing.size) {
        delete welcome.dataset.syncing;
        welcome.dispatchEvent(new Event("syncend"));
      }
    }
  }

  function savePass(character, token, { activate = false, syncMetadata = false, adopt = true } = {}) {
    save(passesKey, updatedPasses(read(passesKey), character, token));
    if (activate) setProfile(withVerification(character, token), { adopt });
    else if (profile && characterKey(profile) === characterKey(character)) {
      setProfile(withVerification(syncMetadata ? character : profile, token), { adopt: Boolean(token), explicit: false });
    } else if (syncMetadata) upsertCharacter(character);
  }

  async function releasePass(character) {
    await request("/verify/release", { verifiedToken: character.verifiedToken });
    savePass(character, null);
  }

  async function checkPass({ ign, world }, token) {
    const status = await request(`/verify/status?${new URLSearchParams({ ign, world })}`, undefined, token);
    return verificationState(token, status);
  }

  async function refreshPass(character) {
    const state = await checkPass(character, character.verifiedToken);
    if (character.verifiedToken && state !== "verified" && savedPass(character) === character.verifiedToken) {
      savePass(character, null);
      const dialog = byId("queueDialog");
      if (dialog.open && dialog.querySelector(".characters:not(.character-lookup)")) characterDialog();
    }
    return state;
  }

  function verificationPanel(card, character, linkOnSuccess) {
    const signal = getModalSignal();
    const { ign, world } = character;
    const identity = { ownerId: `web:${getWebClientId()}`, ign, world };
    const credit = el("a", "verify-credit", "Verification powered by ClassicRank");
    credit.href = "https://classicrank.com/";
    credit.target = "_blank";
    credit.rel = "noopener noreferrer";
    const clock = span("expires");
    const heard = el("p", "verify-heard");
    heard.setAttribute("role", "alert");
    const note = el("p", "verify-note");
    note.setAttribute("role", "status");
    const error = el("p", "error");
    error.setAttribute("role", "alert");
    const check = button("Check now", () => run("poll"), "bare");
    const swap = button("Try another Scanner", () => run("swap"), "bare");
    const retryCode = button("New code", () => run("start"), "bare");
    let challenge, active, pollTimer, clockTimer, finished = false;

    function step(number, title, value, hint) {
      const code = el("code", "", value);
      const copy = button("Copy", async () => {
        try {
          await navigator.clipboard.writeText(value);
          copy.textContent = "Copied";
        } catch {
          copy.textContent = "Select text";
          window.getSelection()?.selectAllChildren(code);
        }
      }, "small");
      copy.onblur = () => { copy.textContent = "Copy"; };
      copy.setAttribute("aria-label", `Copy ${value}`);
      return div("stack verify-step", el("h3", "", span("num", number), title),
        div("flex verify-code", code, copy), el("p", "", hint));
    }

    function pause() {
      clearInterval(pollTimer);
      clearInterval(clockTimer);
      pollTimer = clockTimer = undefined;
      active?.abort();
      active = null;
    }

    function finish(message, retry) {
      pause();
      finished = true;
      challenge = null;
      message.setAttribute("role", "status");
      card.replaceChildren(message, ...(retry ? [button(retry, () => run("start"), "orange")] : []), credit);
    }

    function expire() {
      finish(el("p", "error", "Code expired. Get a new code to try again."), "Get new code");
    }

    function tick() {
      clock.textContent = codeExpiry(challenge.expiresAt);
      if (Date.now() >= challenge.expiresAt && !active) expire();
    }

    function pending(result, fresh) {
      const expiresAt = whisperExpiry(result);
      if (!result.scanner || !result.code || !Number.isFinite(expiresAt)) {
        throw new Error("Missing whisper instructions. Please try again.");
      }
      if (challenge?.scanner !== result.scanner || challenge?.code !== result.code) {
        card.replaceChildren(
          step("1", "Whisper the ClassicRank Scanner", "/w " + result.scanner, "Press Enter to target the Scanner"),
          step("2", "Send your verification code", result.code, "Send as a second message — censored in game? Click New code."),
          div("line verify-status", span("flex", span("dot"), "Waiting for whisper…"), clock),
          heard, note, error, div("line", check, swap, retryCode), credit);
      }
      // Only start is guaranteed to return the check token. Keep it local to this dialog.
      const checkToken = result.checkToken ?? (fresh ? undefined : challenge?.checkToken);
      challenge = { scanner: result.scanner, code: result.code, expiresAt, checkToken };
      heard.textContent = result.heard?.message || "";
      note.textContent = result.note || "";
      error.textContent = "";
    }

    async function run(action) {
      if (signal.aborted || document.hidden || active || (finished && action !== "start")) return;
      if (action === "start") {
        finished = false;
        pause();
        if (!challenge) card.replaceChildren(el("p", "", "Finding a ClassicRank Scanner…"), credit);
      }
      const controller = new AbortController();
      active = controller;
      check.disabled = swap.disabled = retryCode.disabled = true;
      try {
        const body = action === "start" ? identity : { ...identity, code: challenge.code, checkToken: challenge.checkToken };
        const result = await request("/verify/" + action, body, undefined, controller.signal);
        if (controller.signal.aborted) return;
        if (result.status === "expired") return expire();
        if (result.status === "verified" && validPass(result.verifiedToken)) {
          try {
            savePass(character, result.verifiedToken, { activate: Boolean(linkOnSuccess), adopt: linkOnSuccess?.adopt });
          } catch (err) {
            return finish(el("p", "error", err.message));
          }
          if (linkOnSuccess) {
            pause();
            byId("queueDialog").close();
            notify(`✓ Verified · ${ign} on ${world}`);
            linkOnSuccess.resume?.();
            return;
          }
          return finish(el("p", "verify-success", `✓ Verified · ${ign} on ${world}`));
        }
        if (result.status !== "pending") throw new Error("Couldn’t confirm verification. Please try again.");
        pending(result, action === "start");
      } catch (err) {
        if (controller.signal.aborted) return;
        if (action === "swap" && err.status === 409) {
          // The challenge ended during the swap. Let poll collect the final result.
          active = null;
          return run("poll");
        }
        if (err.status === 409 && !(action === "start" && challenge)) return finish(el("p", "error", linkOnSuccess && action === "start"
          ? "Couldn't confirm by whisper here. Run /map verify in Discord, then press Sync ✓ to Website." : lockedWarning));
        if (action === "poll" && err.status === 404) return expire();
        if (action === "poll" && err.status === 403) return finish(el("p", "error", err.message));
        const message = err.code === "NO_SCANNER"
          ? (action === "swap" ? "No other Scanner is available right now." : `No Scanner is online in ${world} right now. Try again later.`)
          : err.message;
        if (!challenge) return finish(el("p", "error", message), "Try again");
        error.textContent = message;
      } finally {
        if (active === controller) {
          active = null;
          check.disabled = swap.disabled = retryCode.disabled = false;
          tick();
          if (!finished && !pollTimer) {
            pollTimer = setInterval(() => run("poll"), 2500);
            clockTimer = setInterval(tick, 1000);
          }
        }
      }
    }

    function resume() {
      if (!finished && !pollTimer) run(challenge ? "poll" : "start");
    }
    signal.addEventListener("abort", () => {
      pause();
      challenge = null;
    }, { once: true });
    document.addEventListener("visibilitychange", () => document.hidden ? pause() : resume(), { signal });
    window.addEventListener("pagehide", pause, { signal });
    window.addEventListener("pageshow", resume, { signal });
    resume();
  }

  function confirmRelease(character, remove) {
    const title = remove ? "Remove Character" : "Remove Verification";
    const actionLabel = remove ? "Unverify & Remove" : "Remove Verification";
    const form = modal(title, el("p", "",
      `Unverify ${character.ign} (${character.world})? Another player could claim this IGN until you verify it again.`));
    form.classList.add("release-confirm");
    const cancel = button("Cancel", () => characterDialog(), "bare");
    submit(form, actionLabel, async () => {
      cancel.disabled = true;
      try { await releasePass(character); }
      finally { cancel.disabled = false; }
      if (remove) removeCharacter(character);
      if (form.isConnected && byId("queueDialog").open) characterDialog();
    }, "danger");
    form.append(cancel);
  }

  function removeCharacter(character) {
    const index = characters.findIndex(item => characterKey(item) === characterKey(character));
    if (index < 0) return;
    characters.splice(index, 1);
    const next = characters[index] || characters[0];
    if (profile && characterKey(profile) === characterKey(character)) {
      setProfile(next ? withVerification(next, tokenFor(next)) : null);
    } else save(charactersKey, JSON.stringify(characters));
  }

  function verifyCharacter(character, linkOnSuccess = false) {
    const card = div("stack verify-card");
    const back = button("Back to Characters", () => characterDialog(), "bare");
    modal("Verify Character", div("flex", avatar(character, character.world),
      el("strong", "", character.ign), character.world), card, back);
    verificationPanel(card, character, linkOnSuccess);
    card.tabIndex = -1;
    card.focus();
  }

  function characterDialog(adding = false) {
    const form = modal("Your Characters");
    form.classList.add("characters");
    if (getRoom()?.state?.status === "active") {
      form.append(el("p", "", "Switching keeps your current spot. Leave and rejoin to use your new character."));
    }
    for (const item of characters) {
      const character = withVerification(item, tokenFor(item));
      const active = profile && characterKey(profile) === characterKey(item);
      const name = characterName(character);
      name.title = [item.ign, item.world, item.guild?.name].filter(Boolean).join(" · ");
      const choose = button(name, () => {
        setProfile(character);
        if (character.verified) refreshPass(character).catch(() => {});
        byId("queueDialog").close();
        notify(`Switched to ${item.ign} · ${item.world}`);
      }, "character-choice");
      choose.prepend(avatar(item, item.world));
      choose.disabled = Boolean(active);
      if (!active) choose.title = `Switch to ${item.ign} · ${item.world}`;
      if (active) choose.append(span("active-label", "Active"));
      const verify = character.verified
        ? button("Unverify", () => confirmRelease(character, false), "bare")
        : button("Verify", () => verifyCharacter(character), "bare");
      const remove = button("Remove", () => {
        if (character.verified) return confirmRelease(character, true);
        removeCharacter(character);
        characterDialog();
      }, "bare danger");
      form.append(div("character-row", choose, div("character-actions", verify, remove)));
    }
    if (characters.length >= maxCharacters) {
      form.append(el("p", "", "8 characters saved. Remove one to add another."));
    } else if (adding || !characters.length) {
      const name = ignInput("");
      const server = worldSelect(profile?.world);
      form.append(el("p", "", "Look up your character on ClassicRank to make it active."),
        div("pair", field("In-game name", name), field("World", server)));
      const link = characterLookup(form, name, server);
      submit(form, "Link Character", async () => {
        if (!await link()) return false;
        characterDialog();
      });
      name.focus();
    } else {
      form.append(button("+ Add Character", () => characterDialog(true), "orange"));
    }
  }

  // Both the link dialog and New Queue can change the active character.
  function characterLookup(form, name, server, continuation = {}) {
    const previous = profile;
    const warning = el("p", "error");
    form.classList.add("character-lookup");
    const prompt = div("stack ownership");
    prompt.setAttribute("aria-live", "polite");
    form.append(prompt, warning);
    let timer, revision = 0;
    async function resolve(current, focus = false) {
      const { character, guild, isVerifiedBySomeone } = await lookup(name.value, server.value);
      if (guild !== undefined) character.guild = guild;
      if (atCapacity(character)) throw new Error(capError);
      const token = tokenFor(character);
      const state = token ? await checkPass(character, token) : "unverified";
      if (state === "locked" || (isVerifiedBySomeone && !token)) {
        if (current !== revision || !form.isConnected) return;
        const verify = button("Verify via Whisper", () => verifyCharacter(character, continuation), "orange");
        prompt.replaceChildren(
          el("strong", "", `${character.ign} (${character.world}) is already ✓ Verified on Discord or another device.`),
          el("p", "", "Is this your character? Link this browser with a quick in-game whisper, or run /map verify in Discord and click ",
            el("strong", "", "Sync ✓ to Website"), " in MapleQueue."), verify);
        if (focus) verify.focus();
        return;
      }
      return withVerification(character, state === "verified" ? token : null);
    }
    function preview() {
      clearTimeout(timer);
      const current = ++revision;
      warning.textContent = "";
      prompt.replaceChildren();
      if (name.disabled || !validIgn.test(name.value)) return;
      timer = setTimeout(async () => {
        if (!form.isConnected || current !== revision) return;
        try { await resolve(current); }
        catch (err) { if (current === revision) warning.textContent = err.message; }
      }, 500);
    }
    name.oninput = preview;
    server.addEventListener("change", preview);
    preview();
    return async () => {
      clearTimeout(timer);
      const current = ++revision;
      warning.textContent = "";
      const character = await resolve(current, true);
      if (!form.isConnected || !byId("queueDialog").open) return;
      if (current !== revision || previous !== profile) throw new Error("Character changed. Please check the IGN and try again.");
      if (!character) return;
      if (!character.verified && tokenFor(character)) {
        save(passesKey, updatedPasses(read(passesKey), character, null));
      }
      setProfile(character, { adopt: continuation.adopt ?? true });
      return character;
    };
  }

  function linkProfile(world, next) {
    const name = ignInput(profile?.ign || "");
    const server = worldSelect(world);
    server.disabled = true;
    const form = modal("Link Character", el("p", "", "Look up your MapleStory Classic character on ClassicRank."),
      field("In-game name", name), field("World", server));
    // The resumed join handles guest adoption in the same server action.
    const link = characterLookup(form, name, server, { resume: next, adopt: false });
    submit(form, "Link Character", async () => {
      const character = await link();
      if (!character) return false;
      notify(`Linked ${character.ign} · ${character.world}`);
      next();
    });
  }

  function openCharacters() {
    characterDialog();
    for (const item of characters) {
      const token = savedPass(item);
      if (token) refreshPass(withVerification(item, token)).catch(() => {});
    }
  }

  return {
    get active() { return profile; },
    activeCharacterKey, sameCredentials, getWebClientId, actor, tokenFor, setProfile, removeCharacter,
    savePass, refreshPass, redeemHandoff, syncProfileFromStorage,
    avatarSrc, avatar, renderProfile, openCharacters, characterDialog, characterLookup, linkProfile,
    verifyCharacter, confirmRelease, ignInput, worldSelect, lookup,
  };
}
