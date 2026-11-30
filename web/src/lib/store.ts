/**
 * Single realtime store for the dashboard.
 *
 * The WebSocket is the only source of truth while online: telemetry at 10 Hz,
 * 1 Hz snapshots for consistency, and immediate event broadcasts. Reconnects are
 * exponential and history survives them so the map trail stays continuous.
 */

import { useSyncExternalStore } from "react";
import type {
  AppEvent,
  CommandAction,
  ConnectionState,
  HomePoint,
  Mission,
  SimFault,
  Snapshot,
  Telemetry,
  Toast,
} from "./types";

const HISTORY_LIMIT = 600;
const ONBOARDED_KEY = "kestrel.onboarded";
const TOKEN_KEY = "kestrel.token";
const LOCALE_KEY = "kestrel.locale";

function storedToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function storedLocale(): "en" | "fr" {
  try {
    return window.localStorage.getItem(LOCALE_KEY) === "fr" ? "fr" : "en";
  } catch {
    return "en";
  }
}

export interface GcsState {
  connection: ConnectionState;
  source: "sim" | "ros2" | "mavlink" | "unknown";
  sim: boolean;
  version: string;
  snapshot: Snapshot | null;
  telemetry: Telemetry | null;
  telemetryAt: number;
  history: Telemetry[];
  events: AppEvent[];
  toasts: Toast[];
  tps: number;
  onboarded: boolean;
  planMode: boolean;
  follow: boolean;
  helpOpen: boolean;
  role: string;
  locale: "en" | "fr";
  authEnabled: boolean;
}

type WireMessage = {
  t: string;
  // Wire payloads are validated server-side; the client narrows by type.
  [key: string]: any;
};

type PendingRequest = { label: string };

function hasStorage(): boolean {
  return typeof window !== "undefined" && Boolean(window.localStorage);
}

const initialState: GcsState = {
  connection: "connecting",
  source: "unknown",
  sim: false,
  version: "",
  snapshot: null,
  telemetry: null,
  telemetryAt: 0,
  history: [],
  events: [],
  toasts: [],
  tps: 0,
  onboarded: hasStorage() && window.localStorage.getItem(ONBOARDED_KEY) === "1",
  planMode: false,
  follow: true,
  helpOpen: false,
  role: "admin",
  locale: storedLocale(),
  authEnabled: false,
};

let toastSeq = 0;
let requestSeq = 0;

class GcsStore {
  private state: GcsState = initialState;
  private listeners = new Set<() => void>();
  private socket: WebSocket | null = null;
  private started = false;
  private retryCount = 0;
  private reconnectTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private samplesThisSecond = 0;
  private pending = new Map<string, PendingRequest>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): GcsState => this.state;

  private patch(partial: Partial<GcsState>) {
    this.state = { ...this.state, ...partial };
    for (const listener of this.listeners) listener();
  }

  private patchSnapshot(partial: Partial<Snapshot>) {
    if (!this.state.snapshot) return;
    this.patch({ snapshot: { ...this.state.snapshot, ...partial } });
  }

  connect() {
    if (this.started) return;
    this.started = true;
    this.open();
    window.setInterval(() => {
      this.patch({ tps: this.samplesThisSecond });
      this.samplesThisSecond = 0;
    }, 1000);
    window.addEventListener("online", () => {
      if (this.socket?.readyState !== WebSocket.OPEN) this.open();
    });
  }

  private open() {
    if (this.socket && this.socket.readyState <= WebSocket.OPEN) return;
    const protocol = window.location.protocol === "https:" ? "wss" : "ws";
    const token = storedToken();
    const query = token ? `?token=${encodeURIComponent(token)}` : "";
    let socket: WebSocket;
    try {
      socket = new WebSocket(`${protocol}://${window.location.host}/ws${query}`);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;
    this.patch({ connection: "connecting" });

    socket.onopen = () => {
      this.retryCount = 0;
      this.patch({ connection: "open" });
      if (this.heartbeatTimer) window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = window.setInterval(() => {
        this.sendRaw({ t: "ping", at: Date.now() });
      }, 5000);
    };

    socket.onmessage = (event: MessageEvent<string>) => {
      this.handleMessage(event.data);
    };

    socket.onclose = () => {
      if (this.socket === socket) this.socket = null;
      if (this.heartbeatTimer) {
        window.clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
      this.patch({ connection: "closed" });
      this.scheduleReconnect();
    };

    socket.onerror = () => {
      // The close event carries the retry.
    };
  }

  private scheduleReconnect() {
    if (this.reconnectTimer) return;
    const delay = Math.min(8000, 500 * 2 ** this.retryCount);
    this.retryCount += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.open();
    }, delay);
  }

  private sendRaw(message: Record<string, unknown>): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return false;
    try {
      this.socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  private send(message: Record<string, unknown>): string | null {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      this.toast("error", "Not connected", "The dashboard is reconnecting to the hub.");
      return null;
    }
    const id = `req-${Date.now().toString(36)}-${++requestSeq}`;
    this.pending.set(id, { label: String(message.t) });
    this.socket.send(JSON.stringify({ ...message, id }));
    return id;
  }

  private handleMessage(raw: string) {
    let message: WireMessage;
    try {
      message = JSON.parse(raw) as WireMessage;
    } catch {
      return;
    }

    switch (message.t) {
      case "hello": {
        this.patch({
          source:
            message.source === "ros2"
              ? "ros2"
              : message.source === "mavlink"
                ? "mavlink"
                : "sim",
          sim: Boolean(message.sim),
          version: typeof message.version === "string" ? message.version : "",
          role: typeof message.role === "string" ? message.role : "admin",
          authEnabled: Boolean(message.auth),
          connection: "open",
        });
        break;
      }
      case "snapshot": {
        const snapshot = message.data as Snapshot;
        if (!snapshot) break;
        this.patch({
          snapshot,
          source: snapshot.source,
          sim: snapshot.sim,
          version: snapshot.version,
          telemetry: snapshot.telemetry ?? this.state.telemetry,
          events: snapshot.events ?? this.state.events,
          connection: "open",
        });
        break;
      }
      case "telemetry": {
        const telemetry = message.data as Telemetry;
        if (!telemetry) break;
        this.samplesThisSecond += 1;
        this.patch({
          telemetry,
          telemetryAt: Date.now(),
          history: [...this.state.history, telemetry].slice(-HISTORY_LIMIT),
          snapshot: this.state.snapshot
            ? { ...this.state.snapshot, telemetry }
            : this.state.snapshot,
        });
        break;
      }
      case "event": {
        const event = message.event as AppEvent;
        if (!event) break;
        if (this.state.events.some((item) => item.id === event.id)) break;
        this.patch({ events: [...this.state.events, event].slice(-120) });
        break;
      }
      case "mission": {
        if (!this.state.snapshot) break;
        this.patchSnapshot({ mission: message.mission as Mission });
        break;
      }
      case "verdict": {
        const verdict = message.verdict;
        if (!verdict) break;
        if (!verdict.valid) {
          this.toast(
            "error",
            "Mission has issues",
            verdict.errors?.[0]?.message ?? "Open the mission planner for details.",
          );
        }
        break;
      }
      case "safety": {
        this.patchSnapshot({ safety: message.data });
        break;
      }
      case "link": {
        this.patchSnapshot({ link: message.data });
        break;
      }
      case "recorder": {
        this.patchSnapshot({ recorder: message.data });
        break;
      }
      case "ack": {
        this.handleAck(message);
        break;
      }
      case "gateway-ack": {
        const ack = message.data;
        if (ack && ack.ok === false) {
          this.toast("error", "Gateway rejected command", ack.error?.message ?? "See gateway logs.");
        }
        break;
      }
      case "pong":
      case "snapshot-meta":
        break;
      default:
        break;
    }
  }

  private handleAck(message: WireMessage) {
    const pending = message.id ? this.pending.get(message.id) : undefined;
    if (message.id) this.pending.delete(message.id);

    if (!message.ok) {
      if (message.error?.code === "unauthorized") {
        if (hasStorage()) window.localStorage.removeItem(TOKEN_KEY);
        this.patch({ authEnabled: true, role: "viewer" });
      }
      const firstDetail = Array.isArray(message.error?.details)
        ? message.error.details[0]?.message
        : undefined;
      this.toast(
        "error",
        pending?.label === "mission.save" ? "Mission not saved" : "Command rejected",
        firstDetail ?? message.error?.message ?? "Unknown error.",
        );
      return;
    }

    switch (pending?.label) {
      case "mission.save":
        this.toast("success", "Mission saved", message.detail ?? undefined);
        break;
      case "mission.run":
        this.toast("success", "Mission running", message.detail ?? undefined);
        break;
      case "record.start":
      case "record.stop":
        this.toast("success", "Flight recorder", message.detail ?? undefined);
        break;
      case "sim.inject":
        this.toast("info", "Fault injected", message.detail ?? undefined);
        break;
      default:
        break;
    }
  }

  toast(kind: Toast["kind"], title: string, detail?: string) {
    const toast: Toast = { id: `toast-${++toastSeq}`, kind, title, detail };
    this.patch({ toasts: [...this.state.toasts, toast].slice(-4) });
    window.setTimeout(
      () => this.dismissToast(toast.id),
      kind === "error" ? 8000 : 4500,
    );
  }

  dismissToast(id: string) {
    this.patch({ toasts: this.state.toasts.filter((toast) => toast.id !== id) });
  }

  // ---- Public actions -------------------------------------------------

  command(action: CommandAction, params: Record<string, unknown> = {}) {
    this.send({ t: "cmd", action, params });
  }

  saveMission(mission: Mission) {
    this.send({ t: "mission.save", mission });
  }

  runMission(mission?: Mission) {
    this.send({ t: "mission.run", ...(mission ? { mission } : {}) });
  }

  toggleRecording() {
    const recording = this.state.snapshot?.recorder.recording;
    this.send({ t: recording ? "record.stop" : "record.start" });
  }

  injectFault(fault: SimFault) {
    this.send({ t: "sim.inject", fault });
  }

  async resetSim() {
    try {
      const response = await fetch("/api/sim/reset", { method: "POST" });
      if (!response.ok) {
        this.toast("error", "Reset failed", `HTTP ${response.status}`);
        return;
      }
      this.patch({ telemetry: null, telemetryAt: 0, history: [] });
      this.toast("info", "Simulator reset", "Vehicle returned to home, disarmed.");
    } catch {
      this.toast("error", "Reset failed", "The hub is unreachable.");
    }
  }

  setPlanMode(value: boolean) {
    this.patch({ planMode: value });
  }

  setFollow(value: boolean) {
    this.patch({ follow: value });
  }

  setHelpOpen(value: boolean) {
    this.patch({ helpOpen: value });
  }

  completeOnboarding() {
    if (hasStorage()) window.localStorage.setItem(ONBOARDED_KEY, "1");
    this.patch({ onboarded: true, helpOpen: false });
  }

  setLocale(locale: "en" | "fr") {
    if (hasStorage()) window.localStorage.setItem(LOCALE_KEY, locale);
    this.patch({ locale });
  }

  get canFly(): boolean {
    return this.state.role !== "viewer";
  }

  get hasToken(): boolean {
    return Boolean(storedToken());
  }

  async login(username: string, password: string): Promise<boolean> {
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      const body = await response.json();
      if (!response.ok || !body.token) {
        this.toast("error", "Sign-in failed", body.error?.message ?? "Invalid credentials.");
        return false;
      }
      if (hasStorage()) window.localStorage.setItem(TOKEN_KEY, body.token);
      this.patch({ role: body.role ?? "operator", authEnabled: true });
      this.reconnect();
      return true;
    } catch {
      this.toast("error", "Sign-in failed", "The hub is unreachable.");
      return false;
    }
  }

  logout() {
    if (hasStorage()) window.localStorage.removeItem(TOKEN_KEY);
    this.patch({ role: "viewer", authEnabled: false });
    this.reconnect();
  }

  private reconnect() {
    if (this.socket) {
      try {
        this.socket.close();
      } catch {
        // already closed
      }
    }
    this.socket = null;
    this.patch({ connection: "connecting" });
    this.open();
  }

  get home(): HomePoint | null {
    return (
      this.state.telemetry?.home ??
      this.state.snapshot?.mission?.home ??
      this.state.snapshot?.config?.home ??
      null
    );
  }
}

export const store = new GcsStore();

export function useGcs(): GcsState {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}
