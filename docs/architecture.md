# 王者荣耀 1v1 局域网联机版 — 架构与模块接口文档

## 1. 总体技术栈与目录结构
- **后端（内核）**：Python 3.13 + `aiohttp`（内置 HTTP 静态托管 + WebSocket 实时状态同步，零额外依赖）。
- **前端（渲染 + 交互）**：原生 HTML5 Canvas 2D + ES Modules + Web Audio API（任意局域网设备打开浏览器即可联机对战）。
- **目录职责划分**：
  - `shared/game_config.json`：全局唯一配置真源（地图尺寸、防御塔/水晶/兵线数值、3名英雄属性与技能、商店装备）。
  - `server/`（**内核子智能体负责**）：权威 30Hz 游戏模拟内核、英雄/兵线/防御塔战斗逻辑、单人AI陪练机器人、WebSocket 房间与状态广播、HTTP 服务入口 `server.py`。
  - `client/js/renderer/`（**画面渲染子智能体负责**）：60fps Canvas 2D 渲染管线、快照插值、英雄/防御塔/水晶/小兵/特效/小地图/技能瞄准指示器绘制。
  - `client/js/interaction/` + `client/js/main.js` + `client/index.html` + `client/css/style.css`（**交互子智能体负责**）：大厅与选英雄界面、局域网邀请链接、键鼠双模式操作（右键移动 + WASD移动 + 普攻 + Q/W/E技能 + B回城 + 商店快捷键）、HUD 面板、WebAudio 音效。

## 2. WebSocket 通信协议 (`/ws`)

### 2.1 客户端 -> 服务端消息
1. `join_lobby`: `{"type": "join_lobby", "name": "玩家昵称"}`
2. `select_hero`: `{"type": "select_hero", "hero_id": "ruirui_1" | "ruirui_2" | "yangyang_1"}`
3. `set_ready`: `{"type": "set_ready", "ready": true | false}`
4. `toggle_bot`: `{"type": "toggle_bot", "enabled": true | false}` （房主/蓝方可选开启AI陪练，当第二位真实玩家加入时自动替换机器人）
5. `player_input`:
   ```json
   {
     "type": "player_input",
     "seq": 101,
     "move_dir": [0.0, 0.0],
     "move_target": [1200.0, 450.0],
     "attack": false,
     "aim_x": 1350.0,
     "aim_y": 450.0
   }
   ```
   - 若 `move_dir` 非零则按方向移动并清除寻路目标；否则若 `move_target` 非 null 则向目标点移动。
6. `cast_skill`: `{"type": "cast_skill", "slot": "Q" | "W" | "E", "target_x": 1300.0, "target_y": 450.0}`
7. `recall`: `{"type": "recall"}`
8. `buy_item`: `{"type": "buy_item", "item_id": "blade_of_ruin"}`
9. `restart_match`: `{"type": "restart_match"}`
10. `ping`: `{"type": "ping", "ts": 1700000000000}`

### 2.2 服务端 -> 客户端消息
1. `welcome`:
   ```json
   {
     "type": "welcome",
     "player_id": "p_1",
     "team": "blue",
     "lan_urls": ["http://192.168.1.10:8765"],
     "config": { "...shared/game_config.json..." }
   }
   ```
2. `lobby_state`:
   ```json
   {
     "type": "lobby_state",
     "phase": "lobby" | "countdown" | "playing" | "ended",
     "countdown": 3,
     "bot_enabled": false,
     "players": {
       "blue": { "id": "p_1", "name": "玩家1", "hero_id": "ruirui_1", "ready": true, "is_bot": false, "connected": true },
       "red": { "id": "p_2", "name": "玩家2", "hero_id": "ruirui_2", "ready": false, "is_bot": false, "connected": true }
     }
   }
   ```
3. `game_state` (30Hz 广播):
   ```json
   {
     "type": "game_state",
     "tick": 320,
     "time": 10.67,
     "phase": "playing" | "ended",
     "winner": null | "blue" | "red",
     "heroes": [
       {
         "id": "p_1", "team": "blue", "hero_id": "ruirui_1", "name": "玩家1",
         "x": 620.0, "y": 450.0, "facing": 0.0, "radius": 22,
         "hp": 680, "max_hp": 680, "mp": 300, "max_mp": 300, "shield": 0,
         "level": 2, "exp": 40, "next_exp": 145, "gold": 320,
         "kills": 1, "deaths": 0, "cs": 4,
         "alive": true, "respawn_timer": 0.0,
         "recalling": false, "recall_progress": 0.0,
         "in_bush": false, "stunned": false,
         "ad": 87, "ap": 11, "armor": 27, "mr": 20, "move_speed": 245,
         "cooldowns": { "Q": 0.0, "W": 2.3, "E": 0.0 },
         "max_cooldowns": { "Q": 5.5, "W": 7.0, "E": 18.0 },
         "items": ["swift_boots"],
         "action_state": "idle" | "moving" | "attacking" | "casting" | "recalling" | "dead",
         "action_timer": 0.0
       }
     ],
     "minions": [
       { "id": "m_1", "team": "blue", "kind": "melee" | "cannon", "x": 900, "y": 440, "facing": 0, "hp": 250, "max_hp": 320, "radius": 15 }
     ],
     "towers": [
       { "id": "blue_tower", "team": "blue", "x": 680, "y": 450, "hp": 2400, "max_hp": 2400, "range": 270, "radius": 36, "target_id": null | "m_4", "alive": true }
     ],
     "crystals": [
       { "id": "blue_crystal", "team": "blue", "x": 240, "y": 450, "hp": 3500, "max_hp": 3500, "radius": 52, "alive": true }
     ],
     "projectiles": [
       { "id": "proj_1", "team": "red", "kind": "basic_magic" | "skill_Q" | "tower_shot" | "minion_shot", "x": 1100, "y": 450, "vx": -500, "vy": 0, "radius": 12, "color": "#a855f7" }
     ],
     "zones": [
       { "id": "zone_1", "team": "red", "kind": "W_frost" | "E_meteor" | "E_sword" | "E_judge" | "W_shield", "x": 1200, "y": 450, "radius": 145, "elapsed": 0.2, "duration": 0.65, "active": false }
     ],
     "runes": [
       { "id": "heal_rune", "x": 1200, "y": 450, "active": true, "respawn_timer": 0.0 }
     ],
     "events": [
       { "type": "damage", "x": 1150, "y": 440, "amount": 132, "damage_type": "physical" | "magic" | "heal" | "tower", "crit": false, "target_id": "p_2" },
       { "type": "vfx", "kind": "slash" | "dash" | "frost" | "meteor" | "shield" | "judge" | "level_up" | "kill" | "tower_down", "x": 1150, "y": 440, "tx": 1200, "ty": 450, "team": "blue", "text": "" }
     ]
   }
   ```
4. `pong`: `{"type": "pong", "ts": 1700000000000}`
5. `error`: `{"type": "error", "message": "原因说明"}`

## 3. 客户端模块契约 (`client/js/contracts.js`)
- **渲染器 (`GameRenderer`)** 导出类：
  - `new GameRenderer(canvas, config)`
  - `setLocalPlayer(playerId, team)`
  - `pushSnapshot(gameState)`
  - `setAimPreview(preview)` (`{ active: bool, slot: 'Q'|'W'|'E', worldX: number, worldY: number }`)
  - `setMoveMarker(marker)` (`{ x: number, y: number, createdAt: number } | null`)
  - `screenToWorld(clientX, clientY)` -> `{ x, y }`
  - `render(nowMs)`
- **交互层 (`main.js` 协调)**：
  - `NetworkClient` 连接 `/ws`，派发 `welcome`、`lobby_state`、`game_state`、`pong`、`error`。
  - `LobbyUI` 管理 `#lobby-screen` 和 `#end-modal`。
  - `HudUI` 管理 `#hud-overlay` 内的顶部比分/时间/KDA、底部英雄技能冷却、血条蓝条、装备商店、小提示。
  - `InputHandler` 监听 `canvas` 与全局键盘，调用 `renderer.screenToWorld`、`renderer.setAimPreview`、`renderer.setMoveMarker`，并通过 `network.send(...)` 发送输入。
  - `AudioFX` 根据 `gameState.events` 播放对应 WebAudio 合成音效。
