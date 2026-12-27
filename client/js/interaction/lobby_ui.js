import { HERO_IDS, SKILL_SLOTS } from '../contracts.js';

const NAME_STORAGE_KEY = 'hok_lan_player_name';

const RADAR_LABELS = [
  { key: 'physical', label: '物攻', color: '#f97316' },
  { key: 'magic', label: '法强', color: '#a855f7' },
  { key: 'defense', label: '生存', color: '#22c55e' },
  { key: 'mobility', label: '机动', color: '#38bdf8' },
];

/**
 * Copy text reliably even on non-HTTPS LAN origins where navigator.clipboard may be unavailable.
 * @param {string} text
 * @returns {Promise<boolean>}
 */
async function copyTextSafe(text) {
  if (!text) return false;
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  textarea.style.top = '-9999px';
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(textarea);
  return ok;
}

function formatDuration(sec) {
  const total = Math.max(0, Math.floor(sec || 0));
  const m = String(Math.floor(total / 60)).padStart(2, '0');
  const s = String(total % 60).padStart(2, '0');
  return `${m}:${s}`;
}

/**
 * Manages #lobby-screen, hero selection, LAN invite bar, countdown, and #end-modal.
 */
export class LobbyUI {
  constructor({ network, audio, onToast, onToggleControlMode }) {
    this.network = network;
    this.audio = audio;
    this.onToast = onToast || (() => {});
    this.onToggleControlMode = onToggleControlMode || (() => {});

    this.config = null;
    this.playerId = null;
    this.team = null;
    this.lanUrls = [];
    this.selectedLanUrl = '';
    this.lobbyState = null;
    this.lastGameState = null;
    this.botEnabled = false;
    this.currentPhase = 'lobby';
    this.endModalShownForMatch = false;

    this.els = {
      lobbyScreen: document.getElementById('lobby-screen'),
      gameContainer: document.getElementById('game-container'),
      connStatus: document.getElementById('conn-status'),
      connStatusText: document.getElementById('conn-status-text'),
      lanUrlDisplay: document.getElementById('lan-url-display'),
      lanUrlExtra: document.getElementById('lan-url-extra'),
      copyLanBtn: document.getElementById('copy-lan-btn'),
      nameInput: document.getElementById('player-name-input'),
      saveNameBtn: document.getElementById('save-name-btn'),
      slotBlue: document.getElementById('slot-blue'),
      slotRed: document.getElementById('slot-red'),
      blueSelfTag: document.getElementById('blue-self-tag'),
      redSelfTag: document.getElementById('red-self-tag'),
      blueAvatar: document.getElementById('blue-avatar'),
      redAvatar: document.getElementById('red-avatar'),
      blueName: document.getElementById('blue-player-name'),
      redName: document.getElementById('red-player-name'),
      blueBotTag: document.getElementById('blue-bot-tag'),
      redBotTag: document.getElementById('red-bot-tag'),
      blueHero: document.getElementById('blue-hero-name'),
      redHero: document.getElementById('red-hero-name'),
      blueReady: document.getElementById('blue-ready-badge'),
      redReady: document.getElementById('red-ready-badge'),
      botToggleBtn: document.getElementById('bot-toggle-btn'),
      botToggleText: document.getElementById('bot-toggle-text'),
      heroGrid: document.getElementById('hero-grid'),
      readyBtn: document.getElementById('ready-btn'),
      countdownOverlay: document.getElementById('countdown-overlay'),
      countdownNumber: document.getElementById('countdown-number'),
      endModal: document.getElementById('end-modal'),
      endBadge: document.getElementById('end-result-badge'),
      endTitle: document.getElementById('end-result-title'),
      endSubtitle: document.getElementById('end-result-subtitle'),
      endStatsContainer: document.getElementById('end-stats-container'),
      restartBtn: document.getElementById('restart-btn'),
      lobbyMuteBtn: document.getElementById('lobby-mute-btn'),
      lobbyControlModeBtn: document.getElementById('lobby-control-mode-btn'),
    };

    this._bindEvents();
    this._restoreName();
  }

  _restoreName() {
    try {
      const saved = window.localStorage.getItem(NAME_STORAGE_KEY);
      if (saved && this.els.nameInput) {
        this.els.nameInput.value = saved;
      }
    } catch {
      // Ignore storage errors
    }
  }

  _saveName(name) {
    try {
      window.localStorage.setItem(NAME_STORAGE_KEY, name);
    } catch {
      // Ignore storage errors
    }
  }

  _bindEvents() {
    this.els.copyLanBtn?.addEventListener('click', async () => {
      this.audio.playClick();
      const targetUrl = this.selectedLanUrl || window.location.href;
      const ok = await copyTextSafe(targetUrl);
      if (ok) {
        this.onToast(`已复制联机链接: ${targetUrl}`);
      } else {
        this.onToast('自动复制受限，请手动选中链接复制', true);
      }
    });

    const submitName = () => {
      const raw = (this.els.nameInput?.value || '').trim();
      const clean = raw.slice(0, 14);
      if (!clean) return;
      this._saveName(clean);
      this.network.send({ type: 'join_lobby', name: clean });
      this.audio.playClick();
    };

    this.els.saveNameBtn?.addEventListener('click', submitName);
    this.els.nameInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitName();
        this.els.nameInput.blur();
      }
    });
    this.els.nameInput?.addEventListener('blur', () => {
      const raw = (this.els.nameInput?.value || '').trim();
      if (raw) {
        this._saveName(raw);
        this.network.send({ type: 'join_lobby', name: raw });
      }
    });

    this.els.botToggleBtn?.addEventListener('click', () => {
      this.audio.playClick();
      this.network.send({ type: 'toggle_bot', enabled: !this.botEnabled });
    });

    this.els.readyBtn?.addEventListener('click', () => {
      this.audio.playClick();
      const localPlayer = this._getLocalLobbyPlayer();
      const nextReady = !(localPlayer && localPlayer.ready);
      this.network.send({ type: 'set_ready', ready: nextReady });
    });

    this.els.restartBtn?.addEventListener('click', () => {
      this.audio.playClick();
      this.network.send({ type: 'restart_match' });
    });

    this.els.lobbyMuteBtn?.addEventListener('click', () => {
      this.audio.toggleMute();
    });

    this.els.lobbyControlModeBtn?.addEventListener('click', () => {
      this.audio.playClick();
      this.onToggleControlMode();
    });
  }

  setMuteUI(muted) {
    if (!this.els.lobbyMuteBtn) return;
    const icon = this.els.lobbyMuteBtn.querySelector('.mute-icon');
    const label = this.els.lobbyMuteBtn.querySelector('.mute-label');
    if (icon) icon.textContent = muted ? '🔇' : '🔊';
    if (label) label.textContent = muted ? '已静音' : '音效开启';
  }

  setControlModeUI(mode) {
    const textEl = this.els.lobbyControlModeBtn?.querySelector('.control-mode-text');
    if (textEl) {
      textEl.textContent = mode === 'wasd' ? 'WASD移动 (JKL技能)' : '经典MOBA (QWE技能)';
    }
  }

  setConnectionStatus(status) {
    const el = this.els.connStatus;
    const text = this.els.connStatusText;
    if (!el || !text) return;

    el.classList.remove('status-connecting', 'status-connected', 'status-reconnecting');
    if (status === 'connected') {
      el.classList.add('status-connected');
      text.textContent = '已连接';
    } else if (status === 'reconnecting') {
      el.classList.add('status-reconnecting');
      text.textContent = '断开重连中...';
    } else {
      el.classList.add('status-connecting');
      text.textContent = '连接服务器中...';
    }
  }

  /**
   * Handle welcome payload from server.
   * @param {object} msg
   */
  setWelcome(msg) {
    this.playerId = msg.player_id;
    this.team = msg.team;
    this.config = msg.config;
    this.lanUrls = Array.isArray(msg.lan_urls) ? msg.lan_urls : [];

    this._renderLanUrls();
    this._renderHeroCards();

    // Send stored nickname if user already customized it
    const savedName = (this.els.nameInput?.value || '').trim();
    if (savedName) {
      this.network.send({ type: 'join_lobby', name: savedName });
    }

    if (this.els.readyBtn) {
      this.els.readyBtn.disabled = false;
    }
  }

  _renderLanUrls() {
    const urls = this.lanUrls.length > 0 ? this.lanUrls : [window.location.origin];
    this.selectedLanUrl = urls[0];
    if (this.els.lanUrlDisplay) {
      this.els.lanUrlDisplay.textContent = this.selectedLanUrl;
    }
    if (this.els.lanUrlExtra) {
      this.els.lanUrlExtra.innerHTML = '';
      if (urls.length > 1) {
        this.els.lanUrlExtra.classList.remove('hidden');
        urls.slice(1).forEach((url) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'lan-alt-pill';
          btn.textContent = url.replace(/^https?:\/\//, '');
          btn.title = `切换并复制 ${url}`;
          btn.addEventListener('click', async () => {
            this.selectedLanUrl = url;
            if (this.els.lanUrlDisplay) this.els.lanUrlDisplay.textContent = url;
            const ok = await copyTextSafe(url);
            this.onToast(ok ? `已复制联机链接: ${url}` : `已切换链接: ${url}`, !ok);
          });
          this.els.lanUrlExtra.appendChild(btn);
        });
      } else {
        this.els.lanUrlExtra.classList.add('hidden');
      }
    }
  }

  _renderHeroCards() {
    const grid = this.els.heroGrid;
    const heroesMap = this.config?.heroes;
    if (!grid || !heroesMap) return;

    grid.innerHTML = '';
    const orderedIds = HERO_IDS.filter((id) => Boolean(heroesMap[id]));
    for (const id of Object.keys(heroesMap)) {
      if (!orderedIds.includes(id)) orderedIds.push(id);
    }

    for (const heroId of orderedIds) {
      const hero = heroesMap[heroId];
      const card = document.createElement('div');
      card.className = 'hero-card panel-card';
      card.dataset.heroId = heroId;

      const radarHtml = RADAR_LABELS.map((item) => {
        const val = hero.radar?.[item.key] ?? 50;
        return `
          <div class="radar-item">
            <span class="radar-label">${item.label}</span>
            <div class="radar-track">
              <div class="radar-fill" style="width: ${Math.min(100, Math.max(0, val))}%; background: ${item.color};"></div>
            </div>
            <span class="radar-val">${val}</span>
          </div>
        `;
      }).join('');

      const passiveHtml = hero.passive
        ? `
          <div class="hero-skill-line">
            <span class="skill-slot-tag passive">被动</span>
            <span class="skill-line-title">${hero.passive.name}</span>：${hero.passive.desc}
          </div>
        `
        : '';

      const skillsHtml = SKILL_SLOTS.map((slot) => {
        const sk = hero.skills?.[slot];
        if (!sk) return '';
        return `
          <div class="hero-skill-line" title="${sk.desc}">
            <span class="skill-slot-tag">${slot}</span>
            <span class="skill-line-title">${sk.name}</span>
            <span class="skill-line-meta">(${sk.cooldown}s · ${sk.mana}蓝)</span>
            <span> ${sk.desc}</span>
          </div>
        `;
      }).join('');

      card.innerHTML = `
        <span class="selected-ribbon hidden">已选择</span>
        <div class="hero-card-head">
          <div class="hero-emblem" style="background: linear-gradient(135deg, ${hero.color || '#f97316'}, ${hero.accent || '#fde047'});">
            ${hero.name.slice(0, 1)}
          </div>
          <div class="hero-title-group">
            <div class="hero-name-line">
              <span class="hero-card-name">${hero.name}</span>
              <span class="hero-role-tag">${hero.role || ''}</span>
            </div>
            <div class="hero-focus-row">
              <span class="hero-sub-title">${hero.title || ''}</span>
              <span class="focus-badge">${hero.focus || ''}</span>
            </div>
          </div>
        </div>
        <div class="radar-bars">${radarHtml}</div>
        <div class="hero-skills-box">
          ${passiveHtml}
          ${skillsHtml}
        </div>
      `;

      card.addEventListener('click', () => {
        this.audio.playClick();
        this.network.send({ type: 'select_hero', hero_id: heroId });
      });

      grid.appendChild(card);
    }

    this._syncSelectedHeroCard();
  }

  _getLocalLobbyPlayer() {
    const players = this.lobbyState?.players;
    if (!players) return null;
    if (this.team && players[this.team]) return players[this.team];
    for (const t of ['blue', 'red']) {
      if (players[t]?.id === this.playerId) return players[t];
    }
    return null;
  }

  _syncSelectedHeroCard() {
    const localPlayer = this._getLocalLobbyPlayer();
    const selectedId = localPlayer?.hero_id || null;
    const cards = this.els.heroGrid?.querySelectorAll('.hero-card') || [];
    for (const card of cards) {
      const isSelected = card.dataset.heroId === selectedId;
      card.classList.toggle('selected', isSelected);
      const ribbon = card.querySelector('.selected-ribbon');
      if (ribbon) ribbon.classList.toggle('hidden', !isSelected);
    }
  }

  /**
   * Update lobby slots, bot state, ready button, and screen transitions from lobby_state.
   * @param {object} state
   */
  updateLobbyState(state) {
    this.lobbyState = state;
    this.botEnabled = Boolean(state.bot_enabled);
    const prevPhase = this.currentPhase;
    this.currentPhase = state.phase || 'lobby';

    // Update team detection if player shifted
    if (state.players?.blue?.id === this.playerId) this.team = 'blue';
    else if (state.players?.red?.id === this.playerId) this.team = 'red';

    this._renderTeamSlot('blue', state.players?.blue || null);
    this._renderTeamSlot('red', state.players?.red || null);
    this._syncSelectedHeroCard();

    // Fill nickname placeholder if server assigned default name and input is empty
    const localPlayer = this._getLocalLobbyPlayer();
    if (localPlayer && this.els.nameInput && !this.els.nameInput.value && document.activeElement !== this.els.nameInput) {
      this.els.nameInput.value = localPlayer.name || '';
    }

    // Update ready button
    if (this.els.readyBtn) {
      const isReady = Boolean(localPlayer?.ready);
      this.els.readyBtn.textContent = isReady ? '取消准备' : '准备就绪';
      this.els.readyBtn.classList.toggle('is-ready', isReady);
      this.els.readyBtn.disabled = !localPlayer;
    }

    // Update bot toggle button
    if (this.els.botToggleBtn && this.els.botToggleText) {
      this.els.botToggleBtn.classList.toggle('active', this.botEnabled);
      this.els.botToggleText.textContent = this.botEnabled ? 'AI陪练: 开启' : 'AI陪练: 关闭';
      const hasSecondHuman = Boolean(state.players?.red && !state.players.red.is_bot && state.players.blue && !state.players.blue.is_bot);
      this.els.botToggleBtn.disabled = hasSecondHuman;
      this.els.botToggleBtn.title = hasSecondHuman
        ? '已有两位真实玩家，AI陪练已自动退出'
        : '开启或关闭AI陪练机器人';
    }

    // Countdown overlay
    if (this.els.countdownOverlay && this.els.countdownNumber) {
      const showCountdown = this.currentPhase === 'countdown';
      this.els.countdownOverlay.classList.toggle('hidden', !showCountdown);
      if (showCountdown) {
        this.els.countdownNumber.textContent = String(Math.max(1, Math.ceil(state.countdown ?? 3)));
      }
    }

    // Screen transitions
    if (this.currentPhase === 'playing') {
      this.endModalShownForMatch = false;
      this.els.lobbyScreen?.classList.add('hidden');
      this.els.gameContainer?.classList.remove('hidden');
      this.hideEndModal();
    } else if (this.currentPhase === 'lobby' || this.currentPhase === 'countdown') {
      this.endModalShownForMatch = false;
      this.els.lobbyScreen?.classList.remove('hidden');
      this.els.gameContainer?.classList.add('hidden');
      this.hideEndModal();
    }

    if (prevPhase !== this.currentPhase && this.currentPhase === 'countdown') {
      this.audio.playClick();
    }
  }

  _renderTeamSlot(team, player) {
    const isBlue = team === 'blue';
    const slotEl = isBlue ? this.els.slotBlue : this.els.slotRed;
    const selfTag = isBlue ? this.els.blueSelfTag : this.els.redSelfTag;
    const avatarEl = isBlue ? this.els.blueAvatar : this.els.redAvatar;
    const nameEl = isBlue ? this.els.blueName : this.els.redName;
    const botTag = isBlue ? this.els.blueBotTag : this.els.redBotTag;
    const heroEl = isBlue ? this.els.blueHero : this.els.redHero;
    const readyEl = isBlue ? this.els.blueReady : this.els.redReady;

    const isSelf = this.team === team;
    slotEl?.classList.toggle('is-self', isSelf);
    selfTag?.classList.toggle('hidden', !isSelf);

    if (!player) {
      if (avatarEl) {
        avatarEl.textContent = '?';
        avatarEl.style.background = '';
      }
      if (nameEl) nameEl.textContent = isBlue ? '等待蓝方加入...' : '等待对手加入...';
      if (botTag) botTag.classList.add('hidden');
      if (heroEl) heroEl.textContent = '未选择英雄';
      if (readyEl) {
        readyEl.textContent = '等待中';
        readyEl.className = 'ready-badge waiting';
      }
      return;
    }

    const heroCfg = this.config?.heroes?.[player.hero_id];
    if (avatarEl) {
      avatarEl.textContent = heroCfg ? heroCfg.name.slice(0, 1) : (player.name || '?').slice(0, 1);
      if (heroCfg) {
        avatarEl.style.background = `linear-gradient(135deg, ${heroCfg.color}, ${heroCfg.accent})`;
        avatarEl.style.color = '#0b1120';
      }
    }
    if (nameEl) nameEl.textContent = player.name || (isBlue ? '蓝方玩家' : '红方玩家');
    if (botTag) botTag.classList.toggle('hidden', !player.is_bot);
    if (heroEl) heroEl.textContent = heroCfg ? `${heroCfg.name} · ${heroCfg.title}` : '待选英雄';

    if (readyEl) {
      if (player.ready) {
        readyEl.textContent = '已准备';
        readyEl.className = 'ready-badge ready';
      } else {
        readyEl.textContent = '准备中';
        readyEl.className = 'ready-badge waiting';
      }
    }
  }

  /**
   * Show the Victory/Defeat modal when a match ends.
   * @param {object} gameState
   */
  showEndModal(gameState) {
    if (!gameState || this.endModalShownForMatch) return;
    this.endModalShownForMatch = true;
    this.lastGameState = gameState;

    const winner = gameState.winner;
    const isVictory = winner && winner === this.team;

    if (isVictory) {
      this.audio.playVictory();
    } else {
      this.audio.playDefeat();
    }

    if (this.els.endBadge) {
      this.els.endBadge.textContent = isVictory ? 'VICTORY' : 'DEFEAT';
      this.els.endBadge.className = `end-result-badge ${isVictory ? 'victory' : 'defeat'}`;
    }
    if (this.els.endTitle) {
      this.els.endTitle.textContent = isVictory ? '胜利' : '失败';
    }
    if (this.els.endSubtitle) {
      const winnerLabel = winner === 'blue' ? '蓝方获胜' : winner === 'red' ? '红方获胜' : '对局结束';
      this.els.endSubtitle.textContent = `${winnerLabel} · 对局时长 ${formatDuration(gameState.time)}`;
    }

    this._renderEndStats(gameState);
    this.els.endModal?.classList.remove('hidden');
  }

  _renderEndStats(gameState) {
    const container = this.els.endStatsContainer;
    if (!container) return;

    const heroes = Array.isArray(gameState.heroes) ? gameState.heroes : [];
    const shopItemsMap = new Map((this.config?.shop_items || []).map((it) => [it.id, it]));

    const sorted = [...heroes].sort((a, b) => (a.team === 'blue' ? -1 : 1));
    container.innerHTML = sorted
      .map((h) => {
        const heroCfg = this.config?.heroes?.[h.hero_id];
        const teamLabel = h.team === 'blue' ? '蓝方' : '红方';
        const isSelf = h.id === this.playerId || h.team === this.team;
        const itemChips = (h.items || []).length
          ? h.items
              .map((id) => `<span class="end-item-chip">${shopItemsMap.get(id)?.name || id}</span>`)
              .join('')
          : '<span class="end-stat-label">未购买装备</span>';

        return `
          <div class="end-player-card ${h.team}">
            <div class="end-player-head">
              <span class="end-player-name">${teamLabel} · ${h.name || '玩家'}${isSelf ? ' (我)' : ''}</span>
              <span class="end-player-hero">${heroCfg?.name || h.hero_id} Lv.${h.level ?? 1}</span>
            </div>
            <div class="end-stat-grid">
              <div class="end-stat-cell">
                <div class="end-stat-label">击杀 / 阵亡</div>
                <div class="end-stat-val">${h.kills ?? 0} / ${h.deaths ?? 0}</div>
              </div>
              <div class="end-stat-cell">
                <div class="end-stat-label">补刀 CS</div>
                <div class="end-stat-val">${h.cs ?? 0}</div>
              </div>
              <div class="end-stat-cell">
                <div class="end-stat-label">金币</div>
                <div class="end-stat-val">${Math.floor(h.gold ?? 0)}</div>
              </div>
            </div>
            <div class="end-items-row">${itemChips}</div>
          </div>
        `;
      })
      .join('');
  }

  hideEndModal() {
    this.els.endModal?.classList.add('hidden');
  }
}
