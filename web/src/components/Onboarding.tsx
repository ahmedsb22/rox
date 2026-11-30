import { useEffect, useRef } from "react";

const SHORTCUTS: Array<[string, string]> = [
  ["A", "Arm / disarm"],
  ["T", "Take off"],
  ["L", "Land"],
  ["R", "Return to home"],
  ["H", "Hold position"],
  ["P", "Plan mode (click map)"],
  ["F", "Follow the aircraft"],
  ["?", "This help"],
  ["Esc", "Cancel / exit plan mode"],
];

export function Onboarding({
  onClose,
  firstRun,
}: {
  onClose: () => void;
  firstRun: boolean;
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div className="modal-backdrop">
      <div
        className="modal onboarding"
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
      >
        <div className="onboarding-head">
          <div>
            <p className="eyebrow">PX4 · ROS 2 · uXRCE-DDS</p>
            <h2 id="onboarding-title">
              {firstRun ? "Welcome to Kestrel mission control" : "Help & shortcuts"}
            </h2>
            <p className="modal-body">
              Plan a mission on the map, fly it through PX4, and watch a second,
              independent safety layer supervise the flight. Everything you see is
              either the built-in simulator or live SITL telemetry.
            </p>
          </div>
          <span className={`mode-badge ${firstRun ? "" : "is-help"}`}>
            {firstRun ? "First run" : "Help"}
          </span>
        </div>

        <div className="onboarding-grid">
          <section>
            <h3>
              <span className="step">01</span> Pick a telemetry source
            </h3>
            <p>
              <strong>DEMO</strong> runs a deterministic flight model inside the
              hub — perfect for learning the interface or demoing without a drone.
            </p>
            <p>
              <strong>SITL</strong> joins PX4 + Gazebo through the ROS 2 gateway.
              Start the whole stack in Ubuntu/WSL:
            </p>
            <pre>
              <code>bash infra/run/start-stack.sh</code>
            </pre>
            <p className="muted">
              The badge next to the clock tells you which source is active. A
              “DEMO TELEMETRY” badge means no aircraft is flying.
            </p>
          </section>

          <section>
            <h3>
              <span className="step">02</span> Draw the mission
            </h3>
            <p>
              Press <kbd>P</kbd> (or “＋ Waypoint”) then click the map. Each
              waypoint gets the plan’s default altitude and speed — tune them in
              the mission list.
            </p>
            <p>
              Validation is instant: altitude ceilings, the geofence and speed
              limits are checked as you type. Autosave keeps drafts; <kbd>Start
              mission</kbd> unlocks when the plan is flyable.
            </p>
            <p className="muted">
              Missions fly in PX4 Offboard mode, so the laptop owns the path and
              PX4 still applies its own failsafes.
            </p>
          </section>

          <section>
            <h3>
              <span className="step">03</span> Fly and supervise
            </h3>
            <p>
              The preflight checklist must be green before arming. Arm, take off
              and start the mission; <kbd>R</kbd> returns home at any time.
            </p>
            <p>
              The safety supervisor watches battery, GNSS, estimator health, the
              geofence and the telemetry link. Critical conditions raise an alert
              and can trigger an automatic return — the event log records both the
              cause and the action.
            </p>
            <p className="muted">
              Flight recordings (NDJSON) can be downloaded from{" "}
              <code>/api/recordings</code> for post-flight analysis.
            </p>
          </section>
        </div>

        <div className="shortcut-strip">
          {SHORTCUTS.map(([key, label]) => (
            <span key={key} className="shortcut">
              <kbd>{key}</kbd>
              {label}
            </span>
          ))}
        </div>

        <div className="modal-actions">
          <button type="button" className="btn btn-primary" ref={closeRef} onClick={onClose}>
            {firstRun ? "Enter mission control" : "Close"}
          </button>
        </div>
      </div>
    </div>
  );
}
