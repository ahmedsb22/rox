import { useEffect, useRef } from "react";
import { formatAltitude, formatHeading, formatSpeed } from "@shared/format.js";
import { drawPfd, type PfdState } from "../lib/pfd";
import type { Telemetry } from "../lib/types";

const ZERO: PfdState = {
  pitch: 0,
  roll: 0,
  heading: 0,
  altRel: 0,
  speed: 0,
  vsi: 0,
};

export function PrimaryFlightDisplay({ telemetry }: { telemetry: Telemetry | null }) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const targetRef = useRef<PfdState>(ZERO);
  const smoothRef = useRef<PfdState>(ZERO);
  const liveRef = useRef(false);

  useEffect(() => {
    liveRef.current = Boolean(telemetry);
    if (!telemetry) return;
    targetRef.current = {
      pitch: (telemetry.pitch * 180) / Math.PI,
      roll: (telemetry.roll * 180) / Math.PI,
      heading: telemetry.heading,
      altRel: telemetry.altRel,
      speed: telemetry.groundSpeed,
      vsi: telemetry.climbRate,
    };
  }, [telemetry]);

  useEffect(() => {
    let frame = 0;
    const render = () => {
      const wrap = wrapRef.current;
      const canvas = canvasRef.current;
      if (wrap && canvas) {
        const width = wrap.clientWidth;
        const height = wrap.clientHeight;
        if (width > 0 && height > 0) {
          const dpr = Math.min(2, window.devicePixelRatio || 1);
          const pixelWidth = Math.round(width * dpr);
          const pixelHeight = Math.round(height * dpr);
          if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
            canvas.width = pixelWidth;
            canvas.height = pixelHeight;
          }
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            const target = targetRef.current;
            const smooth = smoothRef.current;
            const ease = 0.18;
            smooth.pitch += (target.pitch - smooth.pitch) * ease;
            smooth.roll += (target.roll - smooth.roll) * ease;
            const headingDelta = ((target.heading - smooth.heading + 540) % 360) - 180;
            smooth.heading = (smooth.heading + headingDelta * ease + 360) % 360;
            smooth.altRel += (target.altRel - smooth.altRel) * ease;
            smooth.speed += (target.speed - smooth.speed) * ease;
            smooth.vsi += (target.vsi - smooth.vsi) * ease;
            drawPfd(ctx, width, height, smooth, liveRef.current);
          }
        }
      }
      frame = window.requestAnimationFrame(render);
    };
    frame = window.requestAnimationFrame(render);
    return () => window.cancelAnimationFrame(frame);
  }, []);

  const climb = telemetry?.climbRate ?? 0;
  const vsiLabel = Number.isFinite(climb)
    ? `${climb >= 0 ? "+" : ""}${climb.toFixed(1)} m/s`
    : "—";

  return (
    <section className="panel pfd-panel" aria-label="Primary flight display">
      <div className="panel-head pfd-head">
        <h2>Attitude</h2>
        <span className="pfd-mode">{telemetry ? telemetry.mode : "NO DATA"}</span>
      </div>
      <div className="pfd">
        <div className="pfd-canvas-wrap" ref={wrapRef}>
          <canvas
            ref={canvasRef}
            className="pfd-canvas"
            role="img"
            aria-label={
              telemetry
                ? `Attitude display: heading ${formatHeading(telemetry.heading)}, altitude ${formatAltitude(telemetry.altRel)}, ground speed ${formatSpeed(telemetry.groundSpeed)}`
                : "Attitude display waiting for telemetry"
            }
          />
          {!telemetry ? (
            <div className="pfd-empty">
              <svg viewBox="0 0 48 48" aria-hidden="true">
                <circle cx="24" cy="24" r="16" fill="none" stroke="currentColor" strokeWidth="1.5" />
                <path d="M8 24h32M24 8v32" stroke="currentColor" strokeWidth="0.7" opacity="0.35" />
                <path d="M24 14v20M16 24h16" stroke="currentColor" strokeWidth="1.6" />
              </svg>
              <strong>No telemetry yet</strong>
              <span>The simulator starts automatically. For SITL, launch the stack and gateway.</span>
            </div>
          ) : null}
        </div>
        <dl className="pfd-footer">
          <div>
            <dt>HDG</dt>
            <dd>{telemetry ? formatHeading(telemetry.heading) : "—"}</dd>
          </div>
          <div>
            <dt>ALT</dt>
            <dd>{telemetry ? formatAltitude(telemetry.altRel) : "—"}</dd>
          </div>
          <div>
            <dt>GS</dt>
            <dd>{telemetry ? formatSpeed(telemetry.groundSpeed) : "—"}</dd>
          </div>
          <div>
            <dt>V/S</dt>
            <dd className={climb < -6 ? "is-alert" : climb > 0 ? "is-up" : ""}>{vsiLabel}</dd>
          </div>
        </dl>
      </div>
    </section>
  );
}
