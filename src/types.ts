export type TargetKind = "finding" | "domain" | "repo" | "hub";

export interface Target {
  kind: TargetKind;
  key: string;
  label: string;
  findingId?: number | null;
}

export type ActionKind = "scout" | "hunt" | "review" | "deadend" | "finding" | "claimable" | "submitted";

export interface HuntAction {
  ts: string;
  kind: string;
  label: string;
  detail: string;
  target: Target | null;
  source?: string;
  running?: boolean;
}

export interface ActiveSubagent {
  id: string;
  title: string;
  kind: string;
  model?: string | null;
  startedAt?: string | null;
}

export interface Hunter {
  key: string;
  name: string;
  short: string;
  lane: string;
  color: string;
  threadId: string;
  status: string;
  runOrdinal: number | null;
  runStartedAt: string | null;
  model: string | null;
  updatedAt: string | null;
  phase: string;
  focus: Target | null;
  activeSubagents: ActiveSubagent[];
  subagentCount: number;
  lastAction: HuntAction | null;
  recentActions: HuntAction[];
  activity: number[];
  momentum: number;
}

export type SiteStatus = "to_review" | "non-claimable" | "claimable" | "submitted";

export interface Site {
  id: number;
  title: string;
  program: string;
  scope: string;
  status: SiteStatus;
  claimable: string;
  severity: string;
  estimateUsd: number;
  confidence: number;
  councilVerdict: string;
  councilMode: string;
  target: string;
  owningAgent: string;
  hunterKey: string;
  updatedAt: string | null;
  folder: string;
  summary: string;
  archive: boolean;
}

export interface HuntEvent {
  seq: number;
  ts: string;
  hunterKey: string | null;
  kind: ActionKind;
  label: string;
  detail: string;
  target: Target | null;
  findingId: number | null;
  seeded: boolean;
}

export interface ConnStatus {
  ok: boolean;
  lastOk: string | null;
  lastAttempt: string | null;
  lastError: string | null;
  latencyMs: number | null;
  ageMs: number | null;
  pollMs: number;
  stale: boolean;
}

export interface SiteStats {
  total: number;
  toReview: number;
  deadEnds: number;
  claimable: number;
  submitted: number;
  claimableUsd: number;
  submittedUsd: number;
}

export interface HuntSummary {
  all: SiteStats;
  google: SiteStats;
  activeHunters: number;
  hunterCount: number;
  activeSubagents: number;
}

export interface HuntSnapshot {
  instanceId: string;
  startedAt: string;
  generatedAt: string;
  seq: number;
  status: { t3: ConnStatus; tracker: ConnStatus };
  hunters: Hunter[];
  sites: Site[];
  summary: HuntSummary;
  events: HuntEvent[];
}

export type Phase = "scouting" | "hunting" | "review" | "deadend" | "idle";

export function normalizePhase(phase: string): Phase {
  if (phase === "scouting" || phase === "hunting" || phase === "review" || phase === "deadend") {
    return phase;
  }
  return "idle";
}
