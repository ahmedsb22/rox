/**
 * REST surface.
 *
 * The dashboard primarily uses the WebSocket channel (lower latency, ack
 * correlation), but every capability is also exposed over HTTP so scripts and
 * CI can drive the system without a browser.
 */

import { readJson, sendError, sendFile, sendJson } from "./respond.js";

const COMMAND_STATUS = {
  "unknown-action": 422,
  "invalid-params": 422,
  "invalid-position": 422,
  "invalid-altitude": 422,
  "altitude-range": 422,
  "invalid-mode": 422,
  "confirm-required": 422,
  "invalid-mission": 422,
  "unknown-fault": 422,
  "not-armed": 409,
  "already-armed": 409,
  "airborne": 409,
  "landed": 409,
  "no-mission": 409,
  "no-battery": 409,
  "unsupported": 409,
  "unsupported-mode": 409,
  "link-offline": 503,
};

export function createRoutes(ctx) {
  const { config, hub, missionStore, recorder, logger } = ctx;
  const routes = [];
  const add = (method, pattern, handler) =>
    routes.push({ method, pattern, handler });

  add("GET", "/api/health", ({ res }) => {
    sendJson(res, 200, {
      ok: true,
      name: "kestrel-gcs",
      version: config.version,
      uptimeS: hub.uptimeS,
      source: hub.source,
      sim: hub.sim,
      gateway: ctx.gatewayState(),
      clients: ctx.getClientCount(),
      pid: process.pid,
    });
  });

  add("GET", "/api/state", ({ res, url }) => {
    sendJson(res, 200, {
      ok: true,
      state: hub.snapshot({
        includeHistory: url.searchParams.get("history") === "1",
        historyLimit: 240,
      }),
    });
  });

  add("GET", "/api/config", ({ res }) => {
    sendJson(res, 200, {
      ok: true,
      config: {
        version: config.version,
        source: hub.source,
        sim: hub.sim,
        home: config.sim.home,
        limits: config.limits,
        gatewayUrl: config.ros2.url,
        recorder: { sampleHz: config.recorder.sampleHz },
      },
    });
  });

  add("GET", "/api/missions", ({ res }) => {
    sendJson(res, 200, { ok: true, ...missionStore.list() });
  });

  add("POST", "/api/missions", async ({ req, res }) => {
    const body = await readJson(req);
    const input = body?.mission ?? body;
    if (!input || typeof input !== "object") {
      sendError(res, 400, "invalid-mission", "Provide a mission object.");
      return;
    }
    const { mission, verdict } = await missionStore.save(input);
    ctx.onMissionChanged(mission, verdict);
    sendJson(res, 200, { ok: true, mission, verdict });
  });

  add("DELETE", "/api/missions/:id", async ({ res, params }) => {
    const result = await missionStore.remove(params.id);
    if (!result.ok) {
      sendError(res, 404, result.error.code, result.error.message);
      return;
    }
    if (result.active) ctx.onMissionChanged(result.active, null);
    sendJson(res, 200, { ok: true, ...missionStore.list() });
  });

  add("POST", "/api/missions/:id/activate", async ({ res, params }) => {
    const result = await missionStore.setActive(params.id);
    if (!result.ok) {
      sendError(res, 404, result.error.code, result.error.message);
      return;
    }
    ctx.onMissionChanged(result.mission, null);
    sendJson(res, 200, { ok: true, mission: result.mission });
  });

  add("POST", "/api/commands", async ({ req, res }) => {
    const body = await readJson(req);
    if (!body || typeof body.action !== "string") {
      sendError(res, 400, "invalid-command", "Provide an action.");
      return;
    }
    const result = await ctx.dispatch(body.action, body.params ?? {}, {
      origin: "rest",
    });
    if (!result.ok) {
      const status = COMMAND_STATUS[result.error?.code] ?? 422;
      sendError(res, status, result.error?.code ?? "rejected", result.error?.message ?? "Command rejected.", result.error?.details);
      return;
    }
    sendJson(res, 200, { ok: true, detail: result.detail ?? null, id: result.id ?? null });
  });

  add("POST", "/api/missions/run", async ({ req, res }) => {
    const body = await readJson(req);
    const result = await ctx.runMission(body?.mission ?? null, "rest");
    if (!result.ok) {
      sendError(res, COMMAND_STATUS[result.error?.code] ?? 422, result.error?.code ?? "rejected", result.error?.message ?? "Mission rejected.", result.error?.details);
      return;
    }
    sendJson(res, 200, { ok: true, detail: result.detail ?? null });
  });

  add("GET", "/api/recordings", async ({ res }) => {
    const recordings = await recorder.list();
    sendJson(res, 200, { ok: true, recordings, active: recorder.state });
  });

  add("POST", "/api/recordings/start", async ({ res }) => {
    const result = await recorder.start({ mission: hub.mission, source: hub.source });
    hub.setRecorder(recorder.state);
    ctx.broadcast({ t: "recorder", data: hub.recorder });
    ctx.onEvent("info", "record.started", "Flight recording started", result.session?.id ?? "");
    sendJson(res, 200, { ok: true, session: result.session });
  });

  add("POST", "/api/recordings/stop", async ({ res }) => {
    const result = await recorder.stop();
    hub.setRecorder(recorder.state);
    ctx.broadcast({ t: "recorder", data: hub.recorder });
    ctx.onEvent("info", "record.stopped", "Flight recording stopped", `${result.session?.samples ?? 0} samples`);
    sendJson(res, 200, { ok: true, session: result.session });
  });

  add("GET", "/api/recordings/:id", async ({ req, res, url, params }) => {
    const download = url.searchParams.get("download") === "1";
    if (download) {
      const file = recorder.rawPath(params.id);
      if (!file) {
        sendError(res, 404, "not-found", "Recording not found.");
        return;
      }
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${params.id}.jsonl"`,
      );
      const served = await sendFile(req, res, file, { cache: "no-store" });
      if (!served) sendError(res, 404, "not-found", "Recording not found.");
      return;
    }
    const recording = await recorder.read(params.id);
    if (!recording) {
      sendError(res, 404, "not-found", "Recording not found.");
      return;
    }
    const limit = Number(url.searchParams.get("limit"));
    const samples = Number.isFinite(limit) && limit > 0
      ? recording.samples.slice(-limit)
      : recording.samples;
    sendJson(res, 200, { ok: true, ...recording, samples });
  });

  add("POST", "/api/sim/fault", async ({ req, res }) => {
    if (!ctx.sim) {
      sendError(res, 409, "not-simulated", "Fault injection requires simulator mode.");
      return;
    }
    const body = await readJson(req);
    const fault = body?.fault;
    const allowed = ["gps_loss", "link_loss", "wind_gust", "battery_drop", "none"];
    if (!allowed.includes(fault)) {
      sendError(res, 422, "invalid-fault", `Fault must be one of: ${allowed.join(", ")}.`);
      return;
    }
    const result = ctx.sim.inject(fault);
    ctx.onEvent("warning", "sim.fault", `Fault injected: ${fault}`, "Simulator only. No flight controller was harmed.");
    sendJson(res, 200, { ok: true, ...result });
  });

  add("POST", "/api/sim/reset", ({ res }) => {
    if (!ctx.sim) {
      sendError(res, 409, "not-simulated", "Reset requires simulator mode.");
      return;
    }
    ctx.sim.reset();
    hub.telemetry = null;
    hub.link.lastAt = 0;
    hub.setLink({ state: "offline", lastAt: 0 });
    ctx.onEvent("info", "sim.reset", "Simulator reset", "Vehicle returned to home, disarmed.");
    sendJson(res, 200, { ok: true });
  });

  logger.debug("REST routes registered", { count: routes.length });
  return routes;
}
