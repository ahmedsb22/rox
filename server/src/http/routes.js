/**
 * REST surface.
 *
 * The dashboard primarily uses the WebSocket channel (lower latency, ack
 * correlation), but every capability is also exposed over HTTP so scripts and
 * CI can drive the system without a browser. Enterprise endpoints (auth, audit,
 * fleet, environment, metrics, plugins, scenarios) are additive and only active
 * when their subsystem is configured.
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
  "forbidden": 403,
};

export function createRoutes(ctx) {
  const { config, hub, missionStore, recorder, logger } = ctx;
  const routes = [];
  const add = (method, pattern, handler) => routes.push({ method, pattern, handler });
  const roleOf = (req) => req.auth?.user?.role ?? "admin";
  const capability = (req, cap) => ctx.auth?.authorize(roleOf(req), cap) ?? true;
  const deny = (res, message = "Your role cannot perform this action.") =>
    sendError(res, 403, "forbidden", message);

  // --- Authentication -----------------------------------------------------
  add("POST", "/api/auth/login", async ({ req, res }) => {
    if (!ctx.auth?.enabled) {
      sendJson(res, 200, { ok: true, token: null, role: "admin", authEnabled: false });
      return;
    }
    const body = await readJson(req);
    const result = await ctx.auth.users.authenticate(body?.username, body?.password);
    if (!result.ok) {
      ctx.auth.audit.record({ actor: body?.username ?? "unknown", action: "auth.login", result: "failure" });
      sendError(res, 401, "invalid-credentials", "Invalid username or password.");
      return;
    }
    const token = ctx.auth.issue(result.user);
    ctx.auth.audit.record({ actor: result.user.id, action: "auth.login", result: "success" });
    sendJson(res, 200, {
      ok: true,
      token,
      role: result.user.role,
      username: result.user.username,
      expiresIn: ctx.auth.ttlSeconds,
    });
  });

  add("POST", "/api/auth/refresh", async ({ req, res }) => {
    if (!ctx.auth?.enabled) {
      sendJson(res, 200, { ok: true, token: null });
      return;
    }
    const body = await readJson(req);
    const resolved = ctx.auth.authenticateToken(body?.token);
    if (!resolved) {
      sendError(res, 401, "invalid-token", "Token is invalid or expired.");
      return;
    }
    sendJson(res, 200, { ok: true, token: ctx.auth.issue(resolved.user), role: resolved.user.role });
  });

  add("GET", "/api/auth/me", ({ req, res }) => {
    if (!ctx.auth?.enabled) {
      sendJson(res, 200, { ok: true, user: { username: "operator", role: "admin" }, authEnabled: false });
      return;
    }
    const { user } = req.auth;
    sendJson(res, 200, { ok: true, user: { id: user.id, username: user.username, role: user.role } });
  });

  // --- User management (admin) -------------------------------------------
  add("GET", "/api/users", ({ req, res }) => {
    if (!capability(req, "user.manage")) return deny(res);
    sendJson(res, 200, { ok: true, users: ctx.auth.users.list() });
  });

  add("POST", "/api/users", async ({ req, res }) => {
    if (!capability(req, "user.manage")) return deny(res);
    const body = await readJson(req);
    const result = await ctx.auth.users.create(body ?? {});
    if (!result.ok) return sendError(res, 422, result.error.code, result.error.message);
    ctx.auth.audit.record({ actor: req.auth.user.id, action: "user.create", target: result.user.id });
    sendJson(res, 200, { ok: true, user: result.user });
  });

  add("PATCH", "/api/users/:id", async ({ req, res, params }) => {
    if (!capability(req, "user.manage")) return deny(res);
    const body = await readJson(req);
    const result = await ctx.auth.users.updateRole(params.id, body?.role);
    if (!result.ok) return sendError(res, 404, result.error.code, result.error.message);
    ctx.auth.audit.record({ actor: req.auth.user.id, action: "user.role", target: params.id, meta: { role: body?.role } });
    sendJson(res, 200, { ok: true, user: result.user });
  });

  add("DELETE", "/api/users/:id", async ({ req, res, params }) => {
    if (!capability(req, "user.manage")) return deny(res);
    const result = await ctx.auth.users.remove(params.id);
    if (!result.ok) return sendError(res, 404, result.error.code, result.error.message);
    ctx.auth.audit.record({ actor: req.auth.user.id, action: "user.remove", target: params.id });
    sendJson(res, 200, { ok: true });
  });

  // --- Audit --------------------------------------------------------------
  add("GET", "/api/audit", ({ req, res, url }) => {
    if (!capability(req, "audit.read")) return deny(res);
    const limit = Number(url.searchParams.get("limit")) || 100;
    sendJson(res, 200, {
      ok: true,
      entries: ctx.auth.audit.query({ limit, actor: url.searchParams.get("actor") ?? undefined }),
    });
  });

  // --- Fleet --------------------------------------------------------------
  add("GET", "/api/fleet", ({ req, res }) => {
    if (!ctx.fleet) return sendJson(res, 200, { ok: true, enabled: false, vehicles: [] });
    if (!capability(req, "fleet.read")) return deny(res);
    sendJson(res, 200, { ok: true, enabled: true, vehicles: ctx.fleet.list() });
  });

  add("POST", "/api/fleet", async ({ req, res }) => {
    if (!ctx.fleet) return sendError(res, 404, "not-enabled", "Fleet mode is disabled.");
    if (!capability(req, "fleet.write")) return deny(res);
    const body = await readJson(req);
    if (!body?.id) return sendError(res, 422, "invalid-vehicle", "Provide a vehicle id.");
    ctx.fleet.addSimulator(body.id, body.label ?? body.id);
    ctx.auth?.audit.record({ actor: req.auth?.user?.id ?? "system", action: "fleet.add", target: body.id });
    sendJson(res, 200, { ok: true, vehicles: ctx.fleet.list() });
  });

  add("DELETE", "/api/fleet/:id", ({ req, res, params }) => {
    if (!ctx.fleet) return sendError(res, 404, "not-enabled", "Fleet mode is disabled.");
    if (!capability(req, "fleet.write")) return deny(res);
    const removed = ctx.fleet.remove(params.id);
    if (!removed) return sendError(res, 404, "not-found", "Vehicle not found.");
    sendJson(res, 200, { ok: true, vehicles: ctx.fleet.list() });
  });

  add("GET", "/api/vehicles/:id/state", ({ req, res, params }) => {
    if (!ctx.fleet) return sendError(res, 404, "not-enabled", "Fleet mode is disabled.");
    const snapshot = ctx.fleet.snapshot(params.id);
    if (!snapshot) return sendError(res, 404, "not-found", "Vehicle not found.");
    sendJson(res, 200, { ok: true, state: snapshot });
  });

  add("POST", "/api/vehicles/:id/commands", async ({ req, res, params }) => {
    if (!ctx.fleet) return sendError(res, 404, "not-enabled", "Fleet mode is disabled.");
    const body = await readJson(req);
    if (!capability(req, ctx.auth.capabilityForAction(body?.action))) return deny(res);
    const result = await ctx.fleet.dispatch(params.id, body?.action, body?.params ?? {}, { origin: "rest" });
    if (!result.ok) return sendError(res, COMMAND_STATUS[result.error?.code] ?? 422, result.error?.code ?? "rejected", result.error?.message ?? "Command rejected.");
    ctx.auth?.audit.record({ actor: req.auth?.user?.id ?? "system", action: `command.${body?.action}`, target: params.id });
    sendJson(res, 200, { ok: true, detail: result.detail ?? null });
  });

  // --- Environment / UTM --------------------------------------------------
  add("GET", "/api/environment", async ({ req, res }) => {
    if (!capability(req, "environment.read")) return deny(res);
    const data = ctx.environment ? await ctx.environment.snapshot() : { source: "none" };
    sendJson(res, 200, { ok: true, environment: data });
  });

  // --- Plugins & scenarios ------------------------------------------------
  add("GET", "/api/plugins", ({ req, res }) => {
    if (!capability(req, "system.admin")) return deny(res);
    sendJson(res, 200, { ok: true, plugins: ctx.plugins?.list() ?? [] });
  });

  add("POST", "/api/scenarios/run", async ({ req, res }) => {
    if (!ctx.scenarios) return sendError(res, 404, "not-enabled", "Scenarios are disabled.");
    if (!capability(req, "sim.fault")) return deny(res);
    const body = await readJson(req);
    const result = ctx.scenarios.start(body?.scenario ?? body);
    if (!result.ok) return sendError(res, 422, result.error.code, result.error.message, result.error.details);
    sendJson(res, 200, { ok: true, scenario: result.scenario });
  });

  // --- Metrics & OpenAPI --------------------------------------------------
  add("GET", "/api/metrics", ({ req, res }) => {
    if (!capability(req, "system.admin")) return deny(res);
    res.setHeader("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
    res.writeHead(200, { "Cache-Control": "no-store" });
    res.end(ctx.metrics?.render() ?? "");
  });

  add("GET", "/api/openapi.json", ({ res }) => {
    sendJson(res, 200, ctx.openapi ?? { openapi: "3.0.0", info: { title: "Kestrel GCS" }, paths: {} });
  });

  // --- Core: health & state ----------------------------------------------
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
      auth: ctx.auth?.enabled ?? false,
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
        auth: { enabled: config.auth.enabled },
        fleet: { enabled: config.fleet.enabled },
      },
    });
  });

  add("GET", "/api/missions", ({ res }) => {
    sendJson(res, 200, { ok: true, ...missionStore.list() });
  });

  add("POST", "/api/missions", async ({ req, res }) => {
    if (!capability(req, "mission.write")) return deny(res);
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
    if (!capability(req, ctx.auth.capabilityForAction(body.action))) return deny(res);
    const result = await ctx.dispatch(body.action, body.params ?? {}, { origin: "rest" });
    if (!result.ok) {
      const status = COMMAND_STATUS[result.error?.code] ?? 422;
      sendError(res, status, result.error?.code ?? "rejected", result.error?.message ?? "Command rejected.", result.error?.details);
      return;
    }
    ctx.auth?.audit.record({ actor: req.auth?.user?.id ?? "system", action: `command.${body.action}` });
    sendJson(res, 200, { ok: true, detail: result.detail ?? null, id: result.id ?? null });
  });

  add("POST", "/api/missions/run", async ({ req, res }) => {
    if (!capability(req, "command.mission")) return deny(res);
    const body = await readJson(req);
    const result = await ctx.runMission(body?.mission ?? null, "rest");
    if (!result.ok) {
      sendError(res, COMMAND_STATUS[result.error?.code] ?? 422, result.error?.code ?? "rejected", result.error?.message ?? "Mission rejected.", result.error?.details);
      return;
    }
    ctx.auth?.audit.record({ actor: req.auth?.user?.id ?? "system", action: "mission.run" });
    sendJson(res, 200, { ok: true, detail: result.detail ?? null });
  });

  add("GET", "/api/recordings", async ({ res }) => {
    const recordings = await recorder.list();
    sendJson(res, 200, { ok: true, recordings, active: recorder.state });
  });

  add("POST", "/api/recordings/start", async ({ req, res }) => {
    if (!capability(req, "recording.write")) return deny(res);
    const result = await recorder.start({ mission: hub.mission, source: hub.source });
    hub.setRecorder(recorder.state);
    ctx.broadcast({ t: "recorder", data: hub.recorder });
    ctx.onEvent("info", "record.started", "Flight recording started", result.session?.id ?? "");
    sendJson(res, 200, { ok: true, session: result.session });
  });

  add("POST", "/api/recordings/stop", async ({ req, res }) => {
    if (!capability(req, "recording.write")) return deny(res);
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
      res.setHeader("Content-Disposition", `attachment; filename="${params.id}.jsonl"`);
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
    if (!capability(req, "sim.fault")) return deny(res);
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

  add("POST", "/api/sim/reset", ({ req, res }) => {
    if (!ctx.sim) {
      sendError(res, 409, "not-simulated", "Reset requires simulator mode.");
      return;
    }
    if (!capability(req, "sim.fault")) return deny(res);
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