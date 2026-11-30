/**
 * Kestrel GCS JavaScript SDK.
 *
 * A thin, dependency-free client for the REST + WebSocket API. Works in Node 18+
 * and modern browsers (uses global fetch / WebSocket).
 *
 *   import { KestrelClient } from "./sdk/kestrel-client.mjs";
 *   const k = new KestrelClient({ baseUrl: "http://localhost:8080" });
 *   await k.login("admin", "secret");
 *   await k.command("arm");
 *   k.onTelemetry((frame) => console.log(frame.altRel));
 */

export class KestrelClient {
  constructor({ baseUrl = "http://localhost:8080", token = null } = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.token = token;
    this.socket = null;
    this.listeners = new Map();
    this.pending = new Map();
    this.seq = 0;
  }

  #wsUrl() {
    const ws = this.baseUrl.replace(/^http/, "ws");
    return `${ws}/ws${this.token ? `?token=${encodeURIComponent(this.token)}` : ""}`;
  }

  async #request(method, path, body) {
    const headers = {};
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    if (body) headers["content-type"] = "application/json";
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error?.message ?? `HTTP ${response.status}`);
    return data;
  }

  async login(username, password) {
    const data = await this.#request("POST", "/api/auth/login", { username, password });
    this.token = data.token;
    return data;
  }

  health() {
    return this.#request("GET", "/api/health");
  }

  state() {
    return this.#request("GET", "/api/state");
  }

  missions() {
    return this.#request("GET", "/api/missions");
  }

  saveMission(mission) {
    return this.#request("POST", "/api/missions", { mission });
  }

  command(action, params = {}) {
    if (this.socket?.readyState === WebSocket.OPEN) {
      const id = `sdk-${++this.seq}`;
      this.socket.send(JSON.stringify({ t: "cmd", id, action, params }));
      return new Promise((resolve) => this.pending.set(id, resolve));
    }
    return this.#request("POST", "/api/commands", { action, params });
  }

  fleet() {
    return this.#request("GET", "/api/fleet");
  }

  audit(limit = 100) {
    return this.#request("GET", `/api/audit?limit=${limit}`);
  }

  environment() {
    return this.#request("GET", "/api/environment");
  }

  onTelemetry(handler) {
    this.#on("telemetry", handler);
    return () => this.#off("telemetry", handler);
  }

  onEvent(handler) {
    this.#on("event", handler);
    return () => this.#off("event", handler);
  }

  #on(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(handler);
  }

  #off(type, handler) {
    this.listeners.get(type)?.delete(handler);
  }

  #emit(type, payload) {
    for (const handler of this.listeners.get(type) ?? []) handler(payload);
  }

  connect() {
    this.socket = new WebSocket(this.#wsUrl());
    this.socket.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.t === "telemetry") this.#emit("telemetry", message.data);
      else if (message.t === "event") this.#emit("event", message.event);
      else if (message.t === "ack" && message.id) {
        this.pending.get(message.id)?.(message);
        this.pending.delete(message.id);
      }
    };
    return new Promise((resolve) => {
      this.socket.onopen = () => resolve();
    });
  }

  close() {
    this.socket?.close();
    this.socket = null;
  }
}