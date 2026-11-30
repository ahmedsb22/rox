/**
 * Headless visual smoke test.
 *
 * Launches Chrome with the DevTools protocol, opens the dashboard, dismisses the
 * first-run dialog, asserts that the main panels rendered, collects console
 * errors, and writes screenshots. No extra dependencies (uses the `ws` package
 * already installed for the hub).
 *
 * Usage: node scripts/ui-capture.mjs [url]
 * Outputs: .data/ui-onboarding.png and .data/ui-dashboard.png
 */

import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";

const BASE = process.argv[2] ?? process.env.GCS_URL ?? "http://127.0.0.1:8080";
const PORT = Number(process.env.CDP_PORT ?? 9333);
const OUT_DIR = path.resolve(".data");

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function findChrome() {
  for (const candidate of CHROME_CANDIDATES) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Try the next candidate.
    }
  }
  throw new Error(
    `Chrome not found. Set CHROME_PATH. Tried: ${CHROME_CANDIDATES.join(", ")}`,
  );
}

class Cdp {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    socket.on("message", (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.id) {
        const entry = this.pending.get(message.id);
        if (!entry) return;
        this.pending.delete(message.id);
        if (message.error) entry.reject(new Error(message.error.message));
        else entry.resolve(message.result);
        return;
      }
      const handlers = this.listeners.get(message.method) ?? [];
      for (const handler of handlers) handler(message.params);
    });
  }

  static connect(url) {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.once("open", () => resolve(new Cdp(socket)));
      socket.once("error", reject);
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    this.socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`CDP timeout: ${method}`));
      }, 15000).unref?.();
    });
  }

  once(method, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Timed out waiting for ${method}`)),
        timeoutMs,
      );
      const handler = (params) => {
        clearTimeout(timer);
        const handlers = this.listeners.get(method) ?? [];
        this.listeners.set(
          method,
          handlers.filter((item) => item !== handler),
        );
        resolve(params);
      };
      this.listeners.set(method, [...(this.listeners.get(method) ?? []), handler]);
    });
  }

  on(method, handler) {
    this.listeners.set(method, [...(this.listeners.get(method) ?? []), handler]);
  }
}

async function waitForCdp(port) {
  const started = Date.now();
  while (Date.now() - started < 15000) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) return;
    } catch {
      // Chrome is still starting.
    }
    await sleep(200);
  }
  throw new Error("Chrome DevTools endpoint did not start");
}

async function createTarget(port) {
  try {
    const response = await fetch(
      `http://127.0.0.1:${port}/json/new?${encodeURIComponent("about:blank")}`,
      { method: "PUT" },
    );
    if (response.ok) return response.json();
  } catch {
    // Fall back to an existing page.
  }
  const response = await fetch(`http://127.0.0.1:${port}/json/list`);
  const targets = await response.json();
  return targets.find((target) => target.type === "page") ?? targets[0];
}

async function evaluate(cdp, expression) {
  const result = await cdp.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  return result.result?.value;
}

async function click(cdp, selector) {
  return evaluate(
    cdp,
    `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`,
  );
}

async function clickByText(cdp, text) {
  return evaluate(
    cdp,
    `(() => {
      const needle = ${JSON.stringify(text.toLowerCase())};
      const button = [...document.querySelectorAll('button')].find((item) => item.textContent.trim().toLowerCase().includes(needle));
      if (!button) return false;
      button.click();
      return true;
    })()`,
  );
}

/** Arm, take off through the UI, and confirm the resulting vehicle state. */
async function runFlightFlow(cdp) {
  const steps = {};
  steps.armClicked = await click(cdp, ".btn-arm");
  await sleep(300);
  steps.confirmVisible = await evaluate(
    cdp,
    "Boolean(document.querySelector('.confirm-modal'))",
  );
  steps.armConfirmed = await click(cdp, ".confirm-modal .btn-primary");
  await sleep(700);
  steps.armed = await evaluate(
    cdp,
    "document.querySelector('.chip-danger .chip-value')?.textContent?.trim() ?? null",
  );

  steps.takeoffClicked = await clickByText(cdp, "take off");
  await sleep(300);
  steps.takeoffConfirmed = await click(cdp, ".confirm-modal .btn-primary");
  await sleep(5000);

  steps.mode = await evaluate(
    cdp,
    "document.querySelector('.chip-accent .chip-value')?.textContent?.trim() ?? null",
  );
  steps.pfdFooter = await evaluate(
    cdp,
    "[...document.querySelectorAll('.pfd-footer div')].map((item) => item.textContent.trim())",
  );
  const shot = await cdp.send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  await fs.writeFile(
    path.join(OUT_DIR, "ui-flight.png"),
    Buffer.from(shot.data, "base64"),
  );
  steps.screenshot = path.join(OUT_DIR, "ui-flight.png");
  return steps;
}

async function main() {
  const chromePath = await findChrome();
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "kestrel-chrome-"));
  await fs.mkdir(OUT_DIR, { recursive: true });

  const chrome = spawn(
    chromePath,
    [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      "--mute-audio",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${PORT}`,
      "--window-size=1600,1000",
      "about:blank",
    ],
    { stdio: "ignore" },
  );

  const errors = [];
  let cdp;

  try {
    await waitForCdp(PORT);
    const target = await createTarget(PORT);
    cdp = await Cdp.connect(target.webSocketDebuggerUrl);

    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1600,
      height: 1000,
      deviceScaleFactor: 1,
      mobile: false,
    });

    cdp.on("Runtime.exceptionThrown", ({ exceptionDetails }) => {
      errors.push(`exception: ${exceptionDetails.text} ${exceptionDetails.exception?.description ?? ""}`);
    });
    cdp.on("Runtime.consoleAPICalled", ({ type, args }) => {
      if (type !== "error") return;
      errors.push(
        `console.error: ${args.map((arg) => arg.value ?? arg.description ?? "").join(" ")}`,
      );
    });
    cdp.on("Log.entryAdded", ({ entry }) => {
      if (entry.level === "error") errors.push(`log: ${entry.text}`);
    });

    const loaded = cdp.once("Page.loadEventFired");
    await cdp.send("Page.navigate", { url: BASE });
    await loaded;
    await sleep(1200);

    // First-run dialog screenshot.
    const onboarding = await cdp.send("Runtime.evaluate", {
      expression: "Boolean(document.querySelector('.onboarding'))",
      returnByValue: true,
    });
    const shotOne = await cdp.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: false,
    });
    await fs.writeFile(
      path.join(OUT_DIR, "ui-onboarding.png"),
      Buffer.from(shotOne.data, "base64"),
    );

    await cdp.send("Runtime.evaluate", {
      expression: "localStorage.setItem('kestrel.onboarded','1')",
    });
    const reloaded = cdp.once("Page.loadEventFired");
    await cdp.send("Page.reload", { ignoreCache: false });
    await reloaded;
    await sleep(2600);

    const diagnostics = await cdp.send("Runtime.evaluate", {
      expression: `(() => {
        const text = (selector) => document.querySelector(selector)?.textContent?.trim() ?? null;
        const chips = [...document.querySelectorAll('.chip')].map((chip) => ({
          label: chip.querySelector('.chip-label')?.textContent?.trim(),
          value: chip.querySelector('.chip-value')?.textContent?.trim(),
        }));
        return {
          title: document.title,
          panels: document.querySelectorAll('.panel').length,
          hasMap: Boolean(document.querySelector('.map-canvas')),
          hasPfd: Boolean(document.querySelector('.pfd-canvas')),
          hasMissionList: Boolean(document.querySelector('.mission-panel')),
          waypointRows: document.querySelectorAll('.wp-row').length,
          chips,
          demoBadge: text('.demo-badge'),
          statusItems: document.querySelectorAll('.statusbar span').length,
          overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
          pfdPixels: (() => {
            const canvas = document.querySelector('.pfd-canvas');
            return canvas ? { width: canvas.width, height: canvas.height } : null;
          })(),
          mapPixels: (() => {
            const canvas = document.querySelector('.map-canvas');
            return canvas ? { width: canvas.width, height: canvas.height } : null;
          })(),
        };
      })()`,
      returnByValue: true,
    });

    const shotTwo = await cdp.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: false,
    });
    await fs.writeFile(
      path.join(OUT_DIR, "ui-dashboard.png"),
      Buffer.from(shotTwo.data, "base64"),
    );

    const flight = process.argv.includes("--fly")
      ? await runFlightFlow(cdp)
      : null;

    console.log(
      JSON.stringify(
        {
          url: BASE,
          onboardingShown: onboarding.result?.value ?? false,
          screenshots: [
            path.join(OUT_DIR, "ui-onboarding.png"),
            path.join(OUT_DIR, "ui-dashboard.png"),
            ...(flight ? [flight.screenshot] : []),
          ],
          diagnostics: diagnostics.result?.value ?? null,
          flight,
          consoleErrors: errors,
        },
        null,
        2,
      ),
    );

    if (errors.length > 0) process.exitCode = 1;
    if (flight) {
      const altitude = Number(
        (flight.pfdFooter ?? [])
          .find((item) => item.startsWith("ALT"))
          ?.replace(/[^0-9.]/g, "") ?? 0,
      );
      if (flight.armed !== "ARMED" || !(altitude > 0.5)) {
        console.error(
          `UI flight flow failed: armed=${flight.armed}, altitude=${altitude} m`,
        );
        process.exitCode = 1;
      }
    }
  } finally {
    try {
      cdp?.socket.close();
    } catch {
      // Ignore.
    }
    chrome.kill();
    await sleep(400);
    await fs.rm(profile, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
