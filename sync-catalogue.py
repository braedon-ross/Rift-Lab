"""Embed the champion catalogue, player snapshot and draft data in Rift-Lab.html."""

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PAGE = ROOT / "Rift-Lab.html"
ROLES = {"Support", "ADC", "Mid", "Top", "Jungle"}
PORTRAIT = re.compile(
    r"^!\[[^\n]+\]\((https://ddragon\.leagueoflegends\.com/cdn/"
    r"\d+\.\d+\.\d+/img/champion/[A-Za-z0-9]+\.png)\)$",
    re.MULTILINE,
)


def read_champion(path):
    markdown = path.read_text(encoding="utf-8")
    heading, *sections = re.split(r"^## ", markdown, flags=re.MULTILINE)
    title = re.search(r"^# ([^\n]+)$", heading, re.MULTILINE)
    review = re.search(r"patch \*\*([^*]+)\*\* on ([^.]+)", heading)
    portrait = PORTRAIT.search(heading)
    if not title or not review or not portrait or not sections:
        raise ValueError(f"Missing champion heading, review date, portrait or role in {path.name}")

    notes = {}
    for section in sections:
        role, _, body = section.partition("\n")
        role = role.strip()
        paragraphs = body.strip().split("\n\n")
        if role not in ROLES or role in notes or len(paragraphs) < 2:
            raise ValueError(f"Invalid role {role!r} in {path.name}")
        links = re.findall(r"\[([^\]]+)\]\((https://[^\s)]+)\)", body)
        if not links:
            raise ValueError(f"Missing guide for {role} in {path.name}")
        notes[role] = {"text": paragraphs[0], "links": links}

    return {
        "id": path.stem,
        "name": title[1],
        "patch": review[1],
        "reviewed": review[2],
        "portrait": portrait[1],
        "notes": notes,
        "markdown": markdown,
    }


def embed(html, block_id, payload):
    pattern = re.compile(
        rf'(<script id="{block_id}" type="application/json">)\n.*?\n(</script>)',
        re.DOTALL,
    )
    data = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    updated, count = pattern.subn(lambda match: f"{match[1]}\n{data}\n{match[2]}", html)
    if count != 1:
        raise ValueError(f"Expected one {block_id} data block")
    return updated


def main():
    paths = [path for path in (ROOT / "champions").glob("*.md") if path.name != "README.md"]
    catalogue = sorted((read_champion(path) for path in paths), key=lambda entry: entry["name"].casefold())
    if not catalogue:
        raise ValueError("No champion files found")

    # Keep Markdown characters from being interpreted as closing HTML tags.
    stats = json.loads((ROOT / "player-stats.json").read_text(encoding="utf-8"))
    html = PAGE.read_text(encoding="utf-8")
    draft = json.loads((ROOT / "draft-data.json").read_text(encoding="utf-8"))
    updated = embed(embed(embed(html, "champion-catalogue", catalogue), "player-stats", stats), "draft-data", draft)
    if updated != html:
        pending = PAGE.with_suffix(".html.tmp")
        pending.write_text(updated, encoding="utf-8")
        pending.replace(PAGE)
    print(f"Synced {len(catalogue)} champions to {PAGE.name}.")


if __name__ == "__main__":
    main()
