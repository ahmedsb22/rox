/**
 * Fleet manager: multiple vehicles under one hub.
 *
 * Each vehicle owns an independent StateHub, an optional simulator and its own
 * SafetyGuard, so one aircraft's telemetry, alerts and automation never leak
 * into another's. The primary application registers itself as the "default"
 * vehicle (real link or its own simulator); additional simulator vehicles can be
 * added at runtime for fleet training and multi-drone demos.
 *
 * Backward compatible: with a single "default" vehicle the behaviour matches the
 * single-vehicle hub exactly.
 */

import { StateHub } from "../../server/src/state/hub.js";
import { Simulator } from "../../server/src/sim/simulator.js";
import { SafetyGuard } from "../../server/src/safety/guard.js";

class VehicleRuntime {
  constructor({ id, label, source, limits, simHome, seed, logger, onAction }) {
    this.id = id;
    this.label = label;
    this.source = source;
    this.sim = source === "sim" ? new Simulator({ home: simHome, limits, seed, logger }) : null;
    this.hub = new StateHub({ limits, source, sim: source === "sim", simHome });
    this.guard = new SafetyGuard({
      limits,
      logger,
      onAction: (action) => onAction(this, action),
    });
    this.timer = null;
  }

  start(getNow) {
    if (this.sim) {
      const tickMs = 20;
      this.timer = setInterval(() => {
        const now = getNow();
        this.sim.tick(now);
        this.hub.setTelemetry({ ...this.sim.frame(now), source: "sim", sim: true });
        this.#evaluate(now);
      }, tickMs);
      this.timer.unref?.();
    }
    return this;
  }

  #evaluate(now) {
    const result = this.guard.evaluate({ telemetry: this.hub.telemetry, mission: this.hub.mission, link: this.hub.link, now });
    this.hub.setSafety({ level: result.level, alerts: result.alerts });
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  snapshot() {
    return { id: this.id, label: this.label, source: this.source, ...this.hub.snapshot() };
  }
}

export class FleetManager {
  constructor({ limits, simHome, version, logger, onAction }) {
    this.limits = limits;
    this.simHome = simHome;
    this.version = version;
    this.logger = logger;
    this.onAction = onAction ?? (() => {});
    this.vehicles = new Map();
    this.external = new Map();
    this.seed = 1337;
  }

  /** Register the primary application as an externally-driven vehicle. */
  registerExternal(id, { label, source, hub, dispatch }) {
    this.external.set(id, { label, source, hub, dispatch });
    return this;
  }

  addSimulator(id, label = id) {
    this.seed += 1;
    const runtime = new VehicleRuntime({
      id,
      label,
      source: "sim",
      limits: this.limits,
      simHome: this.simHome,
      seed: this.seed,
      logger: this.logger,
      onAction: (vehicle, action) => this.#dispatchSim(vehicle, action),
    });
    this.vehicles.set(id, runtime);
    runtime.start(() => Date.now());
    return runtime;
  }

  remove(id) {
    const runtime = this.vehicles.get(id);
    if (runtime) {
      runtime.stop();
      this.vehicles.delete(id);
      return true;
    }
    return false;
  }

  #dispatchSim(vehicle, action) {
    const result = vehicle.sim.command(action, {});
    if (result.ok) vehicle.hub.setTelemetry({ ...vehicle.sim.frame(Date.now()), source: "sim", sim: true });
    return result;
  }

  list() {
    const items = [];
    for (const [id, ext] of this.external) {
      items.push({ id, label: ext.label, source: ext.source, online: true });
    }
    for (const [id, runtime] of this.vehicles) {
      items.push({ id, label: runtime.label, source: runtime.source, online: true });
    }
    return items;
  }

  snapshot(id = "default") {
    const ext = this.external.get(id);
    if (ext) return { id, label: ext.label, source: ext.source, ...ext.hub.snapshot() };
    const runtime = this.vehicles.get(id);
    if (runtime) return runtime.snapshot();
    return null;
  }

  async dispatch(id, action, params = {}, meta = {}) {
    const ext = this.external.get(id);
    if (ext) return ext.dispatch(action, params, meta);
    const runtime = this.vehicles.get(id);
    if (runtime && runtime.sim) {
      if (action === "sim.inject") {
        const result = runtime.sim.inject(params.fault);
        runtime.hub.recordEvent("warning", "sim.fault", `Fault injected: ${params.fault}`, "Scenario/simulator only.");
        return result;
      }
      if (action === "mission.start" && params.mission) {
        runtime.sim.setMission(params.mission);
        runtime.hub.setMission(params.mission);
      }
      const result = runtime.sim.command(action, params);
      if (result.ok) {
        runtime.hub.setTelemetry({ ...runtime.sim.frame(Date.now()), source: "sim", sim: true });
        runtime.hub.recordEvent("info", `cmd.${action}`, "Command accepted", result.detail ?? "");
      }
      return result;
    }
    return { ok: false, error: { code: "not-found", message: `Unknown vehicle "${id}".` } };
  }

  stopAll() {
    for (const runtime of this.vehicles.values()) runtime.stop();
  }
}