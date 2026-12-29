import test from "node:test";
import assert from "node:assert/strict";
import { HuntEngine, buildZones, deriveCouncil, hunterRecord } from "../server/engine.mjs";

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

test("hunter record, zones and council gating reflect tracker state", () => {
  const config = makeConfig();
  const bugs = [
    { id: 180, status: "to_review", title: "Pending #180", hunterKey: "google2", archive: false, estimateUsd: 500 },
    { id: 179, status: "non-claimable", title: "Dead #179", hunterKey: "original", archive: false, estimateUsd: 0 },
    { id: 1, status: "claimable", title: "Archive claimable", hunterKey: "archive", archive: true, estimateUsd: 250 },
  ];
  assert.equal(hunterRecord(bugs, "google2").total, 1);
  assert.equal(hunterRecord(bugs, "google2").toReview, 1);
  assert.equal(hunterRecord(bugs, "original").deadEnds, 1);
  assert.equal(hunterRecord(bugs, "archive").total, 0);

  const zones = buildZones(config.hunters, [{ key: "original", status: "running", focus: { label: "#179" } }, { key: "google2", status: "running", focus: { label: "#180" } }], bugs);
  assert.equal(zones[0].label, "Cloud OSS & DevTools");
  assert.equal(zones[1].label, "Chrome Extensions");
  assert.equal(zones[1].record.total, 1);
  assert.equal(zones[1].centerDeg, -45);

  // Archive claimable + pending to_review must NOT summon the council.
  assert.equal(deriveCouncil(bugs, [{ key: "google2", status: "running", phase: "hunting", focus: { findingId: 180 } }]).active, false);
  // A live review on a finding DOES summon the council.
  const live = deriveCouncil(bugs, [
    { key: "google2", status: "running", phase: "review", focus: { findingId: 180 }, activeSubagents: [] },
  ]);
  assert.equal(live.active, true);
  assert.equal(live.findings[0].id, 180);
  assert.equal(live.findings[0].reason, "council-review");
  // A claimable Google finding summons the council too.
  const claimable = deriveCouncil(
    [{ id: 181, status: "claimable", claimable: "yes", councilVerdict: "PASS", title: "Good #181", hunterKey: "google2", archive: false }],
    [],
  );
  assert.equal(claimable.active, true);
  assert.equal(claimable.findings[0].reason, "claimable");
});

test("engine polls coordinator, exposes zones and convenes council on live review", async () => {
  let nowMs = Date.parse("2026-12-28T10:00:10Z");
  const config = {
    ...makeConfig(),
    coordinator: {
      key: "coordinator",
      role: "coordinator",
      name: "Bug Bounty Coordinator",
      short: "COORDINATOR",
      lane: "Coordinator",
      threadId: "thread:c",
      color: "#e8dcff",
    },
  };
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
            input: "ls google-bbp/to_review/0156-gdc_bug",
            completedAt: "2026-12-28T09:59:00Z",
          },
          1,
        ),
      ]),
    ],
    ["thread:b", makeProjection("thread:b", [])],
    [
      "thread:c",
      makeProjection("thread:c", [
        wrapper(
          {
            id: "coord1",
            threadId: "thread:c",
            type: "command_execution",
            status: "completed",
            exitCode: 0,
            input: "python3 bug-tracker/tracker_db.py status-set --id 156 finalized",
            completedAt: "2026-12-28T09:59:30Z",
          },
          1,
        ),
        wrapper(
          {
            id: "coord2",
            threadId: "thread:c",
            type: "assistant_message",
            status: "completed",
            text: "Message to hunter #2 about #175 verification status.",
            completedAt: "2026-12-28T09:59:45Z",
          },
          2,
        ),
      ]),
    ],
  ]);
  const engine = new HuntEngine({
    config,
    t3Client: { async getThreadProjections() { return projections; } },
    fetchTracker: async () => trackerData(),
    now: () => nowMs,
    logger: { error() {} },
  });
  await engine.pollTracker();
  await engine.pollT3();
  let snap = engine.getSnapshot();
  assert.ok(snap.coordinator);
  assert.equal(snap.coordinator.role, "coordinator");
  assert.equal(snap.coordinator.key, "coordinator");
  assert.match(snap.coordinator.lastAction.label, /Messaging/);
  assert.equal(snap.zones.length, 2);
  assert.equal(snap.zones[0].label, "Cloud OSS & DevTools");
  assert.equal(snap.zones[1].label, "Chrome Extensions");
  assert.equal(snap.hunters[0].record.total, 1);
  assert.equal(snap.hunters[1].record.total, 1);
  assert.equal(snap.hunters[1].record.deadEnds, 1);
  assert.equal(snap.council.active, false);
  assert.equal(snap.coordinator.thought.text.includes("Message to hunter"), true);

  // Reviewing an old non-claimable package must NOT convene the council.
  nowMs += 3000;
  projections.get("thread:b").visibleTurnItems.push(
    wrapper(
      {
        id: "cmd-review-dead",
        threadId: "thread:b",
        type: "command_execution",
        status: "completed",
        exitCode: 0,
        input: "cat google-bbp/non-claimable/0175-perfetto_bug/bounty-review.md",
        completedAt: new Date(nowMs).toISOString(),
        updatedAt: new Date(nowMs).toISOString(),
      },
      1,
    ),
  );
  await engine.pollT3();
  snap = engine.getSnapshot();
  assert.equal(snap.council.active, false);

  // Hunter enters live council review on an open to_review finding -> council convenes and emits a visible event.
  nowMs += 3000;
  projections.get("thread:a").visibleTurnItems.push(
    wrapper(
      {
        id: "cmd-review",
        threadId: "thread:a",
        type: "command_execution",
        status: "completed",
        exitCode: 0,
        input: "cat google-bbp/to_review/0156-gdc_bug/bounty-review.md",
        completedAt: new Date(nowMs).toISOString(),
        updatedAt: new Date(nowMs).toISOString(),
      },
      2,
    ),
  );
  await engine.pollT3();
  snap = engine.getSnapshot();
  assert.equal(snap.council.active, true);
  assert.equal(snap.council.findings[0].id, 156);
  assert.equal(snap.council.findings[0].title, "TOCTOU in Distributed Cloud Node");
  assert.equal(snap.events.at(-1).kind, "council");
  assert.match(snap.events.at(-1).label, /Council convened for #156/);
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

test("viewer-gated polling seeds on boot and pauses T3 while idle", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let nowMs = Date.parse("2026-12-28T10:00:10Z");
  let t3Calls = 0;
  const config = { ...makeConfig(), t3ViewerActiveMs: 60000, t3IdlePollMs: 0 };
  const engine = new HuntEngine({
    config,
    t3Client: {
      async getThreadProjections() {
        t3Calls += 1;
        return new Map();
      },
    },
    fetchTracker: async () => trackerData(),
    now: () => nowMs,
    logger: { error() {} },
  });
  try {
    await engine.start();
    assert.equal(t3Calls, 1, "boot seed poll runs once");
    assert.equal(engine.isViewerActive(), false);
    assert.equal(engine.shouldPollT3(), false);
    let snap = engine.getSnapshot();
    assert.equal(snap.status.t3.viewerActive, false);
    assert.equal(snap.status.t3.idlePaused, true);

    for (let i = 0; i < 5; i += 1) {
      nowMs += config.t3PollMs;
      t.mock.timers.tick(config.t3PollMs);
      await Promise.resolve();
    }
    assert.equal(t3Calls, 1, "idle timer ticks must not poll T3");
    snap = engine.getSnapshot();
    assert.equal(snap.status.t3.idlePaused, true);
  } finally {
    engine.stop();
  }
});

test("noteViewer wakes stale T3 polling immediately and keeps timer polls active", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let nowMs = Date.parse("2026-12-28T10:00:10Z");
  let t3Calls = 0;
  const config = { ...makeConfig(), t3ViewerActiveMs: 60000, t3IdlePollMs: 0 };
  const engine = new HuntEngine({
    config,
    t3Client: {
      async getThreadProjections() {
        t3Calls += 1;
        return new Map();
      },
    },
    fetchTracker: async () => trackerData(),
    now: () => nowMs,
    logger: { error() {} },
  });
  try {
    await engine.start();
    assert.equal(t3Calls, 1);

    nowMs += config.t3PollMs;
    engine.noteViewer();
    await Promise.resolve();
    assert.equal(t3Calls, 2, "noteViewer triggers an immediate poll when stale");
    let snap = engine.getSnapshot();
    assert.equal(snap.status.t3.viewerActive, true);
    assert.equal(snap.status.t3.idlePaused, false);
    assert.equal(engine.shouldPollT3(), true);

    nowMs += config.t3PollMs;
    t.mock.timers.tick(config.t3PollMs);
    await Promise.resolve();
    assert.equal(t3Calls, 3, "timer ticks poll while a viewer is active");

    engine.noteViewer();
    await Promise.resolve();
    assert.equal(t3Calls, 3, "noteViewer does not poll again within t3PollMs");
  } finally {
    engine.stop();
  }
});

test("T3 polling pauses again after t3ViewerActiveMs with no viewers", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let nowMs = Date.parse("2026-12-28T10:00:10Z");
  let t3Calls = 0;
  const config = { ...makeConfig(), t3ViewerActiveMs: 60000, t3IdlePollMs: 0 };
  const engine = new HuntEngine({
    config,
    t3Client: {
      async getThreadProjections() {
        t3Calls += 1;
        return new Map();
      },
    },
    fetchTracker: async () => trackerData(),
    now: () => nowMs,
    logger: { error() {} },
  });
  try {
    await engine.start();
    nowMs += config.t3PollMs;
    engine.noteViewer();
    await Promise.resolve();
    assert.equal(t3Calls, 2);

    nowMs += config.t3ViewerActiveMs;
    assert.equal(engine.isViewerActive(), false);
    assert.equal(engine.shouldPollT3(), false);
    const snap = engine.getSnapshot();
    assert.equal(snap.status.t3.viewerActive, false);
    assert.equal(snap.status.t3.idlePaused, true);

    for (let i = 0; i < 3; i += 1) {
      nowMs += config.t3PollMs;
      t.mock.timers.tick(config.t3PollMs);
      await Promise.resolve();
    }
    assert.equal(t3Calls, 2, "polling pauses once the viewer window expires");
  } finally {
    engine.stop();
  }
});

test("T3 idle polling honors t3IdlePollMs when configured above zero", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let nowMs = Date.parse("2026-12-28T10:00:10Z");
  let t3Calls = 0;
  const config = { ...makeConfig(), t3ViewerActiveMs: 60000, t3IdlePollMs: 9000 };
  const engine = new HuntEngine({
    config,
    t3Client: {
      async getThreadProjections() {
        t3Calls += 1;
        return new Map();
      },
    },
    fetchTracker: async () => trackerData(),
    now: () => nowMs,
    logger: { error() {} },
  });
  try {
    await engine.start();
    assert.equal(t3Calls, 1);
    assert.equal(engine.shouldPollT3(), false);
    let snap = engine.getSnapshot();
    assert.equal(snap.status.t3.viewerActive, false);
    assert.equal(snap.status.t3.idlePaused, false);

    for (let i = 0; i < 2; i += 1) {
      nowMs += config.t3PollMs;
      t.mock.timers.tick(config.t3PollMs);
      await Promise.resolve();
    }
    assert.equal(t3Calls, 1, "idle polling waits for t3IdlePollMs");

    nowMs += config.t3PollMs;
    t.mock.timers.tick(config.t3PollMs);
    await Promise.resolve();
    assert.equal(t3Calls, 2, "idle polling runs once t3IdlePollMs has elapsed");

    nowMs += config.t3PollMs;
    t.mock.timers.tick(config.t3PollMs);
    await Promise.resolve();
    assert.equal(t3Calls, 2, "idle polling does not run on every t3PollMs tick");
  } finally {
    engine.stop();
  }
});
