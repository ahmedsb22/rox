-- Kestrel durable mission store (PostgreSQL 14+).
-- Applied automatically by PostgresMissionStore.init(); kept here for review
-- and for migration tooling.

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
CREATE INDEX IF NOT EXISTS idx_missions_updated ON missions (updated_at DESC);

-- Flight recordings metadata ( NDJSON blobs stay on disk or in object storage ).
CREATE TABLE IF NOT EXISTS recordings (
  id           TEXT PRIMARY KEY,
  started_at   BIGINT NOT NULL,
  ended_at     BIGINT,
  source       TEXT,
  mission_id   TEXT,
  samples      INTEGER NOT NULL DEFAULT 0,
  duration_s   INTEGER NOT NULL DEFAULT 0,
  max_alt_rel  DOUBLE PRECISION,
  max_speed    DOUBLE PRECISION
);

-- Operator audit trail (mirror of the NDJSON log for analytics).
CREATE TABLE IF NOT EXISTS audit_events (
  id           TEXT PRIMARY KEY,
  at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor        TEXT NOT NULL,
  action       TEXT NOT NULL,
  target       TEXT,
  result       TEXT,
  meta         JSONB
);
CREATE INDEX IF NOT EXISTS idx_audit_actor ON audit_events (actor, at DESC);