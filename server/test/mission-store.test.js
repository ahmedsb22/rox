import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { destination } from "../../shared/geo.js";
import { MissionStore } from "../src/mission/store.js";
import { makeTempDir, testHome } from "./helpers.js";

const silent = { debug() {}, info() {}, warn() {}, error() {} };

test("mission store: seeds, saves versions, persists and deletes", async (t) => {
  const dir = await makeTempDir();
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "missions.json");

  const store = new MissionStore({ file, home: testHome(), logger: silent });
  await store.init();

  const seeded = store.list();
  assert.equal(seeded.missions.length, 1);
  assert.ok(seeded.activeId);
  assert.ok(seeded.missions[0].waypoints.length >= 3);

  const saved = await store.save({
    name: "North field",
    waypoints: [
      { ...destination(testHome(), 0, 80), altRel: 30, speed: 5 },
      { ...destination(testHome(), 45, 120), altRel: 35, speed: 6, hold: 5 },
    ],
  });
  assert.equal(saved.verdict.valid, true);
  assert.equal(saved.mission.version, 1);
  assert.equal(store.list().activeId, saved.mission.id);
  assert.equal(store.list().missions.length, 2);

  const updated = await store.save({ ...saved.mission, name: "North field v2" });
  assert.equal(updated.mission.version, 2);
  assert.equal(updated.mission.name, "North field v2");

  // A fresh instance must see the same data (atomic write survived).
  const reloaded = new MissionStore({ file, home: testHome(), logger: silent });
  await reloaded.init();
  assert.equal(reloaded.get(saved.mission.id).name, "North field v2");
  assert.equal(reloaded.active().id, saved.mission.id);

  const removed = await reloaded.remove(saved.mission.id);
  assert.equal(removed.ok, true);
  assert.equal(reloaded.get(saved.mission.id), null);
  assert.ok(reloaded.active());
});

test("mission store: invalid drafts are saved but reported as unflyable", async (t) => {
  const dir = await makeTempDir();
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new MissionStore({
    file: path.join(dir, "missions.json"),
    home: testHome(),
    logger: silent,
  });
  await store.init();

  const saved = await store.save({
    name: "Bad altitude",
    waypoints: [{ ...destination(testHome(), 90, 60), altRel: 900 }],
  });
  assert.equal(saved.verdict.valid, false);
  assert.ok(saved.verdict.errors.some((error) => error.code === "altitude-range"));
});

test("mission store: a corrupt library is preserved, not destroyed", async (t) => {
  const dir = await makeTempDir();
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "missions.json");
  await fs.writeFile(file, "{ this is not json", "utf8");

  const store = new MissionStore({ file, home: testHome(), logger: silent });
  await store.init();
  assert.equal(store.list().missions.length, 1, "reseeded");

  const entries = await fs.readdir(dir);
  assert.ok(
    entries.some((entry) => entry.includes(".corrupt-")),
    "corrupt file was backed up",
  );
});
