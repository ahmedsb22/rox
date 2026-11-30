import { formatPct } from "@shared/format.js";
import type {
  CommandAction,
  Mission,
  SafetyLimits,
  SimFault,
  Telemetry,
} from "../lib/types";

interface FlightControlsProps {
  telemetry: Telemetry | null;
  limits: SafetyLimits;
  online: boolean;
  missionValid: boolean;
  mission: Mission | null;
  takeoffAlt: number;
  onTakeoffAltChange: (value: number) => void;
  onCommand: (action: CommandAction, params?: Record<string, unknown>) => void;
  onStartMission: () => void;
  onPauseMission: () => void;
  onResumeMission: () => void;
  onStopMission: () => void;
  sim: boolean;
  onFault: (fault: SimFault) => void;
  onResetSim: () => void;
}

const FAULTS: Array<{ fault: SimFault; label: string }> = [
  { fault: "battery_drop", label: "Battery drop" },
  { fault: "gps_loss", label: "GPS loss" },
  { fault: "link_loss", label: "Link loss" },
  { fault: "wind_gust", label: "Wind gust" },
];

export function FlightControls({
  telemetry,
  limits,
  online,
  missionValid,
  mission,
  takeoffAlt,
  onTakeoffAltChange,
  onCommand,
  onStartMission,
  onPauseMission,
  onResumeMission,
  onStopMission,
  sim,
  onFault,
  onResetSim,
}: FlightControlsProps) {
  const armed = telemetry?.armed ?? false;
  const landed = telemetry?.landed ?? true;
  const remaining = telemetry?.battery.remaining ?? null;
  const sats = telemetry?.gps.satellites ?? null;
  const fix = telemetry?.gps.fix ?? null;
  const ekfOk = telemetry?.ekf?.ok !== false;
  const missionActive = Boolean(telemetry?.mission?.active);
  const paused = telemetry?.mission?.state === "paused";

  const checks = [
    {
      id: "link",
      label: "Command link",
      ok: online,
      value: online ? "Online" : "Offline",
    },
    {
      id: "gnss",
      label: "GNSS 3D fix",
      ok: fix !== null && fix >= 3 && (sats === null || sats >= limits.minSatellites),
      value: telemetry ? (sats !== null ? `${sats} sats` : "Fix OK") : "No data",
    },
    {
      id: "ekf",
      label: "Estimator",
      ok: ekfOk,
      value: ekfOk ? "Healthy" : "Unhealthy",
    },
    {
      id: "power",
      label: "Battery",
      ok: remaining !== null && remaining * 100 > limits.lowBatteryPct,
      value: telemetry && remaining !== null ? formatPct(remaining) : "—",
    },
    {
      id: "mission",
      label: "Mission",
      ok: missionValid,
      value: mission ? `${mission.waypoints.length} wp` : "None",
    },
  ];
  const readyCount = checks.filter((check) => check.ok).length;
  const ready = readyCount === checks.length;

  const progress = telemetry?.mission?.active
    ? Math.min(1, (telemetry.mission.currentSeq + 1) / Math.max(1, telemetry.mission.total))
    : 0;

  const clampAlt = (value: number) =>
    Math.min(limits.maxAltRel, Math.max(1, Math.round(value)));

  return (
    <section className="panel flight-panel" aria-label="Flight controls">
      <header className="panel-head">
        <h2>Flight controls</h2>
        <span className={`pill ${ready ? "ok" : "warn"}`}>
          Preflight {readyCount}/{checks.length}
        </span>
      </header>

      <ul className="preflight" aria-label="Preflight checks">
        {checks.map((check) => (
          <li key={check.id} className={check.ok ? "is-ok" : "is-bad"}>
            <span className="check-icon" aria-hidden="true">
              {check.ok ? "✓" : "!"}
            </span>
            <span className="check-label">{check.label}</span>
            <span className="check-value">{check.value}</span>
          </li>
        ))}
      </ul>

      <div className="takeoff-row">
        <span className="field-label">Takeoff altitude</span>
        <div className="stepper">
          <button
            type="button"
            onClick={() => onTakeoffAltChange(clampAlt(takeoffAlt - 5))}
            aria-label="Decrease takeoff altitude"
          >
            −
          </button>
          <label>
            <input
              type="number"
              min={1}
              max={limits.maxAltRel}
              step={1}
              value={takeoffAlt}
              onChange={(event) =>
                onTakeoffAltChange(clampAlt(Number(event.target.value)))
              }
              aria-label="Takeoff altitude in metres"
            />
            <span>m</span>
          </label>
          <button
            type="button"
            onClick={() => onTakeoffAltChange(clampAlt(takeoffAlt + 5))}
            aria-label="Increase takeoff altitude"
          >
            +
          </button>
        </div>
      </div>

      <div className="command-grid">
        {!armed ? (
          <button
            type="button"
            className="btn btn-arm"
            disabled={!online || !telemetry}
            onClick={() => onCommand("arm")}
          >
            <span className="btn-kicker">A</span>
            Arm
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-ghost"
            disabled={!landed}
            onClick={() => onCommand("disarm")}
          >
            <span className="btn-kicker">A</span>
            Disarm
          </button>
        )}

        <button
          type="button"
          className="btn btn-primary"
          disabled={!armed || !landed || !online}
          onClick={() => onCommand("takeoff")}
        >
          <span className="btn-kicker">T</span>
          Take off
        </button>

        <button
          type="button"
          className="btn btn-ghost"
          disabled={!armed || landed}
          onClick={() => onCommand("hold")}
        >
          Hold
        </button>

        <button
          type="button"
          className="btn btn-ghost"
          disabled={!armed || landed}
          onClick={() => onCommand("rtl")}
        >
          <span className="btn-kicker">R</span>
          Return
        </button>

        <button
          type="button"
          className="btn btn-danger-ghost"
          disabled={!armed || landed}
          onClick={() => onCommand("land")}
        >
          <span className="btn-kicker">L</span>
          Land
        </button>
      </div>

      <div className="mission-control">
        <div className="mission-control-head">
          <span className="field-label">Mission</span>
          <span className="mission-progress-label">
            {missionActive
              ? `WP ${Math.max(1, (telemetry?.mission?.currentSeq ?? 0) + 1)} / ${
                  telemetry?.mission?.total ?? 0
                }`
              : mission
                ? `${mission.waypoints.length} waypoints`
                : "No plan"}
          </span>
        </div>
        {missionActive ? (
          <div
            className="progress"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress * 100)}
            aria-label="Mission progress"
          >
            <span style={{ width: `${Math.max(4, progress * 100)}%` }} />
          </div>
        ) : null}
        <div className="mission-control-actions">
          {missionActive ? (
            <>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={paused ? onResumeMission : onPauseMission}
              >
                {paused ? "Resume" : "Pause"}
              </button>
              <button type="button" className="btn btn-ghost" onClick={onStopMission}>
                Stop
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              disabled={!missionValid || !online || !armed}
              title={
                !armed
                  ? "Arm the aircraft first"
                  : !missionValid
                    ? "Fix the mission issues first"
                    : "Start the planned mission"
              }
              onClick={onStartMission}
            >
              Start mission
            </button>
          )}
        </div>
      </div>

      <details className="emergency">
        <summary>Emergency</summary>
        <div className="emergency-body">
          <p>
            Flight termination stops the motors immediately. Use only when people
            or property are in immediate danger.
          </p>
          <button
            type="button"
            className="btn btn-danger"
            disabled={!armed}
            onClick={() => onCommand("terminate")}
          >
            Terminate flight
          </button>
        </div>
      </details>

      <details className="sim-faults">
        <summary>Payload &amp; gimbal</summary>
        <p className="muted">
          Vendor-specific controls. Commands are validated and acknowledged by the
          hub; unsupported payloads are logged, never executed blindly.
        </p>
        <div className="fault-grid">
          <button type="button" className="btn btn-ghost" onClick={() => onCommand("set_camera", { mode: "photo" })}>
            Camera: photo
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => onCommand("set_camera", { mode: "video" })}>
            Camera: video
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => onCommand("set_gimbal", { value: 0 })}>
            Gimbal: level
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => onCommand("set_payload", { mode: "drop" })}>
            Payload: drop
          </button>
        </div>
      </details>

      {sim ? (
        <details className="sim-faults">
          <summary>Simulation faults</summary>
          <p className="muted">
            Inject failures to see the safety supervisor react. Simulator only.
          </p>
          <div className="fault-grid">
            {FAULTS.map((item) => (
              <button
                key={item.fault}
                type="button"
                className="btn btn-ghost"
                onClick={() => onFault(item.fault)}
              >
                {item.label}
              </button>
            ))}
            <button type="button" className="btn btn-ghost" onClick={onResetSim}>
              Reset sim
            </button>
          </div>
        </details>
      ) : null}
    </section>
  );
}
