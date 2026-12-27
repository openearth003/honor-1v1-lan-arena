import { EVENT_TYPES, clamp } from '../contracts.js';

const DAMAGE_STYLES = {
  physical: { color: '#fb923c', stroke: '#431407', size: 15, prefix: '' },
  magic: { color: '#c084fc', stroke: '#2e1065', size: 15, prefix: '' },
  heal: { color: '#34d399', stroke: '#022c22', size: 15, prefix: '+' },
  tower: { color: '#f8fafc', stroke: '#0f172a', size: 15, prefix: '' },
};

/**
 * Renders active projectiles, ground zones, transient event VFX,
 * floating damage numbers, skill aiming previews, and move markers.
 */
export class VfxRenderer {
  /**
   * @param {object} config - Shared game_config.json
   */
  constructor(config) {
    this.config = config;
    this.projTrails = new Map();
    this.effects = [];
    this.floatingTexts = [];
  }

  /**
   * Ingests discrete events from a newly arrived server snapshot.
   * Returns a suggested screen shake intensity (0..14).
   * @param {Array} events
   * @param {number} nowMs
   * @param {string} localPlayerId
   * @returns {number} shakeAmount
   */
  ingestEvents(events, nowMs, localPlayerId) {
    if (!Array.isArray(events) || events.length === 0) return 0;
    let shake = 0;

    for (const ev of events) {
      if (ev.type === EVENT_TYPES.DAMAGE) {
        const isCrit = Boolean(ev.crit);
        const dmgType = ev.damage_type || 'physical';
        const style = DAMAGE_STYLES[dmgType] || DAMAGE_STYLES.physical;
        const amount = Math.round(ev.amount || 0);
        if (amount <= 0) continue;

        const jitterX = (Math.random() - 0.5) * 26;
        const jitterY = (Math.random() - 0.5) * 12;
        this.floatingTexts.push({
          x: (ev.x || 0) + jitterX,
          y: (ev.y || 0) - 24 + jitterY,
          vx: (Math.random() - 0.5) * 18,
          vy: isCrit ? -68 : -50,
          text: isCrit ? `${amount}!` : `${style.prefix}${amount}`,
          color: isCrit ? '#ef4444' : style.color,
          stroke: isCrit ? '#450a0a' : style.stroke,
          size: isCrit ? 22 : style.size,
          isCrit,
          createdAt: nowMs,
          duration: isCrit ? 950 : 750,
        });

        if (isCrit && ev.target_id === localPlayerId) {
          shake = Math.max(shake, 4.5);
        }
      } else if (ev.type === EVENT_TYPES.VFX) {
        const kind = ev.kind || 'slash';
        const durationMap = {
          slash: 260,
          dash: 320,
          frost: 550,
          meteor: 650,
          shield: 500,
          judge: 650,
          level_up: 1150,
          kill: 1300,
          tower_down: 1200,
        };
        this.effects.push({
          kind,
          x: ev.x || 0,
          y: ev.y || 0,
          tx: ev.tx ?? ev.x ?? 0,
          ty: ev.ty ?? ev.y ?? 0,
          team: ev.team || 'blue',
          text: ev.text || '',
          createdAt: nowMs,
          duration: durationMap[kind] || 500,
        });

        if (kind === 'kill' || kind === 'tower_down') {
          shake = Math.max(shake, 11);
        } else if (kind === 'meteor' || kind === 'judge') {
          shake = Math.max(shake, 7);
        }
      }
    }

    return shake;
  }

  /**
   * Renders ground-level zones & skill aim preview (drawn under heroes/minions).
   * @param {CanvasRenderingContext2D} ctx
   * @param {object} state
   * @param {object|null} localHero
   * @param {object|null} aimPreview
   * @param {object|null} moveMarker
   * @param {number} nowMs
   * @param {number} nowSec
   */
  renderGroundLayer(ctx, state, localHero, aimPreview, moveMarker, nowMs, nowSec) {
    // 1. Ground Zones
    for (const zone of state.zones || []) {
      this._renderZone(ctx, zone, nowSec);
    }

    // 2. Right-click Move Marker
    if (moveMarker) {
      this._renderMoveMarker(ctx, moveMarker, nowMs);
    }

    // 3. Skill Aiming Preview
    if (aimPreview && aimPreview.active && localHero && localHero.alive) {
      this._renderAimPreview(ctx, localHero, aimPreview, nowSec);
    }
  }

  /**
   * Renders projectiles, event VFX bursts, and floating damage numbers (drawn above units).
   * @param {CanvasRenderingContext2D} ctx
   * @param {object} state
   * @param {number} nowMs
   * @param {number} nowSec
   */
  renderAirLayer(ctx, state, nowMs, nowSec) {
    this._renderProjectiles(ctx, state.projectiles || [], nowSec);
    this._renderEffects(ctx, nowMs);
    this._renderFloatingTexts(ctx, nowMs);
  }

  _renderProjectiles(ctx, projectiles, nowSec) {
    const activeIds = new Set();

    for (const proj of projectiles) {
      activeIds.add(proj.id);
      let trail = this.projTrails.get(proj.id);
      if (!trail) {
        trail = [];
        this.projTrails.set(proj.id, trail);
      }
      trail.push({ x: proj.x, y: proj.y });
      if (trail.length > 9) trail.shift();

      const kind = proj.kind || 'basic_magic';
      const color = proj.color || (proj.team === 'blue' ? '#38bdf8' : '#fb7185');
      const r = proj.radius || (kind === 'skill_Q' ? 14 : kind === 'tower_shot' ? 13 : 9);
      const angle = Math.atan2(proj.vy || 0, proj.vx || 1);

      ctx.save();
      // Glowing ribbon trail
      if (trail.length >= 2) {
        for (let i = 1; i < trail.length; i++) {
          const p0 = trail[i - 1];
          const p1 = trail[i];
          const t = i / trail.length;
          ctx.strokeStyle = color;
          ctx.globalAlpha = t * 0.55;
          ctx.lineWidth = r * 1.15 * t;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();
        }
      }

      ctx.globalAlpha = 1;
      ctx.translate(proj.x, proj.y);
      ctx.rotate(angle);

      // Outer glow halo
      const glow = ctx.createRadialGradient(0, 0, 1, 0, 0, r * 2);
      glow.addColorStop(0, '#ffffff');
      glow.addColorStop(0.35, color);
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, r * 2, 0, Math.PI * 2);
      ctx.fill();

      if (kind === 'skill_Q') {
        // Sleek star-missile spearhead
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.moveTo(r * 1.4, 0);
        ctx.lineTo(-r * 0.9, -r * 0.72);
        ctx.lineTo(-r * 0.45, 0);
        ctx.lineTo(-r * 0.9, r * 0.72);
        ctx.closePath();
        ctx.fill();
      } else if (kind === 'tower_shot') {
        // Heavy blazing tower bolt
        ctx.fillStyle = '#fef08a';
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.75, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = color;
        ctx.lineWidth = 2.5;
        ctx.stroke();
      } else {
        // Crisp arcane/minion energy orb
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.58, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    }

    // Prune trails of expired projectiles
    for (const id of this.projTrails.keys()) {
      if (!activeIds.has(id)) {
        this.projTrails.delete(id);
      }
    }
  }

  _renderZone(ctx, zone, nowSec) {
    const r = zone.radius || 120;
    const progress = clamp((zone.elapsed || 0) / Math.max(0.05, zone.duration || 0.5), 0, 1);
    const kind = zone.kind || 'W_frost';

    ctx.save();
    ctx.translate(zone.x, zone.y);

    if (kind === 'W_frost') {
      // Icy crystalline circle
      ctx.fillStyle = zone.active ? 'rgba(56, 189, 248, 0.24)' : 'rgba(56, 189, 248, 0.12)';
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = '#7dd3fc';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.stroke();

      // Rotating frost hexagram
      ctx.rotate(nowSec * 1.4);
      ctx.strokeStyle = 'rgba(186, 230, 253, 0.75)';
      ctx.lineWidth = 1.6;
      for (let i = 0; i < 6; i++) {
        const a = (i * Math.PI) / 3;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(a) * r * 0.9, Math.sin(a) * r * 0.9);
        ctx.stroke();
      }
    } else if (kind === 'E_meteor') {
      // Warning ring -> expanding inner fill -> fiery meteor impact
      ctx.fillStyle = 'rgba(239, 68, 68, 0.14)';
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();

      // Expanding inner charge circle
      ctx.fillStyle = 'rgba(249, 115, 22, 0.28)';
      ctx.beginPath();
      ctx.arc(0, 0, r * progress, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = '#fb923c';
      ctx.lineWidth = 2.5;
      ctx.setLineDash([10, 6]);
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Descending meteor fireball
      if (!zone.active) {
        const dropY = -(1 - progress) * 240;
        const meteorGrad = ctx.createRadialGradient(0, dropY, 4, 0, dropY, 34);
        meteorGrad.addColorStop(0, '#fef08a');
        meteorGrad.addColorStop(0.5, '#f97316');
        meteorGrad.addColorStop(1, 'rgba(220, 38, 38, 0)');
        ctx.fillStyle = meteorGrad;
        ctx.beginPath();
        ctx.arc(0, dropY, 34, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (kind === 'E_sword') {
      // Golden sword-rain array
      ctx.fillStyle = 'rgba(249, 115, 22, 0.16)';
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.stroke();

      // Falling spectral swords inside array
      for (let i = 0; i < 6; i++) {
        const a = (i * Math.PI * 2) / 6 + nowSec * 2;
        const sx = Math.cos(a) * (r * 0.55);
        const sy = Math.sin(a) * (r * 0.55);
        const fallOffset = ((nowSec * 3 + i * 0.25) % 1) * 40;
        ctx.fillStyle = '#fde047';
        ctx.fillRect(sx - 2, sy - 42 + fallOffset, 4, 24);
      }
    } else if (kind === 'E_judge') {
      // Radiant golden judgment pillar
      ctx.fillStyle = 'rgba(251, 191, 36, 0.2)';
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.stroke();

      // Inner beam
      const beamGrad = ctx.createLinearGradient(-r * 0.45, 0, r * 0.45, 0);
      beamGrad.addColorStop(0, 'rgba(251, 191, 36, 0)');
      beamGrad.addColorStop(0.5, 'rgba(254, 240, 138, 0.5)');
      beamGrad.addColorStop(1, 'rgba(251, 191, 36, 0)');
      ctx.fillStyle = beamGrad;
      ctx.fillRect(-r * 0.45, -220, r * 0.9, 220);
    } else if (kind === 'W_shield') {
      // Healing & shield pulse
      ctx.strokeStyle = `rgba(16, 185, 129, ${1 - progress * 0.7})`;
      ctx.fillStyle = `rgba(251, 191, 36, ${(1 - progress) * 0.22})`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, r * (0.4 + progress * 0.6), 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    ctx.restore();
  }

  _renderEffects(ctx, nowMs) {
    const alive = [];
    for (const fx of this.effects) {
      const age = nowMs - fx.createdAt;
      if (age < 0 || age >= fx.duration) continue;
      alive.push(fx);

      const t = clamp(age / fx.duration, 0, 1);
      const alpha = 1 - t;

      ctx.save();
      ctx.globalAlpha = alpha;

      if (fx.kind === 'slash') {
        const ang = Math.atan2(fx.ty - fx.y, fx.tx - fx.x);
        ctx.translate(fx.x, fx.y);
        ctx.rotate(ang);
        ctx.strokeStyle = fx.team === 'blue' ? '#fde047' : '#fb923c';
        ctx.lineWidth = 6 * (1 - t * 0.5);
        ctx.beginPath();
        ctx.arc(10, 0, 46 + t * 18, -1.05, 1.05);
        ctx.stroke();
      } else if (fx.kind === 'dash') {
        // Afterimages from (x, y) -> (tx, ty)
        const steps = 4;
        for (let i = 0; i < steps; i++) {
          const f = i / steps;
          const px = fx.x + (fx.tx - fx.x) * f;
          const py = fx.y + (fx.ty - fx.y) * f;
          ctx.fillStyle = fx.team === 'blue' ? 'rgba(56, 189, 248, 0.35)' : 'rgba(251, 146, 60, 0.35)';
          ctx.beginPath();
          ctx.arc(px, py, 18 * (1 - t * 0.4), 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.strokeStyle = '#fef08a';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(fx.x, fx.y);
        ctx.lineTo(fx.tx, fx.ty);
        ctx.stroke();
      } else if (fx.kind === 'frost') {
        ctx.translate(fx.x, fx.y);
        ctx.strokeStyle = '#bae6fd';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(0, 0, 28 + t * 75, 0, Math.PI * 2);
        ctx.stroke();
      } else if (fx.kind === 'meteor') {
        ctx.translate(fx.x, fx.y);
        const blastGrad = ctx.createRadialGradient(0, 0, 5, 0, 0, 40 + t * 115);
        blastGrad.addColorStop(0, 'rgba(254, 240, 138, 0.9)');
        blastGrad.addColorStop(0.5, 'rgba(249, 115, 22, 0.65)');
        blastGrad.addColorStop(1, 'rgba(220, 38, 38, 0)');
        ctx.fillStyle = blastGrad;
        ctx.beginPath();
        ctx.arc(0, 0, 40 + t * 115, 0, Math.PI * 2);
        ctx.fill();
      } else if (fx.kind === 'shield' || fx.kind === 'judge') {
        ctx.translate(fx.x, fx.y);
        ctx.strokeStyle = fx.kind === 'judge' ? '#fde047' : '#34d399';
        ctx.lineWidth = 4 * (1 - t * 0.5);
        ctx.beginPath();
        ctx.arc(0, 0, 24 + t * 115, 0, Math.PI * 2);
        ctx.stroke();
      } else if (fx.kind === 'level_up') {
        ctx.translate(fx.x, fx.y);
        const colGrad = ctx.createLinearGradient(-22, 0, 22, 0);
        colGrad.addColorStop(0, 'rgba(251, 191, 36, 0)');
        colGrad.addColorStop(0.5, 'rgba(253, 224, 71, 0.65)');
        colGrad.addColorStop(1, 'rgba(251, 191, 36, 0)');
        ctx.fillStyle = colGrad;
        ctx.fillRect(-22, -140, 44, 150);

        ctx.fillStyle = '#fde047';
        ctx.font = 'bold 14px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(fx.text || '升级!', 0, -42 - t * 28);
      } else if (fx.kind === 'kill' || fx.kind === 'tower_down') {
        ctx.translate(fx.x, fx.y);
        const maxR = fx.kind === 'tower_down' ? 160 : 110;
        ctx.strokeStyle = fx.kind === 'tower_down' ? '#fb923c' : '#ef4444';
        ctx.lineWidth = 5 * (1 - t * 0.6);
        ctx.beginPath();
        ctx.arc(0, 0, 18 + t * maxR, 0, Math.PI * 2);
        ctx.stroke();

        const banner = fx.text || (fx.kind === 'tower_down' ? '防御塔被摧毁!' : '击杀!');
        ctx.font = 'bold 18px sans-serif';
        ctx.textAlign = 'center';
        ctx.strokeStyle = '#020617';
        ctx.lineWidth = 4;
        ctx.strokeText(banner, 0, -35 - t * 35);
        ctx.fillStyle = '#fef08a';
        ctx.fillText(banner, 0, -35 - t * 35);
      }

      ctx.restore();
    }
    this.effects = alive;
  }

  _renderFloatingTexts(ctx, nowMs) {
    const alive = [];
    for (const ft of this.floatingTexts) {
      const age = nowMs - ft.createdAt;
      if (age < 0 || age >= ft.duration) continue;
      alive.push(ft);

      const t = clamp(age / ft.duration, 0, 1);
      const sec = age / 1000;
      const px = ft.x + ft.vx * sec;
      const py = ft.y + ft.vy * sec + 45 * sec * sec;
      const alpha = t < 0.7 ? 1 : 1 - (t - 0.7) / 0.3;
      const popScale = ft.isCrit && t < 0.18 ? 1 + (0.18 - t) * 2.2 : 1;

      ctx.save();
      ctx.globalAlpha = clamp(alpha, 0, 1);
      ctx.translate(px, py);
      ctx.scale(popScale, popScale);
      ctx.font = `900 ${ft.size}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = ft.stroke;
      ctx.strokeText(ft.text, 0, 0);
      ctx.fillStyle = ft.color;
      ctx.fillText(ft.text, 0, 0);
      ctx.restore();
    }
    this.floatingTexts = alive;
  }

  _renderMoveMarker(ctx, marker, nowMs) {
    // Support either performance.now() or Date.now() timestamps seamlessly
    const refNow = marker.createdAt > 1e11 ? Date.now() : nowMs;
    const age = refNow - marker.createdAt;
    const duration = 650;
    if (age < 0 || age > duration) return;

    const t = clamp(age / duration, 0, 1);
    const alpha = 1 - t;

    ctx.save();
    ctx.translate(marker.x, marker.y);
    ctx.globalAlpha = alpha;

    // Expanding ground ripple
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(0, 0, 6 + t * 24, 0, Math.PI * 2);
    ctx.stroke();

    // Downward chevron
    const bounce = Math.sin(t * Math.PI) * 8;
    ctx.strokeStyle = '#a7f3d0';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(-7, -14 - bounce);
    ctx.lineTo(0, -6 - bounce);
    ctx.lineTo(7, -14 - bounce);
    ctx.stroke();

    ctx.restore();
  }

  _renderAimPreview(ctx, localHero, preview, nowSec) {
    const heroCfg = this.config.heroes?.[localHero.hero_id];
    const skill = heroCfg?.skills?.[preview.slot];
    if (!skill) return;

    const hx = localHero.x;
    const hy = localHero.y;
    const dx = (preview.worldX ?? hx) - hx;
    const dy = (preview.worldY ?? hy) - hy;
    const dist = Math.hypot(dx, dy);
    const angle = dist > 1 ? Math.atan2(dy, dx) : (localHero.facing || 0);

    const range = skill.range || 0;
    const aoeRadius = skill.radius || 80;
    const width = skill.width || (skill.radius ? skill.radius * 2 : 52);

    ctx.save();

    // 1. Cast range ring
    if (range > 0) {
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
      ctx.fillStyle = 'rgba(56, 189, 248, 0.05)';
      ctx.lineWidth = 1.8;
      ctx.setLineDash([8, 6]);
      ctx.beginPath();
      ctx.arc(hx, hy, range, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 2. Skill shape indicator
    if (skill.type === 'dash_line' || skill.type === 'projectile') {
      const len = range > 0 ? range : 260;
      ctx.save();
      ctx.translate(hx, hy);
      ctx.rotate(angle);

      // Translucent corridor
      ctx.fillStyle = 'rgba(56, 189, 248, 0.2)';
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.85)';
      ctx.lineWidth = 2;
      ctx.fillRect(0, -width / 2, len, width);
      ctx.strokeRect(0, -width / 2, len, width);

      // Arrowhead at tip
      ctx.fillStyle = 'rgba(186, 230, 253, 0.85)';
      ctx.beginPath();
      ctx.moveTo(len + 12, 0);
      ctx.lineTo(len - 10, -width * 0.45);
      ctx.lineTo(len - 10, width * 0.45);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    } else if (skill.type === 'cone_aoe') {
      const coneR = Math.max(range, aoeRadius);
      const halfSpan = 0.65; // ~75 deg cone
      ctx.save();
      ctx.translate(hx, hy);
      ctx.fillStyle = 'rgba(249, 115, 22, 0.24)';
      ctx.strokeStyle = 'rgba(253, 224, 71, 0.88)';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, coneR, angle - halfSpan, angle + halfSpan);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    } else if (skill.type === 'ground_aoe' || skill.type === 'target_aoe') {
      const clampedDist = range > 0 ? Math.min(dist, range) : dist;
      const tx = hx + Math.cos(angle) * clampedDist;
      const ty = hy + Math.sin(angle) * clampedDist;

      // Dashed tether line
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.5)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 5]);
      ctx.beginPath();
      ctx.moveTo(hx, hy);
      ctx.lineTo(tx, ty);
      ctx.stroke();
      ctx.setLineDash([]);

      // Target AOE circle
      const pulse = 1 + Math.sin(nowSec * 6) * 0.03;
      ctx.fillStyle = 'rgba(56, 189, 248, 0.22)';
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(tx, ty, aoeRadius * pulse, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Inner crosshair
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.7)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(tx - 10, ty);
      ctx.lineTo(tx + 10, ty);
      ctx.moveTo(tx, ty - 10);
      ctx.lineTo(tx, ty + 10);
      ctx.stroke();
    } else if (skill.type === 'self_buff_aoe') {
      ctx.fillStyle = 'rgba(16, 185, 129, 0.18)';
      ctx.strokeStyle = '#34d399';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(hx, hy, aoeRadius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    ctx.restore();
  }
}
