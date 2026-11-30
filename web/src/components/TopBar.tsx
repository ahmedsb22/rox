import { useEffect, useState } from "react";
import { formatClock, formatPct, modeLabel } from "@shared/format.js";
import { roleLabel, t } from "../lib/i18n";
import { store, type GcsState } from "../lib/store";
import type { Telemetry } from "../lib/types";

interface TopBarProps {
  state: GcsState;
  telemetry: Telemetry | null;
  onOpenHelp: () => void;
  onToggleRecord: () => void;
}

type ChipTone = "neutral" | "accent" | "ok" | "warn" | "danger";

function Chip({
  label,
  value,
  tone = "neutral",
  dot = false,
  pulse = false,
  title,
}: {
  label: string;
  value: string;
  tone?: ChipTone;
  dot?: boolean;
  pulse?: boolean;
  title?: string;
}) {
  return (
    <div className={`chip chip-${tone}`} title={title}>
      <span className="chip-label">{label}</span>
      <span className="chip-value">
        {dot ? <span className="chip-dot" aria-hidden="true" /> : null}
        {value}
      </span>
      {pulse ? <span className="chip-pulse" aria-hidden="true" /> : null}
    </div>
  );
}

export function TopBar({ state, telemetry, onOpenHelp, onToggleRecord }: TopBarProps) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const connected = state.connection === "open";
  const linkState = connected ? state.snapshot?.link.state ?? "connected" : "offline";
  const linkTone: ChipTone =
    linkState === "connected" ? "ok" : linkState === "degraded" ? "warn" : "danger";
  const linkLabel =
    linkState === "connected" ? "Online" : linkState === "degraded" ? "Degraded" : "Offline";

  const armed = telemetry?.armed ?? false;
  const battery = telemetry?.battery.remaining ?? null;
  const batteryTone: ChipTone =
    battery === null
      ? "neutral"
      : battery * 100 <= 12
        ? "danger"
        : battery * 100 <= 25
          ? "warn"
          : "ok";
  const recording = state.snapshot?.recorder.recording ?? false;
  const sourceLabel = state.source === "ros2" ? "ROS 2" : state.sim ? "SIM" : "—";

  return (
    <header className="topbar">
      <div className="brand">
        <svg className="brand-mark" viewBox="0 0 32 32" aria-hidden="true">
          <path
            d="M16 5.5l3.6 6.2H26l-5.2 3.9 2 7.6-6.8-4.2-6.8 4.2 2-7.6L6 11.7h6.4z"
            fill="currentColor"
            opacity="0.9"
          />
          <circle cx="16" cy="15" r="1.8" fill="#05080d" />
        </svg>
        <div className="brand-text">
          <span className="brand-name">KESTREL</span>
          <span className="brand-sub">Mission control</span>
        </div>
      </div>

      <div className="topbar-chips" role="status" aria-live="polite">
        <Chip
          label="Link"
          value={linkLabel}
          tone={linkTone}
          dot
          title={state.snapshot?.link.url ?? "Dashboard to hub"}
        />
        <Chip
          label="Source"
          value={sourceLabel}
          tone={state.sim ? "warn" : "accent"}
          title={
            state.sim
              ? "Simulated telemetry from the built-in flight model — no aircraft is flying."
              : "Live telemetry from the ROS 2 gateway and PX4."
          }
        />
        <Chip label="Mode" value={telemetry ? modeLabel(telemetry.mode) : "—"} tone="accent" />
        <Chip
          label="Vehicle"
          value={armed ? "ARMED" : "DISARMED"}
          tone={armed ? "danger" : "neutral"}
          pulse={armed}
        />
        <Chip
          label="Battery"
          value={battery !== null && Number.isFinite(battery) ? formatPct(battery) : "—"}
          tone={batteryTone}
        />
      </div>

      <div className="topbar-right">
        {state.authEnabled ? (
          <span className="demo-badge" title={t(state.locale, "brand.sub")}>
            {roleLabel(state.locale, state.role)}
          </span>
        ) : null}
        {state.sim ? (
          <span className="demo-badge" title="Simulator mode: no real hardware">
            <span className="demo-dot" />
            DEMO TELEMETRY
          </span>
        ) : null}
        <time className="clock" dateTime={new Date(now).toISOString()}>
          {formatClock(now)}
        </time>
        <button
          type="button"
          className={`rec-btn ${recording ? "is-recording" : ""}`}
          onClick={onToggleRecord}
          aria-pressed={recording}
          title={recording ? "Stop the flight recorder" : "Start the flight recorder"}
        >
          <span className="rec-dot" aria-hidden="true" />
          <span>{recording ? "REC" : "REC"}</span>
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={() => store.setLocale(state.locale === "en" ? "fr" : "en")}
          aria-label="Toggle language"
          title="Language / Langue"
        >
          {state.locale.toUpperCase()}
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={onOpenHelp}
          aria-label="Open help and keyboard shortcuts"
          title="Help (? on the keyboard)"
        >
          ?
        </button>
      </div>
    </header>
  );
}
