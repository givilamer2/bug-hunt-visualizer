import test from "node:test";
import assert from "node:assert/strict";
import {
  TargetResolver,
  analyzeProjection,
  classifyCommand,
  classifyText,
  cleanText,
  extractDomains,
  extractRepos,
} from "../server/analyze.mjs";

const sites = [
  {
    id: 156,
    title: "Distributed Cloud Node TOCTOU",
    target: "GoogleCloudPlatform/google-distributed-cloud-node main",
    folder: "google-bbp/to_review/0156-google-distributed-cloud-node-toctou_bug",
    hunterKey: "original",
  },
  {
    id: 164,
    title: "Looker Studio hidden email disclosure",
    target: "lookerstudio.google.com",
    folder: "google-bbp/to_review/0164-google-looker-studio-hidden-email-disclosure_bug",
    hunterKey: "google3",
  },
  {
    id: 175,
    title: "Perfetto UI Data Explorer vnode injection",
    target: "Perfetto UI ui.perfetto.dev v59.2",
    folder: "google-bbp/non-claimable/0175-perfetto-ui-dataexplorer-vnode-xss-csp-bypass_bug",
    hunterKey: "google2",
  },
];

test("extractDomains finds target hosts in URLs and loops, but skips files and library noise", () => {
  const domains = extractDomains(
    "curl https://www.flowmusic.app/x and https://staging.ui.perfetto.dev/ plus report.md, tracker.db, github.com/a/b, schema.org, m.id, https://sub.example.com",
  ).map((entry) => entry.domain);
  assert.deepEqual(domains, ["flowmusic.app", "staging.ui.perfetto.dev", "sub.example.com"]);
});

test("extractRepos finds known orgs and github URLs", () => {
  const repos = extractRepos(
    "inspect google/adk-java and https://github.com/GoogleCloudPlatform/google-distributed-cloud-node/blob/main/x.md",
  ).map((entry) => entry.repo);
  assert.deepEqual(repos, [
    "google/adk-java",
    "GoogleCloudPlatform/google-distributed-cloud-node",
  ]);
});

test("TargetResolver resolves finding folders, domains and repos; ignores issue numbers", () => {
  const resolver = new TargetResolver();
  resolver.update(sites);
  const targets = resolver.targetsFromText(
    "owner issue #18; fix #156 in google-bbp/to_review/0156-google-distributed-cloud-node_bug and probe staging.ui.perfetto.dev and lookerstudio.google.com",
    "original",
  );
  assert.deepEqual(
    targets.map((target) => target.key),
    ["finding:156", "finding:175", "finding:164"],
  );
  assert.equal(resolver.targetsFromText("see issue #164", "google3").length, 0);
});

test("classification separates scouting, hunting, review and dead ends", () => {
  assert.equal(classifyText("Confirmed non-claimable dead end under council rules."), "deadend");
  assert.equal(classifyText("Fresh adversarial reviewer is checking the attestation."), "review");
  assert.equal(classifyText("Let's probe staging.ui.perfetto.dev and inspect the manifest."), "scout");
  assert.equal(classifyText("Write the PoC payload and verify the bypass."), "hunt");

  assert.equal(classifyCommand("cat google-bbp/to_review/0164/bounty-review.md"), "review");
  assert.equal(classifyCommand("curl -sS https://staging.ui.perfetto.dev/", { failed: true }), "deadend");
  assert.equal(classifyCommand("curl -sS https://staging.ui.perfetto.dev/"), "scout");
  assert.equal(classifyCommand("git add foo && git commit -m 'Fix parser'"), "hunt");
  assert.equal(classifyCommand("git commit -m 'Attest #154'"), "review");
  assert.equal(classifyCommand("sed -n '1,40p' ext/manifest.json"), "scout");
});

function wrapper(item, position, visibility = "local") {
  return { item, position, visibility, sourceItemId: item.id, sourceThreadId: item.threadId };
}

test("analyzeProjection derives phase, focus, subagents and momentum from T3 items", () => {
  const resolver = new TargetResolver();
  resolver.update(sites);
  const hunter = { key: "original", name: "Original", threadId: "thread:a" };
  const now = Date.parse("2026-12-28T10:00:20Z");
  const projection = {
    thread: {
      id: "thread:a",
      title: "Google BBP",
      updatedAt: "2026-12-28T10:00:15Z",
      modelSelection: { model: "deepseek" },
    },
    runs: [{ id: "run:1", ordinal: 5, status: "running", startedAt: "2026-12-28T09:50:00Z" }],
    subagents: [
      {
        id: "sub:1",
        title: "Read-only review #156 polish",
        prompt: "Review package for finding #156",
        status: "running",
        startedAt: "2026-12-28T10:00:00Z",
      },
    ],
    visibleTurnItems: [
      wrapper(
        {
          id: "i1",
          threadId: "thread:a",
          type: "command_execution",
          status: "completed",
          exitCode: 0,
          input: "cat google-bbp/to_review/0156-google-distributed-cloud-node_bug/report.md",
          completedAt: "2026-12-28T09:59:00Z",
        },
        1,
      ),
      wrapper(
        {
          id: "i2",
          threadId: "thread:a",
          type: "subagent",
          status: "running",
          title: "Read-only review #156 polish",
          subagentId: "sub:1",
          prompt: "Review package for finding #156",
          updatedAt: "2026-12-28T10:00:00Z",
        },
        2,
      ),
      wrapper(
        {
          id: "i3",
          threadId: "thread:a",
          type: "reasoning",
          status: "completed",
          text: "The reviewer for #156 is running; wait for the council attestation.",
          completedAt: "2026-12-28T10:00:10Z",
        },
        3,
      ),
    ],
  };
  const result = analyzeProjection({ hunter, projection, resolver, nowMs: now });
  assert.equal(result.phase, "review");
  assert.equal(result.focus.key, "finding:156");
  assert.equal(result.runOrdinal, 5);
  assert.equal(result.subagentCount, 1);
  assert.equal(result.activeSubagents[0].kind, "review");
  assert.ok(result.actions.length >= 3);
  assert.equal(result.lastAction.kind, "review");
  assert.ok(result.activity.at(-1) >= 1);
  assert.ok(result.momentum > 0);
});

test("cleanText strips terminal escapes and clamps length", () => {
  const text = cleanText("\u001b[31mhello\u001b[0m\nworld   again", 20);
  assert.equal(text, "hello world again");
  assert.ok(cleanText("x".repeat(50), 10).length <= 10);
});
