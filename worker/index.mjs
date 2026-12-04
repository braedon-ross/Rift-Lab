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

function htmlResponse(html) {
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

function redirectTo(path) {
  return new Response(null, { status: 302, headers: { Location: path, "Cache-Control": "no-store" } });
}

function loginScreen() {
  return htmlResponse(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#141414">
  <title>Sign in to Rift Lab</title>
  <style>${APP_STYLES}</style>
</head>
<body>
<main class="shell">
  <div class="account-card hero hero-copy">
    <p class="identity">[&gt;_] RIFT LAB</p>
    <h1>Sign in</h1>
    <p>Use your ChatGPT account to access Rift Lab.</p>
    <div class="account-actions">
      <a class="filter" href="/signin-with-chatgpt?return_to=%2F" target="_top">Continue with ChatGPT</a>
    </div>
  </div>
</main>
</body>
</html>`);
}

function loginPreviewScreen() {
  return htmlResponse(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#141414">
  <title>Sign-in preview · Rift Lab</title>
  <style>${APP_STYLES}</style>
</head>
<body>
<main class="shell">
  <div class="account-card hero hero-copy">
    <p class="identity">[&gt;_] RIFT LAB</p>
    <h1>You have been summoned.</h1>
    <div class="account-login">
      <label class="data-subtitle" for="password">Owner password</label>
      <input id="password" type="password" disabled>
      <button class="filter" type="button" disabled>Sign in</button>
    </div>
  </div>
  <footer class="account-card">
    <p class="dashboard-note">Design preview. Sign-in is disabled here.</p>
    <p><a href="/#settings">Back to Settings</a></p>
  </footer>
</main>
</body>
</html>`);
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
    const userId = request.headers.get("oai-authenticated-user-id");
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
    if (request.method !== "GET") return json({ error: "Method not allowed." }, 405);
    if (url.pathname === "/") return userId ? htmlResponse(APP_HTML) : redirectTo("/login");
    if (url.pathname === "/login") return userId ? redirectTo("/#settings") : loginScreen();
    if (url.pathname === "/login-preview") {
      return userId ? loginPreviewScreen() : redirectTo("/login");
    }
    if (url.pathname === "/api/session") {
      if (!userId) return json({ signedIn: false }, 401);
      return json({ signedIn: true, email: request.headers.get("oai-authenticated-user-email") });
    }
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
    const isDeaths = url.pathname === "/api/death-bookmarks";
    if (!isLive && !isDeaths && url.pathname !== "/api/player-stats") return json({ error: "Not found." }, 404);
    if (!userId) return json({ error: "Sign in to Rift Lab." }, 401);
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
