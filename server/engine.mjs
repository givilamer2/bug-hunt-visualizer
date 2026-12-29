import { randomUUID } from "node:crypto";
import {
  TargetResolver,
  analyzeProjection,
  cleanText,
  deriveZoneMeta,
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
const SECTOR_CENTERS_DEG = [-135, -45, 45, 135];
const REVIEW_VERDICTS = new Set(["PASS", "pass", "pass "]);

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
    role: hunter.role || "hunter",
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
    lastMessage: null,
    thought: null,
    recentActions: [],
    activity: new Array(12).fill(0),
    momentum: 0,
  };
}

export function hunterRecord(sites, hunterKey) {
  const record = {
    total: 0,
    toReview: 0,
    deadEnds: 0,
    claimable: 0,
    submitted: 0,
    claimableUsd: 0,
    submittedUsd: 0,
  };
  for (const site of sites) {
    if (site.archive || site.hunterKey !== hunterKey) continue;
    record.total += 1;
    if (site.status === "to_review") record.toReview += 1;
    else if (site.status === "non-claimable") record.deadEnds += 1;
    else if (site.status === "claimable") {
      record.claimable += 1;
      record.claimableUsd += site.estimateUsd;
    } else if (site.status === "submitted") {
      record.submitted += 1;
      record.submittedUsd += site.estimateUsd;
    }
  }
  record.successRate = record.total ? Math.round(((record.claimable + record.submitted) / record.total) * 100) : 0;
  return record;
}

/**
 * The council only convenes when there is a genuinely promising finding:
 * a live hunter review on a finding, a claimable finding, a passed to_review
 * finding, or a claimable submitted finding. Ordinary probes/dead ends never
 * summon it.
 */
export function deriveCouncil(sites, hunters) {
  const findings = [];
  const seen = new Set();
  const byId = new Map(sites.map((site) => [site.id, site]));
  const add = (entry) => {
    const key = `${entry.id ?? "live"}:${entry.reason}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push(entry);
  };
  for (const hunter of hunters) {
    const reviewing =
      hunter.phase === "review" ||
      (hunter.activeSubagents || []).some((subagent) => subagent.kind === "review");
    if (!reviewing) continue;
    // Only summon the council for a real, still-live finding being reviewed —
    // reading an old dead-end package or generic review chatter must not.
    const candidateIds = new Set();
    if (hunter.focus?.findingId != null) candidateIds.add(Number(hunter.focus.findingId));
    for (const subagent of hunter.activeSubagents || []) {
      if (subagent.kind === "review" && subagent.target?.findingId != null) {
        candidateIds.add(Number(subagent.target.findingId));
      }
    }
    for (const findingId of candidateIds) {
      const site = byId.get(findingId);
      if (!site || site.status === "non-claimable") continue;
      add({
        key: `finding:${site.id}`,
        id: site.id,
        title: site.title,
        hunterKey: hunter.key,
        reason: "council-review",
        live: true,
        status: site.status,
        verdict: site.councilVerdict || null,
      });
    }
  }
  for (const site of sites) {
    if (site.archive) continue;
    let reason = null;
    if (site.status === "claimable") reason = "claimable";
    else if (site.status === "to_review" && REVIEW_VERDICTS.has(String(site.councilVerdict || ""))) reason = "passed";
    else if (site.status === "submitted" && String(site.claimable || "").toLowerCase() === "yes") {
      reason = "submitted-claimable";
    }
    if (!reason) continue;
    add({
      key: `finding:${site.id}`,
      id: site.id,
      title: site.title,
      hunterKey: site.hunterKey,
      reason,
      live: false,
      status: site.status,
      verdict: site.councilVerdict || null,
    });
  }
  findings.sort((a, b) => Number(b.live) - Number(a.live) || (b.id || 0) - (a.id || 0));
  const active = findings.length > 0;
  const first = findings[0] || null;
  return {
    active,
    state: active ? "convened" : "dormant",
    reason: first?.reason || null,
    findings: findings.slice(0, 4),
    updatedAt: new Date().toISOString(),
  };
}

export function buildZones(configHunters, hunterSnapshots, sites) {
  const byKey = new Map(hunterSnapshots.map((hunter) => [hunter.key, hunter]));
  const hunterKeys = configHunters.map((hunter) => hunter.key);
  return configHunters.map((hunter, index) => {
    const snapshot = byKey.get(hunter.key);
    const record = hunterRecord(sites, hunter.key);
    const extra = [
      snapshot?.focus?.label || "",
      snapshot?.lastAction?.detail || "",
      ...(snapshot?.activeSubagents || []).map((subagent) => subagent.title),
    ];
    const meta = deriveZoneMeta(hunter.lane, extra);
    const centerDeg = SECTOR_CENTERS_DEG[index % SECTOR_CENTERS_DEG.length];
    return {
      key: `zone:${hunter.key}`,
      hunterKey: hunter.key,
      label: meta.label,
      short: meta.short,
      domains: meta.domains,
      color: hunter.color,
      centerDeg,
      focus: snapshot?.focus?.label || null,
      active: snapshot ? snapshot.status === "running" : false,
      record,
    };
  });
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
    this.coordinatorSnapshot = config.coordinator
      ? emptyHunter({ ...config.coordinator, role: "coordinator" })
      : null;
    this.council = { active: false, state: "dormant", reason: null, findings: [], updatedAt: new Date(this.now()).toISOString() };
    this.councilSignature = "";
    this.councilInitialized = false;

    this.t3Status = { ok: false, lastOk: null, lastAttempt: null, lastError: null, latencyMs: null };
    this.trackerStatus = { ok: false, lastOk: null, lastAttempt: null, lastError: null, latencyMs: null };

    this.timers = [];
    this.t3InFlight = false;
    this.trackerInFlight = false;
    this.lastViewerAt = 0;
    this.lastT3PollAt = 0;
    this.lastT3ErrorLog = 0;
    this.lastTrackerErrorLog = 0;
  }

  async start() {
    await Promise.allSettled([this.pollTracker(), this.pollT3()]);
    const t3Timer = setInterval(() => {
      if (this.shouldPollT3()) void this.pollT3();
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

  isViewerActive(nowMs = this.now()) {
    return this.lastViewerAt > 0 && nowMs - this.lastViewerAt < this.config.t3ViewerActiveMs;
  }

  shouldPollT3(nowMs = this.now()) {
    if (this.isViewerActive(nowMs)) return true;
    if (this.config.t3IdlePollMs > 0) {
      return nowMs - this.lastT3PollAt >= this.config.t3IdlePollMs;
    }
    return false;
  }

  noteViewer() {
    const nowMs = this.now();
    this.lastViewerAt = nowMs;
    if (!this.t3InFlight && nowMs - this.lastT3PollAt >= this.config.t3PollMs) {
      void this.pollT3();
    }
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
      this.refreshCouncil();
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

  refreshCouncil() {
    const next = deriveCouncil(this.sites, this.hunterSnapshots);
    const signature = `${next.active ? "1" : "0"}|${next.findings
      .map((finding) => `${finding.key}:${finding.reason}`)
      .join(",")}`;
    if (this.councilInitialized && signature !== this.councilSignature && next.active) {
      const first = next.findings[0];
      this.addEvent({
        ts: this.now(),
        hunterKey: null,
        kind: "council",
        label: first?.id ? `Council convened for #${first.id}` : "Council convened",
        detail: first?.title || "The council is reviewing a promising finding",
        target:
          first?.id != null
            ? {
                kind: "finding",
                key: `finding:${first.id}`,
                label: `#${first.id}`,
                findingId: first.id,
              }
            : null,
      });
    }
    this.council = { ...next, updatedAt: new Date(this.now()).toISOString() };
    this.councilSignature = signature;
    this.councilInitialized = true;
  }

  async pollT3() {
    if (this.t3InFlight) return;
    this.t3InFlight = true;
    const started = this.now();
    this.lastT3PollAt = started;
    this.t3Status.lastAttempt = new Date(started).toISOString();
    try {
      if (!this.config.hunters.length) throw new Error("no hunters configured");
      const entities = this.config.hunters.map((hunter) => ({ ...hunter, role: "hunter" }));
      if (this.config.coordinator) {
        entities.push({ ...this.config.coordinator, role: "coordinator" });
      }
      const threadIds = entities.map((entity) => entity.threadId);
      const projections = await this.t3Client.getThreadProjections(threadIds);
      const nowMs = this.now();
      const seedCandidates = [];
      const liveCandidates = [];
      const nextSnapshots = [];
      let nextCoordinator = this.coordinatorSnapshot;

      for (const entity of entities) {
        const isCoordinator = entity.role === "coordinator";
        const previous = isCoordinator
          ? this.coordinatorSnapshot || emptyHunter(entity)
          : this.huntersByKey.get(entity.key) || emptyHunter(entity);
        const projection = projections.get(entity.threadId);
        if (!projection) {
          const unavailable = { ...previous, status: "unavailable" };
          if (isCoordinator) nextCoordinator = unavailable;
          else nextSnapshots.push(unavailable);
          continue;
        }
        const analyzed = analyzeProjection({
          hunter: entity,
          projection,
          resolver: this.resolver,
          nowMs,
        });

        for (const action of analyzed.actions) {
          const fullKey = `${entity.key}:${action.eventKey}`;
          if (this.seenKeys.has(fullKey)) continue;
          const suppressed = (action.suppressIfSeen || []).some((other) =>
            this.seenKeys.has(`${entity.key}:${other}`),
          );
          this.seenKeys.add(fullKey);
          if (suppressed) continue;
          const candidate = actionToEvent(entity.key, action);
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
          ...entity,
          role: entity.role,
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
          lastMessage: analyzed.lastMessage,
          thought: analyzed.thought,
          recentActions: analyzed.recentActions,
          activity: analyzed.activity,
          momentum: analyzed.momentum,
        };
        if (isCoordinator) nextCoordinator = snapshot;
        else nextSnapshots.push(snapshot);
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
          // Keep coordinator chatter lighter than hunter actions.
          const limit = list[0]?.hunterKey === "coordinator" ? 2 : 3;
          selected.push(...list.slice(-limit));
        }
        selected.sort((a, b) => a.ts - b.ts);
        if (selected.length > 14) selected = selected.slice(-14);
        for (const event of selected) this.addEvent(event);
      }

      if (this.seenKeys.size > 50_000) {
        // Keep the newest keys around; bounded T3 projections only contain the
        // active run, so old keys are not needed indefinitely.
        this.seenKeys = new Set([...this.seenKeys].slice(-25_000));
      }

      this.hunterSnapshots = nextSnapshots;
      this.huntersByKey = new Map(nextSnapshots.map((hunter) => [hunter.key, hunter]));
      if (this.coordinatorSnapshot) this.coordinatorSnapshot = nextCoordinator;
      this.refreshCouncil();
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
    const viewerActive = this.isViewerActive(now);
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
        viewerActive,
        idlePaused: !viewerActive && this.config.t3IdlePollMs === 0,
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
    const hunters = this.hunterSnapshots.map((hunter) => ({
      ...hunter,
      record: hunterRecord(this.sites, hunter.key),
    }));
    const coordinator = this.coordinatorSnapshot
      ? {
          ...this.coordinatorSnapshot,
          record: hunterRecord(this.sites, this.coordinatorSnapshot.key),
        }
      : null;
    return {
      instanceId: this.instanceId,
      startedAt: this.startedAt,
      generatedAt: new Date(now).toISOString(),
      seq: this.seq,
      status,
      hunters,
      coordinator,
      zones: buildZones(this.config.hunters, this.hunterSnapshots, this.sites),
      council: this.council,
      sites: this.sites,
      summary: {
        ...this.summary,
        activeHunters,
        hunterCount: hunters.length,
        activeSubagents: hunters.reduce((sum, hunter) => sum + (hunter.subagentCount || 0), 0),
        councilActive: this.council.active,
      },
      events: this.events,
    };
  }
}

export { phaseForKind };
