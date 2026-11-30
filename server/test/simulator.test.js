import assert from "node:assert/strict";
import test from "node:test";
import { destination } from "../../shared/geo.js";
import { normalizeMission } from "../../shared/mission.js";
import { Simulator } from "../src/sim/simulator.js";
import { testHome } from "./helpers.js";

const limits = { maxAltRel: 120, maxGroundSpeed: 25 };

function makeSimulator() {
  return new Simulator({ home: testHome(), limits, seed: 7 });
}

/** Advance the physics at 50 Hz starting from real wall-clock time. */
function advance(sim, seconds, start = Date.now()) {
  let now = start;
  const steps = Math.round(seconds * 50);
  for (let i = 0; i < steps; i += 1) {
    now += 20;
    sim.tick(now);
  }
  return now;
}

function testMission() {
  const home = testHome();
  return normalizeMission({
    home,
    fence: { enabled: true, maxRadius: 300, maxAltRel: 120 },
    defaults: { altRel: 20, speed: 6 },
    waypoints: [
      { ...destination(home, 0, 40), altRel: 20, speed: 6 },
      { ...destination(home, 90, 45), altRel: 24, speed: 6, hold: 2 },
      { ...destination(home, 180, 30), altRel: 18, speed: 6 },
    ],
  });
}

test("simulator: takeoff, climb and loiter", () => {
  const sim = makeSimulator();
  assert.equal(sim.command("takeoff", { altRel: 20 }).ok, false, "cannot take off unarmed");
  assert.equal(sim.command("arm").ok, true);

  const start = Date.now();
  assert.equal(sim.command("takeoff", { altRel: 20 }).ok, true);
  advance(sim, 12, start);

  assert.ok(sim.armed);
  assert.equal(sim.landed, false);
  assert.ok(sim.frame(start + 12_000).altRel > 15);
  assert.equal(sim.mode, "AUTO_LOITER");
});

test("simulator: refuses to disarm in flight", () => {
  const sim = makeSimulator();
  sim.command("arm");
  sim.command("takeoff", { altRel: 15 });
  advance(sim, 8);
  const result = sim.command("disarm");
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "airborne");
});

test("simulator: flies a waypoint mission to completion", () => {
  const sim = makeSimulator();
  sim.command("arm");
  const start = Date.now();
  const mission = testMission();
  const result = sim.command("mission.start", { mission });
  assert.equal(result.ok, true, JSON.stringify(result));

  advance(sim, 90, start);
  assert.equal(sim.missionActive, false);
  assert.equal(sim.missionState, "done");
  assert.ok(sim.frame(start + 90_000).altRel > 2);

  const last = mission.waypoints.at(-1);
  const error = Math.hypot(
    sim.pos.n - (last.lat - testHome().lat) * 111320,
    sim.pos.e - (last.lon - testHome().lon) * 111320 * Math.cos((testHome().lat * Math.PI) / 180),
  );
  assert.ok(error < 12, `expected to be near the last waypoint, off by ${error.toFixed(1)} m`);
});

test("simulator: rejects an unflyable mission", () => {
  const sim = makeSimulator();
  sim.command("arm");
  const mission = testMission();
  mission.waypoints[0].altRel = 900;
  const result = sim.command("mission.start", { mission });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "invalid-mission");
});

test("simulator: RTL returns home and lands", () => {
  const sim = makeSimulator();
  sim.command("arm");
  const start = Date.now();
  sim.command("takeoff", { altRel: 25 });
  advance(sim, 14, start);
  sim.command("goto", {
    ...destination(sim.home, 90, 120),
    altRel: 25,
  });
  advance(sim, 30, start + 14_000);

  assert.ok(Math.hypot(sim.pos.n, sim.pos.e) > 80, "should have flown away from home");
  assert.equal(sim.command("rtl").ok, true);
  advance(sim, 60, start + 44_000);

  assert.ok(Math.hypot(sim.pos.n, sim.pos.e) < 6, "should be back at home");
  assert.equal(sim.landed, true);
  assert.ok(sim.frame(start + 104_000).altRel < 0.5);
});

test("simulator: fault injection is observable in telemetry", () => {
  const sim = makeSimulator();
  const now = Date.now();
  sim.inject("battery_drop", now);
  assert.ok(sim.frame(now).battery.remaining < 0.2);

  sim.inject("gps_loss", now);
  const frame = sim.frame(now + 1000);
  assert.equal(frame.gps.fix, 0);
  assert.ok(frame.gps.eph > 50);

  sim.inject("link_loss", now);
  assert.equal(sim.isLinkDown(now + 1000), true);
  assert.equal(sim.isLinkDown(now + 9000), false);

  sim.inject("none", now);
  assert.equal(sim.frame(now + 1000).gps.fix, 3);
  assert.equal(sim.isLinkDown(now + 1000), false);
});

test("simulator: is deterministic for a fixed seed and clock", () => {
  const run = () => {
    const sim = makeSimulator();
    sim.command("arm");
    let now = 1_700_000_000_000;
    sim.tick(now);
    sim.command("takeoff", { altRel: 15 });
    for (let i = 0; i < 500; i += 1) {
      now += 20;
      sim.tick(now);
    }
    return sim.frame(now);
  };
  const a = run();
  const b = run();
  assert.equal(a.lat, b.lat);
  assert.equal(a.altRel, b.altRel);
  assert.equal(a.heading, b.heading);
});
