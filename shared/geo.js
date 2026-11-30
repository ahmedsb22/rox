/**
 * Geodesy helpers for short-range (< 100 km) UAS operations.
 *
 * Two coordinate systems are used throughout Kestrel:
 *  - WGS-84 latitude/longitude, for map display and mission storage.
 *  - Local ENU metres relative to the home point, for rendering and distance maths.
 *
 * PX4 itself uses NED; the ROS 2 gateway converts at the boundary so that
 * everything above the bridge speaks ENU + lat/lon.
 */

/** Mean Earth radius (IUGG), metres. */
export const EARTH_RADIUS_M = 6371008.8;

export const toRadians = (deg) => (deg * Math.PI) / 180;
export const toDegrees = (rad) => (rad * 180) / Math.PI;

/** Clamp a number into [min, max]; returns min for NaN input. */
export function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

/** Normalise an angle in degrees to [0, 360). */
export function wrap360(deg) {
  if (!Number.isFinite(deg)) return 0;
  return ((deg % 360) + 360) % 360;
}

/** Normalise an angle in degrees to (-180, 180]. */
export function wrap180(deg) {
  const d = wrap360(deg);
  return d > 180 ? d - 360 : d;
}

/** True when lat/lon are finite and inside WGS-84 bounds. */
export function isLatLon(lat, lon) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lon) <= 180
  );
}

/** Great-circle distance between two {lat, lon} points, metres. */
export function haversine(a, b) {
  if (!a || !b) return NaN;
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);
  const dLat = lat2 - lat1;
  const dLon = toRadians(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing from `a` to `b`, degrees true in [0, 360). */
export function bearing(a, b) {
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);
  const dLon = toRadians(b.lon - a.lon);
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return wrap360(toDegrees(Math.atan2(y, x)));
}

/** Point reached by travelling `distanceM` metres along `bearingDeg` from `origin`. */
export function destination(origin, bearingDeg, distanceM) {
  const angular = distanceM / EARTH_RADIUS_M;
  const brg = toRadians(bearingDeg);
  const lat1 = toRadians(origin.lat);
  const lon1 = toRadians(origin.lon);
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(angular) +
      Math.cos(lat1) * Math.sin(angular) * Math.cos(brg),
  );
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(brg) * Math.sin(angular) * Math.cos(lat1),
      Math.cos(angular) - Math.sin(lat1) * Math.sin(lat2),
    );
  return { lat: toDegrees(lat2), lon: wrap180(toDegrees(lon2)) };
}

/**
 * Project a lat/lon into local ENU metres around `origin`.
 * Equirectangular approximation: sub-centimetre error at mission scale.
 */
export function toLocal(origin, point) {
  const lat0 = toRadians(origin.lat);
  const north = toRadians(point.lat - origin.lat) * EARTH_RADIUS_M;
  const east =
    toRadians(point.lon - origin.lon) * EARTH_RADIUS_M * Math.cos(lat0);
  return { north, east };
}

/** Inverse of {@link toLocal}. */
export function fromLocal(origin, local) {
  const lat0 = toRadians(origin.lat);
  const lat = origin.lat + toDegrees(local.north / EARTH_RADIUS_M);
  const lon =
    origin.lon +
    toDegrees(local.east / (EARTH_RADIUS_M * Math.cos(lat0)));
  return { lat, lon };
}

/** Horizontal distance from home to a point, metres. */
export function distanceFromHome(home, point) {
  if (!home || !point) return NaN;
  return haversine(home, point);
}

/** Total length of a polyline, metres. */
export function pathLength(points) {
  if (!Array.isArray(points) || points.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    const d = haversine(points[i - 1], points[i]);
    if (Number.isFinite(d)) total += d;
  }
  return total;
}

/** Axis-aligned lat/lon bounds of a set of points. */
export function boundsOf(points) {
  if (!Array.isArray(points) || points.length === 0) return null;
  const valid = points.filter((p) => isLatLon(p?.lat, p?.lon));
  if (valid.length === 0) return null;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const p of valid) {
    minLat = Math.min(minLat, p.lat);
    maxLat = Math.max(maxLat, p.lat);
    minLon = Math.min(minLon, p.lon);
    maxLon = Math.max(maxLon, p.lon);
  }
  return { minLat, maxLat, minLon, maxLon };
}

/** Signed area of a lat/lon polygon in m², useful for coverage estimates. */
export function polygonArea(points) {
  if (!Array.isArray(points) || points.length < 3) return 0;
  const origin = points[0];
  const local = points.map((p) => toLocal(origin, p));
  let sum = 0;
  for (let i = 0; i < local.length; i += 1) {
    const a = local[i];
    const b = local[(i + 1) % local.length];
    sum += a.east * b.north - b.east * a.north;
  }
  return Math.abs(sum) / 2;
}
