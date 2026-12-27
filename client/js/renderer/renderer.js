import { clamp, lerp, lerpAngle } from '../contracts.js';
import { MapRenderer } from './map_renderer.js';
import { HeroRenderer } from './hero_renderer.js';
import { VfxRenderer } from './vfx_renderer.js';
import { MinimapRenderer } from './minimap_renderer.js';

/**
 * Main 60fps HTML5 Canvas 2D GameRenderer.
 * Handles responsive DPR scaling, 30Hz->60fps snapshot interpolation,
 * smooth clamped camera follow, screen shake, and layered sub-renderers.
 */
export class GameRenderer {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {object} config - Shared game_config.json
   */
  constructor(canvas, config) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.config = config;

    this.mapW = config.map?.width || 2400;
    this.mapH = config.map?.height || 900;
    this.snapshotIntervalMs = 1000 / (config.server?.snapshot_rate || 30);

    this.mapRenderer = new MapRenderer(config);
    this.heroRenderer = new HeroRenderer(config);
    this.vfxRenderer = new VfxRenderer(config);
    this.minimapRenderer = new MinimapRenderer(config);

    this.localPlayerId = null;
    this.localTeam = 'blue';

    this.prevSnapshot = null;
    this.currSnapshot = null;
    this.prevRecvMs = 0;
    this.currRecvMs = 0;

    this.aimPreview = null;
    this.moveMarker = null;

    this.camera = {
      x: 0,
      y: 0,
      viewW: 1280,
      viewH: 720,
      scale: 1,
      initialized: false,
    };

    this.shakeIntensity = 0;
    this.lastRenderMs = 0;
  }

  /**
   * Sets the local player ID and team for camera follow, HUD colors, and stealth visibility.
   * @param {string} playerId
   * @param {'blue'|'red'} team
   */
  setLocalPlayer(playerId, team) {
    this.localPlayerId = playerId;
    this.localTeam = team || 'blue';
  }

  /**
   * Pushes an authoritative 30Hz server game_state snapshot for interpolation.
   * @param {object} gameState
   */
  pushSnapshot(gameState) {
    if (!gameState) return;
    const now = performance.now();
    this.prevSnapshot = this.currSnapshot;
    this.prevRecvMs = this.currRecvMs;
    this.currSnapshot = gameState;
    this.currRecvMs = now;

    const shake = this.vfxRenderer.ingestEvents(gameState.events, now, this.localPlayerId);
    if (shake > 0) {
      this.shakeIntensity = Math.min(14, Math.max(this.shakeIntensity, shake));
    }
  }

  /**
   * Sets or clears the skill aiming preview overlay.
   * @param {{ active: boolean, slot: 'Q'|'W'|'E', worldX: number, worldY: number } | null} preview
   */
  setAimPreview(preview) {
    this.aimPreview = preview;
  }

  /**
   * Sets or clears the right-click move marker ripple.
   * @param {{ x: number, y: number, createdAt: number } | null} marker
   */
  setMoveMarker(marker) {
    this.moveMarker = marker;
  }

  /**
   * Converts DOM client coordinates (e.g. MouseEvent.clientX/Y) into 2400x900 world coordinates.
   * @param {number} clientX
   * @param {number} clientY
   * @returns {{ x: number, y: number }}
   */
  screenToWorld(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const cssX = clientX - rect.left;
    const cssY = clientY - rect.top;
    const scale = this.camera.scale || 1;
    return {
      x: this.camera.x + cssX / scale,
      y: this.camera.y + cssY / scale,
    };
  }

  /**
   * Main 60fps render tick.
   * @param {number} nowMs - High-resolution timestamp (performance.now())
   */
  render(nowMs = performance.now()) {
    const dtSec = this.lastRenderMs > 0 ? clamp((nowMs - this.lastRenderMs) / 1000, 0.001, 0.1) : 0.016;
    this.lastRenderMs = nowMs;
    const nowSec = nowMs / 1000;

    // 1. Responsive DPR canvas resize
    const rect = this.canvas.getBoundingClientRect();
    const cssW = rect.width || this.canvas.clientWidth || window.innerWidth;
    const cssH = rect.height || this.canvas.clientHeight || window.innerHeight;
    if (cssW <= 0 || cssH <= 0) return;

    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }

    const scale = clamp(cssH / 760, 0.78, 1.25);
    const viewW = cssW / scale;
    const viewH = cssH / scale;
    this.camera.scale = scale;
    this.camera.viewW = viewW;
    this.camera.viewH = viewH;

    // 2. Build interpolated snapshot
    const state = this._buildInterpolatedState(nowMs);
    const localHero = (state.heroes || []).find((h) => h.id === this.localPlayerId) || null;

    // 3. Smooth camera follow clamped to map bounds
    this._updateCamera(localHero, viewW, viewH, dtSec);

    // 4. Screen shake decay
    let shakeX = 0;
    let shakeY = 0;
    if (this.shakeIntensity > 0.15) {
      shakeX = (Math.random() - 0.5) * 2 * this.shakeIntensity;
      shakeY = (Math.random() - 0.5) * 2 * this.shakeIntensity;
      this.shakeIntensity *= Math.exp(-10 * dtSec);
    } else {
      this.shakeIntensity = 0;
    }

    const ctx = this.ctx;

    // 5. Clear full backing canvas
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#050a14';
    ctx.fillRect(0, 0, targetW, targetH);

    // 6. World-space render pipeline
    const worldScale = dpr * scale;
    ctx.setTransform(
      worldScale,
      0,
      0,
      worldScale,
      (-this.camera.x + shakeX) * worldScale,
      (-this.camera.y + shakeY) * worldScale
    );

    this.mapRenderer.render(ctx, nowSec, state.runes, localHero);
    this.vfxRenderer.renderGroundLayer(
      ctx,
      state,
      localHero,
      this.aimPreview,
      this.moveMarker,
      nowMs,
      nowSec
    );
    this.heroRenderer.render(
      ctx,
      state,
      this.localPlayerId,
      this.localTeam,
      localHero,
      nowSec
    );
    this.vfxRenderer.renderAirLayer(ctx, state, nowMs, nowSec);

    // 7. Screen-space UI overlays (Minimap)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.minimapRenderer.render(
      ctx,
      state,
      this.camera,
      this.localPlayerId,
      this.localTeam,
      localHero,
      cssW
    );
  }

  _updateCamera(localHero, viewW, viewH, dtSec) {
    let targetX;
    let targetY;

    if (localHero && localHero.alive) {
      targetX = localHero.x;
      targetY = localHero.y;
    } else if (!this.camera.initialized) {
      const fountain = this.config.map?.fountains?.[this.localTeam] || { x: 1200, y: 450 };
      targetX = fountain.x;
      targetY = fountain.y;
    } else if (localHero && !localHero.alive && (localHero.respawn_timer || 0) < 0.6) {
      const fountain = this.config.map?.fountains?.[this.localTeam] || { x: 1200, y: 450 };
      targetX = fountain.x;
      targetY = fountain.y;
    } else {
      targetX = this.camera.x + viewW / 2;
      targetY = this.camera.y + viewH / 2;
    }

    let desiredX = targetX - viewW / 2;
    let desiredY = targetY - viewH / 2;

    desiredX = viewW >= this.mapW ? (this.mapW - viewW) / 2 : clamp(desiredX, 0, this.mapW - viewW);
    desiredY = viewH >= this.mapH ? (this.mapH - viewH) / 2 : clamp(desiredY, 0, this.mapH - viewH);

    const jumpDist = Math.hypot(desiredX - this.camera.x, desiredY - this.camera.y);
    if (!this.camera.initialized || jumpDist > 500) {
      this.camera.x = desiredX;
      this.camera.y = desiredY;
      this.camera.initialized = true;
    } else {
      const smooth = 1 - Math.exp(-12 * dtSec);
      this.camera.x = lerp(this.camera.x, desiredX, smooth);
      this.camera.y = lerp(this.camera.y, desiredY, smooth);
    }
  }

  _buildInterpolatedState(nowMs) {
    if (!this.currSnapshot) {
      return this._buildFallbackState();
    }
    if (!this.prevSnapshot) {
      return this.currSnapshot;
    }

    const interval = clamp(this.currRecvMs - this.prevRecvMs, 16, 100) || this.snapshotIntervalMs;
    const t = clamp((nowMs - this.currRecvMs) / interval, 0, 1.1);

    const prevHeroes = this._toIdMap(this.prevSnapshot.heroes);
    const prevMinions = this._toIdMap(this.prevSnapshot.minions);
    const prevTowers = this._toIdMap(this.prevSnapshot.towers);
    const prevCrystals = this._toIdMap(this.prevSnapshot.crystals);
    const prevProjs = this._toIdMap(this.prevSnapshot.projectiles);
    const prevZones = this._toIdMap(this.prevSnapshot.zones);

    return {
      ...this.currSnapshot,
      heroes: (this.currSnapshot.heroes || []).map((curr) => {
        const prev = prevHeroes.get(curr.id);
        if (!prev || Math.hypot(curr.x - prev.x, curr.y - prev.y) > 420) return curr;
        return {
          ...curr,
          x: lerp(prev.x, curr.x, t),
          y: lerp(prev.y, curr.y, t),
          facing: lerpAngle(prev.facing || 0, curr.facing || 0, clamp(t, 0, 1)),
          hp: lerp(prev.hp, curr.hp, clamp(t, 0, 1)),
          mp: lerp(prev.mp, curr.mp, clamp(t, 0, 1)),
          shield: lerp(prev.shield || 0, curr.shield || 0, clamp(t, 0, 1)),
          recall_progress: lerp(prev.recall_progress || 0, curr.recall_progress || 0, clamp(t, 0, 1)),
        };
      }),
      minions: (this.currSnapshot.minions || []).map((curr) => {
        const prev = prevMinions.get(curr.id);
        if (!prev || Math.hypot(curr.x - prev.x, curr.y - prev.y) > 200) return curr;
        return {
          ...curr,
          x: lerp(prev.x, curr.x, t),
          y: lerp(prev.y, curr.y, t),
          facing: lerpAngle(prev.facing || 0, curr.facing || 0, clamp(t, 0, 1)),
          hp: lerp(prev.hp, curr.hp, clamp(t, 0, 1)),
        };
      }),
      towers: (this.currSnapshot.towers || []).map((curr) => {
        const prev = prevTowers.get(curr.id);
        if (!prev) return curr;
        return { ...curr, hp: lerp(prev.hp, curr.hp, clamp(t, 0, 1)) };
      }),
      crystals: (this.currSnapshot.crystals || []).map((curr) => {
        const prev = prevCrystals.get(curr.id);
        if (!prev) return curr;
        return { ...curr, hp: lerp(prev.hp, curr.hp, clamp(t, 0, 1)) };
      }),
      projectiles: (this.currSnapshot.projectiles || []).map((curr) => {
        const prev = prevProjs.get(curr.id);
        if (!prev) return curr;
        return {
          ...curr,
          x: lerp(prev.x, curr.x, t),
          y: lerp(prev.y, curr.y, t),
        };
      }),
      zones: (this.currSnapshot.zones || []).map((curr) => {
        const prev = prevZones.get(curr.id);
        if (!prev) return curr;
        return {
          ...curr,
          elapsed: lerp(prev.elapsed || 0, curr.elapsed || 0, clamp(t, 0, 1)),
        };
      }),
    };
  }

  _buildFallbackState() {
    const towers = [];
    const crystals = [];
    for (const team of ['blue', 'red']) {
      const t = this.config.map?.towers?.[team];
      if (t) {
        towers.push({
          ...t,
          team,
          hp: t.max_hp,
          alive: true,
          target_id: null,
        });
      }
      const c = this.config.map?.crystals?.[team];
      if (c) {
        crystals.push({
          ...c,
          team,
          hp: c.max_hp,
          alive: true,
        });
      }
    }
    const hr = this.config.map?.heal_rune;
    return {
      heroes: [],
      minions: [],
      towers,
      crystals,
      projectiles: [],
      zones: [],
      runes: hr ? [{ id: 'heal_rune', x: hr.x, y: hr.y, active: true, respawn_timer: 0 }] : [],
    };
  }

  _toIdMap(arr) {
    const map = new Map();
    if (!Array.isArray(arr)) return map;
    for (const item of arr) {
      if (item && item.id !== undefined) {
        map.set(item.id, item);
      }
    }
    return map;
  }
}
