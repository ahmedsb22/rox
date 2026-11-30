/**
 * Configuration is environment-first with safe defaults, resolved once at
 * startup so every module receives an explicit, validated config object.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { SAFETY_DEFAULTS } from "../../shared/safety.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, "../..");
export const VERSION = "1.0.0";

function number(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function bool(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  return /^(1|true|yes|on)$/i.test(String(value));
}

/**
 * Build the runtime configuration.
 * @param {Record<string, string|undefined>} [env]
 */
export function loadConfig(env = process.env) {
  const source = ["auto", "sim", "ros2"].includes(env.PX4_SOURCE)
    ? env.PX4_SOURCE
    : "auto";

  return {
    version: VERSION,
    host: env.HOST || "0.0.0.0",
    port: number(env.PORT, 8080),
    dataDir: path.resolve(REPO_ROOT, env.DATA_DIR || ".data"),
    webDir: path.resolve(REPO_ROOT, env.WEB_DIR || "web/dist"),
    source,
    logLevel: env.LOG_LEVEL || "info",
    ros2: {
      url: env.ROS2_WS_URL || "ws://127.0.0.1:8765",
      connectTimeoutMs: 1500,
    },
    limits: {
      ...SAFETY_DEFAULTS,
      maxAltRel: number(env.SAFETY_MAX_ALT_M, SAFETY_DEFAULTS.maxAltRel),
      maxGroundSpeed: number(
        env.SAFETY_MAX_SPEED_MPS,
        SAFETY_DEFAULTS.maxGroundSpeed,
      ),
      geofenceRadiusM: number(
        env.SAFETY_GEOFENCE_M,
        SAFETY_DEFAULTS.geofenceRadiusM,
      ),
      lowBatteryPct: number(
        env.SAFETY_LOW_BATTERY_PCT,
        SAFETY_DEFAULTS.lowBatteryPct,
      ),
      criticalBatteryPct: number(
        env.SAFETY_CRITICAL_BATTERY_PCT,
        SAFETY_DEFAULTS.criticalBatteryPct,
      ),
      autoRtlOnBattery: bool(
        env.SAFETY_AUTO_RTL,
        SAFETY_DEFAULTS.autoRtlOnBattery,
      ),
    },
    sim: {
      home: {
        lat: number(env.SIM_HOME_LAT, 47.397742),
        lon: number(env.SIM_HOME_LON, 8.545594),
        altMsl: number(env.SIM_HOME_ALT_MSL, 488.0),
      },
      seed: number(env.SIM_SEED, 1337),
      tickHz: 50,
      telemetryHz: 10,
    },
    recorder: {
      sampleHz: 5,
      maxSamples: number(env.RECORD_MAX_SAMPLES, 200000),
    },
    safetyIntervalMs: 500,
  };
}
