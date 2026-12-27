"""LAN 1v1 room management, lobby lifecycle, WebSocket routing, and LAN IP discovery."""
from __future__ import annotations

import asyncio
import json
import math
import socket
from dataclasses import dataclass
from typing import Any

from aiohttp import WSMsgType, web

from server.contracts import HERO_IDS
from server.engine import GameEngine


def discover_lan_urls(port: int) -> list[str]:
    """Detect real local IPv4 LAN addresses and return shareable HTTP URLs."""
    ips: list[str] = []

    # Primary outbound interface detection (no network traffic sent)
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            primary_ip = s.getsockname()[0]
            if primary_ip and not primary_ip.startswith(("127.", "169.254.")):
                ips.append(primary_ip)
    except OSError:
        pass

    # Secondary interface enumeration
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip and not ip.startswith(("127.", "169.254.")) and ip not in ips:
                ips.append(ip)
    except OSError:
        pass

    urls = [f"http://{ip}:{port}" for ip in ips]
    urls.append(f"http://localhost:{port}")
    return urls


@dataclass
class PlayerSlot:
    """Lobby/match slot state for Blue or Red side."""

    id: str
    team: str
    name: str
    hero_id: str
    ready: bool = False
    is_bot: bool = False
    connected: bool = True
    ws: web.WebSocketResponse | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "hero_id": self.hero_id,
            "ready": self.ready,
            "is_bot": self.is_bot,
            "connected": self.connected,
        }


class RoomManager:
    """Manages the single 1v1 LAN room, lobby state, bot toggle, and game loop."""

    COUNTDOWN_SECONDS = 3.0

    def __init__(self, config: dict[str, Any], port: int) -> None:
        self.config = config
        self.port = port
        self.lan_urls = discover_lan_urls(port)

        self.phase: str = "lobby"  # "lobby" | "countdown" | "playing" | "ended"
        self.countdown_timer: float = 0.0
        self.bot_enabled: bool = False

        self.slots: dict[str, PlayerSlot | None] = {
            "blue": None,
            "red": None,
        }
        self.engine: GameEngine | None = None
        self._player_seq: int = 0

    def _next_player_id(self) -> str:
        self._player_seq += 1
        return f"p_{self._player_seq}"

    def _pick_bot_hero(self) -> str:
        blue = self.slots.get("blue")
        if blue and blue.hero_id == "ruirui_2":
            return "yangyang_1"
        return "ruirui_2"

    # ------------------------------------------------------------------
    # Serialization & broadcasting
    # ------------------------------------------------------------------
    def serialize_lobby(self) -> dict[str, Any]:
        """Build the lobby_state message matching docs/architecture.md."""
        countdown_val = max(0, math.ceil(self.countdown_timer)) if self.phase == "countdown" else 0
        return {
            "type": "lobby_state",
            "phase": self.phase,
            "countdown": countdown_val,
            "bot_enabled": self.bot_enabled,
            "players": {
                "blue": self.slots["blue"].to_dict() if self.slots["blue"] else None,
                "red": self.slots["red"].to_dict() if self.slots["red"] else None,
            },
        }

    async def _send_json(self, ws: web.WebSocketResponse | None, payload: dict[str, Any]) -> None:
        if ws is None or ws.closed:
            return
        try:
            await ws.send_str(json.dumps(payload, ensure_ascii=False, separators=(",", ":")))
        except Exception:
            pass

    async def _send_error(self, ws: web.WebSocketResponse | None, message: str) -> None:
        await self._send_json(ws, {"type": "error", "message": message})

    async def broadcast(self, payload: dict[str, Any]) -> None:
        """Broadcast a JSON payload to all connected human WebSockets."""
        raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        tasks = []
        for slot in self.slots.values():
            if slot and slot.connected and not slot.is_bot and slot.ws and not slot.ws.closed:
                tasks.append(slot.ws.send_str(raw))
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)

    # ------------------------------------------------------------------
    # WebSocket connection lifecycle
    # ------------------------------------------------------------------
    def _assign_slot(self, ws: web.WebSocketResponse) -> PlayerSlot | None:
        blue = self.slots["blue"]
        red = self.slots["red"]

        # Reconnect / join Blue first if vacant
        if blue is None:
            slot = PlayerSlot(
                id=self._next_player_id(),
                team="blue",
                name="蓝方玩家",
                hero_id="ruirui_1",
                ready=False,
                is_bot=False,
                connected=True,
                ws=ws,
            )
            self.slots["blue"] = slot
            return slot

        if not blue.connected and not blue.is_bot:
            blue.connected = True
            blue.ws = ws
            return blue

        # Reconnect / join Red (or replace AI bot)
        if red is None or red.is_bot:
            was_bot = red is not None and red.is_bot
            self.bot_enabled = False
            slot = PlayerSlot(
                id=self._next_player_id(),
                team="red",
                name="红方玩家",
                hero_id="ruirui_2",
                ready=False,
                is_bot=False,
                connected=True,
                ws=ws,
            )
            self.slots["red"] = slot
            if was_bot and self.phase == "countdown":
                self.phase = "lobby"
                self.countdown_timer = 0.0
            if was_bot and self.engine is not None:
                red_hero = self.engine.heroes.get("red")
                if red_hero:
                    red_hero.is_bot = False
                    red_hero.name = slot.name
                    slot.id = red_hero.id
            return slot

        if not red.connected and not red.is_bot:
            red.connected = True
            red.ws = ws
            return red

        return None

    async def handle_ws(self, request: web.Request) -> web.WebSocketResponse:
        """aiohttp WebSocket endpoint handler for /ws."""
        ws = web.WebSocketResponse(heartbeat=20.0)
        await ws.prepare(request)

        slot = self._assign_slot(ws)
        if slot is None:
            await self._send_error(ws, "房间已满（1v1最多2名玩家）")
            await ws.close()
            return ws

        await self._send_json(
            ws,
            {
                "type": "welcome",
                "player_id": slot.id,
                "team": slot.team,
                "lan_urls": self.lan_urls,
                "config": self.config,
            },
        )
        await self.broadcast(self.serialize_lobby())

        if self.phase in ("playing", "ended") and self.engine is not None:
            await self._send_json(ws, self.engine.serialize_state())

        try:
            async for msg in ws:
                if msg.type == WSMsgType.TEXT:
                    try:
                        data = json.loads(msg.data)
                    except json.JSONDecodeError:
                        await self._send_error(ws, "无效的消息格式")
                        continue
                    if isinstance(data, dict):
                        await self._handle_client_message(slot, data)
                elif msg.type == WSMsgType.ERROR:
                    break
        finally:
            await self._handle_disconnect(slot, ws)

        return ws

    async def _handle_disconnect(self, slot: PlayerSlot, ws: web.WebSocketResponse) -> None:
        current = self.slots.get(slot.team)
        if current is None or current.ws is not ws:
            return

        if self.phase in ("lobby", "countdown"):
            self.slots[slot.team] = None
            if self.phase == "countdown":
                self.phase = "lobby"
                self.countdown_timer = 0.0
            # If Blue left and Red was only a bot, clear bot too
            if slot.team == "blue" and self.slots["red"] and self.slots["red"].is_bot:
                self.slots["red"] = None
                self.bot_enabled = False
        else:
            slot.connected = False
            slot.ws = None
            # Reset match to lobby if no human players remain connected
            any_human_connected = any(
                s is not None and s.connected and not s.is_bot for s in self.slots.values()
            )
            if not any_human_connected:
                self._reset_to_lobby()

        await self.broadcast(self.serialize_lobby())

    # ------------------------------------------------------------------
    # Client message dispatch
    # ------------------------------------------------------------------
    async def _handle_client_message(self, slot: PlayerSlot, msg: dict[str, Any]) -> None:
        mtype = msg.get("type")

        if mtype == "ping":
            await self._send_json(slot.ws, {"type": "pong", "ts": msg.get("ts")})
            return

        if mtype == "join_lobby":
            raw_name = str(msg.get("name", "")).strip()
            default_name = "蓝方玩家" if slot.team == "blue" else "红方玩家"
            slot.name = raw_name[:16] if raw_name else default_name
            await self.broadcast(self.serialize_lobby())
            return

        if mtype == "select_hero":
            if self.phase not in ("lobby", "countdown"):
                await self._send_error(slot.ws, "对战已开始，无法切换英雄")
                return
            hero_id = str(msg.get("hero_id", ""))
            if hero_id not in HERO_IDS:
                await self._send_error(slot.ws, "无效的英雄选择")
                return
            slot.hero_id = hero_id
            if self.phase == "countdown":
                self.phase = "lobby"
                self.countdown_timer = 0.0
                slot.ready = False
            await self.broadcast(self.serialize_lobby())
            return

        if mtype == "set_ready":
            if self.phase not in ("lobby", "countdown"):
                return
            slot.ready = bool(msg.get("ready", False))
            if not slot.ready and self.phase == "countdown":
                self.phase = "lobby"
                self.countdown_timer = 0.0
            else:
                self._maybe_start_countdown()
            await self.broadcast(self.serialize_lobby())
            return

        if mtype == "toggle_bot":
            if self.phase not in ("lobby", "countdown"):
                await self._send_error(slot.ws, "对战进行中无法切换AI陪练")
                return
            enabled = bool(msg.get("enabled", False))
            red = self.slots.get("red")
            if enabled and red is not None and not red.is_bot and red.connected:
                await self._send_error(slot.ws, "红方已有真实玩家，无法开启AI")
                return

            self.bot_enabled = enabled
            if enabled:
                self.slots["red"] = PlayerSlot(
                    id="bot_red",
                    team="red",
                    name="AI陪练",
                    hero_id=self._pick_bot_hero(),
                    ready=True,
                    is_bot=True,
                    connected=True,
                    ws=None,
                )
                self._maybe_start_countdown()
            else:
                if red and red.is_bot:
                    self.slots["red"] = None
                if self.phase == "countdown":
                    self.phase = "lobby"
                    self.countdown_timer = 0.0
            await self.broadcast(self.serialize_lobby())
            return

        if mtype == "player_input":
            if self.phase == "playing" and self.engine is not None:
                self.engine.handle_player_input(slot.team, msg)
            return

        if mtype == "cast_skill":
            if self.phase == "playing" and self.engine is not None:
                self.engine.handle_cast_skill(slot.team, msg)
            return

        if mtype == "recall":
            if self.phase == "playing" and self.engine is not None:
                self.engine.handle_recall(slot.team)
            return

        if mtype == "buy_item":
            if self.phase == "playing" and self.engine is not None:
                err = self.engine.handle_buy_item(slot.team, msg)
                if err:
                    await self._send_error(slot.ws, err)
            return

        if mtype == "restart_match":
            if self.phase in ("ended", "playing"):
                self._reset_to_lobby()
                await self.broadcast(self.serialize_lobby())
            return

    def _maybe_start_countdown(self) -> None:
        if self.phase != "lobby":
            return
        blue = self.slots.get("blue")
        red = self.slots.get("red")
        blue_ready = blue is not None and blue.connected and blue.ready
        red_ready = (
            red is not None and red.ready and (red.connected or (self.bot_enabled and red.is_bot))
        )
        if blue_ready and red_ready:
            self.phase = "countdown"
            self.countdown_timer = self.COUNTDOWN_SECONDS

    def _reset_to_lobby(self) -> None:
        self.phase = "lobby"
        self.countdown_timer = 0.0
        self.engine = None
        for team in ("blue", "red"):
            s = self.slots[team]
            if s is None:
                continue
            if s.is_bot:
                s.ready = True
            elif not s.connected:
                self.slots[team] = None
            else:
                s.ready = False

    def _start_match(self) -> None:
        blue = self.slots["blue"]
        red = self.slots["red"]
        if blue is None or red is None:
            self.phase = "lobby"
            self.countdown_timer = 0.0
            return

        players_spec = {
            "blue": {
                "id": blue.id,
                "name": blue.name,
                "hero_id": blue.hero_id,
                "is_bot": blue.is_bot,
            },
            "red": {
                "id": red.id,
                "name": red.name,
                "hero_id": red.hero_id,
                "is_bot": red.is_bot,
            },
        }
        self.engine = GameEngine(self.config, players_spec)
        self.phase = "playing"

    # ------------------------------------------------------------------
    # 30Hz tick loop hook
    # ------------------------------------------------------------------
    async def step(self, dt: float) -> None:
        """Advance lobby countdown or 30Hz game engine and broadcast updates."""
        if self.phase == "countdown":
            prev_sec = math.ceil(self.countdown_timer)
            self.countdown_timer -= dt
            if self.countdown_timer <= 0.0:
                self._start_match()
                await self.broadcast(self.serialize_lobby())
                if self.engine is not None:
                    await self.broadcast(self.engine.serialize_state())
            else:
                new_sec = max(1, math.ceil(self.countdown_timer))
                if new_sec != prev_sec:
                    await self.broadcast(self.serialize_lobby())
        elif self.phase == "playing" and self.engine is not None:
            self.engine.step(dt)
            state = self.engine.serialize_state()
            await self.broadcast(state)
            if self.engine.phase == "ended":
                self.phase = "ended"
                await self.broadcast(self.serialize_lobby())
