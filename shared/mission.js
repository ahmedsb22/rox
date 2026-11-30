/**
 * Mission model: the single source of truth for what a mission is.
 *
 * `normalizeMission` is defensive: it never throws on hostile input, it coerces
 * and re-indexes. `validateMission` then applies the flight envelope and
 * returns human-readable, field-scoped problems that the UI renders inline.
 */

import { haversine, isLatLon, pathLength, toLocal, clamp } from "./geo.js";

export const MISSION_LIMITS = Object.freeze({
  maxWaypoints: 200,
  minAltRel: 1,
  maxAltRel: 500,
  minSpeed: 0.5,
  maxSpeed: 30,
  maxHoldS: 600,
  minFenceRadius: 25,
  maxFenceRadius: 5000,
  defaultAltRel: 25,
  defaultSpeed: 6,
  maxNameLength: 80,
});

export const WAYPOINT_ACTIONS = Object.freeze([
  "WAYPOINT",
  "HOLD",
  "TAKEOFF",
  "LAND",
]);

function randomId(prefix) {
  const uuid =
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${uuid.slice(0, 8)}`;
}

function toNumberOrNaN(value) {
  if (value === null || value === undefined || value === "") return NaN;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : NaN;
}

function sanitizeId(id, prefix) {
  if (typeof id === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(id)) return id;
  return randomId(prefix);
}

function normalizeHome(home) {
  if (!home || !isLatLon(home.lat, home.lon)) return null;
  return {
    lat: home.lat,
    lon: home.lon,
    altMsl: Number.isFinite(home.altMsl) ? home.altMsl : 0,
  };
}

function normalizeFence(fence) {
  const source = fence && typeof fence === "object" ? fence : {};
  return {
    enabled: source.enabled !== false,
    maxRadius: clamp(
      source.maxRadius ?? 300,
      MISSION_LIMITS.minFenceRadius,
      MISSION_LIMITS.maxFenceRadius,
    ),
    maxAltRel: clamp(
      source.maxAltRel ?? 120,
      5,
      MISSION_LIMITS.maxAltRel,
    ),
    minAltRel: clamp(source.minAltRel ?? 2, 0, 200),
  };
}

/** Create a single waypoint with a generated id. Values are not clamped: validation reports them. */
export function createWaypoint(input = {}, seq = 0) {
  return {
    id: sanitizeId(input.id, "wp"),
    seq,
    lat: toNumberOrNaN(input.lat),
    lon: toNumberOrNaN(input.lon),
    altRel: toNumberOrNaN(input.altRel ?? MISSION_LIMITS.defaultAltRel),
    speed: toNumberOrNaN(input.speed ?? MISSION_LIMITS.defaultSpeed),
    hold: toNumberOrNaN(input.hold ?? 0),
    action: WAYPOINT_ACTIONS.includes(input.action) ? input.action : "WAYPOINT",
  };
}

/** Create an empty mission with sensible defaults. */
export function createMission(input = {}) {
  const now = Date.now();
  return {
    id: sanitizeId(input.id, "m"),
    name:
      typeof input.name === "string" && input.name.trim()
        ? input.name.trim().slice(0, MISSION_LIMITS.maxNameLength)
        : "Untitled mission",
    version: 1,
    createdAt: Number.isFinite(input.createdAt) ? input.createdAt : now,
    updatedAt: Number.isFinite(input.updatedAt) ? input.updatedAt : now,
    home: normalizeHome(input.home),
    defaults: {
      altRel: clamp(
        input.defaults?.altRel ?? MISSION_LIMITS.defaultAltRel,
        MISSION_LIMITS.minAltRel,
        MISSION_LIMITS.maxAltRel,
      ),
      speed: clamp(
        input.defaults?.speed ?? MISSION_LIMITS.defaultSpeed,
        MISSION_LIMITS.minSpeed,
        MISSION_LIMITS.maxSpeed,
      ),
    },
    fence: normalizeFence(input.fence),
    waypoints: [],
  };
}

/**
 * Coerce arbitrary input into a structurally valid mission: arrays, ids, seq
 * indices and defaults are guaranteed. Structural validity is not flight
 * validity, call {@link validateMission} for that.
 */
export function normalizeMission(input) {
  const source = input && typeof input === "object" ? input : {};
  const mission = createMission(source);
  mission.version = Number.isFinite(source.version)
    ? Math.max(1, Math.round(source.version))
    : 1;

  const rawWaypoints = Array.isArray(source.waypoints)
    ? source.waypoints.slice(0, MISSION_LIMITS.maxWaypoints)
    : [];

  const seen = new Set();
  mission.waypoints = rawWaypoints.map((raw, index) => {
    const wp = createWaypoint(raw && typeof raw === "object" ? raw : {}, index);
    if (seen.has(wp.id)) wp.id = randomId("wp");
    seen.add(wp.id);
    wp.seq = index;
    return wp;
  });

  return mission;
}

function statsFor(mission, homePoint) {
  const points = mission.waypoints.filter((wp) => isLatLon(wp.lat, wp.lon));
  const distanceM = pathLength(points);
  let durationS = 0;
  for (let i = 1; i < points.length; i += 1) {
    const leg = haversine(points[i - 1], points[i]);
    const speed = Number.isFinite(points[i].speed)
      ? points[i].speed
      : mission.defaults.speed;
    durationS += leg / Math.max(MISSION_LIMITS.minSpeed, speed);
  }
  durationS += points.reduce(
    (sum, wp) => sum + (Number.isFinite(wp.hold) ? wp.hold : 0),
    0,
  );
  const alts = points.map((wp) => wp.altRel).filter(Number.isFinite);
  const radiusM =
    homePoint && isLatLon(homePoint.lat, homePoint.lon)
      ? points.reduce((max, wp) => Math.max(max, haversine(homePoint, wp)), 0)
      : 0;

  return {
    count: points.length,
    distanceM,
    durationS,
    maxAltRel: alts.length ? Math.max(...alts) : 0,
    minAltRel: alts.length ? Math.min(...alts) : 0,
    radiusM,
  };
}

/**
 * Apply the flight envelope. Errors block a mission upload; warnings are
 * advisory but worth surfacing before flight.
 *
 * @returns {{valid: boolean,
 *   errors: Array<{path: string, code: string, message: string}>,
 *   warnings: Array<{path: string, code: string, message: string}>,
 *   stats: {count: number, distanceM: number, durationS: number,
 *           maxAltRel: number, minAltRel: number, radiusM: number}}}
 */
export function validateMission(input, { home = input?.home } = {}) {
  const mission = normalizeMission(input);
  const { waypoints, fence } = mission;
  const limits = MISSION_LIMITS;
  const errors = [];
  const warnings = [];

  if (waypoints.length === 0) {
    errors.push({
      path: "waypoints",
      code: "empty",
      message: "Add at least one waypoint before flying.",
    });
  }
  if (waypoints.length === 1) {
    warnings.push({
      path: "waypoints",
      code: "single-waypoint",
      message: "A single waypoint mission will hover at that point.",
    });
  }

  const homePoint = home && isLatLon(home.lat, home.lon) ? home : null;
  if (fence.enabled && !homePoint) {
    warnings.push({
      path: "home",
      code: "no-home",
      message: "Home position is unknown, so the geofence cannot be checked.",
    });
  }

  const ceiling = fence.enabled ? fence.maxAltRel : limits.maxAltRel;

  waypoints.forEach((wp, index) => {
    const label = `Waypoint ${index + 1}`;
    const base = `waypoints[${index}]`;

    if (!isLatLon(wp.lat, wp.lon)) {
      errors.push({
        path: `${base}.lat`,
        code: "invalid-position",
        message: `${label} has an invalid latitude/longitude.`,
      });
    }
    if (!Number.isFinite(wp.altRel)) {
      errors.push({
        path: `${base}.altRel`,
        code: "altitude-missing",
        message: `${label} needs an altitude.`,
      });
    } else if (wp.altRel < limits.minAltRel || wp.altRel > limits.maxAltRel) {
      errors.push({
        path: `${base}.altRel`,
        code: "altitude-range",
        message: `${label} altitude must be between ${limits.minAltRel} and ${limits.maxAltRel} m.`,
      });
    } else if (wp.altRel > ceiling) {
      errors.push({
        path: `${base}.altRel`,
        code: "altitude-above-fence",
        message: `${label} at ${Math.round(wp.altRel)} m is above the ${Math.round(ceiling)} m ceiling.`,
      });
    }

    if (
      !Number.isFinite(wp.speed) ||
      wp.speed < limits.minSpeed ||
      wp.speed > limits.maxSpeed
    ) {
      errors.push({
        path: `${base}.speed`,
        code: "speed-range",
        message: `${label} speed must be between ${limits.minSpeed} and ${limits.maxSpeed} m/s.`,
      });
    }
    if (
      !Number.isFinite(wp.hold) ||
      wp.hold < 0 ||
      wp.hold > limits.maxHoldS
    ) {
      errors.push({
        path: `${base}.hold`,
        code: "hold-range",
        message: `${label} hold time must be between 0 and ${limits.maxHoldS} s.`,
      });
    }
    if (
      homePoint &&
      fence.enabled &&
      isLatLon(wp.lat, wp.lon)
    ) {
      const distance = haversine(homePoint, wp);
      if (distance > fence.maxRadius) {
        errors.push({
          path: `${base}.lat`,
          code: "outside-geofence",
          message: `${label} is ${Math.round(distance)} m from home, outside the ${Math.round(fence.maxRadius)} m geofence.`,
        });
      }
    }

    if (index > 0 && isLatLon(wp.lat, wp.lon)) {
      const prev = waypoints[index - 1];
      if (isLatLon(prev.lat, prev.lon)) {
        const leg = haversine(prev, wp);
        if (leg < 1) {
          warnings.push({
            path: base,
            code: "duplicate-point",
            message: `${label} is within 1 m of the previous waypoint.`,
          });
        } else if (leg > 2000) {
          warnings.push({
            path: base,
            code: "long-leg",
            message: `${label} is ${(leg / 1000).toFixed(1)} km from the previous waypoint.`,
          });
        }
        if (
          Number.isFinite(wp.altRel) &&
          Number.isFinite(prev.altRel) &&
          Math.abs(wp.altRel - prev.altRel) > 15
        ) {
          warnings.push({
            path: `${base}.altRel`,
            code: "steep-altitude-change",
            message: `${label} changes altitude by ${Math.round(Math.abs(wp.altRel - prev.altRel))} m in one leg.`,
          });
        }
      }
    }
    if (wp.action === "LAND" && wp.altRel > 5) {
      warnings.push({
        path: `${base}.action`,
        code: "land-altitude",
        message: `${label} is a LAND item above 5 m; the aircraft descends on arrival.`,
      });
    }
  });

  if (fence.maxAltRel <= fence.minAltRel) {
    errors.push({
      path: "fence.maxAltRel",
      code: "fence-range",
      message: "The geofence ceiling must be above its floor.",
    });
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    stats: statsFor(mission, homePoint),
  };
}

/** Distance, duration and envelope statistics for a mission. */
export function missionStats(input, home = input?.home) {
  return statsFor(normalizeMission(input), home);
}

/** Index of the waypoint closest to a point, or -1. */
export function nearestWaypoint(mission, point) {
  const waypoints = mission?.waypoints ?? [];
  let best = -1;
  let bestDistance = Infinity;
  waypoints.forEach((wp, index) => {
    if (!isLatLon(wp.lat, wp.lon) || !point) return;
    const d = haversine(point, wp);
    if (d < bestDistance) {
      bestDistance = d;
      best = index;
    }
  });
  return best;
}

/** Short label used by the map and the waypoint list. */
export function waypointLabel(mission, index) {
  const wp = mission?.waypoints?.[index];
  if (!wp) return `WP${index + 1}`;
  if (wp.action && wp.action !== "WAYPOINT") return wp.action;
  return `WP${index + 1}`;
}

/** Furthest waypoint from home, used to auto-fit the map. */
export function missionExtent(mission, home) {
  const points = (mission?.waypoints ?? []).filter((wp) =>
    isLatLon(wp.lat, wp.lon),
  );
  if (!points.length) return { radiusM: 100 };
  let radiusM = 0;
  for (const wp of points) {
    const local = toLocal(home ?? points[0], wp);
    radiusM = Math.max(radiusM, Math.hypot(local.north, local.east));
  }
  return { radiusM };
}
