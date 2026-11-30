/**
 * Wire protocol shared by the browser, the Node hub and the ROS 2 gateway.
 *
 * Every message is JSON with a short `t` discriminator so the same parse and
 * validation path is used on both ends. Unknown actions are rejected by
 * allowlist; command parameters are range-checked before they can reach a
 * vehicle.
 */

import { isLatLon } from "./geo.js";
import { normalizeMission, validateMission, MISSION_LIMITS } from "./mission.js";
import { SAFETY_DEFAULTS } from "./safety.js";

export const PROTOCOL_VERSION = 1;
export const MAX_MESSAGE_BYTES = 64 * 1024;

export const ACTIONS = Object.freeze([
  "arm",
  "disarm",
  "takeoff",
  "land",
  "rtl",
  "hold",
  "goto",
  "set_mode",
  "mission.start",
  "mission.pause",
  "mission.resume",
  "mission.stop",
  "terminate",
  "set_camera",
  "set_gimbal",
  "set_payload",
]);

export const SIM_FAULTS = Object.freeze([
  "gps_loss",
  "link_loss",
  "wind_gust",
  "battery_drop",
  "none",
]);

export const ALLOWED_MODES = Object.freeze([
  "POSCTL",
  "ALTCTL",
  "OFFBOARD",
  "AUTO_LOITER",
]);

export const MESSAGE_TYPES = Object.freeze([
  "cmd",
  "mission.save",
  "mission.run",
  "record.start",
  "record.stop",
  "sim.inject",
  "ping",
  "hello",
]);

const ok = (extra) => ({ ok: true, ...extra });
const fail = (code, message, details) => ({
  ok: false,
  error: { code, message, ...(details ? { details } : {}) },
});

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Validate one command against the allowlist and its parameter contract.
 * @returns {{ok: true, action: string, params: object} | {ok: false, error: object}}
 */
export function validateCommand(action, params = {}, ctx = {}) {
  const limits = { ...SAFETY_DEFAULTS, ...(ctx.limits ?? {}) };

  if (typeof action !== "string" || !ACTIONS.includes(action)) {
    return fail(
      "unknown-action",
      `Unknown command "${String(action)}". Supported commands: ${ACTIONS.join(", ")}.`,
    );
  }
  if (params !== undefined && !isObject(params)) {
    return fail("invalid-params", "Command parameters must be an object.");
  }
  const p = params ?? {};

  switch (action) {
    case "takeoff": {
      const altRel = p.altRel === undefined ? 15 : Number(p.altRel);
      if (!Number.isFinite(altRel)) {
        return fail("invalid-altitude", "Takeoff altitude must be a number.");
      }
      if (altRel < 1 || altRel > limits.maxAltRel) {
        return fail(
          "altitude-range",
          `Takeoff altitude must be between 1 and ${limits.maxAltRel} m.`,
        );
      }
      return ok({ action, params: { altRel: Math.round(altRel * 10) / 10 } });
    }

    case "goto": {
      const lat = Number(p.lat);
      const lon = Number(p.lon);
      const altRel = p.altRel === undefined ? 25 : Number(p.altRel);
      if (!isLatLon(lat, lon)) {
        return fail("invalid-position", "Target needs a valid latitude and longitude.");
      }
      if (!Number.isFinite(altRel) || altRel < 1 || altRel > limits.maxAltRel) {
        return fail(
          "altitude-range",
          `Target altitude must be between 1 and ${limits.maxAltRel} m.`,
        );
      }
      return ok({ action, params: { lat, lon, altRel } });
    }

    case "set_mode": {
      if (!ALLOWED_MODES.includes(p.mode)) {
        return fail(
          "invalid-mode",
          `Mode must be one of: ${ALLOWED_MODES.join(", ")}.`,
        );
      }
      return ok({ action, params: { mode: p.mode } });
    }

    case "terminate": {
      if (p.confirm !== "TERMINATE") {
        return fail(
          "confirm-required",
          'Flight termination requires typing "TERMINATE" to confirm.',
        );
      }
      return ok({ action, params: {} });
    }

    case "set_camera":
    case "set_gimbal":
    case "set_payload": {
      const clean = {};
      if (p.mode !== undefined) clean.mode = String(p.mode).slice(0, 32);
      if (p.value !== undefined && Number.isFinite(Number(p.value))) {
        clean.value = Number(p.value);
      }
      return ok({ action, params: clean });
    }

    case "mission.start": {
      if (p.mission !== undefined) {
        const mission = normalizeMission(p.mission);
        const verdict = validateMission(mission, { home: p.mission?.home ?? ctx.home });
        if (!verdict.valid) {
          return fail(
            "invalid-mission",
            "The mission has problems that must be fixed before flight.",
            verdict.errors,
          );
        }
        return ok({ action, params: { mission } });
      }
      return ok({ action, params: {} });
    }

    default:
      return ok({ action, params: {} });
  }
}

/**
 * Decode and validate a raw client message. Accepts a Buffer, string or object.
 * @returns {{ok: true, message: object} | {ok: false, error: object}}
 */
export function parseClientMessage(raw, ctx = {}) {
  let data;
  try {
    data = typeof raw === "string" ? JSON.parse(raw) : JSON.parse(raw.toString("utf8"));
  } catch {
    return fail("invalid-json", "Message is not valid JSON.");
  }
  if (!isObject(data)) {
    return fail("invalid-message", "Message must be a JSON object.");
  }

  const type = data.t ?? data.type;
  if (!MESSAGE_TYPES.includes(type)) {
    return fail(
      "unknown-type",
      `Unknown message type "${String(type)}". Supported: ${MESSAGE_TYPES.join(", ")}.`,
    );
  }

  const id = typeof data.id === "string" ? data.id.slice(0, 64) : undefined;

  if (type === "cmd") {
    const result = validateCommand(data.action, data.params, ctx);
    if (!result.ok) return result;
    return ok({
      message: { t: "cmd", id, action: result.action, params: result.params },
    });
  }

  if (type === "mission.save") {
    if (!isObject(data.mission)) {
      return fail("invalid-mission", "mission.save requires a mission object.");
    }
    const mission = normalizeMission(data.mission);
    const verdict = validateMission(mission, {
      home: mission.home ?? ctx.home,
    });
    return ok({
      message: { t: "mission.save", id, mission, verdict },
    });
  }

  if (type === "mission.run") {
    if (data.mission !== undefined && !isObject(data.mission)) {
      return fail("invalid-mission", "mission.run mission must be an object.");
    }
    return ok({ message: { t: "mission.run", id, mission: data.mission } });
  }

  if (type === "sim.inject") {
    if (!SIM_FAULTS.includes(data.fault)) {
      return fail(
        "invalid-fault",
        `Fault must be one of: ${SIM_FAULTS.join(", ")}.`,
      );
    }
    return ok({ message: { t: "sim.inject", id, fault: data.fault } });
  }

  if (type === "ping") {
    const at = Number.isFinite(data.at) ? data.at : Date.now();
    return ok({ message: { t: "ping", at } });
  }

  if (type === "hello") {
    const protocol = Number.isFinite(data.protocol)
      ? data.protocol
      : PROTOCOL_VERSION;
    return ok({ message: { t: "hello", protocol } });
  }

  return ok({ message: { t: type, id } });
}

/** Build an acknowledgement for a client request id. */
export function makeAck(id, result = {}) {
  return {
    t: "ack",
    id,
    ok: result.ok !== false,
    ...(result.error ? { error: result.error } : {}),
    ...(result.detail ? { detail: result.detail } : {}),
  };
}

/** Hard limits used by both the API layer and the UI sliders. */
export const PROTOCOL_LIMITS = Object.freeze({
  ...MISSION_LIMITS,
  maxMessageBytes: MAX_MESSAGE_BYTES,
});
