"""Shared protocol & config loader contract for the server core."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
CONFIG_PATH = ROOT_DIR / "shared" / "game_config.json"
CLIENT_DIR = ROOT_DIR / "client"


def load_game_config() -> dict[str, Any]:
    """Load the authoritative shared game configuration."""
    with CONFIG_PATH.open("r", encoding="utf-8") as f:
        return json.load(f)


HERO_IDS = ("ruirui_1", "ruirui_2", "yangyang_1")
TEAMS = ("blue", "red")
SKILL_SLOTS = ("Q", "W", "E")
