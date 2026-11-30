/** Entry point: load config, build the graph, listen, shut down cleanly. */

import { createApp } from "./core/app.js";
import { loadConfig } from "./config.js";

const config = loadConfig();
const app = await createApp(config);
await app.start();

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  app.logger.info(`Received ${signal}, shutting down`);
  try {
    await app.stop();
    process.exit(0);
  } catch (error) {
    app.logger.error("Shutdown failed", { error: error.message });
    process.exit(1);
  }
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("unhandledRejection", (reason) => {
  app.logger.error("Unhandled promise rejection", {
    reason: reason instanceof Error ? reason.message : String(reason),
  });
});
process.on("uncaughtException", (error) => {
  app.logger.error("Uncaught exception", { error: error.message, stack: error.stack });
  shutdown("uncaughtException");
});
