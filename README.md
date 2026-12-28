# The Hunt — live 3D bug-bounty visualiser

A read-only, real-time 3D landscape for watching bug-bounty hunters work. It
reads live agent activity from T3 Code and findings from the bug tracker, then
turns each move into a visible hunting action on a procedural world.

- **Scouting** — a hunter reads, probes, or searches; the craft scans the terrain under its beam.
- **Hunting** — a hunter runs a PoC, updates the tracker, or works a lead; the craft tightens its beam and digs in.
- **In review** — a reviewer, ballot, or council round is running; the hunter links to the Council Spire and subagents orbit as drones.
- **Dead ends** — failed probes and confirmed non-claimable findings leave red crossed markers, smoke, and a shockwave.
- **Claimable / submitted** — findings are golden bugs or pale monoliths.
- **Archive** — non-active programs sit around the outer ring as smaller markers.

The camera has an automatic tour that follows live events and zooms in on the
hunter making the latest move. Drag to orbit, scroll to zoom, click a hunter in
the roster to follow it, click a finding on the map to open its tracker card,
or use **Overview** for the full island. Add `?lite=1` to disable bloom and
render at 1x pixel ratio on slow GPUs.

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
  and serves one JSON snapshot through `/api/hunt`.
- `src/world.ts` renders the WebGL world with Three.js: procedural terrain,
  animated shaders, bloom, hunter craft, subagent drones, bug entities,
  dead-end markers, particle trails, shockwaves, and the tour camera.
- Nothing is written back to T3 or the tracker. The browser only reads the
  visualiser API.

## API

| Endpoint | Purpose |
| --- | --- |
| `GET /healthz` | Liveness / readiness probe (`200 ok`). |
| `GET /api/hunt` | Current snapshot: hunters, sites, summary, events, connection status. |
| `GET /api/status` | Compact connection + summary view. |
| `GET /api/healthz` | JSON health details. |

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` / `HOST` | `8080` / `0.0.0.0` | Listen address. |
| `T3_BASE_URL` | `http://127.0.0.1:3773` | T3 Code server reachable from this process. |
| `T3_TOKEN` or `T3_TOKEN_FILE` | — | Read-only bearer token (`orchestration:read` is enough). |
| `HUNTERS_JSON` | `[]` | JSON array of `{key, name, short, lane, color, threadId}`. |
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
`npm run build`) and exposes port `8080`. In production it runs behind the
Oracle k3s ingress with Google SSO; Kubernetes manifests and routing live in
[`givilamer2/oracle-vm`](https://github.com/givilamer2/oracle-vm).

## Notes

- No GitHub Actions are used; the image is built and pushed as a pinned
  `linux/arm64` commit SHA from the dev box.
- No secrets, finding data, or agent thread identifiers live in this repo.
- Fleet topology and deployment rules live in
  [`givilamer2/platform`](https://github.com/givilamer2/platform).
