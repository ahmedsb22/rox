/**
 * WebSocket fan-out with liveness detection.
 *
 * Payloads are serialized once per broadcast, slow consumers are dropped by
 * backpressure rather than by buffering unbounded data, and a ping/pong sweep
 * reaps half-open sockets (common on a laptop that slept).
 */

import { WebSocketServer } from "ws";

const OPEN = 1;
const MAX_BUFFERED_BYTES = 1_000_000;

export function createWebSocketHub({
  server,
  path = "/ws",
  maxPayload = 64 * 1024,
  logger,
  onConnection,
  onMessage,
  onClose,
}) {
  const wss = new WebSocketServer({
    server,
    path,
    maxPayload,
    perMessageDeflate: false,
  });

  function send(socket, message) {
    if (socket.readyState !== OPEN) return false;
    if (socket.bufferedAmount > MAX_BUFFERED_BYTES) return false;
    try {
      socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  function broadcast(message) {
    if (wss.clients.size === 0) return;
    const payload = JSON.stringify(message);
    for (const socket of wss.clients) {
      if (socket.readyState !== OPEN) continue;
      if (socket.bufferedAmount > MAX_BUFFERED_BYTES) continue;
      try {
        socket.send(payload);
      } catch {
        // The close handler will clean up.
      }
    }
  }

  wss.on("connection", (socket, request) => {
    socket.isAlive = true;
    socket.on("pong", () => {
      socket.isAlive = true;
    });
    socket.on("message", (data) => {
      try {
        onMessage(socket, data);
      } catch (error) {
        logger.error("WebSocket message handler failed", { error: error.message });
        send(socket, {
          t: "ack",
          ok: false,
          error: { code: "internal", message: "Message could not be processed." },
        });
      }
    });
    socket.on("error", () => {
      // 'close' follows; nothing actionable here.
    });
    socket.on("close", () => {
      onClose?.(socket);
    });
    try {
      onConnection?.(socket, request);
    } catch (error) {
      logger.warn("Connection setup failed", { error: error.message });
      socket.close();
    }
  });

  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      if (socket.isAlive === false) {
        socket.terminate();
        continue;
      }
      socket.isAlive = false;
      try {
        socket.ping();
      } catch {
        socket.terminate();
      }
    }
  }, 30_000);
  heartbeat.unref?.();

  function close() {
    clearInterval(heartbeat);
    for (const socket of wss.clients) {
      try {
        socket.terminate();
      } catch {
        // Already gone.
      }
    }
    return new Promise((resolve) => wss.close(() => resolve()));
  }

  return {
    wss,
    send,
    broadcast,
    count: () => wss.clients.size,
    close,
  };
}
