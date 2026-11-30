/**
 * PostgreSQL-backed mission store.
 *
 * Drop-in replacement for the JSON MissionStore with the same async API, used
 * when DATABASE_URL is set. `pg` is loaded lazily so the dependency is optional
 * and the default single-node deployment stays dependency-free.
 *
 * Schema lives in ./schema.sql; run it once (or let `init()` create the table).
 */

import { normalizeMission, validateMission } from "../../shared/mission.js";

const CREATE_TABLE = `
CREATE TABLE IF NOT EXISTS missions (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  version      INTEGER NOT NULL DEFAULT 1,
  created_at   BIGINT NOT NULL,
  updated_at   BIGINT NOT NULL,
  active       BOOLEAN NOT NULL DEFAULT FALSE,
  document     JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_missions_active ON missions (active) WHERE active;
`;

export class PostgresMissionStore {
  constructor({ url, home, logger }) {
    this.url = url;
    this.home = home;
    this.logger = logger;
    this.pool = null;
    this.client = null;
  }

  async init() {
    const pg = await import("pg");
    this.pool = new pg.default.Pool({ connectionString: this.url });
    this.client = await this.pool.connect();
    await this.client.query(CREATE_TABLE);
    const { rows } = await this.client.query("SELECT count(*)::int AS n FROM missions");
    if (rows[0].n === 0) {
      const { buildSeedMission } = await import("../../server/src/mission/store.js");
      const seed = normalizeMission(buildSeedMission(this.home));
      await this.save(seed);
    }
    this.logger?.info("PostgreSQL mission store ready");
    return this;
  }

  async #activeId() {
    const { rows } = await this.client.query("SELECT id FROM missions WHERE active LIMIT 1");
    return rows[0]?.id ?? null;
  }

  list() {
    return this.client
      .query("SELECT document, active FROM missions ORDER BY updated_at DESC")
      .then(({ rows }) => ({
        activeId: rows.find((row) => row.active)?.document.id ?? null,
        missions: rows.map((row) => normalizeMission(row.document)),
      }));
  }

  async get(id) {
    if (!id) return null;
    const { rows } = await this.client.query("SELECT document FROM missions WHERE id = $1", [id]);
    return rows[0] ? normalizeMission(rows[0].document) : null;
  }

  async active() {
    const id = await this.#activeId();
    return id ? this.get(id) : null;
  }

  async save(input) {
    const mission = normalizeMission(input);
    const existing = await this.get(mission.id);
    mission.version = (existing?.version ?? 0) + 1;
    mission.createdAt = existing?.createdAt ?? Date.now();
    mission.updatedAt = Date.now();
    mission.home = mission.home ?? existing?.home ?? null;
    await this.client.query("UPDATE missions SET active = FALSE WHERE active");
    await this.client.query(
      `INSERT INTO missions (id, name, version, created_at, updated_at, active, document)
       VALUES ($1,$2,$3,$4,$5,TRUE,$6)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name, version = EXCLUDED.version,
         updated_at = EXCLUDED.updated_at, active = TRUE, document = EXCLUDED.document`,
      [mission.id, mission.name, mission.version, mission.createdAt, mission.updatedAt, JSON.stringify(mission)],
    );
    return { mission, verdict: validateMission(mission, { home: mission.home ?? this.home }) };
  }

  async setActive(id) {
    const mission = await this.get(id);
    if (!mission) return { ok: false, error: { code: "not-found", message: "Mission not found." } };
    await this.client.query("UPDATE missions SET active = (id = $1)", [id]);
    return { ok: true, mission };
  }

  async remove(id) {
    const { rowCount } = await this.client.query("DELETE FROM missions WHERE id = $1", [id]);
    if (!rowCount) return { ok: false, error: { code: "not-found", message: "Mission not found." } };
    return { ok: true, active: await this.active() };
  }

  async close() {
    this.client?.release();
    await this.pool?.end();
  }
}

/** Select the durable backend from configuration. */
export async function createMissionStore({ databaseUrl, file, home, logger }) {
  if (databaseUrl) {
    const store = new PostgresMissionStore({ url: databaseUrl, home, logger });
    await store.init();
    return store;
  }
  const { MissionStore } = await import("../../server/src/mission/store.js");
  const store = new MissionStore({ file, home, logger });
  await store.init();
  return store;
}