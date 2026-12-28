# AGENTS — bug-hunt-visualizer

Read-only 3D live visualiser for bug-bounty hunters. It reads T3 Code activity
and bug-tracker findings; it never writes to either source.

- **Fleet source of truth:** [`givilamer2/platform`](https://github.com/givilamer2/platform) — follow its rules for issues, commits, attribution and deployment. Production routing and manifests live in `givilamer2/oracle-vm`.
- **Issue gate:** check/open the owning issue before edits; commit messages name it (`Refs #N`). The visualiser task lives in `givilamer2/bug-bounty#19` / follow-ups in `#20`.
- **Build and verify locally:** `npm ci && npm run typecheck && npm test && npm run build`. No GitHub Actions.
- **Image contract:** `linux/arm64`, port `8080`, `GET /healthz` → `200`, pinned by full commit SHA in `oracle-vm`. Build on the dev box, never on Oracle.
- **Security:** never commit T3 tokens, secrets, finding contents or internal thread IDs. Hunter/coordinator thread IDs and the T3 token come from environment / a Kubernetes Secret. The public page and `/api/hunt` are read-only and contain no secrets.
- **Architecture:** `server/` polls T3 WebSocket RPC (hunters + coordinator) and the tracker API and serves `/api/hunt`; `src/` is the Vite + Three.js frontend. Keep `?lite=1` working as the low-power fallback.
- **Issue references:** `givilamer2/bug-bounty#19`, `givilamer2/bug-bounty#20`.
