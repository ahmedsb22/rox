/** Small HTTP helpers: JSON bodies, safe file streaming, consistent errors. */

import fs from "node:fs";
import path from "node:path";

export const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

export function securityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' ws: wss:; font-src 'self' data:; base-uri 'none'; form-action 'none'",
  );
}

export function sendJson(res, status, payload) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  securityHeaders(res);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

export function sendError(res, status, code, message, details) {
  sendJson(res, status, {
    ok: false,
    error: { code, message, ...(details ? { details } : {}) },
  });
}

export function readJson(req, { limit = 256 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject({
          code: "body-too-large",
          message: `Request body exceeds ${Math.round(limit / 1024)} KB.`,
        });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject({ code: "invalid-json", message: "Request body is not valid JSON." });
      }
    });
    req.on("error", (error) =>
      reject({ code: "read-failed", message: error.message }),
    );
  });
}

export async function isFile(filePath) {
  try {
    const stat = await fs.promises.stat(filePath);
    return stat.isFile();
  } catch {
    return false;
  }
}

/**
 * Stream a file with ETag revalidation and optional immutable caching.
 * Returns true when a response was written.
 */
export async function sendFile(req, res, filePath, { cache = "no-cache" } = {}) {
  let stat;
  try {
    stat = await fs.promises.stat(filePath);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;

  const etag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  securityHeaders(res);
  res.setHeader("ETag", etag);
  res.setHeader("Cache-Control", cache);
  res.setHeader(
    "Content-Type",
    MIME_TYPES[path.extname(filePath).toLowerCase()] ?? "application/octet-stream",
  );

  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304);
    res.end();
    return true;
  }

  res.writeHead(200, { "Content-Length": stat.size });
  if (req.method === "HEAD") {
    res.end();
    return true;
  }

  await new Promise((resolve) => {
    const stream = fs.createReadStream(filePath);
    stream.on("error", () => {
      res.destroy();
      resolve();
    });
    stream.on("end", resolve);
    stream.pipe(res);
  });
  return true;
}
