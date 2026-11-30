/**
 * Composition root.
 *
 * Everything hangs off one explicit object graph: config -> stores -> source ->
 * hub -> automation -> transports. Nothing imports a singleton, so the whole
 * stack can be started on an ephemeral port inside a test.
 */

import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  MAX_MESSAGE_BYTES,
  PROTOCOL_VERSION,
  makeAck,
  parseClientMessage,
  validateCommand,
} from "../../../shared/protocol.js";
import { validateMission } from "../../../shared/mission.js";
import { Ros2Link } from "../bridge/ros2-link.js";
import { createHttpServer } from "../http/server.js";
import { createRoutes } from "../http/routes.js";
import { createLogger } from "../logger.js";
import { MissionStore } from "../mission/store.js";
import { Recorder } from "../recorder/recorder.js";
import { SafetyGuard } from "../safety/guard.js";
import { Simulator } from "../sim/simulator.js";
import { StateHub } from "../state/hub.js";
import { createWebSocketHub } from "../ws/hub.js";

/** Build the runtime application graph without opening sockets. */
export async function createApp(config) {
  const logger = createLogger(config.logLevel).child("gcs");
  const missionStore = new MissionStore({
    file: path.join(config.dataDir, "missions.json"),
    home: config.sim.home,
    logger: logger.child("missions"),
  });
  await missionStore.init();

  const recorder = new Recorder({
    dir: path.join(config.dataDir, "recordings"),
    maxSamples: config.recorder.maxSamples,
    logger: logger.child("recorder"),
  });
  await recorder.init();

  let sim = null;
  let link = null;
  let source = config.source === "sim" ? "sim" : "ros2";

  const createSimulator = () =>
    new Simulator({
      home: config.sim.home,
      limits: config.limits,
      seed: config.sim.seed,
      logger: logger.child("sim"),
    });

  if (config.source === "sim") {
    sim = createSimulator();
    source = "sim";
  } else if (config.source === "ros2") {
    link = new Ros2Link({ url: config.ros2.url, logger: logger.child("ros2") });
    await link.waitUntilConnected(config.ros2.connectTimeoutMs);
    if (!link.connected) {
      logger.warn(
        "ROS 2 gateway not reachable yet; the dashboard will show an offline link until it connects.",
        { url: config.ros2.url },
      );
    }
    source = "ros2";
  } else {
    link = new Ros2Link({ url: config.ros2.url, logger: logger.child("ros2") });
    const connected = await link.waitUntilConnected(config.ros2.connectTimeoutMs);
    if (connected) {
      source = "ros2";
      logger.info("Telemetry source: ROS 2 gateway", { url: config.ros2.url });
    } else {
      link.stop();
      link = null;
      sim = createSimulator();
      source = "sim";
      logger.info(
        "Telemetry source: built-in simulator (no ROS 2 gateway detected). Set PX4_SOURCE=ros2 to require the gateway.",
      );
    }
  }

  const hub = new StateHub({
    limits: config.limits,
    protocol: PROTOCOL_VERSION,
    source,
    sim: source === "sim",
    version: config.version,
    simHome: config.sim.home,
  });
  hub.setMission(missionStore.active());
  hub.setLink({ source, url: link?.url ?? null });
  hub.recordEvent(
    "info",
    "system.ready",
    "Kestrel GCS online",
    source === "sim"
      ? "Built-in simulator active - no hardware in the loop."
      : `Telemetry source: ROS 2 gateway at ${config.ros2.url}`,
  );
  hub.recordEvent(
    "info",
    "system.library",
    "Mission library loaded",
    `${missionStore.list().missions.length} saved mission(s).`,
  );

  let ws = null;
  let port = config.port;
  let lastRecorderSync = 0;
  const timers = [];

  const safetyGuard = new SafetyGuard({
    limits: config.limits,
    logger: logger.child("safety"),
    onAction: (action) => {
      emitEvent(
        "warning",
        `safety.${action.code}`,
        `Safety automation: ${String(action.action).toUpperCase()}`,
        action.reason,
      );
      dispatch(action.action, { reason: action.reason }, { origin: "safety" }).catch(
        (error) => logger.error("Safety action failed", { error: error.message }),
      );
    },
    onEvent: ({ alert }) => {
      emitEvent(alert.severity, alert.code, alert.title, alert.detail);
    },
  });

  // ---------------------------------------------------------------------
  // Capabilities
  // ---------------------------------------------------------------------

  function broadcast(message) {
    ws?.broadcast(message);
  }

  function emitEvent(severity, code, title, detail = "") {
    const event = hub.recordEvent(severity, code, title, detail);
    broadcast({ t: "event", event });
    return event;
  }

  function onMissionChanged(mission, verdict) {
    hub.setMission(mission);
    broadcast({ t: "mission", mission, verdict: verdict ?? null });
    if (link?.connected) link.send({ t: "mission.set", mission });
  }

  /**
   * Single command path shared by REST, WebSocket and safety automation.
   * Returns `{ok, detail}` or `{ok:false, error}`.
   */
  async function dispatch(action, params = {}, meta = {}) {
    const validation = validateCommand(action, params, {
      limits: config.limits,
      home: hub.telemetry?.home ?? config.sim.home,
    });
    if (!validation.ok) return validation;

    const clean = validation.params;
    logger.info("Command", {
      action,
      origin: meta.origin ?? "operator",
      ...(Object.keys(clean).length ? { params: clean } : {}),
    });

    if (sim) {
      if (action === "mission.start" && clean.mission) {
        const verdict = validateMission(clean.mission, {
          home: clean.mission.home ?? config.sim.home,
        });
        if (!verdict.valid) {
          return {
            ok: false,
            error: {
              code: "invalid-mission",
              message: "The mission is not flyable.",
              details: verdict.errors,
            },
          };
        }
      }
      const result = sim.command(action, clean);
      if (!result.ok) return result;
      emitEvent("info", `cmd.${action}`, "Command accepted", result.detail ?? "");
      return result;
    }

    if (!link?.connected) {
      return {
        ok: false,
        error: {
          code: "link-offline",
          message: "The ROS 2 gateway is not connected. Start SITL and the gateway.",
        },
      };
    }

    if (action === "mission.start" && clean.mission) {
      link.send({ t: "mission.set", mission: clean.mission });
    }
    const id = randomUUID();
    if (!link.send({ t: "cmd", id, action, params: clean })) {
      return {
        ok: false,
        error: { code: "link-offline", message: "Gateway send failed." },
      };
    }
    return { ok: true, detail: "Forwarded to the ROS 2 gateway.", id };
  }

  async function runMission(input = null, origin = "dashboard") {
    let mission = null;
    let verdict = null;
    if (input) {
      const saved = await missionStore.save(input);
      mission = saved.mission;
      verdict = saved.verdict;
      onMissionChanged(mission, verdict);
    } else {
      mission = missionStore.active();
    }
    if (!mission) {
      return {
        ok: false,
        error: {
          code: "not-found",
          message: "No mission is active. Add waypoints first.",
        },
      };
    }
    verdict = validateMission(mission, {
      home: mission.home ?? config.sim.home,
    });
    if (!verdict.valid) {
      return {
        ok: false,
        error: {
          code: "invalid-mission",
          message: "The mission is not flyable. Fix the highlighted items.",
          details: verdict.errors,
        },
      };
    }
    return dispatch("mission.start", { mission }, { origin });
  }

  // ---------------------------------------------------------------------
  // Transports
  // ---------------------------------------------------------------------

  const routes = createRoutes({
    config,
    hub,
    missionStore,
    recorder,
    logger: logger.child("api"),
    sim,
    dispatch,
    runMission,
    broadcast,
    onEvent: emitEvent,
    onMissionChanged,
    getClientCount: () => ws?.count() ?? 0,
    gatewayState: () =>
      sim ? "simulated" : link?.connected ? "connected" : "offline",
  });
  const routedServer = createHttpServer({
    config,
    logger: logger.child("http"),
    routes,
  });

  ws = createWebSocketHub({
    server: routedServer,
    path: "/ws",
    maxPayload: MAX_MESSAGE_BYTES,
    logger: logger.child("ws"),
    onConnection: (socket) => {
      ws.send(socket, {
        t: "hello",
        protocol: PROTOCOL_VERSION,
        serverTime: Date.now(),
        source: hub.source,
        sim: hub.sim,
        version: config.version,
      });
      ws.send(socket, { t: "snapshot", data: hub.snapshot() });
      logger.info("Dashboard connected", { clients: ws.count() });
    },
    onMessage: (socket, data) => handleSocketMessage(socket, data),
    onClose: () => {
      logger.info("Dashboard disconnected", { clients: ws.count() });
    },
  });

  /** Best-effort request id for acks that fail before the protocol can parse. */
  function requestIdOf(data) {
    try {
      const value = JSON.parse(data.toString());
      return typeof value?.id === "string" ? value.id : undefined;
    } catch {
      return undefined;
    }
  }

  async function handleSocketMessage(socket, data) {
    const parsed = parseClientMessage(data, {
      limits: config.limits,
      home: hub.telemetry?.home ?? config.sim.home,
    });
    if (!parsed.ok) {
      ws.send(socket, {
        t: "ack",
        id: requestIdOf(data),
        ok: false,
        error: parsed.error,
      });
      return;
    }
    const message = parsed.message;

    if (message.t === "ping") {
      ws.send(socket, { t: "pong", at: message.at, serverTime: Date.now() });
      return;
    }
    if (message.t === "hello") {
      ws.send(socket, {
        t: "hello",
        protocol: PROTOCOL_VERSION,
        serverTime: Date.now(),
        source: hub.source,
        sim: hub.sim,
        version: config.version,
      });
      ws.send(socket, { t: "snapshot", data: hub.snapshot() });
      return;
    }

    const ackId = message.id;
    try {
      switch (message.t) {
        case "cmd": {
          const result = await dispatch(message.action, message.params, {
            origin: "dashboard",
          });
          ws.send(socket, makeAck(ackId, result));
          break;
        }
        case "mission.save": {
          const { mission, verdict } = await missionStore.save(message.mission);
          onMissionChanged(mission, verdict);
          ws.send(
            socket,
            makeAck(ackId, {
              ok: true,
              detail: verdict.valid
                ? "Mission saved."
                : "Draft saved with issues to resolve before flight.",
            }),
          );
          ws.broadcast({ t: "verdict", verdict });
          break;
        }
        case "mission.run": {
          const result = await runMission(message.mission ?? null, "dashboard");
          ws.send(socket, makeAck(ackId, result));
          break;
        }
        case "record.start": {
          const result = await recorder.start({
            mission: hub.mission,
            source: hub.source,
          });
          hub.setRecorder(recorder.state);
          broadcast({ t: "recorder", data: hub.recorder });
          emitEvent("info", "record.started", "Flight recording started", result.session?.id ?? "");
          ws.send(socket, makeAck(ackId, { ok: true, detail: "Recording started." }));
          break;
        }
        case "record.stop": {
          const result = await recorder.stop();
          hub.setRecorder(recorder.state);
          broadcast({ t: "recorder", data: hub.recorder });
          emitEvent("info", "record.stopped", "Flight recording stopped", `${result.session?.samples ?? 0} samples`);
          ws.send(socket, makeAck(ackId, { ok: true, detail: "Recording stopped." }));
          break;
        }
        case "sim.inject": {
          if (!sim) {
            ws.send(socket, makeAck(ackId, {
              ok: false,
              error: { code: "not-simulated", message: "Fault injection requires simulator mode." },
            }));
            break;
          }
          const result = sim.inject(message.fault);
          emitEvent(
            "warning",
            "sim.fault",
            `Fault injected: ${message.fault}`,
            "Simulator only. No flight controller was harmed.",
          );
          ws.send(socket, makeAck(ackId, result));
          break;
        }
        default:
          ws.send(socket, makeAck(ackId, {
            ok: false,
            error: { code: "unsupported", message: `Unsupported message type "${message.t}".` },
          }));
      }
    } catch (error) {
      logger.error("WebSocket command failed", { error: error.message, type: message.t });
      ws.send(socket, makeAck(ackId, {
        ok: false,
        error: { code: "internal", message: "Command failed. See server logs." },
      }));
    }
  }

  // ---------------------------------------------------------------------
  // Source wiring and periodic work
  // ---------------------------------------------------------------------

  function updateLinkFreshness(now) {
    if (!hub.telemetry) return;
    const age = now - hub.link.lastAt;
    const nextState =
      age > config.limits.linkLostMs
        ? "offline"
        : age > config.limits.linkWarnMs
          ? "degraded"
          : "connected";
    if (hub.link.state !== nextState) {
      hub.setLink({ state: nextState });
      broadcast({ t: "link", data: hub.link });
      if (nextState === "offline") {
        emitEvent(
          "critical",
          "link.lost",
          "Telemetry link lost",
          `No vehicle data for ${(age / 1000).toFixed(1)} s.`,
        );
      }
    }
  }

  if (link) {
    link.on("telemetry", (frame) => {
      if (!frame || typeof frame !== "object") return;
      const events = hub.setTelemetry({
        ...frame,
        source: "ros2",
        sim: false,
        t: Number.isFinite(frame.t) ? frame.t : Date.now(),
      });
      for (const event of events) broadcast({ t: "event", event });
      updateLinkFreshness(Date.now());
    });

    link.on("state", (info) => {
      hub.setLink({
        state: info.state === "connected" ? "connected" : "offline",
        latencyMs: link.latencyMs ?? null,
        url: link.url,
      });
      broadcast({ t: "link", data: hub.link });
      if (info.state === "connected") {
        emitEvent("info", "link.connected", "ROS 2 gateway connected", link.url);
      } else if (info.previous === "connected") {
        emitEvent(
          "warning",
          "link.disconnected",
          "ROS 2 gateway disconnected",
          "Reconnecting. Safety automation will act if telemetry stays stale.",
        );
      }
    });

    link.on("latency", (ms) => {
      hub.setLink({ latencyMs: ms });
    });
    link.on("ack", (message) => broadcast({ t: "gateway-ack", data: message }));
    link.on("gateway-event", (event) => {
      if (!event) return;
      emitEvent(
        event.severity ?? "info",
        event.code ?? "gateway",
        event.title ?? "Gateway",
        event.detail ?? "",
      );
    });
    link.on("bridge", (data) => {
      hub.gateway = data;
    });
  }

  function startLoops() {
    if (sim) {
      const tickMs = Math.max(5, Math.round(1000 / config.sim.tickHz));
      const everyTicks = Math.max(
        1,
        Math.round(config.sim.tickHz / config.sim.telemetryHz),
      );
      let tickCount = 0;
      timers.push(
        setInterval(() => {
          const now = Date.now();
          sim.tick(now);
          tickCount += 1;
          if (tickCount % everyTicks !== 0) return;
          updateLinkFreshness(now);
          if (sim.isLinkDown(now)) return;
          const events = hub.setTelemetry(sim.frame(now));
          for (const event of events) broadcast({ t: "event", event });
        }, tickMs),
      );
    }

    if (link) link.start();

    timers.push(
      setInterval(() => {
        if (hub.telemetry) broadcast({ t: "telemetry", data: hub.telemetry });
      }, 100),
    );

    timers.push(
      setInterval(() => {
        broadcast({ t: "snapshot", data: hub.snapshot() });
      }, 1000),
    );

    timers.push(
      setInterval(() => {
        if (!recorder.state.recording || !hub.telemetry) return;
        recorder.append(hub.telemetry);
        if (Date.now() - lastRecorderSync > 1000) {
          lastRecorderSync = Date.now();
          hub.setRecorder(recorder.state);
        }
      }, Math.max(50, Math.round(1000 / config.recorder.sampleHz))),
    );

    let lastSafetySignature = "";
    timers.push(
      setInterval(() => {
        const result = safetyGuard.evaluate({
          telemetry: hub.telemetry,
          mission: hub.mission,
          link: hub.link,
        });
        hub.setSafety({ level: result.level, alerts: result.alerts });
        const signature = `${result.level}:${result.alerts.map((a) => a.code).join(",")}`;
        if (signature !== lastSafetySignature) {
          lastSafetySignature = signature;
          broadcast({ t: "safety", data: hub.safety });
        }
      }, config.safetyIntervalMs),
    );

    // Keep timers from holding the process open during shutdown.
    for (const timer of timers) timer.unref?.();
  }

  const app = {
    config,
    logger,
    hub,
    missionStore,
    recorder,
    safetyGuard,
    get sim() {
      return sim;
    },
    get link() {
      return link;
    },
    get httpServer() {
      return routedServer;
    },
    get port() {
      return port;
    },
    dispatch,
    runMission,
    async start() {
      await new Promise((resolve, reject) => {
        const onError = (error) => reject(error);
        routedServer.once("error", onError);
        routedServer.listen(config.port, config.host, () => {
          routedServer.removeListener("error", onError);
          resolve();
        });
      });
      port = routedServer.address().port;
      startLoops();
      const host = config.host === "0.0.0.0" ? "localhost" : config.host;
      logger.info("Kestrel GCS ready", {
        dashboard: `http://${host}:${port}`,
        source: hub.source,
        dataDir: config.dataDir,
      });
      return app;
    },
    async stop() {
      for (const timer of timers) clearInterval(timer);
      timers.length = 0;
      try {
        await ws?.close();
      } catch {
        // Never block shutdown on socket cleanup.
      }
      link?.stop();
      await recorder.stop().catch(() => {});
      await new Promise((resolve) => {
        routedServer.close(() => resolve());
        routedServer.closeAllConnections?.();
      });
    },
  };

  logger.debug("Application graph created", {
    source,
    sim: Boolean(sim),
    gateway: Boolean(link),
    dataDir: config.dataDir,
  });

  return app;
}
