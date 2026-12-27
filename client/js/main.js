import { GameRenderer } from './renderer/renderer.js';
import { NetworkClient } from './interaction/network_client.js';
import { AudioFX } from './interaction/audio_fx.js';
import { LobbyUI } from './interaction/lobby_ui.js';
import { HudUI } from './interaction/hud_ui.js';
import { InputHandler } from './interaction/input_handler.js';

function showGlobalToast(message, isError = false) {
  const container = document.getElementById('global-toast-container');
  if (!container || !message) return;

  const toast = document.createElement('div');
  toast.className = `global-toast${isError ? ' error' : ''}`;
  toast.textContent = message;
  container.appendChild(toast);

  window.setTimeout(() => {
    toast.remove();
  }, 2600);
}

function bootstrap() {
  const canvas = document.getElementById('game-canvas');
  const network = new NetworkClient();
  const audio = new AudioFX();

  let renderer = null;
  let rafId = null;
  let matchRunning = false;
  let currentPhase = 'lobby';
  let fpsFrameCount = 0;
  let fpsLastReportMs = performance.now();

  let input = null;

  const toggleControlMode = () => {
    if (!input) return;
    const mode = input.toggleControlMode();
    lobby.setControlModeUI(mode);
    hud.setControlModeUI(mode);
  };

  const hud = new HudUI({
    network,
    audio,
    onSkillClick: (slot) => input?.handleSkillTrigger(slot),
    onRecallClick: () => input?.triggerRecall(),
    onAttackClick: () => input?.triggerBasicAttack(),
    onToggleControlMode: toggleControlMode,
  });

  const lobby = new LobbyUI({
    network,
    audio,
    onToast: showGlobalToast,
    onToggleControlMode: toggleControlMode,
  });

  input = new InputHandler({
    canvas,
    network,
    audio,
    hud,
    onModeChange: (mode) => {
      lobby.setControlModeUI(mode);
      hud.setControlModeUI(mode);
    },
  });

  // Sync mute & control mode UI state initially
  const syncMute = (muted) => {
    lobby.setMuteUI(muted);
    hud.setMuteUI(muted);
  };
  syncMute(audio.isMuted());
  audio.onMuteChange(syncMute);

  const initialMode = input.getControlMode();
  lobby.setControlModeUI(initialMode);
  hud.setControlModeUI(initialMode);

  const renderFrame = (nowMs) => {
    if (!matchRunning) {
      rafId = null;
      return;
    }
    if (renderer) {
      renderer.render(nowMs);
    }

    fpsFrameCount += 1;
    const elapsed = nowMs - fpsLastReportMs;
    if (elapsed >= 500) {
      const fps = (fpsFrameCount * 1000) / elapsed;
      hud.setFps(fps);
      fpsFrameCount = 0;
      fpsLastReportMs = nowMs;
    }

    rafId = window.requestAnimationFrame(renderFrame);
  };

  const startRenderLoop = () => {
    if (matchRunning) return;
    matchRunning = true;
    fpsFrameCount = 0;
    fpsLastReportMs = performance.now();
    rafId = window.requestAnimationFrame(renderFrame);
  };

  const stopRenderLoop = () => {
    matchRunning = false;
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  network.on('connection_change', (status) => {
    lobby.setConnectionStatus(status);
    if (status === 'reconnecting') {
      showGlobalToast('与服务器断开连接，正在尝试重连...', true);
    }
  });

  network.on('latency', (rttMs) => {
    hud.setLatency(rttMs);
  });

  network.on('welcome', (msg) => {
    if (!msg.config) return;
    renderer = new GameRenderer(canvas, msg.config);
    renderer.setLocalPlayer(msg.player_id, msg.team);

    lobby.setWelcome(msg);
    hud.setConfig(msg.config, msg.player_id, msg.team);
    input.setRenderer(renderer);
    input.setConfig(msg.config, msg.player_id, msg.team);
  });

  network.on('lobby_state', (msg) => {
    const prevPhase = currentPhase;
    currentPhase = msg.phase || 'lobby';
    lobby.updateLobbyState(msg);

    if (currentPhase === 'playing') {
      if (prevPhase !== 'playing') {
        hud.reset();
      }
      input.setActive(true);
      startRenderLoop();
    } else if (currentPhase === 'lobby' || currentPhase === 'countdown') {
      input.setActive(false);
      stopRenderLoop();
      hud.reset();
    }
  });

  network.on('game_state', (msg) => {
    if (!msg) return;

    // Ensure local player team stays synced if lobby reassigned
    if (lobby.playerId && lobby.team && renderer) {
      renderer.setLocalPlayer(lobby.playerId, lobby.team);
    }

    renderer?.pushSnapshot(msg);
    hud.update(msg);
    input.updateGameState(msg);
    audio.processGameEvents(msg.events);

    if (msg.phase === 'ended') {
      currentPhase = 'ended';
      input.setActive(false);
      lobby.showEndModal(msg);
    } else if (msg.phase === 'playing' && currentPhase !== 'playing') {
      currentPhase = 'playing';
      lobby.updateLobbyState({ ...(lobby.lobbyState || {}), phase: 'playing' });
      input.setActive(true);
      startRenderLoop();
    }
  });

  network.on('error', (msg) => {
    const text = msg?.message || '操作失败';
    if (currentPhase === 'playing') {
      hud.showToast(text);
    } else {
      showGlobalToast(text, true);
    }
  });

  network.connect();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
