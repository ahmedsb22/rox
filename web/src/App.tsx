import { useCallback, useEffect, useMemo, useState } from "react";
import { formatDistance, formatDuration } from "@shared/format.js";
import { ConfirmDialog, type ConfirmSpec } from "./components/ConfirmDialog";
import { EventLog } from "./components/EventLog";
import { FlightControls } from "./components/FlightControls";
import { Login } from "./components/Login";
import { MapView } from "./components/MapView";
import { MissionPlanner } from "./components/MissionPlanner";
import { Onboarding } from "./components/Onboarding";
import { PrimaryFlightDisplay } from "./components/PrimaryFlightDisplay";
import { StatusBar } from "./components/StatusBar";
import { TelemetryPanel } from "./components/TelemetryPanel";
import { Toasts } from "./components/Toasts";
import { TopBar } from "./components/TopBar";
import { store, useGcs } from "./lib/store";
import { useMissionDraft } from "./lib/useMissionDraft";
import type { CommandAction, HomePoint } from "./lib/types";

export default function App() {
  const state = useGcs();
  const { telemetry, snapshot } = state;
  const limits = snapshot?.limits ?? {
    maxAltRel: 120,
    maxGroundSpeed: 25,
    geofenceRadiusM: 300,
    lowBatteryPct: 25,
    criticalBatteryPct: 12,
    minSatellites: 6,
    linkWarnMs: 1500,
    linkLostMs: 3000,
  };
  const online = state.connection === "open";
  const canFly = state.role !== "viewer";

  const home: HomePoint | null =
    telemetry?.home ?? snapshot?.mission?.home ?? snapshot?.config?.home ?? null;

  const missionApi = useMissionDraft(snapshot?.mission ?? null, home);
  const { draft, verdict } = missionApi;

  const [takeoffAlt, setTakeoffAlt] = useState(20);
  const [confirm, setConfirm] = useState<ConfirmSpec | null>(null);

  const runCommand = useCallback(
    (action: CommandAction, params: Record<string, unknown> = {}) => {
      store.command(action, params);
    },
    [],
  );

  const requestCommand = useCallback(
    (action: CommandAction, params: Record<string, unknown> = {}) => {
      if (action === "terminate") {
        setConfirm({
          title: "Terminate flight",
          body: "Motors stop immediately and the aircraft will fall. This is irreversible and must only be used when people or property are in immediate danger.",
          confirmLabel: "Terminate",
          tone: "danger",
          typeToConfirm: "TERMINATE",
          onConfirm: () => {
            setConfirm(null);
            runCommand("terminate", { confirm: "TERMINATE" });
          },
        });
        return;
      }
      if (action === "arm") {
        setConfirm({
          title: "Arm the aircraft",
          body: "Motors become live immediately. Confirm the vehicle is secured, the mission area is clear, and the propeller path is unobstructed.",
          confirmLabel: "Arm motors",
          tone: "primary",
          onConfirm: () => {
            setConfirm(null);
            runCommand("arm");
          },
        });
        return;
      }
      if (action === "disarm") {
        setConfirm({
          title: "Disarm the aircraft",
          body: "Only possible after touchdown. The motors stop and the vehicle returns to an idle state.",
          confirmLabel: "Disarm",
          tone: "primary",
          onConfirm: () => {
            setConfirm(null);
            runCommand("disarm");
          },
        });
        return;
      }
      if (action === "takeoff") {
        setConfirm({
          title: "Take off",
          body: `The aircraft climbs to ${takeoffAlt} m above home and holds there. Clear the area under the vehicle before confirming.`,
          confirmLabel: "Take off",
          tone: "primary",
          onConfirm: () => {
            setConfirm(null);
            runCommand("takeoff", { altRel: takeoffAlt });
          },
        });
        return;
      }
      if (action === "land") {
        setConfirm({
          title: "Land now",
          body: "The aircraft descends at its current position and disarms after touchdown.",
          confirmLabel: "Land",
          tone: "primary",
          onConfirm: () => {
            setConfirm(null);
            runCommand("land");
          },
        });
        return;
      }
      if (action === "rtl") {
        setConfirm({
          title: "Return to home",
          body: "The mission is aborted. The aircraft flies to the home point and lands automatically.",
          confirmLabel: "Return home",
          tone: "danger",
          onConfirm: () => {
            setConfirm(null);
            runCommand("rtl");
          },
        });
        return;
      }
      runCommand(action, params);
    },
    [runCommand, takeoffAlt],
  );

  const requestMissionStart = useCallback(() => {
    if (!draft || !verdict?.valid) {
      store.toast(
        "error",
        "Mission is not flyable",
        verdict?.errors[0]?.message ?? "Add at least one valid waypoint.",
      );
      return;
    }
    setConfirm({
      title: "Start mission",
      body: `${draft.waypoints.length} waypoint${
        draft.waypoints.length === 1 ? "" : "s"
      } · ${formatDistance(verdict.stats.distanceM)} · about ${formatDuration(
        verdict.stats.durationS,
      )}. The aircraft will fly the plan autonomously in Offboard mode.`,
      confirmLabel: "Start mission",
      tone: "primary",
      onConfirm: () => {
        setConfirm(null);
        store.runMission(draft);
      },
    });
  }, [draft, verdict]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const key = event.key.toLowerCase();

      if (key === "escape") {
        store.setPlanMode(false);
        store.setHelpOpen(false);
        setConfirm(null);
        return;
      }
      if (confirm) return;

      switch (key) {
        case "?":
          store.setHelpOpen(true);
          break;
        case "a":
          requestCommand(telemetry?.armed ? "disarm" : "arm");
          break;
        case "t":
          if (telemetry?.armed && telemetry.landed) requestCommand("takeoff");
          break;
        case "l":
          if (telemetry?.armed && !telemetry.landed) requestCommand("land");
          break;
        case "r":
          if (telemetry?.armed && !telemetry.landed) requestCommand("rtl");
          break;
        case "h":
          if (telemetry?.armed) runCommand("hold");
          break;
        case "p":
          store.setPlanMode(!state.planMode);
          break;
        case "f":
          store.setFollow(!state.follow);
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirm, requestCommand, runCommand, state.follow, state.planMode, telemetry]);

  const missionSummary = useMemo(() => {
    if (!verdict) return "No mission";
    return `${verdict.stats.count} wp · ${formatDistance(verdict.stats.distanceM)}`;
  }, [verdict]);

  return (
    <div className="app">
      <TopBar
        state={state}
        telemetry={telemetry}
        onOpenHelp={() => store.setHelpOpen(true)}
        onToggleRecord={() => store.toggleRecording()}
      />

      <main className="workspace">
        <section className="column column-left" aria-label="Instruments and flight controls">
          <PrimaryFlightDisplay telemetry={telemetry} />
          <FlightControls
            telemetry={telemetry}
            limits={limits}
            online={online && canFly}
            missionValid={Boolean(verdict?.valid)}
            mission={draft}
            takeoffAlt={takeoffAlt}
            onTakeoffAltChange={setTakeoffAlt}
            onCommand={requestCommand}
            onStartMission={requestMissionStart}
            onPauseMission={() => runCommand("mission.pause")}
            onResumeMission={() => runCommand("mission.resume")}
            onStopMission={() => runCommand("mission.stop")}
            sim={state.sim}
            onFault={(fault) => store.injectFault(fault)}
            onResetSim={() => store.resetSim()}
          />
        </section>

        <section className="column column-center" aria-label="Map and mission plan">
          <MapView
            telemetry={telemetry}
            mission={draft}
            home={home}
            history={state.history}
            planMode={state.planMode}
            follow={state.follow}
            onAddWaypoint={missionApi.addWaypoint}
            onTogglePlan={() => store.setPlanMode(!state.planMode)}
            onToggleFollow={() => store.setFollow(!state.follow)}
            onGoto={(lat, lon) =>
              requestCommand("goto", { lat, lon, altRel: takeoffAlt })
            }
            planSummary={missionSummary}
          />
          <MissionPlanner
            mission={draft}
            verdict={verdict}
            dirty={missionApi.dirty}
            savedAt={missionApi.savedAt}
            planMode={state.planMode}
            telemetry={telemetry}
            online={online}
            onUpdate={missionApi.update}
            onAdd={() => {
              const lat = telemetry?.lat ?? home?.lat;
              const lon = telemetry?.lon ?? home?.lon;
              if (typeof lat === "number" && typeof lon === "number") {
                missionApi.addWaypoint(lat, lon);
              }
            }}
            onRemove={missionApi.removeWaypoint}
            onPatch={missionApi.patchWaypoint}
            onClear={missionApi.clearWaypoints}
            onTogglePlan={() => store.setPlanMode(!state.planMode)}
            onSave={() => draft && store.saveMission(draft)}
            onRun={requestMissionStart}
            onPause={() => runCommand("mission.pause")}
            onStop={() => runCommand("mission.stop")}
            onFlyTo={(lat, lon, altRel) =>
              requestCommand("goto", { lat, lon, altRel })
            }
          />
        </section>

        <section className="column column-right" aria-label="Telemetry and events">
          <TelemetryPanel
            telemetry={telemetry}
            snapshot={snapshot}
            history={state.history}
            telemetryAt={state.telemetryAt}
            limits={limits}
          />
          <EventLog events={state.events} />
        </section>
      </main>

      <StatusBar state={state} />

      <Toasts
        toasts={state.toasts}
        onDismiss={(id) => store.dismissToast(id)}
      />

      <ConfirmDialog
        spec={confirm}
        onCancel={() => setConfirm(null)}
        onConfirm={(spec) => spec.onConfirm()}
      />

      {state.authEnabled && !store.hasToken ? <Login /> : null}

      {!state.onboarded || state.helpOpen ? (
        <Onboarding
          onClose={() => store.completeOnboarding()}
          firstRun={!state.onboarded}
        />
      ) : null}
    </div>
  );
}
