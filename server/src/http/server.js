/**
 * HTTP(S) server: auth gate, route table, then static SPA hosting.
 *
 * TLS is enabled when both TLS_CERT and TLS_KEY are configured, which also
 * upgrades the WebSocket to wss. When auth is enabled, every /api route except
 * the public allowlist requires a valid bearer token; the resolved claims are
 * attached to the request for downstream authorization.
 */

import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import { sendError } from "./respond.js";
import { serveStatic } from "./static.js";

const PUBLIC_PREFIXES = ["/api/auth/login", "/api/auth/refresh", "/api/health", "/api/openapi"];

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

export function createHttpServer({ config, routes, logger, auth, metrics }) {
  const useTls = Boolean(config.tls?.cert && config.tls?.key);
  const handler = async (req, res) => {
    const started = Date.now();
    let url;
    try {
      url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    } catch {
      res.writeHead(400).end();
      return;
    }

    try {
      // Authentication gate for the API.
      if (auth?.enabled && url.pathname.startsWith("/api/")) {
        const isPublic = PUBLIC_PREFIXES.some((prefix) => url.pathname.startsWith(prefix));
        if (!isPublic) {
          const resolved = auth.authenticate(req);
          if (!resolved) {
            metrics?.inc("kestrel_http_requests_total", 1, { result: "unauthorized" });
            sendError(res, 401, "unauthorized", "Authentication required.");
            return;
          }
          req.auth = resolved;
        }
      }

      for (const route of routes) {
        if (route.method !== req.method) continue;
        const params = matchPath(route.pattern, url.pathname);
        if (!params) continue;
        await route.handler({ req, res, url, params });
        metrics?.inc("kestrel_http_requests_total", 1, {
          method: req.method,
          result: res.statusCode < 400 ? "ok" : "error",
        });
        logger.debug("request", {
          method: req.method,
          path: url.pathname,
          status: res.statusCode,
          ms: Date.now() - started,
        });
        return;
      }

      await serveStatic({ req, res, url, webDir: config.webDir });
      metrics?.inc("kestrel_http_requests_total", 1, { result: "static" });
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
      if (!res.headersSent) sendError(res, 500, "internal", "Internal server error.");
      else res.end();
    }
  };

  const server = useTls
    ? https.createServer(
        { cert: fs.readFileSync(config.tls.cert), key: fs.readFileSync(config.tls.key) },
        handler,
      )
    : http.createServer(handler);

  server.on("clientError", (error, socket) => {
    if (!socket.writable) return;
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
  });

  return server;
}