import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.mjs";
import { T3Client } from "./t3.mjs";
import { HuntEngine } from "./engine.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const distDir = path.join(repoRoot, "dist");

const MIME = {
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
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

async function fetchTracker(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("tracker request timed out")), timeoutMs);
  try {
    const response = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`tracker responded ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

const config = loadConfig();
const t3Client = new T3Client({
  baseUrl: config.t3BaseUrl,
  token: config.t3Token,
  timeoutMs: config.t3TimeoutMs,
});
const engine = new HuntEngine({ config, t3Client, fetchTracker });
void engine.start();

function sendJson(res, status, payload, cache = "no-store") {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": cache,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  res.end(body);
}

function sendText(res, status, text, type = "text/plain; charset=utf-8") {
  const body = Buffer.from(text);
  res.writeHead(status, {
    "Content-Type": type,
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

function serveStatic(req, res, pathname) {
  let relative;
  try {
    relative = decodeURIComponent(pathname);
  } catch {
    return sendText(res, 400, "bad request\n");
  }
  if (relative === "/") relative = "/index.html";
  const target = path.resolve(distDir, `.${relative}`);
  if (!target.startsWith(distDir + path.sep) && target !== distDir) {
    return sendText(res, 403, "forbidden\n");
  }
  fs.stat(target, (err, stat) => {
    if (err || !stat.isFile()) {
      if (!path.extname(relative)) {
        // SPA fallback for client routes.
        return sendFile(res, path.join(distDir, "index.html"), true);
      }
      return sendText(res, 404, "not found\n");
    }
    return sendFile(res, target, false);
  });
}

function sendFile(res, filePath, fallback) {
  fs.readFile(filePath, (err, data) => {
    if (err) {
      if (fallback) return sendText(res, 503, "frontend is not built yet\n");
      return sendText(res, 404, "not found\n");
    }
    const ext = path.extname(filePath).toLowerCase();
    const isAsset = filePath.includes(`${path.sep}assets${path.sep}`);
    const headers = {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Content-Length": data.length,
      "Cache-Control": isAsset ? "public, max-age=31536000, immutable" : "no-cache",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    };
    if (ext === ".html") {
      headers["Content-Security-Policy"] =
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; worker-src 'self' blob:; base-uri 'self'; form-action 'self'; frame-ancestors 'self'";
      headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=(), payment=(), usb=()";
    }
    res.writeHead(200, headers);
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const method = req.method || "GET";
  const url = new URL(req.url || "/", "http://localhost");
  const pathname = url.pathname;

  if (method !== "GET" && method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    return sendText(res, 405, "method not allowed\n");
  }

  if (pathname === "/healthz") {
    return sendText(res, 200, "ok\n");
  }
  if (pathname === "/api/hunt") {
    engine.noteViewer();
    return sendJson(res, 200, engine.getSnapshot());
  }
  if (pathname === "/api/status") {
    const snapshot = engine.getSnapshot();
    return sendJson(res, 200, {
      generatedAt: snapshot.generatedAt,
      seq: snapshot.seq,
      status: snapshot.status,
      summary: snapshot.summary,
    });
  }
  if (pathname === "/api/healthz") {
    const snapshot = engine.getSnapshot();
    return sendJson(res, 200, {
      ok: true,
      t3: snapshot.status.t3,
      tracker: snapshot.status.tracker,
      hunters: snapshot.hunters.length,
      coordinator: Boolean(snapshot.coordinator),
      council: snapshot.council.active,
      zones: snapshot.zones.length,
      seq: snapshot.seq,
    });
  }
  if (pathname.startsWith("/api/")) {
    return sendJson(res, 404, { error: "not found" });
  }

  if (method === "HEAD") {
    const target = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const file = path.resolve(distDir, target);
    if (fs.existsSync(file) && fs.statSync(file).isFile()) {
      res.writeHead(200, { "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream" });
      return res.end();
    }
    return sendText(res, 404, "");
  }
  return serveStatic(req, res, pathname);
});

server.listen(config.port, config.host, () => {
  console.log(
    `[hunt] listening on http://${config.host}:${config.port} (t3 poll ${config.t3PollMs}ms, viewer active ${config.t3ViewerActiveMs}ms, idle poll ${config.t3IdlePollMs}ms, tracker poll ${config.trackerPollMs}ms, hunters ${config.hunters.length})`,
  );
});

function shutdown() {
  engine.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
