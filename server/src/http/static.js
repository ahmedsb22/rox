/**
 * Static frontend hosting with SPA fallback.
 *
 * When the bundle has not been built yet, serve an actionable page instead of a
 * bare 404: the first-run experience matters as much as the API.
 */

import path from "node:path";
import { isFile, sendFile, sendJson, securityHeaders } from "./respond.js";

const BUILD_HINT = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Kestrel GCS · frontend not built</title>
<style>
  :root { color-scheme: dark; }
  body { margin:0; min-height:100vh; display:grid; place-items:center;
    background:#070b12; color:#e8f0fa;
    font:15px/1.6 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif; }
  main { max-width:640px; padding:40px; border:1px solid #1d2a3d; border-radius:16px;
    background:linear-gradient(180deg,#0b1220,#080d16); }
  h1 { font-size:20px; letter-spacing:.08em; text-transform:uppercase; margin:0 0 8px; }
  p { color:#93a7c0; margin:0 0 18px; }
  code, pre { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; }
  pre { background:#050910; border:1px solid #172233; border-radius:10px;
    padding:14px 16px; color:#8ef0c6; overflow:auto; }
  a { color:#4fd1ff; }
  .tag { display:inline-block; font-size:11px; letter-spacing:.14em; text-transform:uppercase;
    color:#4fd1ff; border:1px solid #1d4c66; border-radius:999px; padding:3px 10px; margin-bottom:16px; }
</style></head>
<body><main>
  <div class="tag">Kestrel GCS</div>
  <h1>Frontend bundle not found</h1>
  <p>The API and WebSocket hub are running. Build the dashboard once, then reload:</p>
  <pre>npm install
npm run build
npm start</pre>
  <p>For iterative work use <code>npm run dev</code>, which serves the UI with hot reload
  and proxies <code>/api</code> and <code>/ws</code> to this server.</p>
  <p>API health: <a href="/api/health">/api/health</a> ·
  Raw state: <a href="/api/state">/api/state</a></p>
</main></body></html>`;

export async function serveStatic({ req, res, url, webDir }) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendJson(res, 405, {
      ok: false,
      error: { code: "method-not-allowed", message: "Only GET and HEAD are supported." },
    });
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    sendJson(res, 400, {
      ok: false,
      error: { code: "bad-path", message: "Malformed request path." },
    });
    return;
  }
  if (pathname.includes("\0")) {
    sendJson(res, 400, {
      ok: false,
      error: { code: "bad-path", message: "Malformed request path." },
    });
    return;
  }

  const root = path.resolve(webDir);
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const target = path.resolve(root, relative);
  const insideRoot = target === root || target.startsWith(`${root}${path.sep}`);

  if (!insideRoot) {
    sendJson(res, 403, {
      ok: false,
      error: { code: "forbidden", message: "Path is outside the web root." },
    });
    return;
  }

  if (await isFile(target)) {
    const immutable = /[\\/]assets[\\/]/.test(target);
    await sendFile(req, res, target, {
      cache: immutable ? "public, max-age=31536000, immutable" : "no-cache",
    });
    return;
  }

  // Unknown API route: JSON, never the SPA shell.
  if (pathname.startsWith("/api/")) {
    sendJson(res, 404, {
      ok: false,
      error: { code: "not-found", message: `No API route for ${pathname}.` },
    });
    return;
  }

  const indexFile = path.join(root, "index.html");
  if (await isFile(indexFile)) {
    // Client-side routes fall back to the app shell.
    await sendFile(req, res, indexFile, { cache: "no-cache" });
    return;
  }

  securityHeaders(res);
  res.writeHead(503, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(BUILD_HINT);
}
