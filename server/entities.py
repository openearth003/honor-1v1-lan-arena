"""Entity models and stat/combat calculation helpers for the 1v1 MOBA engine."""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any


def clamp(val: float, low: float, high: float) -> float:
    """Clamp a numeric value between low and high."""
    return max(low, min(high, val))


def dist(x1: float, y1: float, x2: float, y2: float) -> float:
    """Euclidean distance between two 2D points."""
    return math.hypot(x2 - x1, y2 - y1)


def compute_mitigated_damage(raw_damage: float, effective_defense: float) -> float:
    """Apply standard MOBA defense mitigation: damage * 100 / (100 + effective_defense)."""
    defense = max(0.0, effective_defense)
    return raw_damage * 100.0 / (100.0 + defense)


def next_exp_for_level(level: int, economy_cfg: dict[str, Any]) -> int:
    """Compute EXP required to advance from the given level."""
    max_level = int(economy_cfg.get("max_level", 15))
    if level >= max_level:
        return 0
    base = int(economy_cfg.get("base_exp_to_level", 100))
    growth = int(economy_cfg.get("exp_growth", 45))
    return base + (level - 1) * growth


@dataclass
class Hero:
    """Authoritative hero entity state."""

    id: str
    team: str
    hero_id: str
    name: str
    x: float
    y: float
    facing: float
    radius: float
    is_bot: bool = False

    # Resources & progression
    hp: float = 680.0
    max_hp: float = 680.0
    mp: float = 300.0
    max_mp: float = 300.0
    shield: float = 0.0
    shield_timer: float = 0.0

    level: int = 1
    exp: int = 0
    next_exp: int = 100
    gold: float = 0.0
    kills: int = 0
    deaths: int = 0
    cs: int = 0

    # Life & status flags
    alive: bool = True
    respawn_timer: float = 0.0
    recalling: bool = False
    recall_elapsed: float = 0.0
    recall_progress: float = 0.0
    in_bush: bool = False

    # Crowd control & debuffs
    stun_timer: float = 0.0
    slow_amount: float = 0.0
    slow_timer: float = 0.0
    armor_shred_amount: float = 0.0
    armor_shred_timer: float = 0.0

    # Passive & buff states
    attack_counter: int = 0  # ruirui_1 3rd-hit crit tracker
    speed_buff_pct: float = 0.0  # ruirui_2 passive move speed boost
    speed_buff_timer: float = 0.0

    # Computed stats
    ad: float = 78.0
    ap: float = 10.0
    armor: float = 24.0
    effective_armor: float = 24.0
    mr: float = 18.0
    move_speed: float = 245.0
    effective_move_speed: float = 245.0
    attack_speed: float = 1.05
    attack_range: float = 82.0
    hp_regen: float = 5.0
    mp_regen: float = 4.0
    crit_chance: float = 0.0
    cdr: float = 0.0

    # Cooldowns & items
    cooldowns: dict[str, float] = field(default_factory=lambda: {"Q": 0.0, "W": 0.0, "E": 0.0})
    max_cooldowns: dict[str, float] = field(default_factory=lambda: {"Q": 5.5, "W": 7.0, "E": 18.0})
    attack_cooldown: float = 0.0
    items: list[str] = field(default_factory=list)

    # Action / input state
    action_state: str = "idle"
    action_timer: float = 0.0
    move_dir: tuple[float, float] = (0.0, 0.0)
    move_target: tuple[float, float] | None = None
    attack_pressed: bool = False
    aim_x: float = 0.0
    aim_y: float = 450.0
    last_input_seq: int = 0

    # Combat attribution
    last_attacker_id: str | None = None
    last_damaged_time: float = -999.0

    # Bot internal state
    bot_buy_cooldown: float = 0.0
    bot_strafe_phase: float = 0.0

    @property
    def stunned(self) -> bool:
        return self.stun_timer > 0.0

    def recalculate_stats(self, config: dict[str, Any], preserve_ratios: bool = True) -> None:
        """Recompute stats from base hero config, level scaling, items, buffs, and debuffs."""
        hero_cfg = config["heroes"][self.hero_id]
        base = hero_cfg["stats"]
        lvl_bonus = max(0, self.level - 1)

        prev_max_hp = self.max_hp
        prev_max_mp = self.max_mp

        new_max_hp = base["hp"] + lvl_bonus * base["hp_per_level"]
        new_max_mp = base["mp"] + lvl_bonus * base["mp_per_level"]
        ad = base["ad"] + lvl_bonus * base["ad_per_level"]
        ap = base["ap"] + lvl_bonus * base["ap_per_level"]
        armor = base["armor"] + lvl_bonus * base["armor_per_level"]
        mr = base["mr"] + lvl_bonus * base["mr_per_level"]
        move_speed = float(base["move_speed"])
        attack_speed = float(base["attack_speed"])
        crit_chance = 0.0
        cdr = 0.0

        shop_map = {item["id"]: item for item in config.get("shop_items", [])}
        for item_id in self.items:
            item = shop_map.get(item_id)
            if not item:
                continue
            stats = item.get("stats", {})
            new_max_hp += stats.get("hp", 0.0)
            ad += stats.get("ad", 0.0)
            ap += stats.get("ap", 0.0)
            armor += stats.get("armor", 0.0)
            mr += stats.get("mr", 0.0)
            move_speed += stats.get("move_speed", 0.0)
            attack_speed += stats.get("attack_speed", 0.0)
            crit_chance += stats.get("crit", 0.0)
            cdr += stats.get("cdr", 0.0)

        self.max_hp = float(new_max_hp)
        self.max_mp = float(new_max_mp)
        if preserve_ratios and self.alive:
            if self.max_hp > prev_max_hp:
                self.hp += self.max_hp - prev_max_hp
            if self.max_mp > prev_max_mp:
                self.mp += self.max_mp - prev_max_mp
        self.hp = clamp(self.hp, 0.0, self.max_hp)
        self.mp = clamp(self.mp, 0.0, self.max_mp)

        self.ad = float(ad)
        self.ap = float(ap)
        self.armor = float(armor)
        self.mr = float(mr)
        self.move_speed = float(move_speed)
        self.attack_speed = float(attack_speed)
        self.attack_range = float(base["attack_range"])
        self.hp_regen = float(base["hp_regen"])
        self.mp_regen = float(base["mp_regen"])
        self.crit_chance = clamp(crit_chance, 0.0, 1.0)
        self.cdr = clamp(cdr, 0.0, 0.40)

        # Effective armor with shred debuff
        shred = self.armor_shred_amount if self.armor_shred_timer > 0.0 else 0.0
        self.effective_armor = max(0.0, self.armor * (1.0 - shred))

        # Effective move speed with buff and slow
        speed_mult = 1.0
        if self.speed_buff_timer > 0.0:
            speed_mult += self.speed_buff_pct
        if self.slow_timer > 0.0:
            speed_mult *= max(0.2, 1.0 - self.slow_amount)
        self.effective_move_speed = max(60.0, self.move_speed * speed_mult)

        # Effective skill cooldowns
        skills = hero_cfg["skills"]
        for slot in ("Q", "W", "E"):
            base_cd = float(skills[slot]["cooldown"])
            self.max_cooldowns[slot] = round(base_cd * (1.0 - self.cdr), 2)

        self.next_exp = next_exp_for_level(self.level, config["economy"])


@dataclass
class Minion:
    """Lane minion entity."""

    id: str
    team: str
    kind: str  # "melee" | "cannon"
    x: float
    y: float
    facing: float
    hp: float
    max_hp: float
    attack: float
    range: float
    speed: float
    radius: float
    attack_interval: float
    gold_reward: int
    exp_reward: int
    attack_cooldown: float = 0.0
    alive: bool = True
    armor_shred_amount: float = 0.0
    armor_shred_timer: float = 0.0
    slow_amount: float = 0.0
    slow_timer: float = 0.0
    stun_timer: float = 0.0
    last_attacker_id: str | None = None

    @property
    def effective_speed(self) -> float:
        if self.slow_timer > 0.0:
            return max(40.0, self.speed * (1.0 - self.slow_amount))
        return self.speed


@dataclass
class Tower:
    """Defensive lane tower."""

    id: str
    team: str
    x: float
    y: float
    hp: float
    max_hp: float
    attack: float
    range: float
    radius: float
    attack_interval: float
    attack_cooldown: float = 0.0
    target_id: str | None = None
    aggro_hero_id: str | None = None
    alive: bool = True


@dataclass
class Crystal:
    """Base crystal objective."""

    id: str
    team: str
    x: float
    y: float
    hp: float
    max_hp: float
    radius: float
    alive: bool = True


@dataclass
class Projectile:
    """Moving projectile entity (basic attacks, skills, tower/cannon shots)."""

    id: str
    team: str
    owner_id: str
    kind: str  # "basic_magic" | "skill_Q" | "tower_shot" | "minion_shot"
    x: float
    y: float
    vx: float
    vy: float
    speed: float
    radius: float
    color: str
    damage: float
    damage_type: str  # "physical" | "magic" | "tower"
    target_id: str | None = None  # non-None for homing shots
    max_distance: float = 500.0
    traveled: float = 0.0
    crit: bool = False
    is_skill: bool = False
    alive: bool = True


@dataclass
class Zone:
    """Ground AoE / lingering skill effect zone."""

    id: str
    team: str
    owner_id: str
    kind: str  # "W_frost" | "E_meteor" | "E_sword" | "E_judge" | "W_shield"
    x: float
    y: float
    radius: float
    elapsed: float
    duration: float
    trigger_time: float
    active: bool = False
    triggered: bool = False
    follow_owner: bool = False
    skill_data: dict[str, Any] = field(default_factory=dict)
    owner_ad: float = 0.0
    owner_ap: float = 0.0
    alive: bool = True


@dataclass
class HealRune:
    """Center lane heal rune."""

    id: str
    x: float
    y: float
    radius: float
    heal_hp: float
    heal_mp: float
    respawn_sec: float
    active: bool = False
    respawn_timer: float = 15.0


def apply_damage_to_hero(
    target: Hero,
    raw_damage: float,
    damage_type: str,
    attacker_id: str | None = None,
    current_time: float = 0.0,
) -> tuple[float, float]:
    """
    Apply defense mitigation, yangyang_1 <50% HP 10% reduction, and shield absorption.
    Returns (total_post_mitigation_damage, hp_damage).
    """
    if not target.alive or raw_damage <= 0.0:
        return (0.0, 0.0)

    if damage_type in ("physical", "tower"):
        mitigated = compute_mitigated_damage(raw_damage, target.effective_armor)
    elif damage_type == "magic":
        mitigated = compute_mitigated_damage(raw_damage, target.mr)
    else:
        mitigated = raw_damage

    # Passive: yangyang_1 均衡之道 — 10% damage reduction when HP < 50%
    if target.hero_id == "yangyang_1" and target.hp < target.max_hp * 0.5:
        mitigated *= 0.90

    mitigated = max(1.0, mitigated)

    # Shield absorption
    absorbed = 0.0
    if target.shield > 0.0:
        absorbed = min(target.shield, mitigated)
        target.shield -= absorbed
        if target.shield <= 0.01:
            target.shield = 0.0
            target.shield_timer = 0.0

    hp_dmg = mitigated - absorbed
    target.hp = max(0.0, target.hp - hp_dmg)

    # Taking damage interrupts recall
    if target.recalling:
        target.recalling = False
        target.recall_elapsed = 0.0
        target.recall_progress = 0.0

    if attacker_id:
        target.last_attacker_id = attacker_id
        target.last_damaged_time = current_time

    return (mitigated, hp_dmg)


def heal_hero(hero: Hero, amount: float, events: list[dict[str, Any]] | None = None) -> float:
    """Heal a living hero and optionally emit a heal damage event."""
    if not hero.alive or amount <= 0.0:
        return 0.0
    before = hero.hp
    hero.hp = min(hero.max_hp, hero.hp + amount)
    healed = hero.hp - before
    if events is not None and healed >= 1.0:
        events.append({
            "type": "damage",
            "x": round(hero.x, 1),
            "y": round(hero.y - 24, 1),
            "amount": int(round(healed)),
            "damage_type": "heal",
            "crit": False,
            "target_id": hero.id,
        })
    return healed


def grant_exp(
    hero: Hero,
    amount: int,
    config: dict[str, Any],
    events: list[dict[str, Any]],
) -> None:
    """Grant EXP to a hero and process level-ups up to max_level."""
    economy = config["economy"]
    max_level = int(economy.get("max_level", 15))
    if hero.level >= max_level or amount <= 0:
        return

    hero.exp += int(amount)
    leveled_up = False
    while hero.level < max_level:
        req = next_exp_for_level(hero.level, economy)
        if req <= 0 or hero.exp < req:
            break
        hero.exp -= req
        hero.level += 1
        leveled_up = True

    if hero.level >= max_level:
        hero.exp = 0

    if leveled_up:
        hero.recalculate_stats(config, preserve_ratios=True)
        events.append({
            "type": "vfx",
            "kind": "level_up",
            "x": round(hero.x, 1),
            "y": round(hero.y, 1),
            "tx": round(hero.x, 1),
            "ty": round(hero.y - 40, 1),
            "team": hero.team,
            "text": f"Lv.{hero.level}",
        })
    else:
        hero.next_exp = next_exp_for_level(hero.level, economy)
