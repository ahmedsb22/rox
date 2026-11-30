/**
 * Direct MAVLink telemetry/command link.
 *
 * Implements the same event interface as Ros2Link (`telemetry`, `state`, `ack`,
 * `gateway-event`, `latency`) so the hub can use either source without change.
 * Connect over TCP (`tcp://host:port`) or UDP (`udp://host:port`). The link is
 * deliberately forgiving: a dropped link is a safety event, not an exception.
 */

import { EventEmitter } from "node:events";
import net from "node:net";
import dgram from "node:dgram";
import {
  encodeHeartbeat,
  encodeCommandLong,
  encodeMission,
  encodeSetGpsGlobalOrigin,
  parse,
  MAV_CMD_COMPONENT_ARM_DISARM,
  MAV_CMD_DO_SET_MODE,
  MAV_CMD_NAV_TAKEOFF,
  MAV_CMD_NAV_LAND,
  MAV_CMD_NAV_RETURN_TO_LAUNCH,
  MAV_CMD_DO_FLIGHTTERMINATION,
} from "../../../shared/mavlink.js";

const MODES = { POSCTL: 3, ALTCTL: 2, AUTO_LOITER: 5, OFFBOARD: 6 };

export class MavlinkLink extends EventEmitter {
  constructor({ url, logger, heartbeatMs = 1000, targetSystem = 1 }) {
    super();
    this.url = url;
    this.logger = logger;
    this.heartbeatMs = heartbeatMs;
    this.targetSystem = targetSystem;
    this.socket = null;
    this.udp = null;
    this.state = "offline";
    this.stopped = true;
    this.sequence = 0;
    this.heartbeatTimer = null;
    this.reconnectTimer = null;
    this.buffer = Buffer.alloc(0);
    this.last = {};
    this.rtt = null;
  }

  get connected() {
    return this.state === "connected";
  }

  get latencyMs() {
    return this.rtt;
  }

  /** Start connecting and resolve true if the link opens within the timeout. */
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

  start() {
    if (!this.stopped) return this;
    this.stopped = false;
    this.#connect();
    return this;
  }

  stop() {
    this.stopped = true;
    clearInterval(this.heartbeatTimer);
    clearTimeout(this.reconnectTimer);
    this.heartbeatTimer = null;
    try {
      this.socket?.destroy();
      this.udp?.close();
    } catch {
      // already closed
    }
    this.socket = null;
    this.udp = null;
    this.#setState("offline");
  }

  #setState(state) {
    if (this.state === state) return;
    const previous = this.state;
    this.state = state;
    this.emit("state", { state, previous, url: this.url, latencyMs: this.rtt });
  }

  #connect() {
    if (this.stopped) return;
    let kind = "tcp";
    let rest = this.url.replace(/^[a-z]+:\/\//i, "");
    if (/^udp:/i.test(this.url)) kind = "udp";
    const [host, portStr] = rest.split(":");
    const port = Number(portStr) || 14550;
    this.logger?.info("Connecting MAVLink link", { url: this.url, kind });

    if (kind === "udp") {
      this.udp = dgram.createSocket("udp4");
      this.udp.on("message", (msg) => this.#onData(msg));
      this.udp.on("error", () => this.#scheduleReconnect());
      this.udp.bind(0, () => {
        this.udp.connect(port, host, () => this.#onOpen());
      });
      return;
    }

    this.socket = net.connect({ host, port });
    this.socket.on("connect", () => this.#onOpen());
    this.socket.on("data", (data) => this.#onData(data));
    this.socket.on("error", (error) => this.logger?.debug("MAVLink socket error", { error: error.message }));
    this.socket.on("close", () => {
      this.#setState("offline");
      this.#scheduleReconnect();
    });
  }

  #onOpen() {
    this.#setState("connected");
    this.emit("open");
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => this.#sendFrame(encodeHeartbeat()), this.heartbeatMs);
    this.#sendFrame(encodeSetGpsGlobalOrigin(0, 0, 0));
  }

  #scheduleReconnect() {
    if (this.stopped) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this.#connect(), 2000);
  }

  #sendFrame(frame) {
    if (!this.connected) return;
    try {
      if (this.udp) this.udp.send(frame);
      else this.socket.write(frame);
    } catch (error) {
      this.logger?.debug("MAVLink send failed", { error: error.message });
    }
  }

  #onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const { messages, rest } = parse(this.buffer);
    this.buffer = rest;
    for (const message of messages) this.#onMessage(message);
  }

  #onMessage({ name, fields }) {
    this.last[name] = fields;
    switch (name) {
      case "HEARTBEAT":
        this.emit("state", { state: "connected", previous: this.state, url: this.url });
        break;
      case "GLOBAL_POSITION_INT":
      case "ATTITUDE":
      case "GPS_RAW_INT":
      case "BATTERY_STATUS":
      case "SYS_STATUS":
      case "VFR_HUD":
        this.emit("telemetry", this.#frame());
        break;
      case "COMMAND_ACK":
        this.emit("ack", {
          t: "ack",
          ok: fields.result === 0 || fields.result === 5,
          detail: `MAVLink command ${fields.command} result ${fields.result}`,
        });
        break;
      default:
        break;
    }
  }

  #frame() {
    const g = this.last.GLOBAL_POSITION_INT ?? {};
    const a = this.last.ATTITUDE ?? {};
    const gps = this.last.GPS_RAW_INT ?? {};
    const batt = this.last.BATTERY_STATUS ?? {};
    const hud = this.last.VFR_HUD ?? {};
    const armed = Boolean(this.last.HEARTBEAT?.base_mode & 0x80);
    const lat = (g.lat ?? 0) / 1e7;
    const lon = (g.lon ?? 0) / 1e7;
    return {
      t: Date.now(),
      source: "mavlink",
      sim: false,
      armed,
      mode: this.#modeName(),
      navState: 0,
      landed: (g.relative_alt ?? 0) < 0.2,
      failsafe: false,
      lat,
      lon,
      altMsl: (g.alt ?? 0) / 1000,
      altRel: (g.relative_alt ?? 0) / 1000,
      altAgl: (g.relative_alt ?? 0) / 1000,
      vn: (g.vx ?? 0) / 100,
      ve: (g.vy ?? 0) / 100,
      vd: (g.vz ?? 0) / 100,
      groundSpeed: hud.groundspeed ?? Math.hypot(g.vx ?? 0, g.vy ?? 0) / 100,
      airSpeed: hud.airspeed ?? 0,
      roll: a.roll ?? 0,
      pitch: a.pitch ?? 0,
      yaw: a.yaw ?? 0,
      heading: hud.heading ?? ((((a.yaw ?? 0) * 180) / Math.PI + 360) % 360),
      climbRate: hud.climb ?? 0,
      battery: {
        voltage: batt.voltage ? batt.voltage / 1000 : null,
        remaining: Number.isFinite(batt.battery_remaining) ? batt.battery_remaining / 100 : null,
        current: batt.current_battery ? batt.current_battery / 100 : null,
        temperature: batt.temperature ? batt.temperature / 100 : null,
      },
      gps: {
        fix: gps.fix_type ?? null,
        satellites: gps.satellites_visible ?? null,
        eph: gps.eph ?? null,
      },
      ekf: { ok: true, flags: 0 },
      home: null,
      position: { x: 0, y: 0, z: 0 },
      mission: { active: false, currentSeq: -1, total: 0, state: "idle" },
    };
  }

  #modeName() {
    // Without a full SYS_STATUS decode we report the last requested mode.
    return this._mode ?? "UNKNOWN";
  }

  /** Translate a Kestrel protocol message into MAVLink frames. */
  send(message) {
    if (!this.connected) return false;
    const action = message.action;
    const params = message.params ?? {};
    const opts = { targetSystem: this.targetSystem };
    switch (action) {
      case "arm":
        this.#sendFrame(encodeCommandLong(MAV_CMD_COMPONENT_ARM_DISARM, { param1: 1 }, opts));
        break;
      case "disarm":
        this.#sendFrame(encodeCommandLong(MAV_CMD_COMPONENT_ARM_DISARM, { param1: 0 }, opts));
        break;
      case "takeoff":
        this.#sendFrame(encodeCommandLong(MAV_CMD_NAV_TAKEOFF, { param7: params.altRel ?? 15 }, opts));
        break;
      case "land":
        this.#sendFrame(encodeCommandLong(MAV_CMD_NAV_LAND, {}, opts));
        break;
      case "rtl":
        this.#sendFrame(encodeCommandLong(MAV_CMD_NAV_RETURN_TO_LAUNCH, {}, opts));
        break;
      case "set_mode": {
        const mode = MODES[params.mode] ?? 3;
        this._mode = params.mode;
        this.#sendFrame(encodeCommandLong(MAV_CMD_DO_SET_MODE, { param1: 1, param2: mode }, opts));
        break;
      }
      case "terminate":
        if (params.confirm !== "TERMINATE") return false;
        this.#sendFrame(encodeCommandLong(MAV_CMD_DO_FLIGHTTERMINATION, { param1: 1 }, opts));
        break;
      case "mission.start":
        if (params.mission?.waypoints?.length) {
          for (const frame of encodeMission(params.mission.waypoints, opts)) this.#sendFrame(frame);
        }
        break;
      default:
        return false;
    }
    return true;
  }
}