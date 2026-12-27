import { clamp } from '../contracts.js';
import { isHeroVisibleToLocal } from './hero_renderer.js';

/**
 * Renders a sleek semi-transparent tactical minimap in the top-left corner (16, 64)
 * sized 240x90 (1:10 of the 2400x900 arena), showing lane, structures, runes,
 * minions, visible heroes, and the current camera viewport rectangle.
 */
export class MinimapRenderer {
  /**
   * @param {object} config - Shared game_config.json
   */
  constructor(config) {
    this.config = config;
    this.map = config.map;
    this.mapW = this.map.width || 2400;
    this.mapH = this.map.height || 900;
    this.bushes = this.map.bushes || [];
  }

  /**
   * Renders the minimap in CSS screen coordinates.
   * @param {CanvasRenderingContext2D} ctx
   * @param {object} state - Interpolated snapshot
   * @param {object} camera - { x, y, viewW, viewH }
   * @param {string} localPlayerId
   * @param {string} localTeam
   * @param {object|null} localHero
   * @param {number} cssW
   */
  render(ctx, state, camera, localPlayerId, localTeam, localHero, cssW) {
    const mmW = cssW < 640 ? 180 : 240;
    const mmH = Math.round((mmW * this.mapH) / this.mapW);
    const mmX = 16;
    const mmY = 64;
    const sx = mmW / this.mapW;
    const sy = mmH / this.mapH;

    ctx.save();
    ctx.translate(mmX, mmY);

    // 1. Frame & dark background
    ctx.fillStyle = 'rgba(7, 14, 28, 0.82)';
    ctx.fillRect(0, 0, mmW, mmH);

    // Lane corridor
    const laneTop = (this.map.lane_y_min ?? 210) * sy;
    const laneBot = (this.map.lane_y_max ?? 690) * sy;
    ctx.fillStyle = 'rgba(30, 45, 70, 0.72)';
    ctx.fillRect(0, laneTop, mmW, laneBot - laneTop);

    // Center river divider
    ctx.strokeStyle = 'rgba(45, 212, 191, 0.32)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(mmW / 2, 0);
    ctx.lineTo(mmW / 2, mmH);
    ctx.stroke();

    // Fountains
    this._drawFountainDot(ctx, this.map.fountains?.blue, '#38bdf8', sx, sy);
    this._drawFountainDot(ctx, this.map.fountains?.red, '#fb7185', sx, sy);

    // Stealth bushes
    ctx.fillStyle = 'rgba(16, 185, 129, 0.42)';
    for (const bush of this.bushes) {
      const bx = (bush.x - bush.w / 2) * sx;
      const by = (bush.y - bush.h / 2) * sy;
      ctx.fillRect(bx, by, bush.w * sx, bush.h * sy);
    }

    // Heal rune
    const runes = state.runes && state.runes.length > 0
      ? state.runes
      : this.map.heal_rune
        ? [{ x: this.map.heal_rune.x, y: this.map.heal_rune.y, active: true }]
        : [];
    for (const rune of runes) {
      ctx.fillStyle = rune.active ? '#34d399' : '#475569';
      ctx.beginPath();
      ctx.arc(rune.x * sx, rune.y * sy, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Crystals
    for (const crystal of state.crystals || []) {
      const cx = crystal.x * sx;
      const cy = crystal.y * sy;
      ctx.fillStyle = !crystal.alive
        ? '#334155'
        : crystal.team === localTeam
          ? '#38bdf8'
          : '#ef4444';
      ctx.beginPath();
      ctx.moveTo(cx, cy - 5);
      ctx.lineTo(cx + 5, cy);
      ctx.lineTo(cx, cy + 5);
      ctx.lineTo(cx - 5, cy);
      ctx.closePath();
      ctx.fill();
    }

    // Towers
    for (const tower of state.towers || []) {
      const tx = tower.x * sx;
      const ty = tower.y * sy;
      ctx.fillStyle = !tower.alive
        ? '#334155'
        : tower.team === localTeam
          ? '#38bdf8'
          : '#ef4444';
      ctx.fillRect(tx - 3.5, ty - 3.5, 7, 7);
    }

    // Minions
    for (const minion of state.minions || []) {
      ctx.fillStyle = minion.team === localTeam ? '#7dd3fc' : '#fca5a5';
      ctx.fillRect(minion.x * sx - 1.3, minion.y * sy - 1.3, 2.6, 2.6);
    }

    // Visible Heroes (respecting bush stealth)
    for (const hero of state.heroes || []) {
      if (!hero.alive) continue;
      if (!isHeroVisibleToLocal(hero, localHero, localTeam, this.bushes)) continue;

      const hx = hero.x * sx;
      const hy = hero.y * sy;
      const isSelf = hero.id === localPlayerId;
      const isAlly = hero.team === localTeam;

      ctx.fillStyle = isSelf ? '#22c55e' : isAlly ? '#38bdf8' : '#ef4444';
      ctx.beginPath();
      ctx.arc(hx, hy, isSelf ? 4.8 : 4.2, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = isSelf ? '#fef08a' : '#ffffff';
      ctx.lineWidth = isSelf ? 1.6 : 1;
      ctx.stroke();
    }

    // Camera viewport box
    const vx = clamp(camera.x, 0, this.mapW) * sx;
    const vy = clamp(camera.y, 0, this.mapH) * sy;
    const vw = clamp(camera.viewW * sx, 4, mmW);
    const vh = clamp(camera.viewH * sy, 4, mmH);
    ctx.strokeStyle = 'rgba(248, 250, 252, 0.8)';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(vx, vy, vw, vh);

    // Outer metallic border
    ctx.strokeStyle = 'rgba(212, 175, 55, 0.65)';
    ctx.lineWidth = 1.6;
    ctx.strokeRect(0, 0, mmW, mmH);

    ctx.restore();
  }

  _drawFountainDot(ctx, fountain, color, sx, sy) {
    if (!fountain) return;
    ctx.fillStyle = color + '33';
    ctx.beginPath();
    ctx.arc(fountain.x * sx, fountain.y * sy, fountain.radius * sx, 0, Math.PI * 2);
    ctx.fill();
  }
}
