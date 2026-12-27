import { clamp, EVENT_TYPES, SKILL_SLOTS } from '../contracts.js';

const MAX_ITEM_SLOTS = 4;
const MAX_FEED_ITEMS = 5;

function formatMatchTime(sec) {
  const total = Math.max(0, Math.floor(sec || 0));
  const m = String(Math.floor(total / 60)).padStart(2, '0');
  const s = String(total % 60).padStart(2, '0');
  return `${m}:${s}`;
}

/**
 * Updates the in-game #hud-overlay from 30Hz game_state snapshots and handles HUD button clicks.
 */
export class HudUI {
  constructor({ network, audio, onSkillClick, onRecallClick, onAttackClick, onToggleControlMode }) {
    this.network = network;
    this.audio = audio;
    this.onSkillClick = onSkillClick || (() => {});
    this.onRecallClick = onRecallClick || (() => {});
    this.onAttackClick = onAttackClick || (() => {});
    this.onToggleControlMode = onToggleControlMode || (() => {});

    this.config = null;
    this.playerId = null;
    this.team = null;
    this.shopItems = [];
    this.shopItemMap = new Map();
    this.lastHeroId = null;
    this.toastTimer = null;
    this.prevKills = new Map();
    this.prevTowersAlive = new Map();
    this.feedEntries = [];

    this.els = {
      blueHero: document.getElementById('hud-blue-hero'),
      blueKda: document.getElementById('hud-blue-kda'),
      redHero: document.getElementById('hud-red-hero'),
      redKda: document.getElementById('hud-red-kda'),
      timer: document.getElementById('hud-timer'),
      ping: document.getElementById('hud-ping'),
      fps: document.getElementById('hud-fps'),
      muteBtn: document.getElementById('mute-btn'),
      controlModeBtn: document.getElementById('hud-control-mode-btn'),
      eventFeed: document.getElementById('event-feed'),

      quickShop: document.getElementById('quick-shop'),
      shopToggleBtn: document.getElementById('shop-toggle-btn'),
      shopGold: document.getElementById('shop-gold'),
      shopSlots: document.getElementById('shop-slots'),
      shopOwnedBar: document.getElementById('shop-owned-bar'),
      shopItemsList: document.getElementById('shop-items-list'),

      portrait: document.getElementById('hud-hero-portrait'),
      level: document.getElementById('hud-level'),
      heroName: document.getElementById('hud-hero-name'),
      statsLine: document.getElementById('hud-stats-line'),
      hpFill: document.getElementById('hud-hp-fill'),
      shieldFill: document.getElementById('hud-shield-fill'),
      hpText: document.getElementById('hud-hp-text'),
      mpFill: document.getElementById('hud-mp-fill'),
      mpText: document.getElementById('hud-mp-text'),
      expFill: document.getElementById('hud-exp-fill'),
      expText: document.getElementById('hud-exp-text'),

      btnRecall: document.getElementById('btn-recall'),
      btnAttack: document.getElementById('btn-attack'),
      attackKeycap: document.getElementById('attack-keycap'),
      passiveBadge: document.getElementById('hud-passive-badge'),
      passiveName: document.getElementById('hud-passive-name'),
      passiveTooltip: document.getElementById('hud-passive-tooltip'),

      respawnBanner: document.getElementById('respawn-banner'),
      respawnSeconds: document.getElementById('respawn-seconds'),
      recallBanner: document.getElementById('recall-banner'),
      recallSeconds: document.getElementById('recall-seconds'),
      recallProgressFill: document.getElementById('recall-progress-fill'),
      hudToast: document.getElementById('hud-toast'),
    };

    this.skillEls = {};
    for (const slot of SKILL_SLOTS) {
      this.skillEls[slot] = {
        btn: document.getElementById(`skill-btn-${slot}`),
        keycap: document.getElementById(`skill-btn-${slot}`)?.querySelector('.skill-keycap'),
        mana: document.getElementById(`skill-mana-${slot}`),
        name: document.getElementById(`skill-name-${slot}`),
        cdOverlay: document.getElementById(`skill-cd-${slot}`),
        cdSweep: document.getElementById(`skill-sweep-${slot}`),
        cdNum: document.getElementById(`skill-cd-num-${slot}`),
        tooltip: document.getElementById(`skill-tooltip-${slot}`),
      };
    }

    this._bindEvents();
  }

  _bindEvents() {
    this.els.muteBtn?.addEventListener('click', () => {
      this.audio.toggleMute();
    });

    this.els.controlModeBtn?.addEventListener('click', () => {
      this.audio.playClick();
      this.onToggleControlMode();
    });

    this.els.shopToggleBtn?.addEventListener('click', () => {
      this.audio.playClick();
      const collapsed = this.els.quickShop?.classList.toggle('collapsed');
      if (this.els.shopToggleBtn) {
        this.els.shopToggleBtn.textContent = collapsed ? '▸' : '▾';
      }
    });

    this.els.btnRecall?.addEventListener('click', () => {
      this.audio.playClick();
      this.onRecallClick();
    });

    this.els.btnAttack?.addEventListener('click', () => {
      this.onAttackClick();
    });

    for (const slot of SKILL_SLOTS) {
      this.skillEls[slot]?.btn?.addEventListener('click', () => {
        this.onSkillClick(slot);
      });
    }
  }

  setMuteUI(muted) {
    if (this.els.muteBtn) {
      this.els.muteBtn.textContent = muted ? '🔇' : '🔊';
      this.els.muteBtn.title = muted ? '已静音 (点击开启音效)' : '音效开启 (点击静音)';
    }
  }

  setControlModeUI(mode) {
    const shortEl = this.els.controlModeBtn?.querySelector('.control-mode-short');
    if (shortEl) {
      shortEl.textContent = mode === 'wasd' ? 'WASD' : 'MOBA';
    }
    const keyMap = mode === 'wasd' ? { Q: 'J', W: 'K', E: 'L' } : { Q: 'Q', W: 'W', E: 'E' };
    for (const slot of SKILL_SLOTS) {
      const kc = this.skillEls[slot]?.keycap;
      if (kc) kc.textContent = keyMap[slot];
    }
    if (this.els.attackKeycap) {
      this.els.attackKeycap.textContent = mode === 'wasd' ? 'Space' : 'A/Space';
    }
  }

  setConfig(config, playerId, team) {
    this.config = config;
    this.playerId = playerId;
    this.team = team;
    this.shopItems = Array.isArray(config?.shop_items) ? config.shop_items : [];
    this.shopItemMap = new Map(this.shopItems.map((it) => [it.id, it]));
    this._renderShopButtons();
  }

  reset() {
    this.lastHeroId = null;
    this.prevKills.clear();
    this.prevTowersAlive.clear();
    this.feedEntries = [];
    if (this.els.eventFeed) this.els.eventFeed.innerHTML = '';
    this.els.respawnBanner?.classList.add('hidden');
    this.els.recallBanner?.classList.add('hidden');
    this.setAimingSlot(null);
  }

  _renderShopButtons() {
    const list = this.els.shopItemsList;
    if (!list) return;
    list.innerHTML = '';

    this.shopItems.slice(0, 6).forEach((item, index) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'shop-item-btn';
      btn.dataset.itemId = item.id;
      btn.innerHTML = `
        <div class="shop-item-top">
          <span class="shop-item-key">${index + 1}</span>
          <span class="shop-item-cost">💰${item.cost}</span>
        </div>
        <div class="shop-item-name">${item.name}</div>
        <div class="shop-item-tooltip">
          <div class="tooltip-title">${item.name} (${item.cost} 金币)</div>
          <div>${item.desc}</div>
        </div>
      `;
      btn.addEventListener('click', () => {
        this.buyItemByIndex(index);
      });
      list.appendChild(btn);
    });
  }

  buyItemByIndex(index) {
    const item = this.shopItems[index];
    if (!item) return;
    this.audio.playShopBuy();
    this.network.send({ type: 'buy_item', item_id: item.id });
  }

  setAimingSlot(slot) {
    for (const s of SKILL_SLOTS) {
      this.skillEls[s]?.btn?.classList.toggle('aiming', s === slot);
    }
  }

  setLatency(rttMs) {
    if (!this.els.ping) return;
    if (typeof rttMs !== 'number') {
      this.els.ping.textContent = '-- ms';
      return;
    }
    this.els.ping.textContent = `${Math.round(rttMs)} ms`;
    this.els.ping.classList.remove('ping-good', 'ping-warn', 'ping-bad');
    if (rttMs < 40) this.els.ping.classList.add('ping-good');
    else if (rttMs < 100) this.els.ping.classList.add('ping-warn');
    else this.els.ping.classList.add('ping-bad');
  }

  setFps(fps) {
    if (this.els.fps) {
      this.els.fps.textContent = `${Math.round(fps)} FPS`;
    }
  }

  showToast(message) {
    if (!this.els.hudToast || !message) return;
    this.els.hudToast.textContent = message;
    this.els.hudToast.classList.remove('hidden');
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.els.hudToast?.classList.add('hidden');
    }, 1800);
  }

  /**
   * Update all HUD widgets from a game_state snapshot.
   * @param {object} state
   */
  update(state) {
    if (!state) return;

    if (this.els.timer) {
      this.els.timer.textContent = formatMatchTime(state.time);
    }

    const heroes = Array.isArray(state.heroes) ? state.heroes : [];
    const blueHero = heroes.find((h) => h.team === 'blue');
    const redHero = heroes.find((h) => h.team === 'red');

    this._updateTopTeam('blue', blueHero);
    this._updateTopTeam('red', redHero);

    const localHero =
      heroes.find((h) => h.id === this.playerId) ||
      heroes.find((h) => h.team === this.team) ||
      blueHero;

    if (localHero) {
      if (localHero.hero_id !== this.lastHeroId) {
        this.lastHeroId = localHero.hero_id;
        this._applyHeroStaticMeta(localHero.hero_id);
      }
      this._updateVitalsAndStats(localHero);
      this._updateSkills(localHero);
      this._updateShop(localHero);
      this._updateStatusBanners(localHero);
    }

    this._updateEventFeed(state, heroes);
  }

  _updateTopTeam(team, hero) {
    const heroEl = team === 'blue' ? this.els.blueHero : this.els.redHero;
    const kdaEl = team === 'blue' ? this.els.blueKda : this.els.redKda;
    if (!hero) return;
    const cfg = this.config?.heroes?.[hero.hero_id];
    if (heroEl) heroEl.textContent = cfg?.name || hero.name || (team === 'blue' ? '蓝方' : '红方');
    if (kdaEl) kdaEl.textContent = `${hero.kills ?? 0} / ${hero.deaths ?? 0} · ${hero.cs ?? 0}兵`;
  }

  _applyHeroStaticMeta(heroId) {
    const cfg = this.config?.heroes?.[heroId];
    if (!cfg) return;

    if (this.els.portrait) {
      this.els.portrait.textContent = cfg.name.slice(0, 1);
      this.els.portrait.style.background = `linear-gradient(135deg, ${cfg.color || '#f97316'}, ${cfg.accent || '#fde047'})`;
    }
    if (this.els.heroName) {
      this.els.heroName.textContent = cfg.name;
    }

    if (cfg.passive) {
      if (this.els.passiveName) this.els.passiveName.textContent = cfg.passive.name;
      if (this.els.passiveTooltip) {
        this.els.passiveTooltip.innerHTML = `
          <div class="tooltip-title">被动 · ${cfg.passive.name}</div>
          <div>${cfg.passive.desc}</div>
        `;
      }
    }

    for (const slot of SKILL_SLOTS) {
      const sk = cfg.skills?.[slot];
      const ui = this.skillEls[slot];
      if (!sk || !ui) continue;
      if (ui.name) ui.name.textContent = sk.name;
      if (ui.mana) ui.mana.textContent = String(sk.mana ?? 0);
      if (ui.tooltip) {
        ui.tooltip.innerHTML = `
          <div class="tooltip-title">[${slot}] ${sk.name}</div>
          <div class="tooltip-meta">冷却 ${sk.cooldown}s · 消耗 ${sk.mana} 法力</div>
          <div>${sk.desc}</div>
        `;
      }
    }
  }

  _updateVitalsAndStats(hero) {
    if (this.els.level) {
      this.els.level.textContent = String(hero.level ?? 1);
    }
    if (this.els.statsLine) {
      const ad = Math.round(hero.ad ?? 0);
      const ap = Math.round(hero.ap ?? 0);
      const armor = Math.round(hero.armor ?? 0);
      const ms = Math.round(hero.move_speed ?? 0);
      this.els.statsLine.textContent = `攻 ${ad} · 法 ${ap} · 护 ${armor} · 速 ${ms}`;
    }

    const maxHp = Math.max(1, hero.max_hp || 1);
    const hp = clamp(hero.hp ?? 0, 0, maxHp);
    const shield = Math.max(0, hero.shield ?? 0);
    const hpPct = (hp / maxHp) * 100;
    const shieldPct = clamp((shield / maxHp) * 100, 0, 100 - hpPct);

    if (this.els.hpFill) this.els.hpFill.style.width = `${hpPct.toFixed(1)}%`;
    if (this.els.shieldFill) {
      this.els.shieldFill.style.left = `${hpPct.toFixed(1)}%`;
      this.els.shieldFill.style.width = `${shieldPct.toFixed(1)}%`;
    }
    if (this.els.hpText) {
      const shieldStr = shield >= 1 ? ` (+${Math.round(shield)})` : '';
      this.els.hpText.textContent = `${Math.round(hp)} / ${Math.round(maxHp)}${shieldStr}`;
    }

    const maxMp = Math.max(1, hero.max_mp || 1);
    const mp = clamp(hero.mp ?? 0, 0, maxMp);
    const mpPct = (mp / maxMp) * 100;
    if (this.els.mpFill) this.els.mpFill.style.width = `${mpPct.toFixed(1)}%`;
    if (this.els.mpText) this.els.mpText.textContent = `${Math.round(mp)} / ${Math.round(maxMp)}`;

    const maxLevel = this.config?.economy?.max_level || 15;
    if ((hero.level ?? 1) >= maxLevel) {
      if (this.els.expFill) this.els.expFill.style.width = '100%';
      if (this.els.expText) this.els.expText.textContent = 'MAX LV';
    } else {
      const nextExp = Math.max(1, hero.next_exp || 100);
      const exp = clamp(hero.exp ?? 0, 0, nextExp);
      if (this.els.expFill) this.els.expFill.style.width = `${((exp / nextExp) * 100).toFixed(1)}%`;
      if (this.els.expText) this.els.expText.textContent = `EXP ${Math.round(exp)}/${Math.round(nextExp)}`;
    }
  }

  _updateSkills(hero) {
    const cfg = this.config?.heroes?.[hero.hero_id];
    const cooldowns = hero.cooldowns || {};
    const maxCooldowns = hero.max_cooldowns || {};
    const mp = hero.mp ?? 0;

    for (const slot of SKILL_SLOTS) {
      const ui = this.skillEls[slot];
      if (!ui || !ui.btn) continue;

      const cd = Math.max(0, cooldowns[slot] ?? 0);
      const cfgCd = cfg?.skills?.[slot]?.cooldown || 1;
      const maxCd = Math.max(0.1, maxCooldowns[slot] ?? cfgCd);
      const manaCost = cfg?.skills?.[slot]?.mana ?? 0;

      const onCd = cd > 0.05;
      const lowMana = mp < manaCost;

      ui.btn.classList.toggle('on-cooldown', onCd);
      ui.btn.classList.toggle('low-mana', lowMana);

      if (ui.cdOverlay && ui.cdNum && ui.cdSweep) {
        ui.cdOverlay.classList.toggle('hidden', !onCd);
        if (onCd) {
          ui.cdNum.textContent = cd >= 10 ? String(Math.ceil(cd)) : cd.toFixed(1);
          const pct = clamp((cd / maxCd) * 100, 0, 100);
          ui.cdSweep.style.height = `${pct.toFixed(1)}%`;
        }
      }
    }
  }

  _updateShop(hero) {
    const gold = Math.floor(hero.gold ?? 0);
    const items = Array.isArray(hero.items) ? hero.items : [];
    const slotsFull = items.length >= MAX_ITEM_SLOTS;

    if (this.els.shopGold) this.els.shopGold.textContent = `💰 ${gold}`;
    if (this.els.shopSlots) this.els.shopSlots.textContent = `${items.length}/${MAX_ITEM_SLOTS}`;

    if (this.els.shopOwnedBar) {
      const slotEls = this.els.shopOwnedBar.children;
      for (let i = 0; i < MAX_ITEM_SLOTS; i++) {
        const el = slotEls[i];
        if (!el) continue;
        const itemId = items[i];
        if (itemId) {
          const item = this.shopItemMap.get(itemId);
          el.className = 'owned-slot filled';
          el.textContent = item ? item.name.slice(0, 4) : itemId;
          el.title = item ? `${item.name}: ${item.desc}` : itemId;
        } else {
          el.className = 'owned-slot empty';
          el.textContent = '空';
          el.title = '空装备栏位';
        }
      }
    }

    const buttons = this.els.shopItemsList?.querySelectorAll('.shop-item-btn') || [];
    for (const btn of buttons) {
      const item = this.shopItemMap.get(btn.dataset.itemId);
      if (!item) continue;
      const canAfford = gold >= item.cost;
      btn.classList.toggle('affordable', canAfford && !slotsFull);
      btn.classList.toggle('unaffordable', !canAfford && !slotsFull);
      btn.classList.toggle('slots-full', slotsFull);
    }
  }

  _updateStatusBanners(hero) {
    const isDead = !hero.alive;
    if (this.els.respawnBanner && this.els.respawnSeconds) {
      this.els.respawnBanner.classList.toggle('hidden', !isDead);
      if (isDead) {
        this.els.respawnSeconds.textContent = `${Math.max(0, hero.respawn_timer ?? 0).toFixed(1)}s`;
      }
    }

    const isRecalling = Boolean(hero.alive && hero.recalling);
    if (this.els.recallBanner && this.els.recallProgressFill && this.els.recallSeconds) {
      this.els.recallBanner.classList.toggle('hidden', !isRecalling);
      if (isRecalling) {
        const duration = this.config?.economy?.recall_channel_sec || 3.0;
        const raw = Math.max(0, hero.recall_progress ?? 0);
        const ratio = raw > 1.0 ? clamp(raw / duration, 0, 1) : clamp(raw, 0, 1);
        const remaining = Math.max(0, duration * (1 - ratio));
        this.els.recallProgressFill.style.width = `${(ratio * 100).toFixed(1)}%`;
        this.els.recallSeconds.textContent = `${remaining.toFixed(1)}s`;
      }
    }
  }

  _updateEventFeed(state, heroes) {
    const now = performance.now();
    let changed = false;

    if (Array.isArray(state.events)) {
      for (const ev of state.events) {
        if (!ev || ev.type !== EVENT_TYPES.VFX) continue;
        if (ev.kind === 'kill') {
          const text = ev.text || (ev.team === 'blue' ? '蓝方击杀敌方英雄！' : '红方击杀敌方英雄！');
          this._pushFeed(text, ev.team || 'neutral', now);
          changed = true;
        } else if (ev.kind === 'tower_down') {
          const text = ev.text || (ev.team === 'blue' ? '蓝方防御塔被摧毁！' : '红方防御塔被摧毁！');
          this._pushFeed(text, ev.team || 'neutral', now);
          changed = true;
        }
      }
    }

    // Fallback delta detection in case server omits kill/tower_down VFX text
    for (const h of heroes) {
      const prev = this.prevKills.get(h.id);
      if (typeof prev === 'number' && (h.kills ?? 0) > prev) {
        const alreadyInEvents = state.events?.some((e) => e.type === 'vfx' && e.kind === 'kill');
        if (!alreadyInEvents) {
          const cfg = this.config?.heroes?.[h.hero_id];
          this._pushFeed(`${cfg?.name || h.name} 完成击杀！`, h.team, now);
          changed = true;
        }
      }
      this.prevKills.set(h.id, h.kills ?? 0);
    }

    if (Array.isArray(state.towers)) {
      for (const tw of state.towers) {
        const prevAlive = this.prevTowersAlive.get(tw.id);
        if (prevAlive === true && !tw.alive) {
          const alreadyInEvents = state.events?.some((e) => e.type === 'vfx' && e.kind === 'tower_down');
          if (!alreadyInEvents) {
            const label = tw.team === 'blue' ? '蓝方防御塔已被摧毁！' : '红方防御塔已被摧毁！';
            this._pushFeed(label, tw.team === 'blue' ? 'red' : 'blue', now);
            changed = true;
          }
        }
        this.prevTowersAlive.set(tw.id, Boolean(tw.alive));
      }
    }

    const beforeLen = this.feedEntries.length;
    this.feedEntries = this.feedEntries.filter((entry) => now - entry.createdAt < 5000);
    if (changed || this.feedEntries.length !== beforeLen) {
      this._renderFeed();
    }
  }

  _pushFeed(text, team, now) {
    this.feedEntries.unshift({ text, team, createdAt: now });
    if (this.feedEntries.length > MAX_FEED_ITEMS) {
      this.feedEntries.length = MAX_FEED_ITEMS;
    }
  }

  _renderFeed() {
    if (!this.els.eventFeed) return;
    this.els.eventFeed.innerHTML = this.feedEntries
      .map((item) => `<div class="feed-item ${item.team}">${item.text}</div>`)
      .join('');
  }
}
