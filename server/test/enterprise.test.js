import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  encode,
  encodeHeartbeat,
  encodeCommandLong,
  encodeMission,
  encodeSetGpsGlobalOrigin,
  parse,
  crcX25,
  MAV_CMD_COMPONENT_ARM_DISARM,
} from "../../shared/mavlink.js";
import { hashPassword, verifyPassword } from "../../enterprise/auth/passwords.js";
import { issueToken, verifyToken } from "../../enterprise/auth/tokens.js";
import { authorize, canPerformAction, satisfies } from "../../enterprise/auth/rbac.js";
import { AuditLog } from "../../enterprise/audit/audit.js";
import { FleetManager } from "../../enterprise/fleet/fleet.js";
import { ScenarioRunner, validateScenario } from "../../enterprise/scenarios/scenarios.js";
import { MockProvider, EnvironmentService } from "../../enterprise/providers/index.js";
import { Metrics } from "../../enterprise/obs/metrics.js";

const HOME = { lat: 47.397742, lon: 8.545594, altMsl: 488 };
const LIMITS = { maxAltRel: 120, maxGroundSpeed: 25, geofenceRadiusM: 300, lowBatteryPct: 25, criticalBatteryPct: 12, minSatellites: 6, linkWarnMs: 1500, linkLostMs: 3000 };

test("mavlink: heartbeat round-trips through the v2 codec", () => {
  const frame = encodeHeartbeat({ type: 2, autopilot: 12 });
  const { messages, rest } = parse(frame);
  assert.equal(rest.length, 0);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].name, "HEARTBEAT");
  assert.equal(messages[0].fields.type, 2);
  assert.equal(messages[0].fields.autopilot, 12);
});

test("mavlink: command_long and mission upload encode and parse", () => {
  const cmd = encodeCommandLong(MAV_CMD_COMPONENT_ARM_DISARM, { param1: 1 });
  const parsedCmd = parse(cmd).messages[0];
  assert.equal(parsedCmd.name, "COMMAND_LONG");
  assert.equal(parsedCmd.fields.command, MAV_CMD_COMPONENT_ARM_DISARM);
  assert.equal(parsedCmd.fields.param1, 1);

  const frames = encodeMission([
    { lat: 47.1, lon: 8.1, altRel: 30 },
    { lat: 47.2, lon: 8.2, altRel: 35, action: "LAND" },
  ]);
  const joined = Buffer.concat(frames);
  const parsed = parse(joined).messages;
  assert.equal(parsed[0].name, "MISSION_COUNT");
  assert.equal(parsed[0].fields.count, 2);
  assert.equal(parsed[1].name, "MISSION_ITEM_INT");
  assert.equal(parsed[1].fields.x, Math.round(47.1 * 1e7));
});

test("mavlink: set global origin encodes target system", () => {
  const frame = encodeSetGpsGlobalOrigin(47.0, 8.0, 500, { targetSystem: 3 });
  const parsed = parse(frame).messages[0];
  assert.equal(parsed.name, "SET_GPS_GLOBAL_ORIGIN");
  assert.equal(parsed.fields.target_system, 3);
});

test("mavlink: crc is stable and parse tolerates leading noise", () => {
  assert.equal(crcX25(Buffer.from([0xf1, 0x01])), crcX25(Buffer.from([0xf1, 0x01])));
  const frame = encode("HEARTBEAT", { type: 2 });
  const noisy = Buffer.concat([Buffer.from([0x00, 0xff]), frame]);
  assert.equal(parse(noisy).messages.length, 1);
});

test("auth: passwords hash and verify", async () => {
  const hash = await hashPassword("correct horse battery");
  assert.ok(hash.startsWith("scrypt$"));
  assert.equal(await verifyPassword("correct horse battery", hash), true);
  assert.equal(await verifyPassword("wrong", hash), false);
});

test("auth: JWT issue/verify and expiry", () => {
  const secret = "a".repeat(32);
  const token = issueToken({ sub: "u-1", role: "admin" }, { secret, ttlSeconds: 60 });
  const claims = verifyToken(token, { secret });
  assert.equal(claims.sub, "u-1");
  assert.equal(claims.role, "admin");
  assert.equal(verifyToken(token, { secret: "b".repeat(32) }), null);

  const expired = issueToken({ sub: "u-1", role: "admin" }, { secret, ttlSeconds: 0 });
  assert.equal(verifyToken(expired, { secret, clock: Date.now() + 5000 }), null);
});

test("rbac: role hierarchy and action gating", () => {
  assert.equal(satisfies("admin", "operator"), true);
  assert.equal(satisfies("viewer", "operator"), false);
  assert.equal(authorize("viewer", "state.read"), true);
  assert.equal(authorize("viewer", "command.fly"), false);
  assert.equal(canPerformAction("operator", "arm"), true);
  assert.equal(canPerformAction("viewer", "terminate"), false);
});

test("audit: records and queries entries", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kestrel-audit-"));
  const log = new AuditLog({ dir });
  await log.init();
  log.record({ actor: "u-1", action: "auth.login", result: "success" });
  log.record({ actor: "u-2", action: "command.arm", target: "default" });
  const entries = log.query({ limit: 10 });
  assert.equal(entries.length, 2);
  assert.equal(entries[0].action, "command.arm");
  await log.close();
  await fs.rm(dir, { recursive: true, force: true });
});

test("fleet: multiple simulator vehicles are isolated", async () => {
  const fleet = new FleetManager({ limits: LIMITS, simHome: HOME, version: "1.0.0", onAction: () => {} });
  fleet.addSimulator("alpha");
  fleet.addSimulator("bravo");
  assert.equal(fleet.list().length, 2);

  const arm = await fleet.dispatch("alpha", "arm", {});
  assert.equal(arm.ok, true);
  await new Promise((resolve) => setTimeout(resolve, 60));
  const alpha = fleet.snapshot("alpha");
  const bravo = fleet.snapshot("bravo");
  assert.equal(alpha.telemetry.armed, true);
  assert.equal(bravo.telemetry.armed, false);
  fleet.stopAll();
});

test("scenarios: validate and run a fault timeline", async () => {
  assert.equal(validateScenario({ steps: [{ atS: 1, fault: "gps_loss" }] }).valid, true);
  assert.equal(validateScenario({ steps: [{ atS: 1, fault: "meteor" }] }).valid, false);

  const fleet = new FleetManager({ limits: LIMITS, simHome: HOME, version: "1.0.0", onAction: () => {} });
  fleet.addSimulator("default");
  const runner = new ScenarioRunner({ fleet });
  const result = runner.start({ name: "t", steps: [{ atS: 0, vehicle: "default", fault: "battery_drop" }] });
  assert.equal(result.ok, true);
  runner.stop();
  fleet.stopAll();
});

test("providers: mock environment aggregates weather, traffic and airspace", async () => {
  const env = new EnvironmentService({ providers: [new MockProvider()] });
  const snapshot = await env.snapshot();
  assert.equal(snapshot.weather.source, "mock");
  assert.ok(Array.isArray(snapshot.traffic.aircraft));
  assert.equal(snapshot.airspace.source, "mock");
});

test("metrics: renders Prometheus text with counters and gauges", () => {
  const metrics = new Metrics();
  metrics.inc("kestrel_commands_total", 1, { action: "arm" });
  metrics.set("kestrel_clients", 3);
  const text = metrics.render();
  assert.match(text, /kestrel_commands_total\{action="arm"\} 1/);
  assert.match(text, /kestrel_clients 3/);
  assert.match(text, /kestrel_uptime_seconds/);
});