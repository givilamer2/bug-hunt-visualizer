import test from "node:test";
import assert from "node:assert/strict";
import { HuntEngine } from "../server/engine.mjs";

function makeConfig() {
  return {
    t3PollMs: 3000,
    trackerPollMs: 20000,
    eventLimit: 70,
    hunters: [
      {
        key: "original",
        name: "Google BBP — original",
        short: "ORIGINAL",
        lane: "Cloud OSS",
        threadId: "thread:a",
        color: "#4dd8ff",
      },
      {
        key: "google2",
        name: "Google BBP #2",
        short: "GOOGLE 2",
        lane: "Chrome Extensions",
        threadId: "thread:b",
        color: "#ffb24a",
      },
    ],
  };
}

function trackerData(overrides = {}) {
  return {
    bugs: [
      {
        id: 156,
        program: "Google BBP",
        scope: "google-bbp",
        status: "to_review",
        claimable: "unresolved",
        severity: "Medium",
        estimate_usd: 1337,
        confidence: 60,
        council_verdict: "pending",
        target: "GoogleCloudPlatform/google-distributed-cloud-node",
        title: "TOCTOU in Distributed Cloud Node",
        folder: "google-bbp/to_review/0156-gdc_bug",
        owning_agent: "Google BBP",
        updated_at: "2026-12-28T09:00:00Z",
      },
      {
        id: 175,
        program: "Google BBP",
        scope: "google-bbp",
        status: "non-claimable",
        claimable: "no",
        severity: "Medium",
        estimate_usd: 0,
        confidence: 35,
        council_verdict: "FAIL",
        target: "Perfetto UI ui.perfetto.dev v59.2",
        title: "Perfetto UI vnode injection",
        folder: "google-bbp/non-claimable/0175-perfetto_bug",
        owning_agent: "Google BBP #2 — ex-Meta (BBP)",
        updated_at: "2026-12-28T09:30:00Z",
      },
      {
        id: 1,
        program: "HackerOne / Omarchy",
        scope: "hackerone/Omarchy",
        status: "claimable",
        claimable: "yes",
        estimate_usd: 250,
        confidence: 80,
        target: "omarchy",
        title: "Legacy finding",
        folder: "hackerone/Omarchy/claimable/0001-omarchy_bug",
        owning_agent: "Omarchy",
      },
    ],
    ...overrides,
  };
}

function wrapper(item, position) {
  return { item, position, visibility: "local", sourceItemId: item.id, sourceThreadId: item.threadId };
}

function makeProjection(threadId, extraItems = [], updatedAt = "2026-12-28T10:00:00Z") {
  return {
    thread: { id: threadId, title: threadId, updatedAt, modelSelection: { model: "deepseek" } },
    runs: [{ id: `run:${threadId}`, ordinal: 1, status: "running", startedAt: "2026-12-28T09:55:00Z" }],
    subagents: [],
    visibleTurnItems: extraItems,
  };
}

test("engine seeds events, tracks live actions, dedupes started/completed commands and diffs tracker changes", async () => {
  let nowMs = Date.parse("2026-12-28T10:00:10Z");
  const projections = new Map([
    [
      "thread:a",
      makeProjection("thread:a", [
        wrapper(
          {
            id: "cmd1",
            threadId: "thread:a",
            type: "command_execution",
            status: "completed",
            exitCode: 0,
            input: "cat google-bbp/to_review/0156-gdc_bug/report.md",
            completedAt: "2026-12-28T09:59:00Z",
          },
          1,
        ),
      ]),
    ],
    [
      "thread:b",
      makeProjection("thread:b", [
        wrapper(
          {
            id: "cmd-b1",
            threadId: "thread:b",
            type: "command_execution",
            status: "completed",
            exitCode: 0,
            input: "curl -sS https://staging.ui.perfetto.dev/",
            completedAt: "2026-12-28T09:58:00Z",
          },
          1,
        ),
      ]),
    ],
  ]);

  let tracker = trackerData();
  const engine = new HuntEngine({
    config: makeConfig(),
    t3Client: { async getThreadProjections() { return projections; } },
    fetchTracker: async () => tracker,
    now: () => nowMs,
    logger: { error() {} },
  });

  await engine.pollTracker();
  await engine.pollT3();
  let snap = engine.getSnapshot();
  assert.equal(snap.seq, 2);
  assert.equal(snap.sites.length, 3);
  assert.equal(snap.summary.all.total, 3);
  assert.equal(snap.summary.google.total, 2);
  assert.equal(snap.summary.google.toReview, 1);
  assert.equal(snap.summary.google.deadEnds, 1);
  assert.equal(snap.summary.all.claimableUsd, 250);
  assert.equal(snap.summary.google.toReview, 1);
  assert.equal(snap.hunters[0].phase, "scouting");
  assert.equal(snap.hunters[0].focus.key, "finding:156");
  assert.equal(snap.hunters[1].phase, "scouting");
  assert.equal(snap.hunters[1].focus.key, "finding:175");
  assert.ok(snap.events.every((event) => event.seeded));

  // A new running command appears (start), then completes (done must not emit a second event).
  nowMs += 3000;
  const b = projections.get("thread:b");
  b.visibleTurnItems.push(
    wrapper(
      {
        id: "cmd-b2",
        threadId: "thread:b",
        type: "command_execution",
        status: "running",
        input: "curl -sS https://staging.ui.perfetto.dev/robots.txt",
        updatedAt: new Date(nowMs).toISOString(),
      },
      2,
    ),
  );
  await engine.pollT3();
  snap = engine.getSnapshot();
  assert.equal(snap.seq, 3);
  assert.equal(snap.events.at(-1).kind, "scout");
  assert.match(snap.events.at(-1).label, /#175/);
  assert.equal(snap.events.at(-1).seeded, false);

  nowMs += 3000;
  const last = b.visibleTurnItems[1].item;
  last.status = "completed";
  last.exitCode = 0;
  last.completedAt = new Date(nowMs).toISOString();
  last.updatedAt = last.completedAt;
  await engine.pollT3();
  snap = engine.getSnapshot();
  assert.equal(snap.seq, 3, "completed command must not duplicate its started event");

  // A failed probe produces a live dead-end event.
  nowMs += 3000;
  b.visibleTurnItems.push(
    wrapper(
      {
        id: "cmd-b3",
        threadId: "thread:b",
        type: "command_execution",
        status: "failed",
        exitCode: 1,
        input: "curl -sS https://testing.ui.perfetto.dev/",
        completedAt: new Date(nowMs).toISOString(),
        updatedAt: new Date(nowMs).toISOString(),
      },
      3,
    ),
  );
  await engine.pollT3();
  snap = engine.getSnapshot();
  assert.equal(snap.events.at(-1).kind, "deadend");
  assert.equal(snap.hunters[1].phase, "deadend");
  assert.equal(snap.hunters[1].focus.key, "finding:175");

  // Tracker status change emits a confirmed dead-end event.
  nowMs += 3000;
  tracker = trackerData({
    bugs: trackerData().bugs.map((bug) =>
      bug.id === 156 ? { ...bug, status: "non-claimable", claimable: "no", estimate_usd: 0 } : bug,
    ),
  });
  await engine.pollTracker();
  snap = engine.getSnapshot();
  assert.equal(snap.events.at(-1).kind, "deadend");
  assert.equal(snap.events.at(-1).target.key, "finding:156");
  assert.match(snap.events.at(-1).label, /Dead end confirmed: #156/);
  assert.equal(snap.summary.google.deadEnds, 2);
});

test("engine reports a degraded state when T3 is unreachable", async () => {
  const engine = new HuntEngine({
    config: makeConfig(),
    t3Client: { async getThreadProjections() { throw new Error("socket refused"); } },
    fetchTracker: async () => trackerData(),
    now: () => Date.parse("2026-12-28T10:00:10Z"),
    logger: { error() {} },
  });
  await engine.pollTracker();
  await engine.pollT3();
  const snap = engine.getSnapshot();
  assert.equal(snap.status.t3.ok, false);
  assert.match(snap.status.t3.lastError, /socket refused/);
  assert.equal(snap.status.tracker.ok, true);
  assert.equal(snap.hunters.length, 2);
});
