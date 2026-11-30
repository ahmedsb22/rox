import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { createApp } from "../src/core/app.js";
import { makeTempDir, testConfig, waitFor } from "./helpers.js";

async function getJson(url, init) {
  const res = await fetch(url, init);
  return { res, body: await res.json() };
}

function postJson(url, body) {
  return getJson(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("api: health, telemetry, commands, missions, faults and recordings", async (t) => {
  const dir = await makeTempDir();
  const app = await createApp(testConfig(dir));
  await app.start();
  t.after(async () => {
    await app.stop();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${app.port}`;

  const health = await getJson(`${base}/api/health`);
  assert.equal(health.res.status, 200);
  assert.equal(health.body.ok, true);
  assert.equal(health.body.source, "sim");
  assert.equal(health.body.version, "1.0.0");

  const config = await getJson(`${base}/api/config`);
  assert.equal(config.res.status, 200);
  assert.ok(config.body.config.home.lat > 0);
  assert.ok(config.body.config.limits.maxAltRel > 0);

  await waitFor(async () => {
    const state = await getJson(`${base}/api/state`);
    return state.body.state?.telemetry;
  });

  const seeded = await getJson(`${base}/api/missions`);
  assert.equal(seeded.body.missions.length, 1);
  assert.ok(seeded.body.activeId);

  const armed = await postJson(`${base}/api/commands`, { action: "arm" });
  assert.equal(armed.res.status, 200, JSON.stringify(armed.body));

  const takeoff = await postJson(`${base}/api/commands`, {
    action: "takeoff",
    params: { altRel: 20 },
  });
  assert.equal(takeoff.res.status, 200, JSON.stringify(takeoff.body));

  await waitFor(
    async () => {
      const state = await getJson(`${base}/api/state`);
      return (state.body.state?.telemetry?.altRel ?? 0) > 1;
    },
    { timeoutMs: 8000 },
  );

  const rejected = await postJson(`${base}/api/commands`, {
    action: "takeoff",
    params: { altRel: 900 },
  });
  assert.equal(rejected.res.status, 422);
  assert.equal(rejected.body.error.code, "altitude-range");

  const unknown = await postJson(`${base}/api/commands`, { action: "explode" });
  assert.equal(unknown.res.status, 422);
  assert.equal(unknown.body.error.code, "unknown-action");

  // An invalid draft saves with a verdict, but cannot be flown.
  const draft = await postJson(`${base}/api/missions`, {
    name: "Too high",
    waypoints: [{ lat: 47.397, lon: 8.545, altRel: 900 }],
  });
  assert.equal(draft.res.status, 200);
  assert.equal(draft.body.verdict.valid, false);
  assert.ok(draft.body.mission.id);

  const run = await postJson(`${base}/api/missions/run`, {});
  assert.equal(run.res.status, 422);
  assert.equal(run.body.error.code, "invalid-mission");

  const deleteActive = await fetch(`${base}/api/missions/${draft.body.mission.id}`, {
    method: "DELETE",
  });
  assert.equal(deleteActive.status, 200);

  const fault = await postJson(`${base}/api/sim/fault`, { fault: "battery_drop" });
  assert.equal(fault.res.status, 200);

  const badFault = await postJson(`${base}/api/sim/fault`, { fault: "meteor" });
  assert.equal(badFault.res.status, 422);

  const startRec = await postJson(`${base}/api/recordings/start`, {});
  assert.equal(startRec.res.status, 200);
  await new Promise((resolve) => setTimeout(resolve, 400));
  const stopRec = await postJson(`${base}/api/recordings/stop`, {});
  assert.equal(stopRec.res.status, 200);
  assert.ok(stopRec.body.session.samples >= 1, "recorder captured samples");

  const list = await getJson(`${base}/api/recordings`);
  assert.ok(list.body.recordings.length >= 1);

  const download = await fetch(
    `${base}/api/recordings/${stopRec.body.session.id}?download=1`,
  );
  assert.equal(download.status, 200);
  const ndjson = await download.text();
  assert.ok(ndjson.trim().split("\n").length >= 1);

  const missing = await getJson(`${base}/api/nope`);
  assert.equal(missing.res.status, 404);
  assert.equal(missing.body.error.code, "not-found");

  const malformed = await fetch(`${base}/api/commands`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{oops",
  });
  assert.equal(malformed.status, 400);
});

test("api: forced ros2 mode reports an offline gateway instead of pretending", async (t) => {
  const dir = await makeTempDir();
  const app = await createApp(
    testConfig(dir, {
      PX4_SOURCE: "ros2",
      ROS2_WS_URL: "ws://127.0.0.1:9",
    }),
  );
  await app.start();
  t.after(async () => {
    await app.stop();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${app.port}`;
  const health = await getJson(`${base}/api/health`);
  assert.equal(health.body.source, "ros2");
  assert.equal(health.body.sim, false);
  assert.equal(health.body.gateway, "offline");

  const arm = await postJson(`${base}/api/commands`, { action: "arm" });
  assert.equal(arm.res.status, 503);
  assert.equal(arm.body.error.code, "link-offline");

  const state = await getJson(`${base}/api/state`);
  assert.equal(state.body.state.telemetry, null);
});
