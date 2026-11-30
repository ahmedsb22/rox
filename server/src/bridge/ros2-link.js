/**
 * Client for the ROS 2 gateway WebSocket.
 *
 * The gateway owns the PX4/uXRCE-DDS connection; the hub owns presentation.
 * This link is intentionally dumb: forward frames, be honest about state, and
 * reconnect forever with bounded backoff. A dropped link is a safety event,
 * not an exception.
 */

import { EventEmitter } from "node:events";
import WebSocket from "ws";

const OPEN = 1;

export class Ros2Link extends EventEmitter {
  constructor({
    url,
    logger,
    reconnectMinMs = 1000,
    reconnectMaxMs = 10000,
    pingIntervalMs = 5000,
  }) {
    super();
    this.url = url;
    this.logger = logger;
    this.reconnectMinMs = reconnectMinMs;
    this.reconnectMaxMs = reconnectMaxMs;
    this.pingIntervalMs = pingIntervalMs;

    this.socket = null;
    this.state = "offline";
    this.stopped = true;
    this.reconnectDelay = reconnectMinMs;
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.lastPingAt = 0;
    this.latencyMs = null;
    this.serverInfo = null;
  }

  start() {
    if (!this.stopped) return this;
    this.stopped = false;
    this.#connect();
    return this;
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
    clearInterval(this.pingTimer);
    this.reconnectTimer = null;
    this.pingTimer = null;
    if (this.socket) {
      try {
        this.socket.removeAllListeners();
        this.socket.terminate();
      } catch {
        // Already closed.
      }
      this.socket = null;
    }
    this.#setState("offline");
  }

  get connected() {
    return this.socket?.readyState === OPEN;
  }

  /** Start connecting and resolve true if the gateway accepts within the timeout. */
  async waitUntilConnected(timeoutMs = 1500) {
    this.start();
    if (this.state === "connected") return true;
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.off("open", onOpen);
        resolve(value);
      };
      const onOpen = () => finish(true);
      const timer = setTimeout(() => finish(false), timeoutMs);
      this.on("open", onOpen);
    });
  }

  /** Send a JSON message; false when the gateway is unreachable. */
  send(message) {
    if (!this.connected) return false;
    try {
      this.socket.send(JSON.stringify(message));
      return true;
    } catch (error) {
      this.logger?.warn("Failed to send to gateway", { error: error.message });
      return false;
    }
  }

  #setState(state) {
    if (this.state === state) return;
    const previous = this.state;
    this.state = state;
    this.emit("state", { state, previous, url: this.url, latencyMs: this.latencyMs });
  }

  #connect() {
    if (this.stopped) return;
    this.logger?.info("Connecting to ROS 2 gateway", { url: this.url });
    let socket;
    try {
      socket = new WebSocket(this.url, { handshakeTimeout: 2000 });
    } catch (error) {
      this.logger?.warn("Gateway connection could not be created", {
        error: error.message,
      });
      this.#scheduleReconnect();
      return;
    }
    this.socket = socket;

    socket.on("open", () => {
      this.reconnectDelay = this.reconnectMinMs;
      this.#setState("connected");
      this.logger?.info("ROS 2 gateway connected", { url: this.url });
      this.send({ t: "hello", protocol: 1, client: "kestrel-hub" });
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => this.#ping(), this.pingIntervalMs);
      this.emit("open");
    });

    socket.on("message", (data) => this.#handle(data));

    socket.on("close", () => {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
      this.#setState("offline");
      this.logger?.warn("ROS 2 gateway disconnected", { url: this.url });
      this.emit("close");
      this.#scheduleReconnect();
    });

    socket.on("error", (error) => {
      // Errors are always followed by close; log quietly at debug level.
      this.logger?.debug("Gateway socket error", { error: error.message });
    });
  }

  #scheduleReconnect() {
    if (this.stopped) return;
    clearTimeout(this.reconnectTimer);
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(this.reconnectMaxMs, Math.round(delay * 1.6));
    this.reconnectTimer = setTimeout(() => this.#connect(), delay);
  }

  #ping() {
    if (!this.connected) return;
    this.lastPingAt = Date.now();
    this.send({ t: "ping", at: this.lastPingAt });
  }

  #handle(data) {
    let message;
    try {
      message = JSON.parse(data.toString());
    } catch {
      this.logger?.debug("Gateway sent invalid JSON");
      return;
    }
    switch (message.t) {
      case "telemetry":
        this.emit("telemetry", message.data ?? message.telemetry);
        break;
      case "bridge":
        this.emit("bridge", message.data ?? null);
        break;
      case "event":
        this.emit("gateway-event", message.event ?? message.data ?? null);
        break;
      case "ack":
        this.emit("ack", message);
        break;
      case "hello":
        this.serverInfo = message;
        this.emit("hello", message);
        break;
      case "pong": {
        const rtt = Math.max(0, Date.now() - (Number(message.at) || this.lastPingAt));
        this.latencyMs = rtt;
        this.emit("latency", rtt);
        break;
      }
      default:
        break;
    }
  }
}
