/**
 * Physics-lite PX4 simulator.
 *
 * It is not a replacement for Gazebo: it models what the dashboard needs to be
 * exercised end-to-end - position control, takeoff/land/RTL, offboard waypoint
 * following, battery sag and drain, GNSS health and injectable faults - and it
 * is deterministic, so the safety logic and the UI can be tested in CI.
 *
 * Frames: NED internally (like PX4), latitudes/longitudes at the boundary.
 */

import {
  clamp,
  fromLocal,
  toDegrees,
  toLocal,
  wrap360,
} from "../../../shared/geo.js";
import { normalizeMission, validateMission } from "../../../shared/mission.js";

const G = 9.80665;
const MAX_HORIZONTAL_ACCEL = 6;
const MAX_VERTICAL_ACCEL = 5;
const BATTERY_CAPACITY_AH = 5.0;
const BATTERY_CELLS = 6;

const NAV_STATE = {
  ALTCTL: 1,
  POSCTL: 2,
  AUTO_MISSION: 3,
  AUTO_LOITER: 4,
  AUTO_RTL: 5,
  OFFBOARD: 14,
  STABILIZED: 15,
  AUTO_TAKEOFF: 17,
  AUTO_LAND: 18,
  TERMINATION: 13,
};

/** Small, fast deterministic PRNG so simulations are repeatable. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Simulator {
  /**
   * @param {{home: {lat: number, lon: number, altMsl: number},
   *          limits: object, seed?: number, logger?: object}} options
   */
  constructor({ home, limits, seed = 1337, logger = null }) {
    this.home = { ...home };
    this.limits = limits;
    this.seed = seed;
    this.logger = logger;
    this.random = mulberry32(seed);
    this.reset();
  }

  reset() {
    this.random = mulberry32(this.seed);
    this.time = 0;
    this.lastTickAt = null;

    this.armed = false;
    this.landed = true;
    this.failsafe = false;
    this.terminated = false;
    this.mode = "POSCTL";
    this.navState = NAV_STATE.POSCTL;

    this.pos = { n: 0, e: 0, d: 0 };
    this.vel = { n: 0, e: 0, d: 0 };
    this.accel = { n: 0, e: 0, d: 0 };
    this.roll = 0;
    this.pitch = 0;
    this.yaw = 0;
    this.yawTarget = 0;
    this.heading = 0;

    this.holdTarget = { n: 0, e: 0, alt: 0 };
    this.takeoffAlt = 15;
    this.takeoffPos = { n: 0, e: 0 };
    this.rtlAlt = 20;
    this.offboardTarget = null;

    this.mission = null;
    this.missionActive = false;
    this.missionState = "idle";
    this.missionIndex = 0;
    this.holdUntil = 0;

    this.soc = 0.98;
    this.voltage = 25.1;
    this.current = 0.6;
    this.flightTimeS = 0;
    this.landedAt = null;

    this.wind = { n: 0.8, e: -0.4 };
    this.gust = { n: 0, e: 0 };
    this.gpsDownUntil = 0;
    this.linkDownUntil = 0;
    this.gpsFix = 3;
    this.satellites = 15;
    this.eph = 0.7;
  }

  /** Load (or clear) the mission without starting it. */
  setMission(mission) {
    if (!mission) {
      this.mission = null;
      return;
    }
    this.mission = normalizeMission(mission);
  }

  isLinkDown(now = Date.now()) {
    return now < this.linkDownUntil;
  }

  inject(fault, now = Date.now()) {
    switch (fault) {
      case "gps_loss":
        this.gpsDownUntil = now + 20_000;
        break;
      case "link_loss":
        this.linkDownUntil = now + 8_000;
        break;
      case "wind_gust": {
        const angle = this.random() * Math.PI * 2;
        const strength = 4 + this.random() * 3;
        this.gust = {
          n: Math.cos(angle) * strength,
          e: Math.sin(angle) * strength,
        };
        break;
      }
      case "battery_drop":
        this.soc = 0.16;
        break;
      case "none":
        this.gpsDownUntil = 0;
        this.linkDownUntil = 0;
        this.gust = { n: 0, e: 0 };
        break;
      default:
        return { ok: false, error: { code: "unknown-fault", message: "Unknown fault." } };
    }
    return { ok: true, detail: `Injected fault: ${fault}.` };
  }

  #refuse(code, message) {
    return { ok: false, error: { code, message } };
  }

  #setMode(mode) {
    this.mode = mode;
    this.navState = NAV_STATE[mode] ?? NAV_STATE.POSCTL;
  }

  #captureHold() {
    this.holdTarget = {
      n: this.pos.n,
      e: this.pos.e,
      alt: Math.max(0, -this.pos.d),
    };
  }

  /**
   * Execute a validated command. Mirrors the PX4 arm/mode state machine closely
   * enough that the UI can rely on the same rejections as the real autopilot.
   */
  command(action, params = {}) {
    const now = Date.now();

    switch (action) {
      case "arm": {
        if (this.armed) return this.#refuse("already-armed", "The vehicle is already armed.");
        if (!this.landed) return this.#refuse("airborne", "Cannot arm while airborne.");
        if (this.soc <= 0) return this.#refuse("no-battery", "Battery is empty.");
        this.armed = true;
        this.terminated = false;
        this.failsafe = false;
        this.#captureHold();
        this.#setMode("POSCTL");
        return { ok: true, detail: "Armed in Position mode." };
      }

      case "disarm": {
        if (!this.armed) return this.#refuse("not-armed", "The vehicle is not armed.");
        if (!this.landed) {
          return this.#refuse("airborne", "Land before disarming.");
        }
        this.armed = false;
        this.#setMode("POSCTL");
        return { ok: true, detail: "Disarmed." };
      }

      case "takeoff": {
        if (!this.armed) return this.#refuse("not-armed", "Arm before takeoff.");
        if (!this.landed) return this.#refuse("airborne", "The vehicle is already airborne.");
        this.takeoffAlt = clamp(params.altRel ?? 15, 1, this.limits.maxAltRel);
        this.takeoffPos = { n: this.pos.n, e: this.pos.e };
        this.#setMode("AUTO_TAKEOFF");
        return { ok: true, detail: `Taking off to ${Math.round(this.takeoffAlt)} m.` };
      }

      case "land": {
        if (!this.armed) return this.#refuse("not-armed", "The vehicle is not armed.");
        this.missionActive = false;
        this.missionState = "idle";
        this.#setMode("AUTO_LAND");
        return { ok: true, detail: "Landing at the current position." };
      }

      case "rtl": {
        if (!this.armed) return this.#refuse("not-armed", "The vehicle is not armed.");
        if (this.landed) return this.#refuse("landed", "The vehicle is already on the ground.");
        this.missionActive = false;
        this.missionState = "idle";
        this.rtlAlt = Math.max(12, -this.pos.d);
        this.#setMode("AUTO_RTL");
        return { ok: true, detail: "Returning to home." };
      }

      case "hold": {
        if (!this.armed) return this.#refuse("not-armed", "The vehicle is not armed.");
        this.missionActive = false;
        this.missionState = "idle";
        this.#captureHold();
        this.#setMode("AUTO_LOITER");
        return { ok: true, detail: "Holding position." };
      }

      case "goto": {
        if (!this.armed) return this.#refuse("not-armed", "Arm before commanding a goto.");
        const local = toLocal(this.home, params);
        this.offboardTarget = {
          n: local.north,
          e: local.east,
          alt: clamp(params.altRel ?? 25, 1, this.limits.maxAltRel),
        };
        this.#setMode("OFFBOARD");
        return {
          ok: true,
          detail: `Flying to ${params.lat.toFixed(5)}, ${params.lon.toFixed(5)} at ${Math.round(params.altRel ?? 25)} m.`,
        };
      }

      case "set_mode": {
        if (params.mode === "AUTO_LOITER") {
          this.#captureHold();
          this.#setMode("AUTO_LOITER");
          return { ok: true, detail: "Loiter mode." };
        }
        if (params.mode === "OFFBOARD") {
          if (!this.armed) return this.#refuse("not-armed", "Arm before entering Offboard.");
          this.offboardTarget = this.offboardTarget ?? {
            n: this.pos.n,
            e: this.pos.e,
            alt: Math.max(2, -this.pos.d),
          };
          this.#setMode("OFFBOARD");
          return { ok: true, detail: "Offboard mode." };
        }
        if (params.mode === "POSCTL" || params.mode === "ALTCTL") {
          this.#captureHold();
          this.#setMode(params.mode);
          return { ok: true, detail: `${params.mode} mode.` };
        }
        return this.#refuse("unsupported-mode", "That mode is not available in the simulator.");
      }

      case "mission.start": {
        if (!this.armed) return this.#refuse("not-armed", "Arm before starting a mission.");
        if (params.mission) {
          const verdict = validateMission(params.mission);
          if (!verdict.valid) {
            return {
              ok: false,
              error: {
                code: "invalid-mission",
                message: "The mission is not flyable.",
                details: verdict.errors,
              },
            };
          }
          this.mission = normalizeMission(params.mission);
        }
        if (!this.mission?.waypoints.length) {
          return this.#refuse("no-mission", "No mission is loaded.");
        }
        this.missionActive = true;
        this.missionState = "transit";
        this.missionIndex = 0;
        this.holdUntil = 0;
        this.#setMode("AUTO_MISSION");
        return {
          ok: true,
          detail: `Mission started with ${this.mission.waypoints.length} waypoint(s).`,
        };
      }

      case "mission.pause": {
        if (!this.missionActive) return this.#refuse("no-mission", "No mission is running.");
        this.missionState = "paused";
        this.#captureHold();
        this.#setMode("AUTO_LOITER");
        return { ok: true, detail: "Mission paused, holding position." };
      }

      case "mission.resume": {
        if (!this.missionActive) return this.#refuse("no-mission", "No mission is running.");
        this.missionState = "transit";
        this.#setMode("AUTO_MISSION");
        return { ok: true, detail: "Mission resumed." };
      }

      case "mission.stop": {
        if (!this.missionActive) return this.#refuse("no-mission", "No mission is running.");
        this.missionActive = false;
        this.missionState = "idle";
        this.#captureHold();
        this.#setMode("AUTO_LOITER");
        return { ok: true, detail: "Mission stopped, holding position." };
      }

      case "terminate": {
        if (!this.armed) return this.#refuse("not-armed", "The vehicle is not armed.");
        this.armed = false;
        this.terminated = true;
        this.failsafe = true;
        this.missionActive = false;
        this.missionState = "idle";
        this.#setMode("TERMINATION");
        this.vel = { n: 0, e: 0, d: 2 };
        if (this.logger) this.logger.warn("Simulated flight termination");
        return { ok: true, detail: "Flight terminated: motors stopped." };
      }

      case "set_camera":
      case "set_gimbal":
      case "set_payload":
        return {
          ok: true,
          detail: `${action} accepted (simulated payload bus).`,
        };

      default:
        return this.#refuse("unsupported", `The simulator cannot execute "${action}".`);
    }
  }

  #advanceMission(now) {
    this.missionIndex += 1;
    this.missionState = "transit";
    this.holdUntil = 0;
    if (!this.mission || this.missionIndex >= this.mission.waypoints.length) {
      this.#finishMission(now);
    }
  }

  #finishMission() {
    this.missionActive = false;
    this.missionState = "done";
    this.#captureHold();
    this.#setMode("AUTO_LOITER");
  }

  #missionTarget(now) {
    const waypoints = this.mission?.waypoints ?? [];
    if (!waypoints.length || this.missionIndex >= waypoints.length) {
      this.#finishMission(now);
      return this.holdTarget;
    }
    const wp = waypoints[this.missionIndex];
    const local = toLocal(this.home, wp);
    const distance = Math.hypot(local.north - this.pos.n, local.east - this.pos.e);
    const altError = Math.abs(wp.altRel - -this.pos.d);

    if (this.missionState === "hold") {
      if (now >= this.holdUntil) {
        this.#advanceMission(now);
        return this.#missionTarget(now);
      }
      return { n: local.north, e: local.east, alt: wp.altRel, speed: 0 };
    }

    if (distance < Math.max(2.5, (wp.speed ?? 6) * 0.6) && altError < 1.2) {
      if (wp.action === "LAND") {
        this.missionActive = false;
        this.missionState = "idle";
        this.#setMode("AUTO_LAND");
        return { n: this.pos.n, e: this.pos.e, alt: 0, speed: 1.2 };
      }
      if (wp.hold > 0) {
        this.missionState = "hold";
        this.holdUntil = now + wp.hold * 1000;
        return { n: local.north, e: local.east, alt: wp.altRel, speed: 0 };
      }
      this.#advanceMission(now);
      return this.#missionTarget(now);
    }

    return {
      n: local.north,
      e: local.east,
      alt: wp.altRel,
      speed: clamp(wp.speed ?? 6, 1, this.limits.maxGroundSpeed),
    };
  }

  #targetForMode(now) {
    switch (this.mode) {
      case "AUTO_TAKEOFF":
        return { n: this.takeoffPos.n, e: this.takeoffPos.e, alt: this.takeoffAlt, speed: 0 };
      case "AUTO_LAND":
        return { n: this.pos.n, e: this.pos.e, alt: 0, speed: 1.2 };
      case "AUTO_RTL": {
        const distance = Math.hypot(this.pos.n, this.pos.e);
        const altRel = -this.pos.d;
        if (distance > 3 || altRel > 1.0) {
          return {
            n: 0,
            e: 0,
            alt: distance > 3 ? Math.max(this.rtlAlt, altRel) : 0,
            speed: distance > 3 ? 10 : 1.2,
          };
        }
        return { n: 0, e: 0, alt: 0, speed: 1.2 };
      }
      case "AUTO_MISSION":
        return this.#missionTarget(now);
      case "AUTO_LOITER":
      case "POSCTL":
      case "ALTCTL":
        return this.holdTarget;
      case "OFFBOARD":
        return this.offboardTarget ?? this.holdTarget;
      default:
        return null;
    }
  }

  /**
   * Advance the simulation. `now` is injectable so tests can run at 50x real time.
   */
  tick(now = Date.now()) {
    if (this.lastTickAt === null) {
      this.lastTickAt = now;
      return;
    }
    const dt = clamp((now - this.lastTickAt) / 1000, 0.001, 0.2);
    this.lastTickAt = now;
    this.time += dt;

    const altRel = -this.pos.d;
    if (now > this.gpsDownUntil) {
      this.gpsFix = 3;
      this.satellites = 14 + Math.round(this.random() * 3);
      this.eph = 0.6 + this.random() * 0.35;
    }
    if (now > this.linkDownUntil) this.linkDownUntil = 0;

    if (this.terminated) {
      if (altRel > 0.02) {
        this.vel.d = Math.min(this.vel.d + G * dt, 14);
        this.vel.n *= 1 - Math.min(1, dt * 1.5);
        this.vel.e *= 1 - Math.min(1, dt * 1.5);
        this.pos.n += this.vel.n * dt;
        this.pos.e += this.vel.e * dt;
        this.pos.d += this.vel.d * dt;
      } else {
        this.pos.d = 0;
        this.vel = { n: 0, e: 0, d: 0 };
        this.landed = true;
      }
      this.#updateBattery(dt, 0);
      this.#updateAttitude(0, 0, dt);
      return;
    }

    const target = this.armed ? this.#targetForMode(now) : null;
    let desiredN = 0;
    let desiredE = 0;
    let desiredD = 0;

    if (target) {
      const dn = target.n - this.pos.n;
      const de = target.e - this.pos.e;
      const distance = Math.hypot(dn, de);
      const maxSpeed = target.speed ?? 6;
      const wantedSpeed = Math.min(maxSpeed, distance * 0.9);
      if (distance > 0.02 && wantedSpeed > 0.01) {
        desiredN = (dn / distance) * wantedSpeed;
        desiredE = (de / distance) * wantedSpeed;
      }
      const altError = target.alt - altRel;
      desiredD = -clamp(altError * 0.9, -2.5, 3.2);
      if (Math.abs(altError) < 0.15) desiredD = 0;

      if (distance > 4 && maxSpeed > 0.5) {
        const direction = Math.atan2(de, dn);
        this.yawTarget = direction;
      }
    } else if (this.armed) {
      desiredN = this.vel.n * 0.9;
      desiredE = this.vel.e * 0.9;
    }

    const ax = clamp(
      (desiredN - this.vel.n) * 2.4 + this.gust.n,
      -MAX_HORIZONTAL_ACCEL,
      MAX_HORIZONTAL_ACCEL,
    );
    const ay = clamp(
      (desiredE - this.vel.e) * 2.4 + this.gust.e,
      -MAX_HORIZONTAL_ACCEL,
      MAX_HORIZONTAL_ACCEL,
    );
    const az = clamp(
      (desiredD - this.vel.d) * 2.0,
      -MAX_VERTICAL_ACCEL,
      MAX_VERTICAL_ACCEL,
    );

    this.accel = { n: ax, e: ay, d: az };

    if (this.armed) {
      this.vel.n += (ax + this.wind.n) * dt;
      this.vel.e += (ay + this.wind.e) * dt;
      this.vel.d += az * dt;
    } else {
      const damping = Math.max(0, 1 - dt * 7);
      this.vel.n *= damping;
      this.vel.e *= damping;
      this.vel.d *= damping;
    }

    this.pos.n += this.vel.n * dt;
    this.pos.e += this.vel.e * dt;
    this.pos.d += this.vel.d * dt;

    if (this.pos.d >= 0) {
      this.pos.d = 0;
      if (this.vel.d > 0) this.vel.d = 0;
      this.vel.n *= 1 - Math.min(1, dt * 6);
      this.vel.e *= 1 - Math.min(1, dt * 6);
    }

    const newAlt = -this.pos.d;
    if (newAlt > 0.3) {
      this.landed = false;
      this.landedAt = null;
    } else if (this.armed && this.vel.d >= -0.05) {
      const touchingDown =
        this.mode === "AUTO_LAND" ||
        this.mode === "AUTO_RTL" ||
        this.mode === "AUTO_TAKEOFF";
      if (touchingDown && newAlt < 0.12) {
        this.landed = true;
        this.pos.d = 0;
        this.landedAt = this.landedAt ?? now;
        if (
          (this.mode === "AUTO_LAND" || this.mode === "AUTO_RTL") &&
          now - this.landedAt > 1500 &&
          this.landed
        ) {
          this.armed = false;
          this.#setMode("POSCTL");
          this.takeoffAlt = 0;
        }
      }
    }

    if (this.mode === "AUTO_TAKEOFF" && newAlt >= this.takeoffAlt - 0.4) {
      this.#captureHold();
      this.#setMode("AUTO_LOITER");
    }

    if (this.armed) this.flightTimeS += dt;

    this.gust.n *= Math.exp(-dt / 5);
    this.gust.e *= Math.exp(-dt / 5);

    this.#updateBattery(dt, az);
    this.#updateAttitude(ax, ay, dt);
    this.#updateYaw(dt);
  }

  #updateBattery(dt, az) {
    const load = clamp(1 + Math.abs(az) / G, 0.35, 2.4);
    this.current = this.armed ? 4.5 + 19 * load ** 1.7 : 0.6;
    this.soc = clamp(this.soc - (this.current * dt) / 3600 / BATTERY_CAPACITY_AH, 0, 1);
    const cellVoltage = 3.35 + 0.85 * Math.sqrt(this.soc);
    this.voltage = BATTERY_CELLS * cellVoltage - this.current * 0.015;
    if (this.soc <= 0 && this.armed) {
      this.armed = false;
      this.terminated = false;
      this.#setMode("AUTO_LAND");
    }
  }

  #updateAttitude(ax, ay, dt) {
    const desiredRoll = clamp(Math.atan2(ay, G), -0.55, 0.55);
    const desiredPitch = clamp(-Math.atan2(ax, G), -0.55, 0.55);
    const k = Math.min(1, dt * 5);
    this.roll += (desiredRoll - this.roll) * k;
    this.pitch += (desiredPitch - this.pitch) * k;
    const wobble = Math.sin(this.time * 2.1) * 0.006;
    this.roll += wobble * dt * 10;
    this.pitch += wobble * dt * 8;
  }

  #updateYaw(dt) {
    let delta = (this.yawTarget - this.yaw) % (Math.PI * 2);
    if (delta > Math.PI) delta -= Math.PI * 2;
    if (delta < -Math.PI) delta += Math.PI * 2;
    const rate = 1.4;
    const step = clamp(delta, -rate * dt, rate * dt);
    this.yaw += step;
    if (this.yaw > Math.PI) this.yaw -= Math.PI * 2;
    if (this.yaw < -Math.PI) this.yaw += Math.PI * 2;
    this.heading = wrap360(toDegrees(this.yaw));
  }

  /** Current telemetry frame in the Kestrel wire format. */
  frame(now = Date.now()) {
    const altRel = Math.max(0, -this.pos.d);
    const point = fromLocal(this.home, { north: this.pos.n, east: this.pos.e });
    const gpsDown = now < this.gpsDownUntil;
    const noiseScale = gpsDown ? 12 : 1.2;
    const drift = Math.sin(this.time * 0.7) * 1.4e-6 * noiseScale;
    const driftLon = Math.cos(this.time * 0.53) * 1.4e-6 * noiseScale;
    const verticalNoise = Math.sin(this.time * 1.9) * 0.06 * noiseScale;
    const groundspeed = Math.hypot(this.vel.n, this.vel.e);
    const windSpeed = Math.hypot(this.wind.n + this.gust.n, this.wind.e + this.gust.e);
    const currentSeq = this.missionActive ? this.missionIndex : -1;

    return {
      t: now,
      source: "sim",
      sim: true,
      armed: this.armed,
      mode: this.mode,
      navState: this.navState,
      landed: this.landed,
      failsafe: this.failsafe,
      lat: point.lat + drift,
      lon: point.lon + driftLon,
      altMsl: this.home.altMsl + altRel + verticalNoise,
      altRel: Math.max(0, altRel + verticalNoise),
      altAgl: Math.max(0, altRel + verticalNoise),
      vn: this.vel.n,
      ve: this.vel.e,
      vd: this.vel.d,
      groundSpeed: groundspeed,
      airSpeed: Math.max(0, groundspeed - windSpeed * 0.25),
      roll: this.roll,
      pitch: this.pitch,
      yaw: this.yaw,
      heading: this.heading,
      climbRate: -this.vel.d,
      battery: {
        voltage: this.voltage,
        remaining: this.soc,
        current: this.current,
        temperature: 28 + this.current * 0.25,
      },
      gps: {
        fix: gpsDown ? 0 : this.gpsFix,
        satellites: gpsDown ? 3 : this.satellites,
        eph: gpsDown ? 99 : this.eph,
      },
      ekf: { ok: true, flags: 0 },
      home: { ...this.home },
      position: { x: this.pos.n, y: this.pos.e, z: this.pos.d },
      flightTimeS: this.flightTimeS,
      mission: {
        active: this.missionActive,
        currentSeq,
        total: this.mission?.waypoints.length ?? 0,
        state: this.missionState,
      },
      wind: { north: this.wind.n + this.gust.n, east: this.wind.e + this.gust.e },
    };
  }
}

export { NAV_STATE };
