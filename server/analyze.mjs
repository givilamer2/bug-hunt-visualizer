// Pure analysis helpers: turn raw T3 thread projections into compact,
// human-readable hunting actions and derive each hunter's current focus.

const ALLOWED_TLDS = new Set(
  (
    "com org net edu gov mil int io ai app dev co me tv cc xyz info biz online site store shop tech cloud blog page " +
    "live news world space website agency digital network systems solutions services software tools studio design social " +
    "team zone link click download stream video games fun life art wiki media email " +
    "uk de fr nl be ch at se no dk fi is ie pt es it pl cz sk hu ro bg gr tr ru ua il ae sa in pk bd lk cn hk tw jp kr " +
    "sg my id th vn ph au nz ca us mx br ar cl pe za ng ke eg ma gl ly to fm gg im je google"
  ).split(/\s+/),
);

const NOISY_DOMAINS = new Set([
  "github.com",
  "raw.githubusercontent.com",
  "gist.github.com",
  "api.github.com",
  "schema.org",
  "json-schema.org",
  "w3.org",
  "www.w3.org",
  "example.com",
  "www.example.com",
  "example.org",
  "localhost",
  "nodejs.org",
  "npmjs.com",
  "www.npmjs.com",
  "developer.chrome.com",
  "developer.mozilla.org",
  "developer.android.com",
  "stackoverflow.com",
  "tools.ietf.org",
  "datatracker.ietf.org",
  "rfc-editor.org",
  "google.com",
  "www.google.com",
  "accounts.google.com",
  "support.google.com",
  "policies.google.com",
  "about.google",
  "ai.google",
  "cloud.google.com",
  "developers.google.com",
  "workspace.google.com",
  "chromewebstore.google.com",
  "chrome.google.com",
  "googleblog.com",
  "blog.google",
  "fonts.googleapis.com",
  "fonts.gstatic.com",
  "gstatic.com",
  "www.gstatic.com",
  "googleusercontent.com",
  "www.googleusercontent.com",
  "githubusercontent.com",
  "objects.githubusercontent.com",
  "go.dev",
  "pkg.go.dev",
  "pypi.org",
  "docs.python.org",
  "mozilla.org",
  "www.mozilla.org",
  "creativecommons.org",
  "opensource.org",
  "apache.org",
  "www.apache.org",
  "ietf.org",
  "owasp.org",
  "cve.mitre.org",
  "nvd.nist.gov",
  "mitre.org",
  "attack.mitre.org",
]);

const DOMAIN_RE =
  /(?<![@\w.-])((?:[a-z0-9][a-z0-9-]{0,61}[a-z0-9]\.)+([a-z]{2,24}))(?::\d{2,5})?(?![a-z0-9-])/gi;
const GITHUB_REPO_RE = /github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/gi;
const KNOWN_REPO_RE =
  /\b((?:google|googlecloudplatform|googleapis|googlechrome|googleworkspace|google-ai-edge|google-deepmind|firebase|angular|flutter|dart-lang|googlefonts|googlesamples|googleforgames|googlegenomics|googlecodelabs|googlemaps|googleprojectzero|chromium|web-platform-tests)\/[A-Za-z0-9_.-]+)/gi;
const BUG_PATH_RE = /(?:to_review|non-claimable|claimable|submitted)\/(\d{3,4})-/gi;
const BUG_HASH_RE = /(?:#|\b(?:finding|bug|ids?)\s*#?)(\d{2,4})\b/gi;

const STRONG_DEADEND_RE =
  /\b(?:dead[- ]ends?|non-?claimable|not claimable|infeasible|confirmed duplicate|duplicate of|already reported|marked duplicate|not eligible|ineligible|not exploitable|no exploitable|no bug\b|not a bug|cannot reproduce|won['’]?t qualify|does not qualify|claimable no\/?\$?0|fail_abstain|fail_partial|fail_unanimous|fail_eligibility|council(?:oneshot)?[^.\n]{0,32}\bfail(?:ed)?\b|fail(?:ed)? (?:the )?council|closed as (?:infeasible|duplicate)|rejected[^.\n]{0,20}(?:infeasible|duplicate))\b/i;

const REVIEW_RE =
  /\b(council|councils|counciloneshot|council-bounty|ballot|ballots|reviewer|reviewers|re-review|re-reviewing|polish|polished|attest(?:ation|ations|ed)?|oneshot|quorum|eligibility line|bounty-review|deepseek-only|AGREE)\b/i;

const HANDOFF_RE =
  /\b(final[- ]outcome|hand(?:ing|ed)?[- ]?off to (?:the )?coordinator|message (?:to|for) (?:the )?coordinator|report(?:ing)? (?:to|for) (?:the )?coordinator)\b/i;

const ZONE_RULES = [
  {
    key: "chrome",
    short: "CHROME",
    label: "Chrome Extensions",
    re: /\b(chrome|chromium|extensions?|web store|chromewebstore|perfetto)\b/i,
  },
  {
    key: "android",
    short: "ANDROID",
    label: "Android",
    re: /\b(android|aosp|play store|wear os|chromebook|pixel)\b/i,
  },
  {
    key: "ai",
    short: "AI",
    label: "AI & Cloud Docs",
    re: /\b(ai|gemini|deepmind|genai|vertex|llm|bard|flow music)\b/i,
  },
  {
    key: "workspace",
    short: "WEB",
    label: "Workspace & Web",
    re: /\b(workspace|consumer|web|gmail|calendar|drive|docs|sheets|slides|looker|sites|search|maps|public surfaces)\b/i,
  },
  {
    key: "cloud",
    short: "CLOUD",
    label: "Cloud OSS & DevTools",
    re: /\b(cloud|oss|open source|developer|tooling|devtools|firebase|kubernetes|infra|distributed|adk|mcp)\b/i,
  },
];

/** Derive an accurate hunting-zone identity from a hunter lane + live target text. */
export function deriveZoneMeta(lane, extraTexts = []) {
  const laneText = String(lane || "");
  const extraSource = extraTexts.map((text) => String(text || "")).join(" ");
  // The lane is the hunter's program binding and wins over incidental live
  // target text (e.g. a Cloud OSS hunter probing a Gemini repo stays Cloud OSS).
  const rule =
    ZONE_RULES.find((candidate) => candidate.re.test(laneText)) ||
    ZONE_RULES.find((candidate) => candidate.re.test(extraSource));
  const domains = [];
  const pieces = laneText
    .split(/&|\/|,|\band\b/i)
    .map((piece) => cleanText(piece, 32))
    .filter(Boolean);
  for (const piece of pieces) {
    if (!domains.some((existing) => existing.toLowerCase() === piece.toLowerCase())) domains.push(piece);
  }
  if (rule && !domains.some((existing) => existing.toLowerCase() === rule.label.toLowerCase())) {
    domains.unshift(rule.label);
  }
  if (!rule) {
    const fallbackLabel = cleanText(laneText, 30) || "Open Terrain";
    return {
      key: "other",
      label: fallbackLabel,
      short: fallbackLabel.split(/\s+/)[0].slice(0, 10).toUpperCase(),
      domains: domains.slice(0, 4),
    };
  }
  return {
    key: rule.key,
    label: rule.label,
    short: rule.short,
    domains: domains.slice(0, 4),
  };
}

const SCOUT_RE =
  /\b(probe|probing|probed|fetch|fetching|curl|dig|dns|resolve|resolves|resolved|scan|scanning|enumerat\w*|search\w*|brows\w*|inspect\w*|recon\w*|discover\w*|endpoint|endpoints|subdomain|subdomains|surface|manifest|extension bundle|catalog\w*|download\w*|extract\w*|repositor(?:y|ies)|source code|targets?|looking at|look at|check\w* (?:the )?(?:manifest|bundle|page|site|endpoint|repo))\b/i;

const HUNT_RE =
  /\b(exploit\w*|poc|pocs|payload\w*|bypass\w*|repro\w*|verif\w*|validat\w*|writ(?:e|ing)|fix\w*|patch\w*|trigger\w*|execut\w*|xss|ssrf|csrf|leak\w*|disclos\w*|register\w*|commit\w*|evidence|test\w*|build\w*|implement\w*|apply\w*|run(?:ning)?)\b/i;

const NETWORK_CMD_RE =
  /\b(curl|wget|dig|nslookup|getent|whois|openssl\s+s_client|nmap|subfinder|httpx|urllib|requests\.(?:get|post|head|Session|session)|http\.client|fetch\(|axios)\b/i;
const REVIEW_CMD_RE =
  /\b(bounty-review|oneshot-polish|oneshot-(?:polish|ballot|outcome)|counciloneshot|council-bounty|ballot|attestation|attest\b|SHA256SUMS|sha256sum\s+-c|tracker_db\.py\b[^\n]*(?:oneshot|ballot|status-set|update|event)|tracker_db\.py\s+check)\b/i;
const WRITE_HUNT_CMD_RE =
  /\b(cat\s*>|tee\b|apply_patch|pytest|npm\s+test|node\s+\S*(?:test|poc|exploit|verify)|python3?\s+\S*(?:poc|exploit|verify|test)|bounty-ops\.py\s+(?:register|update|refresh)|git\s+(?:add|commit|push|mv)|sed\s+-i|chmod\s+\+x|mkdir|cp\s|mv\s)\b/i;
const INSPECT_CMD_RE =
  /\b(cat|sed|grep|rg|ls|find|head|tail|jq|sha256sum|strings|wc|diff|file|unzip|git\s+(?:status|log|diff|show|fetch|clone|branch|cat-file)|sort|awk|nl|python3\s+-m\s+json\.tool|du|df|pgrep|ps|echo|date|printf|rm)\b/i;
const SCRIPT_CMD_RE = /\b(node|python3?|bash|sh|deno|bun|ruby|perl)\s/i;
const PROBE_FAILURE_RE =
  /\b(curl|wget|fetch|https?:\/\/|dig|getent|nslookup|openssl|nmap|httpx|requests\.|urllib|http\.client|node\s|python3?\s|playwright|chrome|puppeteer)\b/i;

function round(value, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function cleanText(value, maxLength = 160) {
  let text = String(value ?? "")
    .replace(/\u001b\[[0-9;]*m/g, "")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ")
    .replace(/\r/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length > maxLength) text = text.slice(0, Math.max(0, maxLength - 1)).trimEnd() + "…";
  return text;
}

function domainAllowed(domain) {
  const dot = domain.lastIndexOf(".");
  if (dot <= 0) return false;
  const tld = domain.slice(dot + 1);
  return ALLOWED_TLDS.has(tld);
}

export function extractDomains(text, { includeNoisy = false } = {}) {
  const out = [];
  const seen = new Set();
  const source = String(text ?? "");
  DOMAIN_RE.lastIndex = 0;
  let match;
  while ((match = DOMAIN_RE.exec(source))) {
    const full = match[1].toLowerCase().replace(/\.$/, "");
    if (!domainAllowed(full)) continue;
    const domain = full.startsWith("www.") ? full.slice(4) : full;
    if (!includeNoisy && (NOISY_DOMAINS.has(full) || NOISY_DOMAINS.has(domain))) continue;
    if (seen.has(domain)) continue;
    seen.add(domain);
    out.push({ domain, full, index: match.index });
  }
  return out;
}

export function extractRepos(text) {
  const out = [];
  const seen = new Set();
  const source = String(text ?? "");
  for (const regex of [GITHUB_REPO_RE, KNOWN_REPO_RE]) {
    regex.lastIndex = 0;
    let match;
    while ((match = regex.exec(source))) {
      const repo = match[1]
        .replace(/\.git$/i, "")
        .replace(/[),.;:'"`\]}]+$/g, "")
        .replace(/\/+$/g, "");
      if (!repo || !repo.includes("/")) continue;
      const key = repo.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ repo, index: match.index });
    }
  }
  return out.sort((a, b) => a.index - b.index);
}

function bugIdsFromText(text) {
  const out = [];
  const seen = new Set();
  for (const regex of [BUG_PATH_RE, BUG_HASH_RE]) {
    regex.lastIndex = 0;
    let match;
    while ((match = regex.exec(text))) {
      const id = Number.parseInt(match[1], 10);
      if (!Number.isInteger(id) || seen.has(id)) continue;
      // Owner issue numbers (`issue #18`, `fixes #12`) are not finding IDs.
      const prefix = text.slice(Math.max(0, match.index - 18), match.index).toLowerCase();
      if (/(?:issue|issues|pr|pull|commit|sha|owner|fixes|closes|refs)\s*#?\s*$/.test(prefix)) continue;
      if (/issues?\/$/.test(prefix)) continue;
      seen.add(id);
      out.push({ id, index: match.index });
    }
  }
  return out.sort((a, b) => a.index - b.index);
}

export class TargetResolver {
  constructor() {
    this.sites = [];
    this.byId = new Map();
    this.domainEntries = [];
    this.repoEntries = [];
  }

  update(sites) {
    this.sites = Array.isArray(sites) ? sites : [];
    this.byId = new Map(this.sites.map((site) => [Number(site.id), site]));
    const domains = new Map();
    const repos = new Map();
    for (const site of this.sites) {
      const haystack = `${site.target || ""} ${site.title || ""} ${site.folder || ""}`;
      for (const { domain } of extractDomains(haystack, { includeNoisy: true })) {
        const key = `${domain}\u0000${site.id}`;
        if (!domains.has(key)) domains.set(key, { domain, site });
      }
      for (const { repo } of extractRepos(haystack)) {
        const key = `${repo.toLowerCase()}\u0000${site.id}`;
        if (!repos.has(key)) repos.set(key, { repo: repo.toLowerCase(), site });
      }
    }
    this.domainEntries = [...domains.values()].sort((a, b) => b.domain.length - a.domain.length);
    this.repoEntries = [...repos.values()];
  }

  findingTarget(id) {
    const site = this.byId.get(Number(id));
    if (!site) return null;
    return {
      kind: "finding",
      key: `finding:${site.id}`,
      label: `#${site.id}`,
      findingId: Number(site.id),
    };
  }

  domainSite(domain, hunterKey) {
    const candidates = this.domainEntries.filter(
      (entry) =>
        entry.domain === domain ||
        domain.endsWith(`.${entry.domain}`) ||
        entry.domain.endsWith(`.${domain}`),
    );
    if (!candidates.length) return null;
    candidates.sort((a, b) => {
      const aOwn = a.site.hunterKey === hunterKey ? 1 : 0;
      const bOwn = b.site.hunterKey === hunterKey ? 1 : 0;
      return bOwn - aOwn || b.domain.length - a.domain.length;
    });
    return candidates[0].site;
  }

  repoSite(repo, hunterKey) {
    const needle = repo.toLowerCase();
    const candidates = this.repoEntries.filter(
      (entry) => entry.repo === needle || entry.repo.endsWith(`/${needle}`),
    );
    if (!candidates.length) return null;
    const own = candidates.find((entry) => entry.site.hunterKey === hunterKey);
    return (own || candidates[0]).site;
  }

  targetsFromText(text, hunterKey) {
    const source = String(text ?? "");
    const targets = [];
    const seen = new Set();
    const add = (target) => {
      if (!target || seen.has(target.key)) return false;
      seen.add(target.key);
      targets.push(target);
      return true;
    };

    for (const { id } of bugIdsFromText(source)) {
      add(this.findingTarget(id));
    }
    for (const { domain } of extractDomains(source)) {
      const site = this.domainSite(domain, hunterKey);
      if (site) {
        add(this.findingTarget(site.id));
      } else {
        add({ kind: "domain", key: `domain:${domain}`, label: domain });
      }
    }
    for (const { repo } of extractRepos(source)) {
      const site = this.repoSite(repo, hunterKey);
      if (site) {
        add(this.findingTarget(site.id));
      } else {
        add({ kind: "repo", key: `repo:${repo.toLowerCase()}`, label: repo });
      }
    }
    return targets;
  }
}

export function classifyText(text) {
  const value = String(text ?? "");
  if (STRONG_DEADEND_RE.test(value)) return "deadend";
  if (REVIEW_RE.test(value)) return "review";
  if (SCOUT_RE.test(value)) return "scout";
  if (HUNT_RE.test(value)) return "hunt";
  return "scout";
}

export function classifyCommand(input, { failed = false } = {}) {
  const command = String(input ?? "");
  if (REVIEW_CMD_RE.test(command)) return "review";
  if (failed && PROBE_FAILURE_RE.test(command)) return "deadend";
  if (NETWORK_CMD_RE.test(command)) return "scout";
  if (WRITE_HUNT_CMD_RE.test(command)) return "hunt";
  if (INSPECT_CMD_RE.test(command)) return "scout";
  if (SCRIPT_CMD_RE.test(command)) return "hunt";
  return "scout";
}

function summarizeCommand(input) {
  let text = String(input ?? "").trim();
  // Strip a leading `cd <dir> &&` so the actual action is visible.
  text = text.replace(/^cd\s+(?:'[^']*'|"[^"]*"|\S+)\s*&&\s*/i, "");
  const firstLine = (text.split(/\n/)[0] || text).replace(/\\\s*$/, "").trim();
  if (/bounty-ops\.py\s+(register|update|refresh)/i.test(text)) {
    const verb = text.match(/bounty-ops\.py\s+(register|update|refresh)/i)?.[1]?.toLowerCase();
    return verb === "register" ? "Registering finding in tracker" : verb === "refresh" ? "Refreshing tracker entry" : "Updating tracker entry";
  }
  if (/tracker_db\.py\b[^\n]*(?:oneshot|ballot|status-set|update|event)/i.test(firstLine)) {
    return "Updating council or tracker record";
  }
  if (/sha256sum\s+-c|SHA256SUMS/i.test(firstLine)) return "Checking package checksums";
  if (/\bgit\s+commit\b/i.test(firstLine)) return "Committing finding package";
  if (/\bgit\s+push\b/i.test(firstLine)) return "Pushing work";
  if (/\bgit\s+(?:fetch|pull)\b/i.test(firstLine)) return "Refreshing origin";
  if (/\bgit\s+(?:status|diff|log|show)\b/i.test(firstLine)) return cleanText(firstLine, 120);
  if (/\bpython3?\s+-\s*<</i.test(firstLine) || /\bpython3?\s+-c\b/i.test(firstLine)) return "Running a Python script";
  if (/\bnode\s+(?:-\s*<<|-\s*--input-type|-e\b)/i.test(firstLine)) return "Running a Node script";
  if (/^(?:rm|mkdir|cp|mv|chmod|pkill|pgrep|df|du|free|sync)\b/i.test(firstLine)) return "Checking or tidying the workspace";
  return cleanText(firstLine, 128);
}

function hasMeaningfulText(text) {
  const trimmed = String(text ?? "").trim();
  if (trimmed.length < 12) return false;
  const letters = trimmed.replace(/[^A-Za-z]/g, "").length;
  if (letters < 6) return false;
  if (/^(?:null|none|undefined|true|false|\{\}|\[\])$/i.test(trimmed)) return false;
  return true;
}

const PHASE_BY_KIND = {
  scout: "scouting",
  hunt: "hunting",
  review: "review",
  deadend: "deadend",
  handoff: "review",
  council: "review",
  finding: "hunting",
  claimable: "hunting",
  submitted: "hunting",
};

export function phaseForKind(kind) {
  return PHASE_BY_KIND[kind] || "scouting";
}

function labelFor(kind, target) {
  const named = target?.label ? target.label : "";
  switch (kind) {
    case "scout":
      return named ? `Scouting ${named}` : "Scouting the landscape";
    case "hunt":
      return named ? `Hunting ${named}` : "Working a lead";
    case "review":
      return named ? `Reviewing ${named}` : "In council review";
    case "handoff":
      return named ? `Reporting ${named} to coordinator` : "Reporting to coordinator";
    case "council":
      return named ? `Council convened for ${named}` : "Council convened";
    case "deadend":
      return named ? `Dead end at ${named}` : "Hit a dead end";
    default:
      return named ? `${kind} ${named}` : "Hunting";
  }
}

function parseTimestamp(value, fallback) {
  if (!value) return fallback;
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? ms : fallback;
}

function itemTimestamp(item, fallback) {
  return parseTimestamp(item.completedAt || item.updatedAt || item.startedAt || item.createdAt, fallback);
}

function actorTarget(targets) {
  return targets.length ? targets[0] : null;
}

function actionFromItem(item, context) {
  const { hunter, resolver, nowMs } = context;
  const type = String(item.type || "");
  const position = context.position;
  const fallbackTs = nowMs;

  if (type === "subagent") {
    const rec = context.subagentById.get(item.subagentId) || context.subagentById.get(item.id) || null;
    const status = String(item.status || rec?.status || "completed");
    const title = cleanText(item.title || rec?.title || "Delegated task", 90);
    const prompt = String(item.prompt || rec?.prompt || "");
    const haystack = `${title} ${prompt.slice(0, 1200)}`;
    const kind = REVIEW_RE.test(haystack) ? "review" : "hunt";
    const targets = resolver.targetsFromText(haystack, hunter.key);
    const target = actorTarget(targets);
    return {
      eventKey: `subagent:${item.id}:${status}`,
      suppressIfSeen: [],
      ts: itemTimestamp(item, fallbackTs),
      iso: new Date(itemTimestamp(item, fallbackTs)).toISOString(),
      position,
      sourceType: "subagent",
      kind,
      label: labelFor(kind, target),
      detail: title,
      target,
      running: status === "running",
    };
  }

  if (type === "command_execution") {
    const input = String(item.input || item.command || item.commandInput || item.text || "").trim();
    if (!input) return null;
    const failed =
      item.status === "failed" ||
      (item.status === "completed" && Number.isFinite(item.exitCode) && item.exitCode !== 0);
    const status = failed ? "failed" : item.status === "running" ? "running" : "completed";
    const kind = classifyCommand(input, { failed });
    const target = actorTarget(resolver.targetsFromText(`${input} ${item.title || ""}`, hunter.key));
    const ts = itemTimestamp(item, fallbackTs);
    const eventKey =
      status === "running"
        ? `cmd:${item.id}:started`
        : failed
          ? `cmd:${item.id}:failed`
          : `cmd:${item.id}:done`;
    return {
      eventKey,
      suppressIfSeen: status === "completed" && !failed ? [`cmd:${item.id}:started`] : [],
      ts,
      iso: new Date(ts).toISOString(),
      position,
      sourceType: "command",
      kind,
      label: labelFor(kind, target),
      detail: summarizeCommand(input),
      target,
      running: status === "running",
      failed,
    };
  }

  if (type === "dynamic_tool") {
    const status = String(item.status || "completed");
    if (status !== "completed") return null;
    const title = String(item.title || item.toolName || "");
    const input = typeof item.input === "string" ? item.input : JSON.stringify(item.input ?? "");
    const haystack = `${title} ${input}`;
    if (!haystack.trim()) return null;
    const tool = String(item.toolName || "").toLowerCase();
    const kind = REVIEW_RE.test(haystack)
      ? "review"
      : /^(read|glob|grep|list|search|webfetch|websearch)$/.test(tool)
        ? "scout"
        : classifyText(haystack);
    const target = actorTarget(resolver.targetsFromText(haystack, hunter.key));
    const ts = itemTimestamp(item, fallbackTs);
    return {
      eventKey: `tool:${item.id}:done`,
      suppressIfSeen: [],
      ts,
      iso: new Date(ts).toISOString(),
      position,
      sourceType: "tool",
      kind,
      label: labelFor(kind, target),
      detail: cleanText(title || summarizeCommand(input), 150),
      target,
      running: false,
    };
  }

  if (type === "file_change") {
    const status = String(item.status || "completed");
    if (status !== "completed") return null;
    const text = `${item.title || ""} ${item.path || ""} ${item.text || ""}`.trim();
    if (!text) return null;
    const kind = "hunt";
    const target = actorTarget(resolver.targetsFromText(text, hunter.key));
    const ts = itemTimestamp(item, fallbackTs);
    return {
      eventKey: `file:${item.id}:done`,
      suppressIfSeen: [],
      ts,
      iso: new Date(ts).toISOString(),
      position,
      sourceType: "file",
      kind,
      label: labelFor(kind, target),
      detail: cleanText(item.title || item.path || "Edited a file", 150),
      target,
      running: false,
    };
  }

  if (type === "reasoning" || type === "assistant_message") {
    const status = String(item.status || "completed");
    if (status !== "completed") return null;
    const text = String(item.text || "").trim();
    if (!hasMeaningfulText(text)) return null;
    const handoff = type === "assistant_message" && HANDOFF_RE.test(text);
    const kind = handoff ? "handoff" : classifyText(text);
    const target = actorTarget(resolver.targetsFromText(text, hunter.key));
    const ts = itemTimestamp(item, fallbackTs);
    return {
      eventKey: `msg:${item.id}:done`,
      suppressIfSeen: [],
      ts,
      iso: new Date(ts).toISOString(),
      position,
      sourceType: type === "assistant_message" ? "message" : "reasoning",
      kind,
      label: labelFor(kind, target),
      detail: cleanText(text, 160),
      target,
      running: false,
    };
  }

  return null;
}

function flavorCoordinatorAction(action) {
  const haystack = `${action.detail || ""} ${action.label || ""}`;
  const named = action.target?.label;
  if (action.sourceType === "message") {
    return {
      ...action,
      kind: "handoff",
      label: named ? `Messaging ${named}` : "Messaging team",
    };
  }
  if (
    /finaliz|tracker[_ ](?:db|record|state)|status-set|bounty-ops|recorded|approval|upgrade|oneshot-outcome|registering finding|refreshing tracker|updating tracker|updating council/i.test(
      haystack,
    )
  ) {
    return {
      ...action,
      kind: "hunt",
      label: named ? `Finalizing ${named}` : "Finalizing tracker state",
    };
  }
  if (/verif|attest|ballot|council|oneshot|polish|bounty-review|reviewer/i.test(haystack)) {
    return {
      ...action,
      kind: "review",
      label: named ? `Verifying ${named}` : "Verifying council package",
    };
  }
  if (/message|reply|notify|alert|telegram|hunter2|hunter message/i.test(haystack)) {
    return {
      ...action,
      kind: "handoff",
      label: named ? `Messaging ${named}` : "Messaging hunters",
    };
  }
  if (/git push|sync|tracker-sync|origin\/main|origin\/oracle|oracle\/main/i.test(haystack)) {
    return {
      ...action,
      kind: "scout",
      label: named ? `Syncing ${named}` : "Syncing tracker state",
    };
  }
  return action.kind === "deadend" ? { ...action, kind: "review" } : action;
}

export function analyzeProjection({ hunter, projection, resolver, nowMs = Date.now() }) {
  const thread = projection?.thread || {};
  const runs = Array.isArray(projection?.runs) ? projection.runs : [];
  const latestRun = runs.length ? runs[runs.length - 1] : null;
  const subagents = Array.isArray(projection?.subagents) ? projection.subagents : [];
  const subagentById = new Map(subagents.map((s) => [s.id, s]));

  const wrappers = Array.isArray(projection?.visibleTurnItems) ? projection.visibleTurnItems : [];
  const items = wrappers
    .filter((wrapper) => wrapper && wrapper.item && wrapper.item.type)
    .map((wrapper, index) => ({
      item: wrapper.item,
      position: Number.isFinite(wrapper.position) ? wrapper.position : index,
    }))
    .filter(({ item }) => item.type !== "user_message" && item.type !== "notification" && item.type !== "compaction")
    .sort((a, b) => a.position - b.position || itemTimestamp(a.item, 0) - itemTimestamp(b.item, 0));

  const actions = [];
  for (const { item, position } of items) {
    let action = actionFromItem(item, { hunter, resolver, subagentById, nowMs, position });
    if (action && hunter.role === "coordinator") action = flavorCoordinatorAction(action);
    if (action) actions.push(action);
  }

  const latest = actions.length ? actions[actions.length - 1] : null;
  const phase = latest ? phaseForKind(latest.kind) : latestRun?.status === "running" ? "scouting" : "idle";

  let focus = null;
  for (let index = actions.length - 1; index >= 0; index -= 1) {
    if (actions[index].target) {
      focus = actions[index].target;
      break;
    }
  }
  if (!focus && phase === "review" && hunter.role !== "coordinator") {
    focus = { kind: "hub", key: "coordinator", label: "Coordinator" };
  }

  const activeSubagents = subagents
    .filter((s) => s && s.status === "running")
    .slice(-6)
    .map((s) => {
      const haystack = `${s.title || ""} ${String(s.prompt || "").slice(0, 800)}`;
      const subTargets = resolver.targetsFromText(haystack, hunter.key);
      return {
        id: String(s.id || ""),
        title: cleanText(s.title || "Subagent task", 80),
        kind: REVIEW_RE.test(haystack) ? "review" : "hunt",
        model: s.model ? String(s.model) : null,
        startedAt: s.startedAt || null,
        target: subTargets[0] || null,
      };
    });

  const buckets = new Array(12).fill(0);
  const bucketMs = 60_000;
  let recentCount = 0;
  for (const action of actions) {
    const age = nowMs - action.ts;
    if (age >= 0 && age < buckets.length * bucketMs) {
      buckets[buckets.length - 1 - Math.floor(age / bucketMs)] += 1;
    }
    if (age >= 0 && age < 5 * bucketMs) recentCount += 1;
  }

  const publicAction = (action) => ({
    ts: action.iso,
    kind: action.kind,
    label: action.label,
    detail: action.detail,
    target: action.target,
    source: action.sourceType,
    running: Boolean(action.running),
  });
  const recentActions = actions.slice(-8).map(publicAction);
  const lastAction = recentActions.length ? recentActions[recentActions.length - 1] : null;
  const lastMessageAction = [...actions]
    .reverse()
    .find((action) => action.sourceType === "message" || action.sourceType === "subagent");
  const lastMessage = lastMessageAction
    ? {
        ts: lastMessageAction.iso,
        text: cleanText(lastMessageAction.detail, 180),
        kind: lastMessageAction.kind,
      }
    : null;
  const thoughtAction = [...actions]
    .reverse()
    .find(
      (action) =>
        (action.sourceType === "reasoning" || action.sourceType === "message") &&
        hasMeaningfulText(action.detail),
    );
  const thought = thoughtAction
    ? {
        ts: thoughtAction.iso,
        text: cleanText(thoughtAction.detail, 150),
        kind: thoughtAction.kind,
      }
    : null;

  const status = latestRun?.status || (thread.status === "running" ? "running" : "idle");

  return {
    key: hunter.key,
    role: hunter.role || "hunter",
    status,
    runOrdinal: latestRun?.ordinal ?? null,
    runStartedAt: latestRun?.startedAt || latestRun?.requestedAt || null,
    model: thread.modelSelection?.model || null,
    updatedAt: thread.updatedAt || null,
    phase,
    focus,
    activeSubagents,
    subagentCount: activeSubagents.length,
    actions,
    recentActions,
    lastAction,
    lastMessage,
    thought,
    activity: buckets,
    momentum: round(recentCount / 5, 1),
  };
}

export function normalizeTarget(target) {
  if (!target || typeof target !== "object") return null;
  const kind = ["finding", "domain", "repo", "hub"].includes(target.kind) ? target.kind : "domain";
  const key = cleanText(target.key, 120);
  const label = cleanText(target.label, 80);
  if (!key || !label) return null;
  const out = { kind, key, label };
  if (target.findingId != null && Number.isFinite(Number(target.findingId))) {
    out.findingId = Number(target.findingId);
  }
  return out;
}
