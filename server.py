"""LAN 1v1 Honor of Kings style MOBA authoritative game & HTTP/WebSocket server."""
from __future__ import annotations

import argparse
import asyncio
import os
import time
from typing import Any

from aiohttp import web

from server.contracts import CLIENT_DIR, CONFIG_PATH, load_game_config
from server.room_manager import RoomManager


async def handle_index(request: web.Request) -> web.StreamResponse:
    """Serve client/index.html for the root route."""
    index_path = CLIENT_DIR / "index.html"
    if not index_path.is_file():
        return web.Response(text="client/index.html not found", status=404)
    return web.FileResponse(index_path)


async def handle_game_config(request: web.Request) -> web.StreamResponse:
    """Serve shared/game_config.json with no-store cache headers."""
    return web.FileResponse(
        CONFIG_PATH,
        headers={"Cache-Control": "no-store"},
    )


async def simulation_loop(room: RoomManager, tick_rate: int) -> None:
    """Run the 30Hz authoritative tick loop with drift compensation."""
    dt = 1.0 / float(tick_rate)
    next_tick = time.perf_counter() + dt
    while True:
        try:
            await room.step(dt)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            print(f"[Server] Error in simulation tick: {exc}", flush=True)

        now = time.perf_counter()
        sleep_for = next_tick - now
        if sleep_for > 0.0:
            await asyncio.sleep(sleep_for)
            next_tick += dt
        else:
            # Avoid spiral of death if stalled
            next_tick = now + dt


def create_app(config: dict[str, Any], port: int) -> web.Application:
    """Create and configure the aiohttp web application."""
    app = web.Application()
    room = RoomManager(config, port)
    tick_rate = int(config["server"].get("tick_rate", 30))

    app["room"] = room

    app.router.add_get("/", handle_index)
    app.router.add_get("/shared/game_config.json", handle_game_config)
    app.router.add_get("/ws", room.handle_ws)
    if CLIENT_DIR.is_dir():
        app.router.add_static("/", CLIENT_DIR, show_index=False)

    async def on_startup(application: web.Application) -> None:
        application["sim_task"] = asyncio.create_task(simulation_loop(room, tick_rate))

    async def on_cleanup(application: web.Application) -> None:
        task: asyncio.Task[None] | None = application.get("sim_task")
        if task is not None:
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass

    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)
    return app


def parse_args(default_port: int) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="1v1 MOBA LAN Game Server")
    parser.add_argument(
        "--port",
        type=int,
        default=int(os.environ.get("PORT", default_port)),
        help="HTTP/WebSocket listening port (default: 8765 or PORT env)",
    )
    parser.add_argument(
        "--host",
        type=str,
        default="0.0.0.0",
        help="Bind host (default: 0.0.0.0)",
    )
    return parser.parse_args()


def main() -> None:
    config = load_game_config()
    default_port = int(config["server"].get("default_port", 8765))
    args = parse_args(default_port)

    app = create_app(config, args.port)
    room: RoomManager = app["room"]

    print("=" * 60, flush=True)
    print("  王者荣耀 1v1 局域网联机版 — 权威服务端已启动", flush=True)
    print(f"  Tick Rate : {config['server'].get('tick_rate', 30)} Hz", flush=True)
    print("  局域网访问地址 (分享给好友浏览器打开):", flush=True)
    for url in room.lan_urls:
        print(f"    -> {url}", flush=True)
    print("=" * 60, flush=True)

    web.run_app(app, host=args.host, port=args.port, print=None)


if __name__ == "__main__":
    main()
