import { useEffect, useRef } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { clamp, fromLocal, toLocal } from "@shared/geo.js";
import { formatCoord, formatDistance, niceStep } from "@shared/format.js";
import { missionExtent } from "@shared/mission.js";
import type { HomePoint, Mission, Telemetry } from "../lib/types";

const DEG = Math.PI / 180;
const MONO = '10px "SFMono-Regular", ui-monospace, Menlo, Consolas, monospace';

interface MapViewProps {
  telemetry: Telemetry | null;
  mission: Mission | null;
  home: HomePoint | null;
  history: Telemetry[];
  planMode: boolean;
  follow: boolean;
  planSummary: string;
  onAddWaypoint: (lat: number, lon: number) => void;
  onTogglePlan: () => void;
  onToggleFollow: () => void;
  onGoto: (lat: number, lon: number) => void;
}

interface ViewState {
  span: number;
  centerN: number;
  centerE: number;
  initialized: boolean;
}

export function MapView(props: MapViewProps) {
  const propsRef = useRef(props);
  propsRef.current = props;

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cursorRef = useRef<HTMLSpanElement | null>(null);
  const viewRef = useRef<ViewState>({
    span: 500,
    centerN: 0,
    centerE: 0,
    initialized: false,
  });
  const dragRef = useRef({
    active: false,
    moved: false,
    lastX: 0,
    lastY: 0,
    startX: 0,
    startY: 0,
  });
  const startedAtRef = useRef(0);

  const canvasPointToWorld = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const view = viewRef.current;
    const pxPerM = Math.min(rect.width, rect.height) / view.span;
    if (!Number.isFinite(pxPerM) || pxPerM <= 0) return null;
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    return {
      north: view.centerN + (rect.height / 2 - py) / pxPerM,
      east: view.centerE + (px - rect.width / 2) / pxPerM,
    };
  };

  // ---------------------------------------------------------------------
  // Render loop
  // ---------------------------------------------------------------------
  useEffect(() => {
    startedAtRef.current = performance.now();
    let frame = 0;

    const render = () => {
      const wrap = wrapRef.current;
      const canvas = canvasRef.current;
      if (!wrap || !canvas) {
        frame = window.requestAnimationFrame(render);
        return;
      }
      const width = wrap.clientWidth;
      const height = wrap.clientHeight;
      if (width < 20 || height < 20) {
        frame = window.requestAnimationFrame(render);
        return;
      }

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const pixelWidth = Math.round(width * dpr);
      const pixelHeight = Math.round(height * dpr);
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        frame = window.requestAnimationFrame(render);
        return;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const current = propsRef.current;
      const home = current.home;
      if (!home) {
        const empty = ctx.createLinearGradient(0, 0, 0, height);
        empty.addColorStop(0, "#081320");
        empty.addColorStop(1, "#050a11");
        ctx.fillStyle = empty;
        ctx.fillRect(0, 0, width, height);
        frame = window.requestAnimationFrame(render);
        return;
      }

      const view = viewRef.current;
      const telemetry = current.telemetry;
      const droneLocal =
        telemetry && Number.isFinite(telemetry.lat) && Number.isFinite(telemetry.lon)
          ? toLocal(home, { lat: telemetry.lat, lon: telemetry.lon })
          : null;

      if (!view.initialized) {
        view.initialized = true;
        const extent = missionExtent(current.mission, home);
        view.span = clamp(Math.max(260, extent.radiusM * 2.6), 120, 4000);
        view.centerN = droneLocal?.north ?? 0;
        view.centerE = droneLocal?.east ?? 0;
      }
      if (current.follow && droneLocal) {
        view.centerN = droneLocal.north;
        view.centerE = droneLocal.east;
      }

      const pxPerM = Math.min(width, height) / view.span;
      const cx = width / 2;
      const cy = height / 2;
      const toScreen = (north: number, east: number) => ({
        x: cx + (east - view.centerE) * pxPerM,
        y: cy - (north - view.centerN) * pxPerM,
      });

      // Backdrop
      const backdrop = ctx.createRadialGradient(
        cx,
        cy * 0.75,
        30,
        cx,
        cy,
        Math.max(width, height) * 0.9,
      );
      backdrop.addColorStop(0, "#0a1724");
      backdrop.addColorStop(1, "#050a11");
      ctx.fillStyle = backdrop;
      ctx.fillRect(0, 0, width, height);

      // Grid
      const step = niceStep(72 / pxPerM);
      const northMin = view.centerN - cy / pxPerM;
      const northMax = view.centerN + (height - cy) / pxPerM;
      const eastMin = view.centerE - cx / pxPerM;
      const eastMax = view.centerE + (width - cx) / pxPerM;

      ctx.lineWidth = 1;
      for (
        let east = Math.floor(eastMin / step) * step;
        east <= eastMax;
        east += step
      ) {
        const { x } = toScreen(0, east);
        ctx.strokeStyle =
          Math.abs(east) < 0.5
            ? "rgba(67,211,255,0.14)"
            : "rgba(120,170,220,0.07)";
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
      }
      for (
        let north = Math.floor(northMin / step) * step;
        north <= northMax;
        north += step
      ) {
        const { y } = toScreen(north, 0);
        ctx.strokeStyle =
          Math.abs(north) < 0.5
            ? "rgba(67,211,255,0.14)"
            : "rgba(120,170,220,0.07)";
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }

      ctx.font = MONO;
      ctx.textBaseline = "bottom";
      ctx.fillStyle = "rgba(120,145,175,0.5)";
      for (
        let east = Math.floor(eastMin / (step * 2)) * step * 2;
        east <= eastMax;
        east += step * 2
      ) {
        const { x } = toScreen(0, east);
        if (x < 46 || x > width - 46) continue;
        ctx.textAlign = "center";
        ctx.fillText(`${Math.round(east)} m`, x, height - 5);
      }
      ctx.textAlign = "left";
      for (
        let north = Math.floor(northMin / (step * 2)) * step * 2;
        north <= northMax;
        north += step * 2
      ) {
        const { y } = toScreen(north, 0);
        if (y < 24 || y > height - 30) continue;
        ctx.fillText(`${Math.round(north)} m`, 6, y - 3);
      }

      // Geofence
      const fence = current.mission?.fence;
      if (fence?.enabled) {
        const origin = toScreen(0, 0);
        const radius = fence.maxRadius * pxPerM;
        ctx.save();
        ctx.beginPath();
        ctx.arc(origin.x, origin.y, radius, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(255,184,102,0.045)";
        ctx.fill();
        ctx.setLineDash([6, 7]);
        ctx.strokeStyle = "rgba(255,184,102,0.5)";
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.restore();
      }

      // Flight trail
      const trail = current.history.slice(-320);
      if (trail.length > 1) {
        ctx.beginPath();
        trail.forEach((sample, index) => {
          const local = toLocal(home, sample);
          const point = toScreen(local.north, local.east);
          if (index === 0) ctx.moveTo(point.x, point.y);
          else ctx.lineTo(point.x, point.y);
        });
        ctx.strokeStyle = "rgba(67,211,255,0.32)";
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }

      // Mission path and waypoints
      const waypoints = (current.mission?.waypoints ?? [])
        .map((waypoint, index) => ({
          waypoint,
          index,
          local: toLocal(home, waypoint),
        }))
        .filter((item) => Number.isFinite(item.local.north));

      if (waypoints.length > 1) {
        ctx.beginPath();
        waypoints.forEach((item, index) => {
          const point = toScreen(item.local.north, item.local.east);
          if (index === 0) ctx.moveTo(point.x, point.y);
          else ctx.lineTo(point.x, point.y);
        });
        ctx.strokeStyle = "rgba(67,211,255,0.7)";
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }

      const activeSeq =
        current.telemetry?.mission?.active === true
          ? current.telemetry.mission.currentSeq
          : -1;
      const pulse = 0.5 + 0.5 * Math.sin((performance.now() - startedAtRef.current) / 420);

      for (const item of waypoints) {
        const point = toScreen(item.local.north, item.local.east);
        if (
          point.x < -40 ||
          point.x > width + 40 ||
          point.y < -40 ||
          point.y > height + 40
        ) {
          continue;
        }
        const active = item.index === activeSeq;
        if (active) {
          ctx.beginPath();
          ctx.arc(point.x, point.y, 14 + pulse * 7, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(67,211,255,${0.4 - pulse * 0.25})`;
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(point.x, point.y, 10, 0, Math.PI * 2);
        ctx.fillStyle = active ? "#43d3ff" : "rgba(8,16,26,0.94)";
        ctx.fill();
        ctx.strokeStyle = active ? "#d8f6ff" : "rgba(67,211,255,0.8)";
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.fillStyle = active ? "#04121a" : "#dff4ff";
        ctx.font = '600 10px "SFMono-Regular", ui-monospace, monospace';
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(item.index + 1), point.x, point.y + 0.5);

        ctx.fillStyle = "rgba(200,225,245,0.65)";
        ctx.font = MONO;
        ctx.textBaseline = "top";
        ctx.fillText(`${Math.round(item.waypoint.altRel)} m`, point.x, point.y + 13);
      }

      // Home
      const homePoint = toScreen(0, 0);
      ctx.save();
      ctx.fillStyle = "#05080d";
      ctx.beginPath();
      ctx.arc(homePoint.x, homePoint.y, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.6)";
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(homePoint.x - 14, homePoint.y);
      ctx.lineTo(homePoint.x - 11, homePoint.y);
      ctx.moveTo(homePoint.x + 11, homePoint.y);
      ctx.lineTo(homePoint.x + 14, homePoint.y);
      ctx.moveTo(homePoint.x, homePoint.y - 14);
      ctx.lineTo(homePoint.x, homePoint.y - 11);
      ctx.moveTo(homePoint.x, homePoint.y + 11);
      ctx.lineTo(homePoint.x, homePoint.y + 14);
      ctx.stroke();
      ctx.fillStyle = "#e8f0fa";
      ctx.font = '600 10px "SFMono-Regular", ui-monospace, monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("H", homePoint.x, homePoint.y + 0.5);
      ctx.restore();

      // Aircraft
      if (droneLocal && current.telemetry) {
        const point = toScreen(droneLocal.north, droneLocal.east);
        const vn = current.telemetry.vn;
        const ve = current.telemetry.ve;
        const speed = Math.hypot(vn, ve);
        if (speed > 0.4) {
          const length = Math.min(74, 14 + speed * 5);
          ctx.beginPath();
          ctx.moveTo(point.x, point.y);
          ctx.lineTo(
            point.x + (ve / speed) * length,
            point.y - (vn / speed) * length,
          );
          ctx.strokeStyle = "rgba(56,224,165,0.6)";
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }

        ctx.save();
        ctx.translate(point.x, point.y);
        ctx.beginPath();
        ctx.arc(0, 0, 18, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(67,211,255,0.1)";
        ctx.fill();
        ctx.rotate(current.telemetry.heading * DEG);
        ctx.beginPath();
        ctx.moveTo(0, -13);
        ctx.lineTo(9, 9);
        ctx.lineTo(0, 4);
        ctx.lineTo(-9, 9);
        ctx.closePath();
        ctx.fillStyle = "#e8f0fa";
        ctx.fill();
        ctx.strokeStyle = "#43d3ff";
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.restore();

        ctx.fillStyle = "rgba(232,240,250,0.92)";
        ctx.font = '600 10px "SFMono-Regular", ui-monospace, monospace';
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(
          `${Math.round(current.telemetry.altRel)} m`,
          point.x + 16,
          point.y - 16,
        );
      }

      // Scale bar
      const desired = Math.min(120, width * 0.2);
      const barMeters = niceStep(desired / pxPerM);
      const barPx = barMeters * pxPerM;
      const bx = 14;
      const by = height - 20;
      ctx.strokeStyle = "rgba(232,240,250,0.65)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + barPx, by);
      ctx.moveTo(bx, by - 4);
      ctx.lineTo(bx, by + 4);
      ctx.moveTo(bx + barPx, by - 4);
      ctx.lineTo(bx + barPx, by + 4);
      ctx.stroke();
      ctx.fillStyle = "rgba(232,240,250,0.75)";
      ctx.font = MONO;
      ctx.textAlign = "left";
      ctx.textBaseline = "bottom";
      ctx.fillText(formatDistance(barMeters), bx, by - 7);

      // North arrow
      ctx.save();
      ctx.translate(width - 24, 30);
      ctx.fillStyle = "rgba(232,240,250,0.8)";
      ctx.beginPath();
      ctx.moveTo(0, -10);
      ctx.lineTo(5, 5);
      ctx.lineTo(0, 1);
      ctx.lineTo(-5, 5);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "rgba(143,166,194,0.9)";
      ctx.font = "9px ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.fillText("N", 0, 7);
      ctx.restore();

      frame = window.requestAnimationFrame(render);
    };

    frame = window.requestAnimationFrame(render);
    return () => window.cancelAnimationFrame(frame);
  }, []);

  // ---------------------------------------------------------------------
  // Interaction
  // ---------------------------------------------------------------------
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const view = viewRef.current;
      const pxPerM = Math.min(rect.width, rect.height) / view.span;
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      const worldN = view.centerN + (rect.height / 2 - py) / pxPerM;
      const worldE = view.centerE + (px - rect.width / 2) / pxPerM;
      const factor = Math.exp(event.deltaY * 0.0012);
      view.span = clamp(view.span * factor, 80, 6000);
      const nextPxPerM = Math.min(rect.width, rect.height) / view.span;
      view.centerN = worldN - (rect.height / 2 - py) / nextPxPerM;
      view.centerE = worldE - (px - rect.width / 2) / nextPxPerM;
      if (propsRef.current.follow) propsRef.current.onToggleFollow();
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, []);

  const updateCursor = (clientX: number, clientY: number) => {
    const world = canvasPointToWorld(clientX, clientY);
    const home = propsRef.current.home;
    if (!world || !home) return;
    const point = fromLocal(home, world);
    if (cursorRef.current) {
      cursorRef.current.textContent = formatCoord(point.lat, point.lon, 5);
    }
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(event.pointerId);
    dragRef.current = {
      active: true,
      moved: false,
      lastX: event.clientX,
      lastY: event.clientY,
      startX: event.clientX,
      startY: event.clientY,
    };
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    updateCursor(event.clientX, event.clientY);
    const drag = dragRef.current;
    if (!drag.active) return;
    const dx = event.clientX - drag.lastX;
    const dy = event.clientY - drag.lastY;
    drag.lastX = event.clientX;
    drag.lastY = event.clientY;
    if (
      Math.abs(event.clientX - drag.startX) + Math.abs(event.clientY - drag.startY) >
      4
    ) {
      drag.moved = true;
    }
    const wrap = wrapRef.current;
    if (!wrap) return;
    const pxPerM = Math.min(wrap.clientWidth, wrap.clientHeight) / viewRef.current.span;
    if (!Number.isFinite(pxPerM) || pxPerM <= 0) return;
    viewRef.current.centerE -= dx / pxPerM;
    viewRef.current.centerN += dy / pxPerM;
    if (propsRef.current.follow) propsRef.current.onToggleFollow();
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    drag.active = false;
    if (drag.moved) return;
    const world = canvasPointToWorld(event.clientX, event.clientY);
    const home = propsRef.current.home;
    if (!world || !home) return;
    if (propsRef.current.planMode) {
      const point = fromLocal(home, world);
      propsRef.current.onAddWaypoint(point.lat, point.lon);
    }
  };

  const zoom = (factor: number) => {
    viewRef.current.span = clamp(viewRef.current.span * factor, 80, 6000);
  };

  const fitView = () => {
    const current = propsRef.current;
    const home = current.home;
    if (!home) return;
    const extent = missionExtent(current.mission, home);
    const drone = current.telemetry
      ? toLocal(home, { lat: current.telemetry.lat, lon: current.telemetry.lon })
      : null;
    const droneRadius = drone ? Math.hypot(drone.north, drone.east) : 0;
    const radius = Math.max(extent.radiusM, droneRadius, 120);
    viewRef.current.span = clamp(radius * 2.8, 150, 5000);
    viewRef.current.centerN = 0;
    viewRef.current.centerE = 0;
    if (current.follow) current.onToggleFollow();
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLCanvasElement>) => {
    const view = viewRef.current;
    const stepM = view.span * 0.12;
    switch (event.key) {
      case "ArrowUp":
        view.centerN += stepM;
        break;
      case "ArrowDown":
        view.centerN -= stepM;
        break;
      case "ArrowLeft":
        view.centerE -= stepM;
        break;
      case "ArrowRight":
        view.centerE += stepM;
        break;
      case "+":
      case "=":
        zoom(0.8);
        break;
      case "-":
        zoom(1.25);
        break;
      case "f":
        props.onToggleFollow();
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  return (
    <section className="panel map-panel" aria-label="Mission map">
      <header className="panel-head">
        <h2>Map</h2>
        <div className="map-head-meta">
          <span className={`pill ${props.planMode ? "accent" : ""}`}>
            {props.planMode ? "Plan mode" : props.planSummary}
          </span>
        </div>
      </header>

      <div className={`map-shell ${props.planMode ? "is-planning" : ""}`} ref={wrapRef}>
        <canvas
          ref={canvasRef}
          className="map-canvas"
          role="img"
          tabIndex={0}
          aria-label={`Mission map. ${
            props.home
              ? `Home at ${formatCoord(props.home.lat, props.home.lon, 5)}.`
              : "Waiting for a home position."
          } ${props.planSummary}. ${props.planMode ? "Plan mode: click to add a waypoint." : ""}`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerLeave={() => {
            if (cursorRef.current) cursorRef.current.textContent = "—";
          }}
          onDoubleClick={(event) => {
            if (props.planMode) return;
            const world = canvasPointToWorld(event.clientX, event.clientY);
            const home = props.home;
            if (!world || !home) return;
            const point = fromLocal(home, world);
            props.onGoto(point.lat, point.lon);
          }}
          onKeyDown={onKeyDown}
        />

        <div className="map-controls">
          <button type="button" onClick={() => zoom(0.8)} aria-label="Zoom in" title="Zoom in">
            +
          </button>
          <button type="button" onClick={() => zoom(1.25)} aria-label="Zoom out" title="Zoom out">
            −
          </button>
          <span className="map-control-divider" aria-hidden="true" />
          <button
            type="button"
            className={props.follow ? "is-active" : ""}
            onClick={props.onToggleFollow}
            aria-pressed={props.follow}
            aria-label="Follow the aircraft"
            title="Follow the aircraft (F)"
          >
            ◎
          </button>
          <button type="button" onClick={fitView} aria-label="Fit mission" title="Fit mission">
            ⤢
          </button>
          <button
            type="button"
            className={props.planMode ? "is-active" : ""}
            onClick={props.onTogglePlan}
            aria-pressed={props.planMode}
            aria-label="Toggle waypoint planning"
            title="Add waypoints on the map (P)"
          >
            ✎
          </button>
        </div>

        {props.planMode ? (
          <div className="map-hint">
            Click the map to drop a waypoint <kbd>Esc</kbd> to exit
          </div>
        ) : null}

        {!props.home ? (
          <div className="map-empty">
            <strong>Waiting for a home position</strong>
            <span>
              The map appears as soon as the vehicle reports a position — start SITL
              or let the simulator boot.
            </span>
          </div>
        ) : null}

        <div className="map-readout" aria-live="off">
          <span className="map-readout-label">Cursor</span>
          <span ref={cursorRef}>—</span>
        </div>
      </div>
    </section>
  );
}
