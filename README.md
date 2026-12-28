# The Hunt — live 3D bug-bounty visualiser

A read-only, real-time 3D landscape for watching bug-bounty hunters work. It
reads live agent activity from T3 Code and findings from the bug tracker, then
turns each move into a visible hunting action on a procedural world.

- **Scouting** — a hunter reads, probes, or searches; the craft scans the terrain under its beam.
- **Hunting** — a hunter runs a PoC, updates the tracker, or works a lead; the craft tightens its beam and digs in.
- **Coordinator centrepiece** — the Bug Bounty Coordinator is the central armillary construct at plaza centre, showing its live phase, current action, and recent message.
- **Council orbs** — when a genuinely promising finding is under council review (or becomes claimable), two energy orbs materialise and orbit the coordinator: blue for Gemini and white for Astra. While a hunter executes the council process, each rotating orb dispenses its own energy mote to that hunter. Ordinary coordinator↔hunter talk draws a thin telepathic link between them while chat bubbles communicate.
- **Hunting zones** — each sector is a soft coloured ground region (no hard outlines) with its real domain label painted flat on the terrain (Chrome Extensions, Workspace & Web, Cloud OSS & DevTools, AI & Cloud Docs, Android, etc.), derived from the hunter's lane and live target.
- **Thoughts & chat bubbles** — the focused hunter's latest reasoning floats above its head as a single full-text thought bubble; handoffs and coordinator messages appear one at a time as full-text chat bubbles alongside a thin telepathic link. Routine activity stays in 3D effects, not callout cards, to keep the view uncluttered.
- **Track record** — every hunter row shows its live tracker record (findings, wins, dead ends, success rate, USD).
- **Dead ends** — failed probes and confirmed non-claimable findings leave red crossed markers, smoke, and a shockwave.
- **Claimable / submitted** — findings are golden bugs or pale monoliths.
- **Archive** — non-active programs sit around the outer ring as smaller markers.

The camera has an automatic tour that follows live events and zooms in on the
hunter making the latest move. Drag to orbit, scroll to zoom, click a hunter in
the roster to follow it, click a finding on the map to open its tracker card,
or use **Overview** for the full island. Pull the hunters drawer down (drag its
top handle, click it, or press `H`) to hide the panel for an unobstructed view;
the **Hunters** pill restores it. **Free cam** (`F`) works on desktop and touch:
on mobile one finger drags to pan and two fingers zoom + orbit-rotate around the
viewed target (the drawer collapses automatically for a full-screen view); on
desktop drag rotates, right-drag pans, scroll zooms, and `WASD` / `Q` `E` /
`Shift` still fly; `Esc` or **Exit** leaves free cam. Add `?lite=1` to disable
bloom and render at 1x pixel ratio on slow GPUs.

## How it works

```text
T3 Code (WebSocket RPC) ─┐
                         ├─▶ Node server (poll + analyse + cache) ─▶ /api/hunt ─▶ Three.js scene
Bug tracker (/api/data) ─┘
```

- `server/t3.mjs` requests a short-lived websocket ticket and reads
  `orchestration.getThreadProjection` for each configured hunter thread. Each
  projection uses its own socket so the T3 server answers them concurrently.
- `server/analyze.mjs` converts T3 turn items (commands, reasoning, messages,
  subagents, tool calls) into compact actions and extracts the finding, domain,
  or repository each action is aimed at.
- `server/engine.mjs` keeps a bounded event log, diffs tracker status changes,
  derives per-hunter track records, domain-accurate zones, and the conditional
  council state (only promising/reviewed findings summon it), and serves one
  JSON snapshot through `/api/hunt`.
- `src/world.ts` renders the WebGL world with Three.js: procedural terrain,
  animated shaders, bloom, hunter craft, subagent drones, bug entities,
  dead-end markers, particle trails, shockwaves, and the tour camera.
- Nothing is written back to T3 or the tracker. The browser only reads the
  visualiser API.

## API

| Endpoint | Purpose |
| --- | --- |
| `GET /healthz` | Liveness / readiness probe (`200 ok`). |
| `GET /api/hunt` | Current snapshot: hunters, coordinator, council, zones, sites, summary, events, connection status. |
| `GET /api/status` | Compact connection + summary view. |
| `GET /api/healthz` | JSON health details. |

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` / `HOST` | `8080` / `0.0.0.0` | Listen address. |
| `T3_BASE_URL` | `http://127.0.0.1:3773` | T3 Code server reachable from this process. |
| `T3_TOKEN` or `T3_TOKEN_FILE` | — | Read-only bearer token (`orchestration:read` is enough). |
| `HUNTERS_JSON` | `[]` | JSON array of `{key, name, short, lane, color, threadId}`. |
| `COORDINATOR_JSON` or `COORDINATOR_THREAD_ID` | — | Coordinator thread `{threadId, name, short, color}`; polled live and shown as the centrepiece. |
| `TRACKER_URL` | cluster-internal `bug-tracker` `/api/data` | Tracker API endpoint. |
| `T3_POLL_MS` / `T3_TIMEOUT_MS` | `4000` / `15000` | T3 poll cadence and per-request timeout. |
| `TRACKER_POLL_MS` / `TRACKER_TIMEOUT_MS` | `20000` / `8000` | Tracker poll cadence and timeout. |

Secrets stay in the environment or a Kubernetes Secret and never reach the
browser.

## Local development

```bash
npm ci
npm run typecheck
npm test
npm run build
npm start          # serves dist/ and the API on PORT
npm run dev        # Vite dev server with /api proxy to :8080
```

The container image is verified during build (`npm run typecheck`, `npm test`,
`npm run build`) and exposes port `8080`. In production it runs publicly on
the Oracle k3s ingress at `hunt.jiaqiz.duckdns.org`; the page and API are
read-only and contain no secrets. Kubernetes manifests and routing live in
[`givilamer2/oracle-vm`](https://github.com/givilamer2/oracle-vm).

## Notes

- No GitHub Actions are used; the image is built and pushed as a pinned
  `linux/arm64` commit SHA from the dev box.
- No secrets, finding data, or agent thread identifiers live in this repo.
- Fleet topology and deployment rules live in
  [`givilamer2/platform`](https://github.com/givilamer2/platform).
