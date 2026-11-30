import type { GcsState } from "../lib/store";

export function StatusBar({ state }: { state: GcsState }) {
  const link = state.snapshot?.link;
  return (
    <footer className="statusbar">
      <div className="status-left">
        <kbd>?</kbd>
        <span>help</span>
        <span className="sep">·</span>
        <kbd>A</kbd>
        <span>arm</span>
        <kbd>T</kbd>
        <span>takeoff</span>
        <kbd>R</kbd>
        <span>return</span>
        <kbd>P</kbd>
        <span>plan</span>
      </div>
      <div className="status-right">
        <span className="status-source">
          {state.source === "ros2"
            ? `ROS 2 gateway · ${link?.url ?? "not connected"}`
            : "Built-in simulator · deterministic flight model"}
        </span>
        {link?.latencyMs != null ? (
          <>
            <span className="sep">·</span>
            <span>{Math.round(link.latencyMs)} ms gateway</span>
          </>
        ) : null}
        <span className="sep">·</span>
        <span>{state.tps} Hz telemetry</span>
        <span className="sep">·</span>
        <span>v{state.version || "1.0.0"}</span>
      </div>
    </footer>
  );
}
