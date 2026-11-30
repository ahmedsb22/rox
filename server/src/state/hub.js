/**
 * The hub is the authoritative in-memory state of one vehicle: latest
 * telemetry, mission, link health, safety verdict and event log.
 *
 * Transports never mutate state directly; they hand frames to the hub, and the
 * HTTP/WebSocket layer reads snapshots. That keeps reconnects and multiple
 * clients cheap and consistent.
 */

const MAX_EVENTS = 200;
const MAX_HISTORY = 1500;

function compact(frame) {
  return {
    t: frame.t,
    lat: frame.lat,
    lon: frame.lon,
    altRel: frame.altRel,
    groundSpeed: frame.groundSpeed,
    climbRate: frame.climbRate,
    batteryRemaining: frame.battery?.remaining,
    roll: frame.roll,
    pitch: frame.pitch,
    yaw: frame.yaw,
  };
}

export class StateHub {
  constructor({
    limits,
    protocol = 1,
    source = "sim",
    sim = true,
    version = "1.0.0",
    simHome = null,
  }) {
    this.limits = limits;
    this.simHome = simHome;
    this.protocol = protocol;
    this.source = source;
    this.sim = sim;
    this.version = version;
    this.startedAt = Date.now();

    this.telemetry = null;
    this.history = [];
    this.events = [];
    this.mission = null;
    this.revision = 0;
    this.flightStartedAt = null;

    this.link = {
      state: "offline",
      source,
      lastAt: 0,
      latencyMs: null,
      messages: 0,
      url: null,
    };
    this.safety = { level: "nominal", alerts: [], checkedAt: 0 };
    this.recorder = {
      recording: false,
      id: null,
      startedAt: null,
      samples: 0,
    };
  }

  /** Append an operator-visible event and return it. */
  recordEvent(severity, code, title, detail = "") {
    const event = {
      id: `ev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      at: Date.now(),
      severity: ["info", "warning", "critical"].includes(severity)
        ? severity
        : "info",
      code,
      title,
      detail,
    };
    this.events.push(event);
    if (this.events.length > MAX_EVENTS) {
      this.events.splice(0, this.events.length - MAX_EVENTS);
    }
    return event;
  }

  noteMessage() {
    this.link.messages += 1;
    this.link.lastAt = Date.now();
  }

  /**
   * Apply a telemetry frame, deriving state-transition events.
   * @returns {Array<object>} events created by this frame
   */
  setTelemetry(frame) {
    const previous = this.telemetry;
    const t = Number.isFinite(frame.t) ? frame.t : Date.now();
    this.telemetry = { ...frame, t };
    this.revision += 1;
    this.noteMessage();

    if (this.link.state !== "connected") {
      this.link.state = "connected";
    }
    this.link.lastAt = Date.now();

    const created = [];
    if (previous) {
      if (previous.armed !== this.telemetry.armed) {
        created.push(
          this.recordEvent(
            this.telemetry.armed ? "info" : "info",
            this.telemetry.armed ? "vehicle.armed" : "vehicle.disarmed",
            this.telemetry.armed ? "Vehicle armed" : "Vehicle disarmed",
            this.telemetry.armed
              ? "Motors are live. Keep clear of the propellers."
              : "Motors are stopped.",
          ),
        );
        if (this.telemetry.armed) this.flightStartedAt = Date.now();
      }
      if (previous.mode !== this.telemetry.mode) {
        created.push(
          this.recordEvent(
            "info",
            "vehicle.mode",
            `Flight mode: ${this.telemetry.mode}`,
            `Changed from ${previous.mode ?? "unknown"}.`,
          ),
        );
      }
      if (previous.landed !== this.telemetry.landed) {
        created.push(
          this.recordEvent(
            "info",
            this.telemetry.landed ? "vehicle.landed" : "vehicle.airborne",
            this.telemetry.landed ? "Landed" : "Airborne",
            this.telemetry.landed
              ? "Touchdown confirmed."
              : "The vehicle has left the ground.",
          ),
        );
      }
      if (previous.failsafe !== this.telemetry.failsafe && this.telemetry.failsafe) {
        created.push(
          this.recordEvent(
            "warning",
            "vehicle.failsafe",
            "Failsafe triggered",
            `PX4 entered a failsafe while in ${this.telemetry.mode}.`,
          ),
        );
      }
      const prevSeq = previous.mission?.currentSeq;
      const nextSeq = this.telemetry.mission?.currentSeq;
      if (
        Number.isFinite(nextSeq) &&
        nextSeq !== prevSeq &&
        this.telemetry.mission?.active
      ) {
        created.push(
          this.recordEvent(
            "info",
            "mission.progress",
            `Mission waypoint ${nextSeq + 1} of ${this.telemetry.mission.total}`,
            "Sequence advanced.",
          ),
        );
      }
      if (previous.mission?.active === true && this.telemetry.mission?.active === false) {
        created.push(
          this.recordEvent(
            "info",
            "mission.finished",
            "Mission complete",
            "The aircraft is holding at the final position.",
          ),
        );
      }
    }

    if (
      !this.history.length ||
      t - this.history[this.history.length - 1].t >= 180
    ) {
      this.history.push(compact(this.telemetry));
      if (this.history.length > MAX_HISTORY) {
        this.history.splice(0, this.history.length - MAX_HISTORY);
      }
    }

    return created;
  }

  setMission(mission) {
    this.mission = mission;
    this.revision += 1;
  }

  setLink(patch) {
    this.link = { ...this.link, ...patch };
    this.revision += 1;
  }

  setSafety(safety) {
    this.safety = { ...safety, checkedAt: Date.now() };
    this.revision += 1;
  }

  setRecorder(patch) {
    this.recorder = { ...this.recorder, ...patch };
    this.revision += 1;
  }

  get uptimeS() {
    return Math.round((Date.now() - this.startedAt) / 1000);
  }

  /** Full state for a new client or for `GET /api/state`. */
  snapshot({ includeHistory = false, historyLimit = 240 } = {}) {
    return {
      protocol: this.protocol,
      serverTime: Date.now(),
      startedAt: this.startedAt,
      uptimeS: this.uptimeS,
      revision: this.revision,
      version: this.version,
      source: this.source,
      sim: this.sim,
      telemetry: this.telemetry,
      mission: this.mission,
      link: this.link,
      safety: this.safety,
      recorder: this.recorder,
      events: this.events.slice(-80),
      limits: this.limits,
      config: {
        limits: this.limits,
        home: this.simHome,
      },
      ...(includeHistory
        ? { history: this.history.slice(-historyLimit) }
        : {}),
    };
  }
}
