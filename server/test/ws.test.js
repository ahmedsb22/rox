import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { WebSocket } from "ws";
import { createApp } from "../src/core/app.js";
import { makeTempDir, testConfig, waitFor } from "./helpers.js";

test("ws: hello, telemetry stream, command acks and mission saves", async (t) => {
  const dir = await makeTempDir();
  const app = await createApp(testConfig(dir));
  await app.start();

  const socket = new WebSocket(`ws://127.0.0.1:${app.port}/ws`);
  const messages = [];
  socket.on("message", (data) => {
    try {
      messages.push(JSON.parse(data.toString()));
    } catch {
      // Ignore malformed frames; the test asserts on known types.
    }
  });

  t.after(async () => {
    socket.terminate();
    await app.stop();
    await fs.rm(dir, { recursive: true, force: true });
  });

  await waitFor(() => messages.some((message) => message.t === "hello"));
  const hello = messages.find((message) => message.t === "hello");
  assert.equal(hello.protocol, 1);
  assert.equal(hello.sim, true);

  await waitFor(() => messages.some((message) => message.t === "telemetry"), {
    timeoutMs: 4000,
  });
  const snapshot = await waitFor(() =>
    messages.find((message) => message.t === "snapshot"),
  );
  assert.equal(snapshot.data.source, "sim");
  assert.ok(snapshot.data.mission);

  socket.send(JSON.stringify({ t: "cmd", id: "arm-1", action: "arm" }));
  const armAck = await waitFor(() =>
    messages.find((message) => message.t === "ack" && message.id === "arm-1"),
  );
  assert.equal(armAck.ok, true, JSON.stringify(armAck));

  socket.send(
    JSON.stringify({
      t: "cmd",
      id: "bad-1",
      action: "goto",
      params: { lat: 999, lon: 0 },
    }),
  );
  const badAck = await waitFor(() =>
    messages.find((message) => message.t === "ack" && message.id === "bad-1"),
  );
  assert.equal(badAck.ok, false);
  assert.equal(badAck.error.code, "invalid-position");

  socket.send(
    JSON.stringify({
      t: "mission.save",
      id: "save-1",
      mission: {
        name: "WS mission",
        waypoints: [
          { lat: 47.3979, lon: 8.5458, altRel: 25, speed: 5 },
          { lat: 47.3985, lon: 8.5462, altRel: 25, speed: 5 },
        ],
      },
    }),
  );
  const saveAck = await waitFor(() =>
    messages.find((message) => message.t === "ack" && message.id === "save-1"),
  );
  assert.equal(saveAck.ok, true);
  const missionMessage = await waitFor(() =>
    messages.find((message) => message.t === "mission"),
  );
  assert.equal(missionMessage.mission.name, "WS mission");
  assert.equal(missionMessage.verdict.valid, true);

  socket.send(JSON.stringify({ t: "ping", at: 1234 }));
  const pong = await waitFor(() =>
    messages.find((message) => message.t === "pong"),
  );
  assert.equal(pong.at, 1234);
  assert.ok(pong.serverTime > 0);
});
