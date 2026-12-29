import fs from "node:fs";

const HUNTER_DEFAULTS = [
  { key: "original", short: "ORIGINAL", color: "#4dd8ff" },
  { key: "google2", short: "GOOGLE 2", color: "#ffb24a" },
  { key: "google3", short: "GOOGLE 3", color: "#ff5aa8" },
  { key: "google4", short: "GOOGLE 4", color: "#7dffb2" },
];

const DEFAULT_LANES = [
  "Cloud OSS & developer tooling",
  "Chrome Extensions VRP",
  "Consumer & Workspace web",
  "Cloud docs & AI surfaces",
];

function positiveInt(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function nonNegativeInt(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function loadHunters(env) {
  let parsed = [];
  const raw = (env.HUNTERS_JSON || "").trim();
  if (raw) {
    try {
      const candidate = JSON.parse(raw);
      if (Array.isArray(candidate)) parsed = candidate;
    } catch (error) {
      console.error(`[hunt] HUNTERS_JSON is not valid JSON: ${error.message}`);
    }
  }
  return parsed
    .filter((item) => item && typeof item === "object" && item.threadId)
    .map((item, index) => {
      const fallback = HUNTER_DEFAULTS[index] || {
        key: `hunter${index + 1}`,
        short: `HUNTER ${index + 1}`,
        color: "#9ecbff",
      };
      return {
        key: String(item.key || fallback.key),
        name: String(item.name || item.short || fallback.short),
        short: String(item.short || item.name || fallback.short),
        lane: String(item.lane || DEFAULT_LANES[index] || "Bug bounty recon"),
        threadId: String(item.threadId),
        color: /^#[0-9a-f]{6}$/i.test(String(item.color || ""))
          ? String(item.color)
          : fallback.color,
      };
    });
}

function loadCoordinator(env) {
  let item = null;
  const raw = (env.COORDINATOR_JSON || "").trim();
  if (raw) {
    try {
      const candidate = JSON.parse(raw);
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) item = candidate;
    } catch (error) {
      console.error(`[hunt] COORDINATOR_JSON is not valid JSON: ${error.message}`);
    }
  } else if (String(env.COORDINATOR_THREAD_ID || "").trim()) {
    item = {
      threadId: String(env.COORDINATOR_THREAD_ID).trim(),
      name: env.COORDINATOR_NAME,
      short: env.COORDINATOR_SHORT,
      color: env.COORDINATOR_COLOR,
    };
  }
  if (!item || !item.threadId) return null;
  return {
    key: "coordinator",
    role: "coordinator",
    name: String(item.name || "Bug Bounty Coordinator"),
    short: String(item.short || "COORDINATOR"),
    lane: String(item.lane || "Coordinator · verification, approvals & alerts"),
    threadId: String(item.threadId),
    color: /^#[0-9a-f]{6}$/i.test(String(item.color || "")) ? String(item.color) : "#c9b3ff",
  };
}

export function loadConfig(env = process.env) {
  let t3Token = String(env.T3_TOKEN || "").trim();
  const tokenFile = String(env.T3_TOKEN_FILE || "").trim();
  if (!t3Token && tokenFile) {
    try {
      t3Token = fs.readFileSync(tokenFile, "utf8").trim();
    } catch (error) {
      console.error(`[hunt] could not read T3_TOKEN_FILE: ${error.message}`);
    }
  }
  return {
    port: positiveInt(env.PORT, 8080),
    host: String(env.HOST || "0.0.0.0"),
    t3BaseUrl: String(env.T3_BASE_URL || "http://127.0.0.1:3773").replace(/\/+$/, ""),
    t3Token,
    t3PollMs: positiveInt(env.T3_POLL_MS, 4000),
    t3ViewerActiveMs: positiveInt(env.T3_VIEWER_ACTIVE_MS, 60000),
    t3IdlePollMs: nonNegativeInt(env.T3_IDLE_POLL_MS, 0),
    t3TimeoutMs: positiveInt(env.T3_TIMEOUT_MS, 15000),
    trackerUrl: String(
      env.TRACKER_URL || "http://bug-tracker.bug-tracker.svc.cluster.local/api/data",
    ),
    trackerPollMs: positiveInt(env.TRACKER_POLL_MS, 20000),
    trackerTimeoutMs: positiveInt(env.TRACKER_TIMEOUT_MS, 8000),
    hunters: loadHunters(env),
    coordinator: loadCoordinator(env),
    eventLimit: 70,
  };
}
