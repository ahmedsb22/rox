/** HTTP server: route table first, then static SPA hosting. */

import http from "node:http";
import { sendError } from "./respond.js";
import { serveStatic } from "./static.js";

function segments(pathname) {
  return pathname.split("/").filter(Boolean);
}

/** Match "/api/missions/:id" against a pathname; returns params or null. */
function matchPath(pattern, pathname) {
  const expected = segments(pattern);
  const actual = segments(pathname);
  if (expected.length !== actual.length) return null;
  const params = {};
  for (let i = 0; i < expected.length; i += 1) {
    const part = expected[i];
    if (part.startsWith(":")) {
      try {
        params[part.slice(1)] = decodeURIComponent(actual[i]);
      } catch {
        return null;
      }
    } else if (part !== actual[i]) {
      return null;
    }
  }
  return params;
}

export function createHttpServer({ config, routes, logger }) {
  const server = http.createServer(async (req, res) => {
    const started = Date.now();
    let url;
    try {
      url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    } catch {
      res.writeHead(400).end();
      return;
    }

    try {
      for (const route of routes) {
        if (route.method !== req.method) continue;
        const params = matchPath(route.pattern, url.pathname);
        if (!params) continue;
        await route.handler({ req, res, url, params });
        logger.debug("request", {
          method: req.method,
          path: url.pathname,
          status: res.statusCode,
          ms: Date.now() - started,
        });
        return;
      }

      await serveStatic({ req, res, url, webDir: config.webDir });
      logger.debug("static", {
        method: req.method,
        path: url.pathname,
        status: res.statusCode,
        ms: Date.now() - started,
      });
    } catch (error) {
      if (error?.code === "body-too-large") {
        if (!res.headersSent) sendError(res, 413, error.code, error.message);
        else res.end();
        return;
      }
      if (error?.code === "invalid-json" || error?.code === "read-failed") {
        if (!res.headersSent) sendError(res, 400, error.code, error.message);
        else res.end();
        return;
      }
      logger.error("Request failed", {
        path: url.pathname,
        error: error?.message,
        stack: error?.stack,
      });
      if (!res.headersSent) {
        sendError(res, 500, "internal", "Internal server error.");
      } else {
        res.end();
      }
    }
  });

  server.on("clientError", (error, socket) => {
    if (!socket.writable) return;
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
  });

  return server;
}
