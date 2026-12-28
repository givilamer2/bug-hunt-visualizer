export type TargetKind = "finding" | "domain" | "repo" | "hub";

export interface Target {
  kind: TargetKind;
  key: string;
  label: string;
  findingId?: number | null;
}

export type ActionKind =
  | "scout"
  | "hunt"
  | "review"
  | "deadend"
  | "handoff"
  | "council"
  | "finding"
  | "claimable"
  | "submitted";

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
  target?: Target | null;
}

export interface HunterRecord {
  total: number;
  toReview: number;
  deadEnds: number;
  claimable: number;
  submitted: number;
  claimableUsd: number;
  submittedUsd: number;
  successRate: number;
}

export interface HunterMessage {
  ts: string;
  text: string;
  kind: string;
}

export interface HunterThought {
  ts: string;
  text: string;
  kind: string;
}

export interface Hunter {
  key: string;
  role?: "hunter" | "coordinator";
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
  lastMessage?: HunterMessage | null;
  thought?: HunterThought | null;
  recentActions: HuntAction[];
  activity: number[];
  momentum: number;
  record?: HunterRecord;
}

export interface Zone {
  key: string;
  hunterKey: string;
  label: string;
  short: string;
  domains: string[];
  color: string;
  centerDeg: number;
  focus: string | null;
  active: boolean;
  record: HunterRecord;
}

export interface CouncilFinding {
  key: string;
  id: number | null;
  title: string;
  hunterKey: string | null;
  reason: string;
  live: boolean;
  status: string | null;
  verdict: string | null;
}

export interface CouncilState {
  active: boolean;
  state: "dormant" | "convened";
  reason: string | null;
  findings: CouncilFinding[];
  updatedAt: string;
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
  councilActive?: boolean;
}

export interface HuntSnapshot {
  instanceId: string;
  startedAt: string;
  generatedAt: string;
  seq: number;
  status: { t3: ConnStatus; tracker: ConnStatus };
  hunters: Hunter[];
  coordinator?: Hunter | null;
  zones?: Zone[];
  council?: CouncilState;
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
