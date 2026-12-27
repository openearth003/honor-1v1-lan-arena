import { clamp } from '../contracts.js';

/**
 * Renders the 2400x900 Honor of Kings style 1v1 arena:
 * outer dark-stone/jungle borders, tiled middle lane, fountains,
 * swaying stealth bushes, and the central heal rune.
 */
export class MapRenderer {
  /**
   * @param {object} config - Shared game_config.json object
   */
  constructor(config) {
    this.config = config;
    this.map = config.map;
    this.width = this.map.width || 2400;
    this.height = this.map.height || 900;
    this.laneMin = this.map.lane_y_min ?? 210;
    this.laneMax = this.map.lane_y_max ?? 690;
    this.laneCenterY = this.map.lane_center_y ?? 450;

    this.staticCanvas = null;
    this._buildStaticCache();
  }

  /**
   * Pre-renders static terrain, lane flagstones, jungle borders, and base stonework
   * onto an offscreen canvas for fast 60fps drawing.
   */
  _buildStaticCache() {
    if (typeof document === 'undefined') return;
    const off = document.createElement('canvas');
    off.width = this.width;
    off.height = this.height;
    const ctx = off.getContext('2d');

    // 1. Deep twilight jungle background
    const bgGrad = ctx.createLinearGradient(0, 0, this.width, this.height);
    bgGrad.addColorStop(0, '#07111e');
    bgGrad.addColorStop(0.5, '#0c1829');
    bgGrad.addColorStop(1, '#150d1c');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, this.width, this.height);

    // Subtle team-side ambient glow in jungle
    const blueGlow = ctx.createRadialGradient(220, this.laneCenterY, 40, 220, this.laneCenterY, 680);
    blueGlow.addColorStop(0, 'rgba(37, 99, 235, 0.16)');
    blueGlow.addColorStop(1, 'rgba(37, 99, 235, 0)');
    ctx.fillStyle = blueGlow;
    ctx.fillRect(0, 0, this.width / 2, this.height);

    const redGlow = ctx.createRadialGradient(this.width - 220, this.laneCenterY, 40, this.width - 220, this.laneCenterY, 680);
    redGlow.addColorStop(0, 'rgba(225, 29, 72, 0.16)');
    redGlow.addColorStop(1, 'rgba(225, 29, 72, 0)');
    ctx.fillStyle = redGlow;
    ctx.fillRect(this.width / 2, 0, this.width / 2, this.height);

    // 2. Decorative jungle rocky plateaus & foliage silhouettes (top & bottom outer terrain)
    this._drawJungleBorders(ctx);

    // 3. Middle lane stone floor
    this._drawStoneLane(ctx);

    // 4. Center river / rune crossing strip
    this._drawCenterCrossing(ctx);

    // 5. Fountain stone dais bases
    this._drawFountainBase(ctx, this.map.fountains.blue, '#38bdf8', '#1d4ed8');
    this._drawFountainBase(ctx, this.map.fountains.red, '#fb7185', '#be123c');

    this.staticCanvas = off;
  }

  _drawJungleBorders(ctx) {
    // Rock cliff bevel along top & bottom edges of lane
    const topCliffGrad = ctx.createLinearGradient(0, 0, 0, this.laneMin);
    topCliffGrad.addColorStop(0, '#060c17');
    topCliffGrad.addColorStop(0.82, '#0f1d32');
    topCliffGrad.addColorStop(1, '#1a2c47');
    ctx.fillStyle = topCliffGrad;
    ctx.fillRect(0, 0, this.width, this.laneMin);

    const botCliffGrad = ctx.createLinearGradient(0, this.laneMax, 0, this.height);
    botCliffGrad.addColorStop(0, '#1a2c47');
    botCliffGrad.addColorStop(0.18, '#0f1d32');
    botCliffGrad.addColorStop(1, '#060c17');
    ctx.fillStyle = botCliffGrad;
    ctx.fillRect(0, this.laneMax, this.width, this.height - this.laneMax);

    // Stylized jungle rock & pine/canopy clusters (deterministic pseudo-random)
    const drawCluster = (cx, cy, r, tint) => {
      ctx.save();
      ctx.translate(cx, cy);
      // Outer shadow
      ctx.fillStyle = 'rgba(2, 6, 15, 0.65)';
      ctx.beginPath();
      ctx.ellipse(6, 10, r * 1.08, r * 0.85, 0, 0, Math.PI * 2);
      ctx.fill();

      // Rock / canopy base
      const grad = ctx.createRadialGradient(-r * 0.25, -r * 0.25, r * 0.1, 0, 0, r);
      grad.addColorStop(0, tint);
      grad.addColorStop(1, '#0b1624');
      ctx.fillStyle = grad;
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const ang = (i / 8) * Math.PI * 2;
        const rad = r * (0.82 + ((i * 37 + Math.floor(cx)) % 17) / 60);
        const px = Math.cos(ang) * rad;
        const py = Math.sin(ang) * rad * 0.82;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();
    };

    for (let x = 70; x < this.width; x += 155) {
      const jitterYTop = 75 + ((x * 19) % 70);
      const jitterRTop = 34 + ((x * 7) % 24);
      const topTint = x < 1200 ? '#16324a' : '#26203d';
      drawCluster(x, jitterYTop, jitterRTop, topTint);
      drawCluster(x + 65, 36 + ((x * 13) % 45), 28 + ((x * 5) % 16), '#11253a');

      const jitterYBot = this.laneMax + 55 + ((x * 23) % 85);
      const jitterRBot = 34 + ((x * 11) % 24);
      const botTint = x < 1200 ? '#16324a' : '#26203d';
      drawCluster(x + 30, jitterYBot, jitterRBot, botTint);
      drawCluster(x - 20, this.height - 40 - ((x * 17) % 35), 26 + ((x * 9) % 16), '#11253a');
    }

    // Glowing arcane boundary lanterns along lane edges
    for (let x = 240; x <= this.width - 240; x += 320) {
      const color = x < 1200 ? '#38bdf8' : x > 1200 ? '#fb7185' : '#2dd4bf';
      this._drawLantern(ctx, x, this.laneMin - 24, color);
      this._drawLantern(ctx, x, this.laneMax + 24, color);
    }
  }

  _drawLantern(ctx, x, y, color) {
    const glow = ctx.createRadialGradient(x, y, 2, x, y, 30);
    glow.addColorStop(0, color);
    glow.addColorStop(0.35, color + '55');
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(x, y, 30, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#1e293b';
    ctx.beginPath();
    ctx.arc(x, y, 8, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, 4.5, 0, Math.PI * 2);
    ctx.fill();
  }

  _drawStoneLane(ctx) {
    const laneH = this.laneMax - this.laneMin;
    const laneGrad = ctx.createLinearGradient(0, this.laneMin, 0, this.laneMax);
    laneGrad.addColorStop(0, '#162235');
    laneGrad.addColorStop(0.14, '#1e2d44');
    laneGrad.addColorStop(0.5, '#24354f');
    laneGrad.addColorStop(0.86, '#1e2d44');
    laneGrad.addColorStop(1, '#162235');
    ctx.fillStyle = laneGrad;
    ctx.fillRect(0, this.laneMin, this.width, laneH);

    // Flagstone grid tiles
    const tileW = 80;
    const tileH = 60;
    ctx.lineWidth = 1.2;
    for (let row = 0; row * tileH < laneH; row++) {
      const y = this.laneMin + row * tileH;
      const offset = (row % 2) * (tileW / 2);
      for (let x = -offset; x < this.width; x += tileW) {
        const shade = ((Math.floor(x / tileW) * 13 + row * 7) % 5) * 0.015;
        ctx.fillStyle = `rgba(255, 255, 255, ${shade})`;
        ctx.fillRect(x + 2, y + 2, tileW - 4, tileH - 4);
        ctx.strokeStyle = 'rgba(7, 13, 24, 0.45)';
        ctx.strokeRect(x + 1, y + 1, tileW - 2, tileH - 2);
      }
    }

    // Center runway runner path
    const runnerGrad = ctx.createLinearGradient(0, this.laneCenterY - 56, 0, this.laneCenterY + 56);
    runnerGrad.addColorStop(0, 'rgba(15, 23, 42, 0)');
    runnerGrad.addColorStop(0.5, 'rgba(148, 163, 184, 0.12)');
    runnerGrad.addColorStop(1, 'rgba(15, 23, 42, 0)');
    ctx.fillStyle = runnerGrad;
    ctx.fillRect(140, this.laneCenterY - 56, this.width - 280, 112);

    // Glowing lane inlaid runes (Blue left / Red right)
    ctx.save();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
    ctx.beginPath();
    ctx.moveTo(260, this.laneCenterY);
    ctx.lineTo(1110, this.laneCenterY);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(251, 113, 133, 0.25)';
    ctx.beginPath();
    ctx.moveTo(1290, this.laneCenterY);
    ctx.lineTo(2140, this.laneCenterY);
    ctx.stroke();
    ctx.restore();

    // Ornate golden-bronze lane border curbs
    const drawCurb = (y, isTop) => {
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, y - 6, this.width, 12);

      const trimGrad = ctx.createLinearGradient(0, 0, this.width, 0);
      trimGrad.addColorStop(0, '#38bdf8');
      trimGrad.addColorStop(0.45, '#d4af37');
      trimGrad.addColorStop(0.55, '#d4af37');
      trimGrad.addColorStop(1, '#fb7185');
      ctx.fillStyle = trimGrad;
      ctx.fillRect(0, isTop ? y - 2 : y - 1, this.width, 3);
    };
    drawCurb(this.laneMin, true);
    drawCurb(this.laneMax, false);
  }

  _drawCenterCrossing(ctx) {
    const cx = this.width / 2;
    const cy = this.laneCenterY;

    // Shallow glowing river strip crossing vertically at x = 1200
    const riverGrad = ctx.createLinearGradient(cx - 85, 0, cx + 85, 0);
    riverGrad.addColorStop(0, 'rgba(14, 116, 144, 0)');
    riverGrad.addColorStop(0.5, 'rgba(20, 184, 166, 0.14)');
    riverGrad.addColorStop(1, 'rgba(14, 116, 144, 0)');
    ctx.fillStyle = riverGrad;
    ctx.fillRect(cx - 85, 0, 170, this.height);

    // Center Arena Stone Medallion
    ctx.save();
    ctx.translate(cx, cy);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
    ctx.beginPath();
    ctx.arc(0, 0, 92, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = 'rgba(212, 175, 55, 0.48)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(0, 0, 90, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(45, 212, 191, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(0, 0, 72, 0, Math.PI * 2);
    ctx.stroke();

    // Compass points
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      ctx.strokeStyle = i % 2 === 0 ? 'rgba(212, 175, 55, 0.4)' : 'rgba(56, 189, 248, 0.25)';
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * 32, Math.sin(a) * 32);
      ctx.lineTo(Math.cos(a) * 86, Math.sin(a) * 86);
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawFountainBase(ctx, fountain, lightColor, darkColor) {
    if (!fountain) return;
    const { x, y, radius } = fountain;
    ctx.save();
    ctx.translate(x, y);

    const floorGlow = ctx.createRadialGradient(0, 0, radius * 0.2, 0, 0, radius * 1.35);
    floorGlow.addColorStop(0, `${lightColor}44`);
    floorGlow.addColorStop(0.7, `${darkColor}22`);
    floorGlow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = floorGlow;
    ctx.beginPath();
    ctx.arc(0, 0, radius * 1.35, 0, Math.PI * 2);
    ctx.fill();

    // Stepped stone platform
    ctx.fillStyle = '#132036';
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = lightColor;
    ctx.lineWidth = 2.5;
    ctx.stroke();

    ctx.fillStyle = '#1d2f4d';
    ctx.beginPath();
    ctx.arc(0, 0, radius * 0.68, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Inner rune star
    ctx.strokeStyle = `${lightColor}99`;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3;
      const px = Math.cos(a) * (radius * 0.56);
      const py = Math.sin(a) * (radius * 0.56);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.stroke();

    ctx.restore();
  }

  /**
   * Renders the map background, animated fountain rings, center emblem pulse,
   * heal rune, and stealth bushes.
   * @param {CanvasRenderingContext2D} ctx
   * @param {number} nowSec - Current animation time in seconds
   * @param {Array} runes - Snapshot runes array
   * @param {object|null} localHero - Interpolated local hero (for bush translucency)
   */
  render(ctx, nowSec, runes, localHero) {
    if (this.staticCanvas) {
      ctx.drawImage(this.staticCanvas, 0, 0);
    } else {
      ctx.fillStyle = '#0c1829';
      ctx.fillRect(0, 0, this.width, this.height);
    }

    // Animated fountain healing aura rings
    this._renderFountainAura(ctx, this.map.fountains.blue, '#38bdf8', nowSec);
    this._renderFountainAura(ctx, this.map.fountains.red, '#fb7185', nowSec);

    // Center rotating rune ring
    this._renderCenterEmblemPulse(ctx, nowSec);

    // Middle Heal Rune
    this._renderHealRunes(ctx, runes, nowSec);

    // Stealth bushes (with swaying foliage & translucency if localHero is inside)
    this._renderBushes(ctx, nowSec, localHero);
  }

  _renderFountainAura(ctx, fountain, color, nowSec) {
    if (!fountain) return;
    const { x, y, radius } = fountain;
    ctx.save();
    ctx.translate(x, y);

    // Expanding pulse ring
    const phase = (nowSec * 0.55) % 1;
    const pulseR = radius * (0.45 + phase * 0.55);
    ctx.strokeStyle = color;
    ctx.globalAlpha = (1 - phase) * 0.55;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(0, 0, pulseR, 0, Math.PI * 2);
    ctx.stroke();

    // Rotating dashed outer circle
    ctx.globalAlpha = 0.5;
    ctx.rotate(nowSec * 0.4);
    ctx.setLineDash([12, 10]);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, radius - 4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Healing cross emblem in center
    ctx.rotate(-nowSec * 0.4);
    ctx.globalAlpha = 0.7 + Math.sin(nowSec * 3) * 0.2;
    ctx.fillStyle = '#34d399';
    ctx.fillRect(-3, -11, 6, 22);
    ctx.fillRect(-11, -3, 22, 6);

    ctx.restore();
  }

  _renderCenterEmblemPulse(ctx, nowSec) {
    const cx = this.width / 2;
    const cy = this.laneCenterY;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(nowSec * 0.25);
    ctx.strokeStyle = 'rgba(45, 212, 191, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([10, 14]);
    ctx.beginPath();
    ctx.arc(0, 0, 56, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  _renderHealRunes(ctx, runes, nowSec) {
    const fallback = this.map.heal_rune;
    const list = runes && runes.length > 0
      ? runes
      : fallback
        ? [{ id: 'heal_rune', x: fallback.x, y: fallback.y, active: true, respawn_timer: 0 }]
        : [];

    const radius = fallback?.radius ?? 24;
    const respawnMax = fallback?.respawn_sec ?? 30;

    for (const rune of list) {
      ctx.save();
      ctx.translate(rune.x, rune.y);

      if (rune.active) {
        const bob = Math.sin(nowSec * 3.4) * 3.5;

        // Ground glow ring
        const pulse = 0.88 + Math.sin(nowSec * 4) * 0.12;
        const glow = ctx.createRadialGradient(0, 0, 4, 0, 0, radius * 1.9);
        glow.addColorStop(0, 'rgba(16, 185, 129, 0.55)');
        glow.addColorStop(0.55, 'rgba(34, 211, 238, 0.25)');
        glow.addColorStop(1, 'rgba(16, 185, 129, 0)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(0, 0, radius * 1.9 * pulse, 0, Math.PI * 2);
        ctx.fill();

        // Rotating emerald rune ring
        ctx.save();
        ctx.rotate(nowSec * 1.2);
        ctx.strokeStyle = 'rgba(52, 211, 153, 0.7)';
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 6]);
        ctx.beginPath();
        ctx.arc(0, 0, radius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();

        // Floating orb
        ctx.translate(0, bob);
        const orbGrad = ctx.createRadialGradient(-4, -5, 2, 0, 0, radius * 0.72);
        orbGrad.addColorStop(0, '#ecfeff');
        orbGrad.addColorStop(0.45, '#2dd4bf');
        orbGrad.addColorStop(1, '#059669');
        ctx.fillStyle = orbGrad;
        ctx.beginPath();
        ctx.arc(0, 0, radius * 0.68, 0, Math.PI * 2);
        ctx.fill();

        // Inner heal cross
        ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
        ctx.fillRect(-2, -7, 4, 14);
        ctx.fillRect(-7, -2, 14, 4);
      } else {
        // Respawn cooldown ring
        const remaining = Math.max(0, rune.respawn_timer || 0);
        const progress = clamp(1 - remaining / respawnMax, 0, 1);

        ctx.fillStyle = 'rgba(15, 23, 42, 0.75)';
        ctx.beginPath();
        ctx.arc(0, 0, radius * 0.85, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(0, 0, radius * 0.85, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = '#34d399';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(0, 0, radius * 0.85, -Math.PI / 2, -Math.PI / 2 + progress * Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = '#cbd5e1';
        ctx.font = 'bold 12px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`${Math.ceil(remaining)}`, 0, 1);
      }

      ctx.restore();
    }
  }

  /**
   * Checks whether a world coordinate lies inside a bush rectangle.
   * @param {number} px
   * @param {number} py
   * @param {object} bush
   * @returns {boolean}
   */
  static isPointInBush(px, py, bush) {
    return (
      Math.abs(px - bush.x) <= bush.w / 2 + 8 &&
      Math.abs(py - bush.y) <= bush.h / 2 + 8
    );
  }

  _renderBushes(ctx, nowSec, localHero) {
    const bushes = this.map.bushes || [];
    for (const bush of bushes) {
      const left = bush.x - bush.w / 2;
      const top = bush.y - bush.h / 2;
      const localInside = Boolean(
        localHero &&
          localHero.alive &&
          localHero.in_bush &&
          MapRenderer.isPointInBush(localHero.x, localHero.y, bush)
      );

      ctx.save();
      ctx.globalAlpha = localInside ? 0.45 : 0.92;

      // Ground shadow & recessed grass patch
      ctx.fillStyle = 'rgba(5, 30, 22, 0.65)';
      this._roundRect(ctx, left - 4, top - 2, bush.w + 8, bush.h + 8, 24);
      ctx.fill();

      // Subtle glowing stealth outline
      ctx.strokeStyle = localInside ? 'rgba(52, 211, 153, 0.6)' : 'rgba(16, 185, 129, 0.25)';
      ctx.lineWidth = 1.5;
      this._roundRect(ctx, left, top, bush.w, bush.h, 22);
      ctx.stroke();

      // Layered swaying grass tufts
      const cols = Math.floor(bush.w / 24);
      const rows = 3;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c <= cols; c++) {
          const bx = left + 14 + (c * (bush.w - 28)) / Math.max(1, cols);
          const by = top + 14 + (r * (bush.h - 28)) / (rows - 1);
          const sway = Math.sin(nowSec * 2.3 + c * 0.9 + r * 1.4) * 3.5;

          ctx.fillStyle = r === 0 ? '#064e3b' : r === 1 ? '#047857' : '#10b981';
          ctx.beginPath();
          ctx.ellipse(bx + sway * 0.4, by + 2, 16, 11, 0, 0, Math.PI * 2);
          ctx.fill();

          // Grass blades
          ctx.fillStyle = r === 2 ? '#34d399' : '#059669';
          ctx.beginPath();
          ctx.moveTo(bx - 6, by + 4);
          ctx.quadraticCurveTo(bx - 2 + sway, by - 14, bx + 2 + sway * 1.2, by - 16);
          ctx.quadraticCurveTo(bx + 5 + sway * 0.5, by - 4, bx + 5, by + 4);
          ctx.closePath();
          ctx.fill();
        }
      }

      ctx.restore();
    }
  }

  _roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
}
