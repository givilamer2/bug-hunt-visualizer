import "./style.css";
import { formatTimeShort, relativeAge } from "./positions";
import {
  normalizePhase,
  type HuntEvent,
  type HuntSnapshot,
  type Hunter,
  type Phase,
  type Site,
  type SiteStatus,
  type Zone,
} from "./types";
import { HuntWorld, type WorldMode } from "./world";

const PHASE_COLOR: Record<Phase, string> = {
  scouting: "#6fe3ff",
  hunting: "#ff9d4d",
  review: "#b695ff",
  deadend: "#ff4766",
  idle: "#8b99b1",
};

const PHASE_LABEL: Record<Phase, string> = {
  scouting: "Scouting",
  hunting: "Hunting",
  review: "In review",
  deadend: "Dead end",
  idle: "Idle",
};

const EVENT_COLOR: Record<string, string> = {
  scout: "#6fe3ff",
  hunt: "#ff9d4d",
  review: "#b695ff",
  deadend: "#ff4766",
  handoff: "#ffd166",
  council: "#c9b3ff",
  finding: "#6fe3ff",
  claimable: "#ffd166",
  submitted: "#fff0c2",
};

const STATUS_LABEL: Record<SiteStatus, string> = {
  "to_review": "In review",
  "non-claimable": "Dead end",
  claimable: "Claimable",
  submitted: "Submitted",
};

const STATUS_COLOR: Record<SiteStatus, string> = {
  "to_review": "#ff9d4d",
  "non-claimable": "#ff4766",
  claimable: "#ffd166",
  submitted: "#fff0c2",
};

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function $<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node as T;
}

function formatUsd(value: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(value);
}

function formatUsdCompact(value: number): string {
  if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 10_000) return `$${(value / 1000).toFixed(1)}k`;
  return formatUsd(value);
}

function coverText(primary: string, detail: string): string {
  return detail ? `${primary} — ${detail}` : primary;
}

const canvas = $<HTMLCanvasElement>("scene");
const overlay = $("overlay");
const rosterRoot = $("roster");
const activityList = $("activity-list");
const inspector = $("inspector");
const boot = $("boot");
const bootText = $("boot-text");
const connLine = $("conn-line");
const connText = $("conn-text");
const warningBanner = $("warning-banner");
const ticker = $("ticker");
const tickerTime = $("ticker-time");
const tickerText = $("ticker-text");
const btnAuto = $<HTMLButtonElement>("btn-auto");
const btnOverview = $<HTMLButtonElement>("btn-overview");
const btnFree = $<HTMLButtonElement>("btn-free");
const cameraHint = $("camera-hint");
const appRoot = $("app");
const sidePanel = $("side-panel");
const drawerHandle = $<HTMLButtonElement>("drawer-handle");
const drawerReopen = $<HTMLButtonElement>("drawer-reopen");
const freecamHelp = $("freecam-help");
const freecamExit = $<HTMLButtonElement>("freecam-exit");
const coordinatorCard = $("coordinator-card");
const coordName = $("coord-name");
const coordPhase = $("coord-phase");
const coordAction = $("coord-action");
const coordMeta = $("coord-meta");

interface RosterRowRefs {
  row: HTMLButtonElement;
  color: HTMLSpanElement;
  name: HTMLSpanElement;
  phase: HTMLSpanElement;
  lane: HTMLSpanElement;
  focusLabel: HTMLSpanElement;
  focusAction: HTMLSpanElement;
  record: HTMLSpanElement;
  detail: HTMLDivElement;
  meta: HTMLSpanElement;
  spark: HTMLSpanElement;
  sparkBars: HTMLSpanElement[];
}

interface AppState {
  snapshot: HuntSnapshot | null;
  receivedAt: number;
  fetchError: boolean;
  fetchErrorSince: number;
  rosterSig: string;
  rows: Map<string, RosterRowRefs>;
  selectedSiteId: number | null;
  bootHidden: boolean;
  lastMode: WorldMode;
  focusHunterKey: string | null;
  lastActivityKey: string;
  drawerOpen: boolean;
}

const state: AppState = {
  snapshot: null,
  receivedAt: 0,
  fetchError: false,
  fetchErrorSince: 0,
  rosterSig: "",
  rows: new Map(),
  selectedSiteId: null,
  bootHidden: false,
  lastMode: "auto",
  focusHunterKey: null,
  lastActivityKey: "",
  drawerOpen: true,
};

function hideBoot(): void {
  if (state.bootHidden) return;
  state.bootHidden = true;
  boot.classList.add("hidden");
  setTimeout(() => boot.remove(), 750);
}

function siteForHunterColor(hunterKey: string): string {
  const hunter = state.snapshot?.hunters.find((h) => h.key === hunterKey);
  return hunter?.color || "#8b99b1";
}

const liteMode = new URLSearchParams(window.location.search).has("lite");
const world = new HuntWorld(canvas, overlay, {
  onModeChange(mode, label) {
    state.lastMode = mode;
    const focusName = mode === "focus" && label.startsWith("Following ") ? label.slice("Following ".length) : null;
    state.focusHunterKey = focusName
      ? state.snapshot?.hunters.find((hunter) => hunter.short === focusName)?.key ?? null
      : null;
    btnAuto.classList.toggle("active", mode === "auto");
    btnOverview.classList.toggle("active", mode === "overview");
    btnFree.classList.toggle("active", mode === "fly");
    btnAuto.setAttribute("aria-pressed", String(mode === "auto"));
    btnOverview.setAttribute("aria-pressed", String(mode === "overview"));
    btnFree.setAttribute("aria-pressed", String(mode === "fly"));
    freecamHelp.hidden = mode !== "fly";
    appRoot.classList.toggle("mode-fly", mode === "fly");
    if (mode === "fly" && window.innerWidth < 900) {
      // Give the touch camera the full canvas on phones.
      setDrawerOpen(false);
    }
    if (mode === "auto") {
      cameraHint.textContent = "Drag to orbit · scroll to zoom";
    } else if (mode === "overview") {
      cameraHint.textContent = "Wide view of the hunting ground";
    } else if (mode === "focus") {
      cameraHint.textContent = label;
    } else if (mode === "fly") {
      const touch = window.matchMedia("(pointer: coarse)").matches || window.innerWidth < 860;
      cameraHint.textContent = touch
        ? "Free cam · 1 finger rotate · 2 fingers pan · pinch zoom"
        : "Free cam · drag rotate · right-drag pan · wheel zoom · Esc to exit";
    } else {
      cameraHint.textContent = "Free orbit · Auto tour resumes the director";
    }
    updateRosterActive();
  },
  onSelectSite(site) {
    openInspector(site);
  },
}, { lite: liteMode });

function updateRosterActive(): void {
  const focusKey = state.focusHunterKey;
  for (const [key, refs] of state.rows) {
    refs.row.classList.toggle("active", state.lastMode === "focus" && focusKey !== null && key === focusKey);
  }
}

function ensureRoster(hunters: Hunter[]): void {
  const sig = hunters.map((h) => `${h.key}:${h.short}:${h.color}`).join("|");
  if (sig === state.rosterSig) return;
  state.rosterSig = sig;
  rosterRoot.replaceChildren();
  state.rows.clear();
  for (const hunter of hunters) {
    const row = el("button", "roster-row");
    row.type = "button";
    row.style.setProperty("--hunter-color", hunter.color);
    row.setAttribute("aria-label", `Follow ${hunter.short}`);
    const color = el("span", "roster-color");
    const main = el("span", "roster-main");
    const top = el("span", "roster-top");
    const name = el("span", "roster-name", hunter.short);
    const phase = el("span", "phase-tag");
    top.append(name, phase);
    const lane = el("span", "roster-lane", hunter.lane);
    const focus = el("span", "roster-focus");
    const focusLabel = el("span", "focus-label");
    const focusAction = el("span", "focus-action");
    focus.append(focusLabel, focusAction);
    const record = el("span", "roster-record");
    const detail = el("div", "roster-detail");
    const metaRow = el("div", "roster-meta");
    const meta = el("span", "roster-meta-text");
    const spark = el("span", "spark");
    spark.setAttribute("aria-hidden", "true");
    const sparkBars: HTMLSpanElement[] = [];
    for (let i = 0; i < 12; i += 1) {
      const bar = el("span", "spark-bar");
      spark.append(bar);
      sparkBars.push(bar);
    }
    metaRow.append(meta, spark);
    main.append(top, lane, focus, record, detail, metaRow);
    row.append(color, main);
    row.addEventListener("click", () => {
      world.focusHunter(hunter.key);
    });
    rosterRoot.append(row);
    state.rows.set(hunter.key, {
      row,
      color,
      name,
      phase,
      lane,
      focusLabel,
      focusAction,
      record,
      detail,
      meta,
      spark,
      sparkBars,
    });
  }
}

function updateRoster(hunters: Hunter[], zones?: Zone[]): void {
  ensureRoster(hunters);
  const zoneByHunter = new Map((zones || []).map((zone) => [zone.hunterKey, zone]));
  for (const hunter of hunters) {
    const refs = state.rows.get(hunter.key);
    if (!refs) continue;
    const phase = normalizePhase(hunter.phase);
    refs.row.style.setProperty("--hunter-color", hunter.color);
    refs.name.textContent = hunter.short;
    refs.phase.textContent = PHASE_LABEL[phase];
    refs.phase.style.setProperty("--phase-color", PHASE_COLOR[phase]);
    const zone = zoneByHunter.get(hunter.key);
    refs.lane.textContent = zone ? zone.label : hunter.lane;
    refs.lane.title = zone && zone.domains.length ? `${zone.label} · ${zone.domains.join(" · ")}` : hunter.lane;
    refs.focusLabel.textContent = hunter.focus ? hunter.focus.label : "Open terrain";
    refs.focusAction.textContent = hunter.lastAction ? hunter.lastAction.label : "No recent move";
    const record = hunter.record;
    if (record) {
      const wins = record.claimable + record.submitted;
      refs.record.textContent = `Track record · ${record.total} findings · ${wins} won · ${record.deadEnds} dead ends · ${record.successRate}%`;
      refs.record.title = `${record.total} findings: ${record.toReview} open, ${record.deadEnds} dead ends, ${record.claimable} claimable ($${record.claimableUsd}), ${record.submitted} submitted ($${record.submittedUsd})`;
    } else {
      refs.record.textContent = "Track record · no findings yet";
    }
    refs.detail.textContent = hunter.lastAction?.detail || hunter.lane;
    const subagents = hunter.subagentCount === 1 ? "1 subagent" : `${hunter.subagentCount} subagents`;
    const run = hunter.runOrdinal != null ? `Run ${hunter.runOrdinal}` : "No run yet";
    const momentum = `${hunter.momentum.toFixed(1)}/min`;
    refs.meta.textContent = `${run} · ${subagents} · ${momentum}`;
    const max = Math.max(1, ...hunter.activity);
    hunter.activity.forEach((count, index) => {
      const bar = refs.sparkBars[index];
      if (!bar) return;
      const height = count > 0 ? 3 + (count / max) * 10 : 2;
      bar.style.height = `${height.toFixed(1)}px`;
      bar.style.opacity = count > 0 ? "0.9" : "0.28";
    });
  }
  updateRosterActive();
}

function renderActivity(events: HuntEvent[]): void {
  const latest = events.slice(-4).reverse();
  const key = latest.map((event) => event.seq).join(",");
  if (key !== state.lastActivityKey) {
    state.lastActivityKey = key;
    activityList.replaceChildren();
    for (const event of latest) {
      const item = el("li", "activity-item");
      item.style.setProperty("--dot-color", EVENT_COLOR[event.kind] || "#8b99b1");
      const time = el("span", "activity-time", formatTimeShort(event.ts));
      const dot = el("span", "activity-dot");
      const text = el("span", "activity-text");
      const strong = el("strong", undefined, event.label);
      text.append(strong);
      if (event.detail) text.append(document.createTextNode(` — ${event.detail}`));
      text.title = coverText(event.label, event.detail);
      item.append(time, dot, text);
      activityList.append(item);
    }
  }
}

function updateTicker(events: HuntEvent[]): void {
  const latest = events.at(-1);
  if (!latest) {
    tickerText.textContent = "Waiting for the next move…";
    tickerTime.textContent = "";
    return;
  }
  tickerTime.textContent = formatTimeShort(latest.ts);
  tickerText.replaceChildren();
  const strong = el("strong", undefined, latest.label);
  tickerText.append(strong);
  if (latest.detail) tickerText.append(document.createTextNode(` — ${latest.detail}`));
}

function openInspector(site: Site): void {
  state.selectedSiteId = site.id;
  inspector.hidden = false;
  inspector.replaceChildren();
  inspector.style.setProperty("--status-color", STATUS_COLOR[site.status]);
  const top = el("div", "inspector-top");
  const idLine = el("span", "inspector-id");
  const dot = el("i");
  idLine.append(dot, document.createTextNode(`#${site.id} · ${STATUS_LABEL[site.status]}${site.archive ? " · Archive" : ""}`));
  const close = el("button", "inspector-close", "×");
  close.type = "button";
  close.setAttribute("aria-label", "Close finding details");
  close.addEventListener("click", () => {
    inspector.hidden = true;
    state.selectedSiteId = null;
  });
  top.append(idLine, close);

  const title = el("h3", "inspector-title", site.title);
  const target = el("p", "inspector-target", site.target || site.program);
  const meta = el("div", "inspector-meta");
  const addMeta = (text: string, color?: string) => {
    const span = el("span");
    if (color) {
      const icon = el("i");
      icon.style.setProperty("--hunter-color", color);
      span.append(icon);
    }
    span.append(document.createTextNode(text));
    meta.append(span);
  };
  addMeta(site.program);
  if (site.owningAgent) {
    addMeta(site.owningAgent, siteForHunterColor(site.hunterKey));
  }
  if (site.severity) addMeta(site.severity);
  if (site.estimateUsd > 0) addMeta(formatUsd(site.estimateUsd));
  if (site.confidence > 0) addMeta(`${site.confidence}% confidence`);
  if (site.councilVerdict) addMeta(`Council ${site.councilVerdict}`);

  inspector.append(top, title, target, meta);
  if (site.summary) {
    const summary = el("p", "inspector-summary", site.summary);
    summary.title = site.summary;
    inspector.append(summary);
  }
  const link = el("a", "inspector-link", "Open in tracker ↗");
  link.href = `https://tracker.jiaqiz.duckdns.org/#open=${site.id}`;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  inspector.append(link);
}

function updateCoordinator(snapshot: HuntSnapshot): void {
  const coordinator = snapshot.coordinator;
  const phase = normalizePhase(coordinator?.phase || "idle");
  coordinatorCard.style.setProperty("--coord-color", coordinator?.color || "#c9b3ff");
  coordinatorCard.classList.toggle("active", Boolean(coordinator && coordinator.status === "running"));
  coordinatorCard.classList.toggle("council-on", Boolean(snapshot.council?.active));
  coordName.textContent = coordinator?.short || "COORDINATOR";
  coordPhase.textContent = coordinator
    ? coordinator.status === "running"
      ? PHASE_LABEL[phase]
      : "Standing by"
    : "No feed";
  coordPhase.style.color = PHASE_COLOR[phase];
  const action = coordinator?.lastAction;
  const actionText = action
    ? `${action.label}${action.detail ? ` — ${action.detail}` : ""}`
    : coordinator?.lastMessage?.text || coordinator?.focus?.label || "Passive · awaiting hunter handoffs";
  coordAction.textContent = actionText;
  coordAction.title = actionText;
  const councilFinding = snapshot.council?.active ? snapshot.council.findings[0] : null;
  const councilText = snapshot.council?.active
    ? `Council convened${councilFinding?.id != null ? ` · #${councilFinding.id}` : ""}`
    : "Council dormant";
  const subagents = coordinator?.subagentCount ? ` · ${coordinator.subagentCount} subagents` : "";
  coordMeta.textContent = `${councilText}${subagents}`;
}

function updateSummary(snapshot: HuntSnapshot): void {
  const google = snapshot.summary.google;
  const all = snapshot.summary.all;
  $("stat-review").textContent = String(google.toReview);
  $("stat-dead").textContent = String(google.deadEnds);
  $("stat-claimable").textContent = String(google.claimable);
  $("stat-submitted").textContent = String(google.submitted);
  const pool = all.claimableUsd + all.submittedUsd;
  $("summary-foot").textContent = `${all.total} findings tracked · ${formatUsdCompact(pool)} claimable pool`;
  const subagents = snapshot.summary.activeSubagents;
  $("subagent-total").textContent = `${subagents} subagent${subagents === 1 ? "" : "s"} running`;
  const trackerStatus = $("tracker-status");
  trackerStatus.textContent = snapshot.status.tracker.ok ? "Tracker synced" : "Tracker sync delayed";
  trackerStatus.style.color = snapshot.status.tracker.ok ? "" : "#ffb680";
}

function updateConnection(): void {
  const snapshot = state.snapshot;
  if (!snapshot) {
    connLine.className = "conn-line";
    connText.textContent = "Connecting to T3…";
    return;
  }
  const t3 = snapshot.status.t3;
  const tracker = snapshot.status.tracker;
  const elapsed = Math.max(0, Date.now() - state.receivedAt);
  const t3Age = t3.ageMs != null ? t3.ageMs + elapsed : null;
  const fetchFailed = state.fetchError;
  const t3Bad = fetchFailed || !t3.ok || t3.stale || t3Age == null || t3Age > Math.max(20000, t3.pollMs * 4);
  const trackerBad = !tracker.ok || tracker.stale;

  if (t3Bad) {
    connLine.className = "conn-line degraded";
    connText.textContent = fetchFailed
      ? "Visualiser API unreachable"
      : "T3 unavailable · showing last activity";
  } else {
    connLine.className = "conn-line ok";
    const active = snapshot.summary.activeHunters;
    const updated = t3Age < 2500 ? "just now" : `${Math.max(1, Math.round(t3Age / 1000))}s ago`;
    connText.textContent = `T3 connected · ${active} hunting · updated ${updated}`;
  }

  if (fetchFailed) {
    warningBanner.hidden = false;
    warningBanner.textContent = "Connection to the visualiser was interrupted. Retrying automatically.";
  } else if (t3Bad && t3.lastOk) {
    warningBanner.hidden = false;
    warningBanner.textContent = `T3 connection lost — showing the last known hunt from ${relativeAge(t3.lastOk)}. Retrying automatically.`;
  } else if (t3Bad) {
    warningBanner.hidden = false;
    warningBanner.textContent = `Waiting for T3${t3.lastError ? `: ${t3.lastError}` : "…"}`;
  } else if (trackerBad) {
    warningBanner.hidden = false;
    warningBanner.textContent = "Tracker sync is delayed — finding counts may be slightly behind.";
  } else {
    warningBanner.hidden = true;
  }
}

function applySnapshot(snapshot: HuntSnapshot): void {
  const previous = state.snapshot;
  const instanceChanged = previous !== null && previous.instanceId !== snapshot.instanceId;
  const previousSeq = instanceChanged ? snapshot.seq : previous?.seq ?? snapshot.seq;
  const freshEvents =
    previous && !instanceChanged
      ? snapshot.events.filter((event) => !event.seeded && event.seq > previousSeq)
      : [];
  state.snapshot = snapshot;
  state.receivedAt = Date.now();
  state.fetchError = false;

  world.syncSnapshot(snapshot);
  updateSummary(snapshot);
  updateCoordinator(snapshot);
  updateRoster(snapshot.hunters, snapshot.zones);
  renderActivity(snapshot.events);
  updateTicker(snapshot.events);
  updateConnection();

  if (state.selectedSiteId != null) {
    const site = snapshot.sites.find((candidate) => candidate.id === state.selectedSiteId);
    if (site) openInspector(site);
  }

  if (freshEvents.length) {
    ticker.animate(
      [
        { opacity: 0.35, transform: "translateX(-50%) translateY(3px)" },
        { opacity: 1, transform: "translateX(-50%) translateY(0)" },
      ],
      { duration: 420, easing: "ease-out" },
    );
  }

  hideBoot();
}

async function refresh(): Promise<void> {
  if (document.hidden) return;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 6000);
  try {
    const response = await fetch("/api/hunt", {
      cache: "no-store",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const snapshot = (await response.json()) as HuntSnapshot;
    applySnapshot(snapshot);
  } catch (error) {
    state.fetchError = true;
    if (!state.fetchErrorSince) state.fetchErrorSince = Date.now();
    if (!state.bootHidden) {
      bootText.textContent = "The live endpoint is not answering yet — retrying…";
    }
    if (Date.now() - state.fetchErrorSince > 4500) hideBoot();
    updateConnection();
    void error;
  } finally {
    clearTimeout(timer);
  }
}

function setDrawerOpen(open: boolean): void {
  if (state.drawerOpen === open) return;
  state.drawerOpen = open;
  appRoot.classList.toggle("panel-collapsed", !open);
  sidePanel.classList.remove("dragging");
  sidePanel.style.transform = "";
  drawerHandle.setAttribute("aria-expanded", String(open));
  drawerReopen.hidden = open;
  world.setPanelOpen(open);
}

let drawerDragStart: number | null = null;
let drawerDragMoved = false;

drawerHandle.addEventListener("pointerdown", (event) => {
  drawerDragStart = event.clientY;
  drawerDragMoved = false;
  sidePanel.classList.add("dragging");
  try {
    drawerHandle.setPointerCapture(event.pointerId);
  } catch {
    // Pointer capture is best-effort.
  }
});

drawerHandle.addEventListener("pointermove", (event) => {
  if (drawerDragStart == null) return;
  const dy = Math.max(0, event.clientY - drawerDragStart);
  if (dy > 5) drawerDragMoved = true;
  if (dy > 0) sidePanel.style.transform = `translateY(${dy}px)`;
});

function finishDrawerDrag(event: PointerEvent): void {
  if (drawerDragStart == null) return;
  const dy = Math.max(0, event.clientY - drawerDragStart);
  const moved = drawerDragMoved;
  drawerDragStart = null;
  drawerDragMoved = false;
  sidePanel.classList.remove("dragging");
  sidePanel.style.transform = "";
  try {
    drawerHandle.releasePointerCapture(event.pointerId);
  } catch {
    // Pointer capture may already be released.
  }
  if (!moved) setDrawerOpen(!state.drawerOpen);
  else if (dy > 56) setDrawerOpen(false);
}

drawerHandle.addEventListener("pointerup", finishDrawerDrag);
drawerHandle.addEventListener("pointercancel", finishDrawerDrag);
drawerReopen.addEventListener("click", () => setDrawerOpen(true));

btnAuto.addEventListener("click", () => {
  world.setAuto();
});

btnOverview.addEventListener("click", () => {
  world.overview();
});

btnFree.addEventListener("click", () => {
  if (state.lastMode === "fly") world.exitFly();
  else world.enterFly();
});

freecamExit.addEventListener("click", () => {
  world.exitFly();
});

window.addEventListener("keydown", (event) => {
  const target = event.target as HTMLElement | null;
  if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.key === "Escape") {
    if (!inspector.hidden) {
      inspector.hidden = true;
      state.selectedSiteId = null;
    } else if (state.lastMode === "fly") {
      world.exitFly();
    }
    return;
  }
  if (event.key.toLowerCase() === "f") {
    if (state.lastMode === "fly") world.exitFly();
    else world.enterFly();
    return;
  }
  if (event.key.toLowerCase() === "h") {
    setDrawerOpen(!state.drawerOpen);
  }
});

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void refresh();
});

// Start with a clear active state before the first API response.
btnAuto.classList.add("active");
btnAuto.setAttribute("aria-pressed", "true");
btnOverview.setAttribute("aria-pressed", "false");
btnFree.setAttribute("aria-pressed", "false");

void refresh();
window.setInterval(() => {
  void refresh();
}, 2000);
window.setInterval(() => {
  updateConnection();
}, 1000);
window.setTimeout(() => {
  if (!state.bootHidden) {
    hideBoot();
    updateConnection();
  }
}, 5200);
