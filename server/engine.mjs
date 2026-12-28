import { randomUUID } from "node:crypto";
import {
  TargetResolver,
  analyzeProjection,
  cleanText,
  normalizeTarget,
  phaseForKind,
} from "./analyze.mjs";

const STATUS_LABEL = {
  nonClaimable: "deadend",
  "non-claimable": "deadend",
  claimable: "claimable",
  submitted: "submitted",
  to_review: "finding",
};

const HUNTER_KEYS = ["original", "google2", "google3", "google4"];

export function hunterKeyForOwner(owner) {
  const text = String(owner || "").toLowerCase();
  if (!text) return null;
  if (/\bgoogle bbp 4\b/.test(text) || /google bbp 4/.test(text)) return "google4";
  if (/\bgoogle bbp 3\b/.test(text) || /google bbp 3/.test(text)) return "google3";
  if (/#2\b/.test(text) || /ex-meta/.test(text)) return "google2";
  if (/google bbp/.test(text)) return "original";
  return null;
}

function asNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function normalizeBug(bug) {
  if (!bug || typeof bug !== "object") return null;
  const id = Number.parseInt(String(bug.id ?? ""), 10);
  if (!Number.isInteger(id) || id <= 0) return null;
  const program = cleanText(bug.program || "Unknown", 60);
  const isGoogle = /google\s*bbp|google\s*vrp|google bug hunters/i.test(program) || bug.scope === "google-bbp";
  const owner = cleanText(bug.owning_agent || "", 80);
  let hunterKey = isGoogle ? hunterKeyForOwner(owner) : null;
  if (isGoogle && !hunterKey) {
    // Older Google rows may have no owning agent. Keep them in a hunter sector
    // using a stable fallback so every Google finding is visible on the map.
    hunterKey = HUNTER_KEYS[(id - 1) % HUNTER_KEYS.length];
  }
  const statusRaw = String(bug.status || "to_review").trim();
  const status =
    statusRaw === "non-claimable" || statusRaw === "non_claimable"
      ? "non-claimable"
      : statusRaw === "claimable" || statusRaw === "submitted"
        ? statusRaw
        : "to_review";
  const estimateUsd = Math.max(0, Math.round(asNumber(bug.estimate_usd, 0)));
  const confidence = Math.max(0, Math.min(100, Math.round(asNumber(bug.confidence, 0))));
  const summarySource =
    bug.council_summary || bug.council_oneshot_summary || bug.coordinator_note || bug.council_backlog_note || "";
  return {
    id,
    title: cleanText(bug.title || "Untitled finding", 170),
    program,
    scope: cleanText(bug.scope || "", 50),
    status,
    claimable: String(bug.claimable || "unresolved"),
    severity: cleanText(bug.severity || "", 20),
    estimateUsd,
    confidence,
    councilVerdict: cleanText(bug.council_verdict || "", 20),
    councilMode: cleanText(bug.council_mode || "", 20),
    target: cleanText(bug.target || "", 150),
    owningAgent: owner,
    hunterKey: hunterKey || "archive",
    updatedAt: bug.last_updated || bug.updated_at || bug.created_at || null,
    folder: cleanText(bug.folder || "", 150),
    summary: isGoogle ? cleanText(summarySource, 150) : "",
    archive: !isGoogle,
  };
}

function emptyHunter(hunter) {
  return {
    ...hunter,
    status: "unknown",
    runOrdinal: null,
    runStartedAt: null,
    model: null,
    updatedAt: null,
    phase: "idle",
    focus: null,
    activeSubagents: [],
    subagentCount: 0,
    lastAction: null,
    recentActions: [],
    activity: new Array(12).fill(0),
    momentum: 0,
  };
}

function actionToEvent(hunterKey, action) {
  return {
    ts: action.ts,
    iso: action.iso,
    hunterKey,
    kind: action.kind,
    label: action.label,
    detail: action.detail,
    target: action.target,
    source: action.sourceType,
    running: Boolean(action.running),
  };
}

function summarizeSites(sites) {
  const make = (list) => {
    const out = {
      total: list.length,
      toReview: 0,
      deadEnds: 0,
      claimable: 0,
      submitted: 0,
      claimableUsd: 0,
      submittedUsd: 0,
    };
    for (const site of list) {
      if (site.status === "to_review") out.toReview += 1;
      else if (site.status === "non-claimable") out.deadEnds += 1;
      else if (site.status === "claimable") {
        out.claimable += 1;
        out.claimableUsd += site.estimateUsd;
      } else if (site.status === "submitted") {
        out.submitted += 1;
        out.submittedUsd += site.estimateUsd;
      }
    }
    return out;
  };
  const google = sites.filter((site) => !site.archive);
  return {
    all: make(sites),
    google: make(google),
  };
}

export class HuntEngine {
  constructor({
    config,
    t3Client,
    fetchTracker,
    now = () => Date.now(),
    logger = console,
  }) {
    this.config = config;
    this.t3Client = t3Client;
    this.fetchTracker = fetchTracker;
    this.now = now;
    this.logger = logger;
    this.instanceId = randomUUID();
    this.startedAt = new Date(this.now()).toISOString();

    this.seq = 0;
    this.events = [];
    this.seenKeys = new Set();
    this.seeded = false;

    this.resolver = new TargetResolver();
    this.sites = [];
    this.findingStates = null;
    this.summary = summarizeSites([]);

    this.hunterSnapshots = config.hunters.map(emptyHunter);
    this.huntersByKey = new Map(this.hunterSnapshots.map((h) => [h.key, h]));

    this.t3Status = { ok: false, lastOk: null, lastAttempt: null, lastError: null, latencyMs: null };
    this.trackerStatus = { ok: false, lastOk: null, lastAttempt: null, lastError: null, latencyMs: null };

    this.timers = [];
    this.t3InFlight = false;
    this.trackerInFlight = false;
    this.lastT3ErrorLog = 0;
    this.lastTrackerErrorLog = 0;
  }

  async start() {
    await Promise.allSettled([this.pollTracker(), this.pollT3()]);
    const t3Timer = setInterval(() => {
      void this.pollT3();
    }, this.config.t3PollMs);
    const trackerTimer = setInterval(() => {
      void this.pollTracker();
    }, this.config.trackerPollMs);
    this.timers = [t3Timer, trackerTimer];
  }

  stop() {
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
  }

  logError(kind, error) {
    const now = this.now();
    const last = kind === "t3" ? this.lastT3ErrorLog : this.lastTrackerErrorLog;
    if (now - last < 60_000) return;
    if (kind === "t3") this.lastT3ErrorLog = now;
    else this.lastTrackerErrorLog = now;
    const message = cleanText(error?.message || String(error), 220);
    this.logger.error(`[hunt] ${kind} poll failed: ${message}`);
  }

  addEvent(event, { seeded = false } = {}) {
    const tsMs = typeof event.ts === "number" ? event.ts : Date.parse(String(event.ts || ""));
    const iso = Number.isFinite(tsMs) ? new Date(tsMs).toISOString() : new Date(this.now()).toISOString();
    this.seq += 1;
    const stored = {
      seq: this.seq,
      ts: iso,
      hunterKey: event.hunterKey || null,
      kind: event.kind || "scout",
      label: cleanText(event.label || "Activity", 120),
      detail: cleanText(event.detail || "", 170),
      target: normalizeTarget(event.target),
      findingId: event.target?.findingId ?? event.findingId ?? null,
      seeded: Boolean(seeded),
    };
    this.events.push(stored);
    if (this.events.length > this.config.eventLimit) {
      this.events.splice(0, this.events.length - this.config.eventLimit);
    }
    return stored;
  }

  async pollTracker() {
    if (this.trackerInFlight) return;
    this.trackerInFlight = true;
    const started = this.now();
    this.trackerStatus.lastAttempt = new Date(started).toISOString();
    try {
      const data = await this.fetchTracker(this.config.trackerUrl, this.config.trackerTimeoutMs);
      if (!data || !Array.isArray(data.bugs)) throw new Error("tracker response did not contain bugs[]");
      const sites = data.bugs
        .map(normalizeBug)
        .filter(Boolean)
        .sort((a, b) => a.id - b.id);
      const resolver = new TargetResolver();
      resolver.update(sites);
      this.resolver = resolver;
      this.sites = sites;
      this.summary = summarizeSites(sites);

      const nextStates = new Map(sites.map((site) => [site.id, { status: site.status, claimable: site.claimable }]));
      if (this.findingStates) {
        const changes = [];
        for (const site of sites) {
          const previous = this.findingStates.get(site.id);
          if (previous && previous.status === site.status) continue;
          if (!previous && site.archive) continue;
          if (!previous && site.status === "submitted") continue;
          changes.push(site);
        }
        changes.sort((a, b) => a.id - b.id);
        for (const site of changes) {
          const kind = STATUS_LABEL[site.status] || "finding";
          const label =
            kind === "deadend"
              ? `Dead end confirmed: #${site.id}`
              : kind === "claimable"
                ? `Claimable: #${site.id}`
                : kind === "submitted"
                  ? `Submitted: #${site.id}`
                  : `New finding #${site.id}`;
          this.addEvent({
            ts: this.now(),
            hunterKey: site.hunterKey === "archive" ? null : site.hunterKey,
            kind,
            label,
            detail: site.title,
            target: {
              kind: "finding",
              key: `finding:${site.id}`,
              label: `#${site.id}`,
              findingId: site.id,
            },
          });
        }
      }
      this.findingStates = nextStates;
      const finished = this.now();
      this.trackerStatus = {
        ok: true,
        lastOk: new Date(finished).toISOString(),
        lastAttempt: new Date(started).toISOString(),
        lastError: null,
        latencyMs: Math.max(0, finished - started),
      };
    } catch (error) {
      this.trackerStatus = {
        ...this.trackerStatus,
        ok: false,
        lastAttempt: new Date(started).toISOString(),
        lastError: cleanText(error?.message || String(error), 200),
      };
      this.logError("tracker", error);
    } finally {
      this.trackerInFlight = false;
    }
  }

  async pollT3() {
    if (this.t3InFlight) return;
    this.t3InFlight = true;
    const started = this.now();
    this.t3Status.lastAttempt = new Date(started).toISOString();
    try {
      if (!this.config.hunters.length) throw new Error("no hunters configured");
      const threadIds = this.config.hunters.map((hunter) => hunter.threadId);
      const projections = await this.t3Client.getThreadProjections(threadIds);
      const nowMs = this.now();
      const seedCandidates = [];
      const liveCandidates = [];
      const nextSnapshots = [];

      for (const hunter of this.config.hunters) {
        const projection = projections.get(hunter.threadId);
        if (!projection) {
          const previous = this.huntersByKey.get(hunter.key) || emptyHunter(hunter);
          nextSnapshots.push({ ...previous, status: "unavailable" });
          continue;
        }
        const analyzed = analyzeProjection({
          hunter,
          projection,
          resolver: this.resolver,
          nowMs,
        });

        for (const action of analyzed.actions) {
          const keySuffix = action.eventKey;
          const fullKey = `${hunter.key}:${keySuffix}`;
          if (this.seenKeys.has(fullKey)) continue;
          const suppressed = (action.suppressIfSeen || []).some((other) =>
            this.seenKeys.has(`${hunter.key}:${other}`),
          );
          this.seenKeys.add(fullKey);
          if (suppressed) continue;
          const candidate = actionToEvent(hunter.key, action);
          if (!this.seeded) {
            seedCandidates.push(candidate);
          } else {
            const age = nowMs - action.ts;
            // Ignore very old items that appear in a fresh bounded window.
            if (age > 6 * 60 * 60 * 1000 || age < -10 * 60 * 1000) continue;
            liveCandidates.push(candidate);
          }
        }

        const snapshot = {
          ...hunter,
          status: analyzed.status,
          runOrdinal: analyzed.runOrdinal,
          runStartedAt: analyzed.runStartedAt,
          model: analyzed.model,
          updatedAt: analyzed.updatedAt,
          phase: analyzed.phase,
          focus: normalizeTarget(analyzed.focus),
          activeSubagents: analyzed.activeSubagents,
          subagentCount: analyzed.subagentCount,
          lastAction: analyzed.lastAction,
          recentActions: analyzed.recentActions,
          activity: analyzed.activity,
          momentum: analyzed.momentum,
        };
        nextSnapshots.push(snapshot);
      }

      if (!this.seeded) {
        seedCandidates.sort((a, b) => a.ts - b.ts);
        const seeded = seedCandidates.slice(-26);
        for (const event of seeded) this.addEvent(event, { seeded: true });
        this.seeded = true;
      } else if (liveCandidates.length) {
        const byHunter = new Map();
        for (const event of liveCandidates) {
          const list = byHunter.get(event.hunterKey) || [];
          list.push(event);
          byHunter.set(event.hunterKey, list);
        }
        let selected = [];
        for (const list of byHunter.values()) {
          list.sort((a, b) => a.ts - b.ts);
          selected.push(...list.slice(-3));
        }
        selected.sort((a, b) => a.ts - b.ts);
        if (selected.length > 12) selected = selected.slice(-12);
        for (const event of selected) this.addEvent(event);
      }

      if (this.seenKeys.size > 50_000) {
        // Keep the newest keys around; bounded T3 projections only contain the
        // active run, so old keys are not needed indefinitely.
        this.seenKeys = new Set([...this.seenKeys].slice(-25_000));
      }

      this.hunterSnapshots = nextSnapshots;
      this.huntersByKey = new Map(nextSnapshots.map((hunter) => [hunter.key, hunter]));
      const finished = this.now();
      this.t3Status = {
        ok: true,
        lastOk: new Date(finished).toISOString(),
        lastAttempt: new Date(started).toISOString(),
        lastError: null,
        latencyMs: Math.max(0, finished - started),
      };
    } catch (error) {
      this.t3Status = {
        ...this.t3Status,
        ok: false,
        lastAttempt: new Date(started).toISOString(),
        lastError: cleanText(error?.message || String(error), 200),
      };
      this.logError("t3", error);
    } finally {
      this.t3InFlight = false;
    }
  }

  statusView(now) {
    const ageMs = (iso) => (iso ? Math.max(0, now - Date.parse(iso)) : null);
    const t3LastOk = this.t3Status.lastOk;
    const trackerLastOk = this.trackerStatus.lastOk;
    const t3StaleAfter = Math.max(20_000, this.config.t3PollMs * 4);
    const trackerStaleAfter = Math.max(60_000, this.config.trackerPollMs * 3);
    return {
      t3: {
        ok: Boolean(this.t3Status.ok && t3LastOk && ageMs(t3LastOk) <= t3StaleAfter),
        lastOk: t3LastOk,
        lastAttempt: this.t3Status.lastAttempt,
        lastError: this.t3Status.lastError,
        latencyMs: this.t3Status.latencyMs,
        ageMs: ageMs(t3LastOk),
        pollMs: this.config.t3PollMs,
        stale: Boolean(!t3LastOk || ageMs(t3LastOk) > t3StaleAfter),
      },
      tracker: {
        ok: Boolean(this.trackerStatus.ok && trackerLastOk && ageMs(trackerLastOk) <= trackerStaleAfter),
        lastOk: trackerLastOk,
        lastAttempt: this.trackerStatus.lastAttempt,
        lastError: this.trackerStatus.lastError,
        latencyMs: this.trackerStatus.latencyMs,
        ageMs: ageMs(trackerLastOk),
        pollMs: this.config.trackerPollMs,
        stale: Boolean(!trackerLastOk || ageMs(trackerLastOk) > trackerStaleAfter),
      },
    };
  }

  getSnapshot() {
    const now = this.now();
    const status = this.statusView(now);
    const activeHunters = this.hunterSnapshots.filter((hunter) => hunter.status === "running").length;
    return {
      instanceId: this.instanceId,
      startedAt: this.startedAt,
      generatedAt: new Date(now).toISOString(),
      seq: this.seq,
      status,
      hunters: this.hunterSnapshots,
      sites: this.sites,
      summary: {
        ...this.summary,
        activeHunters,
        hunterCount: this.hunterSnapshots.length,
        activeSubagents: this.hunterSnapshots.reduce((sum, hunter) => sum + (hunter.subagentCount || 0), 0),
      },
      events: this.events,
    };
  }
}

export { phaseForKind };
