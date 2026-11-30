#!/usr/bin/env node
/**
 * Development runner: the hub (Node) and the Vite dev server in one terminal.
 * Vite proxies /api and /ws to the hub, so the UI hot-reloads while the backend
 * keeps its single origin, safety loop and WebSocket fan-out.
 */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const isWindows = process.platform === "win32";
const npm = isWindows ? "npm.cmd" : "npm";
const hubPort = process.env.PORT || "8080";
const children = [];
let stopping = false;

function prefixStream(stream, label, color, target) {
  const prefix = `\u001b[${color}m[${label}]\u001b[0m `;
  createInterface({ input: stream }).on("line", (line) => {
    target.write(prefix + line + "\n");
  });
}

function launch(label, command, args, { color = "36", shell = false } = {}) {
  const child = spawn(command, args, {
    cwd: root,
    env: { ...process.env, FORCE_COLOR: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    shell,
  });
  children.push(child);
  prefixStream(child.stdout, label, color, process.stdout);
  prefixStream(child.stderr, label, color, process.stderr);

  child.on("error", (error) => {
    console.error(`[${label}] failed to start: ${error.message}`);
    shutdown(1);
  });
  child.on("exit", (code, signal) => {
    if (stopping) return;
    console.error(`\n[${label}] exited (${signal ?? code}). Stopping the stack.`);
    shutdown(code ?? 1);
  });
  return child;
}

function shutdown(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (!child.killed) child.kill();
  }
  setTimeout(() => process.exit(code), 150);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

console.log(
  `\nKestrel dev\n  hub        http://localhost:${hubPort}\n  dashboard  http://localhost:5173\n`,
);

launch("hub", process.execPath, [
  "--watch",
  "--env-file-if-exists=.env",
  "server/src/index.js",
]);

launch("web", npm, ["run", "dev", "--workspace", "web"], {
  shell: isWindows,
  color: "35",
});
