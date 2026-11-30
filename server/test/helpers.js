import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.js";

/** Create an isolated data directory for one test. */
export async function makeTempDir(prefix = "kestrel-test-") {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

/** Build a test configuration on an ephemeral port, simulator source, silent logs. */
export function testConfig(dataDir, overrides = {}) {
  return loadConfig({
    PORT: "0",
    HOST: "127.0.0.1",
    DATA_DIR: dataDir,
    PX4_SOURCE: "sim",
    LOG_LEVEL: "silent",
    ...overrides,
  });
}

export function testHome() {
  return { lat: 47.397742, lon: 8.545594, altMsl: 488 };
}

/** A fresh, perfectly healthy telemetry frame. */
export function healthyFrame(overrides = {}) {
  return {
    t: Date.now(),
    source: "sim",
    sim: true,
    armed: true,
    mode: "AUTO_MISSION",
    navState: 3,
    landed: false,
    failsafe: false,
    lat: 47.397742,
    lon: 8.545594,
    altMsl: 530,
    altRel: 42,
    altAgl: 42,
    vn: 3,
    ve: 0,
    vd: 0,
    groundSpeed: 3,
    airSpeed: 3,
    roll: 0.02,
    pitch: -0.04,
    yaw: 0.5,
    heading: 28,
    climbRate: 0,
    battery: { voltage: 24.2, remaining: 0.72, current: 18, temperature: 34 },
    gps: { fix: 5, satellites: 16, eph: 0.7 },
    ekf: { ok: true, flags: 0 },
    home: { lat: 47.397742, lon: 8.545594, altMsl: 488 },
    position: { x: 10, y: 20, z: -42 },
    mission: { active: true, currentSeq: 1, total: 3, state: "transit" },
    ...overrides,
  };
}

export function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Poll until `predicate` is truthy or the timeout expires. */
export async function waitFor(predicate, { timeoutMs = 4000, intervalMs = 25 } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await predicate();
    if (value) return value;
    await wait(intervalMs);
  }
  throw new Error("Timed out waiting for condition");
}
