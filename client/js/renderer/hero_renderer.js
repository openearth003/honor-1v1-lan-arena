import { clamp } from '../contracts.js';
import { MapRenderer } from './map_renderer.js';

const TEAM_COLORS = {
  blue: { primary: '#38bdf8', dark: '#1d4ed8', glow: 'rgba(56, 189, 248, 0.45)' },
  red: { primary: '#fb7185', dark: '#be123c', glow: 'rgba(251, 113, 133, 0.45)' },
};

/**
 * Determines whether a hero is visible to the local player (handling bush stealth).
 * @param {object} hero
 * @param {object|null} localHero
 * @param {string} localTeam
 * @param {Array} bushes
 * @returns {boolean}
 */
export function isHeroVisibleToLocal(hero, localHero, localTeam, bushes = []) {
  if (!hero) return false;
  if (hero.team === localTeam) return true;
  if (!hero.in_bush) return true;
  if (!localHero || !localHero.alive || !localHero.in_bush) return false;

  for (const bush of bushes) {
    if (
      MapRenderer.isPointInBush(hero.x, hero.y, bush) &&
      MapRenderer.isPointInBush(localHero.x, localHero.y, bush)
    ) {
      return true;
    }
  }
  return Math.hypot(hero.x - localHero.x, hero.y - localHero.y) < 260;
}

/**
 * Renders Towers, Crystals, Minions, and the 3 distinct Honor of Kings style Heroes
 * along with overhead HUD bars, recall rings, status badges, and bush-stealth rules.
 */
export class HeroRenderer {
  /**
   * @param {object} config - Shared game_config.json
   */
  constructor(config) {
    this.config = config;
    this.bushes = config.map?.bushes || [];
  }

  /**
   * Renders all structural and unit entities in depth-sorted order.
   * @param {CanvasRenderingContext2D} ctx
   * @param {object} state - Interpolated snapshot
   * @param {string} localPlayerId
   * @param {string} localTeam
   * @param {object|null} localHero
   * @param {number} nowSec
   */
  render(ctx, state, localPlayerId, localTeam, localHero, nowSec) {
    const targetLookup = this._buildTargetLookup(state);

    // 1. Tower range rings & target laser lines (drawn under units)
    for (const tower of state.towers || []) {
      this._renderTowerRangeAndLaser(ctx, tower, targetLookup, localPlayerId, localTeam, nowSec);
    }

    // 2. Crystals
    for (const crystal of state.crystals || []) {
      this._renderCrystal(ctx, crystal, localTeam, nowSec);
    }

    // 3. Towers
    for (const tower of state.towers || []) {
      this._renderTower(ctx, tower, localTeam, nowSec);
    }

    // 4. Minions (sorted by y for clean overlap)
    const minions = [...(state.minions || [])].sort((a, b) => a.y - b.y);
    for (const minion of minions) {
      this._renderMinion(ctx, minion, localTeam, nowSec);
    }

    // 5. Heroes (sorted by y)
    const heroes = [...(state.heroes || [])].sort((a, b) => a.y - b.y);
    for (const hero of heroes) {
      if (!isHeroVisibleToLocal(hero, localHero, localTeam, this.bushes)) continue;
      this._renderHero(ctx, hero, localPlayerId, localTeam, nowSec);
    }
  }

  _buildTargetLookup(state) {
    const map = new Map();
    for (const h of state.heroes || []) map.set(h.id, h);
    for (const m of state.minions || []) map.set(m.id, m);
    for (const t of state.towers || []) map.set(t.id, t);
    for (const c of state.crystals || []) map.set(c.id, c);
    return map;
  }

  _renderTowerRangeAndLaser(ctx, tower, targetLookup, localPlayerId, localTeam, nowSec) {
    if (!tower.alive) return;
    const isEnemy = tower.team !== localTeam;
    const targetingLocal = Boolean(tower.target_id && tower.target_id === localPlayerId);
    const range = tower.range || 270;

    ctx.save();
    // Range indicator ring
    if (targetingLocal) {
      const pulse = 0.65 + Math.sin(nowSec * 9) * 0.35;
      ctx.strokeStyle = `rgba(239, 68, 68, ${0.55 + pulse * 0.4})`;
      ctx.fillStyle = `rgba(239, 68, 68, ${0.06 + pulse * 0.05})`;
      ctx.lineWidth = 2.6;
      ctx.setLineDash([12, 8]);
      ctx.beginPath();
      ctx.arc(tower.x, tower.y, range, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.strokeStyle = isEnemy ? 'rgba(251, 113, 133, 0.24)' : 'rgba(56, 189, 248, 0.2)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([10, 10]);
      ctx.beginPath();
      ctx.arc(tower.x, tower.y, range, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Target lock laser line
    if (tower.target_id) {
      const target = targetLookup.get(tower.target_id);
      if (target && (target.alive === undefined || target.alive)) {
        const startX = tower.x;
        const startY = tower.y - 38;
        ctx.strokeStyle = targetingLocal
          ? '#ef4444'
          : tower.team === 'blue'
            ? 'rgba(56, 189, 248, 0.72)'
            : 'rgba(251, 113, 133, 0.72)';
        ctx.lineWidth = targetingLocal ? 3 : 1.8;
        ctx.setLineDash([8, 5]);
        ctx.lineDashOffset = -nowSec * 60;
        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.lineTo(target.x, target.y);
        ctx.stroke();
        ctx.setLineDash([]);

        // Lock reticle on target
        if (targetingLocal) {
          ctx.strokeStyle = '#ef4444';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(target.x, target.y, (target.radius || 22) + 8 + Math.sin(nowSec * 10) * 2, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  _renderTower(ctx, tower, localTeam, nowSec) {
    const palette = TEAM_COLORS[tower.team] || TEAM_COLORS.blue;
    const r = tower.radius || 36;
    ctx.save();
    ctx.translate(tower.x, tower.y);

    if (!tower.alive) {
      // Destroyed rubble
      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.95, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
      ctx.lineWidth = 2;
      ctx.stroke();
      for (let i = 0; i < 6; i++) {
        const a = i * 1.05;
        ctx.fillStyle = '#1e293b';
        ctx.fillRect(Math.cos(a) * 14 - 7, Math.sin(a) * 12 - 5, 14, 10);
      }
      ctx.restore();
      return;
    }

    // Ground shadow
    ctx.fillStyle = 'rgba(2, 6, 23, 0.6)';
    ctx.beginPath();
    ctx.ellipse(4, 10, r * 1.08, r * 0.85, 0, 0, Math.PI * 2);
    ctx.fill();

    // Octagonal stone base
    ctx.fillStyle = '#1e293b';
    ctx.strokeStyle = palette.primary;
    ctx.lineWidth = 2.5;
    this._polygonPath(ctx, 8, r);
    ctx.fill();
    ctx.stroke();

    // Armored pillar
    const pillarGrad = ctx.createLinearGradient(-16, -42, 16, 12);
    pillarGrad.addColorStop(0, '#475569');
    pillarGrad.addColorStop(0.5, '#1e293b');
    pillarGrad.addColorStop(1, '#0f172a');
    ctx.fillStyle = pillarGrad;
    ctx.beginPath();
    ctx.moveTo(-18, 8);
    ctx.lineTo(-12, -32);
    ctx.lineTo(12, -32);
    ctx.lineTo(18, 8);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = palette.primary;
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Team banner pennant
    const bannerDir = tower.team === 'blue' ? 1 : -1;
    const wave = Math.sin(nowSec * 4.5) * 3;
    ctx.fillStyle = palette.dark;
    ctx.beginPath();
    ctx.moveTo(0, -24);
    ctx.lineTo(bannerDir * 22, -18 + wave);
    ctx.lineTo(bannerDir * 14, -8 + wave * 0.6);
    ctx.lineTo(0, -6);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Floating glowing crystal core at apex
    const bob = Math.sin(nowSec * 3.2) * 3;
    const coreGlow = ctx.createRadialGradient(0, -40 + bob, 2, 0, -40 + bob, 24);
    coreGlow.addColorStop(0, '#ffffff');
    coreGlow.addColorStop(0.35, palette.primary);
    coreGlow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = coreGlow;
    ctx.beginPath();
    ctx.arc(0, -40 + bob, 24, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = palette.primary;
    ctx.beginPath();
    ctx.moveTo(0, -52 + bob);
    ctx.lineTo(10, -40 + bob);
    ctx.lineTo(0, -28 + bob);
    ctx.lineTo(-10, -40 + bob);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Overhead HP bar
    const hpColor = tower.team === localTeam ? '#38bdf8' : '#ef4444';
    this._drawStructureBar(ctx, 0, -64, 78, 8, tower.hp, tower.max_hp, hpColor, '防御塔');

    ctx.restore();
  }

  _renderCrystal(ctx, crystal, localTeam, nowSec) {
    const palette = TEAM_COLORS[crystal.team] || TEAM_COLORS.blue;
    const r = crystal.radius || 52;
    ctx.save();
    ctx.translate(crystal.x, crystal.y);

    if (!crystal.alive) {
      ctx.fillStyle = '#090d16';
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
      return;
    }

    // Aura glow
    const glow = ctx.createRadialGradient(0, 0, r * 0.2, 0, 0, r * 1.7);
    glow.addColorStop(0, palette.glow);
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.7, 0, Math.PI * 2);
    ctx.fill();

    // Pedestal ring
    ctx.fillStyle = '#141e33';
    this._polygonPath(ctx, 8, r);
    ctx.fill();
    ctx.strokeStyle = palette.primary;
    ctx.lineWidth = 3;
    ctx.stroke();

    // Rotating outer rune ring
    ctx.save();
    ctx.rotate(nowSec * 0.6);
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 1.8;
    ctx.setLineDash([12, 8]);
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.78, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // Rotating crystalline shards
    ctx.save();
    ctx.rotate(-nowSec * 0.9);
    for (let i = 0; i < 4; i++) {
      ctx.rotate(Math.PI / 2);
      ctx.fillStyle = palette.dark;
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.65);
      ctx.lineTo(12, -14);
      ctx.lineTo(0, -6);
      ctx.lineTo(-12, -14);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = palette.primary;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }
    ctx.restore();

    // Central floating Nexus Spire
    const bob = Math.sin(nowSec * 2.8) * 4;
    const spireGrad = ctx.createLinearGradient(-16, -48 + bob, 16, 12 + bob);
    spireGrad.addColorStop(0, '#ffffff');
    spireGrad.addColorStop(0.45, palette.primary);
    spireGrad.addColorStop(1, palette.dark);
    ctx.fillStyle = spireGrad;
    ctx.beginPath();
    ctx.moveTo(0, -54 + bob);
    ctx.lineTo(20, -16 + bob);
    ctx.lineTo(0, 12 + bob);
    ctx.lineTo(-20, -16 + bob);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#fde68a';
    ctx.lineWidth = 1.8;
    ctx.stroke();

    const hpColor = crystal.team === localTeam ? '#38bdf8' : '#ef4444';
    this._drawStructureBar(ctx, 0, -68, 108, 10, crystal.hp, crystal.max_hp, hpColor, '水晶基地');

    ctx.restore();
  }

  _renderMinion(ctx, minion, localTeam, nowSec) {
    const palette = TEAM_COLORS[minion.team] || TEAM_COLORS.blue;
    const isCannon = minion.kind === 'cannon';
    const r = minion.radius || (isCannon ? 20 : 15);
    const facing = minion.facing || 0;

    ctx.save();
    ctx.translate(minion.x, minion.y);

    // Shadow
    ctx.fillStyle = 'rgba(2, 6, 23, 0.55)';
    ctx.beginPath();
    ctx.ellipse(2, 5, r * 0.95, r * 0.72, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.rotate(facing);

    if (isCannon) {
      // Cannon siege chassis
      ctx.fillStyle = '#334155';
      ctx.fillRect(-r * 0.85, -r * 0.75, r * 1.45, r * 1.5);
      ctx.strokeStyle = palette.primary;
      ctx.lineWidth = 2;
      ctx.strokeRect(-r * 0.85, -r * 0.75, r * 1.45, r * 1.5);

      // Wheels
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(-r * 0.7, -r * 0.95, r * 1.1, 4);
      ctx.fillRect(-r * 0.7, r * 0.75, r * 1.1, 4);

      // Cannon barrel
      ctx.fillStyle = '#cbd5e1';
      ctx.fillRect(0, -5, r * 1.25, 10);
      ctx.fillStyle = palette.primary;
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.52, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else {
      // Melee soldier: body + shield + energy blade
      const swing = Math.sin(nowSec * 7 + minion.x * 0.05) * 0.16;

      // Shield on left arm
      ctx.fillStyle = palette.dark;
      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(r * 0.45, -r * 0.6, r * 0.48, -0.8, 2.2);
      ctx.fill();
      ctx.stroke();

      // Sword on right arm
      ctx.save();
      ctx.rotate(swing);
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(r * 0.3, r * 0.35, r * 0.9, 3.5);
      ctx.restore();

      // Armored torso & helm
      ctx.fillStyle = palette.dark;
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.82, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = palette.primary;
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = '#e2e8f0';
      ctx.beginPath();
      ctx.arc(r * 0.18, 0, r * 0.36, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Mini HP bar
    const barW = isCannon ? 42 : 30;
    const barH = isCannon ? 5 : 4;
    const hpRatio = clamp((minion.hp || 0) / Math.max(1, minion.max_hp || 1), 0, 1);
    const barY = -r - 12;

    ctx.fillStyle = 'rgba(2, 6, 23, 0.85)';
    ctx.fillRect(-barW / 2 - 1, barY - 1, barW + 2, barH + 2);
    ctx.fillStyle = minion.team === localTeam ? '#38bdf8' : '#ef4444';
    ctx.fillRect(-barW / 2, barY, barW * hpRatio, barH);

    ctx.restore();
  }

  _renderHero(ctx, hero, localPlayerId, localTeam, nowSec) {
    if (!hero.alive) return;

    const isSelf = hero.id === localPlayerId;
    const isAlly = hero.team === localTeam;
    const r = hero.radius || 22;
    const facing = hero.facing || 0;
    const action = hero.action_state || 'idle';
    const actionTimer = hero.action_timer || 0;

    ctx.save();
    ctx.translate(hero.x, hero.y);

    // Bush stealth translucency for own/ally team
    if (hero.in_bush) {
      ctx.globalAlpha = 0.52;
    }

    // 1. Ground indicator ring & facing chevron
    const ringColor = isSelf ? '#fbbf24' : isAlly ? '#38bdf8' : '#ef4444';
    ctx.strokeStyle = ringColor;
    ctx.lineWidth = isSelf ? 2.5 : 1.8;
    ctx.beginPath();
    ctx.arc(0, 0, r + 5, 0, Math.PI * 2);
    ctx.stroke();

    // Facing arrow on ring
    ctx.save();
    ctx.rotate(facing);
    ctx.fillStyle = ringColor;
    ctx.beginPath();
    ctx.moveTo(r + 12, 0);
    ctx.lineTo(r + 4, -5);
    ctx.lineTo(r + 4, 5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Ground shadow
    ctx.fillStyle = 'rgba(2, 6, 23, 0.6)';
    ctx.beginPath();
    ctx.ellipse(2, 7, r * 0.95, r * 0.72, 0, 0, Math.PI * 2);
    ctx.fill();

    // 2. Hero model silhouette by hero_id
    ctx.save();
    ctx.rotate(facing);
    if (hero.hero_id === 'ruirui_1') {
      this._drawRuirui1(ctx, r, action, actionTimer, nowSec);
    } else if (hero.hero_id === 'ruirui_2') {
      this._drawRuirui2(ctx, r, action, actionTimer, nowSec);
    } else {
      this._drawYangyang1(ctx, r, action, actionTimer, hero.shield > 0, nowSec);
    }
    ctx.restore();

    // 3. Paladin / general shield hexagonal barrier dome
    if ((hero.shield || 0) > 0) {
      this._drawShieldBarrier(ctx, r + 10, nowSec);
    }

    // 4. Recall channeling ring around hero
    if (hero.recalling || action === 'recalling') {
      this._drawRecallRing(ctx, r, hero.recall_progress || 0, nowSec);
    }

    // 5. Stunned indicator
    if (hero.stunned) {
      this._drawStunStars(ctx, r, nowSec);
    }

    // Restore full alpha for crisp overhead HUD
    ctx.globalAlpha = hero.in_bush ? 0.75 : 1.0;
    this._drawHeroHud(ctx, hero, isSelf, isAlly, r);

    ctx.restore();
  }

  /**
   * 睿睿1号 - 破军剑影 (Dynamic blade assassin)
   */
  _drawRuirui1(ctx, r, action, actionTimer, nowSec) {
    // Flowing crimson-gold scarf trailing behind
    const flutter = Math.sin(nowSec * 10) * 5;
    ctx.fillStyle = '#ea580c';
    ctx.beginPath();
    ctx.moveTo(-6, -6);
    ctx.quadraticCurveTo(-r * 1.1, -12 + flutter, -r * 1.55, -2 + flutter * 0.8);
    ctx.quadraticCurveTo(-r * 0.9, 6, -6, 6);
    ctx.closePath();
    ctx.fill();

    // Dash / attack aura
    if (action === 'casting' || action === 'attacking') {
      ctx.strokeStyle = 'rgba(253, 224, 71, 0.7)';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(0, 0, r + 2, -1.1, 1.1);
      ctx.stroke();
    }

    // Greatsword swing animation
    let swordAngle = 0.45;
    if (action === 'attacking') {
      const swingT = Math.sin(nowSec * 22);
      swordAngle = swingT * 1.35;

      // Slash arc trail
      ctx.strokeStyle = 'rgba(253, 224, 71, 0.75)';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(4, 0, r + 16, -1.0, 1.0);
      ctx.stroke();
    } else if (action === 'casting') {
      swordAngle = 0;
    }

    // Greatsword
    ctx.save();
    ctx.rotate(swordAngle);
    const bladeGrad = ctx.createLinearGradient(8, 0, r * 1.85, 0);
    bladeGrad.addColorStop(0, '#fb923c');
    bladeGrad.addColorStop(0.6, '#fde047');
    bladeGrad.addColorStop(1, '#ffffff');
    ctx.fillStyle = bladeGrad;
    ctx.beginPath();
    ctx.moveTo(8, -3.5);
    ctx.lineTo(r * 1.65, -4.5);
    ctx.lineTo(r * 1.95, 0);
    ctx.lineTo(r * 1.65, 4.5);
    ctx.lineTo(8, 3.5);
    ctx.closePath();
    ctx.fill();
    // Crossguard
    ctx.fillStyle = '#9a3412';
    ctx.fillRect(6, -8, 4, 16);
    ctx.restore();

    // Off-hand dagger
    ctx.fillStyle = '#fde047';
    ctx.beginPath();
    ctx.moveTo(4, -r * 0.65);
    ctx.lineTo(r * 1.05, -r * 0.8);
    ctx.lineTo(r * 0.55, -r * 0.45);
    ctx.closePath();
    ctx.fill();

    // Armored shoulders & chest
    ctx.fillStyle = '#9a3412';
    ctx.beginPath();
    ctx.ellipse(0, 0, r * 0.85, r * 0.95, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#fb923c';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Golden shoulder spikes
    ctx.fillStyle = '#fde047';
    ctx.beginPath();
    ctx.moveTo(-4, -r * 0.9);
    ctx.lineTo(6, -r * 1.15);
    ctx.lineTo(8, -r * 0.65);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-4, r * 0.9);
    ctx.lineTo(6, r * 1.15);
    ctx.lineTo(8, r * 0.65);
    ctx.closePath();
    ctx.fill();

    // Helm & glowing visor
    ctx.fillStyle = '#1e293b';
    ctx.beginPath();
    ctx.arc(3, 0, r * 0.46, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fde047';
    ctx.fillRect(6, -5, 5, 10);
  }

  /**
   * 睿睿2号 - 星穹法尊 (Floating arcane mage with orbiting star-runes)
   */
  _drawRuirui2(ctx, r, action, actionTimer, nowSec) {
    // Cast pulse ring
    if (action === 'casting' || action === 'attacking') {
      const p = (nowSec * 3) % 1;
      ctx.strokeStyle = `rgba(56, 189, 248, ${(1 - p) * 0.85})`;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(0, 0, r + p * 18, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Floating mage robe hem
    const floatPulse = Math.sin(nowSec * 4) * 1.5;
    const robeGrad = ctx.createRadialGradient(0, 0, 4, 0, 0, r + floatPulse);
    robeGrad.addColorStop(0, '#c084fc');
    robeGrad.addColorStop(0.55, '#7e22ce');
    robeGrad.addColorStop(1, '#312e81');
    ctx.fillStyle = robeGrad;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.92 + floatPulse * 0.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Arcane shoulder mantle
    ctx.fillStyle = '#4c1d95';
    ctx.beginPath();
    ctx.ellipse(-2, 0, r * 0.55, r * 0.85, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#e879f9';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Glowing arcane staff
    const staffExtend = action === 'attacking' || action === 'casting' ? 6 : 0;
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(-6, r * 0.65);
    ctx.lineTo(r * 1.25 + staffExtend, r * 0.45);
    ctx.stroke();

    // Staff crystal orb
    const orbX = r * 1.32 + staffExtend;
    const orbY = r * 0.43;
    const orbGlow = ctx.createRadialGradient(orbX, orbY, 1, orbX, orbY, 13);
    orbGlow.addColorStop(0, '#ffffff');
    orbGlow.addColorStop(0.4, '#38bdf8');
    orbGlow.addColorStop(1, 'rgba(168, 85, 247, 0)');
    ctx.fillStyle = orbGlow;
    ctx.beginPath();
    ctx.arc(orbX, orbY, 13, 0, Math.PI * 2);
    ctx.fill();

    // Crowned hood / star crest
    ctx.fillStyle = '#1e1b4b';
    ctx.beginPath();
    ctx.arc(2, 0, r * 0.44, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#38bdf8';
    ctx.beginPath();
    ctx.arc(6, 0, 4, 0, Math.PI * 2);
    ctx.fill();

    // 3 Orbiting star-runes
    for (let i = 0; i < 3; i++) {
      const a = nowSec * 2.6 + (i * Math.PI * 2) / 3;
      const ox = Math.cos(a) * (r + 9);
      const oy = Math.sin(a) * (r + 9);
      ctx.fillStyle = i % 2 === 0 ? '#38bdf8' : '#e879f9';
      ctx.beginPath();
      ctx.moveTo(ox, oy - 4.5);
      ctx.lineTo(ox + 4, oy);
      ctx.lineTo(ox, oy + 4.5);
      ctx.lineTo(ox - 4, oy);
      ctx.closePath();
      ctx.fill();
    }
  }

  /**
   * 阳阳1号 - 圣辉守护 (Guardian Paladin with radiant spear & shield)
   */
  _drawYangyang1(ctx, r, action, actionTimer, hasShield, nowSec) {
    // Thrust animation for spear
    const thrust = action === 'attacking' ? Math.abs(Math.sin(nowSec * 20)) * 12 : 0;

    // Radiant spear
    ctx.save();
    ctx.translate(thrust, 0);
    ctx.fillStyle = '#d97706';
    ctx.fillRect(-r * 0.5, r * 0.45, r * 1.75, 3.5);
    // Spearhead
    ctx.fillStyle = '#fef08a';
    ctx.beginPath();
    ctx.moveTo(r * 1.25, r * 0.47 - 5);
    ctx.lineTo(r * 1.9, r * 0.47);
    ctx.lineTo(r * 1.25, r * 0.47 + 5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Armored paladin body
    const armorGrad = ctx.createRadialGradient(2, 0, 3, 0, 0, r);
    armorGrad.addColorStop(0, '#34d399');
    armorGrad.addColorStop(0.6, '#059669');
    armorGrad.addColorStop(1, '#064e3b');
    ctx.fillStyle = armorGrad;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.9, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 2.4;
    ctx.stroke();

    // Broad golden pauldrons
    ctx.fillStyle = '#fbbf24';
    ctx.beginPath();
    ctx.ellipse(0, -r * 0.72, r * 0.45, r * 0.28, 0.2, 0, Math.PI * 2);
    ctx.ellipse(0, r * 0.72, r * 0.45, r * 0.28, -0.2, 0, Math.PI * 2);
    ctx.fill();

    // Front kite shield on left side
    ctx.fillStyle = hasShield ? '#fde047' : '#10b981';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(r * 0.55, -r * 0.35, r * 0.52, -1.1, 1.3);
    ctx.lineTo(r * 0.3, -r * 0.35);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Paladin helm & visor
    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.arc(3, 0, r * 0.42, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fbbf24';
    ctx.fillRect(5, -4.5, 5, 9);
  }

  _drawShieldBarrier(ctx, radius, nowSec) {
    ctx.save();
    ctx.rotate(nowSec * 0.8);
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.88)';
    ctx.fillStyle = 'rgba(16, 185, 129, 0.16)';
    ctx.lineWidth = 2.2;
    this._polygonPath(ctx, 6, radius);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  _drawRecallRing(ctx, r, progress, nowSec) {
    const p = clamp(progress, 0, 1);
    ctx.save();
    // Outer rotating rune circle
    ctx.rotate(nowSec * 2.2);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.8)';
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 6]);
    ctx.beginPath();
    ctx.arc(0, 0, r + 14, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // Channel progress arc
    ctx.save();
    ctx.strokeStyle = '#fde047';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.arc(0, 0, r + 18, -Math.PI / 2, -Math.PI / 2 + p * Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = '#fef08a';
    ctx.font = 'bold 11px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('回城中...', 0, r + 32);
    ctx.restore();
  }

  _drawStunStars(ctx, r, nowSec) {
    ctx.save();
    for (let i = 0; i < 3; i++) {
      const a = nowSec * 5.2 + (i * Math.PI * 2) / 3;
      const sx = Math.cos(a) * 14;
      const sy = -r - 48 + Math.sin(a) * 4;
      ctx.fillStyle = '#fde047';
      ctx.beginPath();
      ctx.arc(sx, sy, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  _drawHeroHud(ctx, hero, isSelf, isAlly, r) {
    const barW = 74;
    const hpH = 7;
    const mpH = 3.5;
    const baseY = -r - 28;
    const left = -barW / 2 + 6;

    // Name label
    const label = hero.name || this.config.heroes?.[hero.hero_id]?.name || hero.hero_id;
    ctx.font = 'bold 11px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = 'rgba(2, 6, 23, 0.85)';
    ctx.fillText(label, 7, baseY - 3);
    ctx.fillStyle = isSelf ? '#fef08a' : isAlly ? '#bae6fd' : '#fecaca';
    ctx.fillText(label, 6, baseY - 4);

    // Background frame
    ctx.fillStyle = 'rgba(2, 6, 23, 0.9)';
    ctx.fillRect(left - 1, baseY - 1, barW + 2, hpH + mpH + 4);

    // HP & Shield fill
    const maxHp = Math.max(1, hero.max_hp || 1);
    const hp = Math.max(0, hero.hp || 0);
    const shield = Math.max(0, hero.shield || 0);
    const totalPool = Math.max(maxHp, hp + shield);
    const hpW = clamp(hp / totalPool, 0, 1) * barW;
    const shieldW = clamp(shield / totalPool, 0, 1) * barW;

    ctx.fillStyle = isSelf ? '#22c55e' : isAlly ? '#38bdf8' : '#ef4444';
    ctx.fillRect(left, baseY, hpW, hpH);

    if (shieldW > 0) {
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(left + hpW, baseY, Math.min(barW - hpW, shieldW), hpH);
    }

    // Honor of Kings style HP segment ticks (every 250 HP)
    ctx.fillStyle = 'rgba(2, 6, 23, 0.55)';
    const segStep = 250;
    for (let v = segStep; v < totalPool; v += segStep) {
      const tx = left + (v / totalPool) * barW;
      ctx.fillRect(tx, baseY, 1, hpH);
    }

    // MP bar
    const mpRatio = clamp((hero.mp || 0) / Math.max(1, hero.max_mp || 1), 0, 1);
    ctx.fillStyle = '#3b82f6';
    ctx.fillRect(left, baseY + hpH + 1, barW * mpRatio, mpH);

    // Level badge circle on left
    const badgeX = left - 10;
    const badgeY = baseY + (hpH + mpH) / 2;
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.arc(badgeX, badgeY, 9.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = isSelf ? '#fbbf24' : '#94a3b8';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 10px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${hero.level || 1}`, badgeX, badgeY + 0.5);
  }

  _drawStructureBar(ctx, cx, cy, w, h, hp, maxHp, color, label) {
    const ratio = clamp((hp || 0) / Math.max(1, maxHp || 1), 0, 1);
    const left = cx - w / 2;

    ctx.fillStyle = 'rgba(2, 6, 23, 0.85)';
    ctx.fillRect(left - 1, cy - 1, w + 2, h + 2);
    ctx.fillStyle = color;
    ctx.fillRect(left, cy, w * ratio, h);

    ctx.font = 'bold 10px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = '#e2e8f0';
    ctx.fillText(`${label} ${Math.ceil(hp || 0)}`, cx, cy - 3);
  }

  _polygonPath(ctx, sides, radius) {
    ctx.beginPath();
    for (let i = 0; i < sides; i++) {
      const a = (i * Math.PI * 2) / sides - Math.PI / sides;
      const px = Math.cos(a) * radius;
      const py = Math.sin(a) * radius;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  }
}
