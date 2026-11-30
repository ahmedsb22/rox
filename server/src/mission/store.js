/**
 * Durable mission library.
 *
 * Drafts are allowed to be invalid (the planner autosaves while you type);
 * `validateMission` is surfaced with every save so the UI can explain exactly
 * what blocks flight. Writes are serialized and atomic.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { destination } from "../../../shared/geo.js";
import {
  normalizeMission,
  validateMission,
} from "../../../shared/mission.js";

const FILE_VERSION = 1;

/** Build a demo mission around the configured home point. */
export function buildSeedMission(home) {
  const legs = [
    { bearing: 35, distance: 150, altRel: 30, hold: 0 },
    { bearing: 110, distance: 200, altRel: 30, hold: 8 },
    { bearing: 200, distance: 160, altRel: 35, hold: 0 },
  ];
  const now = Date.now();
  return {
    id: "m-orchard-survey",
    name: "Orchard survey",
    version: 1,
    createdAt: now,
    updatedAt: now,
    home: { ...home },
    defaults: { altRel: 30, speed: 6 },
    fence: { enabled: true, maxRadius: 300, maxAltRel: 120, minAltRel: 2 },
    waypoints: legs.map((leg) => ({
      ...destination(home, leg.bearing, leg.distance),
      altRel: leg.altRel,
      speed: 6,
      hold: leg.hold,
      action: "WAYPOINT",
    })),
  };
}

export class MissionStore {
  /**
   * @param {{file: string, home: {lat: number, lon: number, altMsl: number}, logger: object}} options
   */
  constructor({ file, home, logger }) {
    this.file = file;
    this.home = home;
    this.logger = logger;
    this.data = { version: FILE_VERSION, activeId: null, missions: [] };
    this.queue = Promise.resolve();
  }

  async init() {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    try {
      const raw = await fs.readFile(this.file, "utf8");
      const parsed = JSON.parse(raw);
      const missions = Array.isArray(parsed?.missions)
        ? parsed.missions.map((item) => normalizeMission(item))
        : [];
      this.data = {
        version: FILE_VERSION,
        activeId:
          typeof parsed?.activeId === "string" ? parsed.activeId : null,
        missions,
      };
      if (!missions.length) {
        this.data.missions = [normalizeMission(buildSeedMission(this.home))];
        this.data.activeId = this.data.missions[0].id;
        await this.#persist();
      }
      if (!this.get(this.data.activeId)) {
        this.data.activeId = this.data.missions[0]?.id ?? null;
      }
      return this;
    } catch (error) {
      if (error.code !== "ENOENT") {
        // Preserve a corrupt library instead of destroying operator data.
        const backup = `${this.file}.corrupt-${Date.now()}`;
        try {
          await fs.rename(this.file, backup);
          this.logger.warn("Mission library was unreadable; preserved backup", {
            backup,
            error: error.message,
          });
        } catch {
          this.logger.warn("Mission library was unreadable", { error: error.message });
        }
      }
      this.data = {
        version: FILE_VERSION,
        activeId: null,
        missions: [normalizeMission(buildSeedMission(this.home))],
      };
      this.data.activeId = this.data.missions[0].id;
      await this.#persist();
      return this;
    }
  }

  list() {
    return {
      activeId: this.data.activeId,
      missions: this.data.missions.map((mission) => ({ ...mission })),
    };
  }

  get(id) {
    if (!id) return null;
    const mission = this.data.missions.find((item) => item.id === id);
    return mission ? { ...mission } : null;
  }

  active() {
    return this.get(this.data.activeId) ?? this.data.missions[0] ?? null;
  }

  async #persist() {
    const payload = JSON.stringify(this.data, null, 2);
    const temp = `${this.file}.tmp`;
    await fs.writeFile(temp, payload, "utf8");
    await fs.rename(temp, this.file);
  }

  #serialize(work) {
    this.queue = this.queue.then(work, work);
    return this.queue;
  }

  /**
   * Insert or update a mission. Returns the stored mission plus its flight
   * verdict (validity is not required to save a draft).
   */
  save(input) {
    return this.#serialize(async () => {
      const mission = normalizeMission(input);
      const existing = this.data.missions.find((item) => item.id === mission.id);
      mission.version = (existing?.version ?? 0) + 1;
      mission.createdAt = existing?.createdAt ?? Date.now();
      mission.updatedAt = Date.now();
      mission.home = mission.home ?? (existing?.home ?? null);

      if (existing) {
        const index = this.data.missions.findIndex((item) => item.id === mission.id);
        this.data.missions[index] = mission;
      } else {
        this.data.missions = [mission, ...this.data.missions];
      }
      this.data.activeId = mission.id;
      await this.#persist();

      return {
        mission,
        verdict: validateMission(mission, { home: mission.home ?? this.home }),
      };
    });
  }

  setActive(id) {
    return this.#serialize(async () => {
      if (!this.get(id)) {
        return { ok: false, error: { code: "not-found", message: "Mission not found." } };
      }
      this.data.activeId = id;
      await this.#persist();
      return { ok: true, mission: this.get(id) };
    });
  }

  remove(id) {
    return this.#serialize(async () => {
      const before = this.data.missions.length;
      this.data.missions = this.data.missions.filter((item) => item.id !== id);
      if (this.data.missions.length === before) {
        return { ok: false, error: { code: "not-found", message: "Mission not found." } };
      }
      if (this.data.activeId === id) {
        this.data.activeId = this.data.missions[0]?.id ?? null;
      }
      await this.#persist();
      return { ok: true, active: this.active() };
    });
  }
}
