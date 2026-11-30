"""WebSocket bridge between the ROS 2 gateway and the Kestrel hub.

The gateway owns the PX4 connection; this server is a thin, non-blocking
transport. It runs its own asyncio thread so rclpy keeps spinning on the main
thread, and all shared state goes through the node's thread-safe API.
"""

from __future__ import annotations

import asyncio
import json
import threading
import time
from typing import Any, Optional, Set

import websockets


class GatewayWebSocket:
    def __init__(self, node, host: str = "0.0.0.0", port: int = 8765, hz: float = 10.0):
        self.node = node
        self.host = host
        self.port = int(port)
        self.period = 1.0 / max(1.0, float(hz))
        self.clients: Set[Any] = set()
        self.loop: Optional[asyncio.AbstractEventLoop] = None
        self.thread = threading.Thread(
            target=self._run, name="kestrel-gateway-ws", daemon=True
        )
        self._stopped = threading.Event()

    # ------------------------------------------------------------------
    # Lifecycle
    # ------------------------------------------------------------------
    def start(self) -> None:
        self.thread.start()

    def stop(self) -> None:
        self._stopped.set()
        if self.loop is not None:
            self.loop.call_soon_threadsafe(self.loop.stop)

    def _run(self) -> None:
        try:
            asyncio.run(self._serve())
        except Exception as error:  # noqa: BLE001 - surface startup failures
            self.node.get_logger().error(f"WebSocket bridge failed: {error}")

    async def _serve(self) -> None:
        self.loop = asyncio.get_running_loop()
        async with websockets.serve(
            self._handler,
            self.host,
            self.port,
            ping_interval=20,
            ping_timeout=20,
            max_size=256 * 1024,
        ):
            self.node.get_logger().info(
                f"Dashboard bridge listening on ws://{self.host}:{self.port}"
            )
            await self._broadcast_forever()

    # ------------------------------------------------------------------
    # Client handling
    # ------------------------------------------------------------------
    async def _handler(self, websocket, *_args) -> None:
        self.clients.add(websocket)
        self.node.set_client_count(len(self.clients))
        self.node.note_client()
        await self._safe_send(
            websocket,
            json.dumps(
                {
                    "t": "hello",
                    "protocol": 1,
                    "server": "kestrel-ros2-gateway",
                    "serverTime": int(time.time() * 1000),
                }
            ),
        )
        await self._safe_send(
            websocket,
            json.dumps({"t": "bridge", "data": self.node.bridge_status()}),
        )
        try:
            async for raw in websocket:
                self.node.note_client()
                try:
                    message = json.loads(raw)
                except (ValueError, TypeError):
                    continue
                if not isinstance(message, dict):
                    continue
                if message.get("t") == "ping":
                    await self._safe_send(
                        websocket,
                        json.dumps(
                            {
                                "t": "pong",
                                "at": message.get("at"),
                                "serverTime": int(time.time() * 1000),
                            }
                        ),
                    )
                    continue
                self.node.submit(message)
        except websockets.ConnectionClosed:
            pass
        finally:
            self.clients.discard(websocket)
            self.node.set_client_count(len(self.clients))

    async def _broadcast_forever(self) -> None:
        while not self._stopped.is_set():
            await asyncio.sleep(self.period)
            try:
                for message in self.node.drain_outbox():
                    await self._broadcast(json.dumps(message, allow_nan=False))
                await self._broadcast(self.node.snapshot_json())
            except Exception as error:  # noqa: BLE001 - keep the bridge alive
                self.node.get_logger().warn(f"Broadcast failed: {error}")

    async def _broadcast(self, text: str) -> None:
        for websocket in list(self.clients):
            await self._safe_send(websocket, text)

    async def _safe_send(self, websocket, text: str) -> None:
        try:
            await websocket.send(text)
        except Exception:  # noqa: BLE001 - client vanished mid-send
            self.clients.discard(websocket)
