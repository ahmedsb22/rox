import {
  formatCoord,
  formatDistance,
  formatDuration,
} from "@shared/format.js";
import type {
  Mission,
  Telemetry,
  Verdict,
  Waypoint,
} from "../lib/types";

interface MissionPlannerProps {
  mission: Mission | null;
  verdict: Verdict | null;
  dirty: boolean;
  savedAt: number | null;
  planMode: boolean;
  telemetry: Telemetry | null;
  online: boolean;
  onUpdate: (mission: Mission) => void;
  onAdd: () => void;
  onRemove: (id: string) => void;
  onPatch: (id: string, patch: Partial<Waypoint>) => void;
  onClear: () => void;
  onTogglePlan: () => void;
  onSave: () => void;
  onRun: () => void;
  onPause: () => void;
  onStop: () => void;
  onFlyTo: (lat: number, lon: number, altRel: number) => void;
}

function NumberField({
  label,
  value,
  suffix,
  onChange,
  min,
  max,
  step = 1,
}: {
  label: string;
  value: number;
  suffix: string;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step?: number;
}) {
  return (
    <label className="num-field">
      <span>{label}</span>
      <span className="num-input">
        <input
          type="number"
          value={Number.isFinite(value) ? value : ""}
          min={min}
          max={max}
          step={step}
          onChange={(event) => onChange(Number(event.target.value))}
          aria-label={label}
        />
        <em>{suffix}</em>
      </span>
    </label>
  );
}

export function MissionPlanner({
  mission,
  verdict,
  dirty,
  savedAt,
  planMode,
  telemetry,
  online,
  onUpdate,
  onAdd,
  onRemove,
  onPatch,
  onClear,
  onTogglePlan,
  onSave,
  onRun,
  onPause,
  onStop,
  onFlyTo,
}: MissionPlannerProps) {
  if (!mission) {
    return (
      <section className="panel mission-panel" aria-label="Mission planner">
        <header className="panel-head">
          <h2>Mission plan</h2>
        </header>
        <p className="muted pad">Loading mission library…</p>
      </section>
    );
  }

  const errors = verdict?.errors ?? [];
  const warnings = verdict?.warnings ?? [];
  const stats = verdict?.stats;
  const running = telemetry?.mission?.active === true;
  const paused = telemetry?.mission?.state === "paused";
  const activeSeq = running ? telemetry?.mission?.currentSeq ?? -1 : -1;
  const armed = telemetry?.armed === true;

  return (
    <section className="panel mission-panel" aria-label="Mission planner">
      <header className="panel-head">
        <div className="panel-title">
          <h2>Mission plan</h2>
          <span className={`pill ${verdict?.valid ? "ok" : "bad"}`}>
            {verdict?.valid
              ? "Flyable"
              : `${errors.length} issue${errors.length === 1 ? "" : "s"}`}
          </span>
          <span
            className={`autosave ${dirty ? "is-saving" : ""}`}
            title={savedAt ? `Last saved ${new Date(savedAt).toLocaleTimeString()}` : "Autosaved"}
          >
            {dirty ? "Saving…" : "Synced"}
          </span>
        </div>
        <div className="mission-head-actions">
          <button
            type="button"
            className={`btn btn-ghost ${planMode ? "is-active" : ""}`}
            onClick={onTogglePlan}
            aria-pressed={planMode}
            title="Click the map to add waypoints (P)"
          >
            ＋ Waypoint
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={onClear}
            disabled={mission.waypoints.length === 0}
          >
            Clear
          </button>
        </div>
      </header>

      <div className="mission-meta">
        <input
          className="mission-name"
          value={mission.name}
          onChange={(event) => onUpdate({ ...mission, name: event.target.value })}
          aria-label="Mission name"
          maxLength={80}
        />
        <div className="mission-stats">
          <span>{stats?.count ?? mission.waypoints.length} wp</span>
          <span>{stats ? formatDistance(stats.distanceM) : "—"}</span>
          <span>{stats ? `≈ ${formatDuration(stats.durationS)}` : "—"}</span>
          <span>{stats ? `max ${Math.round(stats.maxAltRel)} m` : "—"}</span>
        </div>
      </div>

      <div className="mission-body">
        <div className="waypoint-list" role="list" aria-label="Waypoints">
          {mission.waypoints.length === 0 ? (
            <div className="empty-state">
              <svg viewBox="0 0 48 48" aria-hidden="true">
                <circle cx="12" cy="34" r="3" fill="currentColor" />
                <circle cx="34" cy="26" r="3" fill="currentColor" />
                <path
                  d="M15 32l16-5M6 24h12M30 12h12M36 30v12"
                  stroke="currentColor"
                  strokeWidth="1.2"
                  strokeDasharray="3 3"
                  opacity="0.5"
                />
              </svg>
              <strong>No waypoints yet</strong>
              <span>
                Press <kbd>P</kbd> and click the map, or add a waypoint at the
                aircraft’s current position.
              </span>
              <button type="button" className="btn btn-primary" onClick={onAdd}>
                Add first waypoint
              </button>
            </div>
          ) : (
            mission.waypoints.map((waypoint, index) => (
              <div
                key={waypoint.id}
                className={`wp-row ${index === activeSeq ? "is-active" : ""}`}
                role="listitem"
              >
                <span className="wp-index" aria-hidden="true">
                  {index + 1}
                </span>
                <div className="wp-main">
                  <div className="wp-fields">
                    <NumberField
                      label="ALT"
                      value={waypoint.altRel}
                      suffix="m"
                      min={1}
                      max={500}
                      onChange={(value) => onPatch(waypoint.id, { altRel: value })}
                    />
                    <NumberField
                      label="SPD"
                      value={waypoint.speed}
                      suffix="m/s"
                      min={0.5}
                      max={30}
                      step={0.5}
                      onChange={(value) => onPatch(waypoint.id, { speed: value })}
                    />
                    <NumberField
                      label="HOLD"
                      value={waypoint.hold}
                      suffix="s"
                      min={0}
                      max={600}
                      onChange={(value) => onPatch(waypoint.id, { hold: value })}
                    />
                  </div>
                  <span className="wp-pos">
                    {formatCoord(waypoint.lat, waypoint.lon, 5)}
                  </span>
                </div>
                <div className="wp-actions">
                  <button
                    type="button"
                    onClick={() =>
                      onFlyTo(waypoint.lat, waypoint.lon, waypoint.altRel)
                    }
                    disabled={!online || !armed}
                    title={armed ? "Fly to this waypoint now" : "Arm first"}
                    aria-label={`Fly to waypoint ${index + 1}`}
                  >
                    ◎
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemove(waypoint.id)}
                    title="Remove waypoint"
                    aria-label={`Remove waypoint ${index + 1}`}
                  >
                    ✕
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        <aside className="mission-fence" aria-label="Geofence">
          <h3>Geofence</h3>
          <NumberField
            label="Radius"
            value={mission.fence.maxRadius}
            suffix="m"
            min={25}
            max={5000}
            step={25}
            onChange={(value) =>
              onUpdate({ ...mission, fence: { ...mission.fence, maxRadius: value } })
            }
          />
          <NumberField
            label="Ceiling"
            value={mission.fence.maxAltRel}
            suffix="m"
            min={5}
            max={500}
            step={5}
            onChange={(value) =>
              onUpdate({ ...mission, fence: { ...mission.fence, maxAltRel: value } })
            }
          />
          <label className="switch">
            <input
              type="checkbox"
              checked={mission.fence.enabled}
              onChange={(event) =>
                onUpdate({
                  ...mission,
                  fence: { ...mission.fence, enabled: event.target.checked },
                })
              }
            />
            <span>Enforce fence</span>
          </label>
          <p className="muted small">
            The safety supervisor returns the aircraft if it leaves this cylinder.
          </p>
        </aside>
      </div>

      {errors.length > 0 ? (
        <ul className="issues" aria-label="Mission problems">
          {errors.slice(0, 4).map((issue) => (
            <li key={`${issue.path}-${issue.code}`}>
              <span aria-hidden="true">✕</span>
              {issue.message}
            </li>
          ))}
        </ul>
      ) : null}

      {warnings.length > 0 ? (
        <details className="advisories">
          <summary>
            {warnings.length} advisory note{warnings.length === 1 ? "" : "s"}
          </summary>
          <ul>
            {warnings.map((issue) => (
              <li key={`${issue.path}-${issue.code}`}>{issue.message}</li>
            ))}
          </ul>
        </details>
      ) : null}

      <footer className="mission-footer">
        {running ? (
          <>
            <button type="button" className="btn btn-ghost" onClick={onPause}>
              {paused ? "Resume" : "Pause"}
            </button>
            <button type="button" className="btn btn-ghost" onClick={onStop}>
              Stop mission
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn btn-primary"
            onClick={onRun}
            disabled={!verdict?.valid || !online || !armed}
            title={
              !armed
                ? "Arm the aircraft first"
                : !verdict?.valid
                  ? "Fix the mission issues first"
                  : "Fly this mission"
            }
          >
            Start mission
          </button>
        )}
        <div className="mission-footer-right">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={onSave}
            disabled={!dirty}
          >
            Save
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={onAdd}
            title="Add a waypoint at the aircraft position"
          >
            Add here
          </button>
        </div>
      </footer>
    </section>
  );
}
