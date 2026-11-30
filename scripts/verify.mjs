#!/usr/bin/env node
/**
 * One-command verification: unit tests, TypeScript, production build, shell
 * syntax, optional gateway unit tests, then a real hub boot with REST, static
 * hosting and a WebSocket snapshot.
 *
 * Exits non-zero if any required check fails. Python is optional on hosts that
 * do not have ROS 2 installed; the gateway tests are skipped there and the
 * skip is reported explicitly.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const isWindows = process.platform === "win32";
const npm = isWindows ? "npm.cmd" : "npm";
const failures = [];
const skipped = [];

function run(label, command, args = [], options = {}) {
  console.log(`\n\u001b[1;36m==> ${label}\u001b[0m`);
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    ...options,
  });
  if (result.error) {
    console.error(`${label} could not start: ${result.error.message}`);
    failures.push(label);
    return false;
  }
  if (result.status !== 0) {
    console.error(`${label} failed (exit ${result.status}).`);
    failures.push(label);
    return false;
  }
  console.log(`${label}: ok`);
  return true;
}

function commandExists(command) {
  const probe = spawnSync(command, ["--version"], { stdio: "ignore" });
  return !probe.error && probe.status === 0;
}

// ---------------------------------------------------------------------------
// Static checks
// ---------------------------------------------------------------------------
run("Hub unit tests", npm, ["test"], { shell: isWindows });
run("Web typecheck", npm, ["run", "typecheck"], { shell: isWindows });
const built = run("Web production build", npm, ["run", "build"], { shell: isWindows });

const shellScripts = [];
for (const dir of ["infra/setup", "infra/run"]) {
  const absolute = path.join(root, dir);
  if (!existsSync(absolute)) continue;
  for (const file of readdirSync(absolute)) {
    if (file.endsWith(".sh")) shellScripts.push(path.join(dir, file));
  }
}
if (shellScripts.length > 0 && commandExists("bash")) {
  run("Shell syntax", "bash", ["-n", ...shellScripts]);
} else if (shellScripts.length > 0) {
  skipped.push("Shell syntax (bash not available)");
}

const python = commandExists("python3")
  ? "python3"
  : commandExists("python")
    ? "python"
    : null;
if (python) {
  run("Gateway logic tests", python, ["-m", "unittest", "discover", "-s", "test", "-v"], {
    cwd: path.join(root, "ros2_ws", "src", "drone_gateway"),
  });
} else {
  skipped.push("Gateway logic tests (Python not installed)");
}

// ---------------------------------------------------------------------------
// Live hub smoke test
// ---------------------------------------------------------------------------
const port = process.env.VERIFY_PORT || "8091";
const base = `http://127.0.0.1:${port}`;
const dataDir = path.join(root, ".data", "verify");
let child = null;
let output = "";

async function waitForHealth(timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`hub exited early (code ${child.exitCode})\n${output}`);
    }
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) return await response.json();
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`hub was not healthy within ${timeoutMs} ms\n${output}`);
}

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

async function checkWebSocket() {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const timer = setTimeout(() => {
      socket.terminate();
      reject(new Error("WebSocket snapshot timed out"));
    }, 6000);
    socket.on("message", (raw) => {
      try {
        const message = JSON.parse(raw.toString());
        if (message.t === "snapshot" || message.t === "telemetry") {
          clearTimeout(timer);
          socket.close();
          resolve(message.t);
        }
      } catch {
        // ignore malformed frames; the timeout reports the failure
      }
    });
    socket.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function smoke() {
  console.log("\n\u001b[1;36m==> Live hub smoke test\u001b[0m");
  if (!built) {
    failures.push("Live hub smoke test (web build failed)");
    return;
  }
  rmSync(dataDir, { recursive: true, force: true });
  child = spawn(process.execPath, ["server/src/index.js"], {
    cwd: root,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: port,
      PX4_SOURCE: "sim",
      DATA_DIR: dataDir,
      WEB_DIR: "web/dist",
      LOG_LEVEL: "warn",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));

  try {
    const health = await waitForHealth();
    expect(health.ok === true, "health.ok is not true");
    expect(health.source === "sim", `expected sim source, got ${health.source}`);
    expect(health.sim === true, "health.sim is not true");

    const stateResponse = await fetch(`${base}/api/state`);
    expect(stateResponse.ok, "/api/state did not return 200");
    const state = await stateResponse.json();
    expect(state.ok === true, "/api/state ok is not true");
    expect(Boolean(state.state?.telemetry), "/api/state has no telemetry frame");
    expect(typeof state.state?.limits?.maxAltRel === "number", "safety limits missing");
    expect(state.state?.source === "sim", "snapshot source is not sim");

    const missionsResponse = await fetch(`${base}/api/missions`);
    expect(missionsResponse.ok, "/api/missions did not return 200");
    const missions = await missionsResponse.json();
    expect(Array.isArray(missions.missions) && missions.missions.length > 0, "no seeded missions");

    const page = await fetch(`${base}/`);
    const html = await page.text();
    expect(page.ok, "static dashboard did not return 200");
    expect(html.includes('id="root"'), "static dashboard HTML is missing #root");

    const frameType = await checkWebSocket();
    expect(frameType === "snapshot" || frameType === "telemetry", "unexpected WebSocket frame");
    console.log("Live hub smoke test: ok");
  } catch (error) {
    console.error(`Live hub smoke test failed: ${error.message}`);
    failures.push("Live hub smoke test");
  } finally {
    if (child && child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    rmSync(dataDir, { recursive: true, force: true });
  }
}

await smoke();

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
console.log("\n" + "=".repeat(60));
if (failures.length === 0) {
  console.log("\u001b[1;32mAll checks passed.\u001b[0m");
} else {
  console.log("\u001b[1;31mFailed checks:\u001b[0m");
  for (const failure of failures) console.log(`  - ${failure}`);
}
if (skipped.length > 0) {
  console.log("\u001b[1;33mSkipped:\u001b[0m");
  for (const note of skipped) console.log(`  - ${note}`);
}
console.log("=".repeat(60));

process.exit(failures.length === 0 ? 0 : 1);
