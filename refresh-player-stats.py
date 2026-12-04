"""Refresh a local Rift Lab dashboard using the official Riot API."""

import argparse
import getpass
import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent
STATS = ROOT / "player-stats.json"
PLATFORM = "oc1"
RANK_QUEUES = {"RANKED_SOLO_5x5": "Ranked Solo/Duo", "RANKED_FLEX_SR": "Ranked Flex"}
MATCH_QUEUES = {400: "Normal Draft", 420: "Ranked Solo/Duo", 430: "Normal",
                440: "Ranked Flex", 450: "ARAM", 490: "Quickplay",
                480: "Swiftplay", 1700: "Arena", 2400: "ARAM Mayhem"}
POSITIONS = {"UTILITY": "Support", "BOTTOM": "ADC", "TOP": "Top",
             "MIDDLE": "Mid", "JUNGLE": "Jungle"}


def fetch(host, path, token=None):
    headers = {"Accept": "application/json"}
    if token:
        headers["X-Riot-Token"] = token
    request = Request("https://" + host + path, headers=headers)
    try:
        with urlopen(request, timeout=15) as response:
            return json.load(response)
    except HTTPError as error:
        details = {
            401: "Check the Riot API key.",
            403: "Check that the Riot API key is valid and has access. Development keys expire.",
            404: "Check the Riot ID and OCE region.",
            429: "Riot’s rate limit was reached. Wait briefly before refreshing again.",
        }
        raise RuntimeError(f"{host} returned HTTP {error.code}. {details.get(error.code, '')}") from None
    except URLError as error:
        raise RuntimeError(f"Could not reach {host}: {error.reason}") from None


def match_summary(game, puuid, champion_names):
    info = game["info"]
    player = next((p for p in info["participants"] if p["puuid"] == puuid), None)
    if player is None:
        raise ValueError("A match did not contain the requested player.")
    duration = info["gameDuration"]
    queue_id = info["queueId"]
    team_kills = sum(p["kills"] for p in info["participants"] if p["teamId"] == player["teamId"])
    cs = player.get("totalMinionsKilled", 0) + player.get("neutralMinionsKilled", 0)
    return {
        "queue": MATCH_QUEUES.get(queue_id, info.get("gameMode", "Queue " + str(queue_id))),
        "champion": champion_names.get(player["championId"], player["championName"]),
        "win": player["win"],
        "remake": player.get("gameEndedInEarlySurrender", False) and duration < 300,
        "duration": duration,
        "playedAt": datetime.fromtimestamp(info["gameStartTimestamp"] / 1000, timezone.utc).isoformat()
        if info.get("gameStartTimestamp") else None,
        "kills": player["kills"],
        "deaths": player["deaths"],
        "assists": player["assists"],
        "kp": 100 * (player["kills"] + player["assists"]) / team_kills if team_kills else None,
        "cs": cs,
        "csPerMinute": cs * 60 / duration if duration else None,
        "vision": player.get("visionScore"),
        "wards": player.get("wardsPlaced"),
        "gold": player.get("goldEarned"),
        "damage": player.get("totalDamageDealtToChampions"),
        "role": POSITIONS.get(player.get("teamPosition")),
    }


def refresh(previous, token, count):
    game_name, tag = previous["riotId"].split("#", 1)
    encoded_id = "/".join(quote(part, safe="") for part in (game_name, tag))
    api = ".api.riotgames.com"
    platform = PLATFORM + api
    account = fetch("asia" + api, "/riot/account/v1/accounts/by-riot-id/" + encoded_id, token)
    puuid = account["puuid"]
    encoded_puuid = quote(puuid, safe="")
    profile = fetch(platform, "/lol/summoner/v4/summoners/by-puuid/" + encoded_puuid, token)
    league = fetch(platform, "/lol/league/v4/entries/by-puuid/" + encoded_puuid, token)
    mastery = fetch(platform, "/lol/champion-mastery/v4/champion-masteries/by-puuid/" + encoded_puuid + "/top?count=8", token)
    ddragon = "ddragon.leagueoflegends.com"
    version = fetch(ddragon, "/api/versions.json")[0]
    catalogue = fetch(ddragon, f"/cdn/{version}/data/en_US/champion.json")["data"]
    names = {int(champion["key"]): champion["name"] for champion in catalogue.values()}
    region = "sea" + api
    matches_path = "/lol/match/v5/matches/"
    ids = fetch(region, matches_path + f"by-puuid/{encoded_puuid}/ids?start=0&count={count}", token)
    matches = [match_summary(fetch(region, matches_path + quote(match_id, safe=""), token), puuid, names)
               for match_id in ids if match_id.startswith(PLATFORM.upper() + "_")]
    league_by_queue = {entry["queueType"]: entry for entry in league}
    ranks = []
    for queue_id, title in RANK_QUEUES.items():
        rank = league_by_queue.get(queue_id)
        entry = {"queue": title, "tier": "Unranked"}
        if rank:
            entry.update(tier=rank["tier"].title() + " " + rank["rank"],
                         lp=rank["leaguePoints"], wins=rank["wins"], losses=rank["losses"])
        ranks.append(entry)
    return {
        "riotId": account["gameName"] + "#" + account["tagLine"],
        "region": previous["region"],
        "platform": PLATFORM.upper(),
        "level": profile["summonerLevel"],
        "profileIconId": profile["profileIconId"],
        "assetVersion": version,
        "asOf": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": "Riot Games API",
        "sourceUrl": "https://developer.riotgames.com/docs/lol",
        "ranks": ranks,
        "mastery": [{"champion": names.get(item["championId"], str(item["championId"])),
                     "level": item["championLevel"], "points": item["championPoints"]} for item in mastery],
        "matches": matches,
    }


def update_snapshot(token, count, riot_id):
    previous = json.loads(STATS.read_text(encoding="utf-8"))
    previous["riotId"] = riot_id
    snapshot = refresh(previous, token, count)
    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=STATS.parent, delete=False) as pending:
        temporary = Path(pending.name)
        try:
            json.dump(snapshot, pending, ensure_ascii=False, indent=2)
            pending.write("\n")
            pending.close()
            temporary.replace(STATS)
        finally:
            temporary.unlink(missing_ok=True)
    return snapshot


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--count", type=int, default=30, choices=range(1, 51), metavar="1–50",
                        help="number of recent games to request (default: 30)")
    parser.add_argument("--riot-id", required=True, help="OCE Riot ID in GameName#TAG format")
    args = parser.parse_args()
    if not all(args.riot_id.split("#")) or args.riot_id.count("#") != 1:
        parser.error("Use a Riot ID in GameName#TAG format.")
    token = os.environ.get("RIOT_API_KEY") or getpass.getpass("Riot API key (hidden): ")
    if not token.strip():
        parser.exit(1, "A Riot API key is needed. The existing snapshot was kept.\n")
    try:
        snapshot = update_snapshot(token.strip(), args.count, args.riot_id.strip())
    except (RuntimeError, ValueError, KeyError, OSError) as error:
        parser.exit(1, f"{error} The existing snapshot was kept.\n")
    subprocess.run([sys.executable, str(ROOT / "sync-catalogue.py")], cwd=ROOT, check=True)
    print(f"Updated {snapshot['riotId']} with {len(snapshot['matches'])} recent OCE matches.")


if __name__ == "__main__":
    main()
