import { useEffect, useState } from "react";
import { haversine } from "@shared/geo.js";
import {
  cardinal,
  formatAltitude,
  formatDistance,
  formatHeading,
  formatPct,
  formatSpeed,
  formatVoltage,
} from "@shared/format.js";
import type { SafetyLimits, Snapshot, Telemetry } from "../lib/types";
import { Sparkline } from "./Sparkline";

const FIX_LABELS = [
  "No fix",
  "Dead reckoning",
  "2D fix",
  "3D fix",
  "DGPS",
  "RTK float",
  "RTK fixed",
];

interface TelemetryPanelProps {
  telemetry: Telemetry | null;
  snapshot: Snapshot | null;
  history: Telemetry[];
  telemetryAt: number;
  limits: SafetyLimits;
}

function BatteryRing({
  fraction,
  color,
  label,
}: {
  fraction: number;
  color: string;
  label: string;
}) {
  const size = 74;
  const stroke = 7;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(1, fraction));
  return (
    <div className="battery-ring" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="rgba(120,170,220,0.16)"
          strokeWidth={stroke}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${circumference * clamped} ${circumference}`}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <span className="battery-ring-value">{label}</span>
    </div>
  );
}

export function TelemetryPanel({
  telemetry,
  snapshot,
  history,
  telemetryAt,
  limits,
}: TelemetryPanelProps) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const battery = telemetry?.battery;
  const remaining = battery?.remaining ?? null;
  const voltage = battery?.voltage ?? null;
  const current = battery?.current ?? null;
  const temperature = battery?.temperature ?? null;
  const fraction = remaining ?? 0;
  const batteryColor =
    remaining === null
      ? "var(--dim)"
      : remaining * 100 <= limits.criticalBatteryPct
        ? "var(--danger)"
        : remaining * 100 <= limits.lowBatteryPct
          ? "var(--warn)"
          : "var(--ok)";

  const home = telemetry?.home ?? snapshot?.mission?.home ?? null;
  const distance =
    telemetry && home
      ? haversine(home, { lat: telemetry.lat, lon: telemetry.lon })
      : Number.NaN;

  const ageS = telemetryAt ? Math.max(0, (now - telemetryAt) / 1000) : null;
  const stale = ageS === null || ageS > 2.5;
  const fixLabel = FIX_LABELS[Math.max(0, Math.min(FIX_LABELS.length - 1, telemetry?.gps.fix ?? 0))];

  const altSeries = history.map((sample) => sample.altRel);
  const speedSeries = history.map((sample) => sample.groundSpeed);
  const batterySeries = history
    .map((sample) => sample.battery.remaining)
    .filter((value): value is number => value !== null && Number.isFinite(value))
    .map((value) => value * 100);

  return (
    <section className="panel telemetry-panel" aria-label="Vehicle telemetry">
      <header className="panel-head">
        <h2>Vehicle</h2>
        <span className={`pill ${stale ? "warn" : "ok"}`}>
          {ageS === null ? "No data" : stale ? "Stale" : `${ageS.toFixed(1)} s`}
        </span>
      </header>

      <div className="telem-grid">
        <div className="card battery-card">
          <BatteryRing
            fraction={fraction}
            color={batteryColor}
            label={remaining === null ? "--" : formatPct(remaining)}
          />
          <div className="battery-copy">
            <span className="card-label">Battery</span>
            <strong>{voltage !== null ? formatVoltage(voltage) : "—"}</strong>
            <span className="muted">
              {current !== null && temperature !== null
                ? `${current.toFixed(1)} A · ${temperature.toFixed(0)} °C`
                : "—"}
            </span>
          </div>
        </div>

        <div className="card">
          <span className="card-label">Altitude</span>
          <strong className="stat-value">
            {telemetry ? formatAltitude(telemetry.altRel) : "—"}
          </strong>
          <dl className="stat-rows">
            <div>
              <dt>MSL</dt>
              <dd>{telemetry ? formatAltitude(telemetry.altMsl) : "—"}</dd>
            </div>
            <div>
              <dt>V/S</dt>
              <dd>{telemetry ? `${telemetry.climbRate.toFixed(1)} m/s` : "—"}</dd>
            </div>
            <div>
              <dt>From home</dt>
              <dd>{Number.isFinite(distance) ? formatDistance(distance) : "—"}</dd>
            </div>
          </dl>
        </div>

        <div className="card">
          <span className="card-label">Motion</span>
          <strong className="stat-value">
            {telemetry ? formatSpeed(telemetry.groundSpeed) : "—"}
          </strong>
          <dl className="stat-rows">
            <div>
              <dt>Heading</dt>
              <dd>
                {telemetry
                  ? `${formatHeading(telemetry.heading)} ${cardinal(telemetry.heading)}`
                  : "—"}
              </dd>
            </div>
            <div>
              <dt>Airspeed</dt>
              <dd>{telemetry ? formatSpeed(telemetry.airSpeed) : "—"}</dd>
            </div>
            <div>
              <dt>Tilt</dt>
              <dd>
                {telemetry
                  ? `${((telemetry.roll * 180) / Math.PI).toFixed(0)}° / ${(
                      (telemetry.pitch * 180) /
                      Math.PI
                    ).toFixed(0)}°`
                  : "—"}
              </dd>
            </div>
          </dl>
        </div>

        <div className="card">
          <span className="card-label">GNSS & estimator</span>
          <strong className="stat-value">
            {telemetry ? (telemetry.gps.satellites ?? "—") : "—"}
          </strong>
          <dl className="stat-rows">
            <div>
              <dt>Fix</dt>
              <dd>{telemetry ? fixLabel : "—"}</dd>
            </div>
            <div>
              <dt>HDOP</dt>
              <dd>
                {telemetry && telemetry.gps.eph !== null ? telemetry.gps.eph.toFixed(2) : "—"}
              </dd>
            </div>
            <div>
              <dt>EKF2</dt>
              <dd className={telemetry?.ekf?.ok === false ? "is-alert" : ""}>
                {telemetry ? (telemetry.ekf?.ok === false ? "Unhealthy" : "Healthy") : "—"}
              </dd>
            </div>
          </dl>
        </div>

        <div className="card link-card">
          <span className="card-label">Link</span>
          <strong className="stat-value">
            {snapshot?.link.state === "offline" ? "Offline" : snapshot?.link.state ?? "—"}
          </strong>
          <dl className="stat-rows">
            <div>
              <dt>Gateway RTT</dt>
              <dd>
                {snapshot?.link.latencyMs != null
                  ? `${Math.round(snapshot.link.latencyMs)} ms`
                  : "local"}
              </dd>
            </div>
            <div>
              <dt>Frames</dt>
              <dd>{snapshot ? snapshot.link.messages.toLocaleString("en-US") : "—"}</dd>
            </div>
            <div>
              <dt>Uptime</dt>
              <dd>
                {snapshot
                  ? `${Math.floor(snapshot.uptimeS / 60)}m ${snapshot.uptimeS % 60}s`
                  : "—"}
              </dd>
            </div>
          </dl>
        </div>
      </div>

      <div className="charts">
        <Sparkline
          label="Altitude"
          value={telemetry ? formatAltitude(telemetry.altRel) : "—"}
          values={altSeries}
          color="#43d3ff"
        />
        <Sparkline
          label="Ground speed"
          value={telemetry ? formatSpeed(telemetry.groundSpeed) : "—"}
          values={speedSeries}
          color="#38e0a5"
        />
        <Sparkline
          label="Battery"
          value={telemetry ? formatPct(fraction) : "—"}
          values={batterySeries}
          color="#ffb866"
        />
      </div>
    </section>
  );
}
