import assert from "node:assert/strict";
import test from "node:test";
import { destination } from "../../shared/geo.js";
import {
  evaluateSafety,
  SAFETY_DEFAULTS,
} from "../../shared/safety.js";
import { healthyFrame, testHome } from "./helpers.js";

const home = testHome();
const mission = {
  home,
  fence: { enabled: true, maxRadius: 300, maxAltRel: 120 },
  waypoints: [],
};

function evaluate(overrides = {}, extra = {}) {
  return evaluateSafety({
    telemetry: healthyFrame({ home, ...overrides }),
    mission,
    limits: SAFETY_DEFAULTS,
    link: { state: "connected", lastAt: Date.now() },
    now: Date.now(),
    ...extra,
  });
}

test("safety: healthy flight is nominal with no actions", () => {
  const result = evaluate();
  assert.equal(result.level, "nominal");
  assert.deepEqual(result.alerts, []);
  assert.deepEqual(result.actions, []);
});

test("safety: no telemetry is informational, not an alarm", () => {
  const result = evaluateSafety({ telemetry: null });
  assert.equal(result.level, "nominal");
  assert.equal(result.alerts[0].code, "telemetry.waiting");
  assert.equal(result.alerts[0].severity, "info");
});

test("safety: critical battery commands RTL exactly once per rule", () => {
  const result = evaluate({
    battery: { voltage: 19.4, remaining: 0.09, current: 30, temperature: 40 },
  });
  assert.equal(result.level, "critical");
  assert.ok(result.alerts.some((alert) => alert.code === "battery.critical"));
  assert.deepEqual(result.actions, [
    { action: "rtl", code: "battery-critical", reason: "Battery critically low" },
  ]);
});

test("safety: low battery is a warning with an automatic return", () => {
  const result = evaluate({
    battery: { voltage: 21.2, remaining: 0.2, current: 24, temperature: 38 },
  });
  assert.equal(result.level, "warning");
  assert.ok(result.alerts.some((alert) => alert.code === "battery.low"));
  assert.equal(result.actions[0].code, "battery-low");
});

test("safety: geofence breach beyond the mission radius", () => {
  const far = destination(home, 90, 500);
  const result = evaluate({ lat: far.lat, lon: far.lon });
  assert.equal(result.level, "critical");
  assert.ok(result.alerts.some((alert) => alert.code === "geofence.breach"));
  assert.equal(result.actions[0].action, "rtl");
});

test("safety: altitude ceiling and speed envelope", () => {
  const high = evaluate({ altRel: 135 });
  assert.ok(high.alerts.some((alert) => alert.code === "altitude.ceiling"));
  assert.equal(high.level, "critical");

  const fast = evaluate({ groundSpeed: 31 });
  assert.ok(fast.alerts.some((alert) => alert.code === "speed.high"));
});

test("safety: stale link is critical and triggers return", () => {
  const now = Date.now();
  const result = evaluateSafety({
    telemetry: healthyFrame({ home }),
    mission,
    limits: SAFETY_DEFAULTS,
    link: { state: "connected", lastAt: now - 5000 },
    now,
  });
  assert.equal(result.level, "critical");
  assert.ok(result.alerts.some((alert) => alert.code === "link.lost"));
  assert.equal(result.actions[0].code, "link-lost");
});

test("safety: unhealthy estimator and GNSS degradation", () => {
  const result = evaluate({
    ekf: { ok: false, flags: 3 },
    gps: { fix: 1, satellites: 3, eph: 20 },
  });
  assert.equal(result.level, "critical");
  const codes = result.alerts.map((alert) => alert.code);
  assert.ok(codes.includes("ekf.unhealthy"));
  assert.ok(codes.includes("gps.no-fix"));
  assert.ok(codes.includes("gps.few-satellites-armed"));
});

test("safety: alerts are sorted by severity", () => {
  const result = evaluate({
    battery: { voltage: 19.2, remaining: 0.08, current: 32, temperature: 42 },
    altRel: 200,
    groundSpeed: 40,
  });
  assert.equal(result.alerts[0].severity, "critical");
  assert.equal(result.level, "critical");
});
