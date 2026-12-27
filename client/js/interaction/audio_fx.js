import { EVENT_TYPES } from '../contracts.js';

const MUTE_STORAGE_KEY = 'hok_lan_muted';

/**
 * Procedural Web Audio API synthesizer for MOBA combat & UI sound effects.
 * Zero external audio assets required.
 */
export class AudioFX {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.muted = this._loadMutePreference();
    this.lastPlayed = new Map();
    this.noiseBuffer = null;
    this.muteListeners = new Set();

    // Unlock AudioContext on first user gesture
    const unlock = () => {
      this.unlock();
      window.removeEventListener('pointerdown', unlock, true);
      window.removeEventListener('keydown', unlock, true);
    };
    window.addEventListener('pointerdown', unlock, true);
    window.addEventListener('keydown', unlock, true);
  }

  _loadMutePreference() {
    try {
      return window.localStorage.getItem(MUTE_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  }

  _saveMutePreference() {
    try {
      window.localStorage.setItem(MUTE_STORAGE_KEY, this.muted ? '1' : '0');
    } catch {
      // Ignore storage errors in restricted contexts
    }
  }

  /**
   * Ensure AudioContext is created and resumed.
   */
  unlock() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.35;
      this.masterGain.connect(this.ctx.destination);
      this.noiseBuffer = this._createNoiseBuffer(this.ctx);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  _createNoiseBuffer(ctx) {
    const length = ctx.sampleRate * 1.0;
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  isMuted() {
    return this.muted;
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    this._saveMutePreference();
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.35, this.ctx.currentTime, 0.015);
    }
    for (const fn of this.muteListeners) {
      fn(this.muted);
    }
  }

  toggleMute() {
    this.setMuted(!this.muted);
    if (!this.muted) {
      this.unlock();
      this.playClick();
    }
    return this.muted;
  }

  onMuteChange(fn) {
    this.muteListeners.add(fn);
    return () => this.muteListeners.delete(fn);
  }

  _canPlay(key, minIntervalMs = 55) {
    if (this.muted) return false;
    const ctx = this.unlock();
    if (!ctx || ctx.state !== 'running') return false;
    const now = performance.now();
    const prev = this.lastPlayed.get(key) || 0;
    if (now - prev < minIntervalMs) return false;
    this.lastPlayed.set(key, now);
    return true;
  }

  _tone({ type = 'sine', freqStart = 440, freqEnd = null, duration = 0.15, gain = 0.25, delay = 0 }) {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain) return;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, freqStart), t0);
    if (freqEnd !== null && freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t0 + duration);
    }
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(gain, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  }

  _noise({ duration = 0.15, filterType = 'bandpass', freqStart = 1200, freqEnd = 400, gain = 0.22, delay = 0 }) {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain || !this.noiseBuffer) return;
    const t0 = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(freqStart, t0);
    filter.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), t0 + duration);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.masterGain);
    src.start(t0);
    src.stop(t0 + duration + 0.02);
  }

  playClick() {
    if (!this._canPlay('click', 40)) return;
    this._tone({ type: 'triangle', freqStart: 680, freqEnd: 920, duration: 0.055, gain: 0.12 });
  }

  playShopBuy() {
    if (!this._canPlay('shop', 80)) return;
    this._tone({ type: 'sine', freqStart: 987.77, freqEnd: 1046.5, duration: 0.08, gain: 0.18 });
    this._tone({ type: 'triangle', freqStart: 1318.51, freqEnd: 1567.98, duration: 0.14, gain: 0.2, delay: 0.06 });
  }

  playSlash() {
    if (!this._canPlay('slash', 80)) return;
    this._noise({ duration: 0.14, filterType: 'bandpass', freqStart: 2400, freqEnd: 450, gain: 0.26 });
    this._tone({ type: 'sawtooth', freqStart: 320, freqEnd: 110, duration: 0.11, gain: 0.14 });
  }

  playDash() {
    if (!this._canPlay('dash', 90)) return;
    this._noise({ duration: 0.18, filterType: 'highpass', freqStart: 900, freqEnd: 2600, gain: 0.2 });
    this._tone({ type: 'sine', freqStart: 240, freqEnd: 520, duration: 0.14, gain: 0.14 });
  }

  playArcane() {
    if (!this._canPlay('arcane', 80)) return;
    this._tone({ type: 'sine', freqStart: 540, freqEnd: 880, duration: 0.12, gain: 0.16 });
    this._tone({ type: 'triangle', freqStart: 810, freqEnd: 460, duration: 0.16, gain: 0.12, delay: 0.03 });
  }

  playFrost() {
    if (!this._canPlay('frost', 120)) return;
    this._tone({ type: 'sine', freqStart: 1280, freqEnd: 1760, duration: 0.22, gain: 0.16 });
    this._tone({ type: 'triangle', freqStart: 960, freqEnd: 640, duration: 0.26, gain: 0.14, delay: 0.04 });
    this._noise({ duration: 0.2, filterType: 'highpass', freqStart: 2800, freqEnd: 1200, gain: 0.14 });
  }

  playMeteor() {
    if (!this._canPlay('meteor', 150)) return;
    this._tone({ type: 'sawtooth', freqStart: 160, freqEnd: 42, duration: 0.48, gain: 0.32 });
    this._tone({ type: 'sine', freqStart: 110, freqEnd: 35, duration: 0.52, gain: 0.35 });
    this._noise({ duration: 0.45, filterType: 'lowpass', freqStart: 900, freqEnd: 120, gain: 0.34 });
  }

  playShield() {
    if (!this._canPlay('shield', 120)) return;
    this._tone({ type: 'sine', freqStart: 523.25, duration: 0.22, gain: 0.16 });
    this._tone({ type: 'sine', freqStart: 659.25, duration: 0.24, gain: 0.14, delay: 0.04 });
    this._tone({ type: 'triangle', freqStart: 783.99, duration: 0.28, gain: 0.14, delay: 0.08 });
  }

  playJudge() {
    if (!this._canPlay('judge', 140)) return;
    this._tone({ type: 'triangle', freqStart: 440, freqEnd: 880, duration: 0.18, gain: 0.22 });
    this._tone({ type: 'sawtooth', freqStart: 220, freqEnd: 75, duration: 0.34, gain: 0.22, delay: 0.05 });
    this._noise({ duration: 0.25, filterType: 'bandpass', freqStart: 1500, freqEnd: 300, gain: 0.22, delay: 0.04 });
  }

  playHit(damageType = 'physical', crit = false) {
    const key = crit ? 'hit_crit' : `hit_${damageType}`;
    if (!this._canPlay(key, 65)) return;

    if (damageType === 'heal') {
      this._tone({ type: 'sine', freqStart: 660, freqEnd: 990, duration: 0.18, gain: 0.14 });
      return;
    }
    if (damageType === 'magic') {
      this._tone({ type: 'triangle', freqStart: 520, freqEnd: 240, duration: 0.1, gain: 0.14 });
    } else if (damageType === 'tower') {
      this._tone({ type: 'sawtooth', freqStart: 150, freqEnd: 58, duration: 0.16, gain: 0.2 });
    } else {
      this._tone({ type: 'triangle', freqStart: 210, freqEnd: 82, duration: 0.08, gain: 0.16 });
      this._noise({ duration: 0.06, filterType: 'bandpass', freqStart: 1100, freqEnd: 500, gain: 0.12 });
    }

    if (crit) {
      this._tone({ type: 'square', freqStart: 880, freqEnd: 1320, duration: 0.12, gain: 0.14 });
    }
  }

  playLevelUp() {
    if (!this._canPlay('level_up', 250)) return;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, idx) => {
      this._tone({ type: 'triangle', freqStart: freq, duration: 0.2, gain: 0.18, delay: idx * 0.07 });
    });
  }

  playKill() {
    if (!this._canPlay('kill', 250)) return;
    this._tone({ type: 'sawtooth', freqStart: 392.0, duration: 0.16, gain: 0.2 });
    this._tone({ type: 'sawtooth', freqStart: 523.25, duration: 0.28, gain: 0.24, delay: 0.1 });
    this._tone({ type: 'sine', freqStart: 783.99, duration: 0.35, gain: 0.18, delay: 0.14 });
  }

  playTowerDown() {
    if (!this._canPlay('tower_down', 300)) return;
    this._tone({ type: 'sawtooth', freqStart: 130, freqEnd: 40, duration: 0.6, gain: 0.32 });
    this._noise({ duration: 0.55, filterType: 'lowpass', freqStart: 700, freqEnd: 90, gain: 0.32 });
    this._tone({ type: 'triangle', freqStart: 440, freqEnd: 330, duration: 0.4, gain: 0.18, delay: 0.12 });
  }

  playVictory() {
    if (!this._canPlay('match_end', 500)) return;
    const chord = [523.25, 659.25, 783.99, 1046.5];
    chord.forEach((freq, idx) => {
      this._tone({ type: 'triangle', freqStart: freq, duration: 0.55, gain: 0.2, delay: idx * 0.09 });
    });
  }

  playDefeat() {
    if (!this._canPlay('match_end', 500)) return;
    const chord = [392.0, 349.23, 311.13, 261.63];
    chord.forEach((freq, idx) => {
      this._tone({ type: 'sawtooth', freqStart: freq, duration: 0.5, gain: 0.15, delay: idx * 0.11 });
    });
  }

  /**
   * Process events array from a 30Hz game_state snapshot.
   * @param {Array<object>} events
   */
  processGameEvents(events) {
    if (!Array.isArray(events) || events.length === 0) return;

    for (const ev of events) {
      if (!ev) continue;
      if (ev.type === EVENT_TYPES.VFX) {
        switch (ev.kind) {
          case 'slash':
            this.playSlash();
            break;
          case 'dash':
            this.playDash();
            break;
          case 'frost':
            this.playFrost();
            break;
          case 'meteor':
            this.playMeteor();
            break;
          case 'shield':
            this.playShield();
            break;
          case 'judge':
            this.playJudge();
            break;
          case 'level_up':
            this.playLevelUp();
            break;
          case 'kill':
            this.playKill();
            break;
          case 'tower_down':
            this.playTowerDown();
            break;
          default:
            this.playArcane();
            break;
        }
      } else if (ev.type === EVENT_TYPES.DAMAGE) {
        this.playHit(ev.damage_type || 'physical', Boolean(ev.crit));
      }
    }
  }
}
