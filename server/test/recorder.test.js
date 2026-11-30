import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { Recorder } from "../src/recorder/recorder.js";
import { healthyFrame, makeTempDir } from "./helpers.js";

const silent = { debug() {}, info() {}, warn() {}, error() {} };

test("recorder: writes samples, metadata and a listable session", async (t) => {
  const dir = await makeTempDir();
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const recorder = new Recorder({ dir, maxSamples: 10, logger: silent });
  await recorder.init();

  const started = await recorder.start({ mission: { id: "m-1", name: "Test" }, source: "sim" });
  assert.equal(started.ok, true);
  assert.equal(recorder.state.recording, true);

  recorder.append(healthyFrame({ t: 1 }));
  recorder.append(healthyFrame({ t: 2, altRel: 55 }));
  const stopped = await recorder.stop();

  assert.equal(stopped.ok, true);
  assert.equal(stopped.session.samples, 2);
  assert.equal(recorder.state.recording, false);

  const list = await recorder.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].missionName, "Test");
  assert.equal(list[0].maxAltRel, 55);

  const recording = await recorder.read(stopped.session.id);
  assert.equal(recording.samples.length, 2);
  assert.equal(recording.samples[1].altRel, 55);
  assert.equal(recording.samples[0].batteryPct, 0.72);

  const stat = await fs.stat(recorder.rawPath(stopped.session.id));
  assert.ok(stat.size > 0);
});

test("recorder: sample cap stops the session instead of filling the disk", async (t) => {
  const dir = await makeTempDir();
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const recorder = new Recorder({ dir, maxSamples: 2, logger: silent });
  await recorder.init();
  await recorder.start({ source: "sim" });
  recorder.append(healthyFrame({ t: 1 }));
  recorder.append(healthyFrame({ t: 2 }));
  recorder.append(healthyFrame({ t: 3 }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(recorder.state.recording, false);
  const list = await recorder.list();
  assert.equal(list[0].samples, 2);
});
