import assert from "node:assert/strict";
import test from "node:test";
import {
  bearing,
  destination,
  haversine,
  isLatLon,
  pathLength,
  toLocal,
  fromLocal,
  wrap180,
  wrap360,
} from "../../shared/geo.js";
import {
  MISSION_LIMITS,
  missionStats,
  normalizeMission,
  validateMission,
} from "../../shared/mission.js";
import {
  makeAck,
  parseClientMessage,
  validateCommand,
} from "../../shared/protocol.js";
import {
  cardinal,
  formatCoord,
  formatDistance,
  formatDuration,
  formatHeading,
  navStateName,
  niceStep,
} from "../../shared/format.js";

const home = { lat: 47.397742, lon: 8.545594, altMsl: 488 };

test("geodesy: known distances and bearings", () => {
  const north = destination(home, 0, 100);
  const east = destination(home, 90, 100);
  assert.ok(Math.abs(haversine(home, north) - 100) < 0.6);
  assert.ok(Math.abs(haversine(home, east) - 100) < 0.6);
  assert.ok(Math.abs(wrap180(bearing(home, north))) < 0.5);
  assert.ok(Math.abs(bearing(home, east) - 90) < 0.5);

  const local = toLocal(home, north);
  assert.ok(Math.abs(local.north - 100) < 0.6);
  assert.ok(Math.abs(local.east) < 0.6);

  const roundTrip = fromLocal(home, { north: 120, east: -80 });
  const back = toLocal(home, roundTrip);
  assert.ok(Math.abs(back.north - 120) < 0.01);
  assert.ok(Math.abs(back.east + 80) < 0.01);
});

test("geodesy: angle helpers wrap correctly", () => {
  assert.equal(wrap360(-10), 350);
  assert.equal(wrap360(370), 10);
  assert.equal(wrap180(350), -10);
  assert.equal(wrap180(190), -170);
  assert.equal(pathLength([]), 0);
  assert.equal(isLatLon(91, 0), false);
  assert.equal(isLatLon(47, 8), true);
});

test("mission: normalization is defensive and re-indexes", () => {
  const mission = normalizeMission({
    id: "bad id with spaces",
    name: "  Ridge run  ",
    waypoints: [
      { lat: 47.4, lon: 8.5, altRel: "30", speed: "5", hold: "4" },
      { lat: 47.41, lon: 8.51 },
      null,
    ],
    fence: { maxRadius: 1 },
  });

  assert.match(mission.id, /^[a-zA-Z0-9_-]+$/);
  assert.equal(mission.name, "Ridge run");
  assert.equal(mission.waypoints.length, 3);
  assert.deepEqual(
    mission.waypoints.map((wp) => wp.seq),
    [0, 1, 2],
  );
  assert.equal(mission.waypoints[0].altRel, 30);
  assert.equal(mission.fence.maxRadius, MISSION_LIMITS.minFenceRadius);
  assert.ok(Number.isNaN(mission.waypoints[2].lat));
});

test("mission: a valid plan passes and reports statistics", () => {
  const mission = normalizeMission({
    ...home,
    home,
    waypoints: [
      { ...destination(home, 20, 100), altRel: 30 },
      { ...destination(home, 90, 120), altRel: 35, hold: 10 },
    ],
  });
  const verdict = validateMission(mission);
  assert.equal(verdict.valid, true);
  assert.equal(verdict.errors.length, 0);
  assert.equal(verdict.stats.count, 2);
  assert.ok(verdict.stats.distanceM > 120);
  assert.ok(verdict.stats.durationS >= 10);
  assert.equal(verdict.stats.maxAltRel, 35);
});

test("mission: altitude, geofence and empty problems are explained", () => {
  const empty = validateMission(normalizeMission({}));
  assert.equal(empty.valid, false);
  assert.equal(empty.errors[0].code, "empty");

  const outside = normalizeMission({
    home,
    fence: { enabled: true, maxRadius: 100, maxAltRel: 60 },
    waypoints: [{ ...destination(home, 90, 500), altRel: 200 }],
  });
  const verdict = validateMission(outside);
  assert.equal(verdict.valid, false);
  const codes = verdict.errors.map((error) => error.code);
  assert.ok(codes.includes("altitude-above-fence"));
  assert.ok(codes.includes("outside-geofence"));
  assert.ok(verdict.errors.every((error) => typeof error.path === "string"));
});

test("mission: warnings are advisory, not blocking", () => {
  const mission = normalizeMission({
    home,
    fence: { maxRadius: 400 },
    waypoints: [
      { ...destination(home, 0, 100), altRel: 30 },
      { ...destination(home, 0, 100.2), altRel: 30 },
    ],
  });
  const verdict = validateMission(mission);
  assert.equal(verdict.valid, true);
  assert.ok(verdict.warnings.some((item) => item.code === "duplicate-point"));
  assert.equal(missionStats(mission).count, 2);
});

test("protocol: commands are allowlisted and range checked", () => {
  assert.equal(validateCommand("arm").ok, true);
  assert.equal(validateCommand("self-destruct").ok, false);

  const takeoff = validateCommand("takeoff", { altRel: 20 }, { limits: { maxAltRel: 120 } });
  assert.equal(takeoff.ok, true);
  assert.equal(takeoff.params.altRel, 20);

  const tooHigh = validateCommand("takeoff", { altRel: 500 }, { limits: { maxAltRel: 120 } });
  assert.equal(tooHigh.ok, false);
  assert.equal(tooHigh.error.code, "altitude-range");

  const goto = validateCommand("goto", { lat: 47.4, lon: 8.5, altRel: 25 });
  assert.equal(goto.ok, true);

  const badGoto = validateCommand("goto", { lat: 999, lon: 0 });
  assert.equal(badGoto.ok, false);

  assert.equal(validateCommand("terminate", {}).ok, false);
  assert.equal(validateCommand("terminate", { confirm: "TERMINATE" }).ok, true);
  assert.equal(validateCommand("set_mode", { mode: "ACRO" }).ok, false);
});

test("protocol: client messages are parsed and validated", () => {
  const arm = parseClientMessage(JSON.stringify({ t: "cmd", id: "a1", action: "arm" }));
  assert.equal(arm.ok, true);
  assert.equal(arm.message.action, "arm");

  const badJson = parseClientMessage("{nope");
  assert.equal(badJson.ok, false);
  assert.equal(badJson.error.code, "invalid-json");

  const unknown = parseClientMessage(JSON.stringify({ t: "launch" }));
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error.code, "unknown-type");

  const save = parseClientMessage(
    JSON.stringify({ t: "mission.save", mission: { waypoints: [{ lat: 47, lon: 8, altRel: 20 }] } }),
  );
  assert.equal(save.ok, true);
  assert.equal(save.message.mission.waypoints.length, 1);
  assert.equal(typeof save.message.verdict.stats.distanceM, "number");

  const ack = makeAck("a1", { ok: false, error: { code: "x", message: "y" } });
  assert.equal(ack.ok, false);
  assert.equal(ack.id, "a1");
});

test("formatting: stable operator-facing strings", () => {
  assert.equal(formatDistance(820), "820 m");
  assert.equal(formatDistance(1240), "1.24 km");
  assert.equal(formatDuration(185), "3:05");
  assert.equal(formatDuration(3725), "1:02:05");
  assert.equal(formatHeading(-10), "350°");
  assert.equal(cardinal(0), "N");
  assert.equal(cardinal(135), "SE");
  assert.equal(navStateName(14), "OFFBOARD");
  assert.equal(navStateName(99), "UNKNOWN");
  assert.equal(niceStep(37), 50);
  assert.match(formatCoord(47.397742, 8.545594), /47\.397742° N/);
});
