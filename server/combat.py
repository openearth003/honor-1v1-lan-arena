"""Combat, skill casting, minion/tower AI, and sparring bot AI for the 1v1 MOBA engine."""
from __future__ import annotations

import math
import random
from typing import TYPE_CHECKING, Any

from server.entities import (
    Crystal,
    Hero,
    Minion,
    Projectile,
    Tower,
    Zone,
    apply_damage_to_hero,
    clamp,
    dist,
    grant_exp,
    heal_hero,
)

if TYPE_CHECKING:
    from server.engine import GameEngine


def other_team(team: str) -> str:
    """Return the opposing team identifier."""
    return "red" if team == "blue" else "blue"


def segment_circle_hit(
    ax: float, ay: float, bx: float, by: float, cx: float, cy: float, radius: float
) -> bool:
    """Return True if circle (cx, cy, radius) intersects line segment AB."""
    dx = bx - ax
    dy = by - ay
    len_sq = dx * dx + dy * dy
    if len_sq <= 1e-6:
        return dist(ax, ay, cx, cy) <= radius
    t = clamp(((cx - ax) * dx + (cy - ay) * dy) / len_sq, 0.0, 1.0)
    proj_x = ax + t * dx
    proj_y = ay + t * dy
    return dist(proj_x, proj_y, cx, cy) <= radius


def normalize_angle(angle: float) -> float:
    """Normalize radians to [-pi, pi]."""
    while angle > math.pi:
        angle -= 2.0 * math.pi
    while angle < -math.pi:
        angle += 2.0 * math.pi
    return angle


class CombatSystem:
    """Handles all combat interactions, skills, AI units, and bot sparring logic."""

    def __init__(self, engine: GameEngine) -> None:
        self.engine = engine

    # ------------------------------------------------------------------
    # Spatial & visibility helpers
    # ------------------------------------------------------------------
    def clamp_to_lane(self, x: float, y: float, radius: float) -> tuple[float, float]:
        """Clamp entity coordinates inside playable map & lane bounds."""
        m = self.engine.config["map"]
        cx = clamp(x, radius, float(m["width"]) - radius)
        cy = clamp(y, float(m["lane_y_min"]) + radius, float(m["lane_y_max"]) - radius)
        return cx, cy

    def push_out_of_structures(self, x: float, y: float, radius: float) -> tuple[float, float]:
        """Resolve overlap with alive towers and crystals."""
        structs: list[Tower | Crystal] = [
            t for t in self.engine.towers.values() if t.alive
        ] + [
            c for c in self.engine.crystals.values() if c.alive
        ]
        for s in structs:
            dx = x - s.x
            dy = y - s.y
            d = math.hypot(dx, dy)
            min_d = radius + s.radius
            if d < min_d:
                if d < 1e-4:
                    nx, ny = (1.0 if s.team == "blue" else -1.0), 0.0
                else:
                    nx, ny = dx / d, dy / d
                x = s.x + nx * min_d
                y = s.y + ny * min_d
        return self.clamp_to_lane(x, y, radius)

    def can_see_hero(self, observer: Hero | Minion, target: Hero) -> bool:
        """Check whether observer has vision of target hero (bush stealth check)."""
        if not target.in_bush:
            return True
        if isinstance(observer, Hero) and observer.in_bush:
            # Same bush check if close enough
            if dist(observer.x, observer.y, target.x, target.y) <= 280.0:
                return True
        return dist(observer.x, observer.y, target.x, target.y) <= 95.0

    # ------------------------------------------------------------------
    # Damage & kill resolution
    # ------------------------------------------------------------------
    def deal_damage(
        self,
        attacker: Hero | Minion | Tower | None,
        target: Hero | Minion | Tower | Crystal,
        raw_damage: float,
        damage_type: str,
        crit: bool = False,
        is_skill: bool = False,
    ) -> float:
        """Apply damage to any target entity and emit events, rewards, and tower aggro."""
        if not target.alive or raw_damage <= 0.0:
            return 0.0

        eng = self.engine
        attacker_hero = attacker if isinstance(attacker, Hero) else None
        attacker_id = attacker.id if attacker is not None else None

        if isinstance(target, Hero):
            dealt, _ = apply_damage_to_hero(
                target,
                raw_damage,
                damage_type,
                attacker_id=attacker_id,
                current_time=eng.time,
            )
            if dealt <= 0.0:
                return 0.0

            eng.events.append({
                "type": "damage",
                "x": round(target.x, 1),
                "y": round(target.y - 26, 1),
                "amount": int(round(dealt)),
                "damage_type": damage_type,
                "crit": crit,
                "target_id": target.id,
            })

            # Tower aggro switch: if enemy hero damages allied hero inside tower range
            if attacker_hero is not None and attacker_hero.team != target.team:
                tower = eng.towers.get(target.team)
                if tower and tower.alive:
                    atk_in_range = dist(attacker_hero.x, attacker_hero.y, tower.x, tower.y) <= (
                        tower.range + attacker_hero.radius
                    )
                    ally_in_range = dist(target.x, target.y, tower.x, tower.y) <= (
                        tower.range + target.radius
                    )
                    if atk_in_range or ally_in_range:
                        if atk_in_range:
                            tower.target_id = attacker_hero.id
                            tower.aggro_hero_id = attacker_hero.id

            # yangyang_1 passive: 15% skill damage spellvamp
            if is_skill and attacker_hero and attacker_hero.hero_id == "yangyang_1":
                heal_hero(attacker_hero, dealt * 0.15, eng.events)

            if target.hp <= 0.0:
                self._handle_hero_death(target, attacker_hero)
            return dealt

        if isinstance(target, Minion):
            dealt = max(1.0, raw_damage)
            target.hp = max(0.0, target.hp - dealt)
            if attacker_id:
                target.last_attacker_id = attacker_id
            eng.events.append({
                "type": "damage",
                "x": round(target.x, 1),
                "y": round(target.y - 16, 1),
                "amount": int(round(dealt)),
                "damage_type": damage_type,
                "crit": crit,
                "target_id": target.id,
            })
            if is_skill and attacker_hero and attacker_hero.hero_id == "yangyang_1":
                heal_hero(attacker_hero, dealt * 0.15, eng.events)
            if target.hp <= 0.0:
                self._handle_minion_death(target, attacker_hero)
            return dealt

        if isinstance(target, Tower):
            dealt = max(1.0, raw_damage)
            target.hp = max(0.0, target.hp - dealt)
            eng.events.append({
                "type": "damage",
                "x": round(target.x, 1),
                "y": round(target.y - 36, 1),
                "amount": int(round(dealt)),
                "damage_type": damage_type,
                "crit": crit,
                "target_id": target.id,
            })
            if target.hp <= 0.0:
                target.alive = False
                target.target_id = None
                target.aggro_hero_id = None
                enemy_hero = eng.get_hero_by_team(other_team(target.team))
                if enemy_hero:
                    enemy_hero.gold += float(eng.config["economy"]["tower_kill_gold"])
                tower_name = "蓝方防御塔" if target.team == "blue" else "红方防御塔"
                eng.events.append({
                    "type": "vfx",
                    "kind": "tower_down",
                    "x": round(target.x, 1),
                    "y": round(target.y, 1),
                    "tx": round(target.x, 1),
                    "ty": round(target.y, 1),
                    "team": target.team,
                    "text": f"{tower_name}被摧毁!",
                })
            return dealt

        if isinstance(target, Crystal):
            # Crystal is protected while its team's outer tower stands
            ally_tower = eng.towers.get(target.team)
            if ally_tower and ally_tower.alive:
                return 0.0
            dealt = max(1.0, raw_damage)
            target.hp = max(0.0, target.hp - dealt)
            eng.events.append({
                "type": "damage",
                "x": round(target.x, 1),
                "y": round(target.y - 46, 1),
                "amount": int(round(dealt)),
                "damage_type": damage_type,
                "crit": crit,
                "target_id": target.id,
            })
            if target.hp <= 0.0:
                target.alive = False
                eng.phase = "ended"
                eng.winner = other_team(target.team)
                eng.events.append({
                    "type": "vfx",
                    "kind": "tower_down",
                    "x": round(target.x, 1),
                    "y": round(target.y, 1),
                    "tx": round(target.x, 1),
                    "ty": round(target.y, 1),
                    "team": target.team,
                    "text": "水晶被摧毁!",
                })
            return dealt

        return 0.0

    def _handle_hero_death(self, victim: Hero, direct_killer: Hero | None) -> None:
        eng = self.engine
        economy = eng.config["economy"]
        victim.alive = False
        victim.hp = 0.0
        victim.shield = 0.0
        victim.shield_timer = 0.0
        victim.recalling = False
        victim.recall_elapsed = 0.0
        victim.recall_progress = 0.0
        victim.stun_timer = 0.0
        victim.slow_timer = 0.0
        victim.armor_shred_timer = 0.0
        victim.move_dir = (0.0, 0.0)
        victim.move_target = None
        victim.action_state = "dead"
        victim.action_timer = 0.0
        victim.deaths += 1
        victim.respawn_timer = float(economy["respawn_base_sec"]) + victim.level * float(
            economy["respawn_per_level_sec"]
        )

        # Resolve killer credit (direct hero hit or recent hero damage within 8s)
        killer = direct_killer
        if killer is None and victim.last_attacker_id and (eng.time - victim.last_damaged_time) <= 8.0:
            candidate = eng.get_hero_by_id(victim.last_attacker_id)
            if candidate and candidate.team != victim.team:
                killer = candidate

        if killer is not None and killer.team != victim.team:
            killer.kills += 1
            killer.gold += float(economy["hero_kill_gold"])
            grant_exp(killer, int(economy["hero_kill_exp"]), eng.config, eng.events)
            kill_text = f"{killer.name} 击杀 {victim.name}"
            team = killer.team
        else:
            kill_text = f"{victim.name} 被击败"
            team = other_team(victim.team)

        eng.events.append({
            "type": "vfx",
            "kind": "kill",
            "x": round(victim.x, 1),
            "y": round(victim.y, 1),
            "tx": round(victim.x, 1),
            "ty": round(victim.y, 1),
            "team": team,
            "text": kill_text,
        })

    def _handle_minion_death(self, minion: Minion, killer_hero: Hero | None) -> None:
        eng = self.engine
        minion.alive = False
        if killer_hero is not None and killer_hero.team != minion.team:
            killer_hero.cs += 1
            killer_hero.gold += float(minion.gold_reward)
            grant_exp(killer_hero, minion.exp_reward, eng.config, eng.events)
        else:
            enemy_hero = eng.get_hero_by_team(other_team(minion.team))
            if (
                enemy_hero
                and enemy_hero.alive
                and dist(enemy_hero.x, enemy_hero.y, minion.x, minion.y) <= 450.0
            ):
                grant_exp(enemy_hero, minion.exp_reward, eng.config, eng.events)

    # ------------------------------------------------------------------
    # Basic attacks
    # ------------------------------------------------------------------
    def _select_attack_target(self, hero: Hero) -> Hero | Minion | Tower | Crystal | None:
        eng = self.engine
        enemy_team = other_team(hero.team)
        candidates: list[tuple[int, Hero | Minion | Tower | Crystal]] = []

        enemy_hero = eng.get_hero_by_team(enemy_team)
        if enemy_hero and enemy_hero.alive and self.can_see_hero(hero, enemy_hero):
            if dist(hero.x, hero.y, enemy_hero.x, enemy_hero.y) <= hero.attack_range + enemy_hero.radius:
                candidates.append((0, enemy_hero))

        for m in eng.minions:
            if m.alive and m.team == enemy_team:
                if dist(hero.x, hero.y, m.x, m.y) <= hero.attack_range + m.radius:
                    candidates.append((1, m))

        enemy_tower = eng.towers.get(enemy_team)
        if enemy_tower and enemy_tower.alive:
            if dist(hero.x, hero.y, enemy_tower.x, enemy_tower.y) <= hero.attack_range + enemy_tower.radius:
                candidates.append((2, enemy_tower))

        enemy_crystal = eng.crystals.get(enemy_team)
        if enemy_crystal and enemy_crystal.alive and (not enemy_tower or not enemy_tower.alive):
            if dist(hero.x, hero.y, enemy_crystal.x, enemy_crystal.y) <= hero.attack_range + enemy_crystal.radius:
                candidates.append((3, enemy_crystal))

        if not candidates:
            return None

        # Smart target selection: if aim cursor is near any in-range target, pick closest to aim
        near_aim = [
            (dist(t.x, t.y, hero.aim_x, hero.aim_y), prio, t)
            for prio, t in candidates
            if dist(t.x, t.y, hero.aim_x, hero.aim_y) <= t.radius + 95.0
        ]
        if near_aim:
            near_aim.sort(key=lambda item: (item[0], item[1]))
            return near_aim[0][2]

        # Fallback: nearest enemy within range (preferring heroes/minions on ties)
        candidates.sort(key=lambda item: (dist(hero.x, hero.y, item[1].x, item[1].y), item[0]))
        return candidates[0][1]

    def perform_basic_attack(self, hero: Hero) -> bool:
        """Attempt a basic attack for hero. Returns True if an attack was executed."""
        if not hero.alive or hero.stunned or hero.attack_cooldown > 0.0:
            return False

        target = self._select_attack_target(hero)
        if target is None:
            return False

        hero.recalling = False
        hero.recall_elapsed = 0.0
        hero.recall_progress = 0.0
        hero.facing = math.atan2(target.y - hero.y, target.x - hero.x)
        hero.attack_cooldown = 1.0 / max(0.2, hero.attack_speed)
        hero.action_state = "attacking"
        hero.action_timer = min(0.32, hero.attack_cooldown * 0.65)

        if hero.hero_id == "ruirui_2":
            raw_dmg = hero.ad + 0.25 * hero.ap
            dmg_type = "magic"
        else:
            raw_dmg = hero.ad
            dmg_type = "physical"

        crit = False
        mult = 1.0
        if hero.hero_id == "ruirui_1":
            hero.attack_counter += 1
            if hero.attack_counter % 3 == 0:
                crit = True
                mult = 1.45

        if not crit and hero.crit_chance > 0.0 and random.random() < hero.crit_chance:
            crit = True
            mult = 1.65

        raw_dmg *= mult

        if hero.hero_id == "ruirui_2":
            # Ranged magic projectile
            speed = 680.0
            dx = target.x - hero.x
            dy = target.y - hero.y
            d = max(1e-4, math.hypot(dx, dy))
            self.engine.spawn_projectile(
                team=hero.team,
                owner_id=hero.id,
                kind="basic_magic",
                x=hero.x,
                y=hero.y,
                vx=(dx / d) * speed,
                vy=(dy / d) * speed,
                speed=speed,
                radius=10.0,
                color="#a855f7",
                damage=raw_dmg,
                damage_type=dmg_type,
                target_id=target.id,
                crit=crit,
                is_skill=False,
            )
        else:
            # Instant melee strike
            self.deal_damage(hero, target, raw_dmg, dmg_type, crit=crit, is_skill=False)
            self.engine.events.append({
                "type": "vfx",
                "kind": "slash",
                "x": round(hero.x, 1),
                "y": round(hero.y, 1),
                "tx": round(target.x, 1),
                "ty": round(target.y, 1),
                "team": hero.team,
                "text": "暴击!" if crit else "",
            })

        return True

    # ------------------------------------------------------------------
    # Skills Q / W / E
    # ------------------------------------------------------------------
    def _enemy_units_in_range(self, team: str) -> list[Hero | Minion]:
        enemy_team = other_team(team)
        units: list[Hero | Minion] = []
        enemy_hero = self.engine.get_hero_by_team(enemy_team)
        if enemy_hero and enemy_hero.alive:
            units.append(enemy_hero)
        for m in self.engine.minions:
            if m.alive and m.team == enemy_team:
                units.append(m)
        return units

    def _compute_skill_damage(
        self, skill: dict[str, Any], ad: float, ap: float, target: Hero | Minion | None = None
    ) -> float:
        dmg = (
            float(skill.get("base_damage", 0.0))
            + float(skill.get("ad_ratio", 0.0)) * ad
            + float(skill.get("ap_ratio", 0.0)) * ap
        )
        missing_ratio = float(skill.get("missing_hp_ratio", 0.0))
        if missing_ratio > 0.0 and target is not None:
            dmg += missing_ratio * max(0.0, target.max_hp - target.hp)
        return dmg

    def _apply_skill_debuffs(self, target: Hero | Minion, skill: dict[str, Any]) -> None:
        dur = float(skill.get("debuff_duration", 0.0))
        if "armor_shred" in skill and dur > 0.0:
            shred = float(skill["armor_shred"])
            target.armor_shred_amount = max(target.armor_shred_amount, shred)
            target.armor_shred_timer = max(target.armor_shred_timer, dur)
            if isinstance(target, Hero):
                target.recalculate_stats(self.engine.config)

        if "slow_amount" in skill and dur > 0.0:
            slow = float(skill["slow_amount"])
            target.slow_amount = max(target.slow_amount, slow)
            target.slow_timer = max(target.slow_timer, dur)
            if isinstance(target, Hero):
                target.recalculate_stats(self.engine.config)

        if "stun_duration" in skill:
            stun_dur = float(skill["stun_duration"])
            if stun_dur > 0.0:
                target.stun_timer = max(target.stun_timer, stun_dur)
                if isinstance(target, Hero) and target.recalling:
                    target.recalling = False
                    target.recall_elapsed = 0.0
                    target.recall_progress = 0.0

    def _trigger_ruirui2_hit_mana(self, caster: Hero) -> None:
        if caster.hero_id == "ruirui_2" and caster.alive:
            caster.mp = min(caster.max_mp, caster.mp + 15.0)

    def cast_skill(self, hero: Hero, slot: str, target_x: float, target_y: float) -> bool:
        """Cast hero skill Q/W/E toward (target_x, target_y). Returns True if cast."""
        if not hero.alive or hero.stunned or slot not in ("Q", "W", "E"):
            return False
        if hero.cooldowns.get(slot, 0.0) > 0.0:
            return False

        hero_cfg = self.engine.config["heroes"][hero.hero_id]
        skill = hero_cfg["skills"][slot]
        mana_cost = float(skill.get("mana", 0.0))
        if hero.mp < mana_cost:
            return False

        # Consume mana, start cooldown, interrupt recall
        hero.mp -= mana_cost
        hero.cooldowns[slot] = hero.max_cooldowns[slot]
        hero.recalling = False
        hero.recall_elapsed = 0.0
        hero.recall_progress = 0.0
        hero.action_state = "casting"
        hero.action_timer = 0.25

        dx = target_x - hero.x
        dy = target_y - hero.y
        if math.hypot(dx, dy) > 1e-3:
            hero.facing = math.atan2(dy, dx)

        # ruirui_2 passive: 奥术回响 — +15% move speed for 1.5s on skill cast
        if hero.hero_id == "ruirui_2":
            hero.speed_buff_pct = 0.15
            hero.speed_buff_timer = 1.5
            hero.recalculate_stats(self.engine.config)

        skill_type = skill["type"]
        if skill_type == "dash_line":
            self._cast_dash_line(hero, skill, target_x, target_y)
        elif skill_type == "cone_aoe":
            self._cast_cone_aoe(hero, skill)
        elif skill_type == "target_aoe":
            self._cast_target_aoe(hero, skill, slot, target_x, target_y)
        elif skill_type == "projectile":
            self._cast_projectile(hero, skill, slot, target_x, target_y)
        elif skill_type == "ground_aoe":
            self._cast_ground_aoe(hero, skill, slot, target_x, target_y)
        elif skill_type == "self_buff_aoe":
            self._cast_self_buff_aoe(hero, skill)

        return True

    def _cast_dash_line(self, hero: Hero, skill: dict[str, Any], tx: float, ty: float) -> None:
        start_x, start_y = hero.x, hero.y
        dx = tx - start_x
        dy = ty - start_y
        d = math.hypot(dx, dy)
        if d < 1e-3:
            ux, uy = math.cos(hero.facing), math.sin(hero.facing)
        else:
            ux, uy = dx / d, dy / d

        dash_range = float(skill["range"])
        end_x, end_y = self.push_out_of_structures(
            start_x + ux * dash_range, start_y + uy * dash_range, hero.radius
        )
        hero.x, hero.y = end_x, end_y
        hero.move_target = None

        half_w = float(skill.get("width", 52.0)) * 0.5
        dmg_type = skill["damage_type"]
        for target in self._enemy_units_in_range(hero.team):
            if segment_circle_hit(start_x, start_y, end_x, end_y, target.x, target.y, half_w + target.radius):
                dmg = self._compute_skill_damage(skill, hero.ad, hero.ap, target)
                self.deal_damage(hero, target, dmg, dmg_type, is_skill=True)
                if target.alive:
                    self._apply_skill_debuffs(target, skill)

        self.engine.events.append({
            "type": "vfx",
            "kind": "dash",
            "x": round(start_x, 1),
            "y": round(start_y, 1),
            "tx": round(end_x, 1),
            "ty": round(end_y, 1),
            "team": hero.team,
            "text": "",
        })

    def _cast_cone_aoe(self, hero: Hero, skill: dict[str, Any]) -> None:
        reach = float(skill.get("range", 155.0))
        cone_half_angle = math.radians(60.0)
        dmg_type = skill["damage_type"]

        for target in self._enemy_units_in_range(hero.team):
            d = dist(hero.x, hero.y, target.x, target.y)
            if d <= reach + target.radius:
                angle = math.atan2(target.y - hero.y, target.x - hero.x)
                if abs(normalize_angle(angle - hero.facing)) <= cone_half_angle or d <= hero.radius + target.radius + 15.0:
                    dmg = self._compute_skill_damage(skill, hero.ad, hero.ap, target)
                    self.deal_damage(hero, target, dmg, dmg_type, is_skill=True)
                    if target.alive:
                        self._apply_skill_debuffs(target, skill)

        tip_x = hero.x + math.cos(hero.facing) * reach
        tip_y = hero.y + math.sin(hero.facing) * reach
        self.engine.events.append({
            "type": "vfx",
            "kind": "slash",
            "x": round(hero.x, 1),
            "y": round(hero.y, 1),
            "tx": round(tip_x, 1),
            "ty": round(tip_y, 1),
            "team": hero.team,
            "text": skill["name"],
        })

    def _cast_target_aoe(
        self, hero: Hero, skill: dict[str, Any], slot: str, tx: float, ty: float
    ) -> None:
        start_x, start_y = hero.x, hero.y
        max_range = float(skill.get("range", 260.0))
        dx = tx - start_x
        dy = ty - start_y
        d = math.hypot(dx, dy)
        if d > max_range and d > 1e-4:
            tx = start_x + (dx / d) * max_range
            ty = start_y + (dy / d) * max_range

        land_x, land_y = self.push_out_of_structures(tx, ty, hero.radius)
        hero.x, hero.y = land_x, land_y
        hero.move_target = None

        radius = float(skill["radius"])
        dmg_type = skill["damage_type"]
        for target in self._enemy_units_in_range(hero.team):
            if dist(land_x, land_y, target.x, target.y) <= radius + target.radius:
                dmg = self._compute_skill_damage(skill, hero.ad, hero.ap, target)
                self.deal_damage(hero, target, dmg, dmg_type, is_skill=True)
                if target.alive:
                    self._apply_skill_debuffs(target, skill)

        zone_kind = "E_sword" if hero.hero_id == "ruirui_1" else "E_judge"
        vfx_kind = "slash" if hero.hero_id == "ruirui_1" else "judge"
        self.engine.spawn_zone(
            team=hero.team,
            owner_id=hero.id,
            kind=zone_kind,
            x=land_x,
            y=land_y,
            radius=radius,
            trigger_time=0.0,
            duration=0.45,
            active=True,
            triggered=True,
        )
        self.engine.events.append({
            "type": "vfx",
            "kind": vfx_kind,
            "x": round(start_x, 1),
            "y": round(start_y, 1),
            "tx": round(land_x, 1),
            "ty": round(land_y, 1),
            "team": hero.team,
            "text": skill["name"],
        })

    def _cast_projectile(
        self, hero: Hero, skill: dict[str, Any], slot: str, tx: float, ty: float
    ) -> None:
        dx = tx - hero.x
        dy = ty - hero.y
        d = math.hypot(dx, dy)
        if d < 1e-3:
            ux, uy = math.cos(hero.facing), math.sin(hero.facing)
        else:
            ux, uy = dx / d, dy / d

        speed = float(skill.get("speed", 640.0))
        dmg = self._compute_skill_damage(skill, hero.ad, hero.ap)
        self.engine.spawn_projectile(
            team=hero.team,
            owner_id=hero.id,
            kind=f"skill_{slot}",
            x=hero.x,
            y=hero.y,
            vx=ux * speed,
            vy=uy * speed,
            speed=speed,
            radius=float(skill.get("radius", 24.0)),
            color="#a855f7",
            damage=dmg,
            damage_type=skill["damage_type"],
            target_id=None,
            max_distance=float(skill.get("range", 430.0)),
            crit=False,
            is_skill=True,
        )

    def _cast_ground_aoe(
        self, hero: Hero, skill: dict[str, Any], slot: str, tx: float, ty: float
    ) -> None:
        max_range = float(skill.get("range", 340.0))
        dx = tx - hero.x
        dy = ty - hero.y
        d = math.hypot(dx, dy)
        if d > max_range and d > 1e-4:
            tx = hero.x + (dx / d) * max_range
            ty = hero.y + (dy / d) * max_range
        zx, zy = self.clamp_to_lane(tx, ty, 10.0)
        delay = float(skill.get("delay", 0.2))
        zone_kind = "W_frost" if slot == "W" else "E_meteor"
        self.engine.spawn_zone(
            team=hero.team,
            owner_id=hero.id,
            kind=zone_kind,
            x=zx,
            y=zy,
            radius=float(skill["radius"]),
            trigger_time=delay,
            duration=delay + 0.35,
            active=False,
            triggered=False,
            skill_data=skill,
            owner_ad=hero.ad,
            owner_ap=hero.ap,
        )

    def _cast_self_buff_aoe(self, hero: Hero, skill: dict[str, Any]) -> None:
        buff_dur = float(skill.get("buff_duration", 3.0))
        shield_amt = float(skill.get("shield_base", 0.0)) + float(skill.get("shield_ap_ratio", 0.0)) * hero.ap
        heal_amt = float(skill.get("heal_base", 0.0)) + float(skill.get("heal_ap_ratio", 0.0)) * hero.ap

        hero.shield = max(hero.shield, shield_amt)
        hero.shield_timer = buff_dur
        heal_hero(hero, heal_amt, self.engine.events)

        radius = float(skill["radius"])
        dmg_type = skill["damage_type"]
        for target in self._enemy_units_in_range(hero.team):
            if dist(hero.x, hero.y, target.x, target.y) <= radius + target.radius:
                dmg = self._compute_skill_damage(skill, hero.ad, hero.ap, target)
                self.deal_damage(hero, target, dmg, dmg_type, is_skill=True)

        self.engine.spawn_zone(
            team=hero.team,
            owner_id=hero.id,
            kind="W_shield",
            x=hero.x,
            y=hero.y,
            radius=radius,
            trigger_time=0.0,
            duration=0.45,
            active=True,
            triggered=True,
            follow_owner=True,
        )
        self.engine.events.append({
            "type": "vfx",
            "kind": "shield",
            "x": round(hero.x, 1),
            "y": round(hero.y, 1),
            "tx": round(hero.x, 1),
            "ty": round(hero.y, 1),
            "team": hero.team,
            "text": skill["name"],
        })

    # ------------------------------------------------------------------
    # Projectiles & zones tick
    # ------------------------------------------------------------------
    def _find_entity_by_id(self, entity_id: str) -> Hero | Minion | Tower | Crystal | None:
        eng = self.engine
        h = eng.get_hero_by_id(entity_id)
        if h and h.alive:
            return h
        for m in eng.minions:
            if m.id == entity_id and m.alive:
                return m
        for t in eng.towers.values():
            if t.id == entity_id and t.alive:
                return t
        for c in eng.crystals.values():
            if c.id == entity_id and c.alive:
                return c
        return None

    def _find_attacker_by_id(self, owner_id: str) -> Hero | Minion | Tower | None:
        eng = self.engine
        h = eng.get_hero_by_id(owner_id)
        if h:
            return h
        for m in eng.minions:
            if m.id == owner_id:
                return m
        for t in eng.towers.values():
            if t.id == owner_id:
                return t
        return None

    def update_projectiles(self, dt: float) -> None:
        """Advance all active projectiles and resolve hits."""
        m_cfg = self.engine.config["map"]
        width = float(m_cfg["width"])
        height = float(m_cfg["height"])

        for proj in self.engine.projectiles:
            if not proj.alive:
                continue

            if proj.target_id is not None:
                target = self._find_entity_by_id(proj.target_id)
                if target is None:
                    proj.alive = False
                    continue
                dx = target.x - proj.x
                dy = target.y - proj.y
                d = math.hypot(dx, dy)
                step = proj.speed * dt
                if d <= target.radius + proj.radius or d <= step:
                    attacker = self._find_attacker_by_id(proj.owner_id)
                    self.deal_damage(
                        attacker,
                        target,
                        proj.damage,
                        proj.damage_type,
                        crit=proj.crit,
                        is_skill=proj.is_skill,
                    )
                    proj.alive = False
                    continue
                proj.vx = (dx / d) * proj.speed
                proj.vy = (dy / d) * proj.speed
                proj.x += proj.vx * dt
                proj.y += proj.vy * dt
            else:
                prev_x, prev_y = proj.x, proj.y
                proj.x += proj.vx * dt
                proj.y += proj.vy * dt
                proj.traveled += proj.speed * dt

                # Check hit against enemy heroes and minions along segment
                hit_target: Hero | Minion | None = None
                best_d = 1e9
                for unit in self._enemy_units_in_range(proj.team):
                    if segment_circle_hit(
                        prev_x, prev_y, proj.x, proj.y, unit.x, unit.y, proj.radius + unit.radius
                    ):
                        d_start = dist(prev_x, prev_y, unit.x, unit.y)
                        if d_start < best_d:
                            best_d = d_start
                            hit_target = unit

                if hit_target is not None:
                    attacker = self._find_attacker_by_id(proj.owner_id)
                    self.deal_damage(
                        attacker,
                        hit_target,
                        proj.damage,
                        proj.damage_type,
                        crit=proj.crit,
                        is_skill=proj.is_skill,
                    )
                    if proj.is_skill and isinstance(attacker, Hero):
                        self._trigger_ruirui2_hit_mana(attacker)
                    proj.alive = False
                    continue

                if proj.traveled >= proj.max_distance or not (0 <= proj.x <= width and 0 <= proj.y <= height):
                    proj.alive = False

        self.engine.projectiles = [p for p in self.engine.projectiles if p.alive]

    def update_zones(self, dt: float) -> None:
        """Advance ground AoE zones and trigger delayed detonations."""
        for zone in self.engine.zones:
            if not zone.alive:
                continue
            zone.elapsed += dt
            if zone.follow_owner:
                owner = self.engine.get_hero_by_id(zone.owner_id)
                if owner:
                    zone.x = owner.x
                    zone.y = owner.y

            if not zone.triggered and zone.elapsed >= zone.trigger_time:
                zone.triggered = True
                zone.active = True
                owner = self.engine.get_hero_by_id(zone.owner_id)
                skill = zone.skill_data
                dmg_type = skill.get("damage_type", "magic")
                hit_any = False
                for target in self._enemy_units_in_range(zone.team):
                    if dist(zone.x, zone.y, target.x, target.y) <= zone.radius + target.radius:
                        dmg = self._compute_skill_damage(skill, zone.owner_ad, zone.owner_ap, target)
                        self.deal_damage(owner, target, dmg, dmg_type, is_skill=True)
                        if target.alive:
                            self._apply_skill_debuffs(target, skill)
                        hit_any = True

                if hit_any and owner is not None:
                    self._trigger_ruirui2_hit_mana(owner)

                vfx_kind = "frost" if zone.kind == "W_frost" else "meteor"
                self.engine.events.append({
                    "type": "vfx",
                    "kind": vfx_kind,
                    "x": round(zone.x, 1),
                    "y": round(zone.y, 1),
                    "tx": round(zone.x, 1),
                    "ty": round(zone.y, 1),
                    "team": zone.team,
                    "text": "",
                })

            if zone.elapsed >= zone.duration:
                zone.alive = False

        self.engine.zones = [z for z in self.engine.zones if z.alive]

    # ------------------------------------------------------------------
    # Minion AI & Tower AI
    # ------------------------------------------------------------------
    def update_minions(self, dt: float) -> None:
        """Update minion wave targeting, movement, and attacks."""
        eng = self.engine
        lane_y = float(eng.config["map"]["lane_center_y"])
        aggro_range = 240.0

        for m in eng.minions:
            if not m.alive:
                continue

            if m.attack_cooldown > 0.0:
                m.attack_cooldown = max(0.0, m.attack_cooldown - dt)
            if m.stun_timer > 0.0:
                m.stun_timer = max(0.0, m.stun_timer - dt)
                continue
            if m.slow_timer > 0.0:
                m.slow_timer = max(0.0, m.slow_timer - dt)
            if m.armor_shred_timer > 0.0:
                m.armor_shred_timer = max(0.0, m.armor_shred_timer - dt)

            enemy_team = other_team(m.team)
            target: Hero | Minion | Tower | Crystal | None = None

            # 1. Nearest enemy minion in aggro range
            enemy_minions = [
                em
                for em in eng.minions
                if em.alive and em.team == enemy_team and dist(m.x, m.y, em.x, em.y) <= aggro_range + em.radius
            ]
            if enemy_minions:
                target = min(enemy_minions, key=lambda em: dist(m.x, m.y, em.x, em.y))
            else:
                # 2. Enemy hero in aggro range (if visible)
                eh = eng.get_hero_by_team(enemy_team)
                if eh and eh.alive and self.can_see_hero(m, eh):
                    if dist(m.x, m.y, eh.x, eh.y) <= aggro_range + eh.radius:
                        target = eh

            # 3. Enemy tower or crystal
            if target is None:
                et = eng.towers.get(enemy_team)
                ec = eng.crystals.get(enemy_team)
                if et and et.alive:
                    target = et
                elif ec and ec.alive:
                    target = ec

            if target is None:
                continue

            d_to_target = dist(m.x, m.y, target.x, target.y)
            m.facing = math.atan2(target.y - m.y, target.x - m.x)

            if d_to_target <= m.range + target.radius:
                if m.attack_cooldown <= 0.0:
                    m.attack_cooldown = m.attack_interval
                    if m.kind == "cannon":
                        speed = 460.0
                        dx = target.x - m.x
                        dy = target.y - m.y
                        d_safe = max(1e-4, math.hypot(dx, dy))
                        eng.spawn_projectile(
                            team=m.team,
                            owner_id=m.id,
                            kind="minion_shot",
                            x=m.x,
                            y=m.y,
                            vx=(dx / d_safe) * speed,
                            vy=(dy / d_safe) * speed,
                            speed=speed,
                            radius=8.0,
                            color="#60a5fa" if m.team == "blue" else "#f87171",
                            damage=m.attack,
                            damage_type="physical",
                            target_id=target.id,
                        )
                    else:
                        self.deal_damage(m, target, m.attack, "physical")
            else:
                # Move toward target (staying near lane center when marching)
                dest_x = target.x
                dest_y = target.y if d_to_target <= aggro_range + target.radius else lane_y
                dx = dest_x - m.x
                dy = dest_y - m.y
                d_move = max(1e-4, math.hypot(dx, dy))
                step = min(m.effective_speed * dt, d_move)
                nx = m.x + (dx / d_move) * step
                ny = m.y + (dy / d_move) * step

                # Gentle separation from nearby alive minions
                for other_m in eng.minions:
                    if other_m is m or not other_m.alive:
                        continue
                    sdx = nx - other_m.x
                    sdy = ny - other_m.y
                    sd = math.hypot(sdx, sdy)
                    min_sep = m.radius + other_m.radius + 2.0
                    if 1e-4 < sd < min_sep:
                        push = (min_sep - sd) * 0.25
                        nx += (sdx / sd) * push
                        ny += (sdy / sd) * push

                m.x, m.y = self.clamp_to_lane(nx, ny, m.radius)

        eng.minions = [m for m in eng.minions if m.alive]

    def update_towers(self, dt: float) -> None:
        """Update tower target acquisition (minion priority, hero-aggro switch) and shots."""
        eng = self.engine
        for tower in eng.towers.values():
            if not tower.alive:
                continue
            if tower.attack_cooldown > 0.0:
                tower.attack_cooldown = max(0.0, tower.attack_cooldown - dt)

            enemy_team = other_team(tower.team)
            current_target: Hero | Minion | None = None

            if tower.target_id:
                cand = self._find_entity_by_id(tower.target_id)
                if isinstance(cand, (Hero, Minion)) and cand.alive and cand.team == enemy_team:
                    if dist(tower.x, tower.y, cand.x, cand.y) <= tower.range + cand.radius:
                        current_target = cand

            if current_target is None:
                tower.target_id = None
                tower.aggro_hero_id = None
                # Prioritize enemy minions inside tower range
                minions_in_range = [
                    m
                    for m in eng.minions
                    if m.alive
                    and m.team == enemy_team
                    and dist(tower.x, tower.y, m.x, m.y) <= tower.range + m.radius
                ]
                if minions_in_range:
                    current_target = min(
                        minions_in_range, key=lambda m: dist(tower.x, tower.y, m.x, m.y)
                    )
                else:
                    eh = eng.get_hero_by_team(enemy_team)
                    if eh and eh.alive and dist(tower.x, tower.y, eh.x, eh.y) <= tower.range + eh.radius:
                        current_target = eh

                if current_target is not None:
                    tower.target_id = current_target.id

            if current_target is not None and tower.attack_cooldown <= 0.0:
                tower.attack_cooldown = tower.attack_interval
                speed = 540.0
                dx = current_target.x - tower.x
                dy = current_target.y - tower.y
                d_safe = max(1e-4, math.hypot(dx, dy))
                eng.spawn_projectile(
                    team=tower.team,
                    owner_id=tower.id,
                    kind="tower_shot",
                    x=tower.x,
                    y=tower.y,
                    vx=(dx / d_safe) * speed,
                    vy=(dy / d_safe) * speed,
                    speed=speed,
                    radius=12.0,
                    color="#fbbf24" if tower.team == "blue" else "#ef4444",
                    damage=tower.attack,
                    damage_type="tower",
                    target_id=current_target.id,
                )

    # ------------------------------------------------------------------
    # Sparring Bot AI (Red team when bot_enabled=True)
    # ------------------------------------------------------------------
    def _bot_buy_items(self, bot: Hero) -> None:
        if bot.bot_buy_cooldown > 0.0 or len(bot.items) >= 6:
            return
        build_paths = {
            "ruirui_1": ["swift_boots", "blade_of_ruin", "omen_armor", "balance_jade", "witch_cloak", "arcane_hat"],
            "ruirui_2": ["swift_boots", "arcane_hat", "balance_jade", "witch_cloak", "omen_armor", "blade_of_ruin"],
            "yangyang_1": ["swift_boots", "balance_jade", "omen_armor", "witch_cloak", "blade_of_ruin", "arcane_hat"],
        }
        shop_map = {item["id"]: item for item in self.engine.config["shop_items"]}
        for item_id in build_paths.get(bot.hero_id, []):
            if item_id in bot.items:
                continue
            item = shop_map.get(item_id)
            if item and bot.gold >= float(item["cost"]):
                bot.gold -= float(item["cost"])
                bot.items.append(item_id)
                bot.recalculate_stats(self.engine.config, preserve_ratios=True)
                bot.bot_buy_cooldown = 1.5
                break

    def update_bot(self, bot: Hero, dt: float) -> None:
        """Drive the Red-team AI sparring bot."""
        if not bot.is_bot:
            return
        bot.bot_buy_cooldown = max(0.0, bot.bot_buy_cooldown - dt)
        self._bot_buy_items(bot)

        if not bot.alive or bot.stunned:
            return

        eng = self.engine
        bot.bot_strafe_phase += dt
        enemy_team = other_team(bot.team)
        fountain = eng.config["map"]["fountains"][bot.team]
        enemy_hero = eng.get_hero_by_team(enemy_team)
        enemy_tower = eng.towers.get(enemy_team)
        enemy_crystal = eng.crystals.get(enemy_team)

        # If channeling recall safely, continue unless enemy is close
        if bot.recalling:
            if enemy_hero and enemy_hero.alive and dist(bot.x, bot.y, enemy_hero.x, enemy_hero.y) < 360.0:
                bot.recalling = False
                bot.recall_elapsed = 0.0
                bot.recall_progress = 0.0
            else:
                bot.move_dir = (0.0, 0.0)
                bot.move_target = None
                return

        # Retreat if low HP
        if bot.hp < bot.max_hp * 0.28:
            d_fountain = dist(bot.x, bot.y, fountain["x"], fountain["y"])
            if d_fountain > 80.0:
                safe_from_hero = (
                    not enemy_hero
                    or not enemy_hero.alive
                    or dist(bot.x, bot.y, enemy_hero.x, enemy_hero.y) > 420.0
                )
                outside_tower = (
                    not enemy_tower
                    or not enemy_tower.alive
                    or dist(bot.x, bot.y, enemy_tower.x, enemy_tower.y) > enemy_tower.range + 60.0
                )
                if bot.hp < bot.max_hp * 0.22 and safe_from_hero and outside_tower and bot.x > 1350.0:
                    eng.handle_recall(bot.team)
                    return
                bot.move_target = (float(fountain["x"]), float(fountain["y"]))
                bot.move_dir = (0.0, 0.0)
                return
            else:
                bot.move_target = None
                bot.move_dir = (0.0, 0.0)
                return

        # Stay in fountain briefly if still healing up below 75% HP
        if dist(bot.x, bot.y, fountain["x"], fountain["y"]) <= fountain["radius"] and bot.hp < bot.max_hp * 0.78:
            bot.move_target = (float(fountain["x"]), float(fountain["y"]))
            bot.move_dir = (0.0, 0.0)
            return

        # Avoid diving enemy tower without allied minions
        if enemy_tower and enemy_tower.alive:
            allied_minions_under_tower = any(
                m.alive
                and m.team == bot.team
                and dist(m.x, m.y, enemy_tower.x, enemy_tower.y) <= enemy_tower.range
                for m in eng.minions
            )
            if (
                not allied_minions_under_tower
                and dist(bot.x, bot.y, enemy_tower.x, enemy_tower.y) <= enemy_tower.range + 45.0
            ):
                bot.move_target = (min(2200.0, bot.x + 220.0), float(eng.config["map"]["lane_center_y"]))
                bot.move_dir = (0.0, 0.0)
                return

        # Pick up heal rune if injured and nearby
        rune = eng.heal_rune
        if rune.active and bot.hp < bot.max_hp * 0.75 and dist(bot.x, bot.y, rune.x, rune.y) < 340.0:
            bot.move_target = (rune.x, rune.y)
            bot.move_dir = (0.0, 0.0)
            return

        # Target acquisition
        enemy_minions = [m for m in eng.minions if m.alive and m.team == enemy_team]
        nearest_minion = (
            min(enemy_minions, key=lambda m: dist(bot.x, bot.y, m.x, m.y)) if enemy_minions else None
        )
        can_engage_hero = (
            enemy_hero is not None
            and enemy_hero.alive
            and self.can_see_hero(bot, enemy_hero)
            and dist(bot.x, bot.y, enemy_hero.x, enemy_hero.y) <= 460.0
        )

        target: Hero | Minion | Tower | Crystal | None = None
        if can_engage_hero and enemy_hero is not None:
            # Prefer hero if close or bot is healthy, otherwise farm close minions
            d_hero = dist(bot.x, bot.y, enemy_hero.x, enemy_hero.y)
            if d_hero <= 280.0 or bot.hp > bot.max_hp * 0.48:
                target = enemy_hero
        if target is None and nearest_minion and dist(bot.x, bot.y, nearest_minion.x, nearest_minion.y) <= 520.0:
            target = nearest_minion
        if target is None and can_engage_hero:
            target = enemy_hero
        if target is None:
            if enemy_tower and enemy_tower.alive:
                target = enemy_tower
            elif enemy_crystal and enemy_crystal.alive:
                target = enemy_crystal

        if target is None:
            return

        bot.aim_x = target.x
        bot.aim_y = target.y
        d_target = dist(bot.x, bot.y, target.x, target.y)

        # Skill casting against enemy hero or dense minion wave
        hero_skills = eng.config["heroes"][bot.hero_id]["skills"]
        if isinstance(target, Hero) or (isinstance(target, Minion) and len(enemy_minions) >= 2):
            for slot in ("E", "W", "Q"):
                if bot.cooldowns[slot] > 0.0:
                    continue
                scfg = hero_skills[slot]
                if bot.mp < float(scfg["mana"]):
                    continue
                if slot == "W" and bot.hero_id == "yangyang_1":
                    if d_target <= float(scfg["radius"]) + target.radius or bot.hp < bot.max_hp * 0.72:
                        self.cast_skill(bot, slot, target.x, target.y)
                        break
                else:
                    s_range = float(scfg.get("range", 200.0))
                    # Avoid dashing straight into enemy tower without minions
                    if scfg["type"] in ("dash_line", "target_aoe") and enemy_tower and enemy_tower.alive:
                        if dist(target.x, target.y, enemy_tower.x, enemy_tower.y) <= enemy_tower.range:
                            allied_under = any(
                                m.alive and m.team == bot.team and dist(m.x, m.y, enemy_tower.x, enemy_tower.y) <= enemy_tower.range
                                for m in eng.minions
                            )
                            if not allied_under:
                                continue
                    if d_target <= s_range * 0.95 + target.radius:
                        self.cast_skill(bot, slot, target.x, target.y)
                        break

        # Basic attack if in range
        if d_target <= bot.attack_range + target.radius:
            self.perform_basic_attack(bot)
            # Ranged kiting / melee sticking
            if bot.hero_id == "ruirui_2" and d_target < bot.attack_range * 0.65:
                bot.move_target = (min(2250.0, bot.x + 120.0), bot.y + math.sin(bot.bot_strafe_phase * 2.0) * 45.0)
            else:
                bot.move_target = None
                bot.move_dir = (0.0, 0.0)
        else:
            # Advance toward target (or wait safely behind minions near enemy tower)
            desired_dist = bot.attack_range * 0.85 if bot.hero_id == "ruirui_2" else bot.attack_range * 0.7
            dx = bot.x - target.x
            dy = bot.y - target.y
            d_safe = max(1e-4, math.hypot(dx, dy))
            dest_x = target.x + (dx / d_safe) * desired_dist
            dest_y = target.y + (dy / d_safe) * desired_dist
            if isinstance(target, Tower):
                allied_under = any(
                    m.alive and m.team == bot.team and dist(m.x, m.y, target.x, target.y) <= target.range
                    for m in eng.minions
                )
                if not allied_under:
                    dest_x = target.x + target.range + 55.0
                    dest_y = float(eng.config["map"]["lane_center_y"])
            bot.move_target = (dest_x, dest_y)
            bot.move_dir = (0.0, 0.0)
