"""Authoritative 30Hz 1v1 MOBA game simulation engine."""
from __future__ import annotations

import math
from typing import Any

from server.combat import CombatSystem
from server.entities import (
    Crystal,
    HealRune,
    Hero,
    Minion,
    Projectile,
    Tower,
    Zone,
    dist,
    heal_hero,
)


class GameEngine:
    """Authoritative game simulation running at 30Hz."""

    def __init__(self, config: dict[str, Any], players: dict[str, dict[str, Any]]) -> None:
        """
        Initialize match state from config and player specs.
        `players` maps "blue" / "red" -> {"id", "name", "hero_id", "is_bot"}.
        """
        self.config = config
        self.tick: int = 0
        self.time: float = 0.0
        self.phase: str = "playing"
        self.winner: str | None = None

        self._next_entity_seq: int = 0
        self.events: list[dict[str, Any]] = []

        self.heroes: dict[str, Hero] = {}
        self.minions: list[Minion] = []
        self.towers: dict[str, Tower] = {}
        self.crystals: dict[str, Crystal] = {}
        self.projectiles: list[Projectile] = []
        self.zones: list[Zone] = []

        self.wave_timer: float = float(config["minions"]["first_wave_delay"])

        # Initialize towers & crystals
        map_cfg = config["map"]
        for team in ("blue", "red"):
            t_cfg = map_cfg["towers"][team]
            self.towers[team] = Tower(
                id=t_cfg["id"],
                team=team,
                x=float(t_cfg["x"]),
                y=float(t_cfg["y"]),
                hp=float(t_cfg["max_hp"]),
                max_hp=float(t_cfg["max_hp"]),
                attack=float(t_cfg["attack"]),
                range=float(t_cfg["range"]),
                radius=float(t_cfg["radius"]),
                attack_interval=float(t_cfg["attack_interval"]),
            )
            c_cfg = map_cfg["crystals"][team]
            self.crystals[team] = Crystal(
                id=c_cfg["id"],
                team=team,
                x=float(c_cfg["x"]),
                y=float(c_cfg["y"]),
                hp=float(c_cfg["max_hp"]),
                max_hp=float(c_cfg["max_hp"]),
                radius=float(c_cfg["radius"]),
            )

        # Initialize heal rune
        hr_cfg = map_cfg["heal_rune"]
        self.heal_rune = HealRune(
            id="heal_rune",
            x=float(hr_cfg["x"]),
            y=float(hr_cfg["y"]),
            radius=float(hr_cfg["radius"]),
            heal_hp=float(hr_cfg["heal_hp"]),
            heal_mp=float(hr_cfg["heal_mp"]),
            respawn_sec=float(hr_cfg["respawn_sec"]),
            active=False,
            respawn_timer=float(hr_cfg["first_spawn_sec"]),
        )

        # Initialize heroes at team fountains
        for team in ("blue", "red"):
            p = players[team]
            hero_id = p["hero_id"]
            h_cfg = config["heroes"][hero_id]
            fountain = map_cfg["fountains"][team]
            spawn_x = float(fountain["x"]) + (45.0 if team == "blue" else -45.0)
            spawn_y = float(fountain["y"])
            facing = 0.0 if team == "blue" else math.pi

            hero = Hero(
                id=p["id"],
                team=team,
                hero_id=hero_id,
                name=p["name"],
                x=spawn_x,
                y=spawn_y,
                facing=facing,
                radius=float(h_cfg["radius"]),
                is_bot=bool(p.get("is_bot", False)),
                gold=300.0,
                aim_x=spawn_x + (150.0 if team == "blue" else -150.0),
                aim_y=spawn_y,
            )
            hero.recalculate_stats(config, preserve_ratios=False)
            hero.hp = hero.max_hp
            hero.mp = hero.max_mp
            self.heroes[team] = hero

        self.combat = CombatSystem(self)

    # ------------------------------------------------------------------
    # Entity lookup & spawning helpers
    # ------------------------------------------------------------------
    def _new_id(self, prefix: str) -> str:
        self._next_entity_seq += 1
        return f"{prefix}_{self._next_entity_seq}"

    def get_hero_by_team(self, team: str) -> Hero | None:
        return self.heroes.get(team)

    def get_hero_by_id(self, hero_id: str) -> Hero | None:
        for h in self.heroes.values():
            if h.id == hero_id:
                return h
        return None

    def spawn_projectile(
        self,
        *,
        team: str,
        owner_id: str,
        kind: str,
        x: float,
        y: float,
        vx: float,
        vy: float,
        speed: float,
        radius: float,
        color: str,
        damage: float,
        damage_type: str,
        target_id: str | None = None,
        max_distance: float = 500.0,
        crit: bool = False,
        is_skill: bool = False,
    ) -> Projectile:
        proj = Projectile(
            id=self._new_id("proj"),
            team=team,
            owner_id=owner_id,
            kind=kind,
            x=x,
            y=y,
            vx=vx,
            vy=vy,
            speed=speed,
            radius=radius,
            color=color,
            damage=damage,
            damage_type=damage_type,
            target_id=target_id,
            max_distance=max_distance,
            crit=crit,
            is_skill=is_skill,
        )
        self.projectiles.append(proj)
        return proj

    def spawn_zone(
        self,
        *,
        team: str,
        owner_id: str,
        kind: str,
        x: float,
        y: float,
        radius: float,
        trigger_time: float,
        duration: float,
        active: bool,
        triggered: bool,
        follow_owner: bool = False,
        skill_data: dict[str, Any] | None = None,
        owner_ad: float = 0.0,
        owner_ap: float = 0.0,
    ) -> Zone:
        zone = Zone(
            id=self._new_id("zone"),
            team=team,
            owner_id=owner_id,
            kind=kind,
            x=x,
            y=y,
            radius=radius,
            elapsed=0.0,
            duration=duration,
            trigger_time=trigger_time,
            active=active,
            triggered=triggered,
            follow_owner=follow_owner,
            skill_data=skill_data or {},
            owner_ad=owner_ad,
            owner_ap=owner_ap,
        )
        self.zones.append(zone)
        return zone

    def _spawn_minion_wave(self) -> None:
        m_cfg = self.config["minions"]
        lane_y = float(self.config["map"]["lane_center_y"])
        for team in ("blue", "red"):
            base_x = 320.0 if team == "blue" else 2080.0
            back_x = 275.0 if team == "blue" else 2125.0
            facing = 0.0 if team == "blue" else math.pi
            specs = [
                ("melee", base_x, lane_y - 26.0),
                ("melee", base_x, lane_y + 26.0),
                ("cannon", back_x, lane_y),
            ]
            for kind, sx, sy in specs:
                cfg = m_cfg[kind]
                self.minions.append(
                    Minion(
                        id=self._new_id("m"),
                        team=team,
                        kind=kind,
                        x=sx,
                        y=sy,
                        facing=facing,
                        hp=float(cfg["hp"]),
                        max_hp=float(cfg["hp"]),
                        attack=float(cfg["attack"]),
                        range=float(cfg["range"]),
                        speed=float(cfg["speed"]),
                        radius=float(cfg["radius"]),
                        attack_interval=float(cfg["attack_interval"]),
                        gold_reward=int(cfg["gold_reward"]),
                        exp_reward=int(cfg["exp_reward"]),
                    )
                )

    # ------------------------------------------------------------------
    # Client input handlers
    # ------------------------------------------------------------------
    def handle_player_input(self, team: str, msg: dict[str, Any]) -> None:
        hero = self.heroes.get(team)
        if hero is None or self.phase != "playing":
            return

        seq = msg.get("seq")
        if isinstance(seq, int):
            if seq < hero.last_input_seq:
                return
            hero.last_input_seq = seq

        raw_dir = msg.get("move_dir")
        if isinstance(raw_dir, (list, tuple)) and len(raw_dir) == 2:
            dx = float(raw_dir[0])
            dy = float(raw_dir[1])
            if math.hypot(dx, dy) > 0.05:
                hero.move_dir = (dx, dy)
                hero.move_target = None
            else:
                hero.move_dir = (0.0, 0.0)
                raw_target = msg.get("move_target")
                if isinstance(raw_target, (list, tuple)) and len(raw_target) == 2:
                    hero.move_target = (float(raw_target[0]), float(raw_target[1]))
        else:
            raw_target = msg.get("move_target")
            if isinstance(raw_target, (list, tuple)) and len(raw_target) == 2:
                hero.move_target = (float(raw_target[0]), float(raw_target[1]))

        if "attack" in msg:
            hero.attack_pressed = bool(msg["attack"])
        if "aim_x" in msg and "aim_y" in msg:
            hero.aim_x = float(msg["aim_x"])
            hero.aim_y = float(msg["aim_y"])

    def handle_cast_skill(self, team: str, msg: dict[str, Any]) -> None:
        hero = self.heroes.get(team)
        if hero is None or self.phase != "playing":
            return
        slot = str(msg.get("slot", "")).upper()
        tx = float(msg.get("target_x", hero.aim_x))
        ty = float(msg.get("target_y", hero.aim_y))
        self.combat.cast_skill(hero, slot, tx, ty)

    def handle_recall(self, team: str) -> None:
        hero = self.heroes.get(team)
        if hero is None or self.phase != "playing":
            return
        if not hero.alive or hero.stunned or hero.recalling:
            return
        hero.recalling = True
        hero.recall_elapsed = 0.0
        hero.recall_progress = 0.0
        hero.move_dir = (0.0, 0.0)
        hero.move_target = None
        hero.action_state = "recalling"

    def handle_buy_item(self, team: str, msg: dict[str, Any]) -> str | None:
        """Attempt to purchase an item. Returns error message string or None on success."""
        hero = self.heroes.get(team)
        if hero is None or self.phase != "playing":
            return "当前不在对战中"
        item_id = str(msg.get("item_id", ""))
        shop_map = {item["id"]: item for item in self.config["shop_items"]}
        item = shop_map.get(item_id)
        if item is None:
            return "未知装备"
        if len(hero.items) >= 6:
            return "装备栏已满（最多6件）"
        cost = float(item["cost"])
        if hero.gold < cost:
            return "金币不足"

        hero.gold -= cost
        hero.items.append(item_id)
        hero.recalculate_stats(self.config, preserve_ratios=True)
        return None

    # ------------------------------------------------------------------
    # Simulation step (30Hz)
    # ------------------------------------------------------------------
    def step(self, dt: float) -> None:
        """Advance authoritative simulation by dt seconds."""
        self.events = []
        if self.phase == "ended":
            return

        self.tick += 1
        self.time += dt

        # Minion wave spawning
        self.wave_timer -= dt
        if self.wave_timer <= 0.0:
            self._spawn_minion_wave()
            self.wave_timer += float(self.config["minions"]["wave_interval"])

        # Bot sparring AI
        for hero in self.heroes.values():
            if hero.is_bot:
                self.combat.update_bot(hero, dt)

        # Heroes update
        for hero in self.heroes.values():
            self._update_hero(hero, dt)

        # Heal rune
        self._update_heal_rune(dt)

        # Minions, towers, projectiles, zones
        self.combat.update_minions(dt)
        self.combat.update_towers(dt)
        self.combat.update_projectiles(dt)
        self.combat.update_zones(dt)

    def _update_hero(self, hero: Hero, dt: float) -> None:
        economy = self.config["economy"]
        map_cfg = self.config["map"]
        fountain = map_cfg["fountains"][hero.team]

        # Passive gold income
        hero.gold += float(economy["passive_gold_per_sec"]) * dt

        # Cooldowns always tick down
        for slot in ("Q", "W", "E"):
            if hero.cooldowns[slot] > 0.0:
                hero.cooldowns[slot] = max(0.0, hero.cooldowns[slot] - dt)
        if hero.attack_cooldown > 0.0:
            hero.attack_cooldown = max(0.0, hero.attack_cooldown - dt)
        if hero.action_timer > 0.0:
            hero.action_timer = max(0.0, hero.action_timer - dt)

        if not hero.alive:
            hero.respawn_timer = max(0.0, hero.respawn_timer - dt)
            if hero.respawn_timer <= 0.0:
                hero.alive = True
                hero.respawn_timer = 0.0
                hero.x = float(fountain["x"]) + (45.0 if hero.team == "blue" else -45.0)
                hero.y = float(fountain["y"])
                hero.facing = 0.0 if hero.team == "blue" else math.pi
                hero.recalculate_stats(self.config, preserve_ratios=False)
                hero.hp = hero.max_hp
                hero.mp = hero.max_mp
                hero.shield = 0.0
                hero.action_state = "idle"
            return

        # Debuff & buff timers
        if hero.stun_timer > 0.0:
            hero.stun_timer = max(0.0, hero.stun_timer - dt)
        if hero.slow_timer > 0.0:
            hero.slow_timer = max(0.0, hero.slow_timer - dt)
            if hero.slow_timer <= 0.0:
                hero.slow_amount = 0.0
        if hero.armor_shred_timer > 0.0:
            hero.armor_shred_timer = max(0.0, hero.armor_shred_timer - dt)
            if hero.armor_shred_timer <= 0.0:
                hero.armor_shred_amount = 0.0
        if hero.speed_buff_timer > 0.0:
            hero.speed_buff_timer = max(0.0, hero.speed_buff_timer - dt)
            if hero.speed_buff_timer <= 0.0:
                hero.speed_buff_pct = 0.0
        if hero.shield_timer > 0.0:
            hero.shield_timer = max(0.0, hero.shield_timer - dt)
            if hero.shield_timer <= 0.0:
                hero.shield = 0.0

        hero.recalculate_stats(self.config, preserve_ratios=True)

        # Base regen & fountain regen
        hero.hp = min(hero.max_hp, hero.hp + hero.hp_regen * dt)
        hero.mp = min(hero.max_mp, hero.mp + hero.mp_regen * dt)
        if dist(hero.x, hero.y, float(fountain["x"]), float(fountain["y"])) <= float(fountain["radius"]):
            hero.hp = min(hero.max_hp, hero.hp + float(fountain["heal_per_sec"]) * dt)
            hero.mp = min(hero.max_mp, hero.mp + float(fountain["mana_per_sec"]) * dt)

        # Bush detection
        hero.in_bush = any(
            abs(hero.x - float(b["x"])) <= float(b["w"]) * 0.5
            and abs(hero.y - float(b["y"])) <= float(b["h"]) * 0.5
            for b in map_cfg["bushes"]
        )

        if hero.stunned:
            hero.recalling = False
            hero.recall_elapsed = 0.0
            hero.recall_progress = 0.0
            if hero.action_timer <= 0.0:
                hero.action_state = "idle"
            return

        # Movement (move_dir overrides move_target)
        moved = False
        dx_dir, dy_dir = hero.move_dir
        mag = math.hypot(dx_dir, dy_dir)
        if mag > 0.05:
            hero.move_target = None
            ux, uy = dx_dir / mag, dy_dir / mag
            step_dist = hero.effective_move_speed * dt
            nx, ny = self.combat.push_out_of_structures(
                hero.x + ux * step_dist, hero.y + uy * step_dist, hero.radius
            )
            hero.x, hero.y = nx, ny
            hero.facing = math.atan2(uy, ux)
            moved = True
        elif hero.move_target is not None:
            tx, ty = hero.move_target
            dx = tx - hero.x
            dy = ty - hero.y
            d_target = math.hypot(dx, dy)
            step_dist = hero.effective_move_speed * dt
            if d_target <= 4.0 or d_target <= step_dist:
                nx, ny = self.combat.push_out_of_structures(tx, ty, hero.radius)
                hero.x, hero.y = nx, ny
                hero.move_target = None
                moved = True
            else:
                ux, uy = dx / d_target, dy / d_target
                nx, ny = self.combat.push_out_of_structures(
                    hero.x + ux * step_dist, hero.y + uy * step_dist, hero.radius
                )
                hero.x, hero.y = nx, ny
                hero.facing = math.atan2(uy, ux)
                moved = True

        if moved:
            hero.recalling = False
            hero.recall_elapsed = 0.0
            hero.recall_progress = 0.0
            if hero.action_timer <= 0.0:
                hero.action_state = "moving"
        elif hero.recalling:
            recall_sec = float(economy["recall_channel_sec"])
            hero.recall_elapsed += dt
            hero.recall_progress = min(1.0, hero.recall_elapsed / recall_sec)
            hero.action_state = "recalling"
            if hero.recall_elapsed >= recall_sec:
                hero.x = float(fountain["x"]) + (45.0 if hero.team == "blue" else -45.0)
                hero.y = float(fountain["y"])
                hero.recalling = False
                hero.recall_elapsed = 0.0
                hero.recall_progress = 0.0
                hero.move_target = None
                hero.action_state = "idle"
                self.events.append({
                    "type": "vfx",
                    "kind": "shield",
                    "x": round(hero.x, 1),
                    "y": round(hero.y, 1),
                    "tx": round(hero.x, 1),
                    "ty": round(hero.y, 1),
                    "team": hero.team,
                    "text": "回城",
                })
        elif hero.action_timer <= 0.0:
            hero.action_state = "idle"

        # Basic attack
        if hero.attack_pressed:
            self.combat.perform_basic_attack(hero)

    def _update_heal_rune(self, dt: float) -> None:
        rune = self.heal_rune
        if not rune.active:
            rune.respawn_timer = max(0.0, rune.respawn_timer - dt)
            if rune.respawn_timer <= 0.0:
                rune.active = True
                rune.respawn_timer = 0.0
            return

        for hero in self.heroes.values():
            if hero.alive and dist(hero.x, hero.y, rune.x, rune.y) <= rune.radius + hero.radius:
                heal_hero(hero, rune.heal_hp, self.events)
                hero.mp = min(hero.max_mp, hero.mp + rune.heal_mp)
                rune.active = False
                rune.respawn_timer = rune.respawn_sec
                break

    # ------------------------------------------------------------------
    # Snapshot serialization
    # ------------------------------------------------------------------
    def serialize_state(self) -> dict[str, Any]:
        """Serialize the current authoritative game state matching docs/architecture.md."""
        return {
            "type": "game_state",
            "tick": self.tick,
            "time": round(self.time, 2),
            "phase": self.phase,
            "winner": self.winner,
            "heroes": [
                {
                    "id": h.id,
                    "team": h.team,
                    "hero_id": h.hero_id,
                    "name": h.name,
                    "x": round(h.x, 1),
                    "y": round(h.y, 1),
                    "facing": round(h.facing, 3),
                    "radius": h.radius,
                    "hp": int(round(h.hp)),
                    "max_hp": int(round(h.max_hp)),
                    "mp": int(round(h.mp)),
                    "max_mp": int(round(h.max_mp)),
                    "shield": int(round(h.shield)),
                    "level": h.level,
                    "exp": h.exp,
                    "next_exp": h.next_exp,
                    "gold": int(h.gold),
                    "kills": h.kills,
                    "deaths": h.deaths,
                    "cs": h.cs,
                    "alive": h.alive,
                    "respawn_timer": round(h.respawn_timer, 1),
                    "recalling": h.recalling,
                    "recall_progress": round(h.recall_progress, 3),
                    "in_bush": h.in_bush,
                    "stunned": h.stunned,
                    "ad": int(round(h.ad)),
                    "ap": int(round(h.ap)),
                    "armor": int(round(h.effective_armor)),
                    "mr": int(round(h.mr)),
                    "move_speed": int(round(h.effective_move_speed)),
                    "cooldowns": {k: round(v, 2) for k, v in h.cooldowns.items()},
                    "max_cooldowns": dict(h.max_cooldowns),
                    "items": list(h.items),
                    "action_state": h.action_state,
                    "action_timer": round(h.action_timer, 2),
                }
                for h in (self.heroes["blue"], self.heroes["red"])
            ],
            "minions": [
                {
                    "id": m.id,
                    "team": m.team,
                    "kind": m.kind,
                    "x": round(m.x, 1),
                    "y": round(m.y, 1),
                    "facing": round(m.facing, 3),
                    "hp": int(round(m.hp)),
                    "max_hp": int(round(m.max_hp)),
                    "radius": m.radius,
                }
                for m in self.minions
                if m.alive
            ],
            "towers": [
                {
                    "id": t.id,
                    "team": t.team,
                    "x": round(t.x, 1),
                    "y": round(t.y, 1),
                    "hp": int(round(t.hp)),
                    "max_hp": int(round(t.max_hp)),
                    "range": t.range,
                    "radius": t.radius,
                    "target_id": t.target_id,
                    "alive": t.alive,
                }
                for t in (self.towers["blue"], self.towers["red"])
            ],
            "crystals": [
                {
                    "id": c.id,
                    "team": c.team,
                    "x": round(c.x, 1),
                    "y": round(c.y, 1),
                    "hp": int(round(c.hp)),
                    "max_hp": int(round(c.max_hp)),
                    "radius": c.radius,
                    "alive": c.alive,
                }
                for c in (self.crystals["blue"], self.crystals["red"])
            ],
            "projectiles": [
                {
                    "id": p.id,
                    "team": p.team,
                    "kind": p.kind,
                    "x": round(p.x, 1),
                    "y": round(p.y, 1),
                    "vx": round(p.vx, 1),
                    "vy": round(p.vy, 1),
                    "radius": p.radius,
                    "color": p.color,
                }
                for p in self.projectiles
                if p.alive
            ],
            "zones": [
                {
                    "id": z.id,
                    "team": z.team,
                    "kind": z.kind,
                    "x": round(z.x, 1),
                    "y": round(z.y, 1),
                    "radius": z.radius,
                    "elapsed": round(z.elapsed, 2),
                    "duration": round(z.duration, 2),
                    "active": z.active,
                }
                for z in self.zones
                if z.alive
            ],
            "runes": [
                {
                    "id": self.heal_rune.id,
                    "x": round(self.heal_rune.x, 1),
                    "y": round(self.heal_rune.y, 1),
                    "active": self.heal_rune.active,
                    "respawn_timer": round(self.heal_rune.respawn_timer, 1),
                }
            ],
            "events": list(self.events),
        }
