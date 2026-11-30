/**
 * Simulation scenario runner.
 *
 * A scenario is a deterministic timeline of faults applied to simulator-backed
 * vehicles, used for training, demos and CI chaos tests. Example:
 * {
 *   "name": "gps-and-link",
 *   "durationS": 60,
 *   "steps": [
 *     { "atS": 5,  "vehicle": "default", "fault": "gps_loss" },
 *     { "atS": 20, "vehicle": "default", "fault": "link_loss" },
 *     { "atS": 40, "vehicle": "default", "fault": "none" }
 *   ]
 * }
 */

export function validateScenario(input) {
  const errors = [];
  if (!input || typeof input !== "object") return { valid: false, errors: [{ code: "invalid", message: "Scenario must be an object." }] };
  if (!Array.isArray(input.steps)) errors.push({ code: "steps", message: "Scenario.steps must be an array." });
  const allowed = new Set(["gps_loss", "link_loss", "wind_gust", "battery_drop", "none"]);
  (input.steps ?? []).forEach((step, index) => {
    if (!Number.isFinite(step.atS) || step.atS < 0) {
      errors.push({ code: `steps[${index}].atS`, message: "Step time must be a non-negative number." });
    }
    if (!allowed.has(step.fault)) {
      errors.push({ code: `steps[${index}].fault`, message: `Unknown fault "${step.fault}".` });
    }
  });
  return { valid: errors.length === 0, errors };
}

export class ScenarioRunner {
  constructor({ fleet, logger }) {
    this.fleet = fleet;
    this.logger = logger;
    this.timers = [];
    this.active = null;
  }

  /** Load and start a scenario. `now` is injectable for tests. */
  start(scenario, { now = Date.now() } = {}) {
    const verdict = validateScenario(scenario);
    if (!verdict.valid) return { ok: false, error: { code: "invalid-scenario", message: "Scenario is invalid.", details: verdict.errors } };
    this.stop();
    this.active = { name: scenario.name ?? "scenario", startedAt: now, durationS: scenario.durationS ?? 0 };
    for (const step of scenario.steps) {
      const delay = Math.max(0, step.atS * 1000 - (Date.now() - now));
      const timer = setTimeout(() => {
        this.fleet.dispatch(step.vehicle ?? "default", "sim.inject", { fault: step.fault }, { origin: "scenario" }).catch?.(() => {});
        this.logger?.info("Scenario step", { scenario: this.active?.name, atS: step.atS, fault: step.fault });
      }, delay);
      this.timers.push(timer);
    }
    return { ok: true, scenario: this.active };
  }

  stop() {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
    this.active = null;
  }
}