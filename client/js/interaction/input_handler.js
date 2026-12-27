import { SKILL_SLOTS } from '../contracts.js';

const CONTROL_MODE_KEY = 'hok_lan_control_mode';

/**
 * Dual-mode MOBA input controller (Right-click + Arrows / WASD, QWE skills, Space/A/LMB attack, B recall, 1-6 shop).
 */
export class InputHandler {
  constructor({ canvas, network, audio, hud, onModeChange }) {
    this.canvas = canvas;
    this.network = network;
    this.audio = audio;
    this.hud = hud;
    this.onModeChange = onModeChange || (() => {});

    this.renderer = null;
    this.config = null;
    this.playerId = null;
    this.team = null;
    this.localHero = null;

    this.active = false;
    this.seq = 0;
    this.controlMode = this._loadControlMode(); // 'moba' | 'wasd'

    this.heldMoveKeys = new Set();
    this.moveTarget = null;
    this.aimSlot = null;
    this.mouseAttackHeld = false;
    this.keyAttackHeld = false;
    this.attackLatched = false;

    this.lastClientX = window.innerWidth * 0.5;
    this.lastClientY = window.innerHeight * 0.5;
    this.lastWorldPos = { x: 1200, y: 450 };

    this.sendTimer = null;
    this.lastSentMoveDir = [0, 0];

    this._onKeyDown = this._onKeyDown.bind(this);
    this._onKeyUp = this._onKeyUp.bind(this);
    this._onMouseMove = this._onMouseMove.bind(this);
    this._onMouseDown = this._onMouseDown.bind(this);
    this._onMouseUp = this._onMouseUp.bind(this);
    this._onContextMenu = this._onContextMenu.bind(this);
    this._onBlur = this._onBlur.bind(this);

    this._attachListeners();
  }

  _loadControlMode() {
    try {
      const saved = window.localStorage.getItem(CONTROL_MODE_KEY);
      return saved === 'wasd' ? 'wasd' : 'moba';
    } catch {
      return 'moba';
    }
  }

  getControlMode() {
    return this.controlMode;
  }

  toggleControlMode() {
    this.controlMode = this.controlMode === 'moba' ? 'wasd' : 'moba';
    try {
      window.localStorage.setItem(CONTROL_MODE_KEY, this.controlMode);
    } catch {
      // Ignore storage errors
    }
    this.heldMoveKeys.clear();
    this.keyAttackHeld = false;
    this.onModeChange(this.controlMode);
    if (this.active) {
      const label =
        this.controlMode === 'wasd'
          ? '已切换: WASD移动 (J/K/L技能 · 空格/左键普攻)'
          : '已切换: 经典MOBA (右键/方向键移动 · Q/W/E技能 · A/空格普攻)';
      this.hud.showToast(label);
    }
    return this.controlMode;
  }

  setRenderer(renderer) {
    this.renderer = renderer;
  }

  setConfig(config, playerId, team) {
    this.config = config;
    this.playerId = playerId;
    this.team = team;
  }

  setActive(active) {
    const next = Boolean(active);
    if (this.active === next) return;
    this.active = next;

    if (this.active) {
      this._startLoop();
    } else {
      this._stopLoop();
      this._clearAllInputs();
    }
  }

  updateGameState(state) {
    if (!state || !Array.isArray(state.heroes)) return;
    const hero =
      state.heroes.find((h) => h.id === this.playerId) ||
      state.heroes.find((h) => h.team === this.team) ||
      null;
    this.localHero = hero;

    if (hero) {
      if (!hero.alive || hero.recalling) {
        if (this.moveTarget) {
          this.moveTarget = null;
          this.renderer?.setMoveMarker(null);
        }
      } else if (this.moveTarget) {
        const dx = this.moveTarget[0] - hero.x;
        const dy = this.moveTarget[1] - hero.y;
        if (dx * dx + dy * dy <= 16 * 16) {
          this.moveTarget = null;
          this.renderer?.setMoveMarker(null);
        }
      }
    }
  }

  _attachListeners() {
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('mouseup', this._onMouseUp);
    window.addEventListener('blur', this._onBlur);

    this.canvas.addEventListener('mousemove', this._onMouseMove);
    this.canvas.addEventListener('mousedown', this._onMouseDown);
    this.canvas.addEventListener('contextmenu', this._onContextMenu);
  }

  _clearAllInputs() {
    this.heldMoveKeys.clear();
    this.moveTarget = null;
    this.mouseAttackHeld = false;
    this.keyAttackHeld = false;
    this.attackLatched = false;
    this._cancelAim();
    this.renderer?.setMoveMarker(null);
  }

  _startLoop() {
    this._stopLoop();
    this.sendTimer = window.setInterval(() => {
      this._sendPlayerInput();
    }, 33);
  }

  _stopLoop() {
    if (this.sendTimer) {
      clearInterval(this.sendTimer);
      this.sendTimer = null;
    }
  }

  _isTextInputFocused(target) {
    if (!target) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable;
  }

  _updateCursorWorldPos(clientX = this.lastClientX, clientY = this.lastClientY) {
    this.lastClientX = clientX;
    this.lastClientY = clientY;
    if (this.renderer && typeof this.renderer.screenToWorld === 'function') {
      const world = this.renderer.screenToWorld(clientX, clientY);
      if (world && Number.isFinite(world.x) && Number.isFinite(world.y)) {
        this.lastWorldPos = { x: world.x, y: world.y };
      }
    }
    return this.lastWorldPos;
  }

  _onMouseMove(e) {
    if (!this.active) return;
    const world = this._updateCursorWorldPos(e.clientX, e.clientY);
    if (this.aimSlot) {
      this.renderer?.setAimPreview({
        active: true,
        slot: this.aimSlot,
        worldX: world.x,
        worldY: world.y,
      });
    }
  }

  _onContextMenu(e) {
    e.preventDefault();
  }

  _onMouseDown(e) {
    if (!this.active) return;
    this.audio.unlock();
    const world = this._updateCursorWorldPos(e.clientX, e.clientY);

    if (e.button === 2) {
      // Right-click: cancel aim if aiming; otherwise move to world position
      if (this.aimSlot) {
        this._cancelAim();
        return;
      }
      if (this.localHero && !this.localHero.alive) {
        this.hud.showToast('阵亡期间无法移动');
        return;
      }
      this.moveTarget = [world.x, world.y];
      this.renderer?.setMoveMarker({
        x: world.x,
        y: world.y,
        createdAt: performance.now(),
      });
      this._sendPlayerInput();
      return;
    }

    if (e.button === 0) {
      if (this.aimSlot) {
        this._castSkill(this.aimSlot, world.x, world.y);
        return;
      }
      this.mouseAttackHeld = true;
      this.attackLatched = true;
      this._sendPlayerInput();
    }
  }

  _onMouseUp(e) {
    if (e.button === 0) {
      this.mouseAttackHeld = false;
    }
  }

  _onBlur() {
    this.heldMoveKeys.clear();
    this.mouseAttackHeld = false;
    this.keyAttackHeld = false;
  }

  _isMoveCode(code) {
    if (code === 'ArrowUp' || code === 'ArrowDown' || code === 'ArrowLeft' || code === 'ArrowRight') {
      return true;
    }
    if (this.controlMode === 'wasd') {
      return code === 'KeyW' || code === 'KeyA' || code === 'KeyS' || code === 'KeyD';
    }
    return false;
  }

  _getSkillSlotForCode(code) {
    if (this.controlMode === 'wasd') {
      if (code === 'KeyJ') return 'Q';
      if (code === 'KeyK') return 'W';
      if (code === 'KeyL') return 'E';
      return null;
    }
    if (code === 'KeyQ') return 'Q';
    if (code === 'KeyW') return 'W';
    if (code === 'KeyE') return 'E';
    return null;
  }

  _onKeyDown(e) {
    if (!this.active || this._isTextInputFocused(e.target)) return;

    const code = e.code;

    if (code === 'Tab') {
      e.preventDefault();
      this.toggleControlMode();
      return;
    }

    if (code === 'Escape') {
      if (this.aimSlot) {
        e.preventDefault();
        this._cancelAim();
      }
      return;
    }

    if (this._isMoveCode(code)) {
      e.preventDefault();
      this.heldMoveKeys.add(code);
      if (this.moveTarget) {
        this.moveTarget = null;
        this.renderer?.setMoveMarker(null);
      }
      if (!e.repeat) {
        this._sendPlayerInput();
      }
      return;
    }

    // Attack: Space (always) or A (in classic MOBA mode)
    if (code === 'Space' || (this.controlMode === 'moba' && code === 'KeyA')) {
      e.preventDefault();
      this.keyAttackHeld = true;
      if (!e.repeat) {
        this.attackLatched = true;
        this._sendPlayerInput();
      }
      return;
    }

    if (e.repeat) return;

    // Skills
    const skillSlot = this._getSkillSlotForCode(code);
    if (skillSlot) {
      e.preventDefault();
      this.handleSkillTrigger(skillSlot);
      return;
    }

    // Recall (B)
    if (code === 'KeyB') {
      e.preventDefault();
      this.triggerRecall();
      return;
    }

    // Quick Shop (1-6)
    if (code.startsWith('Digit')) {
      const num = Number(code.slice(5));
      if (num >= 1 && num <= 6) {
        e.preventDefault();
        this.hud.buyItemByIndex(num - 1);
      }
    }
  }

  _onKeyUp(e) {
    const code = e.code;
    if (this.heldMoveKeys.has(code)) {
      this.heldMoveKeys.delete(code);
      if (this.active) {
        this._sendPlayerInput();
      }
    }
    if (code === 'Space' || (this.controlMode === 'moba' && code === 'KeyA')) {
      this.keyAttackHeld = false;
    }
  }

  /**
   * Triggered by keyboard skill press or HUD skill button click.
   * @param {'Q'|'W'|'E'} slot
   */
  handleSkillTrigger(slot) {
    if (!this.active || !SKILL_SLOTS.includes(slot)) return;

    if (this.localHero) {
      if (!this.localHero.alive) {
        this.hud.showToast('阵亡期间无法释放技能');
        return;
      }
      const cd = this.localHero.cooldowns?.[slot] ?? 0;
      if (cd > 0.05) {
        this.hud.showToast(`${slot} 技能冷却中 (${cd.toFixed(1)}s)`);
        return;
      }
      const skillCfg = this.config?.heroes?.[this.localHero.hero_id]?.skills?.[slot];
      if (skillCfg && (this.localHero.mp ?? 0) < (skillCfg.mana ?? 0)) {
        this.hud.showToast(`法力值不足 (${skillCfg.mana})`);
        return;
      }
    }

    const world = this._updateCursorWorldPos();

    if (this.aimSlot === slot) {
      this._castSkill(slot, world.x, world.y);
      return;
    }

    this.aimSlot = slot;
    this.hud.setAimingSlot(slot);
    this.renderer?.setAimPreview({
      active: true,
      slot,
      worldX: world.x,
      worldY: world.y,
    });
  }

  _castSkill(slot, targetX, targetY) {
    this.network.send({
      type: 'cast_skill',
      slot,
      target_x: targetX,
      target_y: targetY,
    });
    this._cancelAim();
  }

  _cancelAim() {
    if (!this.aimSlot) return;
    const prevSlot = this.aimSlot;
    this.aimSlot = null;
    this.hud.setAimingSlot(null);
    this.renderer?.setAimPreview({
      active: false,
      slot: prevSlot,
      worldX: this.lastWorldPos.x,
      worldY: this.lastWorldPos.y,
    });
  }

  triggerRecall() {
    if (!this.active) return;
    if (this.localHero && !this.localHero.alive) {
      this.hud.showToast('阵亡期间无法回城');
      return;
    }
    this._cancelAim();
    this.moveTarget = null;
    this.renderer?.setMoveMarker(null);
    this.network.send({ type: 'recall' });
  }

  triggerBasicAttack() {
    if (!this.active) return;
    this.attackLatched = true;
    this._sendPlayerInput();
  }

  _computeMoveDir() {
    let dx = 0;
    let dy = 0;
    if (this.heldMoveKeys.has('ArrowLeft') || (this.controlMode === 'wasd' && this.heldMoveKeys.has('KeyA'))) dx -= 1;
    if (this.heldMoveKeys.has('ArrowRight') || (this.controlMode === 'wasd' && this.heldMoveKeys.has('KeyD'))) dx += 1;
    if (this.heldMoveKeys.has('ArrowUp') || (this.controlMode === 'wasd' && this.heldMoveKeys.has('KeyW'))) dy -= 1;
    if (this.heldMoveKeys.has('ArrowDown') || (this.controlMode === 'wasd' && this.heldMoveKeys.has('KeyS'))) dy += 1;

    if (dx !== 0 && dy !== 0) {
      const inv = 1 / Math.SQRT2;
      dx *= inv;
      dy *= inv;
    }
    return [dx, dy];
  }

  _sendPlayerInput() {
    if (!this.active) return;

    const moveDir = this._computeMoveDir();
    const world = this._updateCursorWorldPos();

    if (this.aimSlot) {
      this.renderer?.setAimPreview({
        active: true,
        slot: this.aimSlot,
        worldX: world.x,
        worldY: world.y,
      });
    }

    const attack = this.attackLatched || this.mouseAttackHeld || this.keyAttackHeld;
    this.attackLatched = false;

    const payload = {
      type: 'player_input',
      seq: ++this.seq,
      move_dir: moveDir,
      move_target: moveDir[0] === 0 && moveDir[1] === 0 ? this.moveTarget : null,
      attack,
      aim_x: world.x,
      aim_y: world.y,
    };

    this.lastSentMoveDir = moveDir;
    this.network.send(payload);
  }
}
