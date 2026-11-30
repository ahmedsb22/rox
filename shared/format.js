/**
 * Display formatting helpers. Locale-independent on purpose: a GCS must read
 * the same for every operator and in every screenshot.
 */

export const lerp = (a, b, t) => a + (b - a) * t;

/** Shortest-path interpolation between two angles in radians. */
export function lerpAngle(a, b, t) {
  let delta = (b - a) % (Math.PI * 2);
  if (delta > Math.PI) delta -= Math.PI * 2;
  if (delta < -Math.PI) delta += Math.PI * 2;
  return a + delta * t;
}

export function formatDistance(meters, { decimals } = {}) {
  if (!Number.isFinite(meters)) return "--";
  const abs = Math.abs(meters);
  if (abs >= 1000) {
    const km = meters / 1000;
    return `${km.toFixed(decimals ?? (abs >= 10000 ? 1 : 2))} km`;
  }
  return `${meters.toFixed(decimals ?? 0)} m`;
}

export function formatAltitude(meters) {
  if (!Number.isFinite(meters)) return "--";
  return `${meters.toFixed(meters >= 100 ? 0 : 1)} m`;
}

export function formatSpeed(mps) {
  if (!Number.isFinite(mps)) return "--";
  return `${mps.toFixed(1)} m/s`;
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "--:--";
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function formatPct(fraction, digits = 0) {
  if (!Number.isFinite(fraction)) return "--";
  return `${(fraction * 100).toFixed(digits)}%`;
}

export function formatVoltage(volts) {
  if (!Number.isFinite(volts)) return "--";
  return `${volts.toFixed(1)} V`;
}

export function formatClock(ms) {
  if (!Number.isFinite(ms)) return "--:--:--";
  const d = new Date(ms);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(
    d.getUTCMinutes(),
  ).padStart(2, "0")}:${String(d.getUTCSeconds()).padStart(2, "0")}Z`;
}

export function formatRelative(ms, now = Date.now()) {
  if (!Number.isFinite(ms)) return "--";
  const delta = Math.max(0, now - ms);
  if (delta < 1000) return "now";
  if (delta < 60_000) return `${Math.floor(delta / 1000)}s ago`;
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)}m ago`;
  return `${Math.floor(delta / 3_600_000)}h ago`;
}

export function formatCoord(lat, lon, digits = 6) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return "--";
  const ns = lat >= 0 ? "N" : "S";
  const ew = lon >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(digits)}° ${ns}, ${Math.abs(lon).toFixed(digits)}° ${ew}`;
}

export function formatHeading(deg) {
  if (!Number.isFinite(deg)) return "---";
  const heading = ((deg % 360) + 360) % 360;
  return `${String(Math.round(heading) % 360).padStart(3, "0")}°`;
}

const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];

export function cardinal(deg) {
  if (!Number.isFinite(deg)) return "--";
  const index = Math.round((((deg % 360) + 360) % 360) / 22.5) % 16;
  return COMPASS[index];
}

const MODE_LABELS = {
  MANUAL: "Manual",
  ALTCTL: "Altitude",
  POSCTL: "Position",
  AUTO_MISSION: "Mission",
  AUTO_LOITER: "Loiter",
  AUTO_RTL: "Return",
  AUTO_LAND: "Land",
  AUTO_TAKEOFF: "Takeoff",
  AUTO_PRECLAND: "Precision land",
  ACRO: "Acro",
  STABILIZED: "Stabilized",
  OFFBOARD: "Offboard",
  ORBIT: "Orbit",
  UNKNOWN: "Unknown",
};

export function modeLabel(mode) {
  if (!mode) return "Unknown";
  return MODE_LABELS[mode] ?? String(mode);
}

const NAV_STATES = [
  "MANUAL",
  "ALTCTL",
  "POSCTL",
  "AUTO_MISSION",
  "AUTO_LOITER",
  "AUTO_RTL",
  "POSITION_SLOW",
  "GUIDED_COURSE",
  "ALTITUDE_CRUISE",
  "MANUAL_PARKING",
  "ACRO",
  "FREE2",
  "DESCEND",
  "TERMINATION",
  "OFFBOARD",
  "STAB",
  "FREE1",
  "AUTO_TAKEOFF",
  "AUTO_LAND",
  "AUTO_FOLLOW_TARGET",
  "AUTO_PRECLAND",
  "ORBIT",
  "AUTO_VTOL_TAKEOFF",
];

/** Map the PX4 NAVIGATION_STATE_* integer to its name. */
export function navStateName(navState) {
  if (!Number.isFinite(navState)) return "UNKNOWN";
  return NAV_STATES[navState] ?? "UNKNOWN";
}

export function severityLabel(severity) {
  if (severity === "critical") return "Critical";
  if (severity === "warning") return "Warning";
  if (severity === "nominal") return "Nominal";
  return "Info";
}

/** Choose a "nice" grid step (1/2/5 series) for a target pixel spacing. */
export function niceStep(roughStep) {
  if (!Number.isFinite(roughStep) || roughStep <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(roughStep));
  const unit = roughStep / power;
  if (unit <= 1) return power;
  if (unit <= 2) return 2 * power;
  if (unit <= 5) return 5 * power;
  return 10 * power;
}

/** Convert m/s to km/h, for secondary readouts. */
export const mpsToKmh = (mps) => (Number.isFinite(mps) ? mps * 3.6 : NaN);
