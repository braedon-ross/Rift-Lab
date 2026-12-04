const regions = {
  oce: ["oc1", "sea"], na: ["na1", "americas"], euw: ["euw1", "europe"],
  eune: ["eun1", "europe"], kr: ["kr", "asia"], jp: ["jp1", "asia"],
  br: ["br1", "americas"], lan: ["la1", "americas"], las: ["la2", "americas"],
  tr: ["tr1", "europe"], ru: ["ru", "europe"],
};
const roles = { TOP: "Top", JUNGLE: "Jungle", MIDDLE: "Mid", BOTTOM: "ADC", UTILITY: "Support" };
const rankQueues = { RANKED_SOLO_5x5: "Ranked Solo/Duo", RANKED_FLEX_SR: "Ranked Flex" };
const gameQueues = {
  400: "Normal Draft", 420: "Ranked Solo/Duo", 430: "Normal", 440: "Ranked Flex",
  450: "ARAM", 480: "Swiftplay", 490: "Quickplay", 1700: "Arena", 2400: "ARAM Mayhem",
};
let championCatalogue;
let liveLoadoutCatalogue;
const recentMatches = new Map();
const matchCacheLimit = 96;
const matchCacheLifetime = 60 * 60 * 1000;

const manifest = {
  id: "/",
  name: "Rift Lab",
  short_name: "Rift Lab",
  start_url: "/",
  scope: "/",
  display: "standalone",
  background_color: "#141414",
  theme_color: "#141414",
  icons: [192, 512].map((size) => ({ src: `/icon-${size}.png`, sizes: `${size}x${size}`, type: "image/png" })),
  shortcuts: [{ name: "Champ Select", url: "/#draft" }, { name: "My Stats", url: "/#home" }, { name: "Live Match", url: "/#live" }],
};

function json(data, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function htmlResponse(html, status = 200) {
  return new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

function redirectTo(path, status = 302, cookie = null) {
  const headers = new Headers({ Location: path, "Cache-Control": "no-store" });
  if (cookie) headers.set("Set-Cookie", cookie);
  return new Response(null, { status, headers });
}

const sessionCookieName = "__Host-rift_session";
const sessionLifetime = 8 * 60 * 60;
const encoder = new TextEncoder();
const fromHex = (hex) => Uint8Array.from(hex.match(/../g), (pair) => parseInt(pair, 16));
const toHex = (bytes) => Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");

function sessionCookie(value, age) {
  return sessionCookieName + "=" + value + "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=" + age;
}

const accountNamePattern = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const passwordHashPattern = /^(?:pbkdf2-100k(?:-peppered)?:)?[a-f0-9]{32}:[a-f0-9]{64}$/;
const signupHashScheme = "pbkdf2-100k-peppered";
const modernDigestPattern = /^pbkdf2-100k(?:-peppered)?:/;

function standaloneAccounts(env) {
  const accounts = new Map();
  try {
    const configured = JSON.parse(env.RIFT_ACCOUNTS ?? "{}");
    for (const [username, digest] of Object.entries(configured ?? {})) {
      if (accountNamePattern.test(username) && username !== "standalone-owner" &&
          typeof digest === "string" && passwordHashPattern.test(digest)) {
        accounts.set(username, digest);
      }
    }
  } catch {
    // Invalid configuration leaves the named accounts unavailable.
  }
  if (passwordHashPattern.test(env.RIFT_PASSWORD_HASH ?? "")) accounts.set("standalone-owner", env.RIFT_PASSWORD_HASH);
  return accounts;
}

async function accountDigest(env, accounts, username) {
  const configured = accounts.get(username);
  if (configured || !env.DB || !accountNamePattern.test(username) || username === "standalone-owner") return configured;
  const row = await env.DB.prepare("SELECT password_hash FROM standalone_accounts WHERE username = ?")
    .bind(username).first();
  return row?.password_hash;
}

async function allowAuthAttempt(request, env, action) {
  if (!env.DB) return true;
  const now = Date.now();
  const windowMs = action === "register" ? 3600000 : 600000;
  const limit = action === "register" ? 5 : 20;
  const address = request.headers.get("CF-Connecting-IP") ?? "local";
  const key = toHex(await crypto.subtle.sign("HMAC", await sessionKey(env), encoder.encode(action + ":" + address)));
  const windowEnd = (Math.floor(now / windowMs) + 1) * windowMs;
  const [mutation] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO standalone_auth_limits (bucket, expires_at, attempts) VALUES (?, ?, 1)
       ON CONFLICT(bucket) DO UPDATE SET
         attempts = CASE WHEN expires_at <= ? THEN 1 ELSE attempts + 1 END,
         expires_at = excluded.expires_at
       WHERE expires_at <= ? OR attempts < ?`,
    ).bind(key, windowEnd, now, now, limit),
    env.DB.prepare(`DELETE FROM standalone_auth_limits WHERE bucket IN
      (SELECT bucket FROM standalone_auth_limits WHERE expires_at <= ? LIMIT 20)`).bind(now),
  ]);
  return mutation.meta.changes === 1;
}

async function derivePassword(password, salt, scheme, env) {
  let material = encoder.encode(password);
  if (scheme === signupHashScheme) {
    if (!/^[a-f0-9]{64}$/.test(env.RIFT_PASSWORD_PEPPER ?? "")) throw new Error("Password pepper is unavailable");
    const pepper = await crypto.subtle.importKey("raw", fromHex(env.RIFT_PASSWORD_PEPPER),
      { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    material = await crypto.subtle.sign("HMAC", pepper, material);
  }
  const passwordKey = await crypto.subtle.importKey("raw", material, "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({
    name: "PBKDF2", hash: "SHA-256", salt, iterations: scheme ? 100000 : 600000,
  }, passwordKey, 256));
}

async function sessionKey(env) {
  return crypto.subtle.importKey("raw", fromHex(env.RIFT_SESSION_SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

function sessionMessage(expiry, username, digest) {
  if (username === "standalone-owner") return encoder.encode("rift-lab:" + expiry + ":" + digest);
  return encoder.encode("rift-lab:" + expiry + ":" + username + ":" + digest);
}

async function sessionAccount(request, env, accounts) {
  const value = request.headers.get("cookie")?.split(/;\s*/).find((entry) => entry.startsWith(sessionCookieName + "="));
  const token = value?.slice(sessionCookieName.length + 1);
  const match = token?.match(/^(?:([a-z0-9][a-z0-9_-]{0,31})\.)?(\d{10,12})\.([a-f0-9]{64})$/);
  if (!match || Number(match[2]) <= Math.floor(Date.now() / 1000)) return null;
  const [, account = "standalone-owner", expiry, signature] = match;
  const digest = await accountDigest(env, accounts, account);
  if (!digest) return null;
  const valid = await crypto.subtle.verify("HMAC", await sessionKey(env), fromHex(signature), sessionMessage(expiry, account, digest));
  return valid ? account : null;
}

async function readLoginForm(request) {
  if (!request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded") || !request.body) return new URLSearchParams();
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let form = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 2048) {
      await reader.cancel();
      return new URLSearchParams();
    }
    form += decoder.decode(value, { stream: true });
  }
  return new URLSearchParams(form + decoder.decode());
}

async function startSession(env, username, digest, destination = "/") {
  const expiry = String(Math.floor(Date.now() / 1000) + sessionLifetime);
  const signature = await crypto.subtle.sign("HMAC", await sessionKey(env), sessionMessage(expiry, username, digest));
  const prefix = username === "standalone-owner" ? "" : username + ".";
  return redirectTo(destination, 303, sessionCookie(prefix + expiry + "." + toHex(signature), sessionLifetime));
}

async function login(request, env, accounts, namedAccounts) {
  const options = { namedAccounts, signup: Boolean(env.DB) };
  if (!await allowAuthAttempt(request, env, "login")) {
    return loginScreen("Too many sign-in attempts. Try again in a few minutes.", 429, options);
  }
  const form = await readLoginForm(request);
  const username = form.get("username")?.trim().toLowerCase() || "standalone-owner";
  const password = form.get("password") ?? "";
  const rejected = () => loginScreen("The username or password was incorrect.", 401, options);
  if (!password || encoder.encode(password).length > 512) return rejected();
  const digest = await accountDigest(env, accounts, username);
  const supplied = digest ?? "pbkdf2-100k:" + "0".repeat(32) + ":" + "0".repeat(64);
  const prefix = supplied.match(modernDigestPattern)?.[0] ?? "";
  const [salt, expectedHex] = supplied.slice(prefix.length).split(":");
  const guess = await derivePassword(password, fromHex(salt), prefix.slice(0, -1), env);
  const expected = fromHex(expectedHex);
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= expected[i] ^ guess[i];
  if (!digest || difference !== 0) return rejected();
  return startSession(env, username, digest);
}

async function register(request, env, accounts) {
  const options = { register: true, signup: true, namedAccounts: true };
  if (!await allowAuthAttempt(request, env, "register")) {
    return loginScreen("Too many account attempts. Try again later.", 429, options);
  }
  const form = await readLoginForm(request);
  const username = form.get("username")?.trim().toLowerCase() ?? "";
  const password = form.get("password") ?? "";
  if (!accountNamePattern.test(username)) {
    return loginScreen("Use 1–32 letters, numbers, underscores or hyphens. Start with a letter or number.", 400, options);
  }
  if (password.length < 8 || password.length > 128 || encoder.encode(password).length > 512) {
    return loginScreen("Choose a password between 8 and 128 characters.", 400, options);
  }
  if (form.get("confirmation") !== password) {
    return loginScreen("The passwords don’t match.", 400, options);
  }
  const unavailable = () => loginScreen("That username is unavailable. Try another.", 409, options);
  if (username === "standalone-owner" || accounts.has(username)) return unavailable();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const digest = signupHashScheme + ":" + toHex(salt) + ":" + toHex(await derivePassword(password, salt, signupHashScheme, env));
  const result = await env.DB.prepare(
    "INSERT INTO standalone_accounts (username, password_hash) VALUES (?, ?) ON CONFLICT(username) DO NOTHING",
  ).bind(username, digest).run();
  if (!result.meta.changes) return unavailable();
  return startSession(env, username, digest, "/#setup");
}

function loginScreen(message = "", status = 200, options = {}) {
  const { register = false, namedAccounts = false, signup = false } = options;
  const action = register ? "Create account" : "Sign in";
  return htmlResponse(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#141414">
  <title>${action} · Rift Lab</title>
  <style>${APP_STYLES}</style>
</head>
<body>
<main class="shell">
  <div class="account-card hero hero-copy">
    <p class="identity">[&gt;_] RIFT LAB</p>
    <h1>${register ? "Claim your name." : "You have been summoned."}</h1>
    <form class="account-login" method="post" action="${register ? "/register" : "/login"}">
      ${namedAccounts ? `<label class="data-subtitle" for="username">Username</label>
      <input id="username" name="username" autocomplete="username" maxlength="32" autocapitalize="none" spellcheck="false" required>` : ""}
      <label class="data-subtitle" for="password">${namedAccounts ? "Password" : "Owner password"}</label>
      <input id="password" name="password" type="password" autocomplete="${register ? "new-password" : "current-password"}" ${register ? 'minlength="8"' : ""} maxlength="128" required>
      ${register ? `<label class="data-subtitle" for="confirmation">Confirm password</label>
      <input id="confirmation" name="confirmation" type="password" autocomplete="new-password" minlength="8" maxlength="128" required>` : ""}
      ${message ? `<p role="alert">${message}</p>` : ""}
      <button class="filter" type="submit">${action}</button>
    </form>
    ${signup ? `<div class="account-actions"><a href="${register ? "/login" : "/register"}">${register ? "Back to sign in" : "Create an account"}</a></div>` : ""}
  </div>
</main>
</body>
</html>`, status);
}

async function riotRequest(host, path, key) {
  const response = await fetch("https://" + host + ".api.riotgames.com" + path, {
    headers: { "X-Riot-Token": key, Accept: "application/json" },
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new RiotError(response.status);
  return response.json();
}

class RiotError extends Error {
  constructor(status) {
    super("Riot API request failed.");
    this.status = status;
  }
}

function getMatch(host, id, key) {
  const cached = recentMatches.get(id);
  if (cached?.expires > Date.now()) return cached.result;

  const entry = { expires: Date.now() + matchCacheLifetime };
  entry.result = riotRequest(host, "/lol/match/v5/matches/" + encodeURIComponent(id), key).catch((error) => {
    if (recentMatches.get(id) === entry) recentMatches.delete(id);
    throw error;
  });
  recentMatches.delete(id);
  recentMatches.set(id, entry);
  if (recentMatches.size > matchCacheLimit) recentMatches.delete(recentMatches.keys().next().value);
  return entry.result;
}

function loadChampionCatalogue() {
  if (!championCatalogue) {
    championCatalogue = (async () => {
      const origin = "https://ddragon.leagueoflegends.com";
      const versions = await fetch(origin + "/api/versions.json", { signal: AbortSignal.timeout(7500) });
      if (!versions.ok) throw new Error("Champion catalogue versions unavailable.");
      const [version] = await versions.json();
      if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Invalid champion catalogue version.");
      const response = await fetch(origin + "/cdn/" + version + "/data/en_US/champion.json", { signal: AbortSignal.timeout(7500) });
      if (!response.ok) throw new Error("Champion catalogue unavailable.");
      const { data } = await response.json();
      return { version, names: new Map(Object.values(data).map((entry) => [Number(entry.key), entry.name])) };
    })().catch(() => {
      championCatalogue = undefined;
      return { version: undefined, names: new Map() };
    });
  }
  return championCatalogue;
}

function matchSummary(match, puuid, names) {
  const info = match.info;
  const player = info.participants.find((participant) => participant.puuid === puuid);
  if (!player) return null;
  const duration = info.gameDuration;
  const teamKills = info.teams.find((team) => team.teamId === player.teamId)?.objectives?.champion?.kills ??
    info.participants.filter((participant) => participant.teamId === player.teamId)
      .reduce((total, participant) => total + participant.kills, 0);
  const cs = (player.totalMinionsKilled ?? 0) + (player.neutralMinionsKilled ?? 0);
  return {
    matchId: match.metadata.matchId,
    champion: names.get(player.championId) ?? player.championName,
    queue: gameQueues[info.queueId] ?? info.gameMode ?? "Other",
    role: roles[player.teamPosition] ?? null,
    duration,
    playedAt: info.gameStartTimestamp ? new Date(info.gameStartTimestamp).toISOString() : null,
    win: player.win,
    remake: !!player.gameEndedInEarlySurrender && duration < 300,
    kills: player.kills, deaths: player.deaths, assists: player.assists,
    kp: teamKills ? 100 * (player.kills + player.assists) / teamKills : null,
    cs, csPerMinute: duration > 0 ? cs * 60 / duration : null,
    vision: player.visionScore, wards: player.wardsPlaced,
    damage: player.totalDamageDealtToChampions, gold: player.goldEarned,
  };
}

async function loadLiveLoadouts(version) {
  if (!version) return { spells: new Map(), runes: new Map() };
  if (liveLoadoutCatalogue?.version !== version) {
    const read = async (file) => {
      const response = await fetch("https://ddragon.leagueoflegends.com/cdn/" + version + "/data/en_US/" + file,
        { signal: AbortSignal.timeout(4000) });
      if (!response.ok) throw new Error("Loadout catalogue unavailable.");
      return response.json();
    };
    const entry = { version };
    entry.promise = Promise.allSettled([read("summoner.json"), read("runesReforged.json")])
      .then(([spells, runes]) => {
        if ((spells.status === "rejected" || runes.status === "rejected") && liveLoadoutCatalogue === entry) {
          liveLoadoutCatalogue = undefined;
        }
        return {
          spells: new Map(Object.values(spells.value?.data ?? {}).map((spell) => [Number(spell.key), spell.name])),
          runes: new Map((runes.value ?? []).flatMap((tree) => [
            [tree.id, tree.name], ...tree.slots.flatMap((slot) => slot.runes.map((rune) => [rune.id, rune.name])),
          ])),
        };
      });
    liveLoadoutCatalogue = entry;
  }
  return liveLoadoutCatalogue.promise;
}

const statShards = {
  5001: "Scaling Health", 5002: "Armor", 5003: "Magic Resist", 5005: "Attack Speed",
  5007: "Ability Haste", 5008: "Adaptive Force", 5010: "Move Speed", 5011: "Health", 5013: "Tenacity and Slow Resist",
};
const mapNames = { 11: "Summoner’s Rift", 12: "Howling Abyss", 21: "Nexus Blitz", 30: "Arena" };

async function resolveAccount(id, region, key) {
  const route = regions[region][1] === "sea" ? "asia" : regions[region][1];
  return riotRequest(route, "/riot/account/v1/accounts/by-riot-id/" + id.split("#").map(encodeURIComponent).join("/"), key);
}

async function lookupLiveMatch(id, region, key) {
  const account = await resolveAccount(id, region, key);
  const riotId = account.gameName + "#" + account.tagLine;
  let game;
  try {
    game = await riotRequest(regions[region][0], "/lol/spectator/v5/active-games/by-summoner/" + encodeURIComponent(account.puuid), key);
  } catch (error) {
    if (error instanceof RiotError && error.status === 404) return { active: false, riotId };
    throw error;
  }
  const checkedAt = new Date().toISOString();
  const { version, names } = await loadChampionCatalogue();
  const { spells, runes } = await loadLiveLoadouts(version);
  const championName = (championId) => names.get(championId) ?? "Champion #" + championId;
  return {
    active: true, riotId, checkedAt,
    region: region.toUpperCase(), queue: gameQueues[game.gameQueueConfigId] ?? game.gameMode ?? "Unknown queue",
    map: mapNames[game.mapId] ?? (game.mapId ? "Map #" + game.mapId : "Unknown map"),
    elapsedSeconds: Number.isFinite(game.gameLength) && game.gameLength >= 0 ? game.gameLength : null,
    participants: (game.participants ?? []).map((entry) => ({
      teamId: entry.teamId, champion: championName(entry.championId), self: entry.puuid === account.puuid,
      spells: [entry.spell1Id, entry.spell2Id].filter((id) => id > 0).map((id) => spells.get(id) ?? "Spell #" + id),
      runeTrees: [entry.perks?.perkStyle, entry.perks?.perkSubStyle].filter((id) => id > 0).map((id) => runes.get(id) ?? "Tree #" + id),
      runes: (entry.perks?.perkIds ?? []).filter((id) => id > 0).map((id) => runes.get(id) ?? statShards[id] ?? "Rune #" + id),
    })),
    bans: (game.bannedChampions ?? []).filter((entry) => entry.championId > 0)
      .sort((a, b) => a.pickTurn - b.pickTurn)
      .map((entry) => ({ teamId: entry.teamId, champion: championName(entry.championId) })),
  };
}

async function lookupPlayer(id, region, key) {
  const [platform, regional] = regions[region];
  const account = await resolveAccount(id, region, key);
  const puuid = account.puuid;
  const encoded = encodeURIComponent(puuid);
  const matches = riotRequest(regional, "/lol/match/v5/matches/by-puuid/" + encoded + "/ids?start=0&count=12", key)
    .then((ids) => Promise.all(ids.filter((id) => id.startsWith(platform.toUpperCase() + "_"))
      .map((id) => getMatch(regional, id, key))));
  const [profile, rankEntries, mastery, details, { version, names }] = await Promise.all([
    riotRequest(platform, "/lol/summoner/v4/summoners/by-puuid/" + encoded, key),
    riotRequest(platform, "/lol/league/v4/entries/by-puuid/" + encoded, key),
    riotRequest(platform, "/lol/champion-mastery/v4/champion-masteries/by-puuid/" + encoded + "/top?count=8", key),
    matches,
    loadChampionCatalogue(),
  ]);
  return {
    riotId: account.gameName + "#" + account.tagLine,
    region: region.toUpperCase(),
    platform: platform.toUpperCase(),
    level: profile.summonerLevel,
    profileIconId: profile.profileIconId,
    assetVersion: version,
    asOf: new Date().toISOString(),
    source: "Riot Games API",
    sourceUrl: "https://developer.riotgames.com/docs/lol",
    ranks: Object.entries(rankQueues).map(([code, queue]) => {
      const rank = rankEntries.find((entry) => entry.queueType === code);
      return rank ? {
        queue, tier: rank.tier[0] + rank.tier.slice(1).toLowerCase() + " " + rank.rank,
        lp: rank.leaguePoints, wins: rank.wins, losses: rank.losses,
      } : { queue, tier: "Unranked" };
    }),
    mastery: mastery.map((entry) => ({
      champion: names.get(entry.championId) ?? String(entry.championId),
      level: entry.championLevel, points: entry.championPoints,
    })),
    matches: details.map((match) => matchSummary(match, puuid, names)).filter(Boolean),
  };
}


async function lookupDeathBookmarks(id, region, matchId, key) {
  const [platform, host] = regions[region];
  if (!new RegExp("^" + platform.toUpperCase() + "_[0-9]{1,20}$").test(matchId)) {
    return json({ error: "Choose a match from this region." }, 400);
  }
  const [account, match] = await Promise.all([resolveAccount(id, region, key), getMatch(host, matchId, key)]);
  const roster = match.info.participants;
  const player = roster.find((entry) => entry.puuid === account.puuid);
  if (!player) return json({ error: "This player wasn’t in the selected match." }, 404);
  const timeline = await riotRequest(host, "/lol/match/v5/matches/" + matchId + "/timeline", key);
  if (!timeline.info?.frames?.length) return json({ error: "Riot has no timeline for this match." }, 404);
  return json({ deaths: deathBookmarks(timeline.info.frames, roster, player.participantId) });
}

function deathBookmarks(frames, roster, participantId) {
  const names = new Map(roster.map((entry) => [entry.participantId, entry.championName]));
  const events = frames.flatMap((frame) => frame.events).filter((event) => Number.isFinite(event?.timestamp));
  function describe(event) {
    if (event.type === "CHAMPION_KILL") {
      const killer = names.get(event.killerId);
      const victim = names.get(event.victimId) ?? "Unknown champion";
      return killer ? killer + " took down " + victim : victim + " died";
    }
    if (event.type === "ELITE_MONSTER_KILL") {
      const monsters = { DRAGON: "Dragon", BARON_NASHOR: "Baron Nashor", RIFTHERALD: "Rift Herald", HORDE: "Voidgrub",
        ATAKHAN: "Atakhan" };
      return (monsters[event.monsterType] ?? "Epic monster") + " taken";
    }
    if (event.type === "BUILDING_KILL") return event.buildingType === "TOWER_BUILDING" ? "Turret destroyed" : "Building destroyed";
    return "";
  }
  const context = events.map((event) => ({ event, label: describe(event) })).filter((entry) => entry.label);
  return events.filter((event) => event.type === "CHAMPION_KILL" && event.victimId === participantId)
    .sort((a, b) => a.timestamp - b.timestamp)
    .map((death) => ({
      timestamp: death.timestamp,
      killer: names.get(death.killerId) ?? null,
      assists: (death.assistingParticipantIds ?? []).map((id) => names.get(id)).filter(Boolean),
      nearby: context.filter(({ event }) => event !== death && Math.abs(event.timestamp - death.timestamp) <= 20000)
        .sort((a, b) => Math.abs(a.event.timestamp - death.timestamp) - Math.abs(b.event.timestamp - death.timestamp))
        .slice(0, 4).sort((a, b) => a.event.timestamp - b.event.timestamp)
        .map(({ event, label }) => ({ timestamp: event.timestamp, label })),
    }));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const accounts = standaloneAccounts(env);
    const namedAccounts = Boolean(env.DB) || [...accounts.keys()].some((account) => account !== "standalone-owner");
    const ready = (env.DB || accounts.size > 0) && /^[a-f0-9]{64}$/.test(env.RIFT_SESSION_SECRET ?? "");
    let userId = null;
    try {
      if (ready) userId = await sessionAccount(request, env, accounts);
    } catch {
      return json({ error: "Sign-in is temporarily unavailable." }, 503);
    }
    if (url.pathname === "/api/clips") {
      try {
        return await handleClips(request, url, env, userId);
      } catch {
        return json({ error: "Clip storage is temporarily unavailable. Try again shortly." }, 503);
      }
    }
    if (url.pathname === "/api/social") {
      try {
        return await handleSocial(request, url, env.DB, userId);
      } catch {
        return json({ error: "Profile data is temporarily unavailable. Try again shortly." }, 503);
      }
    }
    if (request.method === "POST" && (url.pathname === "/login" || url.pathname === "/logout" || url.pathname === "/register")) {
      if (!ready) return json({ error: "Sign-in is not configured." }, 503);
      if (request.headers.get("origin") !== url.origin) return json({ error: "Invalid request origin." }, 403);
      if (url.pathname === "/logout") return redirectTo("/login", 303, sessionCookie("", 0));
      try {
        if (url.pathname === "/register") {
          if (userId) return redirectTo("/#profile", 303);
          if (!env.DB) return json({ error: "Account registration is unavailable on this host." }, 503);
          return await register(request, env, accounts);
        }
        return await login(request, env, accounts, namedAccounts);
      } catch (error) {
        console.error("Rift Lab authentication error", error);
        return loginScreen("Account access is temporarily unavailable. Try again shortly.", 503, { namedAccounts, signup: Boolean(env.DB), register: url.pathname === "/register" });
      }
    }
    if (request.method !== "GET") return json({ error: "Method not allowed." }, 405);
    if (url.pathname === "/app.webmanifest") {
      return new Response(JSON.stringify(manifest), {
        headers: { "Content-Type": "application/manifest+json; charset=utf-8" },
      });
    }
    if (Object.hasOwn(APP_ICONS, url.pathname)) {
      const icon = Uint8Array.from(atob(APP_ICONS[url.pathname]), (byte) => byte.charCodeAt(0));
      return new Response(icon, { headers: { "Content-Type": "image/png" } });
    }
    const isLive = url.pathname === "/api/live-match";
    if (url.pathname === "/register") {
      if (!ready || !env.DB) return loginScreen("Account registration is unavailable on this host.", 503);
      return userId ? redirectTo("/#profile") : loginScreen("", 200, { register: true, namedAccounts: true, signup: true });
    }
    if (url.pathname === "/login" && !ready) return loginScreen("Sign-in is not configured on this host.", 503);
    const signedIn = Boolean(userId);
    if (url.pathname === "/") {
      if (!signedIn) return redirectTo("/login");
      // The original snapshot belongs to the preconfigured installation, not a new account.
      const html = accounts.has(userId) ? APP_HTML : APP_HTML.replace(
        /(<script id="player-stats" type="application\/json">)[\s\S]*?(<\/script>)/,
        '$1{"riotId":"","region":"OCE","asOf":null,"source":"Riot Games API","sourceUrl":"https://developer.riotgames.com/docs/lol","matches":[],"ranks":[],"mastery":[]}$2',
      );
      return htmlResponse(html);
    }
    if (url.pathname === "/login") return signedIn ? redirectTo("/#settings") : loginScreen("", 200, { namedAccounts, signup: Boolean(env.DB) });
    if (url.pathname === "/api/session") return json({ signedIn, username: userId }, signedIn ? 200 : 401);
    const isDeaths = url.pathname === "/api/death-bookmarks";
    if (!isLive && !isDeaths && url.pathname !== "/api/player-stats") return json({ error: "Not found." }, 404);
    if (!signedIn) return json({ error: "Sign in to Rift Lab." }, 401);
    const region = url.searchParams.get("region") ?? "";
    const playerId = url.searchParams.get("riotId") ?? "";
    const parts = playerId.split("#").map((part) => part.trim());
    if (!Object.hasOwn(regions, region) || playerId.length > 64 || parts.length !== 2 || parts.some((part) => !part)) {
      return json({ error: "Enter a Riot ID and supported region." }, 400);
    }
    if (!env.RIOT_API_KEY) return json({ error: "A Riot API key hasn’t been configured for Rift Lab." }, 503);
    try {
      if (isDeaths) return await lookupDeathBookmarks(parts.join("#"), region, url.searchParams.get("matchId") ?? "", env.RIOT_API_KEY);
      const lookup = isLive ? lookupLiveMatch : lookupPlayer;
      return json(await lookup(parts.join("#"), region, env.RIOT_API_KEY));
    } catch (error) {
      if (error instanceof RiotError) {
        if (error.status === 404) return json({ error: isDeaths ? "Riot couldn’t find this player, match, or timeline." : "Player not found in this region." }, 404);
        if (error.status === 429) return json({ error: "Riot is rate limiting requests. Try again shortly." }, 429);
        if (error.status === 403 || error.status === 401) return json({ error: "Riot rejected the configured API key. It may have expired." }, 503);
      }
      return json({ error: isDeaths ? "Riot’s match timeline is temporarily unavailable." : isLive ? "Riot’s active match service is temporarily unavailable." : "Riot stats are temporarily unavailable." }, 502);
    }
  },
};
