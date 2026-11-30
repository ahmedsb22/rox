/**
 * Safety supervisor rules.
 *
 * This module is deliberately independent of the flight controller and of the
 * transport: it takes a telemetry frame plus the configured envelope and
 * returns advisory/critical alerts and the corrective actions the server is
 * allowed to take. Keeping it pure makes the automation auditable and testable.
 */

import { haversine } from "./geo.js";

export const SAFETY_DEFAULTS = Object.freeze({
  maxAltRel: 120,
  maxGroundSpeed: 25,
  geofenceRadiusM: 300,
  lowBatteryPct: 25,
  criticalBatteryPct: 12,
  minSatellites: 6,
  linkWarnMs: 1500,
  linkLostMs: 3000,
  autoRtlOnBattery: true,
  autoRtlOnGeofence: true,
});

export const SEVERITY_RANK = Object.freeze({
  info: 0,
  warning: 1,
  critical: 2,
});

const SEVERITIES = new Set(["info", "warning", "critical"]);

function alert(code, severity, title, detail) {
  return {
    code,
    severity: SEVERITIES.has(severity) ? severity : "warning",
    title,
    detail,
  };
}

function highestLevel(alerts) {
  let level = "nominal";
  for (const item of alerts) {
    if (item.severity === "critical") return "critical";
    if (item.severity === "warning") level = "warning";
  }
  return level;
}

/**
 * @param {object} input
 * @param {object|null} input.telemetry Latest vehicle frame.
 * @param {object|null} input.mission Active mission (for the geofence envelope).
 * @param {object} [input.limits] Envelope overrides.
 * @param {{state?: string, lastAt?: number}} [input.link] Dashboard/gateway link.
 * @param {number} [input.now] Injectable clock, milliseconds.
 * @returns {{level: "nominal"|"warning"|"critical",
 *   alerts: Array<{code: string, severity: string, title: string, detail: string}>,
 *   actions: Array<{action: string, code: string, reason: string}>}}
 */
export function evaluateSafety({
  telemetry,
  mission = null,
  limits = {},
  link = {},
  now = Date.now(),
} = {}) {
  const cfg = { ...SAFETY_DEFAULTS, ...(limits ?? {}) };
  const alerts = [];
  const actions = [];

  if (!telemetry) {
    return {
      level: "nominal",
      alerts: [
        alert(
          "telemetry.waiting",
          "info",
          "Waiting for telemetry",
          "Start the built-in simulator or connect the ROS 2 gateway.",
        ),
      ],
      actions,
    };
  }

  const armed = telemetry.armed === true;
  const airborne = armed && telemetry.landed === false;

  // --- Link health -------------------------------------------------------
  const lastAt = Number.isFinite(link.lastAt)
    ? link.lastAt
    : Number.isFinite(telemetry.t)
      ? telemetry.t
      : now;
  const ageMs = Math.max(0, now - lastAt);
  if (link.state === "offline" || ageMs > cfg.linkLostMs) {
    alerts.push(
      alert(
        "link.lost",
        "critical",
        "Telemetry link lost",
        `No vehicle data for ${(ageMs / 1000).toFixed(1)} s.`,
      ),
    );
    actions.push({
      action: "rtl",
      code: "link-lost",
      reason: "Telemetry link lost",
    });
  } else if (link.state === "degraded" || ageMs > cfg.linkWarnMs) {
    alerts.push(
      alert(
        "link.degraded",
        "warning",
        "Telemetry link degraded",
        `Last frame ${(ageMs / 1000).toFixed(1)} s ago.`,
      ),
    );
  }

  // --- Estimator ---------------------------------------------------------
  if (telemetry.ekf && telemetry.ekf.ok === false) {
    alerts.push(
      alert(
        "ekf.unhealthy",
        armed ? "critical" : "warning",
        "Estimator unhealthy",
        "EKF2 is not reporting a healthy position estimate. Flight is unsafe.",
      ),
    );
    if (airborne) {
      actions.push({
        action: "rtl",
        code: "ekf-unhealthy",
        reason: "EKF2 unhealthy",
      });
    }
  }

  // --- GNSS --------------------------------------------------------------
  const fix = telemetry.gps?.fix;
  const satellites = telemetry.gps?.satellites;
  if (Number.isFinite(fix) && fix < 3) {
    alerts.push(
      alert(
        "gps.no-fix",
        armed ? "warning" : "info",
        "No GNSS fix",
        "Position hold and missions are unavailable until the fix returns.",
      ),
    );
  }
  if (Number.isFinite(satellites) && satellites < cfg.minSatellites) {
    alerts.push(
      alert(
        armed ? "gps.few-satellites-armed" : "gps.few-satellites",
        armed ? "warning" : "info",
        "Few GNSS satellites",
        `${satellites} satellites visible, ${cfg.minSatellites} recommended.`,
      ),
    );
  }

  // --- Power -------------------------------------------------------------
  const remaining = telemetry.battery?.remaining;
  if (Number.isFinite(remaining)) {
    const pct = remaining * 100;
    if (pct <= cfg.criticalBatteryPct) {
      alerts.push(
        alert(
          "battery.critical",
          "critical",
          "Battery critically low",
          `${pct.toFixed(0)}% remaining. Land immediately.`,
        ),
      );
      if (airborne && cfg.autoRtlOnBattery) {
        actions.push({
          action: "rtl",
          code: "battery-critical",
          reason: "Battery critically low",
        });
      }
    } else if (pct <= cfg.lowBatteryPct) {
      alerts.push(
        alert(
          "battery.low",
          "warning",
          "Battery low",
          `${pct.toFixed(0)}% remaining. Plan the return leg.`,
        ),
      );
      if (airborne && cfg.autoRtlOnBattery) {
        actions.push({
          action: "rtl",
          code: "battery-low",
          reason: "Battery low",
        });
      }
    }
  }

  // --- Altitude and speed envelope --------------------------------------
  const altRel = telemetry.altRel;
  if (Number.isFinite(altRel)) {
    if (altRel > cfg.maxAltRel) {
      alerts.push(
        alert(
          "altitude.ceiling",
          "critical",
          "Above altitude ceiling",
          `${altRel.toFixed(0)} m exceeding the ${cfg.maxAltRel} m limit.`,
        ),
      );
    } else if (altRel > cfg.maxAltRel * 0.85) {
      alerts.push(
        alert(
          "altitude.near-ceiling",
          "warning",
          "Approaching altitude ceiling",
          `${altRel.toFixed(0)} m of ${cfg.maxAltRel} m.`,
        ),
      );
    }
  }

  const speed = telemetry.groundSpeed;
  if (Number.isFinite(speed)) {
    if (speed > cfg.maxGroundSpeed * 1.5) {
      alerts.push(
        alert(
          "speed.exceeded",
          "critical",
          "Speed limit exceeded",
          `${speed.toFixed(1)} m/s, limit ${cfg.maxGroundSpeed} m/s.`,
        ),
      );
    } else if (speed > cfg.maxGroundSpeed) {
      alerts.push(
        alert(
          "speed.high",
          "warning",
          "Above speed limit",
          `${speed.toFixed(1)} m/s, limit ${cfg.maxGroundSpeed} m/s.`,
        ),
      );
    }
  }

  // --- Geofence ----------------------------------------------------------
  const home = telemetry.home ?? mission?.home ?? null;
  const fenceEnabled = mission?.fence ? mission.fence.enabled !== false : true;
  const radius =
    fenceEnabled && Number.isFinite(mission?.fence?.maxRadius)
      ? mission.fence.maxRadius
      : cfg.geofenceRadiusM;
  if (
    home &&
    Number.isFinite(telemetry.lat) &&
    Number.isFinite(telemetry.lon) &&
    Number.isFinite(radius) &&
    radius > 0
  ) {
    const distance = haversine(home, telemetry);
    if (distance > radius) {
      alerts.push(
        alert(
          "geofence.breach",
          "critical",
          "Geofence breach",
          `${Math.round(distance)} m from home, fence is ${Math.round(radius)} m.`,
        ),
      );
      if (airborne && cfg.autoRtlOnGeofence) {
        actions.push({
          action: "rtl",
          code: "geofence-breach",
          reason: "Geofence breach",
        });
      }
    } else if (distance > radius * 0.9) {
      alerts.push(
        alert(
          "geofence.near",
          "warning",
          "Near geofence boundary",
          `${Math.round(distance)} m of ${Math.round(radius)} m.`,
        ),
      );
    }
  }

  // --- Flight controller state ------------------------------------------
  if (telemetry.failsafe === true) {
    alerts.push(
      alert(
        "fc.failsafe",
        "warning",
        "Flight controller failsafe active",
        `PX4 is handling a failsafe in ${telemetry.mode ?? "an unknown mode"}.`,
      ),
    );
  }
  if (armed && !telemetry.mode) {
    alerts.push(
      alert(
        "fc.mode-unknown",
        "warning",
        "Flight mode unknown",
        "The vehicle is armed but not reporting a navigation state.",
      ),
    );
  }
  if (telemetry.landed === false && !armed) {
    alerts.push(
      alert(
        "fc.airborne-disarmed",
        "critical",
        "Airborne but disarmed",
        "The vehicle reports airborne while disarmed. Check the vehicle immediately.",
      ),
    );
  }
  if (
    Number.isFinite(telemetry.climbRate) &&
    telemetry.climbRate < -6 &&
    airborne
  ) {
    alerts.push(
      alert(
        "flight.rapid-descent",
        "warning",
        "Rapid descent",
        `${Math.abs(telemetry.climbRate).toFixed(1)} m/s down.`,
      ),
    );
  }

  // Stable ordering: most severe first, then code.
  alerts.sort(
    (a, b) =>
      SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
      a.code.localeCompare(b.code),
  );

  const seen = new Set();
  const uniqueActions = actions.filter((item) => {
    if (seen.has(item.action + item.code)) return false;
    seen.add(item.action + item.code);
    return true;
  });

  return { level: highestLevel(alerts), alerts, actions: uniqueActions };
}
